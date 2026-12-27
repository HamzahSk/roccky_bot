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
// Host Duolingo yang ditemukan (dari NetworkingModule + ApiOrigin)
// ------------------------------------------------------------
const HOSTS = {
   api: 'https://android-api.duolingo.com',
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
   // Login & autentikasi ada di monolith www.duolingo.com (bukan android-api)
   auth: 'https://www.duolingo.com/2023-05-23',
}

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
 * Verifikasi cookie Duolingo bekerja dengan mencoba akses /2017-06-29/progress
 * Mengembalikan { valid: true, username } atau { valid: false, reason }
 */
export const verifyDuolingoCookie = async (cookieString) => {
   if (!cookieString) return { valid: false, reason: 'Cookie kosong' }
   try {
      const profile = await inspectDuolingoApi(cookieString, '/2017-06-29/progress', { requireAuth: true })
      const username = profile?.username || profile?.name || '—'
      return { valid: true, username, profile }
   } catch (error) {
      return { valid: false, reason: error.message || 'Cookie tidak valid' }
   }
}

/**
 * Lihat profil pengguna Duolingo (memerlukan login).
 * Endpoint umum: /2017-06-29/progress or /2017-06-29/users/{id}
 */
export const getProfile = async (bearerToken, userId = null) => {
   const path = userId ? `/2017-06-29/users/${encodeURIComponent(userId)}` : '/2017-06-29/progress'
   return await inspectDuolingoApi(bearerToken, path)
}

/**
 * Lihat leaderboard Duolingo.
 */
export const getLeaderboard = async (bearerToken) => {
   return await inspectDuolingoApi(bearerToken, '/2017-06-29/leaderboard')
}

/**
 * Lihat stories Duolingo.
 */
export const getStories = async (bearerToken) => {
   return await inspectDuolingoApi(bearerToken, '/2017-06-29/stories', { host: 'stories' })
}

/**
 * Lihat prestasi Duolingo.
 */
export const getAchievements = async (bearerToken) => {
   return await inspectDuolingoApi(bearerToken, '/2017-06-29/achievements', { host: 'achievements' })
}

/**
 * Buat akun Duolingo baru (register).
 * Mengembalikan token jika langsung berhasil, atau response mentah untuk diverifikasi.
 *
 * Endpoint: POST /users (dari reverse engineering APK + unofficial API docs)
 * Payload: { username, password, email, distinctId }
 */
export const register = async ({ email, username, password, host = 'auth' } = {}) => {
   if (!email || !password || !username) fail('MISSING_CREDENTIALS', 'Email, username, dan password diperlukan.')

   const base = HOSTS[host] || HOSTS.auth
   const distinctId = `duolingo-scraper-${Date.now()}`
   const body = {
      email,
      username,
      password,
      fromLanguage: 'en',
      learningLanguage: 'es',
      timezone: 'Asia/Jakarta',
      distinctId,
   }

   const candidates = [
      { path: '/users', body },
      { path: '/2017-06-30/users', body },
      { path: '/2023-05-23/users', body },
   ]

   let lastError = null
   for (const { path, body: reqBody } of candidates) {
      try {
         const raw = await httpRequest(base + path, {
            method: 'POST',
            headers: {
               'Content-Type': 'application/json',
               'User-Agent': USER_AGENT,
               'Accept': 'application/json, text/plain, */*',
               'Accept-Language': 'en-US,en;q=0.9',
            },
            body: JSON.stringify(reqBody),
            requireAuth: false,
         })
         console.log(`[Duolingo register] ${path} -> HTTP ${raw.status} ${raw.headers.get('content-type') || ''}`)
         console.log(`[Duolingo register] body: ${raw.data.slice(0, 500)}`)

         if (raw.status === 200 || raw.status === 201) {
            let result
            try { result = JSON.parse(raw.data) } catch { result = { raw: raw.data } }
            const token = result?.jwt_token || result?.token || result?.access_token || result?.jwt ||
               result?.data?.jwt_token || result?.data?.token || result?.data?.access_token
            if (token) {
               return { token, path, response: result, registered: true }
            }
            return { token: null, path, response: result, registered: true }
         }

         lastError = new DuolingoV2Error('API_ERROR', `HTTP ${raw.status}`, raw.status)
         continue
      } catch (err) {
         lastError = err
         continue
      }
   }

   const detail = lastError?.message || lastError || 'tidak diketahui'
   const status = lastError?.status || null
   fail('REGISTER_FAILED', `Register gagal. Last error: ${detail}`, status)
}

/**
 * Login Duolingo via email + password.
 * Mengembalikan DuoJWT token yang bisa digunakan untuk request berikutnya.
 *
 * Endpoint yang ditemukan dari reverse engineering APK v6.109.5:
 * POST /2017-06-30/sessions dengan payload { login, password }
 *
 * Fallback ke beberapa endpoint lain bila perlu.
 */
export const login = async (email, password, { host = 'auth' } = {}) => {
   if (!email || !password) fail('MISSING_CREDENTIALS', 'Email dan password diperlukan.')

   const base = HOSTS[host] || HOSTS.auth

   const candidates = [
      { path: '/login', body: { identifier: email, password, distinctId: `duolingo-scraper-${Date.now()}` } },
      { path: '/2017-06-30/sessions', body: { login: email, password } },
   ]

   let lastError = null
   for (const { path, body: reqBody } of candidates) {
      try {
         const raw = await httpRequest(base + path, {
            method: 'POST',
            headers: {
               'Content-Type': 'application/json',
               'User-Agent': USER_AGENT,
               'Accept': 'application/json, text/plain, */*',
               'Accept-Language': 'en-US,en;q=0.9',
            },
            body: JSON.stringify(reqBody),
            requireAuth: false,
         })
         // Tangkap response mentah untuk debug
         console.log(`[Duolingo login] ${path} -> HTTP ${raw.status} ${raw.headers.get('content-type') || ''}`)
         console.log(`[Duolingo login] body: ${raw.data.slice(0, 500)}`)

         if (raw.status === 200 || raw.status === 201) {
            let result
            try { result = JSON.parse(raw.data) } catch { result = { raw: raw.data } }
            const token = result?.jwt_token || result?.token || result?.access_token || result?.jwt ||
               result?.data?.jwt_token || result?.data?.token || result?.data?.access_token
            if (token) {
               return { token, path, response: result }
            }
            return { token: null, path, response: result }
         }

         // Jika bukan 200/201, coba candidate berikutnya
         lastError = new DuolingoV2Error('API_ERROR', `HTTP ${raw.status}`, raw.status)
         continue
      } catch (err) {
         lastError = err
         continue
      }
   }

   const detail = lastError?.message || lastError || 'tidak diketahui'
   const status = lastError?.status || null
   fail('LOGIN_FAILED', `Login gagal. Last error: ${detail}`, status)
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
