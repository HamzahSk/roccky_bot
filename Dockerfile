# ROCCKY BOT — production image (multi-stage, non-root).
#
# Build:
#   docker build -t roccky-bot .
# Run (config.js dan state TIDAK masuk image; mount dari host):
#   touch database.json store.json   # hanya bila belum ada; chown 1000:1000
#   docker run -d --restart unless-stopped \
#     -v "$PWD/config.js:/app/config.js:ro" \
#     -v "$PWD/database.json:/app/database.json" \
#     -v "$PWD/store.json:/app/store.json" \
#     -v roccky-session:/app/session \
#     -v roccky-storage:/app/storage \
#     roccky-bot
# Volume/file mount harus bisa ditulis uid 1000 (user `node` di image).
# Tanpa mount, session/database hilang saat container diganti.
#
# PM2 sengaja tidak dipasang di image: index.js sudah mensupervisi worker
# socket.js, dan restart container adalah tugas orchestrator (--restart).
# PM2 (ter-pin di install.sh) hanya untuk deployment non-container.

# Bun hanya dipakai sebagai package manager saat build (lockfile bun.lock);
# versi mengikuti packageManager di package.json.
FROM oven/bun:1.4.4 AS bun

# --- Stage deps: install dependency produksi, toolchain hanya di sini ---
# Node 24 LTS sesuai rekomendasi AGENTS.md (engines: >=22.12).
FROM node:24-bookworm-slim AS deps
WORKDIR /app
# build-essential + python3 untuk fallback kompilasi native module
# (sharp/@napi-rs/image normalnya memakai prebuild); tidak ikut ke runtime.
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends build-essential ca-certificates python3 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile

# --- Stage runtime: hanya yang dibutuhkan bot ---
FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production MALLOC_ARENA_MAX=2
# ffmpeg menyediakan ffmpeg+ffprobe (executable eksternal wajib bot).
# Versi paket apt tidak di-pin: pin versi Debian cepat basi dan mematahkan
# build saat point-release; base image yang di-pin per major (24-bookworm).
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
 && rm -rf /var/lib/apt/lists/*

COPY --from=deps /app/node_modules ./node_modules
COPY package.json index.js socket.js LICENSE ./
COPY lib ./lib
COPY plugins ./plugins
COPY media ./media

# Direktori writable bot (path persis dari config.js.example/kode):
#   session/  authFolder (fallback kode: auth/) — kredensial WhatsApp
#   temp/     temporaryFolder — media sementara
#   storage/  flag auto-action lib/event.js
#   media/Image, media/Audio — target setthumbnail/setmenumusic owner
# database.json/store.json (+ .pending/.rev) dan .roccky.lock ditulis di
# /app sendiri, jadi /app dibuat group-writable untuk user node dengan
# sticky bit: bot bisa membuat/mengganti file state miliknya, tetapi tidak
# bisa menghapus/menimpa file kode milik root. Konsekuensi disengaja:
# perintah owner saveplugin/updatesc (menulis plugins//kode) gagal di
# container — update lewat rebuild image, bukan mutasi container berjalan.
# a+rX: file COPY mewarisi mode checkout operator (umask ketat = 640),
# user node tetap harus bisa membaca kode dan menjalankan .bin.
RUN chmod -R a+rX lib plugins media node_modules \
 && chmod a+r package.json index.js socket.js LICENSE \
 && mkdir -p session auth temp storage \
 && chown node:node session auth temp storage media/Image media/Audio \
 && chmod 700 session auth temp storage \
 && chgrp node /app \
 && chmod 1770 /app

USER node

# Tanpa HEALTHCHECK, disengaja: bot tidak punya endpoint HTTP/readiness,
# jadi cek proses semata akan melaporkan "healthy" walau WhatsApp belum
# terhubung — healthcheck palsu. Sinyal kegagalan yang jujur adalah exit
# proses (supervisor index.js) + restart policy orchestrator.

# Start command identik dengan install.sh/nixpacks.toml/ecosystem.config.cjs.
CMD ["node", "--max-old-space-size=300", "--expose-gc", "index.js"]
