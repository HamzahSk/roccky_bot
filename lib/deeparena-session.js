// Per-user DeepArena sessions, encrypted at rest on the user record
// (user.deeparenaSession), following lib/chatgpt-session.js: AES-256-GCM,
// HKDF-SHA256 key from global.sessionSecret, sender bound as AAD, and no
// plaintext fallback when the secret is missing/placeholder/too short.
//
// The encrypted payload is the whole account session:
//   { cookies, email, method, fingerprint, userId?, name?, createdAt }
// `cookies` is kept opaque (whatever shape lib/scrapers/deeparena.js returns:
// cookie string, array of cookie objects, or a plain object map) as long
// as it is JSON-serializable and bounded. The temp-mail address only ever
// lives inside this encrypted payload — never in metadata, jobs, or chat.
// Non-sensitive metadata (method, masked email, timestamps, account-create
// cooldown) lives in user.deeparena so status checks never need to decrypt.
// Callers that mutate a user record must still call db.requestWrite().
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

export const DEEPARENA_SESSION_SECRET_PLACEHOLDER = 'ganti-dengan-string-acak-panjang-minimal-32-karakter'
const MIN_SECRET_LENGTH = 32
const MAX_PAYLOAD_LENGTH = 65536
const RECORD_VERSION = 1
const AAD_PREFIX = 'deeparena-session:v1:'
const HKDF_SALT = 'roccky-bot/deeparena-session/v1'
const HKDF_INFO = 'aes-256-gcm key'
export const DEEPARENA_METHODS = ['temp-mail', 'cookie']

export class DeeparenaSessionError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'DeeparenaSessionError'
      this.code = code
   }
}
const fail = (code, message) => { throw new DeeparenaSessionError(code, message) }

const validSender = sender => {
   if (typeof sender !== 'string' || !sender.trim() || sender.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(sender))
      fail('INVALID_INPUT', 'ID pengguna tidak valid untuk sesi DeepArena.')
   return sender
}

const sessionKey = secretOverride => {
   const secret = secretOverride !== undefined ? secretOverride : globalThis.sessionSecret
   if (typeof secret !== 'string' || secret.trim().length < MIN_SECRET_LENGTH ||
      secret === DEEPARENA_SESSION_SECRET_PLACEHOLDER ||
      /ganti[-_ ]|change[-_ ]?me|placeholder/i.test(secret))
      fail('SESSION_SECRET_MISSING',
         'sessionSecret belum diatur di config.js (string acak minimal 32 karakter), jadi sesi DeepArena tidak bisa disimpan dengan aman. Minta owner mengaturnya lalu coba lagi.')
   return Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, 32))
}

// Cookies stay opaque but must be plain JSON data of bounded size: a cookie
// header string, an array of {name, value, ...} objects (or strings), or a
// plain object map. Anything else is rejected before it can be stored.
const normalizeCookies = cookies => {
   const bad = () => fail('INVALID_COOKIE', 'Cookie DeepArena tidak valid atau kosong.')
   if (typeof cookies === 'string') {
      if (!cookies.trim() || cookies.length > 32768 || /[\u0000-\u001f\u007f]/.test(cookies)) bad()
      return cookies
   }
   if (Array.isArray(cookies)) {
      if (!cookies.length || cookies.length > 200) bad()
      for (const cookie of cookies) {
         if (typeof cookie === 'string') {
            if (!cookie.trim() || /[\u0000-\u001f\u007f]/.test(cookie)) bad()
         } else if (cookie && typeof cookie === 'object' && !Array.isArray(cookie)) {
            if (typeof cookie.name !== 'string' || !cookie.name ||
               typeof cookie.value !== 'string' || !cookie.value ||
               /[\u0000-\u001f\u007f;]/.test(cookie.name + cookie.value)) bad()
         } else bad()
      }
      return JSON.parse(JSON.stringify(cookies))
   }
   if (cookies && typeof cookies === 'object') {
      const entries = Object.entries(cookies)
      if (!entries.length || entries.length > 200) bad()
      for (const [name, value] of entries)
         if (!name || typeof value !== 'string' || !value ||
            /[\u0000-\u001f\u007f;]/.test(name + value)) bad()
      return { ...cookies }
   }
   bad()
}

const cleanText = (value, max = 200) =>
   typeof value === 'string' && value.trim() && value.length <= max &&
      !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null

export const normalizeDeeparenaPayload = payload => {
   if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      fail('INVALID_INPUT', 'Data sesi DeepArena tidak valid.')
   const method = DEEPARENA_METHODS.includes(payload.method) ? payload.method : 'cookie'
   const clean = {
      cookies: normalizeCookies(payload.cookies),
      email: cleanText(payload.email, 254),
      method,
      fingerprint: cleanText(payload.fingerprint, 128),
      userId: cleanText(payload.userId != null ? String(payload.userId) : null, 128),
      name: cleanText(payload.name, 120),
      createdAt: Number.isFinite(payload.createdAt) ? payload.createdAt : Date.now()
   }
   if (JSON.stringify(clean).length > MAX_PAYLOAD_LENGTH)
      fail('INVALID_COOKIE', 'Sesi DeepArena terlalu besar.')
   return clean
}

export const encryptDeeparenaSession = (payload, sender, secretOverride) => {
   const plain = JSON.stringify(normalizeDeeparenaPayload(payload))
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const iv = randomBytes(12)
   const cipher = createCipheriv('aes-256-gcm', sessionKey(secretOverride), iv)
   cipher.setAAD(aad)
   const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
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

export const decryptDeeparenaSession = (record, sender, secretOverride) => {
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const key = sessionKey(secretOverride)
   const iv = record && typeof record === 'object' && record.v === RECORD_VERSION
      ? decodeField(record.iv, 12) : null
   const tag = iv ? decodeField(record.tag, 16) : null
   const data = tag ? decodeField(record.data) : null
   if (!data || data.length > MAX_PAYLOAD_LENGTH)
      fail('SESSION_CORRUPT', 'Sesi DeepArena tersimpan tidak dapat dibaca. Silakan login ulang.')
   let plain
   try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(aad)
      decipher.setAuthTag(tag)
      plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
   } catch {
      fail('SESSION_CORRUPT', 'Sesi DeepArena tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
   try { return normalizeDeeparenaPayload(JSON.parse(plain)) } catch {
      fail('SESSION_CORRUPT', 'Sesi DeepArena tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
}

const asUser = user => {
   if (!user || typeof user !== 'object' || Array.isArray(user))
      fail('INVALID_INPUT', 'Data pengguna tidak valid untuk sesi DeepArena.')
   return user
}

// a***@domain — cukup untuk mengenali akun sendiri, tidak membocorkan
// alamat temp-mail utuh di metadata plaintext / chat grup.
export const maskEmail = email => {
   const text = typeof email === 'string' ? email.trim() : ''
   const at = text.lastIndexOf('@')
   if (at < 1 || at === text.length - 1) return null
   return `${text[0]}***@${text.slice(at + 1)}`
}

// Preflight for login flows: fail before any external account work (and
// before the create-account cooldown is burned) when storage is impossible.
export const assertDeeparenaSessionSecret = secretOverride => { sessionKey(secretOverride); return true }

// Encrypts first, so a bad payload or missing secret leaves any existing
// session untouched. Also refreshes the non-sensitive metadata.
// Caller must db.requestWrite().
export const setDeeparenaSession = (user, sender, payload, secretOverride) => {
   const clean = normalizeDeeparenaPayload(payload)
   const record = encryptDeeparenaSession(clean, sender, secretOverride)
   const target = asUser(user)
   target.deeparenaSession = record
   const previous = deeparenaState(target)
   target.deeparena = {
      ...previous,
      method: clean.method,
      maskedEmail: maskEmail(clean.email),
      createdAt: clean.createdAt,
      lastUsedAt: Date.now()
   }
   return { loggedIn: true, since: record.createdAt, method: clean.method, maskedEmail: target.deeparena.maskedEmail }
}

// Full decrypted payload, or null when the user has no stored session.
// A stored but unreadable session throws instead of pretending logged out.
export const getDeeparenaSession = (user, sender, secretOverride) => {
   const record = user && typeof user === 'object' ? user.deeparenaSession : null
   if (!record) return null
   return decryptDeeparenaSession(record, sender, secretOverride)
}

// Removes the encrypted record + metadata (incl. cooldown bookkeeping is
// kept by the caller when needed — see plugin recreate flow).
export const clearDeeparenaSession = user => {
   if (!user || typeof user !== 'object') return false
   const had = Boolean(user.deeparenaSession || user.deeparena)
   delete user.deeparenaSession
   delete user.deeparena
   return had
}

export const deeparenaSessionStatus = user => {
   const record = user && typeof user === 'object' ? user.deeparenaSession : null
   const loggedIn = Boolean(record && typeof record === 'object' &&
      record.v === RECORD_VERSION &&
      typeof record.iv === 'string' && typeof record.tag === 'string' &&
      typeof record.data === 'string')
   const state = deeparenaState(user)
   return {
      loggedIn,
      since: loggedIn && Number.isFinite(record.createdAt) ? record.createdAt : null,
      method: loggedIn ? state.method : null,
      maskedEmail: loggedIn ? state.maskedEmail : null
   }
}

// Non-sensitive per-user metadata, normalized on read.
// lastSuccessCreateAt anchors the 1x/hour temp-mail creation cooldown and
// is set ONLY after an account is really created/logged in, so a failed
// attempt (rejected domain, OTP never arrives, provider down) never locks
// the user out; lastAttemptAt is a short anti-spam anchor between tries.
// Both survive logout/recreate. The legacy lastCreateAt field (stamped
// before external work, failures included) is deliberately dropped here:
// ignoring it frees users locked by an old failed attempt.
export const deeparenaState = user => {
   const raw = user && typeof user === 'object' && user.deeparena && typeof user.deeparena === 'object'
      ? user.deeparena : {}
   return {
      method: DEEPARENA_METHODS.includes(raw.method) ? raw.method : null,
      maskedEmail: typeof raw.maskedEmail === 'string' && raw.maskedEmail ? raw.maskedEmail : null,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : null,
      lastUsedAt: Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : null,
      lastSuccessCreateAt: Number.isFinite(raw.lastSuccessCreateAt) ? raw.lastSuccessCreateAt : null,
      lastAttemptAt: Number.isFinite(raw.lastAttemptAt) ? raw.lastAttemptAt : null
   }
}

export const setDeeparenaState = (user, patch) => {
   const next = { ...deeparenaState(user), ...patch }
   asUser(user).deeparena = next
   return next
}
