#!/usr/bin/env bash
# Installer ROCCKY BOT untuk host non-container (Linux/Termux/macOS).
# Konsisten dengan Dockerfile/nixpacks.toml/ecosystem.config.cjs:
# Node 24 LTS, Bun ter-pin untuk lockfile, ffmpeg di PATH, dan PM2 ter-pin
# menjalankan ecosystem.config.cjs sebagai user biasa (bukan root) yang
# memiliki session/, temp/, storage/, database.json, dan store.json.
set -euo pipefail

# Pin eksplisit, jangan "latest": naikkan versi dengan sengaja setelah
# memeriksa rilisnya. PM2 7.1.4 = dist-tag latest registry npm saat
# diverifikasi (engines node >=18, cocok dengan Node 24 di bawah).
NODE_VERSION="24"
BUN_VERSION="1.4.4"
PM2_VERSION="7.1.4"

# Dependency dan direktori state relatif terhadap repo, bukan cwd pemanggil.
cd "$(dirname "$0")"

OS="$(uname -s)"

echo "🔎 Detected OS: $OS"

install_node_nvm() {
   echo "🟢 Installing NVM (if not exists)..."
   if [ ! -d "$HOME/.nvm" ]; then
      # Versi NVM ter-pin; tetap curl|bash — periksa skripnya bila ragu.
      curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.4/install.sh | bash
   fi

   export NVM_DIR="$HOME/.nvm"
   [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

   echo "⚡ Installing Node.js $NODE_VERSION LTS..."
   nvm install "$NODE_VERSION"
   nvm alias default "$NODE_VERSION"
   nvm use default
}

install_common_tools() {
   echo "📦 Installing the pinned Bun package manager..."
   npm install -g "bun@$BUN_VERSION"

   echo "📥 Installing dependencies..."
   bun install --production --frozen-lockfile

   echo "🚀 Installing PM2 $PM2_VERSION globally..."
   npm install -g "pm2@$PM2_VERSION"

   # Direktori writable bot, dimiliki user yang menjalankan installer
   # (user yang sama yang nanti menjalankan PM2 — jangan pakai sudo/root).
   mkdir -p session temp storage logs
}

case "$OS" in

Linux)
   if [ -n "${PREFIX:-}" ] && [[ "$PREFIX" == *"com.termux"* ]]; then
      echo "📱 Android (Termux) detected"

      pkg update -y
      pkg install -y nodejs-lts ffmpeg build-essential git curl

      echo "⚡ Using built-in nodejs-lts (no NVM on Termux)"

      install_common_tools
   else
      echo "🐧 Linux detected"

      # Tanpa "apt upgrade": installer bot tidak boleh meng-upgrade host.
      sudo apt update -y
      sudo apt install -y ffmpeg build-essential git curl

      install_node_nvm
      install_common_tools
   fi
   ;;

Darwin)
   echo "🍎 macOS detected"

   if ! command -v brew >/dev/null 2>&1; then
      echo "❌ Homebrew not found. Install from https://brew.sh first."
      exit 1
   fi

   brew update
   brew install ffmpeg git curl

   install_node_nvm
   install_common_tools
   ;;

*)
   echo "❌ Unsupported OS for this script."
   exit 1
   ;;

esac

echo "✅ Install complete!"
echo "Langkah berikutnya:"
echo "  cp -n config.js.example config.js   # lalu edit ownerNumber dll."
echo "  pm2 start ecosystem.config.cjs      # start command: node index.js"
echo "  pm2 save                            # persist daftar proses PM2"
