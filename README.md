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

### Backend agent: ChatGPT pengguna / AI gateway owner

Pengguna biasa otomatis memakai **ChatGPT akunnya sendiri** (sesi
`.chatgpt` terenkripsi per pengguna; belum login diarahkan login di chat
pribadi, limit tidak terpotong — kunci gateway owner tidak dipakai orang
lain kecuali owner menyalakan `.agent backend fallback on`). Owner bisa
memilih backend untuk dirinya: `.agent backend chatgpt/gateway/auto`
(auto = ChatGPT bila login, selain itu gateway), persisten. Backend
ChatGPT (`lib/agent-chatgpt.js`) men-stream thinking asli ChatGPT
realtime (channel analysis/thoughts; tanpa reasoning hanya status
berpikir + teks jawaban yang di-stream), memakai tools lewat protokol
JSON satu-tool-per-giliran (semua tools agent, hasil tool dikirim balik
di percakapan yang sama; JSON tool tidak pernah tampil ke pengguna —
stream ditahan/diklasifikasi, JSON terpotong diminta ulang sekali,
jawaban akhir tidak pernah JSON mentah), gambar hasil generate ChatGPT
diteruskan ke WhatsApp (hint picture_v2 untuk permintaan gambar), dan
gambar/stiker dikutip diunggah sebagai
attachment ChatGPT akun pengguna (gagal upload tetap convert lewat
tools). Percakapan ChatGPT agent terpisah per chat+pengguna, tidak
mencampuri `.chatgpt`/`.chatgpt auto`.

Backend gateway memanggil provider AI langsung via HTTPS melalui
`lib/ai-gateway.js` — tanpa proxy HTTP plaintext. Atur di blok
`aiGateway` pada `config.js`:

- `apiKey`: key provider Anda. Hanya di `config.js` lokal (gitignored),
  jangan pernah menulis key asli di `config.js.example` atau repo.
- `model`: nama model di provider Anda. Bila `apiKey` atau `model` kosong/
  placeholder, agent nonaktif secara aman dan fitur lain tetap jalan.
- `endpoint`: base URL provider (`https://api.openai.com/v1`) atau path
  penuh (`.../v1/chat/completions` / `.../v1/responses`); segmen tidak
  digandakan. Wajib HTTPS; `http` hanya untuk `localhost` saat development.
- `apiType`: `'auto'` (default; menebak dari path penuh, dan bila HTTP 404
  mencoba bentuk lain sekali lalu mengingat yang berhasil), atau eksplisit
  `'chat'`/`'chat-completions'` / `'responses'` yang dihormati persis dan
  tidak diganti diam-diam. Error HTTP menyebut host+path, status, dan
  potongan respons provider yang tersanitasi (tanpa apiKey).
- `timeoutMs` dan `maxResponseBytes`: batas waktu dan ukuran respons.
- `streamThinking` (default `true`): agent men-stream SSE dan menampilkan
  thinking/reasoning asli dari provider secara realtime (diedit langsung di
  pesan progres, label 💭, ekor maks ~1500 karakter, edit ter-throttle).
  Chat Completions membaca `reasoning_content`/`reasoning`/`thinking`
  (mis. NVIDIA Nemotron), Responses membaca reasoning summary delta.
  Provider tanpa reasoning hanya menampilkan status berpikir (thinking tidak
  dikarang); stream yang ditolak 400/404 jatuh ke non-streaming sekali.
  Owner bisa toggle `.agent thinking on/off/reset`.
- Setiap jawaban agent memotong 1 limit (partner/owner bebas biaya;
  limit dikembalikan bila backend gagal atau jawaban kosong).
- Owner bisa mengoverride `model`/`endpoint`/`apiType` dari chat
  (`setmodel <nama>`, `setendpoint <url>`, `setapitype <tipe>`, status
  `aisetting`, reset `aisetting reset`); override persisten di database dan
  dipakai semua jalur AI. `apiKey` tidak bisa diatur lewat chat dan tidak
  pernah ditampilkan. Aturan agent ada di file `AGENT.md` (`.agent rules/reload`); instruksi tambahan owner: `.agent instruction <teks>`. Mode dinyalakan owner dengan `.agent on/off` (migrasi: setting lama yang on menjadi agent on). Agent on merespons tanpa command/prefix (pribadi: semua pesan; grup: mention/quote bot agar tidak spam) dengan sesi percakapan persisten per chat seperti side chat — riwayat tiap chat terpisah, bertahan restart, maks 40 pesan (lebih lama diringkas), reset otomatis setelah 6 jam idle; `.agent session` melihat sesi chat ini, `.agent new` memulai sesi baru. Agent menjalankan command bot lewat listener asli sebagai pengguna (limit/premium/izin terpotong seperti manual, hasil media/list interaktif (judul baris + id) dilaporkan ke agent; pesan sintetis run_command ditandai internal sehingga tidak memicu handler passive/pesan sibuk agent sendiri), bisa menjelaskan fitur dari kode aslinya (`list_features`/`search_code`/`read_feature_code` read-only, rahasia diblokir), dan khusus owner bisa membuat plugin fitur baru (`create_feature`, konfirmasi tombol + validasi sintaks/kontrak + hot-reload). Pesan dikutip/media langsung dibaca sebagai konteks (tipe, caption, pengirim); gambar/stiker dilampirkan ke model vision (webp dikonversi PNG, maks 8MB/1024px, model non-vision yang menolak di-retry teks sekali dengan catatan jujur; vision hanya untuk melihat isi — konteks media menyertakan petunjuk aksi deterministik per tipe, jadi model non-vision tetap convert/proses lewat tools) dan media yang sama diwarisi `run_command` — mis. quote stiker + "ubah ke image" menjalankan `.toimage` dengan limit pengguna. Sesi hanya menyimpan ringkasan teks, bukan base64 media. Agent sinkron dengan SEMUA fitur asli (`lib/feature-sessions.js`, registry generik): sesi/task aktif apa pun — render CapCut/Alight Motion, learn Busuu/Duolingo, ChatGPT auto, kuis/game, form daftar, job persisten semua tipe, AFK, pengingat, mode grup/auto-download, konfirmasi agent, dan fitur baru yang mendaftar provider — masuk konteks agent tiap giliran dengan prefix asli pengguna; tombol/list/form yang baru ditekan juga tercatat, dan task yang sudah dimulai dari tombol (mis. Gas render) tidak dieksekusi ulang agent. `run_command` menolak memulai sesi/task duplikat dan mengembalikan status nyata + arahan status/gas/batal (render yang sedang berjalan tidak disarankan batal), dan dispatch passive satu pesan satu penangan: fitur berjalan sebelum agent, handler yang mengembalikan `true`/`'handled'` mengonsumsi pesan itu.
- Setting aman lain (nama bot, footer, limit default, timeout, prefix, dll.)
  bisa dioverride owner lewat `setting` / `setconfig <key> <value>` /
  `resetconfig <key>`; secret, nomor owner/bot, path file, dan
  `databaseUrl` sengaja tidak masuk whitelist.

### ChatGPT akun sendiri (`.chatgpt`)

Selain gateway, pengguna bisa login dengan cookie ChatGPT-nya sendiri
(per pengguna, terenkripsi AES-256-GCM memakai `sessionSecret` yang sama;
owner wajib mengisi `sessionSecret` dulu):

- Login hanya di chat pribadi: `.chatgpt login <cookie>` — tempel cookie
  string hasil ekspor Cookie-Editor untuk domain `chatgpt.com` (browser
  sudah login), atau kirim/quote file Netscape `.txt`. Cookie adalah kunci
  akun: jangan kirim di grup, jangan bagikan, hapus pesan cookie setelah
  login. `.chatgpt akun` status, `.chatgpt logout` menghapus cookie+sesi.
- `.chatgpt <prompt>` chat dengan konteks berlanjut (quote gambar/file
  untuk lampiran), `.chatgpt gambar <prompt>` buat gambar,
  `.chatgpt edit <prompt>` sambil quote gambar, `.chatgpt model [nama]`,
  `.chatgpt reset` percakapan baru. Sesi otomatis reset setelah idle
  6 jam. Setiap chat/gambar memotong 1 limit (partner/owner bebas,
  direfund bila gagal).
- `.chatgpt auto on/off`: mode balas otomatis hanya di chat tempat
  dinyalakan, memakai sesi pengirimnya; di grup hanya merespons
  mention/quote bot. Mode mati saat logout/cookie kedaluwarsa.
- Batas: model & kuota mengikuti akun ChatGPT pengguna (rate limit akun
  bisa kena), cookie bisa kedaluwarsa sewaktu-waktu dan harus login ulang,
  dan jalur web ChatGPT bisa berubah (sentinel/Cloudflare) sehingga fitur
  ini bisa berhenti bekerja sampai disesuaikan.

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
  `.profile` (alias `.me`, bisa mention/quote pengguna lain) menampilkan kartu
  metadata aman: badge tier, bar EXP, peringkat, limit + reset, energi, status
  premium (sisa hari/permanen), command dipakai, warning grup, AFK, tanggal
  terdaftar/terakhir aktif bila tercatat, dengan tombol Beli Premium/Claim/
  Leaderboard/Transfer dan fallback teks. Nomor pengguna lain hanya sebagai
  mention; nomor sendiri tersamar; JID/LID mentah dan data sesi tidak tampil.
- `.daftar`: form pendaftaran native WhatsApp (a2ui_form multi-step:
  data diri, pilihan minat, catatan) — ketuk tombol "Isi Form", jawaban
  langsung masuk ke bot tanpa browser/Worker/config tambahan. Form
  berlaku 15 menit, sekali pakai, cooldown 1x/menit; data tersimpan di
  bot, owner melihat dengan `.daftar list`. Fallback manual:
  `.daftar Nama|Kota|2000-01-31|Minat|Catatan`. (Jalur lama mini app
  aiRich + relay Cloudflare di `workers/form-relay/` dipertahankan
  sebagai legacy; WebView WhatsApp terbukti live tidak bisa membuka
  WebSocket form-nya.)
- `.buyprem`: pilih paket premium 7/30/90 hari/permanen lewat list interaktif,
  lalu hubungi owner (tautan wa.me + info pembayaran dari setting) untuk
  pembayaran; permintaan tercatat pending dan owner mengaktifkan manual.
  Owner: `.addprem @pengguna <hari|permanen>`, `.delprem`, `.cekprem`,
  `.listprem`, `.buyprem list` (permintaan pending), `.setpremprice
  <7|30|90|permanen> <harga>`, `.setprempayment <info>`. Harga/info pembayaran
  tersimpan di setting database, bukan hardcode. Perpanjangan menumpuk dari
  sisa masa aktif; premium permanen dikenali semua fitur; pengguna diberi
  tahu saat premium diaktifkan/diperpanjang/dicabut, dan pengingat scheduler
  existing memberi tahu sebelum/saat premium berakhir. Partner tetap memakai
  `.+premium`/`.-premium`.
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
termasuk `limit: false` atau `0` untuk pengecualian. Event pasif tidak dikenai biaya kategori, kecuali agent dan
unduhan otomatis: keduanya memotong 1 limit per permintaan yang benar-benar
diproses untuk pengguna non-partner (agent mengembalikan limitnya bila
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
`baileys` alias, `@rexxhayanasidev/elaina-baileys@1.5.1` pinned to GitHub commit `10c6b588643fa326bc01647ef44e34e431d799ca`
(panel wajib install ulang dependency setelah pull: `bun install --frozen-lockfile`).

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

## Lowongan Pintarnya (WhatsApp)

Pencarian lowongan kerja Pintarnya, kategori `explore` (1 limit). Pencarian tamu bisa tanpa akun; login bersifat opsional per pengguna.

- `.loker` — menu, contoh, dan status login. `.loker <kata kunci> [filter]`, mis. `.loker kasir --kota "jakarta pusat" --gaji 5jt`, `.loker admin --wfh --tanpa-pengalaman`. Filter: `--kota`, `--kategori`, `--gaji <5jt|5000000|5.000.000>`, `--pendidikan <S1|SMA|...>`, `--wfh`, `--parttime`, `--fulltime`, `--tanpa-pengalaman`, `--halaman <n>`. Nilai multi-kata pakai tanda kutip atau letakkan kata kunci sebelum filter. Hasil dikirim sebagai daftar interaktif (ketuk untuk lowongan serupa) dengan teks cadangan lengkap.
- `.loker kategori`, `.loker kota [nama]`, `.loker serupa <id>`.
- Akun hanya di chat pribadi: `.loker login <cookie>`, `.loker akun`, `.loker logout`. Cookie adalah kunci akunmu — jangan pernah mengirimnya di grup atau membagikannya, hapus pesan cookie setelah login, dan `logout` mencabut sesi dari bot. Cookie disimpan terenkripsi (AES-256-GCM) per pengguna dan hanya dipakai untuk pencarian akunmu sendiri ke Pintarnya; tidak pernah ditampilkan atau dicatat di log. Sesi kedaluwarsa/rusak otomatis dihapus dan diminta login ulang.
- Owner: isi `sessionSecret` di `config.js` lokal dengan string acak minimal 32 karakter (lihat `config.js.example`; tidak bisa diatur lewat chat). Bila kosong/placeholder/terlalu pendek, login ditolak dan tidak ada sesi yang disimpan (tidak ada fallback plaintext). Mengganti `sessionSecret` membuat sesi tersimpan tidak terbaca sehingga pengguna login ulang.
- Detail lowongan, melamar, dan bookmark belum tersedia karena butuh endpoint akun terverifikasi; hasil pencarian sudah memuat perusahaan, kota, gaji, tipe kerja, pendidikan, dan batas waktu.

## Busuu (WhatsApp)

Belajar bahasa Busuu, kategori `explore` (1 limit), memakai cookie sesi
pengguna sendiri:

- `.busuu` — dashboard (kursus aktif, progress, streak) dengan tombol
  Learn/Kursus/Progress. `.busuu kursus`, `.busuu progress [bahasa]`.
- `.busuu learn [bahasa]` — lesson berikutnya dikirim satu-satu sebagai
  tombol/teks WhatsApp (pilihan ganda, benar/salah, ketik jawaban, materi).
  Jawaban yang dipilih pengguna dinilai lalu **disubmit ke Busuu**, jadi
  progress akun naik; selesai lesson ditutup ringkasan skor + progress baru.
  Batal: `.busuu batal`. Tipe exercise yang butuh mikrofon/percakapan
  (speaking, roleplay, checkpoint, match-up) dilewati dengan jujur dan
  tidak disubmit sebagai benar.
- Akun hanya di chat pribadi: `.busuu login <cookie>` (header Cookie atau
  JSON Cookie-Editor; diverifikasi ke Busuu sebelum disimpan),
  `.busuu akun`, `.busuu logout`. Cookie disimpan terenkripsi (AES-256-GCM)
  per pengguna, hanya dikirim ke `api.busuu.com`, tidak pernah ditampilkan
  atau dicatat di log. Sesi kedaluwarsa/rusak otomatis dihapus.
- Owner: isi `sessionSecret` di `config.js` (string acak minimal 32
  karakter) agar login bisa disimpan; tanpa itu login ditolak.

## Duolingo (WhatsApp)

Dashboard Duolingo, kategori `tools`, memakai cookie sesi pengguna sendiri:

- `.duolingo` — dashboard akun (XP, streak + terpanjang, Plus, bahasa,
  crowns, lingots, gems) dengan tombol Progress/Courses/Achievements.
  `.duolingo progress`, `.duolingo courses` (judul/XP/crowns per kursus),
  `.duolingo achievements` (daftar kosong ditampilkan apa adanya).
  Field profil terverifikasi live 2026-12-27: 15 field
  `id,username,name,streak,totalXp,learningLanguage,fromLanguage,
  courses,achievements,streakData,currentCourseId,creationDate,hasPlus,
  lingots,gems` dari `/2017-06-30/users/{id integer dari JWT}`.
- `.duolingo leaderboard` / `.duolingo stories` — data liga tidak
  tersedia lewat API profil terverifikasi (di web pun peserta baru
  tampil setelah gabung minggu berjalan) dan stories tidak ada di
  navigasi web; bot menjawab jujur tidak tersedia dan limit tidak
  terpotong.
- Akun hanya di chat pribadi: `.duolingo login <cookie>` (header Cookie
  dari duolingo.com, harus ada `jwt_token`) atau
  `.duolingo login <email/username> <password>` (password tidak pernah
  disimpan/ditampilkan; sesi hasil login yang disimpan; bila ditolak
  captcha/blokir IP, bot mengarahkan login cookie). Sesi diverifikasi
  sebelum disimpan terenkripsi (AES-256-GCM) per pengguna; cookie
  hanya dikirim ke `www.duolingo.com` (sesi path dimulai persis
  duobot ke `android-api-cf.duolingo.com` memakai Bearer jwt +
  header Duodroid, tanpa cookie; varian www/minimal hanya pada
  HTTP 400, error akhir menyertakan potongan respons server
  tersanitasi). `.duolingo status`, `.duolingo logout`.
- `.duolingo learn` — kerjakan lesson path terbaru yang belum
  selesai (node aktif `currentCourse.pathSectioned`, bukti live
  2026-12-28; path kursus besar dibaca dengan cap khusus 16 MiB
  untuk request itu saja, request lain tetap 2 MiB; pasangan bahasa sesi dari currentCourse pemilik path (bukan pilihan lama); sesi LESSON/LEVEL_REVIEW/LEXEME_PRACTICE/UNIT_REVIEW, varian crownLevelIndex/skillId clientData + bentuk web + pathLevel dicoba sebelum GLOBAL_PRACTICE polos terakhir berlabel node tidak maju + diagnostik percobaan
  sesuai tipe node (node practice yang ditolak 400 dicoba
  GLOBAL_PRACTICE ber-skillIds node lalu LESSON anchorSkillId,
  berlabel jujur di UI), node story/chest/dll. diarahkan ke aplikasi +
  tawaran practice) seperti `.busuu learn`: soal
  satu-satu interaktif (pilihan ganda tombol/list + fallback ketik
  nomor/teks, translate/listenTap/name/completeReverseTranslation
  ketik dengan bank kata, soal pencocokan pasangan (match) ketik
  pasangannya mis. 1=a, 2=b, audio soal sebagai voice note, gambar soal
  sebagai header tombol), jawaban dinilai di chat, soal salah diulang
  sekali di akhir, tipe tak didukung (mis. speak) dilewati jujur.
  Selesai → sesi disubmit ke Duolingo (`POST`/`PUT
  /2017-06-30/sessions`): lesson path bentuk duobot (challenge
  ditandai correct/timeTaken/numHintsTapped/highlights/guess sesuai
  penilaian lokal, progressUpdates dibuang, pathLevelId +
  pathLevelSpecifics, enableBonusPoints:true; PUT www dulu, ditolak
  4xx fallback POST /batch android-api-cf + Bearer), lalu node aktif
  + totalXp diambil ulang untuk verifikasi laporan. XP respons
  bernama xpGain; submit gagal = pesan jujur XP belum naik + limit
  dikembalikan + tombol submit lagi. `.duolingo learn practice` =
  GLOBAL_PRACTICE eksplisit (latihan pengulangan, sesi utuh tanpa
  mutasi challenges + heartsLeft). Batal kapan saja
  (`.duolingo batal` atau ketik `batal`).
- `.duolingo auto [1-3]` — AI menyelesaikan 1-3 lesson path
  terbaru (node diambil ulang tiap sesi; `auto practice [1-3]` =
  latihan pengulangan) untuk kejar
  streak: jawaban pasti dari payload soal dipakai dulu, sisanya
  ditanyakan ke AI gateway bot (bukan sesi `.chatgpt` cookie);
  gateway belum dikonfigurasi/gagal = berhenti jujur + limit sesi
  sisa kembali, arahkan learn manual. Antar jawaban ada delay acak
  3-7 detik (progres menunjukkan sedang berpikir); soal dengarkan
  tanpa transkrip dilewati seperti tombol "tidak bisa mendengar
  sekarang" dan sesi tetap disubmit, jumlahnya disebut di ringkasan.
  Progres satu pesan diedit, ketik `batal` menghentikan sebelum
  submit (termasuk saat delay). Limit 1 per sesi.
  Default learn/auto menargetkan node aktif path; practice
  eksplisit berlabel latihan pengulangan.
- `.duolingo kursus` — daftar kursus akun; ketuk/ketik nomor untuk
  memilih kursus learn berikutnya (tersimpan per pengguna, kursus
  aktif akun tidak diubah; node path hanya terbaca untuk kursus
  aktif, jadi kursus non-aktif memakai practice — jadikan kursus
  aktif di aplikasi untuk lesson terbarunya). Default learn = kursus aktif
  akun; `.duolingo kursus default` kembali ke default.
- Ambil data/learn 1 limit, auto 1 limit per sesi (refund bila gagal mulai/submit gagal);
  menu/login/status/pilih kursus gratis.
  Owner: isi `sessionSecret` di `config.js` (string acak minimal 32
  karakter) agar login bisa disimpan; tanpa itu login ditolak.

## Pinterest (WhatsApp)

Downloader dan pencarian terpisah, anonim tanpa akun (1 limit):

- `.pin <url/id pin>` (kategori `download`) — unduh media terbaik pin: video MP4, gambar/GIF original, carousel/story sebagai album. Pin yang hanya tersedia sebagai stream HLS dilaporkan jujur, tidak dikirim sebagai file `.m3u8`.
- `.pinimg <kata kunci> [--jumlah 1-20]`, `.pinvid …`, `.pingif …` (kategori `explore`) — cari gambar/video/GIF; hasil daftar interaktif (ketuk untuk `.pin <id>`) dengan teks cadangan.
- `.pinstalk <username>` — profil ringkas, board, dan pin terbaru; `.pinboard <id> <url board>` isi board; `.pinmirip <url/id pin>` pin serupa (visual search dari pin yang sudah ada). Pinterest Lens upload/cari dari URL gambar butuh login, jadi tidak disediakan.

## Stalker Mobile Legends (WhatsApp)

`.mlstalk 8961254 (2201)` atau `.mlstalk 8961254 2201` (alias
`.mlbbstalk`, kategori `tools`, 1 limit) menampilkan kartu profil publik
pemain MLBB: nama/title, level, rank + poin, credit score, signature,
lokasi, likes/followers, hero/skin, kolektor + kualitas skin, afinitas,
dan terakhir login bila tersedia. Tombol Statistik/Hero Teratas/Match
Terakhir (atau `.mlstalk stats|hero|match <roleId> <zoneId>`) memakai
cache 5 menit, jadi tidak memotong limit/guest-login berulang. Data
diambil lewat protokol game resmi Moonton dengan guest login (tanpa akun
atau pihak ketiga); sesi guest berjalan satu-satu (antre singkat), dan
protokol/versi klien bisa berubah saat update game sehingga fitur dapat
berhenti sampai disesuaikan. Panel harus bisa koneksi TCP keluar ke
server Moonton (auth port 30021 dan server zone, biasanya 30103).

## Render preset Alight Motion (WhatsApp)

`.amrender <url preset>` / `.jjam <url preset>` (kategori `maker`, 1 limit)
me-render preset Alight Motion di GitHub Actions, bukan di panel. Bot
mengecek metadata preset (judul, file XML, resolusi/rasio, durasi, slot
foto/video + urutan tampil, CC/audio/creator bila terbaca dari XML
preset; hasil cek di-cache), lalu menampilkan kartu sesi. Kirim foto/video
sejumlah slot di chat yang sama dalam batas waktu sesi (default 5 menit),
atau quote media/album lama lalu ketik `add` (juga `.amrender add`;
album yang dikirim sebelum bot online tidak bisa dibaca isinya). Kirim
audio/VN/MP3 untuk mengganti audio preset (diganti dengan ffmpeg di
runner; gagal ganti audio = video tetap dikirim dengan audio preset +
catatan). Boleh kirim media lebih sedikit — slot sisa memakai media
terakhir. Mode foto bisa diganti kapan pun sebelum render berjalan
(berlaku juga untuk foto yang sudah terkirim; video tidak diubah):
ketik `mode crop` (foto memenuhi frame preset, kelebihan dipotong
tengah), `mode fit` (foto utuh + bar hitam), `mode blur` (foto utuh di
tengah, latarnya foto yang sama diblur), atau `mode normal` (apa
adanya, default) — juga lewat tombol Mode foto / `.amrender mode
<mode>`. Konfirmasi dengan `gas` / `.amrender render` (atau tombol):
pengguna free terkunci di 480p dan langsung render, premium memilih
resolusi sampai maks config (list interaktif + balas nomor), owner ada
opsi ekstra fps 60. `--res` di awal hanya preselect sesuai tier (free
yang melebihi diturunkan ke 480 + pemberitahuan). Render berjalan maks
`maxConcurrentRenders` bersamaan secara global (semua chat/user berbagi
slot yang sama); bila penuh, render masuk antrean dan posisinya
ditampilkan serta diperbarui di pesan progres — pengguna premium/partner
diprioritaskan mendahului antrean free (sesama tier urut waktu masuk),
owner bebas tanpa antre dan tidak memakan slot. Batal dengan
`.amrender batal` (termasuk saat antre, limit kembali), cek sesi dengan
`.amrender status`. Estimasi render
preset ±26 detik: 720p ±3 menit, 1080p ±7 menit (tergantung durasi
preset); hasil MP4 dikirim ke chat. Selama inspect/render, satu pesan
progres di chat diperbarui di tempat (edit pesan, di-throttle) mengikuti
tahap workflow GitHub — antre, install mesin, unduh media, render,
upload — lengkap dengan waktu berjalan dan estimasi sisa; workflow
render berjalan headless di bawah xvfb. Limit dikembalikan bila sesi
batal/kedaluwarsa atau render gagal. Foto/video/audio yang kamu kirim
di-upload sementara ke uploader publik (catbox/uguu/quax) agar mesin
render bisa mengunduhnya — jangan kirim media privat.

Setup owner:

1. Buat repo GitHub khusus render (mis. `roccky-render`), salin
   `.github/workflows/amrender.yml` dari repo bot ke repo itu (path sama).
2. Buat fine-grained PAT khusus repo render itu: **Actions: Read and
   write** + **Contents: Read-only**.
3. Isi blok `amrender` di `config.js` lokal: `githubToken` (PAT di atas)
   dan `repo` (`owner/repo` atau URL repo). Token tidak bisa diatur lewat
   chat dan tidak pernah ditampilkan/di-log. Bila belum diisi, command
   menjawab fitur belum diatur owner.

## Manus akun & task (WhatsApp)

`.manus` (alias `.manusai`, kategori `ai`) menghubungkan akun Manus
(manus.im) per user lewat cookie `session_id` (gist hazeloffc, endpoint
baca api.manus.im): `.manus akun` kredit, `.manus model` kandidat model,
`.manus sesi` daftar task, `.manus task <id>` ringkasan task. Menu gratis;
login/akun/model/sesi/task premium (limit 1, refund bila gagal;
partner/owner bebas), login cookie hanya chat pribadi, sesi terenkripsi
per user. Login temp-mail otomatis tidak tersedia: registrasi email Manus
dilindungi captcha Turnstile/hCaptcha dan sesudah kode email masih ada
verifikasi nomor HP. Membuat task baru dari bot juga tidak tersedia
(websocket chat web Manus tidak terdokumentasi).

## DeepArena generate image (WhatsApp)

`.deeparena` (alias `.arenaimg`/`.deepimg`, kategori `ai`) generate gambar
lewat DeepArena (deeparena.ai) memakai API web-nya langsung:

- Semua user: `.deeparena model` daftar model image + biaya kreditnya.
- Premium: `.deeparena gambar <prompt> [--model <kode>]` (limit 2,
  refund bila gagal; partner/owner bebas), `.deeparena login` akun
  temp-mail otomatis (email sementara + OTP, pola CapCut, provider
  TempMail.id lalu generator.email, maks. buat akun 1x/jam setelah berhasil; percobaan gagal hanya jeda 1 menit, owner/partner bebas), `.deeparena login cookie <cookie>` akun sendiri di chat
  pribadi, `.deeparena akun`, `.deeparena recreate`, `.deeparena logout`.
- Sesi per pengguna terenkripsi (`sessionSecret` wajib); server yang
  meminta captcha ditolak jujur, tidak dibypass.

## XPT chat AI (WhatsApp)

`.xpt` (kategori `ai`) chat multi-model XPT (xpt.chat) memakai API web
+ websocket streaming resminya: jawaban dan thinking provider di-edit
realtime di satu pesan.

- Menu gratis. Premium: `.xpt <pesan>` chat streaming (limit 1, refund
  bila gagal; partner/owner bebas), `.xpt model` daftar/pilih model
  akun, `.xpt baru`, `.xpt riwayat`, `.xpt akun`, `.xpt logout`.
- Login: `.xpt login` akun temp-mail otomatis (TempMail.id lalu
  generator.email, maks. buat akun 1x/jam setelah berhasil; percobaan
  gagal hanya jeda 1 menit) — catatan: XPT menolak domain temp-mail
  umum dan kirim kode dilindungi reCAPTCHA, jadi jalur ini bisa gagal
  jujur. Jalur utama akun sendiri di chat pribadi:
  `.xpt login <email> <password>` (password tidak disimpan) atau
  `.xpt login token <token>`. Sesi per pengguna terenkripsi
  (`sessionSecret` wajib), percakapan per chat tersimpan sebagai topic.

## Temp Mail generator.email (WhatsApp)

`.tempmail` (alias `.emailgen`/`.genemail`, kategori `tools`) inbox
sementara generator.email (domain `.com` dll, dari snippet HaidarCodes):
`.tempmail buat [nama] [@domain]`, `.tempmail domain`, `.tempmail inbox`,
`.tempmail baca <nomor>`, `.tempmail otp` (tunggu kode maks. 60 detik),
`.tempmail hapus`. Gratis semua user (limit 1 buat/inbox/baca/otp,
refund bila gagal; menu/domain gratis, partner/owner bebas). Inbox-nya
publik: siapa pun yang tahu alamatnya bisa membaca, jadi jangan sebar
alamatnya dan jangan pakai untuk akun penting. Provider yang sama juga
jadi fallback login OTP di `lib/temp-mail.js` (TempMail.id lalu
generator.email) untuk DeepArena dan CapCut.

## Template & render CapCut (WhatsApp)

`.capcut` / `.ccrender` (alias lama `.cc`, kategori `maker`) mencari,
menampilkan, mengunduh, dan me-render template CapCut:

- Semua user: `.capcut cari <kata>` (daftar interaktif, ketuk untuk
  detail), `.capcut detail <id/url>` (kartu metadata + tombol
  Render/Download/Stalk, gratis), `.capcut download <id/url>` (template
  gratis tanpa watermark), `.capcut stalk <creatorId>`, dan legacy
  `.capcut <url>` (preview dari URL, juga dipakai auto-download).
  Cari/download/stalk/legacy kena 1 limit manual, refund penuh bila
  gagal — termasuk penolakan template Pro.
- Render + login **khusus premium** (owner/partner bisa; free diarahkan
  ke `.buyprem`): `.capcut render <id/url>` atau `.ccrender <id/url>`
  membuka sesi kumpul foto (kartu slot, batas sesi default 5 menit),
  kirim foto JPEG/PNG maks 2 MiB per foto (yang lebih besar dicoba
  kompres otomatis sampai batas helper 8 MB/4 juta piksel) langsung atau
  quote foto/album lama + `add` (video di album dilewati; album sebelum
  bot online tidak bisa dibaca), lalu ketik `gas`. Boleh lebih sedikit dari
  slot — slot sisa memakai foto terakhir. Mode foto bisa diganti kapan
  pun sebelum render berjalan (berlaku juga untuk foto yang sudah
  terkirim): ketik `mode crop` (memenuhi frame, potong tengah),
  `mode fit` (utuh + bar hitam), `mode blur` (utuh + latar blur), atau
  `mode normal` (apa adanya, default) — juga lewat tombol Mode foto /
  `.capcut mode <mode>`; hasil proses dibatasi 2 MiB. Limit render 3
  manual, refund bila batal/kedaluwarsa/gagal; partner/owner bebas.
  `.capcut batal` / `.capcut status` mengelola sesi.
- Login akun CapCut per pengguna: `.capcut login` membuat akun temp-mail
  otomatis lewat provider TempMail.id lalu generator.email (kode OTP
  tidak pernah ditampilkan; email hanya tersamar; buat akun maks 1x/jam
  per user setelah berhasil termasuk `.capcut recreate`, percobaan gagal
  hanya jeda 1 menit, owner/partner bebas; inbox generator.email
  bersifat publik, jadi akun hasil buatannya untuk render template
  saja, bukan data penting),
  atau `.capcut login cookie <cookie>` memakai akun sendiri — hanya di
  chat pribadi, jangan pernah kirim cookie di grup, hapus pesan cookie
  setelah login. `.capcut akun` / `.capcut logout` melihat/menghapus
  sesi. Cookie/password tersimpan terenkripsi AES-256-GCM memakai
  `sessionSecret` di `config.js` (wajib diatur owner, string acak
  minimal 32 karakter; tanpa itu login ditolak, tidak ada fallback
  plaintext).
- Batasan jujur: hanya template **gratis** yang bisa di-download tanpa
  watermark/di-render; template Pro — atau status gratis yang tidak bisa
  dipastikan API — ditolak sebelum upload (akun render bukan Pro).
  Render butuh sesi stack SG CapCut; sesi region lain bisa ditolak
  CapCut (ret 1015) dan diarahkan buat ulang akun. Captcha dari CapCut
  tidak di-bypass (fail-closed): pembuatan akun/render gagal jujur dan
  limit dikembalikan. Foto sesi di-upload sementara ke uploader publik
  (catbox/uguu/quax) agar sesi pulih setelah restart — jangan kirim foto
  privat; render sendiri mengirim foto langsung ke CapCut.
- Antrean render global `capcut.maxConcurrentRenders` (default 2, semua
  chat/user berbagi slot): partner mendahului antrean premium (sesama
  tier FIFO), posisi ditampilkan/diperbarui di pesan progres, owner
  bebas tanpa antre dan tidak memakan slot. Satu pesan progres di-edit
  per fase (antre/upload/draft/render/download), hasil MP4 dikirim ke
  chat. Config di blok `capcut` pada `config.js`
  (`maxConcurrentRenders`, `sessionTimeoutMs`).

## Template Viral (WhatsApp)

`.tviral` / `.templateviral` (kategori `maker`) menelusuri katalog
[templateviral.web.id](https://templateviral.web.id) — preset Alight
Motion + template CapCut — dari halaman publiknya saja (SSR +
`window.__TV_INITIAL__` + cover/preview publik; endpoint JSON tertutup
tidak dipakai):

- `.tviral` menu interaktif; `.tviral am [facet] [halaman]` /
  `.tviral capcut [facet] [halaman]` daftar interaktif (facet contoh
  `3-foto`, `9-16`); `.tviral cari <kata>` cari judul;
  `.tviral detail <id/url>` (atau `.tviral <id>`) kartu metadata +
  cover + tombol Preview/Render/Terkait; `.tviral preview <id>` video
  preview; `.tviral terkait <id>`; `.tviral acak [am|capcut]`.
  Browse/cari/preview/acak kena 1 limit manual (refund bila gagal),
  menu/detail/terkait gratis, partner/owner bebas.
- Integrasi render `.tviral render <id>`: halaman publik Template
  Viral tidak membuka link preset alight.link maupun template_id
  CapCut, jadi render tidak bisa langsung dari id itu. Template
  CapCut dipadankan dari judul ke pencarian `.capcut` — padanan kuat
  yang bukan Pro dapat tombol render yang masuk handler `.capcut`
  asli (premium, limit 3, antrean global), selain itu tombol
  `.capcut cari <judul>` + preview/editor. Preset Alight Motion
  diarahkan ke render asli `.jjam <link preset>` bila kamu punya link
  presetnya (kumpul media, mode foto, resolusi per tier, antrean).

## Pemulihan task setelah restart

Task berdurasi panjang dicatat sebagai job persisten di database sebelum
kerja eksternal dimulai, jadi restart bot/panel di tengah jalan tidak lagi
menghilangkan permintaanmu. Saat bot terhubung lagi, task yang terputus
dilanjutkan otomatis dan hasilnya tetap dikirim ke chat asal:

- **Render Alight Motion** (`.amrender`/`.jjam`): sesi inspect, kumpul
  media (media di-upload saat diterima agar URL-nya tercatat), antre, dan
  render dilanjutkan; render yang sudah jalan di GitHub di-polling dari
  run yang sama, bukan di-dispatch ulang.
- **Download sosial & auto-download**: resolve + unduh diulang dari URL
  yang sama.
- **ChatGPT** (`.chatgpt` chat/gambar/edit): permintaan dijalankan ulang
  sekali memakai sesi terenkripsimu (cookie tidak pernah masuk catatan
  job). Lampiran media yang belum terkirim hilang saat restart dan akan
  diberitahukan jujur.
- **Mindgrasp**: task provider yang sudah dibuat cukup di-polling ulang
  tanpa membakar kuota guest lagi.
- **Render CapCut** (`.capcut`/`.ccrender`): sesi kumpul foto (foto yang
  sudah ter-upload), antrean (prioritas + waktu masuk awal), dan render
  dilanjutkan; task render yang sudah dibuat di CapCut di-polling dari
  task yang sama, bukan dibuat ulang. Catatan job tidak berisi
  cookie/password/email — sesi terenkripsi tetap di record pengguna.

Job yang kedaluwarsa (6–24 jam tergantung fitur), gagal dipulihkan
setelah beberapa kali restart, atau tidak bisa dilanjutkan akan
diberitahukan ke chat asal dan limit-nya dikembalikan. Owner bisa melihat
dan membatalkan job yang menunggu pemulihan dengan `.jobs` /
`.jobs batal <id>`.

## MCP server (kendali bot oleh AI agent)

Bot punya endpoint MCP (Model Context Protocol) streamable HTTP yang nempel
di proses worker yang sama — tanpa proses/sesi WhatsApp tambahan, jadi
ringan untuk panel spek kecil. AI agent (Claude Code, Cursor, dsb.) bisa
menjalankan command bot, mengirim pesan/media, melihat info grup, membaca
pesan masuk terakhir, dan mengatur config whitelist owner lewat tools:
`bot_status`, `list_commands`, `run_command`, `send_message`, `send_media`,
`group_info`, `group_members`, `recent_messages`, `get_settings`,
`set_setting`. `run_command` menjalankan command seolah dari owner ke chat
tujuan (balasannya benar-benar terkirim ke chat itu); command baca/tulis
plugin (`getplugin`/`saveplugin`/`delplugin`), `backup`/`restore`/
`updatesc`, dan `restart` diblokir lewat MCP.

Mati secara default. Cara aktifkan di panel Pterodactyl:

1. Tambah satu alokasi port di panel, catat IP dan port-nya.
2. Di `config.js` lokal isi blok `mcp`: `enabled: true`, `host: '0.0.0.0'`,
   `port: <port alokasi>`, `token: '<string acak panjang, minimal 24
   karakter>'`. Server tidak start bila token kosong/placeholder/terlalu
   pendek, dan port yang bentrok tidak menjatuhkan bot.
3. Restart bot, lalu sambungkan MCP client ke
   `http://<IP-panel>:<port-alokasi>/mcp` dengan header
   `Authorization: Bearer <token>`. Contoh konfigurasi client generik:

```json
{
  "mcpServers": {
    "roccky-bot": {
      "url": "http://IP-PANEL:PORT-ALOKASI/mcp",
      "headers": { "Authorization": "Bearer TOKEN-ANDA" }
    }
  }
}
```

**Peringatan keamanan:** siapa pun yang memegang token setara owner bot.
Lewat IP publik + HTTP polos token bisa disadap di jaringan — gunakan token
sangat panjang, rotasi bila bocor, dan bila memungkinkan letakkan di
belakang tunnel/reverse proxy HTTPS (cloudflared/Tailscale) dengan
`host: '127.0.0.1'`. Token tidak bisa diatur lewat chat dan tidak pernah
ditampilkan/di-log.

## Chromium di GitHub Actions

Workflow [Chromium scraping and testing](.github/workflows/chromium.yml) berjalan pada push `main`/`arena/**`, pull request, manual dispatch, dan `workflow_call`. Bot diuji terlebih dahulu tanpa Chromium. Setelah itu workflow saja memasang paket terisolasi di `.github/chromium/`, menjalankan tes browser dan smoke offline; artefak `result.json`/`screenshot.png` disimpan 7 hari. Pada manual/reusable run, isi `url` publik dan opsional `selector` CSS untuk scraping halaman nyata; hasil tambahan tersimpan di `artifacts/chromium/manual/`. Tidak ada secret atau sesi WhatsApp yang dipakai.

Chromium tidak ada di `package.json`/`bun.lock` root, tidak dimuat bot, dan tidak perlu dipasang di panel Pterodactyl. URL pribadi/lokal diblokir secara default; fixture CI memakai izin lokal eksplisit. Perintah ekuivalen yang dijalankan workflow (bukan untuk panel):

```sh
bun install --cwd .github/chromium --frozen-lockfile
npm --prefix .github/chromium run test
npm --prefix .github/chromium run smoke
```
