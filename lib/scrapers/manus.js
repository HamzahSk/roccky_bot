// Manus (manus.im) — agen AI otonom; gist asal (hazeloffc) adalah
// klien cookie session_id untuk endpoint baca api.manus.im:
//   GET  /api/chat/listMainModelCandidates   -> kandidat model utama
//   GET  /api/chat/getSessionV2?sessionId=   -> detail task/sesi
//   GET  /api/chat/getSessionOutline?sessionId=
//   GET  /api/chat/getSessionFilesV2?sessionId=
//   POST /user.v1.UserService/GetAvailableCredits (Connect RPC JSON)
//   POST /session.v1.SessionService/ListSessions  (Connect RPC JSON)
// Auth: cookie session_id (JWT) + header Authorization Bearer yang sama.
// Membuat task baru di web Manus berjalan lewat websocket chat
// (wss://api.manus.im) yang protokolnya tidak terdokumentasi dan tidak
// ada di gist, jadi fitur ini tidak mengarang endpoint buat task.
// Registrasi email Manus memakai password + kode verifikasi email,
// lalu verifikasi nomor HP, dan form-nya dilindungi Turnstile/hCaptcha
// (sitekey ada di bundle login) — login temp-mail otomatis karena itu
// tidak bisa diselesaikan bot dan tidak dibypass; jalur masuknya
// cookie akun sendiri. Transport bounded, host hanya api.manus.im.
import { fetchBuffer, publicUrl } from '../http.js'

const BASE = 'https://api.manus.im'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const JSON_MAX = 4 * 1024 * 1024

export class ManusError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'ManusError'
      this.code = code
   }
}
const fail = (code, message) => { throw new ManusError(code, message) }

export const manusAssertHost = url => {
   const parsed = publicUrl(url, { maxLength: 8192 })
   if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'api.manus.im')
      fail('MANUS_HOST', `Host ${parsed.hostname} tidak termasuk allowlist Manus, jadi permintaan dibatalkan.`)
   return parsed
}

// Cookie tempel user: header lengkap, baris Netscape-ish, atau JWT
// session_id polos. Pasangan rusak dibuang; session_id wajib ada.
export const manusParseCookies = input => {
   const text = String(input || '').trim()
   const jar = {}
   if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text))
      jar.session_id = text
   for (const part of text.split(/[;\n]/)) {
      const seg = part.trim()
      const eq = seg.indexOf('=')
      if (eq < 1) continue
      const name = seg.slice(0, eq).trim().split(/\s+/).pop()
      const value = seg.slice(eq + 1).trim().replace(/^"|"$/g, '')
      if (/^[A-Za-z0-9_.-]+$/.test(name) && value && !/[\u0000-\u001f\u007f]/.test(value))
         jar[name] = value
   }
   if (!jar.session_id)
      fail('MANUS_COOKIE', 'Cookie Manus tidak valid: tidak ada session_id. Salin header Cookie lengkap dari manus.im setelah login, atau tempel nilai session_id-nya saja.')
   return jar
}

const cookieJar = cookies => {
   if (!cookies) return {}
   if (typeof cookies === 'string') {
      try { return manusParseCookies(cookies) } catch { return {} }
   }
   if (Array.isArray(cookies)) {
      const jar = {}
      for (const c of cookies) {
         if (typeof c === 'string') Object.assign(jar, manusParseCookies(c))
         else if (c?.name) jar[c.name] = String(c.value ?? '')
      }
      return jar
   }
   return { ...cookies }
}

// Klaim JWT session_id (nama/email/exp) untuk kartu akun; nilai mentah
// token tidak pernah keluar dari modul ini.
export const manusDecodeSession = cookies => {
   const token = cookieJar(cookies).session_id || ''
   const parts = token.split('.')
   if (parts.length < 2) return null
   try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
      return {
         name: typeof payload.name === 'string' ? payload.name : null,
         email: typeof payload.email === 'string' ? payload.email : null,
         type: typeof payload.type === 'string' ? payload.type : null,
         expiresAt: Number.isFinite(payload.exp) ? payload.exp * 1000 : null
      }
   } catch { return null }
}

const errorFor = (status, code, message) => {
   const c = String(code || '')
   if (/CAPTCHA|HUMAN_VERIFICATION/i.test(c) || /captcha/i.test(String(message || '')))
      return new ManusError('MANUS_CAPTCHA',
         'Manus meminta verifikasi captcha untuk langkah ini, jadi bot tidak bisa melanjutkannya otomatis. Login cookie sendiri dari browser.')
   if (status === 401 || status === 403 || /unauthenticated|unauthorized/i.test(c + message))
      return new ManusError('MANUS_SESSION',
         'Sesi Manus tidak valid/kedaluwarsa. Login ulang cookie dari manus.im di chat pribadi.')
   if (status === 404)
      return new ManusError('MANUS_NOT_FOUND', 'Data Manus yang diminta tidak ditemukan (HTTP 404). Periksa ID task-nya.')
   if (status === 429)
      return new ManusError('MANUS_RATE', 'Manus membatasi laju permintaan (HTTP 429). Tunggu sebentar lalu coba lagi.')
   const detail = String(message || '').slice(0, 160)
   return new ManusError('MANUS_HTTP',
      `Manus menolak permintaan (api.manus.im HTTP ${status}${c ? `, kode ${c}` : ''})${detail ? `: ${detail}` : ''}.`)
}

const request = async (path, { method = 'GET', body, cookies, fetchImpl, timeoutMs = 30000 } = {}) => {
   const url = manusAssertHost(BASE + path)
   const jar = cookieJar(cookies)
   const cookieHeader = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
   let result
   try {
      result = await fetchBuffer(url.href, {
         method,
         body: body === undefined ? undefined : JSON.stringify(body),
         headers: {
            'user-agent': UA,
            'accept': 'application/json',
            'origin': 'https://manus.im',
            'referer': 'https://manus.im/app',
            'x-client-platform': jar.manus_client_platform || 'web',
            ...(jar.manus_client_version ? { 'x-client-version': jar.manus_client_version } : {}),
            ...(cookieHeader ? { cookie: cookieHeader } : {}),
            ...(jar.session_id ? { authorization: `Bearer ${jar.session_id}` } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' })
         },
         maxBytes: JSON_MAX,
         timeoutMs,
         readErrorBody: true,
         validateRedirect: next => { manusAssertHost(next); return next },
         ...(fetchImpl ? { fetchImpl } : {})
      })
   } catch (error) {
      if (error instanceof ManusError) throw error
      fail('MANUS_NETWORK', `Tidak bisa menghubungi api.manus.im (${error?.code || error?.message || 'jaringan'}). Coba lagi nanti.`)
   }
   let json = null
   try { json = JSON.parse(result.buffer.toString('utf8')) } catch { /* di bawah */ }
   if (!json || typeof json !== 'object')
      fail('MANUS_INVALID', `Respons api.manus.im tidak dapat dibaca (HTTP ${result.status}).`)
   if (result.status >= 400 || json.success === false)
      throw errorFor(result.status, json.code || json.errorCode, json.message || json.error_msg)
   return json.data ?? json
}

const text = (v, max = 200) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const num = v => v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null

export const normalizeManusCredits = data => {
   const d = data && typeof data === 'object' ? data : {}
   return {
      totalCredits: num(d.totalCredits),
      freeCredits: num(d.freeCredits),
      periodicCredits: num(d.periodicCredits),
      proMonthlyCredits: num(d.proMonthlyCredits),
      refreshCredits: num(d.refreshCredits),
      maxRefreshCredits: num(d.maxRefreshCredits),
      nextRefreshTime: text(d.nextRefreshTime, 64)
   }
}

export const normalizeManusModels = data => {
   const list = Array.isArray(data?.candidates) ? data.candidates
      : Array.isArray(data) ? data : []
   return list.slice(0, 30).map(item => {
      if (typeof item === 'string') return { id: item, name: item }
      const o = item && typeof item === 'object' ? item : {}
      return {
         id: text(o.id ?? o.modelId ?? o.key, 80),
         name: text(o.name ?? o.displayName ?? o.title ?? o.id, 80),
         description: text(o.description, 160)
      }
   }).filter(model => model.name)
}

// Akun + kredit; verifikasi cookie sekaligus (401 = sesi mati).
export const manusAccount = async (session, options = {}) => {
   const cookies = session?.cookies ?? session
   const claims = manusDecodeSession(cookies)
   const credits = normalizeManusCredits(await request(
      '/user.v1.UserService/GetAvailableCredits',
      { method: 'POST', body: {}, cookies, ...options }))
   let models = []
   try {
      models = normalizeManusModels(await request(
         '/api/chat/listMainModelCandidates', { cookies, ...options }))
   } catch { /* kredit sudah membuktikan sesi; model opsional */ }
   return { ...credits, name: claims?.name || null, email: claims?.email || null,
      type: claims?.type || null, expiresAt: claims?.expiresAt || null, models }
}

export const manusModels = async (session, options = {}) =>
   normalizeManusModels(await request('/api/chat/listMainModelCandidates',
      { cookies: session?.cookies ?? session, ...options }))

const sessionIdOf = item => {
   const o = item && typeof item === 'object' ? item : {}
   return text(o.sessionId ?? o.session_id ?? o.id, 80)
}

export const normalizeManusSessions = data => {
   const list = Array.isArray(data?.sessions) ? data.sessions
      : Array.isArray(data?.items) ? data.items
         : Array.isArray(data) ? data : []
   return list.slice(0, 20).map(item => {
      const o = item && typeof item === 'object' ? item : {}
      return {
         id: sessionIdOf(o),
         title: text(o.title ?? o.name ?? o.prompt, 120),
         status: text(o.status ?? o.state, 40),
         updatedAt: text(o.updatedAt ?? o.updateTime ?? o.createdAt, 64)
      }
   }).filter(item => item.id)
}

export const manusSessions = async (session, options = {}) =>
   normalizeManusSessions(await request('/session.v1.SessionService/ListSessions',
      { method: 'POST', body: {}, cookies: session?.cookies ?? session, ...options }))

// Ringkasan task defensif: judul/status + cuplikan teks terakhir +
// nama file, dari bentuk respons yang tidak terdokumentasi penuh.
// ID mentah selain yang user ketik sendiri tidak ditampilkan.
const collectTexts = (value, out, depth = 0) => {
   if (out.length >= 6 || depth > 6 || value == null) return
   if (typeof value === 'string') {
      const clean = value.replace(/\s+/g, ' ').trim()
      if (clean.length >= 20 && clean.length <= 2000 && !/^https?:\/\//.test(clean))
         out.push(clean.slice(0, 400))
      return
   }
   if (Array.isArray(value)) {
      for (const item of value.slice(-12)) collectTexts(item, out, depth + 1)
      return
   }
   if (typeof value === 'object')
      for (const [key, item] of Object.entries(value))
         if (/content|text|message|result|summary|answer/i.test(key))
            collectTexts(item, out, depth + 1)
}

export const normalizeManusTask = (detail, outline, files) => {
   const d = detail && typeof detail === 'object' ? detail : {}
   const inner = d.session && typeof d.session === 'object' ? d.session : d
   const texts = []
   collectTexts(inner, texts)
   const fileList = Array.isArray(files?.files) ? files.files
      : Array.isArray(files) ? files : []
   return {
      title: text(inner.title ?? inner.name ?? outline?.title, 140),
      status: text(inner.status ?? inner.state, 40),
      texts: [...new Set(texts)].slice(-3),
      files: fileList.slice(0, 10)
         .map(f => text(typeof f === 'string' ? f : f?.name ?? f?.fileName ?? f?.path, 120))
         .filter(Boolean)
   }
}

export const manusTask = async (session, sessionId, options = {}) => {
   const id = String(sessionId || '').trim()
   if (!/^[A-Za-z0-9_-]{6,80}$/.test(id))
      fail('MANUS_INPUT', 'ID task Manus tidak valid. Salin ID dari URL manus.im/app/<id>.')
   const cookies = session?.cookies ?? session
   const query = `?sessionId=${encodeURIComponent(id)}`
   const detail = await request(`/api/chat/getSessionV2${query}`, { cookies, ...options })
   const [outline, files] = await Promise.all([
      request(`/api/chat/getSessionOutline${query}`, { cookies, ...options }).catch(() => null),
      request(`/api/chat/getSessionFilesV2${query}`, { cookies, ...options }).catch(() => null)
   ])
   return { id, ...normalizeManusTask(detail, outline, files) }
}
