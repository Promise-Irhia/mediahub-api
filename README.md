# MediaHub API

Small Node + FFmpeg service for the MediaHub app: convert, video-to-audio, GIF, subtitle extraction.

## Endpoints
- `GET /health` (no key) wakes the server and checks it's up
- `POST /jobs` multipart: `file`, `type` (convert | audio | gif | subtitle), `options` (JSON) -> `{ id }`
- `GET /jobs/:id` -> `{ status, progress, error, outputName }`
- `GET /jobs/:id/result` downloads the output
- `DELETE /jobs/:id` cancels and cleans up

Every endpoint except `/health` needs the header `x-api-key: <API_KEY>`.

## Environment variables
- `API_KEY` (required)
- `MAX_UPLOAD_MB` (default 200)
- `MAX_CONCURRENT` (default 1)
- `JOB_TTL_MINUTES` (default 30): finished files are deleted after this

Files live on the server's temporary disk and are removed after the TTL.
