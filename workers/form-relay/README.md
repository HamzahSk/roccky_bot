# Relay form aiRich (Cloudflare Workers gratis)

> **Legacy — tidak lagi wajib untuk `.daftar`.** Form pendaftaran kini
> memakai form native WhatsApp (a2ui_form) yang jawabannya langsung
> masuk ke bot tanpa Worker/config. Relay ini dipertahankan hanya untuk
> form mini app HTML lama yang masih beredar; WebView WhatsApp terbukti
> live (2026-12-26) tidak bisa membuka WebSocket form mini app dalam
> bentuk payload apa pun. Deploy baru tidak diperlukan.

Relay WebSocket untuk form pendaftaran mini app aiRich (`.daftar` di
roccky_bot). Form di dalam bubble WhatsApp membuka `wss://` ke Worker
ini, submit diteruskan ke bot yang sedang terhubung, ack bot
diteruskan balik ke form. **Data pendaftaran tidak disimpan di
Worker** — kalau bot offline, form menerima error jujur.

Biaya: Workers Free (100 ribu request/hari) + Durable Objects SQLite
yang termasuk free plan. Subdomain `*.workers.dev` dan TLS otomatis,
tidak perlu beli domain.

Catatan trusted origin: WebView aiRich default ber-origin opaque/null
sehingga WebSocket form gagal ("Koneksi gagal") walau Worker sehat,
dan primitive trusted-origin di section biasa live-nya hang saat
submit; embedded screen bentuk builder fork pun tampil tapi timeout
di tahap membuka koneksi. Bot karena itu mengirim form sebagai
embedded screen/bottom-sheet wire persis bentuk terbukti komunitas
(body teks, screen objek mentah, `step_entries` kosong) dengan primitive
HTML ber-`url: https://<host-relay>` + `trusted_sources:
[<host-relay>]` di dalam tab-nya (diturunkan otomatis dari
`formApp.wsUrl`), jadi tidak ada pengaturan tambahan di sisi
Worker/domain. Kalau submit masih gagal, form menampilkan tahap
koneksi terakhir (membuka/autentikasi/konfirmasi) + kode close
WebSocket-nya untuk diagnosis.

## Deploy (sekali saja, ±10 menit)

1. Buat akun gratis di https://dash.cloudflare.com/sign-up
2. Install Wrangler di komputer mana pun (butuh Node.js):
   ```sh
   npm install -g wrangler
   wrangler login
   ```
3. Dari folder ini (`workers/form-relay/`), deploy:
   ```sh
   wrangler deploy
   ```
   Catat URL yang keluar, mis. `https://roccky-form-relay.<akun>.workers.dev`
4. Buat secret acak panjang (minimal 24 karakter, mis. dari password
   generator), lalu pasang sebagai secret Worker:
   ```sh
   wrangler secret put FORM_RELAY_SECRET
   ```
   (tempel secret-nya saat diminta; jangan kirim secret lewat chat)
5. Di `config.js` bot (panel), isi blok `formApp` dengan URL yang
   sama persis tapi skema `wss://`, dan secret yang sama:
   ```js
   formApp: {
      wsUrl: 'wss://roccky-form-relay.<akun>.workers.dev',
      secret: '<secret yang sama dengan FORM_RELAY_SECRET>'
   }
   ```
6. Restart bot, lalu tes `.daftar` dari WhatsApp Android.

## Alternatif: deploy via script (tanpa wrangler)

`deploy.sh` di folder ini meng-upload Worker, memasang secret, dan
mengaktifkan subdomain `workers.dev` langsung lewat API Cloudflare
(curl). Kredensial hanya dari environment, tidak ditulis di file.

1. Buat akun gratis di https://dash.cloudflare.com/sign-up
2. Buat API token: dash.cloudflare.com -> My Profile -> API Tokens
   -> Create Token -> Custom token, permission:
   - Account -> **Workers Scripts** -> **Edit**
   - Account -> **Account Settings** -> **Read** (membaca subdomain)
   Account Resources: akunmu. Simpan token-nya, jangan kirim ke chat.
3. Account ID ada di dash.cloudflare.com -> Workers & Pages.
4. Jalankan dari folder ini:
   ```sh
   chmod +x deploy.sh
   CLOUDFLARE_API_TOKEN='<api-token>' \
   CLOUDFLARE_ACCOUNT_ID='<account-id>' \
   FORM_RELAY_SECRET='<secret-acak-minimal-24-karakter>' \
   ./deploy.sh
   ```
   Script mencetak URL `https://` + `wss://` dan potongan config
   `formApp` siap tempel (secret tidak dicetak ulang). Isi config
   bot seperti langkah 5 di atas, restart, tes `.daftar`.
   `WORKER_NAME` bisa dioverride lewat environment bila mau nama
   Worker lain (default `roccky-form-relay`).

Rotasi secret lewat script: jalankan lagi `deploy.sh` dengan
`FORM_RELAY_SECRET` baru, lalu samakan `formApp.secret` di config
bot dan restart.

## Catatan

- Form hanya tampil sebagai mini app di **WhatsApp Android**; di
  Web/Desktop section-nya kosong dan di iOS belum teruji. Kartu
  aiRich dari nomor biasa juga bisa dipangkas WhatsApp (gerbang
  unknown-sender) — itu di luar kendali bot/Worker.
- Token form berlaku 15 menit, sekali pakai, terikat pengirim+chat.
- Rotasi secret: `wrangler secret put FORM_RELAY_SECRET` lagi lalu
  samakan `formApp.secret` di config bot dan restart.
