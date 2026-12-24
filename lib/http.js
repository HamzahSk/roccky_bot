import { isIP } from 'node:net'
import { Transform, Readable } from 'node:stream'
import { positiveInt } from './runtime.js'

export const downloadLimit = () => positiveInt(global.maxDownloadBytes, 32 * 1024 * 1024)
export const byteLimit = (max = downloadLimit()) => {
   let bytes = 0
   return new Transform({ transform(chunk, _encoding, callback) {
      bytes += chunk.length
      callback(bytes > max ? Object.assign(new Error('Download exceeds configured limit'), { code: 'DOWNLOAD_LIMIT' }) : null, chunk)
   } })
}

const privateIpv4 = address => {
   const [a, b, c] = address.split('.').map(Number)
   return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113)
}
const privateIpv6 = address => {
   const host = address.toLowerCase().replace(/^\[|\]$/g, '')
   if (host.startsWith('::ffff:')) {
      const mapped = host.slice(7)
      if (isIP(mapped) === 4) return privateIpv4(mapped)
      const parts = mapped.split(':')
      if (parts.length === 2 && parts.every(part => /^[0-9a-f]{1,4}$/.test(part))) {
         const value = parts.map(part => parseInt(part, 16))
         return privateIpv4(`${value[0] >> 8}.${value[0] & 255}.${value[1] >> 8}.${value[1] & 255}`)
      }
      return privateIpv4(parts.join(':'))
   }
   if (host === '::' || host === '::1' || host.startsWith('::') || /^(fc|fd|fe[89ab])/i.test(host)) return true
   return /^(2001:(db8|0):|2002:|3fff:|ff)/i.test(host) || !/^[23][0-9a-f]{3}:/i.test(host)
}
const isPrivateHost = hostname => {
   const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
   if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home)$/.test(host) || host === 'metadata' || host === 'instance-data') return true
   const type = isIP(host)
   if (type === 4) return privateIpv4(host)
   if (type === 6) return privateIpv6(host)
   return !host.includes('.') || host.includes('%')
}
// Rejects private, local and credentialed addresses before any provider-supplied URL is used.
// Note: this validates the hostname string only; it does not resolve DNS, so a
// public hostname that resolves to a private address (DNS rebinding) is not
// caught here. Signed URLs are fine: credentials in the query string are
// allowed, only userinfo (https://user:pass@host) is rejected.
export const publicUrl = (value, { allowPrivate = false, maxLength = 2048 } = {}) => {
   if (typeof value !== 'string' && !(value instanceof URL)) throw new TypeError('URL harus diawali http:// atau https://.')
   const raw = String(value).trim()
   if (!raw || raw.length > maxLength) throw new TypeError(`URL tidak valid atau terlalu panjang (maks. ${maxLength} karakter).`)
   let url
   try { url = new URL(raw) } catch { throw new TypeError('URL harus diawali http:// atau https://.') }
   if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new TypeError('Gunakan URL HTTP/HTTPS publik tanpa kredensial.')
   if (!allowPrivate && isPrivateHost(url.hostname)) throw new TypeError('URL pribadi/lokal tidak diizinkan; gunakan URL publik.')
   return url
}

// Transport URL cap. Provider/CDN media URLs are routinely validated by
// scrapers with publicUrl(value, { maxLength: 8192 }) before being handed to
// fetchBuffer, so the transport default must not be stricter than that or
// legitimate signed URLs would break. Callers may tighten it per request
// with maxUrlLength.
export const MAX_URL_LENGTH = 8192
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]
// Bodies that can safely be sent again when a redirect preserves them.
// Streams (including form-data package bodies) are consumed by the first
// request, so a body-preserving redirect for them fails closed instead of
// resending a drained stream.
const replayableBody = body => body == null || typeof body === 'string' ||
   body instanceof URLSearchParams || body instanceof ArrayBuffer || ArrayBuffer.isView(body) ||
   (typeof Blob !== 'undefined' && body instanceof Blob) ||
   (typeof FormData !== 'undefined' && body instanceof FormData)

// Bounded HTTP transport. Every URL — the initial one and each redirect hop —
// must be a public http(s) URL without userinfo (see publicUrl); there is no
// opt-out, because no current caller needs a private endpoint (the AI
// gateway's optional localhost endpoint does not use this transport).
// Redirects are always followed manually so each hop is validated, with
// fetch-spec method/body transitions and credential headers stripped when
// the origin changes. validateRedirect, when given, is an additional
// caller allowlist check on top of the public-URL validation; its return
// value (string/URL) replaces the target and is validated again.
//
// maxBytes caps the declared content-length and, in fetchBuffer, the bytes
// actually streamed. fetchResource callers that stream must enforce the cap
// while reading (byteLimit); maxBytes: Infinity is only for header probes
// that destroy the stream without reading the body (videy, google-drive,
// getFileSize) so a large file is not rejected before its size is known.
export const fetchResource = async (url, options = {}) => {
   const { timeoutMs, maxBytes = downloadLimit(), signal, fetchImpl = globalThis.fetch, validateRedirect, maxRedirects = 5, maxUrlLength = MAX_URL_LENGTH, readErrorBody = false, ...init } = options
   if (typeof fetchImpl !== 'function') throw new TypeError('fetch tidak tersedia di runtime ini')
   if (!(maxBytes > 0)) throw new TypeError('maxBytes harus bilangan positif')
   const deadline = AbortSignal.timeout(positiveInt(timeoutMs, positiveInt(global.requestTimeout, 30000), 2147483647))
   const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
   const headers = new Headers(init.headers)
   if (!headers.has('user-agent')) headers.set('user-agent', 'Mozilla/5.0')
   const redirectLimit = maxRedirects === 0 ? 0 : positiveInt(maxRedirects, 5, 10)
   let current = publicUrl(url, { maxLength: maxUrlLength })
   let method = String(init.method || 'GET').toUpperCase(), body = init.body, response
   for (let redirects = 0; ; redirects++) {
      response = await fetchImpl(current.href, { ...init, method, body, headers, signal: combined, redirect: 'manual' })
      if (!REDIRECT_STATUSES.includes(response.status)) break
      const location = response.headers.get('location')
      if (!location) break
      await response.body?.cancel().catch(() => {})
      if (redirects >= redirectLimit) throw Object.assign(new Error('Too many HTTP redirects'), { code: 'HTTP_REDIRECT' })
      let next
      try { next = new URL(location, current) } catch { throw Object.assign(new Error('Invalid HTTP redirect location'), { code: 'HTTP_REDIRECT' }) }
      next = publicUrl(next, { maxLength: maxUrlLength })
      if (validateRedirect) {
         const validated = validateRedirect(next)
         if (validated != null) next = publicUrl(validated, { maxLength: maxUrlLength })
      }
      // Fetch-spec transitions: 303 always becomes GET (except HEAD), and
      // 301/302 turn POST into GET; both drop the body. Other combinations
      // preserve method and body.
      if (response.status === 303 ? method !== 'HEAD' : [301, 302].includes(response.status) && method === 'POST') {
         method = 'GET'; body = undefined
         for (const name of ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']) headers.delete(name)
      } else if (body != null && !replayableBody(body)) {
         throw Object.assign(new Error('HTTP redirect would resend a non-replayable request body'), { code: 'HTTP_REDIRECT' })
      }
      if (next.origin !== current.origin) for (const name of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(name)
      current = next
   }
   if ((!response.ok && !readErrorBody) || Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw Object.assign(new Error('Download rejected'), { code: response.ok ? 'DOWNLOAD_LIMIT' : `HTTP_${response.status}` })
   }
   const emptyAllowed = method === 'HEAD' || [204, 205, 304].includes(response.status) || (readErrorBody && !response.ok)
   if (!response.body && !emptyAllowed) throw new Error('Empty HTTP response body')
   return { response, stream: response.body ? Readable.fromWeb(response.body) : Readable.from([]), signal: combined, maxBytes, url: current.href }
}
export const fetchBuffer = async (url, options = {}) => {
   // Buffering an unbounded body is exactly the memory DoS this transport
   // exists to prevent; header probes belong on fetchResource.
   if (options.maxBytes === Infinity) throw new TypeError('fetchBuffer membutuhkan maxBytes berhingga; gunakan fetchResource untuk probe header/streaming')
   const resource = await fetchResource(url, options), chunks = []
   let size = 0
   try {
      for await (const chunk of resource.stream) {
         size += chunk.length
         if (size > resource.maxBytes) throw Object.assign(new Error('Download exceeds configured limit'), { code: 'DOWNLOAD_LIMIT' })
         chunks.push(chunk)
      }
      return { buffer: Buffer.concat(chunks, size), contentType: resource.response.headers.get('content-type') || '', status: resource.response.status, headers: resource.response.headers, url: resource.url }
   } finally { resource.stream.destroy() }
}
