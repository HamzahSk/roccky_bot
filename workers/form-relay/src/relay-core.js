// Logika murni relay form aiRich — dipakai Worker (WebCrypto) dan
// dites offline di Node. Token diterbitkan bot: v1.<payload>.<hmac>,
// payload { v, exp, nonce, sub }. Worker hanya memverifikasi HMAC +
// expiry; identitas dan sekali-pakai diputuskan bot.
export const MAX_MESSAGE_BYTES = 16 * 1024

const encoder = new TextEncoder()
const b64urlToBytes = value => {
   const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
   const padded = base64 + '='.repeat((4 - base64.length % 4) % 4)
   const binary = atob(padded)
   return Uint8Array.from(binary, char => char.charCodeAt(0))
}

export const timingSafeEqualBytes = (a, b) => {
   if (a.length !== b.length) return false
   let diff = 0
   for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
   return diff === 0
}

export const verifyFormToken = async (token, secret, now = Date.now()) => {
   const parts = typeof token === 'string' ? token.split('.') : []
   if (parts.length !== 3 || parts[0] !== 'v1' || !secret) return { ok: false, reason: 'token tidak valid' }
   const key = await crypto.subtle.importKey(
      'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
   const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`form-token:${parts[1]}`)))
   let given
   try { given = b64urlToBytes(parts[2]) } catch { return { ok: false, reason: 'token tidak valid' } }
   if (!timingSafeEqualBytes(given, expected)) return { ok: false, reason: 'token tidak valid' }
   let payload
   try { payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1]))) } catch {
      return { ok: false, reason: 'token tidak valid' }
   }
   if (payload?.v !== 1 || typeof payload.nonce !== 'string' || !Number.isFinite(payload.exp))
      return { ok: false, reason: 'token tidak valid' }
   if (payload.exp <= now) return { ok: false, reason: 'token kedaluwarsa, minta form baru dengan .daftar' }
   return { ok: true, payload }
}

export const parseRelayMessage = raw => {
   const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw)
   if (encoder.encode(text).length > MAX_MESSAGE_BYTES) return null
   try {
      const message = JSON.parse(text)
      return message && typeof message === 'object' && !Array.isArray(message) ? message : null
   } catch { return null }
}

export const isValidSubmitData = data =>
   Boolean(data && typeof data === 'object' && !Array.isArray(data)
      && Object.keys(data).length <= 10
      && Object.values(data).every(value => typeof value === 'string' && value.length <= 500))
