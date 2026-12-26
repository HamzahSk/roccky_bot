# Relay form aiRich (Cloudflare Workers gratis)

Relay WebSocket untuk form pendaftaran mini app aiRich (`.daftar` di
roccky_bot). Form di dalam bubble WhatsApp membuka `wss://` ke Worker
ini, submit diteruskan ke bot yang sedang terhubung, ack bot
diteruskan balik ke form. **Data pendaftaran tidak disimpan di
Worker** — kalau bot offline, form menerima error jujur.

Biaya: Workers Free (100 ribu request/hari) + Durable Objects SQLite
yang termasuk free plan. Subdomain `*.workers.dev` dan TLS otomatis,
tidak perlu beli domain.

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

## Catatan

- Form hanya tampil sebagai mini app di **WhatsApp Android**; di
  Web/Desktop section-nya kosong dan di iOS belum teruji. Kartu
  aiRich dari nomor biasa juga bisa dipangkas WhatsApp (gerbang
  unknown-sender) — itu di luar kendali bot/Worker.
- Token form berlaku 15 menit, sekali pakai, terikat pengirim+chat.
- Rotasi secret: `wrangler secret put FORM_RELAY_SECRET` lagi lalu
  samakan `formApp.secret` di config bot dan restart.
