// GPTMail (mail.chatgpt.org.uk) inbox sementara untuk menerima OTP
// pendaftaran CapCut — hanya buat inbox + tunggu kode verifikasi.
//
// Diadaptasi dari toolkit GPTMail yang diberikan user
// (gptmail-toolkit: katalog domain publik, POST /api/browser-verification
// untuk cookie gm_browser_verified, POST /api/inbox-token, GET /api/emails
// + GET /api/email/{id} dengan header x-inbox-token). Adaptasi roccky_bot:
// semua HTTP lewat bounded transport lib/http.js, host hanya
// mail.chatgpt.org.uk (termasuk redirect), cap respons JSON, error typed
// GptmailError berkode GPTMAIL_* tanpa isi email/token/body mentah, dan
// fetchImpl/signal/timeoutMs injectable (test offline). Ekstraksi OTP
// konservatif: hanya kode 6 digit yang jelas konteks verifikasinya.
import { randomBytes } from 'node:crypto'
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'

const BASE = 'https://mail.chatgpt.org.uk'
const HOST = 'mail.chatgpt.org.uk'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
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
   if (email.length > 254 || !/^[a-z0-9._-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(email)) {
      fail('GPTMAIL_INVALID_INPUT', 'Alamat email inbox tidak valid.')
   }
   return email
}

// Sesi web GPTMail satu operasi: cookie verifikasi browser hanya hidup di
// memori pemanggilan ini, tidak pernah dikembalikan/dicatat.
class GptmailClient {
   constructor(options = {}) {
      this.options = options
      this.cookies = new Map()
      this.verified = false
   }
   async request(path, { method = 'GET', body, headers = {} } = {}) {
      const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
      let result
      try {
         result = await fetchBuffer(`${BASE}${path}`, {
            method, body: body === undefined ? undefined : JSON.stringify(body),
            headers: {
               'user-agent': UA, accept: 'application/json', origin: BASE, referer: `${BASE}/`,
               ...(body === undefined ? {} : { 'content-type': 'application/json' }),
               ...(cookie ? { cookie } : {}), ...headers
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
      const setCookies = typeof result.headers.getSetCookie === 'function'
         ? result.headers.getSetCookie() : [result.headers.get('set-cookie')].filter(Boolean)
      for (const line of setCookies) {
         const pair = String(line).split(';')[0]
         const index = pair.indexOf('=')
         if (index <= 0) continue
         const name = pair.slice(0, index).trim(), value = pair.slice(index + 1).trim()
         if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(name) && value && !/[\u0000-\u001f\u007f;]/.test(value)) this.cookies.set(name, value)
      }
      let data = null
      try { data = JSON.parse(result.buffer.toString('utf8')) } catch { /* status menentukan error */ }
      if (result.status === 429) fail('GPTMAIL_RATE_LIMITED', 'GPTMail membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', 429)
      if (result.status >= 400 || !data) {
         fail(result.status === 428 ? 'GPTMAIL_VERIFICATION_REQUIRED' : 'GPTMAIL_API_ERROR',
            result.status === 428
               ? 'GPTMail meminta verifikasi browser yang tidak dapat dipenuhi dari server ini.'
               : `GPTMail menjawab HTTP ${result.status}. Inbox sementara mungkin tidak tersedia saat ini.`,
            result.status)
      }
      return data
   }
   async ensureVerified() {
      if (this.verified) return
      const data = await this.request('/api/browser-verification', { method: 'POST', body: {} })
      if (!data?.success) fail('GPTMAIL_VERIFICATION_REQUIRED', 'Verifikasi browser GPTMail gagal, jadi inbox sementara tidak dapat dibuka.')
      this.verified = true
   }
   // Token inbox tidak pernah keluar dari client ini.
   async inboxToken(email) {
      await this.ensureVerified()
      const post = () => this.request('/api/inbox-token', { method: 'POST', body: { email, include_emails: true } })
      let data
      try { data = await post() } catch (cause) {
         if (cause?.status !== 428) throw cause
         this.verified = false
         await this.ensureVerified()
         data = await post()
      }
      const token = data?.auth?.token
      if (!data?.success || typeof token !== 'string' || !token) {
         fail('GPTMAIL_API_ERROR', 'GPTMail tidak memberikan akses ke inbox sementara ini. Coba buat inbox baru.')
      }
      return token
   }
   async listEmails(email, token) {
      const data = await this.request(`/api/emails?email=${encodeURIComponent(email)}`, { headers: { 'x-inbox-token': token } })
      if (!data?.success) fail('GPTMAIL_API_ERROR', 'Inbox GPTMail tidak dapat dibaca saat ini.')
      const emails = data.data?.emails
      return Array.isArray(emails) ? emails.slice(0, 50) : []
   }
   async emailDetail(email, token, id) {
      const params = new URLSearchParams({ email, include_raw: '0' })
      const data = await this.request(`/api/email/${encodeURIComponent(String(id))}?${params}`, { headers: { 'x-inbox-token': token } })
      if (!data?.success || !data.data) fail('GPTMAIL_API_ERROR', 'Isi email di inbox GPTMail tidak dapat dibaca.')
      return data.data
   }
}

// Buat inbox sementara baru dan buktikan bisa dibuka. options opsional:
// { name, domain, address } untuk alamat tertentu.
// => { email }
export const gptmailCreateInbox = async (options = {}) => {
   const client = new GptmailClient(options)
   let email
   if (options.address) email = normalizeEmail(options.address)
   else if (options.domain) {
      const name = String(options.name ?? '').trim().toLowerCase() || `temp${randomBytes(5).toString('hex')}`
      email = normalizeEmail(`${name}@${String(options.domain).trim().toLowerCase()}`)
   } else {
      const data = await client.request('/api/domains/public?view=bootstrap')
      const domains = (Array.isArray(data?.data?.domains) ? data.data.domains : [])
         .filter(item => item && Number(item.is_active ?? 1) && typeof (item.domain_name || item.domain) === 'string')
         .map(item => (item.domain_name || item.domain).toLowerCase())
         .filter(domain => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain))
      if (!data?.success || !domains.length) fail('GPTMAIL_NO_DOMAIN', 'GPTMail sedang tidak punya domain inbox publik yang aktif. Coba lagi nanti.')
      const name = String(options.name ?? '').trim().toLowerCase() || `temp${randomBytes(5).toString('hex')}`
      email = normalizeEmail(`${name}@${domains[Math.floor(Math.random() * domains.length)]}`)
   }
   await client.inboxToken(email)
   return { email }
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
// Tunggu kode OTP CapCut 6 digit masuk ke inbox (polling daftar + detail).
// options: { timeoutMs, fetchImpl, signal, since, pollIntervalMs }
// => kode OTP string
export const gptmailWaitForCode = async (email, options = {}) => {
   const address = normalizeEmail(email)
   const client = new GptmailClient(options)
   const token = await client.inboxToken(address)
   const since = sinceTime(options.since)
   const interval = clamp(options.pollIntervalMs, 5000, 1, 30000)
   const deadline = Date.now() + clamp(options.timeoutMs, 120000, 100, 600000)
   const checked = new Set()
   for (;;) {
      const emails = await client.listEmails(address, token)
      const candidates = emails
         .filter(item => item && item.id != null)
         // Toleransi skew jam server 60 detik; email tanpa timestamp tetap dicek.
         .filter(item => since == null || emailTime(item) == null || emailTime(item) >= since - 60000)
         .sort((a, b) => (emailTime(b) || 0) - (emailTime(a) || 0))
         .slice(0, 10)
      for (const item of candidates) {
         const subjectCode = extractCode(item.subject || '')
         const from = String(item.from_address || item.from || item.sender || '')
         if (subjectCode && /capcut|bytedance|tiktok/i.test(`${from} ${item.subject || ''}`)) return subjectCode
         if (checked.has(String(item.id))) continue
         checked.add(String(item.id))
         const detail = await client.emailDetail(address, token, item.id)
         const body = detail.text_content ?? detail.text ?? detail.content ?? detail.body_text ?? detail.plain_text ??
            detail.html_content ?? detail.html ?? detail.body_html ?? ''
         const code = extractCode(`${detail.subject || item.subject || ''}\n${body}`)
         if (code) return code
      }
      if (Date.now() + interval > deadline) {
         fail('GPTMAIL_TIMEOUT', 'Kode OTP CapCut belum masuk ke inbox sementara dalam batas waktu. Minta kirim ulang kode atau buat inbox baru.')
      }
      await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), options.signal)
   }
}
