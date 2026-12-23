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
export const fetchResource = async (url, options = {}) => {
   const { timeoutMs = positiveInt(global.requestTimeout, 30000), maxBytes = downloadLimit(), signal, fetchImpl = globalThis.fetch, validateRedirect, maxRedirects = 3, readErrorBody = false, ...init } = options
   const deadline = AbortSignal.timeout(timeoutMs)
   const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
   const headers = new Headers(init.headers)
   if (!headers.has('user-agent')) headers.set('user-agent', 'Mozilla/5.0')
   let current = url, response
   for (let redirects = 0; ; redirects++) {
      response = await fetchImpl(current, { ...init, headers, signal: combined, ...(validateRedirect ? { redirect: 'manual' } : {}) })
      if (!validateRedirect || ![301, 302, 303, 307, 308].includes(response.status)) break
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || redirects >= maxRedirects) throw Object.assign(new Error('Too many HTTP redirects'), { code: 'HTTP_REDIRECT' })
      const next = new URL(location, current)
      current = validateRedirect(next) || next
   }
   if ((!response.ok && !readErrorBody) || Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel()
      throw Object.assign(new Error('Download rejected'), { code: response.ok ? 'DOWNLOAD_LIMIT' : `HTTP_${response.status}` })
   }
   if (!response.body && !(readErrorBody && !response.ok)) throw new Error('Empty HTTP response body')
   return { response, stream: response.body ? Readable.fromWeb(response.body) : Readable.from([]), signal: combined, maxBytes }
}
export const fetchBuffer = async (url, options = {}) => {
   const resource = await fetchResource(url, options), chunks = []
   let size = 0
   try {
      for await (const chunk of resource.stream) {
         size += chunk.length
         if (size > resource.maxBytes) throw Object.assign(new Error('Download exceeds configured limit'), { code: 'DOWNLOAD_LIMIT' })
         chunks.push(chunk)
      }
      return { buffer: Buffer.concat(chunks, size), contentType: resource.response.headers.get('content-type') || '', status: resource.response.status }
   } finally { resource.stream.destroy() }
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
