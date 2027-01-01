// GPTMail (mail.chatgpt.org.uk) inbox sementara untuk menerima OTP.
// Sejak 2026-08 alur web lama (browser-verification + inbox-token)
// mengembalikan 428 browser_verification_required (Cloudflare Turnstile
// di /api/browser-verification), jadi tidak bisa dipakai HTTP-only.
// Scraper ini memakai API resmi GPTMail yang terdokumentasi di /api
// (2027-01-01):
//   GET  /api/public-key-status?reveal=1
//        (header X-Public-Key-Reveal: click) -> kunci API publik harian
//        bersama (berubah tiap hari UTC, kuota 200.000 request/hari)
//   GET  /api/generate-email             -> { data: { email } }
//   POST /api/generate-email {prefix, domain} -> alamat tertentu
//   GET  /api/emails?email=...           -> { data: { emails: [...] } }
//   GET  /api/email/{id}?email=...       -> detail termasuk content
// Semua request API memakai header X-API-Key. Kunci publik diambil
// otomatis saat diperlukan dan di-refresh sekali bila API menjawab 401;
// kunci tidak pernah dicatat/ditampilkan. options.apiKey opsional untuk
// kunci pribadi. Semua HTTP lewat bounded transport lib/http.js, host
// hanya mail.chatgpt.org.uk (termasuk redirect), error typed
// GptmailError berkode GPTMAIL_* tanpa isi email/kunci/body mentah,
// fetchImpl/signal/timeoutMs injectable (test offline). Ekstraksi OTP
// konservatif sama seperti sebelumnya.
import { randomBytes } from 'node:crypto'
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'

const BASE = 'https://mail.chatgpt.org.uk'
const HOST = 'mail.chatgpt.org.uk'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
const MAX_JSON_BYTES = 2 * 1024 * 1024

export class GptmailError extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'GptmailError'
      this.code = code
      this.status = status
   }
}
const fail = (code, message, status) => { throw new GptmailError(code, message, status) }
const clamp = (value, fallback, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(value)) || fallback))
const sleep = (ms, signal) => new Promise((resolve, reject) => {
   if (signal?.aborted) return reject(new GptmailError('GPTMAIL_ABORTED', 'Permintaan GPTMail dibatalkan.'))
   const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
   const onAbort = () => { clearTimeout(timer); reject(new GptmailError('GPTMAIL_ABORTED', 'Permintaan GPTMail dibatalkan.')) }
   signal?.addEventListener?.('abort', onAbort, { once: true })
})
const normalizeEmail = value => {
   const email = String(value ?? '').trim().toLowerCase()
   if (email.length > 254 || !/^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(email))
      fail('GPTMAIL_INVALID_INPUT', 'Alamat email inbox tidak valid.')
   return email
}
const normalizeApiKey = value => {
   if (value == null || value === '') return null
   const key = String(value).trim()
   if (!/^[A-Za-z0-9._-]{8,512}$/.test(key))
      fail('GPTMAIL_INVALID_INPUT', 'Kunci API GPTMail tidak valid.')
   return key
}
const normalizePrefix = value => {
   const prefix = String(value ?? '').trim().toLowerCase()
   if (!prefix) return ''
   if (!/^[a-z0-9._-]{1,64}$/.test(prefix))
      fail('GPTMAIL_INVALID_INPUT', 'Nama email inbox GPTMail tidak valid.')
   return prefix
}
const normalizeDomain = value => {
   const domain = String(value ?? '').trim().toLowerCase()
   if (!domain) return ''
   if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain))
      fail('GPTMAIL_INVALID_INPUT', 'Domain inbox GPTMail tidak valid.')
   return domain
}

// Klien API resmi GPTMail. Kunci API hanya hidup di objek ini dan
// tidak pernah ikut dikembalikan ke pemanggil atau masuk pesan error.
class GptmailClient {
   constructor(options = {}) {
      this.options = options
      this.fixedApiKey = normalizeApiKey(options.apiKey)
      this.apiKey = this.fixedApiKey
   }
   async request(path, { method = 'GET', body, headers = {}, apiKey = null } = {}) {
      let result
      try {
         result = await fetchBuffer(`${BASE}${path}`, {
            method, body: body === undefined ? undefined : JSON.stringify(body),
            headers: {
               'user-agent': UA, accept: 'application/json',
               origin: BASE, referer: `${BASE}/api/`,
               ...(body === undefined ? {} : { 'content-type': 'application/json' }),
               ...(apiKey ? { 'x-api-key': apiKey } : {}),
               ...headers
            },
            timeoutMs: positiveInt(this.options.timeoutMs, 30000, 120000), maxBytes: MAX_JSON_BYTES,
            maxRedirects: 3, signal: this.options.signal, fetchImpl: this.options.fetchImpl, readErrorBody: true,
            validateRedirect: target => {
               if (target.protocol !== 'https:' || target.port || target.hostname !== HOST) {
                  fail('GPTMAIL_API_ERROR', 'GPTMail mengalihkan permintaan ke host yang tidak diizinkan.')
               }
               return target.href
            }
         })
      } catch (cause) {
         if (cause instanceof GptmailError) throw cause
         if (this.options.signal?.aborted) fail('GPTMAIL_ABORTED', 'Permintaan GPTMail dibatalkan.')
         if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError') fail('GPTMAIL_TIMEOUT', 'GPTMail tidak merespons tepat waktu.')
         if (cause?.code === 'DOWNLOAD_LIMIT') fail('GPTMAIL_TOO_LARGE', 'Respons GPTMail melebihi batas ukuran yang diizinkan.')
         fail('GPTMAIL_NETWORK', 'GPTMail tidak dapat dihubungi dari server ini. Coba lagi sebentar.')
      }
      let data = null
      try { data = JSON.parse(result.buffer.toString('utf8')) } catch { /* status menentukan error */ }
      if (result.status === 429) {
         const retryAfter = positiveInt(result.headers.get('retry-after'), 0)
         fail('GPTMAIL_RATE_LIMITED', retryAfter
            ? `GPTMail membatasi permintaan dari server ini (429). Coba lagi setelah ${retryAfter} detik.`
            : 'GPTMail membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', 429)
      }
      if (result.status === 401 || result.status === 403) {
         fail('GPTMAIL_API_KEY', result.status === 401
            ? 'Kunci API GPTMail ditolak (401).'
            : 'GPTMail menolak kunci API (403); kunci tidak valid atau kuota API habis.', result.status)
      }
      if (result.status === 428 || (result.status >= 400 && data?.data?.code === 'browser_verification_required'))
         fail('GPTMAIL_VERIFICATION_REQUIRED', 'GPTMail meminta verifikasi browser yang tidak dapat dipenuhi dari server ini.', result.status)
      if (result.status >= 400 || !data || typeof data !== 'object')
         fail('GPTMAIL_API_ERROR', `GPTMail menjawab HTTP ${result.status}. Inbox sementara mungkin tidak tersedia saat ini.`, result.status)
      if (data.success !== true)
         fail('GPTMAIL_API_ERROR', 'GPTMail menolak permintaan API. Coba lagi nanti.', result.status)
      return data
   }
   async fetchPublicKey() {
      const data = await this.request('/api/public-key-status?reveal=1', {
         headers: { 'x-public-key-reveal': 'click' }
      })
      const key = typeof data?.data?.key === 'string' ? data.data.key.trim() : ''
      if (!/^[A-Za-z0-9._-]{8,512}$/.test(key))
         fail('GPTMAIL_API_KEY', 'Kunci API publik GPTMail sedang tidak tersedia. Coba lagi nanti.')
      return key
   }
   async resolveApiKey({ refresh = false } = {}) {
      if (this.fixedApiKey) return this.fixedApiKey
      if (!refresh && this.apiKey) return this.apiKey
      this.apiKey = await this.fetchPublicKey()
      return this.apiKey
   }
   async apiRequest(path, options = {}) {
      const key = await this.resolveApiKey()
      try {
         return await this.request(path, { ...options, apiKey: key })
      } catch (error) {
         // Kunci publik berganti tiap hari UTC: segarkan sekali bila 401.
         if (error?.status !== 401 || this.fixedApiKey) throw error
         const refreshed = await this.resolveApiKey({ refresh: true })
         return this.request(path, { ...options, apiKey: refreshed })
      }
   }
   async generateEmail({ name = '', domain = '' } = {}) {
      if (name || domain) {
         const body = {}
         if (name) body.prefix = name
         if (domain) body.domain = domain
         const data = await this.apiRequest('/api/generate-email', { method: 'POST', body })
         return data?.data?.email
      }
      const data = await this.apiRequest('/api/generate-email')
      return data?.data?.email
   }
   async listEmails(email) {
      const data = await this.apiRequest(`/api/emails?email=${encodeURIComponent(email)}`)
      const emails = data?.data?.emails
      return Array.isArray(emails) ? emails.slice(0, 50) : []
   }
   async emailDetail(email, id) {
      const data = await this.apiRequest(`/api/email/${encodeURIComponent(String(id))}?email=${encodeURIComponent(email)}`)
      if (!data?.data || typeof data.data !== 'object')
         fail('GPTMAIL_API_ERROR', 'Isi email di inbox GPTMail tidak dapat dibaca.')
      return data.data
   }
}

// Buat inbox sementara baru. options opsional: { name, domain, address }
// untuk alamat tertentu. Tanpa options, GPTMail memilih alamat acak.
// => { email }
export const gptmailCreateInbox = async (options = {}) => {
   const client = new GptmailClient(options)
   if (options.address) return { email: normalizeEmail(options.address) }
   const name = normalizePrefix(options.name)
   const domain = normalizeDomain(options.domain)
   // Domain tanpa nama tetap memakai prefix acak seperti perilaku lama.
   const prefix = name || (domain ? `temp${randomBytes(5).toString('hex')}` : '')
   const raw = await client.generateEmail({ name: prefix, domain })
   if (!raw) fail('GPTMAIL_API_ERROR', 'GPTMail tidak memberikan alamat inbox sementara. Coba lagi nanti.')
   return { email: normalizeEmail(raw) }
}

const stripHtml = value => String(value ?? '')
   .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
   .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
   .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(Number(code) || 32, 0x10ffff)))
// Ekstraksi OTP konservatif: kode 6 digit berdiri sendiri yang dekat kata
// kunci verifikasi, atau satu-satunya kode 6 digit di email. Beberapa kode
// tanpa konteks jelas = tidak ditebak (null).
const extractCode = text => {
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
   const raw = item?.timestamp ?? item?.created_at ?? item?.date ?? item?.received_at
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
// options: { timeoutMs, fetchImpl, signal, since, pollIntervalMs, apiKey }
// => kode OTP string
export const gptmailWaitForCode = async (email, options = {}) => {
   const address = normalizeEmail(email)
   const client = new GptmailClient(options)
   const since = sinceTime(options.since)
   const interval = clamp(options.pollIntervalMs, 5000, 1, 30000)
   const deadline = Date.now() + clamp(options.timeoutMs, 120000, 100, 600000)
   const checked = new Set()
   for (;;) {
      const emails = await client.listEmails(address)
      const candidates = emails
         .filter(item => item && item.id != null)
         // Toleransi skew jam server 60 detik; email tanpa timestamp tetap dicek.
         .filter(item => since == null || emailTime(item) == null || emailTime(item) >= since - 60000)
         .sort((a, b) => (emailTime(b) || 0) - (emailTime(a) || 0))
         .slice(0, 10)
      for (const item of candidates) {
         const subjectCode = extractCode(item.subject || '')
         if (subjectCode && /(?:verification|verifikasi|otp|kode|code|confirm|konfirmasi)/i.test(item.subject || ''))
            return subjectCode
         if (checked.has(String(item.id))) continue
         checked.add(String(item.id))
         const detail = await client.emailDetail(address, item.id)
         const body = detail.text_content ?? detail.text ?? detail.content ?? detail.body_text ?? detail.plain_text ??
            detail.html_content ?? detail.html ?? detail.body_html ?? ''
         const code = extractCode(`${detail.subject || item.subject || ''}\n${body}`)
         if (code) return code
      }
      if (Date.now() + interval > deadline) {
         fail('GPTMAIL_TIMEOUT', 'Kode OTP belum masuk ke inbox sementara GPTMail dalam batas waktu. Minta kirim ulang kode atau buat inbox baru.')
      }
      await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), options.signal)
   }
}
