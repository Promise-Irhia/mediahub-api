// "Fetch a video from a link" support, built on yt-dlp.
// Deliberately plain: no cookies, no proxies, no token tricks. It works where yt-dlp works
// from a normal cloud server, and reports a clear message where the site refuses.
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_HOSTS = ['x.com', 'twitter.com', 'tiktok.com', 'youtube.com', 'youtu.be'];
export const QUALITIES = ['best', '1080', '720', '480', 'audio'];
const TIMEOUT_MS = Number(process.env.FETCH_TIMEOUT_MINUTES || 10) * 60_000;

export function allowedHosts(extra = process.env.FETCH_ALLOWED_HOSTS || '') {
  const more = extra.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return [...DEFAULT_HOSTS, ...more];
}

// Only well-formed http(s) links on an allow-listed domain are accepted. This stops the
// server being used to fetch arbitrary addresses (including its own internal network).
export function checkUrl(raw, hosts = allowedHosts()) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    return { ok: false, error: 'That is not a valid link.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Only http and https links are supported.' };
  if (u.username || u.password || u.port) return { ok: false, error: 'That link format is not supported.' };
  const host = u.hostname.toLowerCase();
  if (!hosts.some((d) => host === d || host.endsWith(`.${d}`))) {
    return { ok: false, error: `This server only fetches links from: ${hosts.join(', ')}` };
  }
  return { ok: true, url: u.toString() };
}

export function buildYtdlpArgs(url, quality, dir, maxSize = process.env.YTDLP_MAX_FILESIZE || '300M') {
  const q = QUALITIES.includes(quality) ? quality : 'best';
  const args = [
    '--ignore-config', '--no-playlist', '--no-warnings', '--no-cache-dir', '--restrict-filenames',
    '--newline', '--socket-timeout', '20', '--retries', '2', '--max-filesize', maxSize,
    '--progress-template', 'download:%(progress._percent_str)s',
    '-o', path.join(dir, '%(title).80B [%(id)s].%(ext)s'),
  ];
  if (q === 'audio') {
    args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else if (q === 'best') {
    args.push('-f', 'b[ext=mp4]/b/bv*+ba', '--merge-output-format', 'mp4');
  } else {
    const h = Number(q);
    args.push('-f', `b[height<=${h}][ext=mp4]/b[height<=${h}]/bv*[height<=${h}]+ba/b`, '--merge-output-format', 'mp4');
  }
  args.push('--', url); // "--" so a link can never be read as an option
  return args;
}

export function friendlyError(tail) {
  const t = String(tail || '');
  if (/sign in to confirm|not a bot|LOGIN_REQUIRED/i.test(t)) {
    return 'YouTube blocks downloads from cloud servers, so this link cannot be fetched through your server.';
  }
  if (/Unsupported URL/i.test(t)) return 'This link is not supported.';
  if (/larger than max-filesize|File is larger/i.test(t)) return 'The video is larger than the server limit.';
  if (/HTTP Error 429|Too Many Requests/i.test(t)) return 'The site is rate-limiting your server. Try again later.';
  if (/HTTP Error 403|403: Forbidden/i.test(t)) return 'The site refused the request (403). It may be blocking cloud servers.';
  if (/private|requires authentication|log ?in|age-restricted|members only/i.test(t)) return 'This video is private, age-restricted, or needs a login.';
  if (/unavailable|removed|does not exist|not found|404/i.test(t)) return 'This video is unavailable or was removed.';
  const last = t.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  return last ? `Could not fetch this video: ${last.slice(0, 200)}` : 'Could not fetch this video.';
}

export function runFetch(job, onProgress) {
  return new Promise((resolve, reject) => {
    const args = buildYtdlpArgs(job.fetch.url, job.fetch.quality, job.dir);
    const p = spawn('yt-dlp', args);
    job.proc = p;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill('SIGKILL');
    }, TIMEOUT_MS);

    let errTail = '';
    let buf = '';
    let best = 0;
    p.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const m = line.match(/^download:\s*([\d.]+)%/);
        if (m) {
          best = Math.max(best, Math.min(0.99, Number(m[1]) / 100)); // never goes backwards
          onProgress(best);
        }
      }
    });
    p.stderr.on('data', (d) => {
      errTail = (errTail + d.toString()).slice(-2000);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(e.code === 'ENOENT' ? 'yt-dlp is not installed on the server.' : String(e.message)));
    });
    p.on('close', async (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('Timed out while fetching the video.'));
      if (code !== 0) return reject(new Error(friendlyError(errTail)));
      try {
        const names = (await fsp.readdir(job.dir)).filter((n) => !/\.(part|ytdl|json|tmp)$/i.test(n));
        let pick = null;
        for (const n of names) {
          const size = (await fsp.stat(path.join(job.dir, n))).size;
          if (!pick || size > pick.size) pick = { n, size };
        }
        if (!pick || pick.size === 0) return reject(new Error('The download finished but produced no file.'));
        resolve({ outputPath: path.join(job.dir, pick.n), outputName: pick.n });
      } catch (e) {
        reject(e);
      }
    });
  });
}
