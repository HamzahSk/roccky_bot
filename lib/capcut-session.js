// Per-user CapCut sessions, encrypted at rest on the user record
// (user.capcutSession), following lib/chatgpt-session.js: AES-256-GCM,
// HKDF-SHA256 key from global.sessionSecret, sender bound as AAD, and no
// plaintext fallback when the secret is missing/placeholder/too short.
//
// The encrypted payload is the whole account session:
//   { cookies, email, password?, method, workspaceId, spaceId,
//     userId?, name?, createdAt }
// `cookies` is kept opaque (whatever shape lib/scrapers/capcut.js returns:
// cookie string, array of cookie objects, or a plain object map) as long
// as it is JSON-serializable and bounded. The temp-mail password only ever
// lives inside this encrypted payload — never in metadata, jobs, or chat.
// Non-sensitive metadata (method, masked email, timestamps, account-create
// cooldown) lives in user.capcut so status checks never need to decrypt.
// Callers that mutate a user record must still call db.requestWrite().
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomInt } from 'node:crypto'

export const CAPCUT_SESSION_SECRET_PLACEHOLDER = 'ganti-dengan-string-acak-panjang-minimal-32-karakter'
const MIN_SECRET_LENGTH = 32
const MAX_PAYLOAD_LENGTH = 65536
const RECORD_VERSION = 1
const AAD_PREFIX = 'capcut-session:v1:'
const HKDF_SALT = 'roccky-bot/capcut-session/v1'
const HKDF_INFO = 'aes-256-gcm key'
export const CAPCUT_METHODS = ['temp-mail', 'cookie']

export class CapcutSessionError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'CapcutSessionError'
      this.code = code
   }
}
const fail = (code, message) => { throw new CapcutSessionError(code, message) }

const validSender = sender => {
   if (typeof sender !== 'string' || !sender.trim() || sender.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(sender))
      fail('INVALID_INPUT', 'ID pengguna tidak valid untuk sesi CapCut.')
   return sender
}

const sessionKey = secretOverride => {
   const secret = secretOverride !== undefined ? secretOverride : globalThis.sessionSecret
   if (typeof secret !== 'string' || secret.trim().length < MIN_SECRET_LENGTH ||
      secret === CAPCUT_SESSION_SECRET_PLACEHOLDER ||
      /ganti[-_ ]|change[-_ ]?me|placeholder/i.test(secret))
      fail('SESSION_SECRET_MISSING',
         'sessionSecret belum diatur di config.js (string acak minimal 32 karakter), jadi sesi CapCut tidak bisa disimpan dengan aman. Minta owner mengaturnya lalu coba lagi.')
   return Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, 32))
}

// Cookies stay opaque but must be plain JSON data of bounded size: a cookie
// header string, an array of {name, value, ...} objects (or strings), or a
// plain object map. Anything else is rejected before it can be stored.
const normalizeCookies = cookies => {
   const bad = () => fail('INVALID_COOKIE', 'Cookie CapCut tidak valid atau kosong.')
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

export const normalizeCapcutPayload = payload => {
   if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      fail('INVALID_INPUT', 'Data sesi CapCut tidak valid.')
   const method = CAPCUT_METHODS.includes(payload.method) ? payload.method : 'cookie'
   const clean = {
      cookies: normalizeCookies(payload.cookies),
      email: cleanText(payload.email, 254),
      method,
      workspaceId: cleanText(payload.workspaceId, 128),
      spaceId: cleanText(payload.spaceId, 128),
      userId: cleanText(payload.userId != null ? String(payload.userId) : null, 128),
      name: cleanText(payload.name, 120),
      createdAt: Number.isFinite(payload.createdAt) ? payload.createdAt : Date.now()
   }
   // Password hanya untuk akun temp-mail buatan bot; akun cookie sendiri
   // tidak pernah menyimpan password.
   if (method === 'temp-mail' && typeof payload.password === 'string' &&
      payload.password.length >= 6 && payload.password.length <= 64 &&
      !/[\u0000-\u001f\u007f]/.test(payload.password))
      clean.password = payload.password
   if (JSON.stringify(clean).length > MAX_PAYLOAD_LENGTH)
      fail('INVALID_COOKIE', 'Sesi CapCut terlalu besar.')
   return clean
}

export const encryptCapcutSession = (payload, sender, secretOverride) => {
   const plain = JSON.stringify(normalizeCapcutPayload(payload))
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

export const decryptCapcutSession = (record, sender, secretOverride) => {
   const aad = Buffer.from(AAD_PREFIX + validSender(sender), 'utf8')
   const key = sessionKey(secretOverride)
   const iv = record && typeof record === 'object' && record.v === RECORD_VERSION
      ? decodeField(record.iv, 12) : null
   const tag = iv ? decodeField(record.tag, 16) : null
   const data = tag ? decodeField(record.data) : null
   if (!data || data.length > MAX_PAYLOAD_LENGTH)
      fail('SESSION_CORRUPT', 'Sesi CapCut tersimpan tidak dapat dibaca. Silakan login ulang.')
   let plain
   try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(aad)
      decipher.setAuthTag(tag)
      plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
   } catch {
      fail('SESSION_CORRUPT', 'Sesi CapCut tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
   try { return normalizeCapcutPayload(JSON.parse(plain)) } catch {
      fail('SESSION_CORRUPT', 'Sesi CapCut tersimpan tidak dapat dibaca. Silakan login ulang.')
   }
}

const asUser = user => {
   if (!user || typeof user !== 'object' || Array.isArray(user))
      fail('INVALID_INPUT', 'Data pengguna tidak valid untuk sesi CapCut.')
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
export const assertCapcutSessionSecret = secretOverride => { sessionKey(secretOverride); return true }

// Encrypts first, so a bad payload or missing secret leaves any existing
// session untouched. Also refreshes the non-sensitive metadata.
// Caller must db.requestWrite().
export const setCapcutSession = (user, sender, payload, secretOverride) => {
   const clean = normalizeCapcutPayload(payload)
   const record = encryptCapcutSession(clean, sender, secretOverride)
   const target = asUser(user)
   target.capcutSession = record
   const previous = capcutState(target)
   target.capcut = {
      ...previous,
      method: clean.method,
      maskedEmail: maskEmail(clean.email),
      createdAt: clean.createdAt,
      lastUsedAt: Date.now()
   }
   return { loggedIn: true, since: record.createdAt, method: clean.method, maskedEmail: target.capcut.maskedEmail }
}

// Full decrypted payload, or null when the user has no stored session.
// A stored but unreadable session throws instead of pretending logged out.
export const getCapcutSession = (user, sender, secretOverride) => {
   const record = user && typeof user === 'object' ? user.capcutSession : null
   if (!record) return null
   return decryptCapcutSession(record, sender, secretOverride)
}

// Removes the encrypted record + metadata (incl. cooldown bookkeeping is
// kept by the caller when needed — see plugin recreate flow).
export const clearCapcutSession = user => {
   if (!user || typeof user !== 'object') return false
   const had = Boolean(user.capcutSession || user.capcut)
   delete user.capcutSession
   delete user.capcut
   return had
}

export const capcutSessionStatus = user => {
   const record = user && typeof user === 'object' ? user.capcutSession : null
   const loggedIn = Boolean(record && typeof record === 'object' &&
      record.v === RECORD_VERSION &&
      typeof record.iv === 'string' && typeof record.tag === 'string' &&
      typeof record.data === 'string')
   const state = capcutState(user)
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
export const capcutState = user => {
   const raw = user && typeof user === 'object' && user.capcut && typeof user.capcut === 'object'
      ? user.capcut : {}
   return {
      method: CAPCUT_METHODS.includes(raw.method) ? raw.method : null,
      maskedEmail: typeof raw.maskedEmail === 'string' && raw.maskedEmail ? raw.maskedEmail : null,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : null,
      lastUsedAt: Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : null,
      lastSuccessCreateAt: Number.isFinite(raw.lastSuccessCreateAt) ? raw.lastSuccessCreateAt : null,
      lastAttemptAt: Number.isFinite(raw.lastAttemptAt) ? raw.lastAttemptAt : null
   }
}

export const setCapcutState = (user, patch) => {
   const next = { ...capcutState(user), ...patch }
   asUser(user).capcut = next
   return next
}

// Strong temp-mail account password within CapCut's 6–20 char rule:
// 16 chars, guaranteed upper/lower/digit, alphanumeric only (symbols are
// rejected by some CapCut register forms). Only ever stored encrypted.
export const generateCapcutPassword = () => {
   const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
   const lower = 'abcdefghijkmnpqrstuvwxyz'
   const digits = '23456789'
   const all = upper + lower + digits
   const pick = set => set[randomInt(set.length)]
   const chars = [pick(upper), pick(lower), pick(digits), pick(digits)]
   while (chars.length < 16) chars.push(pick(all))
   for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1)
      ;[chars[i], chars[j]] = [chars[j], chars[i]]
   }
   return chars.join('')
}

// Plausible adult birthday (age 21–40) as YYYY-MM-DD for CapCut register.
export const randomAdultBirthday = (now = Date.now()) => {
   const age = 21 + randomInt(20)
   const year = new Date(now).getUTCFullYear() - age
   const month = 1 + randomInt(12)
   const day = 1 + randomInt(28)
   return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
