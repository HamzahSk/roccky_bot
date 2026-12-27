// lib/scrapers/duolingo-v2.js — Standalone Duolingo scraper dari reverse engineering APK (v2).
// Tidak butuh Chromium/Playwright/Android Emulator. Menggunakan undici (native fetch).
//
// Endpoint yang ditemukan dari reverse engineering Duolingo Android APK v6.109.5:
//   - https://android-api.duolingo.com          -> API utama Android
//   - https://android-api-cf.duolingo.com      -> API regional/CDN
//   - stories.duolingo.com                     -> Cerita Duolingo
//   - phone-verify.duolingo.com                -> Verifikasi telepon
//   - duolingo-achievements-prod.duolingo.com  -> Prestasi
//   - duolingo-leaderboards-prod.duolingo.com  -> Leaderboard
//   - invite.duolingo.com                      -> Undangan teman
//   - goals-api.duolingo.com                   -> Tujuan belajar
//   - static.duolingo.com / stories-cdn.duolingo.com -> Aset statis
//   - simg-ssl.duolingo.com                    -> Gambar/video
//   - localization-duostrings.duolingo.com     -> Lokalisasi string
//   - Header: Authorization: Bearer <DuoJWT token>
//
// Fitur: inspect endpoint, autentikasi JWT, lihat profil, leaderboard, stories, dll.

import { fetch } from 'undici'

const USER_AGENT =
  'Duolingo/6.109.5 (Android 13; Pixel 7) OkHttp/4.12.0'

const REQUEST_TIMEOUT_MS = 45000

class DuolingoV2Error extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'DuolingoV2Error'
      this.code = code
      this.status = status
   }
}

const fail = (code, message, status = null) => {
   throw new DuolingoV2Error(code, message, status)
}

// ------------------------------------------------------------
// Host Duolingo yang ditemukan (dari reverse engineering APK v6.109.5)
// ------------------------------------------------------------
const HOSTS = {
   api: 'https://www.duolingo.com',
   apiCf: 'https://android-api-cf.duolingo.com',
   stories: 'https://stories.duolingo.com',
   phoneVerify: 'https://phone-verify.duolingo.com',
   achievements: 'https://duolingo-achievements-prod.duolingo.com',
   leaderboards: 'https://duolingo-leaderboards-prod.duolingo.com',
   invite: 'https://invite.duolingo.com',
   goals: 'https://goals-api.duolingo.com',
   static: 'https://static.duolingo.com',
   storiesCdn: 'https://stories-cdn.duolingo.com',
   simg: 'https://simg-ssl.duolingo.com',
   localization: 'https://localization-duostrings.duolingo.com',
   // Monolith utama untuk profil & autentikasi
   auth: 'https://www.duolingo.com',
}

// Versi API yang digunakan
const API_VERSION = '2017-06-30'

// ------------------------------------------------------------
// HTTP helper (undici fetch, tanpa chromium)
// ------------------------------------------------------------
const httpRequest = async (url, { method = 'GET', headers = {}, body = null, signal = null, timeoutMs = REQUEST_TIMEOUT_MS } = {}) => {
   const controller = new AbortController()
   const timeout = setTimeout(() => controller.abort(), timeoutMs)

   try {
      const res = await fetch(url, {
         method,
         headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            ...headers,
         },
         body,
         signal: signal || controller.signal,
      })

      const data = await res.text()
      return { status: res.status, headers: res.headers, data }
   } catch (err) {
      if (err.name === 'AbortError') fail('REQUEST_TIMEOUT', 'Request melebihi batas waktu', 504)
      fail('REQUEST_FAILED', err.message || 'Gagal melakukan request', null)
   } finally {
      clearTimeout(timeout)
   }
}

// ------------------------------------------------------------
// Fungsi publik: Duolingo API
// ------------------------------------------------------------

/**
 * Parse cookie string (format: "name=value; name2=value2" atau header "Cookie: ...")
 * Mengembalikan object { name: value, ... }
 */
export const parseDuolingoCookie = (cookieString) => {
   if (!cookieString || typeof cookieString !== 'string') return {}
   const raw = String(cookieString).replace(/^\s*cookie\s*:\s*/i, '').trim()
   const cookies = {}
   for (const part of raw.split(';')) {
      const sep = part.indexOf('=')
      if (sep <= 0) continue
      const name = part.slice(0, sep).trim()
      const value = part.slice(sep + 1).trim()
      if (name) cookies[name] = value
   }
   return cookies
}

/**
 * Inspect endpoint Duolingo dengan Bearer token (DuoJWT) atau Cookie.
 */
export const inspectDuolingoApi = async (auth, path, { method = 'GET', body = null, host = 'api', requireAuth = true } = {}) => {
   if (requireAuth && !auth) {
      fail('MISSING_TOKEN', 'Token Duolingo (Bearer atau Cookie) diperlukan untuk Duolingo API')
   }

   const base = HOSTS[host] || HOSTS.api
   const url = base + path

   const headers = {}
   if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      headers.Authorization = auth
   } else if (typeof auth === 'string' && auth.includes('=')) {
      // Cookie string
      const cookies = parseDuolingoCookie(auth)
      headers.Cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
   } else if (typeof auth === 'object' && auth !== null && !Array.isArray(auth)) {
      // Cookie object { name: value }
      headers.Cookie = Object.entries(auth).map(([k, v]) => `${k}=${v}`).join('; ')
   }

   const opts = { method, headers }
   if (body && method !== 'GET') {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body)
      if (!opts.headers['Content-Type']) {
         opts.headers['Content-Type'] = 'application/json'
      }
   }

   const { status, headers: resHeaders, data } = await httpRequest(url, opts)

   if (status === 401) fail('UNAUTHORIZED', 'Token/Cookie Duolingo tidak valid/kedaluwarsa', 401)
   if (status !== 200 && status !== 201 && status !== 204) {
      fail('API_ERROR', `Duolingo API mengembalikan status ${status}`, status)
   }

   try {
      return JSON.parse(data)
   } catch {
      return { raw: data, contentType: resHeaders.get('content-type') || '' }
   }
}

/**
 * Extract user ID dari JWT token dalam cookie.
 * JWT payload.sub biasanya berisi user ID integer.
 */
const extractUserId = (cookieString) => {
   if (!cookieString) return null
   const cookies = parseDuolingoCookie(cookieString)
   const token = cookies.jwt_token
   if (!token) return null
   try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString())
      return payload.sub || null
   } catch {
      return null
   }
}

/**
 * Verifikasi cookie Duolingo bekerja dengan mencoba akses profil pengguna.
 * Mengembalikan { valid: true, username, userId, profile } atau { valid: false, reason }
 */
export const verifyDuolingoCookie = async (cookieString) => {
   if (!cookieString) return { valid: false, reason: 'Cookie kosong' }

   const userId = extractUserId(cookieString)
   if (!userId) return { valid: false, reason: 'Tidak dapat mengekstrak user ID dari JWT' }

   try {
      const fields = 'username,name,xp,streak,level,learningLanguage,crown,lingot,gem'
      const profile = await inspectDuolingoApi(cookieString, `/${API_VERSION}/users/${userId}?fields=${fields}`, { requireAuth: true })
      const username = profile?.username || profile?.name || '—'
      return { valid: true, username, userId: String(userId), profile }
   } catch (error) {
      const status = error.status ? ` (HTTP ${error.status})` : ''
      return { valid: false, reason: `Duolingo API error${status}: ${error.message || 'Cookie tidak valid'}` }
   }
}

/**
 * Lihat profil pengguna Duolingo (memerlukan login).
 * Endpoint: GET /2017-06-30/users/{id}?fields=...
 * Perlu userId dari JWT cookie.
 * Mengembalikan profil lengkap termasuk courses dan achievements.
 */
export const getProfile = async (auth, userId = null) => {
   if (!userId) {
      const extracted = extractUserId(auth)
      if (!extracted) fail('MISSING_USER_ID', 'Tidak dapat mengekstrak user ID dari cookie.')
      userId = extracted
   }
   const fields = 'username,name,xp,streak,level,learningLanguage,crowns,gems,lingots,courses,achievements'
   return await inspectDuolingoApi(auth, `/${API_VERSION}/users/${userId}?fields=${fields}`)
}

/**
 * Lihat leaderboard Duolingo.
 * Endpoint leaderboard tersendiri tidak tersedia (404), diambil dari profil.
 */
export const getLeaderboard = async (auth) => {
   const userId = extractUserId(auth)
   if (!userId) fail('MISSING_USER_ID', 'Tidak dapat mengekstrak user ID dari cookie.')
   const profile = await inspectDuolingoApi(auth, `/${API_VERSION}/users/${userId}?fields=leaderboard`)
   return profile?.leaderboard || { message: 'Leaderboard tidak tersedia via API' }
}

/**
 * Lihat stories Duolingo.
 * Endpoint stories tersendiri tidak tersedia (404 via API), diambil dari profil.
 */
export const getStories = async (auth) => {
   const userId = extractUserId(auth)
   if (!userId) fail('MISSING_USER_ID', 'Tidak dapat mengekstrak user ID dari cookie.')
   const profile = await inspectDuolingoApi(auth, `/${API_VERSION}/users/${userId}?fields=stories`)
   return profile?.stories || { message: 'Stories tidak tersedia via API' }
}

/**
 * Lihat prestasi Duolingo.
 * Diambil dari profil (achievements field).
 */
export const getAchievements = async (auth) => {
   const userId = extractUserId(auth)
   if (!userId) fail('MISSING_USER_ID', 'Tidak dapat mengekstrak user ID dari cookie.')
   const profile = await inspectDuolingoApi(auth, `/${API_VERSION}/users/${userId}?fields=achievements`)
   return profile?.achievements || []
}

/**
 * Login Duolingo via cookie.
 * Mengembalikan username jika cookie valid.
 *
 * Cookie harus berupa string: "nama=nilai; nama2=nilai2"
 * atau object { nama: nilai }
 */
export const login = async (cookieString, { host = 'api' } = {}) => {
   if (!cookieString || typeof cookieString !== 'string') fail('MISSING_COOKIE', 'Cookie Duolingo diperlukan.')

   const verified = await verifyDuolingoCookie(cookieString)
   if (!verified.valid) fail('INVALID_COOKIE', `Cookie tidak valid: ${verified.reason}`)

   return { cookie: cookieString, username: verified.username, response: verified.profile }
}

/**
 * Coba endpoint Duolingo yang diberikan dan tangkap response mentah
 * (untuk inspect network / mencari endpoint baru).
 */
export const inspectEndpoint = async (url, { method = 'GET', headers = {}, body = null } = {}) => {
   if (!url || !url.startsWith('http')) {
      fail('INVALID_URL', 'URL harus diawali http:// atau https://')
   }

   const opts = { method, headers }
   if (body && method !== 'GET') {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body)
      if (!opts.headers['Content-Type']) {
         opts.headers['Content-Type'] = 'application/json'
      }
   }

   const { status, headers: resHeaders, data } = await httpRequest(url, opts)

   return {
      status,
      url,
      headers: Object.fromEntries(resHeaders.entries()),
      body: data,
      contentType: resHeaders.get('content-type') || '',
   }
}

// ------------------------------------------------------------
// Daftar endpoint Duolingo (untuk referensi)
// ------------------------------------------------------------
export const ENDPOINTS = {
   hosts: HOSTS,
   api: {
      base: HOSTS.api,
      progress: '/2017-06-29/progress',
      users: (id) => `/2017-06-29/users/${id}`,
      leaderboard: '/2017-06-29/leaderboard',
      stories: '/2017-06-29/stories',
      achievements: '/2017-06-29/achievements',
   },
   auth: {
      header: 'Authorization: Bearer <DuoJWT>',
      loginPath: '/2017-06-30/sessions',
      registerPath: '/2017-06-30/users',
   },
}

// ------------------------------------------------------------
// Contoh penggunaan (saat dijalankan langsung)
// ------------------------------------------------------------
if (import.meta.url === process.argv[1]) {
   const token = process.env.DUOLINGO_TOKEN
   const cmd = process.argv[2] || 'help'

   try {
      if (cmd === 'help' || !token) {
         console.log('Contoh penggunaan:')
         console.log('  # Buat akun baru (register):')
         console.log('  node lib/scrapers/duolingo-v2.js register email@example.com username password123')
         console.log('')
         console.log('  # Login via email (dapatkan token):')
         console.log('  node lib/scrapers/duolingo-v2.js login email@example.com password123')
         console.log('')
         console.log('  # Gunakan token untuk request:')
         console.log('  DUOLINGO_TOKEN=your_duolingo_jwt node lib/scrapers/duolingo-v2.js progress')
         console.log('  DUOLINGO_TOKEN=your_duolingo_jwt node lib/scrapers/duolingo-v2.js leaderboard')
         console.log('  DUOLINGO_TOKEN=your_duolingo_jwt node lib/scrapers/duolingo-v2.js stories')
         console.log('  DUOLINGO_TOKEN=your_duolingo_jwt node lib/scrapers/duolingo-v2.js achievements')
         console.log('')
         console.log('Endpoint yang ditemukan dari reverse engineering:')
         console.log(JSON.stringify(ENDPOINTS, null, 2))
         if (!token) process.exit(0)
      }

      if (cmd === 'register') {
         const email = process.argv[3]
         const username = process.argv[4]
         const password = process.argv[5]
         const result = await register({ email, username, password })
         console.log(JSON.stringify(result, null, 2))
         process.exit(0)
      }

      if (cmd === 'login') {
         const email = process.argv[3]
         const password = process.argv[4]
         const result = await login(email, password)
         console.log(JSON.stringify(result, null, 2))
         process.exit(0)
      }

      if (!token) {
         console.log('DUOLINGO_TOKEN diperlukan untuk command ini.')
         process.exit(1)
      }

      if (cmd === 'progress') {
         const result = await getProfile(token)
         console.log(JSON.stringify(result, null, 2))
      } else if (cmd === 'leaderboard') {
         const result = await getLeaderboard(token)
         console.log(JSON.stringify(result, null, 2))
      } else if (cmd === 'stories') {
         const result = await getStories(token)
         console.log(JSON.stringify(result, null, 2))
      } else if (cmd === 'achievements') {
         const result = await getAchievements(token)
         console.log(JSON.stringify(result, null, 2))
      } else {
         console.log(`Perintah tidak dikenal: ${cmd}`)
         process.exit(1)
      }
   } catch (err) {
      console.error(`[${err.code || 'UNKNOWN'}] ${err.message}`)
      process.exit(1)
   }
}
