// Per-user Duolingo cookie sessions, encrypted at rest on the user record
// (user.duolingoSession). A user pastes their own Duolingo Cookie header
// in chat; the plugin stores it through setDuolingoSession and later hands
// the decrypted string to lib/scrapers/duolingo-v2.js.
//
// Encryption: AES-256-GCM (node:crypto) with a random 12-byte IV per record.
// The key is HKDF-SHA256 over global.sessionSecret (config.js, owner-only,
// never chat-settable) with a fixed application salt/info, so the same
// secret always derives the same key and changing the secret makes stored
// sessions unreadable (users log in again). The sender id is bound as GCM
// additional authenticated data, so a record copied onto another user's
// record will not decrypt. There is NO plaintext fallback: a missing,
// placeholder, or too-short secret refuses to store or read a session.
//
// The cookie value is never echoed in errors or status output. Callers that
// mutate a user record must still call db.requestWrite() themselves.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

// Must match the placeholder in config.js.example.
export const DUOLINGO_SESSION_SECRET_PLACEHOLDER = 'ganti-dengan-string-acak-panjang-minimal-32-karakter'
const MIN_SECRET_LENGTH = 32
const MAX_COOKIE_LENGTH = 16384
const MIN_TOKEN_LENGTH = 16
const RECORD_VERSION = 1
const AAD_PREFIX = 'duolingo-session:v1:'
const HKDF_SALT = 'roccky-bot/duolingo-session/v1'
const HKDF_INFO = 'aes-256-gcm key'

export class DuolingoSessionError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'DuolingoSessionError'
      this.code = code
   }
}
const fail = (code, message) => { throw new DuolingoSessionError(code, message) }
const invalidCookie = () => fail('INVALID_COOKIE',
   'Format cookie Duolingo tidak valid. Kirim header Cookie lengkap dari duolingo.com yang memuat jwt_token (nama=nilai; nama2=nilai2).')

// Accepts either a full Cookie header value ("name=value; name2=value2",
// with an optional leading "Cookie:" prefix, as copied from devtools), a
// bare JWT, or a "Bearer <jwt>" (legacy plaintext sessions stored that
// shape). Parsing is deliberately as tolerant as the scraper's
// parseDuolingoCookie: real browser cookies carry extra pairs whose
// values contain spaces/JSON (e.g. g_state={"i_l": 0}) or stray segments,
// and verifyDuolingoCookie accepted those — rejecting the whole cookie
// here made login/migration fail with INVALID_COOKIE after a successful
// verify (live bug 2026-12-27: status showed logged in, dashboard then
// errored on the legacy session). Malformed pairs are dropped; only a
// valid jwt_token pair is required. Newlines/tabs from a paste become
// pair separators, other control characters and inputs over 16384
// characters are rejected. Returns the normalized string; never echoes
// the input.
const JWT_SHAPE = /^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$/
export const validateDuolingoCookie = input => {
   if (typeof input !== 'string') invalidCookie()
   const raw = input.replace(/^\s*cookie\s*:\s*/i, '')
      .replace(/[\r\n\t]+/g, ';').trim()
   if (!raw || raw.length > MAX_COOKIE_LENGTH || /[\u0000-\u001f\u007f]/.test(raw)) invalidCookie()
   const bearer = /^Bearer\s+(\S+)$/i.exec(raw)
   const bare = bearer ? bearer[1] : raw
   if (JWT_SHAPE.test(bare)) {
      // Bare JWT diterima dan disimpan sebagai pasangan jwt_token.
      if (bare.length < MIN_TOKEN_LENGTH) invalidCookie()
      return `jwt_token=${bare}`
   }
   const pairs = new Map()
   for (const segment of raw.split(';')) {
      const part = segment.trim()
      if (!part) continue // tolerate leading/trailing/doubled ';'
      const eq = part.indexOf('=')
      if (eq <= 0) continue // segmen rusak dibuang, bukan menggagalkan semua
      const name = part.slice(0, eq).trim()
      const value = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) || !value || /[\s;]/.test(value))
         continue
      pairs.set(name, value)
   }
   const jwt = pairs.get('jwt_token')
   if (!jwt || !JWT_SHAPE.test(jwt)) invalidCookie()
   return [...pairs].map(([name, value]) => `${name}=${value}`).join('; ')
}

const validSender = sender => {
   if (typeof sender !== 'string' || !sender.trim() || sender.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(sender))
      fail('INVALID_INPUT', 'ID pengguna tidak valid untuk sesi Duolingo.')
   return sender
}

// secretOverride exists for tests; production reads global.sessionSecret.
// The secret itself is never included in the error.
const sessionKey = secretOverride => {
   const secret = secretOverride !== undefined ? secretOverride : globalThis.sessionSecret
   if (typeof secret !== 'string' || secret.trim().length < MIN_SECRET_LENGTH ||
      secret === DUOLINGO_SESSION_SECRET_PLACEHOLDER ||
      /ganti[-_ ]|change[-_ ]?me|placeholder/i.test(secret))
      fail('SESSION_SECRET_MISSING',
         'sessionSecret belum diatur di config.js (string acak minimal 32 karakter), jadi sesi Duolingo tidak bisa disimpan dengan aman. Minta owner mengaturnya lalu coba lagi.')
   return Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, 32))
}

// Preflight for the plugin: refuse login before any external verify call
// when the secret is unusable. Throws DuolingoSessionError.
export const assertDuolingoSessionSecret = secretOverride => { sessionKey(secretOverride) }

// Returns the record to store: { v, iv, tag, data, createdAt } with base64
// iv/tag/data. The cookie is validated/normalized before encryption.
export const encryptDuolingoSession = (cookie, sender, secretOverride) => {
   const normalized = validateDuolingoCookie(cookie)
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const iv = randomBytes(12)
   const cipher = createCipheriv('aes-256-gcm', sessionKey(secretOverride), iv)
   cipher.setAAD(aad)
   const data = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()])
   return {
      v: RECORD_VERSION,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
      createdAt: Date.now()
   }
}

const decodeField = (value, expectedLength) => {
   if (typeof value !== 'string' || !value || value.length > MAX_COOKIE_LENGTH * 2) return null
   const buffer = Buffer.from(value, 'base64')
   if (expectedLength !== undefined && buffer.length !== expectedLength) return null
   return buffer.length ? buffer : null
}

// Throws DuolingoSessionError: SESSION_SECRET_MISSING when the secret is
// unusable, SESSION_CORRUPT when the record is malformed, tampered with,
// bound to another sender, or encrypted under a different secret (the three
// are indistinguishable by design). Never echoes cookie or ciphertext.
export const decryptDuolingoSession = (record, sender, secretOverride) => {
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const key = sessionKey(secretOverride)
   const iv = record && typeof record === 'object' && record.v === RECORD_VERSION
      ? decodeField(record.iv, 12) : null
   const tag = iv ? decodeField(record.tag, 16) : null
   const data = tag ? decodeField(record.data) : null
   if (!data || data.length > MAX_COOKIE_LENGTH)
      fail('SESSION_CORRUPT', 'Sesi Duolingo tersimpan tidak dapat dibaca. Silakan login ulang.')
   let plain
   try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(aad)
      decipher.setAuthTag(tag)
      plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
   } catch {
      fail('SESSION_CORRUPT', 'Sesi Duolingo tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
   try { return validateDuolingoCookie(plain) } catch {
      fail('SESSION_CORRUPT', 'Sesi Duolingo tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
}

const asUser = user => {
   if (!user || typeof user !== 'object' || Array.isArray(user))
      fail('INVALID_INPUT', 'Data pengguna tidak valid untuk sesi Duolingo.')
   return user
}

// Validates + encrypts first, so a bad cookie or missing secret leaves any
// existing session untouched. Returns { loggedIn, since } (no cookie).
// Caller must db.requestWrite() after mutating the record.
export const setDuolingoSession = (user, sender, cookie, secretOverride) => {
   const record = encryptDuolingoSession(cookie, sender, secretOverride)
   asUser(user).duolingoSession = record
   return { loggedIn: true, since: record.createdAt }
}

// Cookie string, or null when the user has no stored session. A stored but
// unreadable session (corrupt / wrong sender / secret changed or missing)
// throws DuolingoSessionError instead of silently pretending to be logged
// out, so the plugin can tell the user to log in again.
export const getDuolingoSession = (user, sender, secretOverride) => {
   const record = user && typeof user === 'object' ? user.duolingoSession : null
   if (!record) return null
   return decryptDuolingoSession(record, sender, secretOverride)
}

// True when a stored session was removed. Caller must db.requestWrite().
export const clearDuolingoSession = user => {
   if (!user || typeof user !== 'object' || !user.duolingoSession) return false
   delete user.duolingoSession
   return true
}

// Presence only, without decrypting: { loggedIn, since } where since is the
// stored createdAt (ms epoch) or null. Never exposes cookie or cookie names;
// an expired/corrupt session still reports loggedIn until it is used.
export const duolingoSessionStatus = user => {
   const record = user && typeof user === 'object' ? user.duolingoSession : null
   const loggedIn = Boolean(record && typeof record === 'object' &&
      record.v === RECORD_VERSION &&
      typeof record.iv === 'string' && typeof record.tag === 'string' &&
      typeof record.data === 'string')
   return { loggedIn, since: loggedIn && Number.isFinite(record.createdAt) ? record.createdAt : null }
}
