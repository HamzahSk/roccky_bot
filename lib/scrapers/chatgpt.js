// lib/scrapers/chatgpt.js — ChatGPT web (chatgpt.com/backend-api) via
// cookie sesi akun pengguna sendiri. Diadaptasi dari toolkit yang diberikan
// user (chatgpt-web-toolkit: cookie -> accessToken via /api/auth/session,
// sentinel proof-of-work, chat SSE + conversation_id/parent, upload file ke
// Azure blob, generate/edit gambar system_hints picture_v2, model/profil).
//
// Adaptasi keamanan roccky_bot: semua HTTP lewat bounded transport
// lib/http.js (anti-SSRF, validasi tiap redirect, cap ukuran, timeout),
// host dibatasi chatgpt.com untuk API dan host blob/CDN OpenAI untuk
// upload/download file hasil respons server, tidak ada cookie file di disk
// (cookie hanya dari database terenkripsi, lihat lib/chatgpt-session.js),
// error typed jujur tanpa cookie/token/body mentah. fetchImpl injectable.
import { randomUUID } from 'node:crypto'
import { fetchBuffer, fetchResource } from '../http.js'

const BASE_URL = 'https://chatgpt.com'
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const DEFAULT_TIMEOUT_MS = 45000
const DEFAULT_STREAM_TIMEOUT_MS = 300000
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_STREAM_BYTES = 8 * 1024 * 1024
const MAX_FILE_BYTES = 32 * 1024 * 1024
const MAX_POW_ITERATIONS = 500000
const SENTINEL_HEADERS = {
   prepare: 'openai-sentinel-chat-requirements-prepare-token',
   requirements: 'openai-sentinel-chat-requirements-token',
   proof: 'openai-sentinel-proof-token'
}
const COOKIE_DOMAINS = ['chatgpt.com', 'openai.com']

export class ChatgptError extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'ChatgptError'
      this.code = code
      this.status = status
   }
}
const fail = (code, message, status) => { throw new ChatgptError(code, message, status) }
const unauthorized = () => fail('CHATGPT_UNAUTHORIZED',
   'Cookie ChatGPT sudah tidak login/kedaluwarsa. Ekspor ulang cookie dari browser lalu login lagi.', 401)

const normalizeDomain = value => String(value ?? '').trim().replace(/^\./, '').toLowerCase()
export const isChatgptCookieDomain = domain => {
   const host = normalizeDomain(domain)
   return COOKIE_DOMAINS.some(base => host === base || host.endsWith(`.${base}`))
}
const isExpired = (cookie, now = Date.now()) =>
   Number.isFinite(cookie.expires) && cookie.expires > 0 && cookie.expires * 1000 <= now

const cleanCookie = cookie => {
   if (!cookie?.name || typeof cookie.value !== 'string' || !cookie.value) return null
   if (/[\u0000-\u001f\u007f;]/.test(cookie.name + cookie.value)) return null
   if (!isChatgptCookieDomain(cookie.domain || 'chatgpt.com')) return null
   const clean = {
      name: cookie.name,
      value: cookie.value,
      domain: normalizeDomain(cookie.domain || 'chatgpt.com'),
      includeSubdomains: cookie.includeSubdomains !== false,
      path: typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/',
      secure: cookie.secure !== false,
      expires: Number.isFinite(cookie.expires) ? cookie.expires : 0,
      httpOnly: Boolean(cookie.httpOnly)
   }
   return isExpired(clean) ? null : clean
}

// Parse file cookie Netscape (curl / Cookie-Editor). Cookie domain asing
// (selain chatgpt.com/openai.com) dibuang.
export const parseChatgptNetscape = text => {
   const cookies = []
   for (const rawLine of String(text ?? '').split(/\r?\n/)) {
      let line = rawLine
      if (!line.trim()) continue
      let httpOnly = false
      if (line.startsWith('#HttpOnly_')) { httpOnly = true; line = line.slice('#HttpOnly_'.length) }
      else if (line.startsWith('#')) continue
      const fields = line.split('\t')
      if (fields.length < 7) continue
      const [domain, includeSubdomains, cookiePath, secure, expires, name, ...valueParts] = fields
      const cookie = cleanCookie({
         name, value: valueParts.join('\t'), domain,
         includeSubdomains: String(includeSubdomains).toUpperCase() === 'TRUE',
         path: cookiePath || '/', secure: String(secure).toUpperCase() === 'TRUE',
         expires: Number(expires) || 0, httpOnly
      })
      if (cookie) cookies.push(cookie)
   }
   return cookies
}

// Parse header Cookie sederhana: `a=1; b=2` (prefix "Cookie:" ditoleransi).
export const parseChatgptCookieString = text => {
   const raw = String(text ?? '').replace(/^\s*cookie\s*:\s*/i, '').trim()
   const cookies = []
   for (const part of raw.split(';')) {
      const separator = part.indexOf('=')
      if (separator <= 0) continue
      const cookie = cleanCookie({
         name: part.slice(0, separator).trim(),
         value: part.slice(separator + 1).trim(),
         domain: 'chatgpt.com', includeSubdomains: true, path: '/', secure: true, expires: 0
      })
      if (cookie) cookies.push(cookie)
   }
   return cookies
}

// Terima cookie string maupun teks Netscape; hasil hanya cookie
// chatgpt.com/openai.com yang belum kedaluwarsa.
export const parseChatgptCookies = text => {
   const raw = String(text ?? '')
   const cookies = raw.includes('\t') ? parseChatgptNetscape(raw) : parseChatgptCookieString(raw)
   const byKey = new Map()
   for (const cookie of cookies) byKey.set(`${cookie.domain}|${cookie.path}|${cookie.name}`, cookie)
   return [...byKey.values()]
}

export class ChatgptCookieJar {
   constructor(cookies = []) {
      this.cookies = new Map()
      for (const cookie of cookies) this.set(cookie)
   }
   static key(cookie) { return `${normalizeDomain(cookie.domain)}|${cookie.path || '/'}|${cookie.name}` }
   set(cookie) {
      const clean = cleanCookie(cookie)
      if (!clean) {
         if (cookie?.name) this.cookies.delete(ChatgptCookieJar.key({ ...cookie, domain: cookie.domain || 'chatgpt.com' }))
         return
      }
      this.cookies.set(ChatgptCookieJar.key(clean), clean)
   }
   get(name) {
      for (const cookie of this.cookies.values())
         if (cookie.name === name && !isExpired(cookie)) return cookie
      return null
   }
   headerFor(url) {
      const parsed = new URL(String(url))
      const host = parsed.hostname.toLowerCase()
      const pairs = []
      for (const cookie of this.cookies.values()) {
         if (isExpired(cookie)) continue
         const domain = normalizeDomain(cookie.domain)
         if (!(host === domain || (cookie.includeSubdomains && host.endsWith(`.${domain}`)))) continue
         if (cookie.path !== '/' && !parsed.pathname.startsWith(cookie.path)) continue
         pairs.push(`${cookie.name}=${cookie.value}`)
      }
      return pairs.join('; ')
   }
   absorb(response, requestUrl) {
      const url = new URL(String(requestUrl))
      const rawList = typeof response.headers?.getSetCookie === 'function'
         ? response.headers.getSetCookie()
         : [response.headers?.get?.('set-cookie')].filter(Boolean)
      for (const raw of rawList) {
         const segments = String(raw).split(';')
         const pair = segments.shift()?.trim() ?? ''
         const separator = pair.indexOf('=')
         if (separator <= 0) continue
         const attributes = new Map()
         for (const segment of segments) {
            const item = segment.trim()
            if (!item) continue
            const index = item.indexOf('=')
            attributes.set((index < 0 ? item : item.slice(0, index)).trim().toLowerCase(),
               index < 0 ? '' : item.slice(index + 1).trim())
         }
         const maxAge = Number(attributes.get('max-age'))
         const expires = attributes.has('max-age') && Number.isFinite(maxAge)
            ? Math.floor(Date.now() / 1000) + maxAge
            : Math.floor(Date.parse(attributes.get('expires') || '') / 1000) || 0
         this.set({
            name: pair.slice(0, separator).trim(),
            value: pair.slice(separator + 1).trim(),
            domain: attributes.get('domain') ?? url.hostname,
            includeSubdomains: Boolean(attributes.get('domain')),
            path: attributes.get('path') ?? '/',
            secure: attributes.has('secure'),
            expires,
            httpOnly: attributes.has('httponly')
         })
      }
   }
   toArray() { return [...this.cookies.values()].filter(cookie => !isExpired(cookie)) }
}

/* ---------------------------------------------------------- sentinel PoW */

export const sentinelHash = input => {
   const text = String(input)
   let hash = 0x811c9dc5
   for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index)
      hash = Math.imul(hash, 0x1000193) >>> 0
   }
   hash ^= hash >>> 16
   hash = Math.imul(hash, 0x85ebca6b) >>> 0
   hash ^= hash >>> 13
   hash = Math.imul(hash, 0xc2b2ae35) >>> 0
   hash ^= hash >>> 16
   return (hash >>> 0).toString(16).padStart(8, '0')
}

const buildFingerprint = userAgent => [
   2320, new Date().toString(), 4294705152, 0, userAgent,
   'https://chatgpt.com/cdn/assets/685809.dec86dcdc1.js', null, 'en-US', 'en-US,en', 0,
   `hardwareConcurrency\u2212${userAgent}`, 'cookie', 'localStorage',
   Math.round(performance.now()), randomUUID(), '', 8, 0
]
const encodeFingerprint = slots => Buffer.from(JSON.stringify(slots), 'utf8').toString('base64')
export const buildPrepareToken = userAgent => {
   const slots = buildFingerprint(userAgent)
   slots[3] = 1
   slots[9] = 0
   return `gAAAAAC${encodeFingerprint(slots)}`
}
export const solveProofOfWork = ({ seed, difficulty, userAgent = DEFAULT_USER_AGENT, maxIterations = MAX_POW_ITERATIONS }) => {
   if (!seed || !difficulty) fail('CHATGPT_SENTINEL', 'Sentinel ChatGPT meminta proof-of-work tanpa seed/difficulty.')
   const slots = buildFingerprint(userAgent)
   const started = performance.now()
   for (let counter = 0; counter < maxIterations; counter += 1) {
      slots[3] = counter
      slots[9] = Math.round(performance.now() - started)
      const encoded = encodeFingerprint(slots)
      if (sentinelHash(`${seed}${encoded}`).slice(0, difficulty.length) <= difficulty)
         return `gAAAAAB${encoded}~S`
   }
   fail('CHATGPT_SENTINEL', 'Proof-of-work sentinel ChatGPT melewati batas iterasi.')
}

/* --------------------------------------------------------------- helpers */

const MIME_BY_EXTENSION = {
   png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
   pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
   json: 'application/json', doc: 'application/msword',
   docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
   xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip',
   mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4'
}
export const chatgptMimeForName = fileName =>
   MIME_BY_EXTENSION[String(fileName).split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

export const chatgptImageSize = buffer => {
   if (!buffer || buffer.length < 10) return null
   const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
   if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47)
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
   if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii')))
      return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
   if (bytes.length >= 30 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = bytes.subarray(12, 16).toString('ascii')
      if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
      if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
      if (chunk === 'VP8L') {
         const bits = bytes.readUInt32LE(21)
         return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
      }
   }
   if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let offset = 2
      while (offset + 9 < bytes.length) {
         if (bytes[offset] !== 0xff) { offset += 1; continue }
         const marker = bytes[offset + 1]
         if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
            return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
         const length = bytes.readUInt16BE(offset + 2)
         if (length <= 0) break
         offset += 2 + length
      }
   }
   return null
}

const textFromParts = parts => Array.isArray(parts)
   ? parts.map(part => typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : '').join('')
   : ''

// Reasoning/thinking stream ChatGPT web: pesan assistant channel
// 'analysis' atau content_type thoughts/reasoning(_recap), parts berisi
// objek {summary, content}. Itu thinking asli provider — dipisah dari
// teks final supaya bisa di-stream realtime ke UI tanpa mencemari jawaban.
const thinkingFromParts = parts => Array.isArray(parts)
   ? parts.map(part => {
      if (typeof part === 'string') return part
      if (!part || typeof part !== 'object') return ''
      return [part.summary, part.content, part.text]
         .filter(value => typeof value === 'string' && value).join('\n')
   }).filter(Boolean).join('\n')
   : ''
export const classifyChatgptMessage = message => {
   const contentType = String(message?.content?.content_type || '')
   const channel = String(message?.channel || message?.metadata?.channel || '')
   if (channel === 'analysis' || /^(thoughts?|reasoning(_recap)?)$/.test(contentType))
      return 'thinking'
   return 'final'
}

const collectAssetPointers = (message, into) => {
   const parts = message?.content?.parts
   if (!Array.isArray(parts)) return
   for (const part of parts) {
      if (typeof part !== 'object' || !part) continue
      const pointer = part.asset_pointer || part.asset_pointer_url
      if (typeof pointer === 'string' && pointer.includes('://'))
         into.set(pointer, {
            assetPointer: pointer,
            fileId: pointer.replace(/^[a-z-]+:\/\//i, ''),
            width: part.width ?? null,
            height: part.height ?? null,
            sizeBytes: part.size_bytes ?? part.file_size ?? null
         })
   }
}

const buildUserMessage = ({ prompt, attachments = [], systemHints = [] }) => {
   const images = attachments.filter(item => String(item.mimeType ?? '').startsWith('image/'))
   const parts = images.map(image => ({
      content_type: 'image_asset_pointer',
      asset_pointer: `file-service://${image.fileId}`,
      width: image.width ?? null,
      height: image.height ?? null,
      size_bytes: image.sizeBytes ?? null
   }))
   parts.push(prompt)
   const metadata = { system_hints: systemHints }
   if (attachments.length)
      metadata.attachments = attachments.map(item => ({
         id: item.fileId,
         name: item.name ?? 'lampiran',
         mime_type: item.mimeType ?? 'application/octet-stream',
         size: item.sizeBytes ?? 0,
         ...(item.width ? { width: item.width } : {}),
         ...(item.height ? { height: item.height } : {})
      }))
   return {
      id: randomUUID(),
      author: { role: 'user' },
      content: { content_type: images.length ? 'multimodal_text' : 'text', parts },
      metadata
   }
}

/* ------------------------------------------------------------------- SSE */

const parseSseBlock = block => {
   let event = 'message'
   const data = []
   for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
   }
   return data.length ? { event, data: data.join('\n') } : null
}

export class ChatgptSseParser {
   constructor() { this.buffer = '' }
   *push(chunk) {
      this.buffer += String(chunk).replace(/\r\n/g, '\n')
      let boundary = this.buffer.indexOf('\n\n')
      while (boundary >= 0) {
         const block = this.buffer.slice(0, boundary)
         this.buffer = this.buffer.slice(boundary + 2)
         const event = parseSseBlock(block)
         if (event) yield event
         boundary = this.buffer.indexOf('\n\n')
      }
   }
   *flush() {
      const block = this.buffer.trim()
      this.buffer = ''
      if (!block) return
      const event = parseSseBlock(block)
      if (event) yield event
   }
}

const refreshActiveText = state => {
   const message = state.activeAssistant
   if (!message) return
   if (classifyChatgptMessage(message) === 'thinking') {
      const thinking = thinkingFromParts(message.content?.parts)
      if (thinking) state.thinking = thinking
   } else {
      const text = textFromParts(message.content?.parts)
      if (text) state.text = text
      state.finalMessageId = message.id
   }
}

const setAssistant = (state, message) => {
   if (!message?.id || message?.author?.role === 'user') return
   state.messages.set(message.id, message)
   if (message.author?.role === 'assistant') {
      state.activeAssistantId = message.id
      state.activeAssistant = message
      state.lastMessageId = message.id
      refreshActiveText(state)
   }
   collectAssetPointers(message, state.assets)
}

const applyOperation = (state, operation) => {
   if (!operation || typeof operation !== 'object') return
   if ((operation.o === 'add' || operation.o === 'replace') && operation.v?.message)
      return setAssistant(state, operation.v.message)
   const path = String(operation.p ?? '')
   if (!state.activeAssistant) return
   const message = state.activeAssistant
   message.content ??= { content_type: 'text', parts: [] }
   message.content.parts ??= []
   if (path === '/message/content/parts' && Array.isArray(operation.v)) {
      message.content.parts = operation.v
      return refreshActiveText(state)
   }
   const match = path.match(/^\/message\/content\/parts\/(\d+)(?:\/(content|summary|text))?$/)
   if (!match) return
   const index = Number(match[1])
   const field = match[2]
   const value = typeof operation.v === 'string' ? operation.v : String(operation.v ?? '')
   if (field) {
      const part = message.content.parts[index]
      const object = part && typeof part === 'object' ? part : {}
      object[field] = operation.o === 'append'
         ? String(object[field] || '') + value : value
      message.content.parts[index] = object
   } else if (operation.o === 'append') {
      const previous = typeof message.content.parts[index] === 'string' ? message.content.parts[index] : ''
      message.content.parts[index] = previous + value
   } else if (operation.o === 'replace' || operation.o === 'add') {
      message.content.parts[index] = operation.v && typeof operation.v === 'object' ? operation.v : value
   } else return
   refreshActiveText(state)
}

export const processChatgptSseEvent = (event, state) => {
   if (!event?.data || event.data.trim() === '[DONE]') return
   let data
   try { data = JSON.parse(event.data) } catch { return }
   if (!data || typeof data !== 'object' || Array.isArray(data)) return
   if (data.conversation_id) state.conversationId = data.conversation_id
   if (data.title) state.title = data.title
   if (data.type === 'message_stream_complete') state.streamComplete = true
   if (data.error) {
      const raw = String(data.error?.message ?? data.error ?? '')
      if (/rate limit|too many|quota|limit/i.test(raw))
         fail('CHATGPT_RATE_LIMIT', 'ChatGPT membatasi akun ini sementara (rate limit/kuota). Coba lagi nanti.', 429)
      fail('CHATGPT_STREAM_ERROR', 'ChatGPT mengembalikan error saat memproses permintaan. Coba lagi nanti.')
   }
   if (data.message) return setAssistant(state, data.message)
   if (data.v?.message) return setAssistant(state, data.v.message)
   if (Array.isArray(data.v)) {
      for (const operation of data.v) applyOperation(state, operation)
      return
   }
   if (data.p !== undefined && data.o !== undefined) applyOperation(state, data)
}

/* --------------------------------------------------------------- session */

const isBlobHost = hostname => {
   const host = hostname.toLowerCase()
   return host === 'chatgpt.com' || host.endsWith('.chatgpt.com') ||
      host.endsWith('.blob.core.windows.net') ||
      host === 'files.oaiusercontent.com' || host.endsWith('.oaiusercontent.com') ||
      host.endsWith('.openai.com')
}
const validateBlobRedirect = url => {
   if (url.protocol !== 'https:' || !isBlobHost(url.hostname))
      throw new TypeError('Redirect ChatGPT ke host tidak dikenal ditolak.')
   return url
}
const validateApiRedirect = url => {
   if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'chatgpt.com')
      throw new TypeError('Redirect ChatGPT ke host tidak dikenal ditolak.')
   return url
}

const errorForStatus = status => {
   if (status === 401 || status === 403) unauthorized()
   if (status === 429)
      fail('CHATGPT_RATE_LIMIT', 'ChatGPT membatasi akun/IP ini sementara (429). Coba lagi nanti.', 429)
   if (status === 404)
      fail('CHATGPT_NOT_FOUND', 'Endpoint/model ChatGPT tidak ditemukan untuk akun ini.', 404)
   fail('CHATGPT_HTTP', `ChatGPT mengembalikan HTTP ${status}. Coba lagi nanti.`, status)
}

export class ChatgptSession {
   constructor(options = {}) {
      this.fetchImpl = options.fetchImpl
      this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT
      this.locale = options.locale ?? 'id-ID'
      this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      this.streamTimeoutMs = options.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS
      this.timezoneOffsetMin = Number.isFinite(options.timezoneOffsetMin)
         ? options.timezoneOffsetMin : new Date().getTimezoneOffset()
      this.cookies = new ChatgptCookieJar(options.cookies ?? [])
      this.accessToken = null
      this.accessTokenExpires = 0
      this.accountId = null
      this.profile = null
      this.buildId = null
      this.conversationId = options.conversationId ?? null
      this.parentMessageId = options.parentMessageId ?? null
      this._models = null
   }

   _deviceId() {
      const existing = this.cookies.get('oai-did')
      if (existing?.value) return existing.value
      const deviceId = randomUUID()
      this.cookies.set({
         name: 'oai-did', value: deviceId, domain: 'chatgpt.com', includeSubdomains: true,
         path: '/', secure: true, expires: Math.floor(Date.now() / 1000) + 365 * 24 * 3600
      })
      return deviceId
   }

   _headers(pathname, { accept = 'application/json', json = false, auth = true } = {}) {
      const cookie = this.cookies.headerFor(new URL(pathname, BASE_URL))
      return {
         'user-agent': this.userAgent,
         accept,
         'accept-language': `${this.locale},en;q=0.9`,
         ...(json ? { 'content-type': 'application/json' } : {}),
         origin: BASE_URL,
         referer: `${BASE_URL}/`,
         'x-openai-target-path': pathname,
         'x-openai-target-route': pathname,
         'oai-language': this.locale,
         'oai-device-id': this._deviceId(),
         ...(this.buildId ? { 'oai-client-version': this.buildId, 'oai-client-build-number': this.buildId } : {}),
         ...(auth && this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
         ...(auth && this.accountId ? { 'chatgpt-account-id': this.accountId } : {}),
         ...(cookie ? { cookie } : {})
      }
   }

   async _json(pathname, options = {}) {
      const url = new URL(pathname, BASE_URL)
      let result
      try {
         result = await fetchBuffer(url.href, {
            method: options.method ?? 'GET',
            headers: { ...this._headers(url.pathname + url.search, { json: options.body !== undefined, auth: options.auth }), ...options.headers },
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            timeoutMs: options.timeoutMs ?? this.timeoutMs,
            maxBytes: MAX_JSON_BYTES,
            readErrorBody: true,
            validateRedirect: validateApiRedirect,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {})
         })
      } catch (error) {
         if (error instanceof ChatgptError) throw error
         if (error?.code === 'DOWNLOAD_LIMIT') fail('CHATGPT_TOO_LARGE', 'Respons ChatGPT terlalu besar.')
         fail('CHATGPT_NETWORK', 'Gagal menghubungi ChatGPT. Coba lagi nanti.')
      }
      this.cookies.absorb({ headers: result.headers }, url)
      if (result.status < 200 || result.status >= 300) errorForStatus(result.status)
      try { return JSON.parse(result.buffer.toString('utf8')) } catch {
         fail('CHATGPT_BAD_JSON', 'Respons ChatGPT tidak valid. Coba lagi nanti.', result.status)
      }
   }

   async _ensureBuildId() {
      if (this.buildId) return this.buildId
      try {
         const result = await fetchBuffer(`${BASE_URL}/`, {
            headers: { 'user-agent': this.userAgent, accept: 'text/html', cookie: this.cookies.headerFor(`${BASE_URL}/`) },
            timeoutMs: this.timeoutMs, maxBytes: MAX_JSON_BYTES, readErrorBody: true,
            validateRedirect: validateApiRedirect,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {})
         })
         this.cookies.absorb({ headers: result.headers }, `${BASE_URL}/`)
         this.buildId = /data-build="([^"]+)"/.exec(result.buffer.toString('utf8'))?.[1] ?? null
      } catch { this.buildId = null }
      return this.buildId
   }

   async ensureAuth() {
      if (this.accessToken && (!this.accessTokenExpires || this.accessTokenExpires * 1000 > Date.now()))
         return this.accessToken
      if (!this.cookies.toArray().length) unauthorized()
      await this._ensureBuildId()
      const data = await this._json('/api/auth/session', { auth: false })
      if (!data?.accessToken) unauthorized()
      this.accessToken = data.accessToken
      this.accessTokenExpires = Math.floor((Date.parse(data.expires) || 0) / 1000)
      this.accountId = data.account?.id ?? data.account_id ?? this.accountId
      if (data.user) this.profile = { ...data.user, planType: data.account?.planType ?? null }
      return this.accessToken
   }

   async getProfile() {
      await this.ensureAuth()
      const data = await this._json('/backend-api/me')
      this.profile = { ...(this.profile ?? {}), ...data }
      return this.profile
   }

   async listModels() {
      if (this._models) return this._models
      await this.ensureAuth()
      const data = await this._json('/backend-api/models?history_and_training_disabled=false')
      this._models = {
         defaultModel: data?.default_model_slug ?? null,
         models: (Array.isArray(data?.models) ? data.models : [])
            .filter(model => typeof model?.slug === 'string' && model.slug)
            .map(model => ({ slug: model.slug, title: model.title ?? model.slug }))
      }
      return this._models
   }

   async _sentinelHeaders() {
      await this._ensureBuildId()
      let requirements = null
      let prepareToken = null
      try {
         const prepared = await this._json('/backend-api/sentinel/chat-requirements/prepare', {
            method: 'POST', body: {},
            headers: { [SENTINEL_HEADERS.prepare]: buildPrepareToken(this.userAgent) }
         })
         prepareToken = prepared?.prepare_token ?? null
         if (prepareToken)
            requirements = await this._json('/backend-api/sentinel/chat-requirements', {
               method: 'POST', body: {},
               headers: { [SENTINEL_HEADERS.prepare]: prepareToken }
            })
      } catch (error) {
         if (error?.code === 'CHATGPT_UNAUTHORIZED' || error?.code === 'CHATGPT_RATE_LIMIT') throw error
         requirements = null
      }
      if (!requirements?.token)
         requirements = await this._json('/backend-api/sentinel/chat-requirements', {
            method: 'POST', body: { p: buildPrepareToken(this.userAgent) }
         })
      if (!requirements?.token)
         fail('CHATGPT_SENTINEL', 'Sentinel ChatGPT tidak memberikan token. Coba lagi nanti.')
      const headers = { [SENTINEL_HEADERS.requirements]: requirements.token }
      if (prepareToken) headers[SENTINEL_HEADERS.prepare] = prepareToken
      const pow = requirements.proofofwork
      if (pow?.required && pow.seed && pow.difficulty)
         headers[SENTINEL_HEADERS.proof] = solveProofOfWork({
            seed: pow.seed, difficulty: pow.difficulty, userAgent: this.userAgent
         })
      return headers
   }

   _conversationBody({ prompt, model, attachments, systemHints }) {
      const body = {
         action: 'next',
         messages: [buildUserMessage({ prompt, attachments, systemHints })],
         parent_message_id: this.parentMessageId ?? '00000000-0000-0000-0000-000000000000',
         model,
         timezone_offset_min: this.timezoneOffsetMin,
         history_and_training_disabled: false,
         conversation_mode: { kind: 'primary_assistant' },
         force_paragen: false,
         force_rate_limit: false,
         force_use_sse: true,
         reset_rate_limits: false,
         websocket_request_id: randomUUID(),
         system_hints: systemHints,
         supported_encodings: ['v1'],
         supports_buffering: true
      }
      if (this.conversationId) body.conversation_id = this.conversationId
      return body
   }

   async _streamOnce(pathname, body, headers, signal) {
      const url = new URL(pathname, BASE_URL)
      let resource
      try {
         resource = await fetchResource(url.href, {
            method: 'POST',
            headers: { ...this._headers(url.pathname, { accept: 'text/event-stream', json: true }), ...headers },
            body: JSON.stringify(body),
            timeoutMs: this.streamTimeoutMs,
            ...(signal ? { signal } : {}),
            maxBytes: MAX_STREAM_BYTES,
            readErrorBody: true,
            validateRedirect: validateApiRedirect,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {})
         })
      } catch (error) {
         if (error instanceof ChatgptError) throw error
         fail('CHATGPT_NETWORK', 'Gagal menghubungi ChatGPT. Coba lagi nanti.')
      }
      this.cookies.absorb(resource.response, url)
      return resource
   }

   async chat(prompt, options = {}) {
      const textPrompt = typeof prompt === 'string' ? prompt.trim() : ''
      if (!textPrompt) fail('CHATGPT_BAD_INPUT', 'Prompt ChatGPT wajib diisi.')
      const model = options.model ?? 'auto'
      const systemHints = options.systemHints ?? []
      const attachments = options.attachments ?? []
      const onDelta = typeof options.onDelta === 'function' ? options.onDelta : null
      const signal = options.signal
      if (signal?.aborted) fail('CHATGPT_ABORTED', 'Permintaan ChatGPT dibatalkan.')
      await this.ensureAuth()
      const sentinelHeaders = await this._sentinelHeaders()
      const body = this._conversationBody({ prompt: textPrompt, model, attachments, systemHints })
      let resource = await this._streamOnce('/backend-api/conversation', body, sentinelHeaders, signal)
      if (resource.response.status === 404) {
         resource.stream.destroy()
         let conduitToken = null
         try {
            const prepared = await this._json('/backend-api/f/conversation/prepare', {
               method: 'POST',
               body: {
                  model, system_hints: systemHints, timezone_offset_min: this.timezoneOffsetMin,
                  conversation_id: this.conversationId ?? null,
                  ...(this.parentMessageId ? { parent_message_id: this.parentMessageId } : {}),
                  ...(attachments.length ? { attachments: attachments.map(item => item.fileId) } : {})
               },
               headers: { 'x-oai-mcp-form-version': '2' }
            })
            conduitToken = prepared?.conduit_token ?? null
         } catch { conduitToken = null }
         resource = await this._streamOnce('/backend-api/f/conversation', body, {
            ...sentinelHeaders,
            ...(conduitToken ? { 'x-conduit-token': conduitToken } : {})
         }, signal)
      }
      if (resource.response.status < 200 || resource.response.status >= 300) {
         resource.stream.destroy()
         errorForStatus(resource.response.status)
      }
      const state = {
         conversationId: this.conversationId, messages: new Map(),
         activeAssistantId: null, activeAssistant: null, text: '', thinking: '',
         finalMessageId: null, lastMessageId: null, title: null,
         assets: new Map(), streamComplete: false
      }
      let lastDelta = { text: '', thinking: '' }
      const emitDelta = () => {
         if (!onDelta) return
         if (state.text === lastDelta.text && state.thinking === lastDelta.thinking) return
         lastDelta = { text: state.text, thinking: state.thinking }
         try { onDelta({ ...lastDelta }) } catch { /* UI callback tidak boleh membunuh stream */ }
      }
      const onAbort = () => resource.stream.destroy()
      signal?.addEventListener?.('abort', onAbort, { once: true })
      const parser = new ChatgptSseParser()
      const decoder = new TextDecoder()
      let bytes = 0
      try {
         for await (const chunk of resource.stream) {
            bytes += chunk.length
            if (bytes > MAX_STREAM_BYTES) fail('CHATGPT_TOO_LARGE', 'Respons stream ChatGPT terlalu besar.')
            for (const event of parser.push(decoder.decode(chunk, { stream: true }))) {
               processChatgptSseEvent(event, state)
               emitDelta()
            }
         }
         for (const event of parser.push(decoder.decode())) processChatgptSseEvent(event, state)
         for (const event of parser.flush()) processChatgptSseEvent(event, state)
         emitDelta()
      } catch (error) {
         resource.stream.destroy()
         if (signal?.aborted) fail('CHATGPT_ABORTED', 'Permintaan ChatGPT dibatalkan.')
         if (error instanceof ChatgptError) throw error
         fail('CHATGPT_STREAM_ERROR', 'Stream ChatGPT terputus. Coba lagi nanti.')
      } finally {
         signal?.removeEventListener?.('abort', onAbort)
      }
      if (signal?.aborted) fail('CHATGPT_ABORTED', 'Permintaan ChatGPT dibatalkan.')
      const message = (state.finalMessageId && state.messages.get(state.finalMessageId)) ??
         [...state.messages.values()].filter(item => item?.author?.role === 'assistant' &&
            classifyChatgptMessage(item) === 'final').at(-1) ?? null
      const text = textFromParts(message?.content?.parts) || state.text
      if (!text && state.assets.size === 0)
         fail('CHATGPT_EMPTY_RESPONSE', 'ChatGPT selesai tanpa teks/gambar. Coba lagi nanti.')
      this.conversationId = state.conversationId ?? this.conversationId
      this.parentMessageId = message?.id ?? state.lastMessageId ?? this.parentMessageId
      return {
         text,
         thinking: state.thinking || '',
         conversationId: this.conversationId,
         parentMessageId: this.parentMessageId,
         messageId: message?.id ?? null,
         model,
         modelSlug: message?.metadata?.resolved_model_slug ?? message?.metadata?.model_slug ?? null,
         title: state.title,
         images: [...state.assets.values()]
      }
   }

   async uploadFile({ data, name = 'lampiran.bin', mimeType, signal } = {}) {
      await this.ensureAuth()
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data ?? [])
      if (!buffer.length) fail('CHATGPT_BAD_INPUT', 'File lampiran kosong.')
      if (buffer.length > MAX_FILE_BYTES) fail('CHATGPT_TOO_LARGE', 'File lampiran terlalu besar (maks. 32 MB).')
      const type = mimeType ?? chatgptMimeForName(name)
      const size = chatgptImageSize(buffer)
      const metadata = await this._json('/backend-api/files', {
         method: 'POST',
         body: {
            file_name: name, file_size: buffer.length, mime_type: type, use_case: 'multimodal',
            ...(size ? { width: size.width, height: size.height } : {})
         }
      })
      const uploadUrl = metadata?.upload_url
      const fileId = metadata?.file_id
      if (!uploadUrl || !fileId) fail('CHATGPT_UPLOAD', 'Metadata unggah ChatGPT tidak lengkap.')
      let parsed
      try { parsed = new URL(uploadUrl) } catch { fail('CHATGPT_UPLOAD', 'URL unggah ChatGPT tidak valid.') }
      if (parsed.protocol !== 'https:' || !isBlobHost(parsed.hostname))
         fail('CHATGPT_UPLOAD', 'URL unggah ChatGPT ke host tidak dikenal ditolak.')
      let put
      try {
         put = await fetchBuffer(parsed.href, {
            method: 'PUT',
            headers: {
               'content-type': type, 'x-ms-blob-type': 'BlockBlob', 'x-ms-version': '2020-04-08',
               origin: BASE_URL, referer: `${BASE_URL}/`, 'user-agent': this.userAgent
            },
            body: buffer, timeoutMs: Math.max(this.timeoutMs, 120000),
            ...(signal ? { signal } : {}),
            maxBytes: MAX_JSON_BYTES, readErrorBody: true,
            validateRedirect: validateBlobRedirect,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {})
         })
      } catch (error) {
         if (error instanceof ChatgptError) throw error
         fail('CHATGPT_UPLOAD', 'Unggah lampiran ke ChatGPT gagal. Coba lagi nanti.')
      }
      if (put.status < 200 || put.status >= 300)
         fail('CHATGPT_UPLOAD', `Unggah lampiran ke ChatGPT gagal (HTTP ${put.status}).`, put.status)
      const finalized = await this._json(`/backend-api/files/${encodeURIComponent(fileId)}/uploaded`, {
         method: 'POST', body: {}
      })
      return {
         fileId,
         name: finalized?.file_name ?? name,
         mimeType: finalized?.mime_type ?? type,
         sizeBytes: finalized?.size_bytes ?? finalized?.bytes ?? buffer.length,
         width: finalized?.width ?? size?.width ?? null,
         height: finalized?.height ?? size?.height ?? null
      }
   }

   async downloadFile(fileId) {
      await this.ensureAuth()
      const id = String(fileId).replace(/^[a-z-]+:\/\//i, '')
      if (!id || /[^A-Za-z0-9._-]/.test(id)) fail('CHATGPT_BAD_INPUT', 'ID file ChatGPT tidak valid.')
      const data = await this._json(`/backend-api/files/${encodeURIComponent(id)}/download`)
      if (!data?.download_url) fail('CHATGPT_DOWNLOAD', 'Respons download ChatGPT tidak memuat URL file.')
      let parsed
      try { parsed = new URL(data.download_url) } catch { fail('CHATGPT_DOWNLOAD', 'URL download ChatGPT tidak valid.') }
      if (parsed.protocol !== 'https:' || !isBlobHost(parsed.hostname))
         fail('CHATGPT_DOWNLOAD', 'URL download ChatGPT ke host tidak dikenal ditolak.')
      let result
      try {
         result = await fetchBuffer(parsed.href, {
            headers: { 'user-agent': this.userAgent, accept: '*/*' },
            timeoutMs: Math.max(this.timeoutMs, 120000), maxBytes: MAX_FILE_BYTES,
            readErrorBody: true, validateRedirect: validateBlobRedirect,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {})
         })
      } catch (error) {
         if (error instanceof ChatgptError) throw error
         fail('CHATGPT_DOWNLOAD', 'Unduhan file hasil ChatGPT gagal.')
      }
      if (result.status < 200 || result.status >= 300)
         fail('CHATGPT_DOWNLOAD', `Unduhan file hasil ChatGPT gagal (HTTP ${result.status}).`, result.status)
      return {
         fileId: id,
         fileName: data.file_name ?? `${id}.bin`,
         mimeType: data.mime_type ?? result.contentType ?? null,
         data: result.buffer
      }
   }

   async _resolveImages(images) {
      const resolved = []
      for (const image of (images ?? []).slice(0, 4)) {
         if (!image.fileId) continue
         const download = await this.downloadFile(image.fileId)
         resolved.push({ ...image, ...download })
      }
      return resolved
   }

   async generateImage(prompt, options = {}) {
      const result = await this.chat(prompt, {
         ...options, systemHints: options.systemHints ?? ['picture_v2']
      })
      result.images = await this._resolveImages(result.images)
      return result
   }

   async editImage(prompt, image, options = {}) {
      const uploaded = await this.uploadFile(image)
      const result = await this.chat(prompt, {
         ...options, attachments: [uploaded], systemHints: options.systemHints ?? ['picture_v2']
      })
      result.images = await this._resolveImages(result.images)
      return result
   }
}

export const createChatgptSession = options => new ChatgptSession(options)
