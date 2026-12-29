// Per-user ChatGPT cookie sessions, encrypted at rest on the user record
// (user.chatgptSession), following lib/pintarnya-session.js: AES-256-GCM,
// HKDF-SHA256 key from global.sessionSecret, sender bound as AAD, and no
// plaintext fallback when the secret is missing/placeholder/too short.
// The encrypted payload is the cookie jar (JSON array); non-sensitive
// metadata (model, conversation ids, auto mode, timestamps) lives in
// user.chatgpt so status checks never need to decrypt. Cookie values are
// never echoed in errors or status output. Callers that mutate a user
// record must still call db.requestWrite() themselves.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

export const CHATGPT_SESSION_SECRET_PLACEHOLDER = 'ganti-dengan-string-acak-panjang-minimal-32-karakter'
const MIN_SECRET_LENGTH = 32
const MAX_PAYLOAD_LENGTH = 65536
const RECORD_VERSION = 1
const AAD_PREFIX = 'chatgpt-session:v1:'
const HKDF_SALT = 'roccky-bot/chatgpt-session/v1'
const HKDF_INFO = 'aes-256-gcm key'

export class ChatgptSessionError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'ChatgptSessionError'
      this.code = code
   }
}
const fail = (code, message) => { throw new ChatgptSessionError(code, message) }

const validSender = sender => {
   if (typeof sender !== 'string' || !sender.trim() || sender.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(sender))
      fail('INVALID_INPUT', 'ID pengguna tidak valid untuk sesi ChatGPT.')
   return sender
}

const sessionKey = secretOverride => {
   const secret = secretOverride !== undefined ? secretOverride : globalThis.sessionSecret
   if (typeof secret !== 'string' || secret.trim().length < MIN_SECRET_LENGTH ||
      secret === CHATGPT_SESSION_SECRET_PLACEHOLDER ||
      /ganti[-_ ]|change[-_ ]?me|placeholder/i.test(secret))
      fail('SESSION_SECRET_MISSING',
         'sessionSecret belum diatur di config.js (string acak minimal 32 karakter), jadi sesi ChatGPT tidak bisa disimpan dengan aman. Minta owner mengaturnya lalu coba lagi.')
   return Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, 32))
}

const normalizeCookies = cookies => {
   if (!Array.isArray(cookies) || !cookies.length || cookies.length > 200)
      fail('INVALID_COOKIE', 'Cookie ChatGPT tidak valid atau kosong.')
   const clean = cookies.map(cookie => {
      if (!cookie || typeof cookie !== 'object' ||
         typeof cookie.name !== 'string' || !cookie.name ||
         typeof cookie.value !== 'string' || !cookie.value ||
         /[\u0000-\u001f\u007f;]/.test(cookie.name + cookie.value))
         fail('INVALID_COOKIE', 'Cookie ChatGPT tidak valid atau kosong.')
      return {
         name: cookie.name,
         value: cookie.value,
         domain: typeof cookie.domain === 'string' ? cookie.domain : 'chatgpt.com',
         includeSubdomains: cookie.includeSubdomains !== false,
         path: typeof cookie.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/',
         secure: cookie.secure !== false,
         expires: Number.isFinite(cookie.expires) ? cookie.expires : 0,
         httpOnly: Boolean(cookie.httpOnly)
      }
   })
   if (JSON.stringify(clean).length > MAX_PAYLOAD_LENGTH)
      fail('INVALID_COOKIE', 'Cookie ChatGPT terlalu besar.')
   return clean
}

export const encryptChatgptSession = (cookies, sender, secretOverride) => {
   const payload = JSON.stringify(normalizeCookies(cookies))
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const iv = randomBytes(12)
   const cipher = createCipheriv('aes-256-gcm', sessionKey(secretOverride), iv)
   cipher.setAAD(aad)
   const data = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
   return {
      v: RECORD_VERSION,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
      createdAt: Date.now()
   }
}

const decodeField = (value, expectedLength) => {
   if (typeof value !== 'string' || !value || value.length > MAX_PAYLOAD_LENGTH * 2) return null
   const buffer = Buffer.from(value, 'base64')
   if (expectedLength !== undefined && buffer.length !== expectedLength) return null
   return buffer.length ? buffer : null
}

export const decryptChatgptSession = (record, sender, secretOverride) => {
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const key = sessionKey(secretOverride)
   const iv = record && typeof record === 'object' && record.v === RECORD_VERSION
      ? decodeField(record.iv, 12) : null
   const tag = iv ? decodeField(record.tag, 16) : null
   const data = tag ? decodeField(record.data) : null
   if (!data || data.length > MAX_PAYLOAD_LENGTH)
      fail('SESSION_CORRUPT', 'Sesi ChatGPT tersimpan tidak dapat dibaca. Silakan login ulang.')
   let plain
   try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(aad)
      decipher.setAuthTag(tag)
      plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
   } catch {
      fail('SESSION_CORRUPT', 'Sesi ChatGPT tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
   try { return normalizeCookies(JSON.parse(plain)) } catch {
      fail('SESSION_CORRUPT', 'Sesi ChatGPT tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
}

const asUser = user => {
   if (!user || typeof user !== 'object' || Array.isArray(user))
      fail('INVALID_INPUT', 'Data pengguna tidak valid untuk sesi ChatGPT.')
   return user
}

// Encrypts first, so a bad cookie or missing secret leaves any existing
// session untouched. Caller must db.requestWrite().
export const setChatgptSession = (user, sender, cookies, secretOverride) => {
   const record = encryptChatgptSession(cookies, sender, secretOverride)
   asUser(user).chatgptSession = record
   return { loggedIn: true, since: record.createdAt }
}

// Cookie jar array, or null when the user has no stored session. A stored
// but unreadable session throws instead of pretending to be logged out.
export const getChatgptSession = (user, sender, secretOverride) => {
   const record = user && typeof user === 'object' ? user.chatgptSession : null
   if (!record) return null
   return decryptChatgptSession(record, sender, secretOverride)
}

// Removes cookie record + metadata (model/conversation/auto mode).
export const clearChatgptSession = user => {
   if (!user || typeof user !== 'object') return false
   const had = Boolean(user.chatgptSession || user.chatgpt)
   delete user.chatgptSession
   delete user.chatgpt
   return had
}

export const chatgptSessionStatus = user => {
   const record = user && typeof user === 'object' ? user.chatgptSession : null
   const loggedIn = Boolean(record && typeof record === 'object' &&
      record.v === RECORD_VERSION &&
      typeof record.iv === 'string' && typeof record.tag === 'string' &&
      typeof record.data === 'string')
   return { loggedIn, since: loggedIn && Number.isFinite(record.createdAt) ? record.createdAt : null }
}

// Non-sensitive per-user metadata, normalized on read.
export const chatgptState = user => {
   const raw = user && typeof user === 'object' && user.chatgpt && typeof user.chatgpt === 'object'
      ? user.chatgpt : {}
   return {
      model: typeof raw.model === 'string' && raw.model ? raw.model : 'auto',
      conversationId: typeof raw.conversationId === 'string' && raw.conversationId ? raw.conversationId : null,
      parentMessageId: typeof raw.parentMessageId === 'string' && raw.parentMessageId ? raw.parentMessageId : null,
      lastUsedAt: Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : null,
      // Migrasi: field lama mode balas otomatis dibaca sekali lalu ditulis
      // ulang sebagai autoReply oleh setChatgptState.
      autoReply: (() => { const legacy = raw.autoReply || raw.chatbot; return legacy && typeof legacy.chatJid === 'string' && legacy.chatJid
         ? { chatJid: legacy.chatJid, enabledAt: Number.isFinite(legacy.enabledAt) ? legacy.enabledAt : null } : null })()
   }
}

export const setChatgptState = (user, patch) => {
   const next = { ...chatgptState(user), ...patch }
   asUser(user).chatgpt = next
   return next
}
