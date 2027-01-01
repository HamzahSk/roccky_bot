// DeepArena (deeparena.ai) — arena perbandingan model AI; gist asal
// memakai puppeteer untuk generate image, di sini API web-nya langsung
// (panel tidak menjalankan Chromium):
//   GET  /api/v1/arena/config?source=CHAT_IMAGE   -> arena image
//   GET  /api/v1/arena/{id}/models                -> daftar model
//   POST /api/v1/auth/email/code   {email}        -> kirim kode 6 digit
//   POST /api/v1/auth/email/login  {email, code}  -> sesi cookie arena_sid
//   GET  /api/v1/users/me, /api/v1/quota/me       -> akun + kredit
//   POST /api/v1/battle/sessions   {source:'CHAT_IMAGE'}
//   POST /api/v1/battle/sessions/{code}/turns {userQuery, modelAId?}
//   GET  /api/v1/battle/turns/{code}/status, /battle/sessions/{code}
// Login email+OTP tanpa password; server bisa meminta captcha
// (HUMAN_VERIFICATION_REQUIRED) — itu tidak dibypass, error jujur.
// Transport bounded, host hanya deeparena.ai (+subdomain untuk gambar
// hasil); host di luar allowlist disebut namanya di error.
import { fetchBuffer, publicUrl } from '../http.js'

const BASE = 'https://deeparena.ai'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const JSON_MAX = 2 * 1024 * 1024
const IMAGE_MAX = 16 * 1024 * 1024

export class DeeparenaError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'DeeparenaError'
      this.code = code
   }
}
const fail = (code, message) => { throw new DeeparenaError(code, message) }

const hostAllowed = hostname => {
   const host = String(hostname || '').toLowerCase().replace(/\.$/, '')
   return host === 'deeparena.ai' || host.endsWith('.deeparena.ai')
}
export const deeparenaAssertHost = url => {
   const parsed = publicUrl(url, { maxLength: 8192 })
   if (parsed.protocol !== 'https:' || !hostAllowed(parsed.hostname))
      fail('DEEPARENA_HOST', `Host ${parsed.hostname} tidak termasuk allowlist DeepArena, jadi permintaan dibatalkan.`)
   return parsed
}

const cookieHeader = cookies => {
   if (!cookies) return null
   if (typeof cookies === 'string') return cookies.trim() || null
   if (Array.isArray(cookies))
      return cookies.map(c => typeof c === 'string' ? c.split(';')[0] : `${c.name}=${c.value}`).join('; ') || null
   const entries = Object.entries(cookies)
   return entries.length ? entries.map(([k, v]) => `${k}=${v}`).join('; ') : null
}

// Ambil pasangan nama=nilai dari header Set-Cookie (arena_sid dll).
export const deeparenaParseSetCookie = headers => {
   const raw = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie()
      : headers?.get?.('set-cookie') ? [headers.get('set-cookie')] : []
   const jar = {}
   for (const line of raw) {
      const pair = String(line).split(';')[0]
      const eq = pair.indexOf('=')
      if (eq > 0) jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
   }
   return jar
}

// Cookie tempel user: terima header lengkap / Netscape-ish baris, hanya
// pasangan nama=nilai yang dipertahankan; arena_sid wajib ada.
export const deeparenaParseCookies = input => {
   const text = String(input || '').trim()
   const jar = {}
   for (const part of text.split(/[;\n]/)) {
      const seg = part.trim()
      const eq = seg.indexOf('=')
      if (eq < 1) continue
      const name = seg.slice(0, eq).trim().split(/\s+/).pop()
      const value = seg.slice(eq + 1).trim().replace(/^"|"$/g, '')
      if (/^[A-Za-z0-9_.-]+$/.test(name) && value && !/[\u0000-\u001f\u007f]/.test(value))
         jar[name] = value
   }
   if (!jar.arena_sid)
      fail('DEEPARENA_COOKIE', 'Cookie DeepArena tidak valid: tidak ada arena_sid. Salin header Cookie lengkap dari deeparena.ai setelah login.')
   return jar
}

const errorFor = (status, code, message) => {
   const c = String(code || '')
   if (/HUMAN_VERIFICATION|CAPTCHA/i.test(c))
      return new DeeparenaError('DEEPARENA_CAPTCHA',
         'DeepArena meminta verifikasi captcha untuk langkah ini, jadi bot tidak bisa melanjutkannya otomatis. Coba lagi nanti, atau login cookie sendiri dari browser.')
   if (status === 401 || /UNAUTHORIZED/i.test(c))
      return new DeeparenaError('DEEPARENA_SESSION',
         'Sesi DeepArena tidak valid/kedaluwarsa. Login ulang dengan perintah login DeepArena.')
   if (/ACCOUNT_BLOCKED|BLOCKED/i.test(c))
      return new DeeparenaError('DEEPARENA_BLOCKED', 'Akun DeepArena ini dibatasi server. Buat akun baru (recreate) atau pakai cookie akun lain.')
   if (/QUOTA|CREDIT|INSUFFICIENT|BALANCE/i.test(c))
      return new DeeparenaError('DEEPARENA_QUOTA', 'Kredit DeepArena akun ini tidak cukup untuk generate. Tunggu kredit harian reset atau recreate akun.')
   if (/GUEST/i.test(c))
      return new DeeparenaError('DEEPARENA_GUEST', 'DeepArena menolak mode tamu untuk generate ini. Login dulu ya.')
   if (status === 429)
      return new DeeparenaError('DEEPARENA_RATE', 'DeepArena membatasi laju permintaan (HTTP 429). Tunggu sebentar lalu coba lagi.')
   const detail = String(message || '').slice(0, 160)
   return new DeeparenaError('DEEPARENA_HTTP',
      `DeepArena menolak permintaan (deeparena.ai HTTP ${status}${c ? `, kode ${c}` : ''})${detail ? `: ${detail}` : ''}.`)
}

const request = async (path, { method = 'GET', body, cookies, fingerprint, fetchImpl, timeoutMs = 30000 } = {}) => {
   const url = deeparenaAssertHost(BASE + path)
   let result
   try {
      result = await fetchBuffer(url.href, {
         method,
         body: body === undefined ? undefined : JSON.stringify(body),
         headers: {
            'user-agent': UA,
            'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(cookieHeader(cookies) ? { cookie: cookieHeader(cookies) } : {}),
            ...(fingerprint ? { 'x-device-fingerprint': fingerprint } : {})
         },
         maxBytes: JSON_MAX,
         timeoutMs,
         readErrorBody: true,
         validateRedirect: next => { deeparenaAssertHost(next); return next },
         ...(fetchImpl ? { fetchImpl } : {})
      })
   } catch (error) {
      if (error instanceof DeeparenaError) throw error
      fail('DEEPARENA_NETWORK', `Tidak bisa menghubungi deeparena.ai (${error?.code || error?.message || 'jaringan'}). Coba lagi nanti.`)
   }
   let json = null
   try { json = JSON.parse(result.buffer.toString('utf8')) } catch { /* di bawah */ }
   if (!json || typeof json !== 'object')
      fail('DEEPARENA_INVALID', `Respons deeparena.ai tidak dapat dibaca (HTTP ${result.status}).`)
   if (json.success === false || result.status >= 400)
      throw errorFor(result.status, json.code, json.message)
   return { data: json.data ?? json, cookies: deeparenaParseSetCookie(result.headers), status: result.status }
}

const text = (v, max = 200) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const num = v => Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null

export const normalizeDeeparenaModel = raw => {
   if (!raw || typeof raw !== 'object') return null
   const name = text(raw.modelName || raw.name, 80)
   const code = text(raw.code, 80)
   if (!name || !code) return null
   return {
      modelId: num(raw.modelId ?? raw.id),
      code,
      name,
      vendor: text(raw.vendor, 60),
      tier: text(raw.tier, 20),
      priceUnits: num(raw.priceUnits),
      locked: raw.locked === true,
      imageEdit: raw.capabilities?.imageEdit === true
   }
}

// Daftar model image publik (tanpa login).
export const deeparenaModels = async (options = {}) => {
   const config = await request('/api/v1/arena/config?source=CHAT_IMAGE', options)
   const arenaId = num(config.data?.id)
   if (!arenaId) fail('DEEPARENA_INVALID', 'Konfigurasi arena image DeepArena tidak dapat dibaca.')
   const models = await request(`/api/v1/arena/${arenaId}/models`, options)
   const list = (Array.isArray(models.data) ? models.data : [])
      .map(normalizeDeeparenaModel).filter(Boolean)
   if (!list.length) fail('DEEPARENA_INVALID', 'Daftar model image DeepArena kosong/tidak dapat dibaca.')
   return list
}

const validEmail = email => {
   const value = String(email || '').trim().toLowerCase()
   if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || value.length > 254)
      fail('DEEPARENA_EMAIL', 'Alamat email tidak valid untuk login DeepArena.')
   return value
}

// Kirim kode OTP 6 digit ke email. Tanpa captcha dulu (persis web);
// server yang meminta captcha menghasilkan error jujur.
export const deeparenaSendEmailCode = async (email, options = {}) => {
   const { data, cookies } = await request('/api/v1/auth/email/code', {
      ...options, method: 'POST', body: { email: validEmail(email) }
   })
   return { sent: true, cookies }
}

export const deeparenaEmailLogin = async (email, code, options = {}) => {
   const otp = String(code || '').trim()
   if (!/^\d{6}$/.test(otp)) fail('DEEPARENA_CODE', 'Kode verifikasi DeepArena harus 6 digit.')
   const { data, cookies } = await request('/api/v1/auth/email/login', {
      ...options, method: 'POST', body: { email: validEmail(email), code: otp }
   })
   const jar = { ...(typeof options.cookies === 'object' && !Array.isArray(options.cookies) ? options.cookies : {}), ...cookies }
   if (!jar.arena_sid)
      fail('DEEPARENA_SESSION', 'Login DeepArena berhasil di server tapi cookie sesi (arena_sid) tidak diterima. Coba login cookie sendiri.')
   return {
      cookies: jar,
      nickname: text(data?.nickname || data?.name, 80),
      accountStatus: text(data?.accountStatus, 40)
   }
}

export const deeparenaAccount = async (session, options = {}) => {
   const opts = { ...options, cookies: session?.cookies, fingerprint: session?.fingerprint }
   const me = await request('/api/v1/users/me', opts)
   let quota = null
   try { quota = (await request('/api/v1/quota/me', opts)).data } catch { /* kredit opsional */ }
   const pick = (obj, keys) => {
      for (const key of keys) if (num(obj?.[key]) !== null) return num(obj[key])
      return null
   }
   return {
      nickname: text(me.data?.nickname || me.data?.name, 80),
      email: text(me.data?.email, 254),
      accountStatus: text(me.data?.accountStatus || me.data?.status, 40),
      credits: quota ? pick(quota, ['balance', 'credits', 'credit', 'available', 'remaining', 'quota']) : null,
      cookies: me.cookies
   }
}

// Kumpulkan URL gambar hasil dari bentuk turn/sesi apa pun (slots[].images[]).
export const deeparenaExtractImages = (value, out = [], seen = new Set()) => {
   if (!value || typeof value !== 'object' || seen.has(value) || out.length >= 8) return out
   seen.add(value)
   if (Array.isArray(value)) {
      for (const item of value) deeparenaExtractImages(item, out, seen)
      return out
   }
   const url = text(value.url, 8192)
   if (url && (value.assetCode || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url) || url.startsWith('/api/'))) {
      const absolute = url.startsWith('/') ? BASE + url : url
      if (!out.includes(absolute)) out.push(absolute)
   }
   for (const item of Object.values(value)) deeparenaExtractImages(item, out, seen)
   return out
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
   const timer = setTimeout(resolve, ms)
   signal?.addEventListener?.('abort', () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('Dibatalkan'), { name: 'AbortError' }))
   }, { once: true })
})

// Generate satu gambar dengan akun user. Polling status/sesi sampai
// gambar muncul; deadline total, bukan menggantung selamanya.
export const deeparenaGenerateImage = async (session, { prompt, modelCode, onProgress, signal, fetchImpl, pollMs = 5000, timeoutMs = 240000 } = {}) => {
   const query = String(prompt || '').trim()
   if (!query) fail('DEEPARENA_PROMPT', 'Prompt gambar wajib diisi.')
   if (query.length > 2000) fail('DEEPARENA_PROMPT', 'Prompt gambar terlalu panjang (maks. 2000 karakter).')
   const opts = { cookies: session?.cookies, fingerprint: session?.fingerprint, fetchImpl, signal }
   let model = null
   if (modelCode) {
      const models = await deeparenaModels({ fetchImpl, signal })
      model = models.find(m => m.code === String(modelCode).trim().toLowerCase()) || null
      if (!model)
         fail('DEEPARENA_MODEL', `Model "${String(modelCode).slice(0, 60)}" tidak ada di daftar model image DeepArena. Lihat daftar model dulu.`)
   }
   onProgress?.('session')
   const created = await request('/api/v1/battle/sessions', {
      ...opts, method: 'POST', body: { source: 'CHAT_IMAGE' }
   })
   const sessionCode = text(created.data?.sessionCode, 200)
   if (!sessionCode) fail('DEEPARENA_INVALID', 'DeepArena tidak mengembalikan kode sesi generate.')
   onProgress?.('turn')
   const turn = await request(`/api/v1/battle/sessions/${encodeURIComponent(sessionCode)}/turns`, {
      ...opts, method: 'POST', timeoutMs: 60000,
      body: { userQuery: query, ...(model?.modelId ? { modelAId: model.modelId } : {}) }
   })
   const turnCode = text(turn.data?.turnCode, 200)
   let images = deeparenaExtractImages(turn.data)
   const deadline = Date.now() + timeoutMs
   while (!images.length && Date.now() < deadline) {
      onProgress?.('waiting')
      await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())), signal)
      const paths = [
         turnCode ? `/api/v1/battle/turns/${encodeURIComponent(turnCode)}/status` : null,
         `/api/v1/battle/sessions/${encodeURIComponent(sessionCode)}`
      ].filter(Boolean)
      for (const path of paths) {
         try {
            const { data } = await request(path, opts)
            images = deeparenaExtractImages(data)
            const failed = JSON.stringify(data).match(/"answerStatus"\s*:\s*"(FAILED|ERROR)"/)
            if (!images.length && failed)
               fail('DEEPARENA_GENERATE', 'Model DeepArena gagal membuat gambar untuk prompt ini. Coba prompt/model lain.')
            if (images.length) break
         } catch (error) {
            if (error instanceof DeeparenaError && error.code !== 'DEEPARENA_HTTP') throw error
         }
      }
   }
   if (!images.length)
      fail('DEEPARENA_TIMEOUT', 'Generate gambar DeepArena belum selesai dalam batas waktu. Kredit/limit tidak dipotong; coba lagi.')
   onProgress?.('download')
   const url = deeparenaAssertHost(images[0])
   let downloaded
   try {
      downloaded = await fetchBuffer(url.href, {
         headers: { 'user-agent': UA, ...(cookieHeader(session?.cookies) ? { cookie: cookieHeader(session.cookies) } : {}) },
         maxBytes: IMAGE_MAX, timeoutMs: 60000, readErrorBody: true,
         validateRedirect: next => { deeparenaAssertHost(next); return next },
         ...(fetchImpl ? { fetchImpl } : {}), ...(signal ? { signal } : {})
      })
   } catch (error) {
      if (error instanceof DeeparenaError) throw error
      fail('DEEPARENA_DOWNLOAD', `Gambar hasil DeepArena tidak dapat diunduh dari ${url.hostname} (${error?.code || 'jaringan'}).`)
   }
   const buffer = downloaded.buffer
   const isImage = buffer.length > 12 && (
      (buffer[0] === 0x89 && buffer[1] === 0x50) || // PNG
      (buffer[0] === 0xff && buffer[1] === 0xd8) || // JPEG
      buffer.toString('ascii', 0, 4) === 'RIFF' || // WEBP
      buffer.toString('ascii', 0, 4) === 'GIF8')
   if (!isImage || downloaded.status >= 400)
      fail('DEEPARENA_DOWNLOAD', `Hasil dari ${url.hostname} bukan file gambar yang valid (HTTP ${downloaded.status}).`)
   return { buffer, model, prompt: query, imageCount: images.length }
}
