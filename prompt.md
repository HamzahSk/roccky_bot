ROCCKY BOT — Feature Expansion & Plugin Integration

Lakukan pengembangan fitur pada project ROCCKY BOT dengan mengikuti arsitektur, konvensi kode, dan struktur project yang sudah ada.

1. Wajib: Pelajari dokumentasi dan project terlebih dahulu

Sebelum mengubah kode:

1. Baca dokumentasi utama project ("README.md" dan dokumentasi lainnya).
2. Baca seluruh "DOCS_BAILEYS.md" untuk memahami API Baileys, event, message handling, media, interactive messages, dan fitur WhatsApp yang tersedia.
3. Periksa struktur folder project, terutama sistem plugin, loader, utilities, downloader, tools, dan konfigurasi.
4. Periksa seluruh project referensi yang tersedia di folder "script_reference".
5. Identifikasi fitur-fitur menarik dari project referensi yang belum tersedia atau masih kurang di ROCCKY BOT.

Jangan langsung melakukan implementasi sebelum memahami bagaimana sistem bot bekerja.

2. Prioritas pertama: Sticker system

Buat sistem sticker yang lengkap dan terintegrasi dengan plugin ROCCKY BOT.

Fitur yang diharapkan:

- Membuat sticker dari gambar.
- Membuat sticker dari video/GIF dengan dukungan animasi.
- Membuat sticker dari pesan media yang di-reply.
- Mengubah sticker menjadi gambar jika memungkinkan.
- Mendukung metadata sticker (pack name dan author).
- Memproses media dengan efisien menggunakan tools yang tersedia.
- Validasi format, ukuran, dan durasi media.
- Penanganan error yang jelas.
- Memastikan file sementara dibersihkan setelah proses selesai.

Audio Stickers

WhatsApp juga memiliki fitur audio sticker. Pelajari dukungan fitur ini melalui "DOCS_BAILEYS.md" dan implementasikan jika API dan format medianya memang didukung.

Jangan menganggap audio sticker sama dengan voice note atau audio biasa. Periksa struktur pesan, MIME type, metadata, dan mekanisme pengirimannya terlebih dahulu.

Buat fitur yang memungkinkan pengguna mengirim audio sticker sesuai format yang didukung WhatsApp. Jika ada keterbatasan API atau format, dokumentasikan dengan jelas dan jangan membuat implementasi palsu.

3. Eksplorasi plugin dari script_reference

Pelajari project bot yang ada di folder "script_reference".

Tujuannya adalah mengambil inspirasi fitur plugin, bukan menyalin seluruh project atau mengganti sistem ROCCKY BOT.

Lakukan hal berikut:

- Identifikasi seluruh plugin yang tersedia.
- Pelajari fungsi dan cara kerjanya.
- Cari fitur downloader, tools, utilities, media processing, converter, search, dan fitur menarik lainnya.
- Identifikasi dependensi eksternal yang dibutuhkan.
- Pilih fitur yang relevan dan realistis untuk diintegrasikan.
- Adaptasikan kode ke sistem ROCCKY BOT.

Prioritaskan fitur yang benar-benar berfungsi daripada sekadar menambah banyak command.

Jangan menyalin kode secara mentah jika struktur, dependency, atau implementasinya tidak cocok.

4. Pertahankan arsitektur ROCCKY BOT

Ini bagian yang sangat penting.

ROCCKY BOT tetap menjadi fondasi utama. Jangan mengubahnya menjadi struktur project referensi.

Pertahankan sistem yang sudah ada, termasuk:

- Plugin loader.
- Struktur command dan handler.
- Utilities ("Utils").
- Sistem downloader.
- Sistem tools.
- Message handling Baileys.
- Owner-only features.
- Chatbot dan AI integration.
- Database dan konfigurasi.
- Sistem logging dan error handling.

Semua fitur baru harus mengikuti pola implementasi ROCCKY BOT.

Jika diperlukan, buat utilities atau helper baru agar plugin tidak memiliki banyak kode duplikat.

5. Standar implementasi

- Gunakan JavaScript ESM.
- Kompatibel dengan Node.js 22 dan Bun.
- Ikuti pola penamaan dan struktur kode yang sudah digunakan project.
- Gunakan "Utils" sesuai konvensi project.
- Hindari dependency besar jika fungsi serupa sudah tersedia.
- Jangan membuat banyak file yang tidak diperlukan.
- Jangan merusak plugin lama.
- Hindari hardcoded configuration dan credential.
- Pastikan setiap plugin memiliki error handling.
- Gunakan temporary directory yang aman untuk pemrosesan media.
- Pastikan resource dan file temporary dibersihkan.

6. Testing dan verifikasi

Setelah implementasi:

1. Periksa semua file yang diubah.
2. Jalankan pemeriksaan syntax.
3. Jalankan test atau lint jika tersedia.
4. Pastikan plugin loader dapat memuat plugin baru.
5. Verifikasi dependency dan kompatibilitas Node.js/Bun.
6. Uji alur pemrosesan sticker dan media menggunakan test yang memungkinkan.
7. Pastikan plugin lama tetap dapat berjalan.

Jangan mengklaim fitur berhasil jika belum diuji.

7. Hasil akhir

Setelah selesai, berikan laporan:

- Fitur baru yang berhasil ditambahkan.
- Plugin dari "script_reference" yang berhasil diadaptasi.
- File baru dan file yang dimodifikasi.
- Dependency baru beserta alasannya.
- Hasil testing.
- Fitur yang belum berhasil beserta penyebabnya.

Instruksi utama: Jangan melakukan rewrite besar-besaran. Kembangkan ROCCKY BOT secara bertahap dengan mempertahankan identitas dan arsitektur aslinya. Gunakan "script_reference" sebagai referensi fitur, sedangkan "DOCS_BAILEYS.md" menjadi acuan integrasi WhatsApp.