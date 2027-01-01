// Temp Mail ID (temp-mail.id) inbox sementara untuk menerima OTP.
// Situsnya Laravel + Livewire v3. Alur yang dipakai (2027-01-01):
//   POST / { _method=GET }        -> halaman utama (HTML + meta csrf-token
//                                    + wire:snapshot frontend.actions/app)
//   POST /livewire/update         -> komponen frontend.actions,
//                                    updates {in_app,user,domain} + call create
//   POST /livewire/update         -> komponen frontend.app, call
//                                    __dispatch('fetchMessages')
// Cloudflare di temp-mail.id saat ini menantang GET/HEAD halaman HTML,
// tetapi POST (termasuk method override Laravel `_method=GET`) sampai ke
// origin. Jadi halaman dibuka lewat POST form biasa, tanpa browser dan
// tanpa melewati captcha. Bila Cloudflare tetap menantang POST, scraper
// gagal jujur dengan TEMP_MAIL_ID_CLOUDFLARE.
// Mailbox terikat cookie sesi (tmail_session); cookie, CSRF, dan snapshot
// komponen disimpan di state inbox hanya selama proses login, tidak pernah
// dicatat/ditampilkan dan tidak dikembalikan ke pemanggil di luar objek
// inbox. Semua HTTP lewat bounded transport lib/http.js, host hanya
// temp-mail.id (termasuk redirect), error typed TempMailIdError berkode
// TEMP_MAIL_ID_*, fetchImpl/signal/timeoutMs injectable (test offline).
// Ekstraksi OTP konservatif: kode ambigu tanpa konteks tidak ditebak.
import { randomBytes } from 'node:crypto'
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'

const BASE = 'https://temp-mail.id'
const HOST = 'temp-mail.id'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_HTML_BYTES = 4 * 1024 * 1024

export class TempMailIdError extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'TempMailIdError'
      this.code = code
      this.status = status
   }
}
const fail = (code, message, status) => { throw new TempMailIdError(code, message, status) }
const clamp = (value, fallback, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(value)) || fallback))
const sleep = (ms, signal) => new Promise((resolve, reject) => {
   if (signal?.aborted) return reject(new TempMailIdError('TEMP_MAIL_ID_ABORTED', 'Permintaan Temp Mail ID dibatalkan.'))
   const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
   const onAbort = () => { clearTimeout(timer); reject(new TempMailIdError('TEMP_MAIL_ID_ABORTED', 'Permintaan Temp Mail ID dibatalkan.')) }
   signal?.addEventListener?.('abort', onAbort, { once: true })
})
const normalizeEmail = value => {
   const email = String(value ?? '').trim().toLowerCase()
   if (email.length > 254 || !/^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(email))
      fail('TEMP_MAIL_ID_INVALID_INPUT', 'Alamat email inbox Temp Mail ID tidak valid.')
   return email
}
const normalizeName = value => {
   const name = String(value ?? '').trim().toLowerCase()
   if (!name) return null
   if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name))
      fail('TEMP_MAIL_ID_INVALID_INPUT', 'Nama email inbox Temp Mail ID tidak valid.')
   return name
}
const normalizeDomain = value => {
   const domain = String(value ?? '').trim().toLowerCase()
   if (!domain) return null
   if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain))
      fail('TEMP_MAIL_ID_INVALID_INPUT', 'Domain inbox Temp Mail ID tidak valid.')
   return domain
}

const looksLikeChallenge = result => {
   if (String(result.headers.get('cf-mitigated') || '').toLowerCase() === 'challenge') return true
   if (result.status !== 403) return false
   const text = result.buffer.toString('utf8').slice(0, 16384)
   return /Just a moment|Performing security verification|challenge-platform/i.test(text)
}

// Satu sesi Livewire Temp Mail ID. Cookie hanya hidup di objek ini /
// state inbox, tidak pernah dicatat atau ditampilkan.
class TempMailIdClient {
   constructor(options = {}, cookies = {}) {
      this.options = options
      this.cookies = new Map(Object.entries(cookies || {}))
   }
   cookieHeader() {
      return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
   }
   cookieState() {
      return Object.fromEntries(this.cookies)
   }
   storeCookies(result) {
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
   }
   async request(path, { method = 'GET', body, headers = {}, accept = 'application/json', maxBytes = MAX_JSON_BYTES } = {}) {
      const cookie = this.cookieHeader()
      let result
      try {
         result = await fetchBuffer(`${BASE}${path}`, {
            method, body,
            headers: {
               'user-agent': UA, 'accept-language': 'en-US,en;q=0.9',
               accept, origin: BASE, referer: `${BASE}/`,
               ...(body === undefined ? {} : { 'content-type': 'application/json' }),
               ...(cookie ? { cookie } : {}), ...headers
            },
            timeoutMs: positiveInt(this.options.timeoutMs, 30000, 120000), maxBytes,
            maxRedirects: 3, signal: this.options.signal, fetchImpl: this.options.fetchImpl,
            readErrorBody: true,
            validateRedirect: target => {
               if (target.protocol !== 'https:' || target.port || target.hostname !== HOST)
                  fail('TEMP_MAIL_ID_API_ERROR', `Temp Mail ID mengalihkan permintaan ke host ${target.hostname} yang tidak diizinkan.`)
               return target.href
            }
         })
      } catch (cause) {
         if (cause instanceof TempMailIdError) throw cause
         if (this.options.signal?.aborted) fail('TEMP_MAIL_ID_ABORTED', 'Permintaan Temp Mail ID dibatalkan.')
         if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
            fail('TEMP_MAIL_ID_TIMEOUT', 'Temp Mail ID tidak merespons tepat waktu.')
         if (cause?.code === 'DOWNLOAD_LIMIT') fail('TEMP_MAIL_ID_TOO_LARGE', 'Respons Temp Mail ID melebihi batas ukuran yang diizinkan.')
         fail('TEMP_MAIL_ID_NETWORK', 'Temp Mail ID tidak dapat dihubungi dari server ini. Coba lagi sebentar.')
      }
      this.storeCookies(result)
      if (looksLikeChallenge(result))
         fail('TEMP_MAIL_ID_CLOUDFLARE', 'Temp Mail ID masih dilindungi tantangan Cloudflare yang tidak dapat dilewati tanpa browser.', result.status)
      return result
   }
   async openHome() {
      const result = await this.request('/', {
         method: 'POST', body: '_method=GET',
         headers: { 'content-type': 'application/x-www-form-urlencoded' },
         accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
         maxBytes: MAX_HTML_BYTES
      })
      if (result.status === 429)
         fail('TEMP_MAIL_ID_RATE_LIMITED', 'Temp Mail ID membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', 429)
      if (result.status < 200 || result.status >= 300)
         fail('TEMP_MAIL_ID_API_ERROR', `Temp Mail ID menjawab HTTP ${result.status} saat membuka halaman utama.`, result.status)
      return parsePage(result.buffer.toString('utf8'))
   }
   async livewireUpdate(csrf, component, { updates = {}, calls = [] } = {}) {
      const body = JSON.stringify({
         _token: csrf,
         components: [{ snapshot: component.raw, updates, calls }]
      })
      const result = await this.request('/livewire/update', {
         method: 'POST', body,
         headers: {
            'content-type': 'application/json', 'x-livewire': '',
            'x-csrf-token': csrf, 'x-requested-with': 'XMLHttpRequest'
         }
      })
      if (result.status === 419)
         fail('TEMP_MAIL_ID_CSRF', 'Sesi Livewire Temp Mail ID kedaluwarsa (CSRF 419).', 419)
      if (result.status === 429)
         fail('TEMP_MAIL_ID_RATE_LIMITED', 'Temp Mail ID membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', 429)
      if (result.status >= 400)
         fail('TEMP_MAIL_ID_API_ERROR', `Temp Mail ID menjawab HTTP ${result.status} saat memproses inbox.`, result.status)
      let data = null
      try { data = JSON.parse(result.buffer.toString('utf8')) } catch { /* status menentukan error */ }
      const raw = data?.components?.[0]?.snapshot
      if (typeof raw !== 'string' || !raw)
         fail('TEMP_MAIL_ID_API_ERROR', 'Temp Mail ID mengembalikan data komponen yang tidak dikenali.', result.status)
      let snapshot = null
      try { snapshot = JSON.parse(raw) } catch { /* error di bawah */ }
      if (!snapshot || typeof snapshot !== 'object')
         fail('TEMP_MAIL_ID_API_ERROR', 'Temp Mail ID mengembalikan snapshot komponen yang tidak valid.', result.status)
      return { raw, snapshot, effects: data.components[0].effects || {}, data }
   }
}

const decodeEntities = value => String(value)
   .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
   .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
   .replace(/&lt;|&#0*60;|&#x0*3c;/gi, '<')
   .replace(/&gt;|&#0*62;|&#x0*3e;/gi, '>')
   .replace(/&nbsp;/gi, ' ')
   .replace(/&amp;|&#0*38;|&#x0*26;/gi, '&')
const tagAttribute = (tag, name) => {
   const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
   return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '') : null
}
const parsePage = html => {
   const metaTags = String(html).match(/<meta\b[^>]*>/gi) || []
   let csrf = null
   for (const tag of metaTags) {
      if (tagAttribute(tag, 'name') === 'csrf-token') {
         csrf = tagAttribute(tag, 'content')?.trim() || null
         break
      }
   }
   if (!csrf) fail('TEMP_MAIL_ID_API_ERROR', 'Temp Mail ID tidak memberikan token halaman (CSRF).')
   const snapshots = {}
   const snapshotPattern = /\bwire:snapshot\s*=\s*(?:"([^"]*)"|'([^']*)')/g
   for (let match; (match = snapshotPattern.exec(html));) {
      const raw = decodeEntities(match[1] ?? match[2] ?? '')
      if (!raw) continue
      let snapshot = null
      try { snapshot = JSON.parse(raw) } catch { continue }
      const name = snapshot?.memo?.name
      if (typeof name === 'string' && name) snapshots[name] = { raw, snapshot }
   }
   if (!snapshots['frontend.actions'] || !snapshots['frontend.app'])
      fail('TEMP_MAIL_ID_API_ERROR', 'Halaman Temp Mail ID tidak memuat komponen inbox yang diharapkan.')
   return { csrf, snapshots }
}

const componentDomains = component => {
   const raw = component?.snapshot?.data?.domains
   const list = Array.isArray(raw?.[0]) ? raw[0] : Array.isArray(raw) ? raw : []
   return list.filter(domain => typeof domain === 'string' &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain))
      .map(domain => domain.toLowerCase())
}
const componentEmail = component => {
   const email = component?.snapshot?.data?.email
   return typeof email === 'string' ? email.trim().toLowerCase() : null
}

// Jalankan satu panggilan Livewire pada komponen halaman; bila CSRF
// kedaluwarsa, buka ulang halaman dengan cookie yang sama lalu coba sekali lagi.
const callComponent = async (client, page, name, { updates = {}, calls = [] } = {}) => {
   const attempt = async currentPage => {
      const component = currentPage.snapshots[name]
      if (!component) fail('TEMP_MAIL_ID_API_ERROR', 'Komponen inbox Temp Mail ID tidak ditemukan.')
      try {
         const response = await client.livewireUpdate(currentPage.csrf, component, { updates, calls })
         return { page: currentPage, response }
      } catch (error) {
         if (error?.code !== 'TEMP_MAIL_ID_CSRF') throw error
         const refreshed = await client.openHome()
         const refreshedComponent = refreshed.snapshots[name]
         if (!refreshedComponent) fail('TEMP_MAIL_ID_API_ERROR', 'Komponen inbox Temp Mail ID tidak ditemukan setelah memuat ulang halaman.')
         return { page: refreshed, response: await client.livewireUpdate(refreshed.csrf, refreshedComponent, { updates, calls }) }
      }
   }
   return attempt(page)
}

// Buat inbox sementara baru lewat komponen frontend.actions (create
// dengan nama acak + domain publik dari snapshot). options opsional:
// { name, domain } untuk alamat tertentu.
// => { email, provider: 'temp-mail-id', expiresAt: null, state }
export const tempMailIdCreateInbox = async (options = {}) => {
   const client = new TempMailIdClient(options)
   const page = await client.openHome()
   const actions = page.snapshots['frontend.actions']
   const domains = componentDomains(actions)
   const domain = normalizeDomain(options.domain) || domains[Math.floor(Math.random() * domains.length)]
   if (!domain) fail('TEMP_MAIL_ID_NO_DOMAIN', 'Temp Mail ID sedang tidak punya domain inbox publik yang aktif. Coba lagi nanti.')
   const name = normalizeName(options.name) || `temp${randomBytes(5).toString('hex')}`
   const email = normalizeEmail(`${name}@${domain}`)
   const created = await callComponent(client, page, 'frontend.actions', {
      updates: { in_app: true, user: name, domain },
      calls: [{ path: '', method: 'create', params: [] }]
   })
   const data = created.response.snapshot?.data || {}
   if (data.captcha || /captcha/i.test(String(data.error || '')))
      fail('TEMP_MAIL_ID_CAPTCHA', 'Temp Mail ID meminta captcha yang tidak dapat dipenuhi dari server ini.', 403)
   if (data.error)
      fail('TEMP_MAIL_ID_API_ERROR', 'Temp Mail ID gagal membuat inbox sementara. Coba lagi nanti.')
   const returnedEmail = typeof data.email === 'string' ? data.email.trim().toLowerCase() : ''
   if (returnedEmail !== email)
      fail('TEMP_MAIL_ID_API_ERROR', 'Temp Mail ID tidak mengonfirmasi alamat inbox yang diminta. Coba lagi nanti.')
   // Ambil snapshot frontend.app yang sudah tertaut ke sesi/email baru.
   const mailbox = await client.openHome()
   const app = mailbox.snapshots['frontend.app']
   const appEmail = componentEmail(app)
   if (appEmail && appEmail !== email)
      fail('TEMP_MAIL_ID_API_ERROR', 'Sesi inbox Temp Mail ID tidak cocok dengan alamat yang baru dibuat. Coba lagi nanti.')
   return {
      email,
      provider: 'temp-mail-id',
      expiresAt: null,
      state: {
         cookies: client.cookieState(),
         csrf: mailbox.csrf,
         appSnapshot: app.raw
      }
   }
}

const stripHtml = value => String(value ?? '')
   .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ')
   .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
   .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(Number(code) || 32, 0x10ffff)))
// Ekstraksi OTP konservatif: kode 6 digit dekat kata kunci verifikasi,
// atau satu-satunya kode 6 digit di email. Ambigu = tidak ditebak.
export const tempMailIdExtractCode = text => {
   const source = stripHtml(text).slice(0, 65536)
   const matches = [...source.matchAll(/(?<!\d)(\d{6})(?!\d)/g)]
   if (!matches.length) return null
   const keyword = /(?:verification|verifikasi|otp|kode|code|confirm|konfirmasi)/i
   for (const match of matches) {
      const context = source.slice(Math.max(0, match.index - 120), match.index + match[0].length + 40)
      if (keyword.test(context)) return match[1]
   }
   const distinct = [...new Set(matches.map(match => match[1]))]
   return distinct.length === 1 ? distinct[0] : null
}
const unwrapTime = item => {
   const raw = item?.timestamp ?? item?.created_at ?? item?.createdAt ?? item?.date ?? item?.received_at
   const value = Array.isArray(raw) ? raw[0] : raw
   if (typeof value === 'number' && value > 0) return value > 1e12 ? value : value * 1000
   const parsed = Date.parse(String(value ?? ''))
   return Number.isNaN(parsed) ? null : parsed
}
const sinceTime = value => {
   if (value == null) return null
   if (typeof value === 'number' && value > 0) return value > 1e12 ? value : value * 1000
   const parsed = Date.parse(String(value))
   return Number.isNaN(parsed) ? null : parsed
}
const collectMessages = value => {
   const results = [], seen = new Set()
   const walk = node => {
      if (Array.isArray(node)) { for (const item of node) walk(item); return }
      if (!node || typeof node !== 'object') return
      const hasId = (typeof node.id === 'string' && node.id) || typeof node.id === 'number'
      const hasBody = typeof node.subject === 'string' || typeof node.content === 'string'
      if (hasId && hasBody) {
         const key = String(node.id)
         if (!seen.has(key)) { seen.add(key); results.push(node) }
         return
      }
      for (const item of Object.values(node)) walk(item)
   }
   walk(value)
   return results
}
const messageText = item => [
   item?.subject, item?.content, item?.body, item?.html, item?.text
].filter(value => typeof value === 'string' && value).join('\n')

// Tunggu kode OTP 6 digit masuk ke inbox (polling Livewire fetchMessages).
// inbox: hasil tempMailIdCreateInbox (state cookie/CSRF/snapshot wajib).
// options: { timeoutMs, fetchImpl, signal, since, pollIntervalMs }
// => kode OTP string
export const tempMailIdWaitForCode = async (inbox, options = {}) => {
   const email = normalizeEmail(typeof inbox === 'string' ? inbox : inbox?.email)
   const state = typeof inbox === 'object' ? inbox?.state : null
   if (!state?.cookies || !state?.csrf || !state?.appSnapshot)
      fail('TEMP_MAIL_ID_SESSION_MISSING', 'State sesi inbox Temp Mail ID tidak tersedia; gunakan hasil tempMailIdCreateInbox.')
   const client = new TempMailIdClient(options, state.cookies)
   const session = { csrf: state.csrf, appSnapshot: state.appSnapshot }
   const since = sinceTime(options.since)
   const interval = clamp(options.pollIntervalMs, 5000, 1, 30000)
   const deadline = Date.now() + clamp(options.timeoutMs, 120000, 100, 600000)
   const poll = async retry => {
      const component = { raw: session.appSnapshot }
      try {
         const response = await client.livewireUpdate(session.csrf, component, {
            calls: [{ path: '', method: '__dispatch', params: ['fetchMessages', {}] }]
         })
         session.appSnapshot = response.raw
         return response
      } catch (error) {
         if (error?.code !== 'TEMP_MAIL_ID_CSRF' || !retry) throw error
         const page = await client.openHome()
         const app = page.snapshots['frontend.app']
         const appEmail = componentEmail(app)
         if (appEmail && appEmail !== email)
            fail('TEMP_MAIL_ID_SESSION_MISSING', 'Sesi inbox Temp Mail ID sudah berakhir; buat inbox baru.')
         session.csrf = page.csrf
         session.appSnapshot = app.raw
         return poll(false)
      }
   }
   for (;;) {
      const response = await poll(true)
      const data = response.snapshot?.data || {}
      if (data.error)
         fail('TEMP_MAIL_ID_API_ERROR', 'Temp Mail ID melaporkan kesalahan saat membaca inbox sementara.')
      const candidates = collectMessages(data.messages)
         .filter(item => since == null || unwrapTime(item) == null || unwrapTime(item) >= since - 60000)
         .sort((a, b) => (unwrapTime(b) || 0) - (unwrapTime(a) || 0))
         .slice(0, 10)
      for (const item of candidates) {
         const code = tempMailIdExtractCode(messageText(item))
         if (code) return code
      }
      if (Date.now() + interval > deadline)
         fail('TEMP_MAIL_ID_TIMEOUT', 'Kode OTP belum masuk ke inbox Temp Mail ID dalam batas waktu. Minta kirim ulang kode atau buat inbox baru.')
      await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), options.signal)
   }
}
