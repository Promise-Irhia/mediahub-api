# MediaHub API

Small Node + FFmpeg (+ yt-dlp) service for the MediaHub app.

## Endpoints
- `GET /health` (no key) wakes the server and checks it's up
- `POST /jobs` multipart: `file`, `type` (convert | audio | gif | subtitle), `options` (JSON) -> `{ id }`
- `POST /fetch` JSON: `{ "url": "...", "quality": "best|1080|720|480|audio" }` -> `{ id }`
  Fetches a video from an allow-listed site with yt-dlp (x.com, twitter.com, tiktok.com, youtube.com, youtu.be by default)
- `GET /jobs/:id` -> `{ status, progress, error, outputName }`
- `GET /jobs/:id/result` downloads the output
- `DELETE /jobs/:id` cancels and cleans up

Every endpoint except `/health` needs the header `x-api-key: <API_KEY>`.

## Environment variables
- `API_KEY` (required)
- `MAX_UPLOAD_MB` (default 200)
- `MAX_CONCURRENT` (default 1)
- `JOB_TTL_MINUTES` (default 30): finished files are deleted after this
- `FETCH_ALLOWED_HOSTS` (optional): extra comma-separated domains `/fetch` may use
- `YTDLP_MAX_FILESIZE` (default 300M), `FETCH_TIMEOUT_MINUTES` (default 10)

Note: yt-dlp is kept up to date automatically (checked daily), but sites change often and some block cloud servers
(YouTube in particular), so some links will fail with a message saying why.
