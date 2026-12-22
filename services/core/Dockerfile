# FFmpeg 9.1 is newer than any stable Debian offers. The static build is pinned by digest.
FROM mwader/static-ffmpeg:9.1-1@sha256:52d9dd0ea1d6521e6205634f27bb187860b1c5a4bb8f7f1279aded27184ae138 AS ffmpeg

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates tini && rm -rf /var/lib/apt/lists/*
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
# FFmpeg 9 verifies HTTPS certificates. Its static OpenSSL must be told where Debian keeps them.
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
RUN ffmpeg -version && test -s "$SSL_CERT_FILE"
RUN pip3 install --break-system-packages --no-cache-dir 'yt-dlp[default]==2026.12.12'
WORKDIR /app

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=peer --ignore-scripts --no-audit --no-fund

FROM dependencies AS validation
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY tsconfig.json ./
COPY src src
COPY tests tests
COPY benchmarks benchmarks
COPY quiz-playlists.json ./
RUN npm run check && npm test && touch /app/validation.ok

FROM dependencies AS production-dependencies
RUN npm prune --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund

FROM base AS final
COPY --from=production-dependencies /app/node_modules node_modules
COPY --from=validation /app/src src
COPY --from=validation /app/validation.ok /app/validation.ok
COPY --from=validation /app/quiz-playlists.json ./
COPY package.json ./
COPY licenses licenses
# Public runtime files stay root-owned and readable with restrictive checkout modes.
RUN chmod -R a+rX /app && mkdir -p /data && chown node:node /data
USER node
RUN node src/guess-pack.ts --list
ENV DATA_DIR=/data CORE_PORT=3990
ENTRYPOINT ["tini","--"]
CMD ["node","src/main.ts"]
