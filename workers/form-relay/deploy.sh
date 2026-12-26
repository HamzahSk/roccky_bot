#!/usr/bin/env bash
# Deploy relay form aiRich ke Cloudflare Workers lewat API langsung
# (tanpa wrangler). Kredensial HANYA dari environment, tidak ada
# token/secret yang ditulis di file ini:
#
#   CLOUDFLARE_API_TOKEN='...' \
#   CLOUDFLARE_ACCOUNT_ID='...' \
#   FORM_RELAY_SECRET='secret-acak-minimal-24-karakter' \
#   ./deploy.sh
#
# WORKER_NAME opsional (default: roccky-form-relay, sama seperti
# wrangler.toml). API token dibuat di dash.cloudflare.com ->
# My Profile -> API Tokens, permission: Account > Workers Scripts >
# Edit, dan Account > Account Settings > Read (untuk membaca
# subdomain workers.dev akun).
set -euo pipefail

API="https://api.cloudflare.com/client/v4"
WORKER_NAME="${WORKER_NAME:-roccky-form-relay}"
COMPATIBILITY_DATE="2025-01-01"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

fail() { echo "❌ $*" >&2; exit 1; }

# --- Validasi environment (sebelum memanggil API apa pun) ---
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || fail "CLOUDFLARE_API_TOKEN kosong. Buat API token di dash.cloudflare.com -> My Profile -> API Tokens (permission Workers Scripts Edit), lalu jalankan: CLOUDFLARE_API_TOKEN='...' CLOUDFLARE_ACCOUNT_ID='...' FORM_RELAY_SECRET='...' ./deploy.sh"
[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || fail "CLOUDFLARE_ACCOUNT_ID kosong. Account ID ada di dash.cloudflare.com -> Workers & Pages (kolom kanan) atau URL dashboard."
[ -n "${FORM_RELAY_SECRET:-}" ] || fail "FORM_RELAY_SECRET kosong. Buat secret acak minimal 24 karakter (mis. dari password generator); secret yang sama nanti diisi ke formApp.secret di config bot."
[ "${#FORM_RELAY_SECRET}" -ge 24 ] || fail "FORM_RELAY_SECRET terlalu pendek (${#FORM_RELAY_SECRET} karakter, minimal 24)."
command -v curl >/dev/null 2>&1 || fail "curl tidak ditemukan."
[ -f "$SCRIPT_DIR/src/index.js" ] || fail "src/index.js tidak ditemukan di $SCRIPT_DIR"
[ -f "$SCRIPT_DIR/src/relay-core.js" ] || fail "src/relay-core.js tidak ditemukan di $SCRIPT_DIR"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
chmod 700 "$TMP_DIR"

# Header auth lewat file config curl (chmod 600) agar token tidak
# muncul di daftar proses (ps) sebagai argumen.
CURL_CONFIG="$TMP_DIR/curl.conf"
printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" > "$CURL_CONFIG"
chmod 600 "$CURL_CONFIG"

# api_call METHOD PATH [curl args...] -> body respons di stdout.
# Berhenti dengan pesan jelas bila HTTP bukan 2xx atau success != true.
api_call() {
   local method="$1" path="$2"; shift 2
   local body_file="$TMP_DIR/response.json" http_code
   http_code="$(curl -sS -K "$CURL_CONFIG" -X "$method" \
      -o "$body_file" -w '%{http_code}' "$@" "$API$path")" \
      || fail "Gagal menghubungi API Cloudflare ($method $path)."
   local ok=0
   if command -v jq >/dev/null 2>&1; then
      [ "$(jq -r '.success // false' "$body_file" 2>/dev/null)" = "true" ] && ok=1
   else
      grep -Eq '"success"[[:space:]]*:[[:space:]]*true' "$body_file" && ok=1
   fi
   if [ "$ok" -ne 1 ] || [ "${http_code#2}" = "$http_code" ]; then
      echo "❌ API Cloudflare gagal: $method $path (HTTP $http_code)" >&2
      if command -v jq >/dev/null 2>&1; then
         jq -r '.errors[]? | "   [\(.code)] \(.message)"' "$body_file" >&2 2>/dev/null || cat "$body_file" >&2
      else
         cat "$body_file" >&2
      fi
      return 1
   fi
   cat "$body_file"
}

ACCOUNT="/accounts/$CLOUDFLARE_ACCOUNT_ID"
SCRIPT_PATH="$ACCOUNT/workers/scripts/$WORKER_NAME"

# --- 1. Upload Worker (multipart: metadata + module) ---
# Metadata berisi binding Durable Object + migrasi SQLite (Workers
# Free). Pada deploy ulang migrasi v1 sudah terpasang dan API bisa
# menolaknya, jadi bila percobaan pertama gagal dicoba lagi tanpa
# blok migrations.
upload_worker() {
   local metadata="$1"
   printf '%s' "$metadata" > "$TMP_DIR/metadata.json"
   api_call PUT "$SCRIPT_PATH" \
      -F "metadata=@$TMP_DIR/metadata.json;type=application/json" \
      -F "index.js=@$SCRIPT_DIR/src/index.js;type=application/javascript+module" \
      -F "relay-core.js=@$SCRIPT_DIR/src/relay-core.js;type=application/javascript+module" \
      >/dev/null
}

METADATA_WITH_MIGRATION="{\"main_module\":\"index.js\",\"compatibility_date\":\"$COMPATIBILITY_DATE\",\"bindings\":[{\"type\":\"durable_object_namespace\",\"name\":\"FORM_RELAY\",\"class_name\":\"FormRelay\"}],\"migrations\":{\"new_tag\":\"v1\",\"new_sqlite_classes\":[\"FormRelay\"]}}"
METADATA_PLAIN="{\"main_module\":\"index.js\",\"compatibility_date\":\"$COMPATIBILITY_DATE\",\"bindings\":[{\"type\":\"durable_object_namespace\",\"name\":\"FORM_RELAY\",\"class_name\":\"FormRelay\"}]}"

echo "⬆️  Upload Worker '$WORKER_NAME'..."
if ! upload_worker "$METADATA_WITH_MIGRATION"; then
   echo "↻  Upload dengan migrasi ditolak (mungkin sudah pernah deploy), coba lagi tanpa migrasi..."
   upload_worker "$METADATA_PLAIN" || fail "Upload Worker gagal. Cek permission API token (Workers Scripts Edit) dan Account ID."
fi
echo "✅ Worker ter-upload."

# --- 2. Pasang secret FORM_RELAY_SECRET ---
# Body JSON dibangun tanpa mencetak secret ke terminal/log; nilai
# secret lolos dari environment lewat file sementara chmod 600.
echo "🔐 Memasang secret FORM_RELAY_SECRET..."
if command -v jq >/dev/null 2>&1; then
   jq -n --arg text "$FORM_RELAY_SECRET" \
      '{name:"FORM_RELAY_SECRET", text:$text, type:"secret_text"}' \
      > "$TMP_DIR/secret.json"
else
   # Escape backslash + tanda kutip untuk JSON manual.
   ESCAPED="$(printf '%s' "$FORM_RELAY_SECRET" | sed 's/\\/\\\\/g; s/"/\\"/g')"
   printf '{"name":"FORM_RELAY_SECRET","text":"%s","type":"secret_text"}' "$ESCAPED" \
      > "$TMP_DIR/secret.json"
fi
chmod 600 "$TMP_DIR/secret.json"
api_call PUT "$SCRIPT_PATH/secrets" \
   -H 'Content-Type: application/json' \
   --data-binary "@$TMP_DIR/secret.json" >/dev/null \
   || fail "Gagal memasang secret FORM_RELAY_SECRET."
echo "✅ Secret terpasang."

# --- 3. Aktifkan subdomain workers.dev + ambil nama subdomain ---
echo "🌐 Mengaktifkan subdomain workers.dev..."
printf '{"enabled":true}' > "$TMP_DIR/subdomain.json"
api_call POST "$SCRIPT_PATH/subdomain" \
   -H 'Content-Type: application/json' \
   --data-binary "@$TMP_DIR/subdomain.json" >/dev/null \
   || fail "Gagal mengaktifkan subdomain workers.dev untuk '$WORKER_NAME'."

SUBDOMAIN_RESPONSE="$(api_call GET "$ACCOUNT/workers/subdomain")" \
   || fail "Gagal membaca subdomain akun (perlu permission Account Settings Read?)."
if command -v jq >/dev/null 2>&1; then
   SUBDOMAIN="$(printf '%s' "$SUBDOMAIN_RESPONSE" | jq -r '.result.subdomain // empty')"
else
   SUBDOMAIN="$(printf '%s' "$SUBDOMAIN_RESPONSE" \
      | sed -n 's/.*"subdomain"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
fi
[ -n "$SUBDOMAIN" ] || fail "Subdomain akun tidak terbaca dari respons API. Cek dash.cloudflare.com -> Workers & Pages -> subdomain workers.dev akunmu, URL-nya: https://$WORKER_NAME.<subdomain>.workers.dev"

HTTPS_URL="https://$WORKER_NAME.$SUBDOMAIN.workers.dev"
WSS_URL="wss://$WORKER_NAME.$SUBDOMAIN.workers.dev"

echo
echo "🎉 Deploy selesai."
echo "   HTTPS : $HTTPS_URL"
echo "   WSS   : $WSS_URL"
echo
echo "Isi di config.js bot (panel), lalu restart bot:"
echo "   formApp: {"
echo "      wsUrl: '$WSS_URL',"
echo "      secret: '<secret yang sama dengan FORM_RELAY_SECRET>'"
echo "   }"
echo
echo "Lalu tes .daftar dari WhatsApp Android."
