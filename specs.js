// Turns a job type + untrusted options into a fixed, validated ffmpeg argument list.
// Nothing from the client is ever passed to ffmpeg except clamped numbers and
// values from the allow-lists below. Args are passed as an array (no shell).

const clamp = (n, lo, hi, d) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
};
const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);

export const TYPES = ['convert', 'audio', 'gif', 'subtitle'];

export function buildSpec(type, o = {}) {
  switch (type) {
    case 'convert': {
      const ext = pick(o.format, ['mp4', 'webm', 'mkv', 'mp3'], 'mp4');
      const height = Math.round(clamp(o.height, 0, 2160, 0));
      const crf = Math.round(clamp(o.crf, 15, 40, 26));
      return {
        ext,
        args: (i, out) => {
          if (ext === 'mp3') return ['-i', i, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', out];
          const vf = height ? ['-vf', `scale=-2:${height}`] : [];
          if (ext === 'webm') {
            return ['-i', i, ...vf, '-c:v', 'libvpx-vp9', '-crf', String(crf), '-b:v', '0',
              '-row-mt', '1', '-c:a', 'libopus', out];
          }
          const fast = ext === 'mp4' ? ['-movflags', '+faststart'] : [];
          return ['-i', i, ...vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
            '-c:a', 'aac', ...fast, out];
        },
      };
    }
    case 'audio': {
      const kbps = pick(Number(o.bitrateKbps), [128, 192, 256, 320], 192);
      return {
        ext: 'mp3',
        args: (i, out) => ['-i', i, '-vn', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, out],
      };
    }
    case 'gif': {
      const start = clamp(o.start, 0, 36000, 0);
      const duration = clamp(o.duration, 1, 30, 5);
      const fps = Math.round(clamp(o.fps, 1, 30, 12));
      const width = Math.round(clamp(o.width, 100, 1280, 480));
      return {
        ext: 'gif',
        limitSeconds: duration,
        args: (i, out) => [
          '-ss', String(start), '-t', String(duration), '-i', i,
          '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
          '-loop', '0', out,
        ],
      };
    }
    case 'subtitle': {
      const ext = pick(o.format, ['srt', 'vtt', 'ass'], 'srt');
      const idx = Math.round(clamp(o.streamIndex, 0, 20, 0));
      return {
        ext,
        args: (i, out) => ['-i', i, '-map', `0:s:${idx}`, out],
      };
    }
    default:
      return null;
  }
}
