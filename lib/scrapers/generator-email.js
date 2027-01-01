// Generator.email inbox sementara (domain .com dll) untuk menerima OTP.
// Adaptasi ESM dari snippet "Generator Email .com" (emailgen.js,
// haidarsnippets.vercel.app/uzg23n, atribusi HaidarCodes) — ditulis ulang
// bounded, tanpa server/CLI/dashboard snippet aslinya. Alur terverifikasi
// live 2027-01-01:
//   GET /                  -> meta api-token + cookie sesi
//   GET /api/domains.php   -> [{ascii, display, idn, wc}] (X-API-Token)
//   GET /inbox1/           -> halaman inbox, konteks alamat dari cookie
//                             inbox_ctx/surl/embx, daftar #email-table
//   GET /<domain>/<user>/<link> -> isi satu pesan (div.mess_bodiyy)
// Inbox generator.email bersifat publik: siapa pun yang tahu alamatnya
// bisa membaca isinya, jadi alamat acak panjang dipakai dan UI wajib
// memperingatkan itu. Tidak ada login/kredit/captcha di jalur ini;
// tantangan Cloudflare (bila muncul) gagal jujur GENERATOR_EMAIL_CHALLENGE.
// Semua HTTP lewat bounded transport lib/http.js, host hanya
// generator.email (termasuk redirect, host asing disebut namanya),
// error typed GeneratorEmailError berkode GENERATOR_EMAIL_*,
// fetchImpl/signal/timeoutMs injectable (test offline). Token halaman
// hanya hidup selama satu panggilan, tidak dicatat/ditampilkan.
import { randomBytes } from 'node:crypto'
import * as cheerio from 'cheerio'
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'

const BASE = 'https://generator.email'
const HOST = 'generator.email'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
const MAX_HTML_BYTES = 4 * 1024 * 1024
const MAX_JSON_BYTES = 1024 * 1024

export class GeneratorEmailError extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'GeneratorEmailError'
      this.code = code
      this.status = status
   }
}
const fail = (code, message, status) => { throw new GeneratorEmailError(code, message, status) }
const clamp = (value, fallback, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(value)) || fallback))
const sleep = (ms, signal) => new Promise((resolve, reject) => {
   if (signal?.aborted) return reject(new GeneratorEmailError('GENERATOR_EMAIL_ABORTED', 'Permintaan Generator.email dibatalkan.'))
   const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
   const onAbort = () => { clearTimeout(timer); reject(new GeneratorEmailError('GENERATOR_EMAIL_ABORTED', 'Permintaan Generator.email dibatalkan.')) }
   signal?.addEventListener?.('abort', onAbort, { once: true })
})
const normalizeEmail = value => {
   const email = String(value ?? '').trim().toLowerCase()
   if (email.length > 254 || !/^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(email))
      fail('GENERATOR_EMAIL_INVALID_INPUT', 'Alamat email inbox Generator.email tidak valid.')
   return email
}
const normalizeName = value => {
   const name = String(value ?? '').trim().toLowerCase()
   if (!name) return null
   if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name))
      fail('GENERATOR_EMAIL_INVALID_INPUT', 'Nama email inbox Generator.email tidak valid (huruf/angka/titik/strip/garis bawah).')
   return name
}
const normalizeDomain = value => {
   const domain = String(value ?? '').trim().toLowerCase().replace(/^@/, '')
   if (!domain) return null
   if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain))
      fail('GENERATOR_EMAIL_INVALID_INPUT', 'Domain inbox Generator.email tidak valid.')
   return domain
}
const looksLikeChallenge = result => {
   if (String(result.headers.get('cf-mitigated') || '').toLowerCase() === 'challenge') return true
   if (result.status !== 403) return false
   return /Just a moment|Performing security verification|challenge-platform/i
      .test(result.buffer.toString('utf8').slice(0, 16384))
}

class GeneratorEmailClient {
   constructor(options = {}) {
      this.options = options
      this.cookies = new Map()
   }
   setInboxCookies(email, link = '') {
      const [username, domain] = email.split('@')
      this.cookies.set('inbox_ctx', encodeURIComponent(`${domain}/${username}/${link}`))
      this.cookies.set('surl', `${domain}/${username}`)
      this.cookies.set('embx', encodeURIComponent(JSON.stringify([email])))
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
   async request(path, { headers = {}, accept = 'text/html,application/xhtml+xml,*/*;q=0.8', maxBytes = MAX_HTML_BYTES } = {}) {
      const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
      let result
      try {
         result = await fetchBuffer(`${BASE}${path}`, {
            headers: {
               'user-agent': UA, 'accept-language': 'en-US,en;q=0.9,id;q=0.8',
               accept, referer: `${BASE}/`,
               ...(cookie ? { cookie } : {}), ...headers
            },
            timeoutMs: positiveInt(this.options.timeoutMs, 30000, 120000), maxBytes,
            maxRedirects: 3, signal: this.options.signal, fetchImpl: this.options.fetchImpl,
            readErrorBody: true,
            validateRedirect: target => {
               if (target.protocol !== 'https:' || target.port || target.hostname !== HOST)
                  fail('GENERATOR_EMAIL_API_ERROR', `Generator.email mengalihkan permintaan ke host ${target.hostname} yang tidak diizinkan.`)
               return target.href
            }
         })
      } catch (cause) {
         if (cause instanceof GeneratorEmailError) throw cause
         if (this.options.signal?.aborted) fail('GENERATOR_EMAIL_ABORTED', 'Permintaan Generator.email dibatalkan.')
         if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
            fail('GENERATOR_EMAIL_TIMEOUT', 'Generator.email tidak merespons tepat waktu.')
         if (cause?.code === 'DOWNLOAD_LIMIT') fail('GENERATOR_EMAIL_TOO_LARGE', 'Respons Generator.email melebihi batas ukuran yang diizinkan.')
         fail('GENERATOR_EMAIL_NETWORK', 'Generator.email tidak dapat dihubungi dari server ini. Coba lagi sebentar.')
      }
      this.storeCookies(result)
      if (looksLikeChallenge(result))
         fail('GENERATOR_EMAIL_CHALLENGE', 'Generator.email dilindungi tantangan Cloudflare yang tidak dapat dilewati tanpa browser.', result.status)
      if (result.status === 429)
         fail('GENERATOR_EMAIL_RATE_LIMITED', 'Generator.email membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', 429)
      return result
   }
   async pageToken() {
      const result = await this.request('/')
      if (result.status < 200 || result.status >= 300)
         fail('GENERATOR_EMAIL_API_ERROR', `Generator.email menjawab HTTP ${result.status} saat membuka halaman utama.`, result.status)
      const token = cheerio.load(result.buffer.toString('utf8'))('meta[name="api-token"]').attr('content')?.trim()
      if (!token) fail('GENERATOR_EMAIL_API_ERROR', 'Generator.email tidak memberikan token halaman (api-token).')
      return token
   }
}

// Daftar domain inbox aktif. => ['casaderta.com', ...]
export const generatorEmailDomains = async (options = {}) => {
   const client = new GeneratorEmailClient(options)
   const token = await client.pageToken()
   const result = await client.request('/api/domains.php', {
      headers: { 'x-api-token': token, 'x-requested-with': 'XMLHttpRequest' },
      accept: 'application/json', maxBytes: MAX_JSON_BYTES
   })
   if (result.status < 200 || result.status >= 300)
      fail('GENERATOR_EMAIL_API_ERROR', `Generator.email menjawab HTTP ${result.status} saat mengambil daftar domain.`, result.status)
   let data = null
   try { data = JSON.parse(result.buffer.toString('utf8')) } catch { /* error di bawah */ }
   const domains = (Array.isArray(data) ? data : [])
      .map(item => (typeof item === 'string' ? item : item?.ascii || item?.display))
      .filter(domain => typeof domain === 'string')
      .map(domain => domain.trim().toLowerCase())
      .filter(domain => /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain))
   if (!domains.length)
      fail('GENERATOR_EMAIL_NO_DOMAIN', 'Generator.email sedang tidak punya domain inbox aktif. Coba lagi nanti.')
   return [...new Set(domains)]
}

// Buat alamat inbox sementara (tanpa registrasi; alamat langsung aktif).
// options opsional { name, domain }; domain wajib dari daftar aktif.
// => { email, provider: 'generator-email', expiresAt: null, state: {} }
export const generatorEmailCreateInbox = async (options = {}) => {
   const domains = await generatorEmailDomains(options)
   const domain = normalizeDomain(options.domain) || domains[Math.floor(Math.random() * domains.length)]
   if (!domains.includes(domain))
      fail('GENERATOR_EMAIL_INVALID_INPUT', `Domain ${domain} tidak ada di daftar aktif Generator.email. Pilih dari daftar domain yang tersedia.`)
   const name = normalizeName(options.name) || `user${randomBytes(6).toString('hex')}`
   return { email: normalizeEmail(`${name}@${domain}`), provider: 'generator-email', expiresAt: null, state: {} }
}

const cleanText = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const parseInbox = (html, email) => {
   const $ = cheerio.load(html)
   const messages = []
   $('#email-table .list-group-item').each((_, el) => {
      const item = $(el)
      const onclick = item.attr('onclick') || ''
      const link = onclick.match(/loadInboxClientSide\(['"]([^'"]+)['"]\)/)?.[1] || ''
      const from = cleanText(item.find('[class*="from_div"]').text())
      const subject = cleanText(item.find('[class*="subj_div"]').text())
      const date = cleanText(item.find('[class*="time_div"]').text())
      if (link || from || subject) messages.push({ from, subject, date, link })
   })
   const scriptCount = Number(html.match(/num_mess:\s*(\d+)/)?.[1] || 0)
   return { email, total: Math.max(messages.length, scriptCount), messages }
}

// Daftar pesan masuk satu alamat. => { email, total, messages }
export const generatorEmailInbox = async (emailInput, options = {}) => {
   const email = normalizeEmail(typeof emailInput === 'string' ? emailInput : emailInput?.email)
   const client = new GeneratorEmailClient(options)
   client.setInboxCookies(email)
   const result = await client.request('/inbox1/')
   if (result.status < 200 || result.status >= 300)
      fail('GENERATOR_EMAIL_API_ERROR', `Generator.email menjawab HTTP ${result.status} saat membaca inbox.`, result.status)
   return parseInbox(result.buffer.toString('utf8'), email)
}

const bodyOf = $ => {
   for (const selector of ['div.mess_bodiyy', 'div[class*="mess_bod"]', 'div.user_mess_content', '#email_content', '#mail-summary-body']) {
      const container = $(selector).first()
      if (!container.length) continue
      const clone = container.clone()
      clone.find('script, style, ins, button, iframe, .adsbygoogle, .mesg-row, .mailsrc-panel, .tooltip-container').remove()
      return { text: clone.text().replace(/\n\s*\n/g, '\n').trim(), html: clone.html() || '' }
   }
   return { text: '', html: '' }
}
// Ekstraksi OTP konservatif: kode 6 digit dekat kata kunci verifikasi,
// atau satu-satunya kode 6 digit di email. Ambigu = tidak ditebak.
export const generatorEmailExtractCode = text => {
   const source = String(text ?? '').replace(/<[^>]+>/g, ' ').slice(0, 65536)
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
const verificationLinkOf = html => {
   const $ = cheerio.load(html || '')
   let best = null, bestScore = 0
   $('a[href]').each((_, el) => {
      const href = ($(el).attr('href') || '').trim()
      if (!/^https?:\/\//i.test(href)) return
      const text = $(el).text().trim().toLowerCase(), lower = href.toLowerCase()
      if (/unsubscribe|privacy|terms|facebook|twitter|instagram|youtube/.test(`${text} ${lower}`)) return
      let score = 0
      for (const word of ['verify', 'verifikasi', 'confirm', 'konfirmasi', 'activate', 'aktifkan', 'login', 'masuk'])
         if (text.includes(word) || lower.includes(word)) score += 1
      if (/token=|code=|key=|verify|activate|confirmation|auth/.test(lower)) score += 1
      if (score > bestScore) { bestScore = score; best = href }
   })
   return best
}

// Baca isi satu pesan (link dari generatorEmailInbox).
// => { email, from, subject, date, bodyText, otp, verificationLink }
export const generatorEmailReadMessage = async (emailInput, linkInput, options = {}) => {
   const email = normalizeEmail(typeof emailInput === 'string' ? emailInput : emailInput?.email)
   const [username, domain] = email.split('@')
   const link = String(linkInput ?? '').trim().replace(/^\//, '')
   if (!link || link.length > 512 || /[\s\\]/.test(link) || link.split('/').includes('..'))
      fail('GENERATOR_EMAIL_INVALID_INPUT', 'Tautan pesan Generator.email tidak valid.')
   const path = link.startsWith(`${domain}/`) ? `/${link}` : `/${domain}/${username}/${link}`
   const client = new GeneratorEmailClient(options)
   client.setInboxCookies(email, link)
   const result = await client.request(path)
   if (result.status < 200 || result.status >= 300)
      fail('GENERATOR_EMAIL_API_ERROR', `Generator.email menjawab HTTP ${result.status} saat membaca pesan.`, result.status)
   const $ = cheerio.load(result.buffer.toString('utf8'))
   let from = '', subject = '', date = ''
   for (const line of ($('#mail-summary-head').text() || '').split('\n')) {
      const lower = line.toLowerCase()
      if (/^(from|dari):/.test(lower.trim())) from = cleanText(line.replace(/^\s*(from|dari):\s*/i, ''))
      else if (/^(subject|subjek):/.test(lower.trim())) subject = cleanText(line.replace(/^\s*(subject|subjek):\s*/i, ''))
      else if (/^(date|tanggal|received):/.test(lower.trim())) date = cleanText(line.replace(/^\s*(date|tanggal|received):\s*/i, ''))
   }
   const body = bodyOf($)
   return {
      email, from, subject, date,
      bodyText: body.text.slice(0, 8000),
      otp: generatorEmailExtractCode(`${subject}\n${body.text}`),
      verificationLink: verificationLinkOf(body.html)
   }
}

// Tunggu kode OTP 6 digit masuk (polling inbox, baca pesan terbaru).
// inbox: hasil generatorEmailCreateInbox atau alamat string.
// options: { timeoutMs, fetchImpl, signal, pollIntervalMs }
// => kode OTP string
export const generatorEmailWaitForCode = async (inbox, options = {}) => {
   const email = normalizeEmail(typeof inbox === 'string' ? inbox : inbox?.email)
   const interval = clamp(options.pollIntervalMs, 5000, 1, 30000)
   const deadline = Date.now() + clamp(options.timeoutMs, 120000, 100, 600000)
   for (;;) {
      const { messages } = await generatorEmailInbox(email, options)
      for (const message of messages.slice(0, 5)) {
         const fromSubject = generatorEmailExtractCode(message.subject)
         if (fromSubject) return fromSubject
         if (!message.link) continue
         const detail = await generatorEmailReadMessage(email, message.link, options)
         if (detail.otp) return detail.otp
      }
      if (Date.now() + interval > deadline)
         fail('GENERATOR_EMAIL_TIMEOUT', 'Kode OTP belum masuk ke inbox Generator.email dalam batas waktu. Minta kirim ulang kode atau buat inbox baru.')
      await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), options.signal)
   }
}
