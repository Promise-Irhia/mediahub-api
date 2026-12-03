FROM node:20-bookworm-slim
# FFmpeg from Debian's own package repository, plus curl to fetch yt-dlp
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# yt-dlp standalone binary from the official GitHub release, checked against the published SHA-256 list
RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux -o /usr/local/bin/yt-dlp \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS -o /tmp/SUMS \
    && (cd /usr/local/bin && grep ' yt-dlp_linux$' /tmp/SUMS | sed 's/yt-dlp_linux/yt-dlp/' | sha256sum -c -) \
    && chmod +x /usr/local/bin/yt-dlp && rm /tmp/SUMS
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js specs.js fetcher.js auth.js ./
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
