// TempMail.ee (tempmail.ee) inbox sementara untuk menerima OTP —
// provider temp-mail alternatif selain GPTMail, karena domain GPTMail
// ditolak DeepArena. API web-nya dibaca dari /js/mailbox.js publik
// situsnya (2027-01-01):
//   GET  /                          -> cookie sesi mailbox (SSR)
//   POST /api/mailbox/current {}    -> { success, email, expiresAt }
//   POST /api/mails { email }       -> { mails: [{ id, subject,
//                                      fromAddress, createdAt, isRead }] }
//   GET  /api/mails/{id}            -> { subject, fromAddress,
//                                      toAddress, createdAt, content }
// Mailbox terikat cookie sesi browser, jadi state cookie dibawa di
// objek inbox (hanya hidup selama proses login, tidak disimpan).
// Ganti alamat (/api/mailbox/change) bisa meminta Turnstile
// (403 challengeRequired) — tidak dibypass; inbox awal tidak memakai
// jalur itu. Semua HTTP lewat bounded transport lib/http.js, host
// hanya tempmail.ee (termasuk redirect), error typed
// TempmailEeError berkode TEMPMAIL_EE_* tanpa isi email/cookie/body
// mentah, fetchImpl/signal/timeoutMs injectable (test offline).
// Ekstraksi OTP konservatif sama seperti GPTMail.
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'

const BASE = 'https://tempmail.ee'
const HOST = 'tempmail.ee'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_HTML_BYTES = 4 * 1024 * 1024

export class TempmailEeError extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'TempmailEeError'
      this.code = code
      this.status = status
   }
}
const fail = (code, message, status) => { throw new TempmailEeError(code, message, status) }
const clamp = (value, fallback, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(value)) || fallback))
const sleep = (ms, signal) => new Promise((resolve, reject) => {
   if (signal?.aborted) return reject(new TempmailEeError('TEMPMAIL_EE_ABORTED', 'Permintaan TempMail.ee dibatalkan.'))
   const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
   const onAbort = () => { clearTimeout(timer); reject(new TempmailEeError('TEMPMAIL_EE_ABORTED', 'Permintaan TempMail.ee dibatalkan.')) }
   signal?.addEventListener?.('abort', onAbort, { once: true })
})
const normalizeEmail = value => {
   const email = String(value ?? '').trim().toLowerCase()
   if (email.length > 254 || !/^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(email))
      fail('TEMPMAIL_EE_INVALID_INPUT', 'Alamat email inbox TempMail.ee tidak valid.')
   return email
}

// Sesi web TempMail.ee satu inbox: cookie mailbox hanya hidup di
// objek ini / state inbox, tidak pernah dicatat atau ditampilkan.
class TempmailEeClient {
   constructor(options = {}, cookies = {}) {
      this.options = options
      this.cookies = new Map(Object.entries(cookies || {}))
   }
   async request(path, { method = 'GET', body, accept = 'application/json', maxBytes = MAX_JSON_BYTES } = {}) {
      const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
      let result
      try {
         result = await fetchBuffer(`${BASE}${path}`, {
            method, body: body === undefined ? undefined : JSON.stringify(body),
            headers: {
               'user-agent': UA, accept, origin: BASE, referer: `${BASE}/`,
               ...(body === undefined ? {} : { 'content-type': 'application/json' }),
               ...(cookie ? { cookie } : {})
            },
            timeoutMs: positiveInt(this.options.timeoutMs, 30000, 120000), maxBytes,
            maxRedirects: 3, signal: this.options.signal, fetchImpl: this.options.fetchImpl,
            readErrorBody: true,
            validateRedirect: target => {
               if (target.protocol !== 'https:' || target.port || target.hostname !== HOST)
                  fail('TEMPMAIL_EE_API_ERROR', `TempMail.ee mengalihkan permintaan ke host ${target.hostname} yang tidak diizinkan.`)
               return target.href
            }
         })
      } catch (cause) {
         if (cause instanceof TempmailEeError) throw cause
         if (this.options.signal?.aborted) fail('TEMPMAIL_EE_ABORTED', 'Permintaan TempMail.ee dibatalkan.')
         if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
            fail('TEMPMAIL_EE_TIMEOUT', 'TempMail.ee tidak merespons tepat waktu.')
         if (cause?.code === 'DOWNLOAD_LIMIT') fail('TEMPMAIL_EE_TOO_LARGE', 'Respons TempMail.ee melebihi batas ukuran yang diizinkan.')
         fail('TEMPMAIL_EE_NETWORK', 'TempMail.ee tidak dapat dihubungi dari server ini. Coba lagi sebentar.')
      }
      const setCookies = typeof result.headers.getSetCookie === 'function'
         ? result.headers.getSetCookie() : [result.headers.get('set-cookie')].filter(Boolean)
      for (const line of setCookies) {
         const pair = String(line).split(';')[0]
         const index = pair.indexOf('=')
         if (index <= 0) continue
         const name = pair.slice(0, index).trim(), value = pair.slice(index + 1).trim()
         if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(name) && value && !/[\u0000-\u001f\u007f;]/.test(value))
            this.cookies.set(name, value)
      }
      return result
   }
   async requestJson(path, options = {}) {
      const result = await this.request(path, options)
      let data = null
      try { data = JSON.parse(result.buffer.toString('utf8')) } catch { /* status menentukan error */ }
      if (result.status === 429)
         fail('TEMPMAIL_EE_RATE_LIMITED', 'TempMail.ee membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', 429)
      if (result.status === 410 || data?.expired === true)
         fail('TEMPMAIL_EE_EXPIRED', 'Inbox TempMail.ee sudah kedaluwarsa. Buat inbox baru.', 410)
      if (result.status === 403 && (data?.challengeRequired === true || data?.success === false))
         fail('TEMPMAIL_EE_CAPTCHA', 'TempMail.ee meminta verifikasi Turnstile yang tidak dapat dipenuhi dari server ini.', 403)
      if (result.status >= 400 || !data || typeof data !== 'object')
         fail('TEMPMAIL_EE_API_ERROR', `TempMail.ee menjawab HTTP ${result.status}. Inbox sementara mungkin tidak tersedia saat ini.`, result.status)
      return data
   }
   state() {
      return { cookies: Object.fromEntries(this.cookies) }
   }
}

// Buat inbox sementara baru: buka halaman utama (cookie sesi SSR),
// lalu minta mailbox saat ini persis seperti bootstrap web-nya.
// => { email, provider: 'tempmail-ee', expiresAt, state }
export const tempmailEeCreateInbox = async (options = {}) => {
   const client = new TempmailEeClient(options)
   await client.request('/', { accept: 'text/html,application/xhtml+xml', maxBytes: MAX_HTML_BYTES })
   const data = await client.requestJson('/api/mailbox/current', { method: 'POST', body: {} })
   const email = normalizeEmail(data.email || data.address || data.data?.email || data.data?.address)
   if (data.success === false)
      fail('TEMPMAIL_EE_API_ERROR', 'TempMail.ee tidak memberikan inbox sementara saat ini. Coba lagi nanti.')
   return {
      email,
      provider: 'tempmail-ee',
      expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
      state: client.state()
   }
}

const stripHtml = value => String(value ?? '')
   .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
   .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
   .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(Number(code) || 32, 0x10ffff)))
// Ekstraksi OTP konservatif: kode 6 digit dekat kata kunci verifikasi,
// atau satu-satunya kode 6 digit di email. Ambigu = tidak ditebak.
export const tempmailEeExtractCode = text => {
   const source = stripHtml(text).slice(0, 65536)
   const matches = [...source.matchAll(/(?<!\d)(\d{6})(?!\d)/g)]
   if (!matches.length) return null
   const keyword = /(?:verification|verifikasi|otp|kode|code|confirm|konfirmasi)/i
   for (const match of matches) {
      const window = source.slice(Math.max(0, match.index - 120), match.index + match[0].length + 40)
      if (keyword.test(window)) return match[1]
   }
   const distinct = [...new Set(matches.map(match => match[1]))]
   return distinct.length === 1 ? distinct[0] : null
}
const emailTime = item => {
   const raw = item?.createdAt ?? item?.timestamp ?? item?.date ?? item?.received_at
   if (typeof raw === 'number' && raw > 0) return raw > 1e12 ? raw : raw * 1000
   const parsed = Date.parse(String(raw ?? ''))
   return Number.isNaN(parsed) ? null : parsed
}
const sinceTime = value => {
   if (value == null) return null
   if (typeof value === 'number' && value > 0) return value > 1e12 ? value : value * 1000
   const parsed = Date.parse(String(value))
   return Number.isNaN(parsed) ? null : parsed
}

// Tunggu kode OTP 6 digit masuk ke inbox (polling daftar + detail).
// inbox: hasil tempmailEeCreateInbox (state cookie wajib untuk
// membaca mailbox yang sama) atau alamat email string.
// options: { timeoutMs, fetchImpl, signal, since, pollIntervalMs }
// => kode OTP string
export const tempmailEeWaitForCode = async (inbox, options = {}) => {
   const email = normalizeEmail(typeof inbox === 'string' ? inbox : inbox?.email)
   const client = new TempmailEeClient(options, typeof inbox === 'object' ? inbox?.state?.cookies : {})
   const since = sinceTime(options.since)
   const interval = clamp(options.pollIntervalMs, 5000, 1, 30000)
   const deadline = Date.now() + clamp(options.timeoutMs, 120000, 100, 600000)
   const checked = new Set()
   for (;;) {
      const data = await client.requestJson('/api/mails', { method: 'POST', body: { email } })
      const mails = Array.isArray(data.mails) ? data.mails : []
      const candidates = mails
         .filter(item => item && item.id != null)
         .filter(item => since == null || emailTime(item) == null || emailTime(item) >= since - 60000)
         .sort((a, b) => (emailTime(b) || 0) - (emailTime(a) || 0))
         .slice(0, 10)
      for (const item of candidates) {
         const subjectCode = tempmailEeExtractCode(item.subject || '')
         if (subjectCode && /(?:verification|verifikasi|otp|kode|code)/i.test(item.subject || ''))
            return subjectCode
         if (checked.has(String(item.id))) continue
         checked.add(String(item.id))
         const detail = await client.requestJson(`/api/mails/${encodeURIComponent(String(item.id))}`)
         const code = tempmailEeExtractCode(
            `${detail.subject || item.subject || ''}\n${detail.content ?? detail.text ?? detail.html ?? ''}`)
         if (code) return code
      }
      if (Date.now() + interval > deadline)
         fail('TEMPMAIL_EE_TIMEOUT', 'Kode OTP belum masuk ke inbox TempMail.ee dalam batas waktu. Minta kirim ulang kode atau buat inbox baru.')
      await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), options.signal)
   }
}
