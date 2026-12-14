# ROCCKY BOT

An ESM WhatsApp bot with group moderation, downloaders, media/sticker tools,
interactive menus, quizzes, and AI conversations. Based on Starseed by Lia Wynn /
Starfall Co. Ltd.; see [LICENSE](LICENSE).

Use **Node.js >=22.12** (Node 24 LTS recommended), **Bun 1.4.4** for the committed
lockfile, and **FFmpeg/ffprobe** on PATH.

```sh
bun install --frozen-lockfile
# Edit config.js privately: owner/bot numbers, pairing mode, provider credentials.
npm run start:node
```

`bun start` runs the launcher under Bun. `npm run dev` uses Bun watch mode.
Authenticate in a private interactive terminal: QR mode is the default;
`pairingCode: true` uses the configured international `botNumber`. Keep the session
folder and database snapshots on persistent storage. Run one bot worker per
session/database. Do not delete auth keys to resolve a reconnect error.

Run from the repository root. Most settings live in `config.js`; chat/group
preferences and prefixes persist in the database. The default command prefix is
`.`. Provider features require their configured credentials and remote services.
`ROCCKY_DATABASE_URL` overrides `databaseUrl`; unset both for local JSON storage.
MongoDB and PostgreSQL are supported cloud backends. Keep configuration, session
files, and database snapshots private. The Docker image excludes `config.js`;
mount it and the configured state paths when deploying. PM2 uses
`ecosystem.config.cjs`; the manual runtime workflow starts the same `index.js`.

Message and contact caches enforce the configured `storeMaxTotalMessages`,
`storeMaxMessagesPerChat`, and `storeMaxContacts` as entries arrive. The oldest
cached messages are evicted individually; live media payloads remain usable for
retry and anti-delete within that cache window. Database writes use
`dbFlushDebounce` to combine mutations, including mutations during an active save.
Forced saves and shutdown drain the requested revisions. Existing snapshot
formats and cloud pending-upload markers remain compatible. Restart the worker
after updating source. See the memory/latency audit in [ARCHITECTURE.md](ARCHITECTURE.md)
for measured synthetic results and their limits.

## Limit, EXP, dan level

Atur `defaultLimit` (bawaan 25), `localTimezone` (bawaan `Asia/Jakarta`), dan
`botGroupUrl` di `config.js`. Isi `botGroupUrl` dengan URL undangan grup utama
`https://chat.whatsapp.com/KODE_UNDANGAN`; kosongkan jika tidak dipakai. Bot membaca
JID melalui `groupGetInviteInfo()` tanpa bergabung otomatis. Hasilnya disimpan
selama koneksi aktif; kegagalan dicoba lagi paling cepat setiap 5 menit.

Limit direset menjadi jatah harian pukul 00.00 sesuai zona waktu konfigurasi,
termasuk mengejar reset setelah bot mati. Saldo tambahan dari transfer, hadiah,
dan perubahan owner mengikuti reset yang sama. Migrasi pertama menjaga saldo
lama hingga pergantian hari berikutnya. Jatah level 1 adalah 25; setiap level
menambah 15% dari jatah dasar (dibulatkan ke bawah, tidak majemuk): level 2 = 28,
level 3 = 32. Premium memperoleh tepat 4x jatah level yang sama: 100, 112, 128.
Owner dan partner tetap bebas biaya sesuai model izin sebelumnya.

- `.limit` dan `.profile`: lihat saldo, level, EXP, dan jatah harian.
- `.claim`: tambah 20% jatah harian, maksimal sampai jatah harian, setiap 2 jam.
- `.transferlimit @pengguna 10` / `.tflimit @pengguna 10`: transfer saldo;
  bisa memakai nomor atau membalas pesan dengan `.transferlimit 10`.
  Penerima harus sudah tercatat. Transfer memakai saldo nyata, termasuk owner.
- Owner: `.setlimit @pengguna 100`, `.addlimit @pengguna 10`,
  `.dellimit @pengguna 10`, dan `.resetlimit` untuk semua pengguna.
  Alias lama `+limit` / `-limit` tetap tersedia untuk partner dan owner.

Pesan yang diterima di chat pribadi atau grup yang diizinkan memberikan 10 EXP
paling cepat setiap 60 detik per pengguna, lintas chat. Di grup utama, pengguna
mendapat 15 EXP paling cepat setiap 30 detik. Pesan bot sendiri, status, reaksi,
update protokol, dan pengguna diblokir tidak mendapat EXP. Batas total EXP untuk
level berikutnya adalah `100 × level²`: level 2 membutuhkan 100, level 3 membutuhkan
400. Naik level memberikan 5 limit bonus per level ditambah selisih kenaikan
jatah, serta ucapan dengan tombol profil dan claim (fallback teks jika gagal).

Command kategori `download`, `maker`, `explore`, dan `ai` menghabiskan 1 limit
jika metadata biaya tidak ditentukan. Metadata `limit` eksplisit tetap berlaku,
termasuk `limit: false` atau `0` untuk pengecualian. Event pasif tidak dikenai
biaya kategori. Setelah memperbarui kode atau konfigurasi, restart worker.

```text
index.js / socket.js     supervised launcher / WhatsApp worker
config.js                operator configuration
lib/                     events, dispatch, serialization, persistence, transport
  functions/             shared helpers (#func)
  scrapers/              downloader and AI providers (#scrap)
  components/            quizzes, scheduler, maintenance, reminders, moderation
plugins/                 commands and passive events, grouped by responsibility
media/                   images, audio, quiz data
scripts/ / test/         offline validation / regression tests
.github/workflows/       validation and manual automation
```

Read [AGENTS.md](AGENTS.md) before changing code. It defines the plugin format,
permissions, module ownership, and validation rules. [ARCHITECTURE.md](ARCHITECTURE.md)
records the audit, migration, and verification limits. [DOCS_BAILEYS.md](DOCS_BAILEYS.md)
is the retained upstream reference for the pinned
`baileys` alias, `@rexxhayanasi/elaina-baileys@1.4.7`.

```sh
npm run check
npm run check:plugins
npm test
# Additional Bun runtime verification:
bun scripts/check-plugins.mjs
bun test test/architecture.test.js test/media.test.js test/persistence.test.js test/memory.test.js
```

These checks load plugins without connecting to WhatsApp or calling providers.
Media tests use local files and require FFmpeg/ffprobe. Live pairing, external
APIs, and remote database operation need separate integration verification.
