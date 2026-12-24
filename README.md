# ROCCKY BOT

An ESM WhatsApp bot with group moderation, downloaders, media/sticker tools,
interactive menus, quizzes, and AI conversations. Based on Starseed by Lia Wynn /
Starfall Co. Ltd.; see [LICENSE](LICENSE).

Use **Node.js >=22.12** (Node 24 LTS recommended), **Bun 1.4.4** for the committed
lockfile, and **FFmpeg/ffprobe** on PATH.

```sh
bun install --frozen-lockfile
cp -n config.js.example config.js
# Edit config.js privately: owner/bot numbers, pairing mode, provider credentials.
npm run start:node
```

### Konfigurasi wajib sebelum start

`config.js.example` hanya berisi placeholder. Setelah menyalinnya ke
`config.js` (gitignored, jangan di-commit), isi minimal:

- `ownerNumber`: nomor WhatsApp owner, format internasional digit saja tanpa
  `+`/spasi (mis. diawali `628` untuk Indonesia). Bot **menolak start**
  sebelum konek WhatsApp bila `ownerNumber` kosong, masih placeholder, atau
  tidak valid, dan keluar dengan status 78 agar supervisor tidak me-restart
  dalam loop. Placeholder contoh tidak pernah menjadi owner siapa pun.
  Import config untuk `npm run check`/`npm test` offline tetap jalan.
- `botNumber`: nomor bot, wajib diganti bila `pairingCode: true`.
- Field secret lain (`apiUser`/`apiSecret` untuk anti-porn)
  dikosongkan di contoh; isi hanya di `config.js` lokal Anda.

### AI gateway (chatbot)

Chatbot memanggil provider AI langsung via HTTPS melalui
`lib/ai-gateway.js` — tanpa proxy HTTP plaintext, dan media pengguna tidak
di-upload otomatis oleh chatbot. Atur di blok `aiGateway` pada `config.js`:

- `apiKey`: key provider Anda. Hanya di `config.js` lokal (gitignored),
  jangan pernah menulis key asli di `config.js.example` atau repo.
- `model`: nama model di provider Anda. Bila `apiKey` atau `model` kosong/
  placeholder, chatbot nonaktif secara aman dan fitur lain tetap jalan.
- `endpoint`: base URL provider, mis. `https://api.openai.com/v1`. Klien
  menambahkan path sesuai `apiType`, atau memakai endpoint apa adanya bila
  sudah berakhiran path tersebut. Wajib HTTPS; `http` hanya untuk
  `localhost` saat development.
- `apiType`: `'chat-completions'` (POST `.../v1/chat/completions`) atau
  `'responses'` (POST `.../v1/responses`), sesuaikan dengan API provider.
- `timeoutMs` dan `maxResponseBytes`: batas waktu dan ukuran respons.
- Setiap jawaban chatbot memotong 1 limit (partner/owner bebas biaya;
  limit dikembalikan bila gateway gagal atau jawaban kosong).
- Owner bisa mengoverride `model`/`endpoint`/`apiType` dari chat
  (`setmodel <nama>`, `setendpoint <url>`, `setapitype <tipe>`, status
  `aisetting`, reset `aisetting reset`); override persisten di database dan
  dipakai semua jalur AI. `apiKey` tidak bisa diatur lewat chat dan tidak
  pernah ditampilkan. Persona diatur dengan `setinstruction <teks>`.
- Setting aman lain (nama bot, footer, limit default, timeout, prefix, dll.)
  bisa dioverride owner lewat `setting` / `setconfig <key> <value>` /
  `resetconfig <key>`; secret, nomor owner/bot, path file, dan
  `databaseUrl` sengaja tidak masuk whitelist.

> **Tindak lanjut keamanan:** versi lama `config.js.example` pernah berisi
> nilai nyata (nomor dan nilai mirip API key). Menghapusnya dari file tidak
> menghapusnya dari riwayat git, jadi pemilik harus **merotasi/mencabut**
> key lama itu di provider-nya dan menganggapnya bocor sampai terbukti
> sebaliknya.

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
files, and database snapshots private. The Docker image is multi-stage, runs
as the non-root `node` user (uid 1000), and excludes `config.js`; mount it
read-only plus the state paths (`session/`, `temp/`, `storage/`,
`database.json`, `store.json`) writable by uid 1000 — see the `docker run`
example in the `Dockerfile` header. There is deliberately no Docker
healthcheck: the bot has no HTTP readiness endpoint, so process exit plus a
restart policy is the honest signal. PM2 (pinned in `install.sh`) uses
`ecosystem.config.cjs`; Docker/Nixpacks do not use PM2 because `index.js`
already supervises the worker. Owner commands `updatesc`/`saveplugin` write
source files, so they fail inside the read-only container by design — deploy
updates by rebuilding the image. Outside Docker, `updatesc` stages and
syntax-checks the download before applying with backup/rollback, and never
overwrites `config.js`, session, database, or media. The direct launcher is `index.js`; the existing manual
bot workflow currently references a sibling recovery script outside this checkout
and is not a verified launch path.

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
termasuk `limit: false` atau `0` untuk pengecualian. Event pasif tidak dikenai biaya kategori, kecuali chatbot dan
unduhan otomatis: keduanya memotong 1 limit per permintaan yang benar-benar
diproses untuk pengguna non-partner (chatbot mengembalikan limitnya bila
gateway gagal, dan punya cooldown singkat per pengirim). Setelah memperbarui kode atau konfigurasi, restart worker.

```text
index.js / socket.js     supervised launcher / WhatsApp worker
config.js                operator configuration
lib/                     events, dispatch, serialization, persistence, transport
  functions/             shared helpers (#func), including local image tools
  scrapers/              downloader and AI providers (#scrap), including ImageTools.org and YouTube/social fallbacks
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

## ImageTools.org (WhatsApp)

Fitur ini mengikuti katalog/kontrak publik dari [gist ImageTools.org](https://gist.github.com/ayashiiiyo/51eab4fab66faf87238d15958eccba2d); implementasi lokal ditulis sendiri. Katalog mencakup 49 tool, 6 kategori, 21 tautan konversi dan 6 bahasa.

- `.imagetools` / `.imgtools`: bantuan, kategori, pencarian (`.imagetools cari resize`), detail (`.imagetools info grayscale`) dan `.imagetools formats`.
- `.imgedit <tool> [opsi]`: kirim gambar dengan caption atau balas gambar. Contoh: `.imgedit grayscale`, `.imgedit resize 800x600`, `.imgedit brightness 25`, `.imgedit convert webp 85`. 40 operasi lokal tersedia; gambar tidak diunggah.
- `.imgedit compare` / `.imgedit composite 10 20`: kirim gambar kedua dengan caption sambil membalas gambar pertama, atau gunakan `--url <gambar-kedua>`.
- `.gallery <url>`: daftar 10 gambar per halaman; `.gallery <url> --page 2`; `.gallery <url> --send 1,3-4` mengirim maksimal 3 gambar. Bisa membalas pesan yang berisi URL. Alias khusus: `.pinterestimg`, `.redditimg`, `.twitterimg`.
- `.ytthumb <url|id> [max|sd|hq|mq|default|list]`: unduh thumbnail terbaik yang tersedia atau tampilkan 5 tautan; fallback otomatis ke ukuran lebih kecil.

Input raster: PNG/JPEG/WebP/GIF/TIFF/AVIF (frame pertama untuk GIF), maksimal 8 MB, 4 juta piksel dan 2048 px per sisi. Sharp dimuat lazily, edit global diserialkan (satu aktif), dan antrean dibatasi agar panel tetap ringan. Output default PNG; konversi lokal: PNG, JPG/JPEG, WebP, AVIF, GIF, TIFF, BMP dan PPM. `strip-metadata` mendukung PNG/JPEG tanpa mengubah piksel. `deskew`, `rescale`, `oil-paint` dan `annotate` ditandai tidak tersedia; JXL/HEIC/ICO/SVG/TGA tidak di-encode lokal. `compare` hanya kemiripan RGB; `canny-edge`, `sketch` dan `charcoal` adalah perkiraan. Galeri memakai API anonim ImageTools; Pinterest/Reddit/Twitter menggunakan extractor bersama dan ketersediaan situs bisa berubah.

## Mindgrasp — tool belajar AI (WhatsApp)

Satu plugin AI (`plugins/ai/mindgrasp.js`, kategori `ai`, 1 limit per perintah) untuk tool belajar Mindgrasp. Ketik `.mindgrasp` untuk menu interaktif (daftar tool + teks fallback).

- Ringkasan & catatan: `.ringkas` (ringkasan teks/artikel/video/file), `.catatan`, `.flashcard`, `.transkripyt` (hanya URL YouTube).
- Kuis & latihan: `.quizmaker`, `.soal`, `.latihan` — soal dan opsi dikirim dulu, kunci jawaban + penjelasan terpisah di akhir.
- Tulis & perbaiki: `.parafrase`, `.grammar`, `.plagiat`, `.akademik`, `.esai`, `.tesis`.
- Bantu belajar: `.pr` (bantuan PR) dan `.math` (pemecah matematika).
- Alias tersembunyi: `.summarize`, `.notes`, `.buatkuis`, `.paraphrase`, `.plagiarism`, `.homework`, `.matematika`, `.questiongen`, `.practicetest`, `.essay`, `.thesis`, `.academic`, `.transcribe`.

Input bisa teks, URL artikel/YouTube/Vimeo, balasan (reply) ke pesan teks/file, atau file dengan caption perintah (pdf, docx, doc, pptx, ppt, txt, epub, jpg, jpeg, png, webp, heic, gif, mp3, m4a, aac, wav, flac, ogg, mp4, mov, avi, webm, mkv; maks. 20 MB). Jika membalas file sambil menulis teks singkat, file-nya yang diproses. Opsi: `--lang en` untuk bahasa hasil (default `id`) dan `--jumlah 10` (1–20) untuk `.quizmaker`/`.soal`/`.latihan`, contoh: `.quizmaker Materi tata surya --jumlah 10 --lang en`. Hasil panjang dipecah menjadi beberapa pesan berpenanda bagian, tidak dipotong diam-diam.

⚠️ Input (teks/URL/file) dikirim ke Mindgrasp untuk diproses — jangan kirim data sensitif. Kuota guest Mindgrasp hanya 2x per tool per 24 jam dan terikat IP bot yang dipakai bersama, jadi bisa cepat habis oleh pengguna lain; kegagalan kuota/provider dilaporkan apa adanya. `.plagiat` adalah ulasan orisinalitas oleh AI, bukan pengecekan ke database plagiarisme.

## Downloader YouTube & sosial (WhatsApp)

Implementasi lokal mengikuti kontrak publik [real-y2mate](https://gist.github.com/ayashiiiyo/daddfb223db6bcc2e73117456b6f3111) dan [YTDownloaderHub](https://gist.github.com/ayashiiiyo/71c79c36075461103030263ec7b807e7); tidak menambah dependency atau browser ke runtime.

- `.ytmp3 <url|id> [format] [bitrate]` dan `.ytmp4 <url|id> [format] [kualitas]` berada dalam satu plugin, kategori `download`. Alias lama `.yta` / `.ytaudio`, `.ytv` / `.ytvideo` / `.ytmp4dl` / `.ytdl` tetap tersedia. Contoh: `.ytmp3 https://youtu.be/jNQXAC9IVRw 192k`, `.ytmp4 https://youtu.be/jNQXAC9IVRw 720p`. MP4 default 720p; `auto`, `highest` dan `list` tersedia.
- `.ytinfo <url|id>`: metadata; tambahkan `--policy` untuk gerbang aplikasi dan `--blocked` untuk DMCA. `.ytformats`: katalog audio MP3/WAV/M4A/OGG/Opus/FLAC dan video MP4/WEBM/MKV 144p–2160p.
- `.ytplaylist <url|id>`: daftar 10 item per halaman; `--page 2`, `--send 1,3-4` mengunduh maksimal 3 item (default MP3), `--video` untuk MP4. `.ytmulti <url1> <url2> [--audio]`: maksimal 3 URL. `.ytcut <url> 00:10 00:25`: potongan MP4 maksimal 60 detik, memakai FFmpeg lokal.
- `.ytstatus [--features] [--vpn] [--pricing]`: kesehatan Hub dan opsi diagnostik real-y2mate. `.socialdl <url> [--info] [--audio] [--format mp3|m4a|mp4]`: Facebook, Instagram, X/Twitter, Pinterest, Reddit dan YouTube; `.reddit <url>` juga tersedia. TikTok memakai TikWM Rocky, bukan Hub.

Tiap scraper berdiri sendiri dalam satu file di `lib/scrapers/`; urutan cadangan diatur `downloader.js`.

| Platform | Sumber utama | Cadangan |
| --- | --- | --- |
| YouTube | real-y2mate | VidSave, Y2Mate, YTDownloaderHub, SaveFrom (MP4/MP3) |
| Facebook | halaman Facebook | FDownloader.net, fdown.vn |
| Instagram | halaman Instagram, lalu embed | YTDownloaderHub |
| X/Twitter | FxTwitter, lalu vxTwitter | YTDownloaderHub |
| Pinterest | API pin, lalu halaman pin | YTDownloaderHub |
| Reddit | halaman embed Reddit | YTDownloaderHub |
| TikTok | TikWM | SaveTik, SnapTik |
| CapCut, Douyin, Google Drive, MediaFire, Videy | situs aslinya | tidak ada |

Hanya konten publik yang didukung. Y2Mate memberi MP4 720p, jadi kualitas lain meminta YTDownloaderHub lebih dulu, yang bisa butuh sampai 3 menit. Penyedia YouTube dapat menolak IP tertentu, sehingga hasilnya bisa berbeda antar server. Bot mengikuti `maxDownloadBytes` (default 32 MB); file Google Drive/MediaFire yang lebih besar dibalas dengan tautan unduhnya. Tautan unduhan bersifat sementara.

### Facebook

Semua unduhan Facebook (`.fb`, `.socialdl`, unduh otomatis) membaca halaman publik Facebook (MP4 360p/720p dan audio M4A). Bila gagal, atau bila diminta di atas 720p, bot mencoba FDownloader.net, lalu fdown.vn.

- `.facebook` / `.fb <url> [360p|720p|1080p|highest]`: video, reels, dan story. Bawaan 720p atau yang terdekat. Kualitas bertanda render digabung di server penyedia sehingga lebih lama.
- `.fbmp3 <url> [128|192|256|320]`: MP3; `.fbvn <url>`: voice note.
- `.fb <url> list`: pratinjau dan daftar semua kualitas yang bisa dipilih.
- `.fbprivate <url> [720p|mp3]`: video privat, hanya di chat pribadi. Balas file `.html`/`.txt` berisi source halaman (Ctrl+U) dari browser yang sudah login. Bot membacanya sendiri lebih dulu; hanya bila gagal, source dikirim ke FDownloader.net. Token sesi dihapus sebelum source dikirim ke FDownloader.net, tetapi isi lainnya tetap terkirim; gunakan hanya bila setuju. Source ini tidak pernah dikirim ke fdown.vn.

FDownloader.net memakai Cloudflare dan memblokir sebagian IP datacenter, termasuk GitHub Actions. fdown.vn juga menolak permintaan non-browser dari GitHub Actions (403), dan halaman webnya memakai header kunci serta respons terenkripsi. Bot tidak meniru mekanisme itu; bila kedua situs menolak, alasannya ditampilkan. Uji masing-masing dari server bot dengan:

```sh
node -e "import('./lib/scrapers/fdownloader.js').then(m => m.fDownloader.info(process.argv[1])).then(console.log, e => console.error(e.code, e.message))" "https://www.facebook.com/share/v/..."
node -e "import('./lib/scrapers/fdown.js').then(m => m.fdown.info(process.argv[1])).then(console.log, e => console.error(e.code, e.message))" "https://www.facebook.com/share/v/..."
```

## Chromium di GitHub Actions

Workflow [Chromium scraping and testing](.github/workflows/chromium.yml) berjalan pada push `main`/`arena/**`, pull request, manual dispatch, dan `workflow_call`. Bot diuji terlebih dahulu tanpa Chromium. Setelah itu workflow saja memasang paket terisolasi di `.github/chromium/`, menjalankan tes browser dan smoke offline; artefak `result.json`/`screenshot.png` disimpan 7 hari. Pada manual/reusable run, isi `url` publik dan opsional `selector` CSS untuk scraping halaman nyata; hasil tambahan tersimpan di `artifacts/chromium/manual/`. Tidak ada secret atau sesi WhatsApp yang dipakai.

Chromium tidak ada di `package.json`/`bun.lock` root, tidak dimuat bot, dan tidak perlu dipasang di panel Pterodactyl. URL pribadi/lokal diblokir secara default; fixture CI memakai izin lokal eksplisit. Perintah ekuivalen yang dijalankan workflow (bukan untuk panel):

```sh
bun install --cwd .github/chromium --frozen-lockfile
npm --prefix .github/chromium run test
npm --prefix .github/chromium run smoke
```
