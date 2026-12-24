// PM2 untuk deployment non-container. Install PM2 ter-pin lewat
// install.sh (pm2@7.1.4, bukan latest) dan jalankan sebagai user biasa
// pemilik session/, temp/, storage/, database.json, store.json —
// jangan root. Start command identik dengan Dockerfile/nixpacks.toml:
// node --max-old-space-size=300 --expose-gc index.js
// (index.js sendiri mensupervisi worker socket.js; PM2 menjaga launcher.)
module.exports = {
  apps: [
    {
      // Nama dipertahankan "index" agar proses PM2 operator lama
      // (pm2 restart index, pm2 save) tidak berubah identitas.
      name: "index",
      script: "index.js",
      // Path state bot relatif terhadap cwd; kunci ke folder repo ini
      // agar `pm2 start /path/ecosystem.config.cjs` dari mana pun aman.
      cwd: __dirname,
      interpreter: "node",
      node_args: "--max-old-space-size=300 --expose-gc",
      // Satu worker per session/database (dijaga juga lib/instance-lock.js).
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      kill_timeout: 20000,
      exp_backoff_restart_delay: 1000,
      // 0 = berhenti bersih, 78 = konfigurasi tidak valid/terminal:
      // jangan restart-loop; operator harus memperbaiki config dulu.
      stop_exit_codes: [0, 78],
      env: { NODE_ENV: "production", MALLOC_ARENA_MAX: "2" },
      ignore_watch: [
        "session",
        "auth",
        "tmp",
        "temp",
        "node_modules",
        "logs",
        "storage",
        "database",
        "database.json",
        "store.json",
        "config.js",
        ".roccky.lock",
        "*.log",
        ".cache"
      ]
    }
  ]
}
