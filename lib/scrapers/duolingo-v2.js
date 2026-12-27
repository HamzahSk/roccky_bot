// lib/scrapers/duolingo-v2.js — Klien baca Duolingo memakai cookie sesi
// pengguna sendiri (terenkripsi, lihat lib/duolingo-session.js).
//
// Endpoint yang terverifikasi dari commit pengguna (cookie bekerja live):
//   GET https://www.duolingo.com/2017-06-30/users/{id}?fields=...
// dengan id dari klaim `sub` JWT di cookie jwt_token. Pemetaan live
// sesi web asli 2026-12-27 (read-only) membuktikan ke-15 field extended
// di bawah diterima sekaligus; `/users/me` tidak valid ("Users are
// identified by integers") sehingga id integer dari sub JWT wajib.
// Bila extended ditolak (HTTP 400/404), permintaan diulang dengan field
// inti (subset terbukti) saja, jadi dashboard tetap jalan.
//
// Leaderboard/stories tidak punya endpoint baca yang terverifikasi di
// kode ini: field leaderboard/stories pada profil tidak terbukti ada,
// jadi fungsi terkait mengembalikan status tidak tersedia yang jujur
// (bukan menebak endpoint yang 404). Bila respons profil ternyata
// memuat datanya, data itu tetap diparse dan ditampilkan.
//
// Learn (.duolingo learn): sesi lesson memakai endpoint sesi yang sama
// dengan web (inspect live 2026-12-27: /lesson tanpa ID, sesi dibuat
// server dari kursus aktif). Bentuk endpoint diverifikasi dari wrapper
// komunitas publik, bukan dikarang:
//   POST /2017-06-30/sessions {challengeTypes, fromLanguage,
//        learningLanguage, type:'GLOBAL_PRACTICE', isFinalLevel, isV2,
//        juicy, smartTipsVersion} -> {id, challenges[]}
//        (KartikTalwar/duolingo get_vocabulary req_data; udondan/duolingo
//        spec "POST /2017-06-30/sessions"; gist sesi GLOBAL_PRACTICE)
//   PUT  /2017-06-30/sessions/{id} {…sesi utuh persis respons POST,
//        heartsLeft:0, startTime, endTime, enableBonusPoints,
//        failed:false, maxInLessonStreak, shouldLearnThings:true}
//        -> {xpGain, …}
//        (gist XP-farm rfoel + kenzn2/Duolingo-Lazy background.js:
//        challenges dikembalikan TANPA mutasi, heartsLeft wajib ada,
//        XP respons bernama xpGain — bukan xpGained. Mutasi challenge
//        correct/userAnswer/skipped + heartsLeft hilang + membaca
//        xpGained membuat XP live tidak masuk/terlaporkan +0,
//        2026-12-28.)
// Challenge: {type, prompt, choices[{text,image}], correctIndex,
// correctSolutions[], correctTokens[], displayTokens[{text,isBlank}],
// tts/audio} (tipe select/assist/form/judge/translate/listenTap/
// listen/name/completeReverseTranslation/selectTranscription dari
// dokumentasi tipe challenge komunitas). Jawaban learn adalah jawaban
// pengguna sendiri yang dinilai di chat; auto learn (.duolingo auto,
// atas permintaan pengguna) menjawab dari payload/AI gateway bot.
// Bila submit ditolak server, error jujur: XP tidak diklaim naik.
//
// Target lesson terbaru TIDAK bisa dipastikan dari API yang
// terverifikasi: satu-satunya tipe sesi per-skill di wrapper komunitas
// adalah SKILL_PRACTICE + skillId dari pohon skill legacy
// (KartikTalwar/duolingo _populate_voice_url_dictionary), sedangkan
// kursus path sekarang tidak mengisi pohon legacy itu (udondan/duolingo:
// "Courses on the learning path no longer fill the legacy skill tree";
// pemetaan live 2026-12-27: path tidak dikembalikan profil,
// skills/sections kosong). Tidak ada tipe LESSON/node path yang
// terverifikasi teks, jadi sesi yang diminta adalah GLOBAL_PRACTICE:
// sesi latihan berikutnya dari server, materi bisa pengulangan,
// BUKAN jaminan node path terbaru. UI wajib menyebutnya begitu.
//
// Transport bounded (lib/http.js fetchBuffer): host terkunci
// www.duolingo.com, redirect hanya ke host yang sama, respons dibatasi
// ukuran, timeout 25 detik. Cookie/token tidak pernah muncul di
// error/output. Semua ekspor berawalan duolingo/Duolingo agar tidak
// bertabrakan di namespace #scrap (loader menggabungkan named export
// semua scraper; nama generik seperti login/ENDPOINTS pernah tertimpa
// chatgpt-v2.js).
import { randomUUID } from 'node:crypto'
import { fetchBuffer } from '../http.js'

const BASE = 'https://www.duolingo.com'
const API_VERSION = '2017-06-30'
const RESPONSE_LIMIT = 2 * 1024 * 1024
const TIMEOUT_MS = 25000
const MAX_COOKIE_LENGTH = 16384
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// Field extended persis yang terbukti diterima live 2026-12-27 (15
// field); field inti adalah subset-nya untuk fallback 400/404.
const CORE_FIELDS = 'id,username,name,streak,totalXp,learningLanguage,fromLanguage,lingots,gems'
const EXTENDED_FIELDS = 'id,username,name,streak,totalXp,learningLanguage,fromLanguage,courses,achievements,streakData,currentCourseId,creationDate,hasPlus,lingots,gems'

export class DuolingoError extends Error {
   constructor(code, message, { status } = {}) {
      super(message)
      this.name = 'DuolingoError'
      this.code = code
      if (status !== undefined) this.status = status
   }
}
// Nama lama dipertahankan sebagai alias kelas yang sama.
export const DuolingoV2Error = DuolingoError
const fail = (code, message, options) => { throw new DuolingoError(code, message, options) }

const statusError = status => {
   if ([401, 403].includes(status))
      return new DuolingoError('SESSION_EXPIRED',
         `Sesi Duolingo kamu ditolak (HTTP ${status}): cookie kedaluwarsa atau tidak valid. Login ulang di chat pribadi dengan cookie baru dari duolingo.com.`,
         { status })
   if (status === 404)
      return new DuolingoError('NOT_FOUND',
         'Endpoint Duolingo tidak ditemukan (HTTP 404); API-nya mungkin berubah. Coba lagi nanti, atau laporkan ke owner.',
         { status })
   if (status === 429)
      return new DuolingoError('RATE_LIMITED',
         'Duolingo membatasi permintaan (HTTP 429). Tunggu beberapa menit lalu coba lagi.',
         { status })
   if (status >= 500)
      return new DuolingoError('API_ERROR',
         `Server Duolingo bermasalah (HTTP ${status}). Coba lagi nanti.`, { status })
   return new DuolingoError('API_ERROR',
      `Duolingo menolak permintaan (HTTP ${status}). Coba lagi nanti; bila terus gagal, login ulang dengan cookie baru.`,
      { status })
}

// ------------------------------------------------------------
// Cookie / JWT
// ------------------------------------------------------------

// Parse header Cookie menjadi Map (nama duplikat: nilai terakhir menang).
// Mengembalikan Map kosong untuk input tidak valid; tidak pernah
// menggemakan nilai cookie.
export const parseDuolingoCookie = cookieString => {
   const cookies = new Map()
   if (typeof cookieString !== 'string' || cookieString.length > MAX_COOKIE_LENGTH) return cookies
   const raw = cookieString.replace(/^\s*cookie\s*:\s*/i, '')
      .replace(/[\r\n\t]+/g, ';').trim()
   if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return cookies
   for (const segment of raw.split(';')) {
      const part = segment.trim()
      if (!part) continue
      const eq = part.indexOf('=')
      if (eq <= 0) continue
      const name = part.slice(0, eq).trim()
      const value = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
      if (name && value && !/[\s;]/.test(value)) cookies.set(name, value)
   }
   return cookies
}

const jwtPayload = token => {
   if (typeof token !== 'string') return null
   const parts = token.split('.')
   if (parts.length !== 3) return null
   try {
      // JWT memakai base64url; Buffer 'base64' lama bisa gagal/mis-decode.
      return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
   } catch { return null }
}

// User id numerik dari klaim sub JWT (cookie jwt_token atau token Bearer).
// Id ini hanya untuk membangun URL API, tidak untuk ditampilkan.
export const duolingoUserId = auth => {
   let token = null
   if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) token = auth.replace(/^Bearer\s+/i, '').trim()
   else if (typeof auth === 'string') token = parseDuolingoCookie(auth).get('jwt_token')
   const sub = jwtPayload(token)?.sub
   return sub != null && /^\d+$/.test(String(sub)) ? String(sub) : null
}

const authHeaders = auth => {
   if (typeof auth === 'string' && /^Bearer\s+\S+$/.test(auth.trim()))
      return { authorization: `Bearer ${auth.trim().replace(/^Bearer\s+/i, '')}` }
   const cookies = parseDuolingoCookie(auth)
   if (!cookies.get('jwt_token'))
      fail('MISSING_TOKEN', 'Cookie Duolingo tidak memuat jwt_token. Salin cookie lengkap dari duolingo.com (sudah login), lalu login ulang di chat pribadi.')
   return { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') }
}

// ------------------------------------------------------------
// Transport bounded, host terkunci
// ------------------------------------------------------------
const request = async (auth, pathname, { fetchImpl, method = 'GET', body } = {}) => {
   if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//') ||
      /[\u0000-\u001f\u007f\\]/.test(pathname))
      fail('INVALID_INPUT', 'Path API Duolingo tidak valid.')
   let result
   try {
      result = await fetchBuffer(`${BASE}${pathname}`, {
         method,
         headers: {
            accept: 'application/json',
            'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            origin: BASE,
            referer: `${BASE}/`,
            'user-agent': USER_AGENT,
            ...authHeaders(auth)
         },
         ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
         maxBytes: RESPONSE_LIMIT,
         timeoutMs: TIMEOUT_MS,
         // Redirect hanya boleh tetap di www.duolingo.com (cookie tidak
         // boleh menyeberang host); selain itu gagal tertutup.
         validateRedirect: url => {
            if (url.protocol !== 'https:' || url.hostname !== 'www.duolingo.com')
               fail('API_ERROR', `Duolingo mengalihkan ke host tak terduga (${url.hostname}); permintaan dihentikan demi keamanan sesi.`)
            return url
         },
         ...(fetchImpl ? { fetchImpl } : {})
      })
   } catch (error) {
      if (error instanceof DuolingoError) throw error
      const match = /^HTTP_(\d+)$/.exec(error?.code || '')
      if (match) throw statusError(Number(match[1]))
      if (error?.code === 'DOWNLOAD_LIMIT')
         fail('API_ERROR', 'Respons Duolingo terlalu besar untuk dibaca. Coba lagi nanti.')
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
         fail('TIMEOUT', 'Duolingo tidak merespons dalam 25 detik. Coba lagi nanti.')
      fail('NETWORK_ERROR', 'Gagal menghubungi Duolingo. Coba lagi nanti.')
   }
   if (!result.buffer.length) return null
   try { return JSON.parse(result.buffer.toString('utf8')) }
   catch { fail('API_ERROR', 'Respons Duolingo tidak dapat dibaca (bukan JSON). Coba lagi nanti.') }
}

// Inspect endpoint profil Duolingo (path relatif, host terkunci).
// Dipertahankan untuk pemanggil lama; path sembarang di host lain
// tidak lagi bisa (dulu inspectEndpoint menerima URL apa pun = SSRF).
export const inspectDuolingoApi = async (auth, path, options = {}) => request(auth, path, options)

// ------------------------------------------------------------
// Normalisasi profil (defensif terhadap bentuk respons)
// ------------------------------------------------------------
const num = value => {
   const n = Number(value)
   return value != null && value !== '' && Number.isFinite(n) ? n : null
}
const text = value => typeof value === 'string' && value.trim() ? value.trim() : null
const asArray = value => Array.isArray(value) ? value
   : value && typeof value === 'object' ? Object.values(value) : []

export const normalizeDuolingoCourse = course => {
   if (!course || typeof course !== 'object') return null
   return {
      // id kursus hanya untuk mencocokkan currentCourseId, tidak ditampilkan.
      id: text(course.id),
      title: text(course.title) || text(course.name),
      learningLanguage: text(course.learningLanguage) || text(course.language),
      fromLanguage: text(course.fromLanguage),
      xp: num(course.xp) ?? num(course.totalXp),
      crowns: num(course.crowns) ?? num(course.crown)
   }
}

export const normalizeDuolingoAchievement = item => {
   if (!item || typeof item !== 'object') return null
   return {
      name: text(item.name) || text(item.title) || text(item.id),
      status: text(item.status) || (item.completed === true ? 'selesai'
         : item.completed === false ? 'belum' : null),
      count: num(item.count) ?? num(item.current) ?? num(item.progress),
      goal: num(item.goal) ?? num(item.target) ?? num(item.total)
   }
}

// Profil ternormalisasi untuk tampilan; id pengguna tidak ikut keluar.
export const normalizeDuolingoProfile = raw => {
   const profile = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
   const courses = asArray(profile.courses).map(normalizeDuolingoCourse).filter(Boolean)
   const achievements = asArray(profile.achievements).map(normalizeDuolingoAchievement).filter(Boolean)
   const learningLanguage = text(profile.learningLanguage)
   const currentCourseId = text(profile.currentCourseId)
   const activeCourse = courses.find(course => currentCourseId && course.id === currentCourseId) ||
      courses.find(course => course.learningLanguage === learningLanguage) || courses[0] || null
   const streakData = profile.streakData && typeof profile.streakData === 'object' ? profile.streakData : {}
   return {
      username: text(profile.username),
      name: text(profile.name),
      xp: num(profile.totalXp) ?? num(profile.xp) ?? activeCourse?.xp ?? null,
      // Streak utama kosong -> currentStreak.length dari streakData.
      streak: num(profile.streak) ?? num(streakData.currentStreak?.length) ?? null,
      longestStreak: num(streakData.longestStreak?.length) ?? num(streakData.longestStreak),
      hasPlus: typeof profile.hasPlus === 'boolean' ? profile.hasPlus : null,
      creationDate: num(profile.creationDate),
      level: num(profile.level),
      learningLanguage,
      fromLanguage: text(profile.fromLanguage) || activeCourse?.fromLanguage || null,
      crowns: num(profile.crowns) ?? num(profile.crown) ?? activeCourse?.crowns ?? null,
      lingots: num(profile.lingots) ?? num(profile.lingot),
      gems: num(profile.gems) ?? num(profile.gem),
      courses,
      achievements
   }
}

const rawProfile = async (auth, options = {}) => {
   const userId = duolingoUserId(auth)
   if (!userId)
      fail('MISSING_USER_ID', 'Tidak dapat membaca user id dari jwt_token cookie. Salin cookie lengkap dari duolingo.com (sudah login), lalu login ulang di chat pribadi.')
   try {
      return await request(auth, `/${API_VERSION}/users/${userId}?fields=${EXTENDED_FIELDS}`, options)
   } catch (error) {
      // Field tambahan ditolak API: ulangi dengan field inti terverifikasi
      // agar dashboard/progress tetap jalan (courses/achievements kosong).
      if (error instanceof DuolingoError && [400, 404].includes(error.status))
         return request(auth, `/${API_VERSION}/users/${userId}?fields=${CORE_FIELDS}`, options)
      throw error
   }
}

// Verifikasi cookie bekerja. Mengembalikan { valid, username, profile }
// atau { valid: false, reason } — alasan tidak memuat cookie.
export const verifyDuolingoCookie = async (cookieString, options = {}) => {
   if (!cookieString || typeof cookieString !== 'string')
      return { valid: false, reason: 'Cookie kosong.' }
   if (!duolingoUserId(cookieString))
      return { valid: false, reason: 'jwt_token tidak ditemukan atau tidak valid di cookie. Salin semua cookie dari duolingo.com saat sudah login.' }
   try {
      const profile = normalizeDuolingoProfile(await rawProfile(cookieString, options))
      if (!profile.username && !profile.name)
         return { valid: false, reason: 'Duolingo tidak mengembalikan profil untuk cookie ini. Login ulang di browser lalu salin cookie baru.' }
      return { valid: true, username: profile.username || profile.name, profile }
   } catch (error) {
      return { valid: false, reason: error.message || 'Cookie tidak valid.' }
   }
}

// Login cookie = verifikasi saja. Tidak mengembalikan cookie agar
// tidak ter-echo ke chat/log.
export const duolingoLogin = async (cookieString, options = {}) => {
   const verified = await verifyDuolingoCookie(cookieString, options)
   if (!verified.valid) fail('INVALID_COOKIE', `Cookie tidak valid: ${verified.reason}`)
   return { username: verified.username, profile: verified.profile }
}

// ------------------------------------------------------------
// Login email/username + password
// ------------------------------------------------------------
// Endpoint dari riwayat kode pengguna sendiri (reverse engineering APK,
// commit 9d91e28/11fe795) + dokumentasi komunitas duolingo-client:
//   POST https://www.duolingo.com/2023-05-23/login
//        { identifier, password, distinctId }
//   POST https://www.duolingo.com/login  { login, password }
//        (200 walau password ditolak; cek field `failure`; JWT di
//        header respons `jwt`, user id di field `user_id`)
// Kandidat pertama yang dipakai; kandidat kedua HANYA bila yang pertama
// 404/405 (endpoint tidak ada) — password tidak dikirim berulang pada
// kegagalan kredensial/captcha agar tidak memicu kunci akun. JWT ditangkap
// defensif dari header `jwt`, Set-Cookie `jwt_token`, atau body
// (jwt_token/token/access_token/jwt, termasuk bersarang di data).
// Password tidak pernah disimpan, di-log, atau masuk pesan error.
const LOGIN_CANDIDATES = [
   { path: '/2023-05-23/login', body: (identifier, password, distinctId) => ({ identifier, password, distinctId }) },
   { path: '/login', body: (identifier, password) => ({ login: identifier, password }) }
]

const tokenFromLogin = (headers, body) => {
   const candidates = [
      headers?.get?.('jwt'),
      ...[...(headers?.getSetCookie?.() || []),
         headers?.get?.('set-cookie') || '']
         .map(value => /(?:^|[,;]\s*)jwt_token=([^;,]+)/.exec(value)?.[1]),
      body?.jwt_token, body?.token, body?.access_token, body?.jwt,
      body?.data?.jwt_token, body?.data?.token, body?.data?.access_token
   ]
   return candidates.find(value => typeof value === 'string' &&
      /^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$/.test(value.trim()))?.trim() || null
}

const loginFailure = (status, body) => {
   const text = [body?.failure, body?.error, body?.message, body?.code]
      .filter(value => typeof value === 'string').join(' ').toLowerCase()
   if (/captcha|recaptcha|blocked|challenge|verify.*human|robot/.test(text) || status === 403)
      return new DuolingoError('LOGIN_BLOCKED',
         'Login Duolingo ditolak pemeriksa keamanan (captcha/blokir IP, HTTP ' + status + '). ' +
         'Login pakai cookie saja sebagai gantinya: buka duolingo.com di browser, salin cookie, lalu login cookie di chat pribadi.',
         { status })
   if (/two.?factor|2fa|otp|verification code/.test(text))
      return new DuolingoError('LOGIN_2FA',
         'Akun Duolingo ini meminta verifikasi tambahan (2FA/kode) yang tidak bisa diselesaikan bot. Login pakai cookie dari browser saja.',
         { status })
   if (status === 429)
      return new DuolingoError('RATE_LIMITED',
         'Duolingo membatasi percobaan login (HTTP 429). Tunggu beberapa menit, atau login pakai cookie dari browser.',
         { status })
   if (status >= 500)
      return new DuolingoError('API_ERROR', `Server Duolingo bermasalah (HTTP ${status}). Coba lagi nanti.`, { status })
   return new DuolingoError('INVALID_CREDENTIALS',
      'Login Duolingo gagal: email/username atau password salah. Periksa lagi, atau login pakai cookie dari browser.',
      { status })
}

const postLogin = async (candidate, identifier, password, { fetchImpl, distinctId } = {}) => {
   let result
   try {
      result = await fetchBuffer(`${BASE}${candidate.path}`, {
         method: 'POST',
         headers: {
            accept: 'application/json',
            'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
            'content-type': 'application/json',
            origin: BASE,
            referer: `${BASE}/`,
            'user-agent': USER_AGENT
         },
         body: JSON.stringify(candidate.body(identifier, password, distinctId)),
         maxBytes: RESPONSE_LIMIT,
         timeoutMs: TIMEOUT_MS,
         // Body error dibaca untuk field failure/captcha; redirect keluar
         // host ditolak agar password tidak menyeberang host.
         readErrorBody: true,
         validateRedirect: url => {
            if (url.protocol !== 'https:' || url.hostname !== 'www.duolingo.com')
               fail('API_ERROR', `Duolingo mengalihkan ke host tak terduga (${url.hostname}); login dihentikan demi keamanan.`)
            return url
         },
         ...(fetchImpl ? { fetchImpl } : {})
      })
   } catch (error) {
      if (error instanceof DuolingoError) throw error
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
         fail('TIMEOUT', 'Duolingo tidak merespons dalam 25 detik. Coba lagi nanti.')
      fail('NETWORK_ERROR', 'Gagal menghubungi Duolingo. Coba lagi nanti.')
   }
   let body = null
   try { body = result.buffer.length ? JSON.parse(result.buffer.toString('utf8')) : null } catch { /* body non-JSON */ }
   return { status: result.status, headers: result.headers, body }
}

// Login dengan email/username + password. Mengembalikan
// { cookie, username, profile } — cookie HANYA untuk disimpan
// terenkripsi oleh plugin, tidak untuk ditampilkan. Password tidak
// ikut keluar dari fungsi ini.
export const loginDuolingoWithPassword = async (identifier, password, options = {}) => {
   const id = typeof identifier === 'string' ? identifier.trim() : ''
   if (!id || id.length > 254 || /\s/.test(id) ||
      typeof password !== 'string' || !password || password.length > 256)
      fail('INVALID_CREDENTIALS', 'Format login tidak valid. Gunakan: login <email/username> <password> di chat pribadi.')
   const distinctId = options.distinctId || randomUUID()
   let attempt = await postLogin(LOGIN_CANDIDATES[0], id, password, { ...options, distinctId })
   if ([404, 405].includes(attempt.status))
      attempt = await postLogin(LOGIN_CANDIDATES[1], id, password, { ...options, distinctId })
   const token = tokenFromLogin(attempt.headers, attempt.body)
   const failed = attempt.body?.failure || attempt.body?.error
   if (!token || failed || attempt.status >= 400)
      throw loginFailure(attempt.status, attempt.body)
   const cookie = `jwt_token=${token}`
   const verified = await verifyDuolingoCookie(cookie, options)
   if (!verified.valid)
      fail('LOGIN_FAILED', 'Login Duolingo diterima tetapi sesi hasilnya tidak dapat diverifikasi. Login pakai cookie dari browser saja.')
   return { cookie, username: verified.username, profile: verified.profile }
}

export const getDuolingoProfile = async (auth, options = {}) =>
   normalizeDuolingoProfile(await rawProfile(auth, options))

export const getDuolingoAchievements = async (auth, options = {}) =>
   (await getDuolingoProfile(auth, options)).achievements

const unavailable = what => ({
   available: false,
   message: what === 'Leaderboard'
      ? 'Data liga tidak tersedia lewat API profil Duolingo yang terverifikasi di bot ini, dan di web pun peserta liga baru tampil setelah kamu gabung minggu berjalan (selesaikan satu pelajaran dulu). Buka duolingo.com/leaderboard untuk melihatnya; dashboard/progress/courses/achievements tetap bisa dari sini.'
      : 'Stories tidak tersedia lewat API profil Duolingo yang terverifikasi di bot ini, dan tidak ada di navigasi web Duolingo. Dashboard/progress/courses/achievements tetap bisa dari sini.'
})

// Leaderboard/stories: hanya ditampilkan bila profil ternyata memuatnya;
// selain itu jujur tidak tersedia (endpoint terpisah belum terverifikasi,
// menebaknya hanya menghasilkan 404 seperti sebelumnya).
export const getDuolingoLeaderboard = async (auth, options = {}) => {
   const raw = await rawProfile(auth, options)
   const entries = asArray(raw?.leaderboard?.users ?? raw?.leaderboard)
      .filter(entry => entry && typeof entry === 'object')
      .map(entry => ({
         name: text(entry.name) || text(entry.username),
         xp: num(entry.xp) ?? num(entry.score) ?? num(entry.totalXp)
      }))
      .filter(entry => entry.name)
   return entries.length ? { available: true, entries } : unavailable('Leaderboard')
}

export const getDuolingoStories = async (auth, options = {}) => {
   const raw = await rawProfile(auth, options)
   const stories = asArray(raw?.stories?.stories ?? raw?.stories)
      .filter(story => story && typeof story === 'object')
      .map(story => ({
         title: text(story.title) || text(story.name),
         language: text(story.language) || text(story.learningLanguage)
      }))
      .filter(story => story.title)
   return stories.length ? { available: true, stories } : unavailable('Stories')
}

// ------------------------------------------------------------
// Learn: sesi lesson (mulai + submit jawaban pengguna)
// ------------------------------------------------------------
// Tipe challenge yang diminta ke server: hanya yang bisa dikerjakan
// lewat chat WhatsApp (pilihan ganda / ketik / dengarkan). Tipe lain
// (speak, match, dll.) tidak diminta; bila server tetap mengirimnya,
// normalisasi menandainya unsupported dan plugin melewatinya jujur.
export const DUOLINGO_CHALLENGE_TYPES = [
   'assist', 'characterMatch', 'characterSelect',
   'completeReverseTranslation', 'extendedMatch', 'form',
   'judge', 'listen', 'listenComplete', 'listenTap', 'match', 'name',
   'readComprehension', 'select', 'selectTranscription', 'translate'
]

const LANGUAGE_CODE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/
const MAX_CHALLENGES = 40

// Media soal hanya dari host Duolingo/CDN-nya, https saja. URL lain
// dibuang saat normalisasi (tidak pernah di-fetch plugin).
export const isDuolingoMediaUrl = value => {
   try {
      const url = new URL(String(value ?? ''))
      return url.protocol === 'https:' &&
         (url.hostname === 'duolingo.com' || url.hostname.endsWith('.duolingo.com') ||
          url.hostname.endsWith('.cloudfront.net'))
   } catch { return false }
}
const mediaUrl = value => isDuolingoMediaUrl(value) ? String(value) : null

const tokenText = value => typeof value === 'string' ? text(value)
   : text(value?.text) || text(value?.phrase) || text(value?.character) ||
     text(value?.transliteration) || null

// Penilaian ketik longgar: huruf kecil, aksen/tanda baca diabaikan,
// spasi diringkas. Bukan longgar soal kata yang berbeda.
export const normalizeDuolingoAnswer = value => String(value ?? '')
   .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
   .toLowerCase().replace(/[’‘]/g, "'")
   .replace(/[^a-z0-9' ]+/g, ' ')
   .replace(/\s+/g, ' ').trim()

const promptOf = raw => {
   const prompt = raw.prompt
   const direct = typeof prompt === 'string' ? text(prompt)
      : text(prompt?.text) || text(prompt?.sentence)
   if (direct) return direct
   if (Array.isArray(raw.displayTokens) && raw.displayTokens.length)
      return raw.displayTokens
         .map(token => token?.isBlank ? '_____' : tokenText(token) || '')
         .join(' ').replace(/\s+([.,!?])/g, '$1').trim() || null
   return text(raw.sentence) || text(raw.question) || text(raw.text)
}

const audioOf = raw => mediaUrl(raw.tts) || mediaUrl(raw.audio) ||
   mediaUrl(raw.audioUrl) || mediaUrl(raw.prompt?.tts) ||
   mediaUrl(raw.prompt?.audio) || mediaUrl(raw.metadata?.tts) || null

// Normalisasi satu challenge mentah menjadi soal chat:
// { index, type, kind: 'choice'|'typing'|'unsupported', prompt,
//   options: [{text, image}], correctIndex, correctText,
//   correctSolutions, bank: [kata], audioUrl, imageUrl }
// Soal tanpa prompt/pilihan/jawaban yang bisa dinilai = unsupported,
// tidak pernah jadi soal kosong.
// options.allowUnknownAnswer: untuk auto learn — soal pilihan/ketik
// tetap bisa dikerjakan AI walau payload tidak memuat jawaban benar
// (correctIndex/correctText null; kebenaran jawaban AI tidak diketahui
// lokal dan tidak boleh diklaim pasti).
export const normalizeDuolingoChallenge = (raw, index = 0, options = {}) => {
   const challenge = raw && typeof raw === 'object' ? raw : {}
   const type = text(challenge.type) || 'unknown'
   const choices = (Array.isArray(challenge.choices) ? challenge.choices : [])
      .map(choice => ({
         text: tokenText(choice),
         image: mediaUrl(choice?.image),
         correct: choice?.correct === true
      }))
      .filter(choice => choice.text)
   let correctIndex = Number.isInteger(challenge.correctIndex)
      ? challenge.correctIndex
      : choices.findIndex(choice => choice.correct)
   if (correctIndex < 0 || correctIndex >= choices.length) correctIndex = null
   const correctSolutions = (Array.isArray(challenge.correctSolutions)
      ? challenge.correctSolutions : []).map(tokenText).filter(Boolean)
   const correctTokens = (Array.isArray(challenge.correctTokens)
      ? challenge.correctTokens : []).map(tokenText).filter(Boolean)
   const blank = Array.isArray(challenge.displayTokens)
      ? challenge.displayTokens.find(token => token?.isBlank) : null
   const bank = [...choices.map(choice => choice.text),
      ...(Array.isArray(challenge.tokens) ? challenge.tokens.map(tokenText).filter(Boolean) : [])]
   // Soal pencocokan pasangan (match/extendedMatch/characterMatch):
   // pairs[{learningToken, fromToken, …}] — bentuk dari solver
   // komunitas ancym0n/Cerolingo solveMatch (field alternatif
   // learningWord/character/phrase/token/source/prompt dan
   // fromWord/translation/transliteration/target/answer).
   const pairs = (Array.isArray(challenge.pairs) ? challenge.pairs : [])
      .map(pair => ({
         left: tokenText(pair?.learningToken) || tokenText(pair?.learningWord) ||
            tokenText(pair?.character) || tokenText(pair?.phrase) ||
            tokenText(pair?.token) || tokenText(pair?.source) || tokenText(pair?.prompt),
         right: tokenText(pair?.fromToken) || tokenText(pair?.fromWord) ||
            tokenText(pair?.translation) || tokenText(pair?.transliteration) ||
            tokenText(pair?.target) || tokenText(pair?.answer)
      }))
      .filter(pair => pair.left && pair.right)
   const base = {
      index, type, kind: 'unsupported',
      pairs,
      prompt: promptOf(challenge),
      options: choices.map(({ text: optionText, image }) => ({ text: optionText, image })),
      correctIndex,
      correctSolutions,
      correctText: correctSolutions[0] || correctTokens.join(' ') ||
         tokenText(blank) || (correctIndex != null ? choices[correctIndex].text : null),
      bank: [...new Set(bank)],
      audioUrl: audioOf(challenge),
      imageUrl: mediaUrl(challenge.image) || mediaUrl(challenge.prompt?.image) ||
         mediaUrl(challenge.metadata?.image) || null
   }
   if (['match', 'extendedMatch', 'characterMatch'].includes(type)) {
      if (pairs.length >= 2)
         return {
            ...base, kind: 'match',
            prompt: base.prompt || 'Pindutin ang magkapares — ketuk/ketik pasangan yang cocok:',
            correctText: pairs.map(pair => `${pair.left} = ${pair.right}`).join(', ')
         }
      return base
   }
   const choiceTypes = ['assist', 'characterSelect', 'form', 'judge',
      'readComprehension', 'select', 'selectTranscription']
   if (choiceTypes.includes(type)) {
      // selectTranscription tanpa audio tidak bisa didengar = lewati.
      if (type === 'selectTranscription' && !base.audioUrl) return base
      if (choices.length >= 2 && (correctIndex != null || options.allowUnknownAnswer))
         return { ...base, kind: 'choice', prompt: base.prompt || 'Pilih jawaban yang benar:' }
      return base
   }
   if (['translate', 'listenTap', 'name', 'completeReverseTranslation',
      'listen', 'listenComplete'].includes(type)) {
      if (['listen', 'listenTap', 'listenComplete'].includes(type) && !base.audioUrl)
         return base
      if (!base.correctText && !options.allowUnknownAnswer) return base
      // name dengan pilihan lebih enak sebagai tombol.
      if (type === 'name' && choices.length >= 2 &&
         (correctIndex != null || options.allowUnknownAnswer))
         return { ...base, kind: 'choice', prompt: base.prompt || 'Pilih jawaban yang benar:' }
      const prompt = base.prompt ||
         (type.startsWith('listen')
            ? '🎧 Dengarkan voice note di atas, lalu ketik yang kamu dengar.'
            : null)
      if (!prompt) return base
      return { ...base, kind: 'typing', prompt }
   }
   return base
}

// Nilai jawaban pengguna untuk soal ternormalisasi.
// -> { recognized, correct, pickedIndex, answerText }
export const gradeDuolingoAnswer = (challenge, answer) => {
   const input = String(answer ?? '').trim()
   if (!challenge || challenge.kind === 'unsupported' || !input)
      return { recognized: false, correct: false, pickedIndex: null, answerText: input }
   if (challenge.kind === 'match') {
      // Terima "kiri = kanan" per baris/koma, atau "1=a, 2=b" terhadap
      // kolom yang ditampilkan plugin (kanan dirotasi deterministik).
      const pairs = challenge.pairs || []
      const rightShown = pairs.map((_, i) => pairs[(i + 1) % pairs.length].right)
      const wanted = new Set(pairs.map(pair =>
         [normalizeDuolingoAnswer(pair.left), normalizeDuolingoAnswer(pair.right)]
            .sort().join('|')))
      const given = new Set()
      for (const part of input.split(/[\n;,]+/).map(item => item.trim()).filter(Boolean)) {
         const split = part.split(/=|->|:/).map(item => item.trim())
         if (split.length !== 2) continue
         let [a, b] = split
         const numA = /^\d+$/.test(a) ? Number(a) - 1 : -1
         const letterB = /^[a-z]$/i.test(b) ? b.toLowerCase().charCodeAt(0) - 97 : -1
         if (numA >= 0 && letterB >= 0 && pairs[numA] && rightShown[letterB]) {
            a = pairs[numA].left; b = rightShown[letterB]
         }
         given.add([normalizeDuolingoAnswer(a), normalizeDuolingoAnswer(b)].sort().join('|'))
      }
      if (!given.size)
         return { recognized: false, correct: false, pickedIndex: null, answerText: input }
      return {
         recognized: true,
         correct: given.size === wanted.size && [...given].every(item => wanted.has(item)),
         pickedIndex: null, answerText: input
      }
   }
   if (challenge.kind === 'choice') {
      let picked = null
      const number = Number.parseInt(input, 10)
      if (/^\d+$/.test(input) && number >= 1 && number <= challenge.options.length)
         picked = number - 1
      else {
         const normalized = normalizeDuolingoAnswer(input)
         picked = challenge.options.findIndex(option =>
            normalizeDuolingoAnswer(option.text) === normalized)
         if (picked < 0) picked = null
      }
      if (picked === null)
         return { recognized: false, correct: false, pickedIndex: null, answerText: input }
      return {
         recognized: true,
         correct: picked === challenge.correctIndex,
         pickedIndex: picked,
         answerText: challenge.options[picked].text
      }
   }
   const accepted = [challenge.correctText, ...(challenge.correctSolutions || [])]
      .filter(Boolean).map(normalizeDuolingoAnswer)
   return {
      recognized: true,
      correct: accepted.includes(normalizeDuolingoAnswer(input)),
      pickedIndex: null,
      answerText: input
   }
}

// ------------------------------------------------------------
// Auto learn: solver berlapis (payload pasti -> AI gateway bot)
// ------------------------------------------------------------
// Label jujur sesi GLOBAL_PRACTICE untuk UI learn/auto.
export const DUOLINGO_PRACTICE_LABEL =
   'sesi latihan berikutnya dari server (materi bisa pengulangan, bukan jaminan node path terbaru)'

// Jawaban pasti dari payload challenge, atau null bila payload tidak
// memuatnya (baru saat itu AI gateway ditanya).
export const solveDuolingoChallengePayload = challenge => {
   if (!challenge || challenge.kind === 'unsupported') return null
   if (challenge.kind === 'choice' && challenge.correctIndex != null &&
      challenge.options?.[challenge.correctIndex])
      return {
         source: 'payload', pickedIndex: challenge.correctIndex,
         answerText: challenge.options[challenge.correctIndex].text, correct: true
      }
   if (challenge.kind === 'match' && challenge.pairs?.length)
      return {
         source: 'payload', pickedIndex: null,
         answerText: challenge.correctText, correct: true
      }
   if (challenge.kind === 'typing' && challenge.correctText)
      return {
         source: 'payload', pickedIndex: null,
         answerText: challenge.correctText, correct: true
      }
   return null
}

// Soal dengarkan tanpa transkrip di prompt tidak bisa dijawab AI teks:
// audio tidak dikirim ke gateway, jadi jangan menebak. Auto learn
// melewatinya seperti tombol "tidak bisa mendengar sekarang"
// (skipped + jawaban kosong di payload submit; tidak ada field
// cantListen terverifikasi di sumber komunitas), sesi tetap submit.
export const duolingoChallengeNeedsAudio = challenge =>
   ['listen', 'listenTap', 'listenComplete', 'selectTranscription']
      .includes(challenge?.type) && !solveDuolingoChallengePayload(challenge)

// Prompt AI gateway: soal + pilihan/bank kata saja, tanpa cookie,
// tanpa jawaban benar payload, format balasan dikunci ketat.
export const buildDuolingoAiPrompt = (challenge, { learningLanguage, fromLanguage } = {}) => {
   const lines = [
      `Kursus Duolingo: belajar ${learningLanguage || '?'} dari ${fromLanguage || '?'}.`,
      `Tipe soal: ${challenge.type}`,
      `Soal: ${challenge.prompt}`
   ]
   if (challenge.kind === 'match')
      lines.push('Pasangan kiri:', ...challenge.pairs.map((pair, i) => `${i + 1}. ${pair.left}`),
         'Pilihan kanan:', ...challenge.pairs.map((pair, i) => `${String.fromCharCode(97 + i)}. ${pair.right}`))
   else if (challenge.kind === 'choice')
      lines.push('Pilihan:', ...challenge.options.map((option, i) => `${i + 1}. ${option.text}`))
   else if (challenge.bank?.length)
      lines.push(`Bank kata (susun hanya dari kata ini): ${challenge.bank.join(' • ')}`)
   lines.push(challenge.kind === 'choice'
      ? 'Balas HANYA nomor pilihan yang benar (satu angka), tanpa penjelasan.'
      : 'Balas HANYA teks jawaban akhirnya, satu baris, tanpa penjelasan.')
   return [
      {
         role: 'system',
         content: 'Kamu menjawab soal Duolingo. Ikuti format balasan persis; ' +
            'jangan menambah penjelasan, jangan mengarang pilihan di luar daftar.'
      },
      { role: 'user', content: lines.join('\n') }
   ]
}

// Parse balasan AI secara ketat + validasi terhadap pilihan/bank kata.
// -> { pickedIndex, answerText } atau null bila format tidak valid /
// jawaban di luar pilihan. Nomor yang ambigu (dua angka berbeda)
// ditolak, bukan ditebak.
export const parseDuolingoAiAnswer = (challenge, reply) => {
   const text = String(reply ?? '').trim()
   if (!challenge || challenge.kind === 'unsupported' || !text || text.length > 500)
      return null
   if (challenge.kind === 'choice') {
      const normalized = normalizeDuolingoAnswer(text)
      const byText = challenge.options.findIndex(option =>
         normalizeDuolingoAnswer(option.text) === normalized)
      if (byText >= 0)
         return { pickedIndex: byText, answerText: challenge.options[byText].text }
      const numbers = [...new Set((text.match(/\d+/g) || []).map(Number))]
      if (numbers.length !== 1) return null
      const picked = numbers[0] - 1
      if (picked < 0 || picked >= challenge.options.length) return null
      // Selain nomor (dan label "jawaban:"), tidak boleh ada teks lain
      // yang bisa berarti pilihan berbeda.
      const rest = normalizeDuolingoAnswer(text.replace(/\d+/g, ' '))
         .replace(/\b(jawaban|pilihan|nomor|answer|option)\b/g, '').trim()
      if (rest) return null
      return { pickedIndex: picked, answerText: challenge.options[picked].text }
   }
   const firstLine = text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || ''
   const answer = firstLine
      .replace(/^(jawaban|answer)\s*[:\-]\s*/i, '')
      .replace(/^["'“”]+|["'“”]+$/g, '').trim()
   if (!answer || answer.length > 200) return null
   if (challenge.bank?.length) {
      const bank = new Set(challenge.bank.map(normalizeDuolingoAnswer))
      const words = normalizeDuolingoAnswer(answer).split(' ').filter(Boolean)
      if (!words.length || words.some(word => !bank.has(word))) return null
   }
   return { pickedIndex: null, answerText: answer }
}

// Mulai sesi lesson untuk pasangan bahasa kursus. Mengembalikan sesi
// mentah server {id, challenges, …} — plugin menyimpan sesi ini untuk
// submit; jangan tampilkan mentah ke chat (memuat jawaban benar).
export const startDuolingoSession = async (auth, { fromLanguage, learningLanguage } = {}, options = {}) => {
   if (!LANGUAGE_CODE.test(String(fromLanguage ?? '')) ||
      !LANGUAGE_CODE.test(String(learningLanguage ?? '')))
      fail('INVALID_INPUT', 'Pasangan bahasa kursus Duolingo tidak valid. Cek daftar kursusmu lalu coba lagi.')
   const session = await request(auth, `/${API_VERSION}/sessions`, {
      ...options,
      method: 'POST',
      body: {
         challengeTypes: DUOLINGO_CHALLENGE_TYPES,
         fromLanguage, learningLanguage,
         type: 'GLOBAL_PRACTICE', enableBonusPoints: false,
         isFinalLevel: false, isV2: true, juicy: true, smartTipsVersion: 2
      }
   })
   if (!session || typeof session !== 'object' || session.id == null ||
      !Array.isArray(session.challenges) || !session.challenges.length)
      fail('API_ERROR', 'Duolingo tidak mengembalikan sesi lesson yang bisa dikerjakan. Coba lagi nanti, atau kerjakan lesson di aplikasi Duolingo.')
   if (session.challenges.length > MAX_CHALLENGES)
      session.challenges = session.challenges.slice(0, MAX_CHALLENGES)
   return session
}

// Submit sesi yang sudah dikerjakan pengguna di chat. answers:
// [{correct, answerText, skipped}] sejajar challenges (hasil penilaian
// lokal jawaban pengguna sendiri). XP hanya dilaporkan dari respons
// server; gagal submit = error jujur, XP tidak diklaim naik.
export const submitDuolingoSession = async (auth, session, {
   answers = [], startedAt = Date.now(), endedAt = Date.now()
} = {}, options = {}) => {
   if (!session || typeof session !== 'object' || session.id == null ||
      !Array.isArray(session.challenges))
      fail('INVALID_INPUT', 'Sesi lesson Duolingo tidak valid untuk disubmit.')
   let streak = 0, maxInLessonStreak = 0
   for (const answer of answers) {
      streak = answer?.correct ? streak + 1 : 0
      maxInLessonStreak = Math.max(maxInLessonStreak, streak)
   }
   // Payload persis bentuk terverifikasi komunitas (gist XP-farm +
   // Duolingo-Lazy): sesi utuh TANPA mutasi challenges, heartsLeft
   // wajib, failed:false, shouldLearnThings:true. Menambah field
   // correct/userAnswer/skipped per challenge dan menghilangkan
   // heartsLeft membuat server menerima PUT tanpa mengkreditkan XP.
   const endTime = Math.floor(Math.max(endedAt, startedAt + 1000) / 1000)
   const body = {
      ...session,
      heartsLeft: 0,
      startTime: Math.min(Math.floor(startedAt / 1000), endTime - 1),
      enableBonusPoints: false,
      endTime,
      failed: false,
      maxInLessonStreak: Math.max(maxInLessonStreak, 1),
      shouldLearnThings: true
   }
   const result = await request(auth,
      `/${API_VERSION}/sessions/${encodeURIComponent(String(session.id))}`,
      { ...options, method: 'PUT', body })
   const xpGained = num(result?.xpGain) ?? num(result?.xpGained) ?? num(result?.xp) ??
      num(result?.xpGainedInSession) ?? null
   return {
      xpGained,
      heartsLeft: num(result?.heartsLeft) ?? num(result?.health?.heartsLeft),
      streak: num(result?.streak)
   }
}

// Referensi endpoint terverifikasi saja (host lain dari reverse
// engineering APK tidak dipakai bot dan tidak diklaim bekerja).
export const DUOLINGO_ENDPOINTS = {
   base: BASE,
   profile: id => `/${API_VERSION}/users/${id}?fields=${CORE_FIELDS}`,
   sessions: `/${API_VERSION}/sessions`
}
