import express from 'express';
import multer from 'multer';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TYPES, buildSpec } from './specs.js';
import { QUALITIES, checkUrl, runFetch } from './fetcher.js';
import { findUser, parseUsers } from './auth.js';

// ---------- config ----------
const PORT = Number(process.env.PORT || 3000);
const USERS = parseUsers({ apiKey: process.env.API_KEY, userKeys: process.env.USER_KEYS });
const MAX_JOBS_PER_USER = Number(process.env.MAX_JOBS_PER_USER || 12);
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 200);
const MAX_CONCURRENT = Math.max(1, Number(process.env.MAX_CONCURRENT || 1));
const JOB_TTL_MS = Number(process.env.JOB_TTL_MINUTES || 30) * 60_000;
const WORK_DIR = path.join(os.tmpdir(), 'mediahub-jobs');

if (USERS.length === 0) {
  console.error('Set API_KEY and/or USER_KEYS (name:key,name2:key2) so the server has at least one valid key.');
  process.exit(1);
}

fs.rmSync(WORK_DIR, { recursive: true, force: true });
fs.mkdirSync(WORK_DIR, { recursive: true });

// ---------- job state ----------
const jobs = new Map(); // id -> job
const waiting = []; // queued jobs
let active = 0;

function pump() {
  while (active < MAX_CONCURRENT && waiting.length) {
    const job = waiting.shift();
    if (job.status !== 'queued') continue;
    active++;
    run(job).finally(() => {
      active--;
      pump();
    });
  }
}

function probeDuration(file) {
  return new Promise((resolve) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const n = parseFloat(out);
      resolve(Number.isFinite(n) ? n : null);
    });
  });
}

function lastLine(text) {
  const line = text.split('\n').map((l) => l.trim()).filter(Boolean).pop() || 'ffmpeg failed';
  return line.split(WORK_DIR).join('').slice(0, 300);
}

function runFfmpeg(job, args, totalSeconds) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', ...args]);
    job.proc = p;
    let errTail = '';
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        // out_time_ms and out_time_us are both microseconds in ffmpeg's progress output
        const m = line.match(/^out_time_(?:us|ms)=(\d+)/);
        if (m && totalSeconds) job.progress = Math.min(0.99, Number(m[1]) / 1e6 / totalSeconds);
      }
    });
    p.stderr.on('data', (d) => {
      errTail = (errTail + d.toString()).slice(-1500);
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(lastLine(errTail)))));
  });
}

async function run(job) {
  job.status = 'running';
  try {
    if (job.kind === 'fetch') {
      const result = await runFetch(job, (p) => {
        job.progress = Math.max(job.progress, p);
      });
      if (job.status === 'cancelled') return;
      job.outputPath = result.outputPath;
      job.outputName = result.outputName;
      job.progress = 1;
      job.status = 'done';
      return;
    }

    const output = path.join(job.dir, `output.${job.spec.ext}`);
    const duration = await probeDuration(job.inputPath);
    const limit = job.spec.limitSeconds;
    const total = limit ? Math.min(duration ?? limit, limit) : duration;
    await runFfmpeg(job, job.spec.args(job.inputPath, output), total);
    if (job.status === 'cancelled') return;
    const stat = await fsp.stat(output).catch(() => null);
    if (!stat || stat.size === 0) throw new Error('ffmpeg produced no output (does the file have the stream you asked for?)');
    job.progress = 1;
    job.outputPath = output;
    job.status = 'done';
  } catch (e) {
    if (job.status === 'cancelled') return;
    job.status = 'failed';
    job.error = String(e.message || e);
  } finally {
    job.proc = null;
    job.finishedAt = Date.now();
  }
}

async function removeJob(job) {
  if (job.status === 'queued' || job.status === 'running') {
    job.status = 'cancelled';
    job.finishedAt = Date.now();
  }
  job.proc?.kill('SIGKILL');
  jobs.delete(job.id);
  await fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
}

setInterval(() => {
  const now = Date.now();
  for (const job of jobs.values()) {
    const finished = ['done', 'failed', 'cancelled'].includes(job.status);
    if (finished && job.finishedAt && now - job.finishedAt > JOB_TTL_MS) removeJob(job);
  }
}, 60_000).unref();

// ---------- app ----------
const app = express();
app.set('trust proxy', 1);
app.use(cors());

// Open endpoint, used by the app to wake the server and by Render's health check.
app.get('/health', (_req, res) => res.json({ ok: true }));

app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false }));

// Everything below needs a valid key (checked before any upload is accepted).
app.use((req, res, next) => {
  const user = findUser(USERS, req.get('x-api-key'));
  if (!user) return res.status(401).json({ error: 'Invalid or missing access key' });
  req.user = user;
  next();
});

// A fair share per person, so one user can't use up the whole server.
app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user.name }));

const activeCount = (name) => [...jobs.values()].filter((j) => j.owner === name && (j.status === 'queued' || j.status === 'running')).length;
const ownedJob = (req) => {
  const job = jobs.get(req.params.id);
  return job && (req.user.admin || job.owner === req.user.name) ? job : undefined;
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      req.jobId = randomUUID();
      const dir = path.join(WORK_DIR, req.jobId);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 8);
      cb(null, `input${ext}`);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

app.post('/jobs', upload.single('file'), async (req, res) => {
  const dir = req.file ? path.dirname(req.file.path) : null;
  const reject = async (code, error) => {
    if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    return res.status(code).json({ error });
  };

  if (req.file && activeCount(req.user.name) >= MAX_JOBS_PER_USER) return reject(429, 'Too many jobs in progress. Wait for some to finish.');
  if (!req.file) return reject(400, 'No file uploaded (the form field must be named "file")');
  const type = String(req.body?.type || '');
  if (!TYPES.includes(type)) return reject(400, `Unknown job type. Use one of: ${TYPES.join(', ')}`);

  let options = {};
  try {
    options = JSON.parse(req.body?.options || '{}');
  } catch {
    // ignore bad JSON, fall back to defaults
  }
  if (typeof options !== 'object' || options === null) options = {};

  const spec = buildSpec(type, options);
  const base = path.parse(req.file.originalname).name.replace(/[^\w.-]+/g, '_').slice(0, 80) || 'output';
  const job = {
    id: req.jobId,
    kind: 'ffmpeg',
    owner: req.user.name,
    type,
    spec,
    dir,
    inputPath: req.file.path,
    outputPath: null,
    outputName: `${base}.${spec.ext}`,
    status: 'queued',
    progress: 0,
    error: null,
    proc: null,
    createdAt: Date.now(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  waiting.push(job);
  console.log(`[${req.user.name}] ${type} job ${job.id.slice(0, 8)}`);
  pump();
  res.status(202).json({ id: job.id });
});

app.post('/fetch', express.json({ limit: '10kb' }), async (req, res) => {
  const check = checkUrl(req.body?.url);
  if (!check.ok) return res.status(400).json({ error: check.error });
  if (activeCount(req.user.name) >= MAX_JOBS_PER_USER) return res.status(429).json({ error: 'Too many jobs in progress. Wait for some to finish.' });
  const quality = QUALITIES.includes(req.body?.quality) ? req.body.quality : 'best';

  const id = randomUUID();
  const dir = path.join(WORK_DIR, id);
  await fsp.mkdir(dir, { recursive: true });
  const job = {
    id,
    kind: 'fetch',
    type: 'fetch',
    owner: req.user.name,
    fetch: { url: check.url, quality },
    dir,
    outputPath: null,
    outputName: 'video.mp4',
    status: 'queued',
    progress: 0,
    error: null,
    proc: null,
    createdAt: Date.now(),
    finishedAt: null,
  };
  jobs.set(id, job);
  waiting.push(job);
  console.log(`[${req.user.name}] fetch job ${id.slice(0, 8)} (${new URL(check.url).hostname})`);
  pump();
  res.status(202).json({ id });
});

app.get('/jobs/:id', (req, res) => {
  const job = ownedJob(req);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({
    id: job.id,
    status: job.status,
    progress: Number(job.progress.toFixed(3)),
    error: job.error,
    outputName: job.outputName,
  });
});

app.get('/jobs/:id/result', (req, res) => {
  const job = ownedJob(req);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(409).json({ error: 'Result not ready' });
  res.download(job.outputPath, job.outputName);
});

app.delete('/jobs/:id', async (req, res) => {
  const job = ownedJob(req);
  if (job) await removeJob(job);
  res.json({ ok: true });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (req.jobId && !jobs.has(req.jobId)) {
    fsp.rm(path.join(WORK_DIR, req.jobId), { recursive: true, force: true }).catch(() => {});
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request body' });
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `File too large (max ${MAX_UPLOAD_MB} MB)` });
  }
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

function updateYtDlp() {
  try {
    const p = spawn('yt-dlp', ['-U'], { stdio: 'ignore' });
    p.on('error', () => {});
  } catch {
    // yt-dlp not installed; fetch jobs will report that
  }
}
updateYtDlp();
setInterval(updateYtDlp, 24 * 60 * 60 * 1000).unref();

app.listen(PORT, '0.0.0.0', () => console.log(`MediaHub API listening on ${PORT}`));
