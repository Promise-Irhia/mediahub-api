FROM node:20-bookworm-slim
# FFmpeg from Debian's own package repository
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js specs.js ./
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
