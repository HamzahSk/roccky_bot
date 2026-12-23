# Panduan khusus agen Arena — ROCCKY BOT

Dokumen ini melengkapi [AGENTS.md](AGENTS.md). Gunakan keduanya; jika ada instruksi
baru dari pengguna untuk tugas aktif, utamakan instruksi itu. Panduan ini bukan
pengganti kontrak runtime atau izin untuk mengubah fitur yang tidak diminta.

## Cara kerja di Arena

- Periksa status Git dan baca implementasi terkait sebelum mengedit. Kerjakan di
  branch aktif yang diberikan Arena; jangan berpindah, membuat, atau mengganti
  nama branch lain. Jangan push, membuat PR, atau merge tanpa diminta; perubahan
  lokal tersimpan otomatis. Jika diminta, gunakan branch aktif dan verifikasi
  hasilnya di GitHub.
- Fokus pada permintaan. Jangan mengubah fitur bot lain, menghapus alias, mengganti
  kategori lama, atau melakukan refactor besar tanpa alasan dan persetujuan.
  Jangan menambah banyak file: gunakan file, helper, scraper, dan tes yang sudah
  ada jika sesuai. File baru boleh jika memang diperlukan; jelaskan alasannya.
- Jangan menyimpan kredensial, sesi WhatsApp, data pengguna, atau konfigurasi lokal
  di Git. `config.js` diabaikan; contoh yang dilacak adalah `config.js.example`.
  Jangan meminta token atau kata sandi pengguna di chat.

## Plugin dan respons bot

1. Tempatkan plugin di folder kategori yang sesuai dan set `category` yang tepat
   untuk command terlihat. Semua perintah unduhan masuk `plugins/download/` dan
   `category: 'download'`; pencarian/eksplorasi masuk `explore`, utilitas masuk
   `tools`, pembuatan media masuk `maker`, dan seterusnya sesuai kategori yang
   sudah ada. Jangan mengganti nama kategori tampilan yang sudah dipakai.
2. Satu file plugin boleh berisi beberapa command. Untuk handler yang sama gunakan
   `command: ['a', 'b']`; alias disimpan di `hidden`. Untuk handler terkait yang
   berbeda gunakan default array. Jika fitur dan kategorinya sama, gabungkan ke
   file plugin terkait, bukan satu file per command, alias, atau provider. Contoh
   yang sudah ada: `plugins/download/youtube-audio.js` memuat `ytmp3` dan `ytmp4`.
   Plugin baru untuk fitur/kategori berbeda boleh dibuat bila memang diperlukan.
3. Periksa alias, permission, limit, dan pemanggil sebelum mengedit. Jangan membuat
   command duplikat atau menghapus alias lama. Helper bersama masuk `lib/`; jangan
   membuat file helper di `plugins/` yang tidak mengekspor plugin valid.
4. Untuk provider eksternal, pertahankan yang sudah berfungsi dan pakai fallback
   jika ada alternatif yang layak. Coba provider berikutnya untuk kegagalan yang
   sesuai, dengan timeout/batas yang masuk akal; jangan mengulang tanpa batas,
   menyembunyikan kegagalan, atau mengganti provider lama secara diam-diam.
   Jika tidak ada fallback yang layak atau pengguna meminta pengecualian, jelaskan
   keterbatasannya, bukan mengklaim semuanya selalu berfungsi.
5. Pastikan respons fitur yang relevan interaktif: gunakan thumbnail/pratinjau,
   tombol, daftar, kartu, atau reaksi/quoted reply sesuai konteks. Gunakan helper
   yang sudah ada: `sock.sendInteractiveMessage`, `sock.sendButton`, `sock.sendList`,
   `sock.sendCard`, atau `sock.sendCarousel`. Beri `fallbackText` yang tetap memuat
   petunjuk/command; jika helper tidak tersedia atau gagal, gunakan `sock.sendText`
   atau `m.reply`. Jangan memaksa tombol pada respons teknis singkat; jangan
   menghapus interaksi yang sudah berfungsi. Jangan membuat UI atau dependency baru
   hanya untuk mengganti helper yang sudah ada.

Contoh tombol di dalam handler; `text` diasumsikan sudah divalidasi sebagai URL
dan `isPrefix` berasal dari context plugin:

```js
const url = text.trim(), prefix = isPrefix || ''
await sock.sendButton(m.chat, {
   text: 'Pilih format unduhan:',
   buttons: [{ type: 'reply', displayText: 'MP3', id: `${prefix}ytmp3 ${url}` }],
   fallbackText: `Gunakan ${prefix}ytmp3 ${url} untuk audio.`,
   quoted: m
})
```

## Emulator, browser, dan GitHub Actions

- Jika perlu emulator/browser untuk menguji scraping atau perilaku visual, gunakan
  workflow GitHub Actions. Untuk Chromium, pakai workflow utama
  [Chromium scraping and testing](.github/workflows/chromium.yml); browser dan
  dependensinya tetap terisolasi di `.github/chromium/`, bukan runtime bot,
  `package.json` root, atau `bun.lock` root. Jangan mengimpor browser tooling dari
  `lib/`, `plugins/`, atau script runtime.
- Workflow Chromium berjalan pada push `main`/`arena/**`, pull request, dan manual
  (`workflow_dispatch`); juga mendukung `workflow_call`. Untuk tes target publik,
  input manual `url` dan opsional `selector` bisa dipakai. Jika perlu menjalankan
  workflow setelah perubahan dipush, contoh:
  `gh workflow run chromium.yml --ref "$BRANCH" -f url="$PUBLIC_URL"`.
  Tambahkan `-f selector="$CSS_SELECTOR"` jika diperlukan. Gunakan ID run yang
  benar dari `gh run list --workflow chromium.yml`; pantau dengan
  `gh run watch RUN_ID --exit-status`. Hasil tersedia sebagai artefak `result.json`
  dan `screenshot.png` bila scraping berhasil.
- Chromium CI menguji browser/scraping; ini bukan emulator WhatsApp atau bukti
  pairing, pengiriman pesan nyata, atau operasi database produksi. Untuk logika
  bot gunakan tes offline/mock dan fake socket; jangan mengklaim integrasi live
  dari tes tersebut. Jika benar-benar perlu emulator lain, tambahkan/gunakan
  workflow CI khusus yang terisolasi, bukan dependency runtime, dan jelaskan
  cakupannya.
- IP GitHub Actions bisa diblokir situs/provider (403/429, CAPTCHA, geo-block, atau
  batas jaringan). Kegagalan live di CI bukan otomatis bukti fitur rusak; fitur
  mungkin bekerja di hosting normal, tetapi jangan menyatakannya pasti sampai
  terverifikasi di sana. Catat status/error dan bedakan tes offline, CI, dan live
  di hosting. Jangan mengakali blokir dengan proxy, kredensial, atau mematikan
  proteksi tanpa persetujuan; pertahankan fallback yang layak.

## Validasi dan laporan

- Untuk perubahan kode: `npm run check`, `npm run check:plugins`, `npm test`,
  dan `git diff --check`. Jika relevan: `bun scripts/check-plugins.mjs` dan tes
  Bun yang sesuai; media butuh FFmpeg/ffprobe. Untuk perubahan dokumentasi saja,
  periksa tautan relatif, diff, dan jangan mengklaim tes yang tidak dijalankan.
- Periksa alias/kategori, fallback, pesan interaktif, dan file yang benar-benar
  berubah. Jangan menyatakan "berfungsi" untuk layanan live yang belum diuji.
  Laporan akhir singkat: apa yang diubah, apa yang terverifikasi, dan batasan yang
  masih ada, jika relevan.
