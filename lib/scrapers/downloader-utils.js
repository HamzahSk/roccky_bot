import { setTimeout as delay } from 'node:timers/promises'
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'
import { validatePublicUrl } from './imagetools.js'

export const DOWNLOADER_API_LIMIT = 512 * 1024
export const DOWNLOADER_REQUEST_TIMEOUT = 15000
export const DOWNLOADER_POLL_TIMEOUT = 60000
export const DOWNLOADER_POLL_INTERVAL = 2000
export const DOWNLOADER_MAX_ITEMS = 3

export class DownloaderError extends Error {
   constructor(code, message, { provider, status, cause, job } = {}) {
      super(message, cause ? { cause } : undefined)
      this.name = 'DownloaderError'
      this.code = code
      this.provider = provider
      this.status = status
      if (job) this.job = job
   }
}

export const downloaderError = (code, message, options) => new DownloaderError(code, message, options)
export const downloaderText = (value, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
export const downloaderNumber = value => {
   if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null
   const number = Number(value)
   return Number.isFinite(number) && number >= 0 ? number : null
}
export const downloaderUrl = (value, base, { httpsOnly = true } = {}) => {
   try {
      if (typeof value !== 'string' && !(value instanceof URL)) throw new Error('Invalid URL type')
      // Signed media links (fdown.vn) run to about 4,000 characters.
      const url = validatePublicUrl(base ? new URL(value, base) : value, { maxLength: 8192 })
      if (httpsOnly && url.protocol !== 'https:') throw new Error('HTTPS required')
      return url.href
   } catch (cause) { throw downloaderError('DOWNLOADER_BAD_URL', `URL harus ${httpsOnly ? 'HTTPS' : 'HTTP/HTTPS'} publik dan tidak boleh berisi kredensial.`, { cause }) }
}
export const downloaderHost = value => {
   try { return new URL(downloaderUrl(value, undefined, { httpsOnly: false })).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') } catch { return '' }
}
export const downloaderFilename = (value, extension = 'bin') => {
   const name = downloaderText(value, 120).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim() || 'download'
   return name.toLowerCase().endsWith(`.${extension.toLowerCase()}`) ? name : `${name}.${extension}`
}
export const downloaderDuration = value => {
   const raw = String(value ?? '').trim()
   if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
   if (!/^\d{1,3}(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(raw)) return null
   const parts = raw.split(':').map(Number)
   if (parts.slice(1).some(part => part >= 60)) return null
   return parts.reduce((total, part) => total * 60 + part, 0)
}
export const downloaderTimestamp = value => {
   const seconds = downloaderNumber(value)
   if (seconds == null) return null
   const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), remainder = Math.floor(seconds % 60)
   return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}` : `${minutes}:${String(remainder).padStart(2, '0')}`
}
export const downloaderUrls = text => {
   const found = String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || []
   return [...new Set(found.map(value => value.replace(/[),.!?;]+$/, '')))]
}
export const downloaderSelection = (value, max = DOWNLOADER_MAX_ITEMS) => {
   const selected = []
   if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(String(value || ''))) throw downloaderError('DOWNLOADER_BAD_INPUT', `Pilih nomor, contoh: 1,3-4 (maks. ${max}).`)
   for (const part of String(value).split(',')) {
      const [first, last = first] = part.split('-').map(Number)
      if (first < 1 || last < first || last > 1000 || last - first >= max) throw downloaderError('DOWNLOADER_BAD_INPUT', `Nomor harus 1–1000; maksimal ${max} item.`)
      for (let number = first; number <= last; number++) if (!selected.includes(number)) selected.push(number)
   }
   if (selected.length > max) throw downloaderError('DOWNLOADER_BAD_INPUT', `Maksimal ${max} item per perintah.`)
   return selected
}

export const downloaderJson = async (input, { provider, fetchImpl, timeoutMs = DOWNLOADER_REQUEST_TIMEOUT, signal, method = 'GET', headers = {}, body, allowRedirect = false } = {}) => {
   const address = downloaderUrl(input), origin = new URL(address).origin
   let result
   try {
      result = await fetchBuffer(address, {
         method, headers: { accept: 'application/json', ...headers }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
         timeoutMs: positiveInt(timeoutMs, DOWNLOADER_REQUEST_TIMEOUT, 120000), maxBytes: DOWNLOADER_API_LIMIT, signal, fetchImpl, readErrorBody: true,
         validateRedirect: target => {
            const next = downloaderUrl(target)
            if (!allowRedirect && new URL(next).origin !== origin) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider mengalihkan API ke host yang tidak diizinkan.', { provider })
            return next
         }
      })
   } catch (cause) {
      if (cause instanceof DownloaderError) throw cause
      const status = /^HTTP_\d+$/.test(cause?.code || '') ? Number(cause.code.slice(5)) : undefined
      if (cause?.code === 'DOWNLOAD_LIMIT') throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Respons provider terlalu besar.', { provider, cause })
      if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError') throw downloaderError('DOWNLOADER_TIMEOUT', 'Provider tidak merespons tepat waktu.', { provider, cause })
      throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider tidak dapat dihubungi.', { provider, status, cause })
   }
   let data
   try { data = JSON.parse(result.buffer.toString('utf8')) } catch (cause) { throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider mengembalikan respons yang tidak valid.', { provider, status: result.status, cause }) }
   if (!data || typeof data !== 'object' || Array.isArray(data)) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider mengembalikan data yang tidak valid.', { provider, status: result.status })
   if (result.status >= 400 || data.ok === false || data.success === false || (data.error && data.error !== 0 && data.error !== '0')) {
      const message = downloaderText(typeof data.error === 'string' ? data.error : data.error?.message || data.message, 240) || `Provider menolak permintaan (${result.status}).`
      const blocked = /dmca|blocked|app.required|paused|private|login|not available|unsupported/i.test(message)
      throw downloaderError(blocked ? 'DOWNLOADER_BLOCKED' : 'DOWNLOADER_UNAVAILABLE', message, { provider, status: result.status })
   }
   return data
}

export const downloaderWait = async (ms, signal) => {
   try { await delay(Math.max(0, ms), undefined, { signal }) }
   catch (cause) { if (signal?.aborted) throw downloaderError('DOWNLOADER_TIMEOUT', 'Permintaan unduhan dibatalkan atau kedaluwarsa.', { cause }); throw cause }
}
export const downloaderPollOptions = options => ({
   timeout: positiveInt(options.pollTimeoutMs, DOWNLOADER_POLL_TIMEOUT, 120000),
   interval: positiveInt(options.pollIntervalMs, DOWNLOADER_POLL_INTERVAL, 10000)
})

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be', 'www.youtu.be'])
export const youtubeDownloaderId = input => {
   const value = String(input ?? '').trim()
   if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value
   let url
   try { url = new URL(downloaderUrl(value, undefined, { httpsOnly: false })) } catch { return null }
   if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.port) return null
   let id
   if (url.hostname.toLowerCase().endsWith('youtu.be')) id = url.pathname.split('/')[1]
   else if (url.pathname === '/watch') id = url.searchParams.get('v')
   else id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1]
   return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null
}
export const youtubeDownloaderUrl = input => {
   const id = youtubeDownloaderId(input)
   if (!id) throw downloaderError('DOWNLOADER_BAD_URL', 'Gunakan URL YouTube/Shorts atau ID video 11 karakter.')
   return `https://www.youtube.com/watch?v=${id}`
}
export const youtubeDownloaderPlaylistId = input => {
   const value = String(input ?? '').trim()
   if (/^[A-Za-z0-9_-]{5,128}$/.test(value)) return value
   let url
   try { url = new URL(downloaderUrl(value, undefined, { httpsOnly: false })) } catch { return null }
   if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.port) return null
   const id = url.searchParams.get('list') || url.pathname.match(/^\/playlist\/([^/]+)/)?.[1]
   return /^[A-Za-z0-9_-]{5,128}$/.test(id || '') ? id : null
}
export const youtubeDownloaderItemUrl = item => {
   const type = String(item?.type || '').toLowerCase()
   for (const candidate of [item?.url, item?.id, item?.videoId]) {
      const id = downloaderText(candidate, 2048)
      if (!id) continue
      if (/^https?:\/\//i.test(id) || id.startsWith('/') || /^(?:watch|shorts|embed|live|channel|playlist)(?:[/?]|$)/i.test(id)) {
         try {
            const url = new URL(downloaderUrl(id, 'https://www.youtube.com/', { httpsOnly: false }))
            if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.port) continue
            url.protocol = 'https:'
            return url.href
         } catch { continue }
      }
      if (['stream', 'video', 'videos'].includes(type) && /^[A-Za-z0-9_-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`
      if (type === 'playlist' && /^[A-Za-z0-9_-]{5,128}$/.test(id)) return `https://www.youtube.com/playlist?list=${id}`
      if (type === 'channel' && /^[A-Za-z0-9_-]{5,128}$/.test(id)) return `https://www.youtube.com/channel/${id}`
   }
   return null
}
