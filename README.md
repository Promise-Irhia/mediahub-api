# MediaHub API

Small Node + FFmpeg (+ yt-dlp) service for the MediaHub app and web page.

## Access keys (one per person)
Set `USER_KEYS` in Render's Environment tab as `name:key,name2:key2`, for example `anna:3f9c...,bob:a71d...`.
Keys must be at least 16 characters. To remove someone, delete their entry and redeploy.
`API_KEY` still works and acts as the admin key (it can also see every job). Each person only sees their own jobs,
the server logs which person started which job (never the full links), and each person has their own rate limit
and a cap on jobs in progress.

## Endpoints
- `GET /health` (no key)
- `POST /jobs` multipart: `file`, `type` (convert | audio | gif | subtitle), `options` (JSON) -> `{ id }`
- `POST /fetch` JSON: `{ "url": "...", "quality": "best|1080|720|480|audio" }` -> `{ id }`
- `GET /jobs/:id` -> `{ status, progress, error, outputName }`
- `GET /jobs/:id/result` downloads the output
- `DELETE /jobs/:id` cancels and cleans up

Send the key in the `x-api-key` header.

## Environment variables
- `API_KEY` and/or `USER_KEYS` (at least one is required)
- `MAX_JOBS_PER_USER` (default 12), `MAX_UPLOAD_MB` (default 200), `MAX_CONCURRENT` (default 1)
- `JOB_TTL_MINUTES` (default 30)
- `FETCH_ALLOWED_HOSTS`, `YTDLP_MAX_FILESIZE` (default 300M), `FETCH_TIMEOUT_MINUTES` (default 10)
