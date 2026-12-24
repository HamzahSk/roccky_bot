import { createHmac, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchBuffer, fetchResource, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

// SaveFrom (savefrom.co.id) YouTube provider, adapted from the user-supplied
// standalone toolkit. The toolkit accepts a generic video URL (it carries no
// platform list) but only ever parses MP4/MP3 options; this file deliberately
// scopes input to YouTube and rejects every other format honestly.
//
// Flow: POST the signed form (sf_url + timestamp + HMAC-SHA256 signature,
// version fields retained from the toolkit) to the convert API, parse the
// direct/stream/converter options, then either return a direct media URL or
// resolve a converter URL. Converter resolution follows redirects through the
// bounded transport until a CDN file URL (headers only, body never read) or a
// converter task page, whose status endpoint is then polled a bounded number
// of times. Nothing is written to disk and no media probe is made.
//
// savefrom(input, { type, format, quality, fetchImpl, timeoutMs, signal })
//   type 'video' (default, mp4) or 'audio' (mp3); format may infer the type.
//   quality: video height ('720p', 720, 'highest', 'auto') or audio bitrate
//     ('320kbps', '320k', 320). An exact quality is honoured when offered;
//     otherwise the best reasonable quality is used (video capped at 1080p
//     unless 'highest' is asked) and the returned quality says what was used.
//   timeoutMs bounds each request (default 30s); the whole call, polling
//     included, is bounded by a 90s deadline (pollTimeoutMs may shorten it,
//     pollIntervalMs/maxPolls tune polling within that bound).
// Returns { downloadUrl, title, duration, format, quality, provider }.

const PROVIDER = 'savefrom'
const SITE = 'https://savefrom.co.id'
const API_URL = 'https://api-wh.savefrom.co.id/api/convert'
const CONVERTER_HOST = 'du.sf-converter.com'
const CONVERTER_ORIGIN = `https://${CONVERTER_HOST}`
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
// Request-signing material retained from the toolkit; never logged or echoed.
const SIGNATURE_KEY = 'b8a6f70e1e361d4218312c62693de809f18b29feed639e8115ed9ec6cb50a880'
const SIGNATURE_VERSION = '2'
const STATIC_TIMESTAMP = '1796559574158'
const API_LIMIT = 512 * 1024
const DEFAULT_REQUEST_TIMEOUT = 30000
const OVERALL_TIMEOUT = 90000
const DEFAULT_POLL_INTERVAL = 2000
const MAX_POLLS = 30
const MAX_CONVERTER_ATTEMPTS = 3
const VIDEO_QUALITY_CAP = 1080
const READY_STATUSES = new Set(['finished', 'converted', 'completed'])
const FAILED_STATUSES = new Set(['failed', 'cancelled', 'canceled', 'error'])

const downloaderError = (code, message, { status, cause } = {}) =>
   Object.assign(new Error(message, cause ? { cause } : undefined), { name: 'DownloaderError', code, provider: PROVIDER, status })
const text = (value, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
const number = value => {
   if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null
   const parsed = Number(value)
   return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}
const durationSeconds = value => {
   const raw = String(value ?? '').trim()
   if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.round(Number(raw))
   if (!/^\d{1,3}(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(raw)) return null
   const parts = raw.split(':').map(Number)
   return parts.slice(1).some(part => part >= 60) ? null : Math.round(parts.reduce((total, part) => total * 60 + part, 0))
}
// Provider-supplied URLs must be public HTTPS without userinfo; anything else
// (private/local hosts, plain HTTP, credentialed URLs) is simply not usable.
const httpsUrl = value => {
   if (typeof value !== 'string') return null
   const raw = value.trim()
   const candidate = raw.startsWith('//') ? `https:${raw}` : raw
   try {
      const url = publicUrl(candidate, { maxLength: 8192 })
      return url.protocol === 'https:' ? url.href : null
   } catch { return null }
}

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be', 'www.youtu.be'])
export const savefromVideoId = input => {
   const value = String(input ?? '').trim()
   if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value
   let url
   try { url = publicUrl(value, { maxLength: 8192 }) } catch { return null }
   if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.port) return null
   let id
   if (url.hostname.toLowerCase().endsWith('youtu.be')) id = url.pathname.split('/')[1]
   else if (url.pathname === '/watch') id = url.searchParams.get('v')
   else id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1]
   return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null
}
export const savefromDetect = input => savefromVideoId(input) ? 'youtube' : null
export const savefromFormats = () => ({ video: ['mp4'], audio: ['mp3'] })

const normalizeFormat = value => String(value || '').trim().toLowerCase().replace(/^\./, '').split('/').at(-1)
const qualityNumber = value => {
   const match = String(value ?? '').match(/\d{2,4}/)
   return match ? Number(match[0]) : null
}

// Pure parser for the convert API response. Only MP4/MP3 options with a
// public HTTPS URL are downloadable; local-converter stream tokens and DRM
// or explicitly non-downloadable entries are kept out of the usable set.
export const parseSavefromResponse = data => {
   if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveFrom mengembalikan respons yang tidak valid.')
   }
   const meta = data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta) ? data.meta : {}
   const options = [], seen = new Set()
   const push = option => {
      const key = `${option.format}:${option.qualityNumber ?? option.quality}:${option.isConverter ? 'converter' : 'direct'}`
      if (seen.has(key)) return
      seen.add(key)
      options.push(option)
   }
   for (const entry of Array.isArray(data.url) ? data.url.slice(0, 100) : []) {
      if (!entry || typeof entry !== 'object') continue
      const format = normalizeFormat(entry.ext || entry.type)
      if (!['mp4', 'mp3'].includes(format)) continue
      const quality = text(String(entry.quality || entry.subname || entry.qualityNumber || ''), 40)
      const url = httpsUrl(entry.url)
      if (!quality || !url) continue
      push({
         format, kind: format === 'mp3' ? 'audio' : 'video', quality,
         qualityNumber: qualityNumber(entry.qualityNumber ?? quality),
         url, isConverter: entry.isConverterUI === true,
         downloadable: entry.downloadable !== false && !entry.isDrm,
         contentLength: number(entry.contentLength ?? entry.filesize)
      })
   }
   const stream = data.stream && typeof data.stream === 'object' && !Array.isArray(data.stream) ? data.stream : {}
   for (const [rawFormat, qualities] of Object.entries(stream)) {
      const format = normalizeFormat(rawFormat)
      if (!['mp4', 'mp3'].includes(format) || !qualities || typeof qualities !== 'object') continue
      for (const [qualityKey, entry] of Object.entries(qualities).slice(0, 50)) {
         if (!entry || typeof entry !== 'object') continue
         const quality = text(String(entry.quality || qualityKey), 40)
         const streams = Array.isArray(entry.streams) ? entry.streams.slice(0, 20) : []
         const url = streams.map(httpsUrl).find(Boolean) || null
         if (!quality || !url) continue
         push({
            format, kind: format === 'mp3' ? 'audio' : 'video', quality,
            qualityNumber: qualityNumber(quality), url, isConverter: false,
            downloadable: true, contentLength: null
         })
      }
   }
   return {
      title: text(meta.title || data.title, 250) || null,
      duration: durationSeconds(meta.duration ?? data.duration),
      options
   }
}

const selection = (options = {}) => {
   const rawType = options.type == null ? '' : String(options.type).trim().toLowerCase()
   const format = options.format == null ? '' : normalizeFormat(options.format)
   if (rawType && !['video', 'audio'].includes(rawType)) throw downloaderError('DOWNLOADER_BAD_INPUT', "type harus 'video' atau 'audio'.")
   const type = rawType || (format === 'mp3' ? 'audio' : 'video')
   const selectedFormat = format || (type === 'audio' ? 'mp3' : 'mp4')
   if ((type === 'video' && selectedFormat !== 'mp4') || (type === 'audio' && selectedFormat !== 'mp3')) {
      throw downloaderError('DOWNLOADER_BAD_FORMAT', 'SaveFrom hanya mendukung video MP4 dan audio MP3.')
   }
   const rawQuality = options.quality == null ? '' : String(options.quality).trim().toLowerCase()
   let mode = 'best', wanted = null
   if (['highest', 'max'].includes(rawQuality)) mode = 'highest'
   else if (rawQuality && !['auto', 'best'].includes(rawQuality)) {
      const normalized = type === 'video' && rawQuality === '4k' ? '2160' : type === 'video' && rawQuality === '2k' ? '1440' : rawQuality
      const match = type === 'video' ? normalized.match(/^(\d{3,4})p?$/) : normalized.match(/^(\d{2,3})(?:k|kbps)?$/)
      if (!match) throw downloaderError('DOWNLOADER_BAD_FORMAT', type === 'video' ? 'Kualitas video contoh: 720p.' : 'Bitrate audio contoh: 320kbps.')
      wanted = Number(match[1])
      const [min, max] = type === 'video' ? [144, 4320] : [32, 512]
      if (wanted < min || wanted > max) throw downloaderError('DOWNLOADER_BAD_FORMAT', type === 'video' ? 'Kualitas video contoh: 720p.' : 'Bitrate audio contoh: 320kbps.')
      mode = 'exact'
   }
   return { type, format: selectedFormat, mode, wanted }
}

// Rank usable options for a selection: the exact quality when offered, else
// the best reasonable quality, then the rest as converter-failure fallbacks.
// Converter URLs outrank direct ones at the same quality (direct media URLs
// can be bound to the requesting IP, converter CDN URLs are portable).
const rankOptions = (options, selected) => {
   const usable = (Array.isArray(options) ? options : []).filter(option =>
      option && option.downloadable && option.format === selected.format && httpsUrl(option.url))
   if (!usable.length) {
      throw downloaderError('DOWNLOADER_UNAVAILABLE', selected.type === 'audio'
         ? 'SaveFrom tidak menyediakan tautan audio MP3 yang bisa diunduh untuk media ini.'
         : 'SaveFrom tidak menyediakan tautan video MP4 yang bisa diunduh untuk media ini.')
   }
   const values = usable.map(option => option.qualityNumber).filter(value => value != null)
   let primary = null
   if (selected.mode === 'exact' && values.includes(selected.wanted)) primary = selected.wanted
   else if (values.length) {
      primary = selected.mode === 'highest' ? Math.max(...values)
         : Math.max(...values.filter(value => value <= (selected.type === 'video' ? VIDEO_QUALITY_CAP : Infinity)), -Infinity)
      if (!Number.isFinite(primary)) primary = Math.min(...values)
   }
   return [...usable].sort((a, b) => {
      const aPrimary = primary != null && a.qualityNumber === primary, bPrimary = primary != null && b.qualityNumber === primary
      if (aPrimary !== bPrimary) return aPrimary ? -1 : 1
      const byQuality = (b.qualityNumber ?? 0) - (a.qualityNumber ?? 0)
      if (byQuality) return byQuality
      return (b.isConverter ? 1 : 0) - (a.isConverter ? 1 : 0)
   })
}
export const chooseSavefromOption = (options, selectionOptions = {}) => rankOptions(options, selection(selectionOptions))[0]

const qualityLabel = (option, type) => option.qualityNumber != null
   ? type === 'audio' ? `${option.qualityNumber}kbps` : `${option.qualityNumber}p`
   : text(option.quality, 40) || null

const signedBody = videoUrl => {
   const ts = String(Date.now())
   const signature = createHmac('sha256', Buffer.from(SIGNATURE_KEY, 'hex')).update(`${videoUrl}${ts}`).digest('hex')
   return new URLSearchParams({ sf_url: videoUrl, ts, _ts: STATIC_TIMESTAMP, _tsc: '0', _sv: SIGNATURE_VERSION, _s: signature }).toString()
}

export const savefrom = async (input, options = {}) => {
   if (!options || typeof options !== 'object' || Array.isArray(options)) throw downloaderError('DOWNLOADER_BAD_INPUT', 'Opsi SaveFrom tidak valid.')
   const videoId = savefromVideoId(input)
   if (!videoId) throw downloaderError('DOWNLOADER_BAD_URL', 'Gunakan URL YouTube/Shorts atau ID video 11 karakter.')
   const selected = selection(options)
   const fetchImpl = options.fetchImpl ?? globalThis.fetch
   if (typeof fetchImpl !== 'function') throw downloaderError('DOWNLOADER_BAD_INPUT', 'fetch tidak tersedia di runtime ini.')
   if (options.signal != null && (typeof options.signal !== 'object' || typeof options.signal.addEventListener !== 'function')) {
      throw downloaderError('DOWNLOADER_BAD_INPUT', 'signal harus AbortSignal.')
   }
   const perRequestMs = positiveInt(options.timeoutMs, DEFAULT_REQUEST_TIMEOUT, OVERALL_TIMEOUT)
   const overallMs = Math.min(OVERALL_TIMEOUT, positiveInt(options.pollTimeoutMs, OVERALL_TIMEOUT, OVERALL_TIMEOUT))
   const pollIntervalMs = options.pollIntervalMs === 0 ? 0 : positiveInt(options.pollIntervalMs, DEFAULT_POLL_INTERVAL, 10000)
   const maxPolls = Math.min(MAX_POLLS, positiveInt(options.maxPolls, MAX_POLLS, MAX_POLLS))
   const deadlineAt = Date.now() + overallMs
   const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(overallMs)]) : AbortSignal.timeout(overallMs)
   const remaining = () => deadlineAt - Date.now()
   const requestTimeout = () => {
      const left = remaining()
      if (left <= 0 || signal.aborted) throw downloaderError('DOWNLOADER_TIMEOUT', 'Permintaan SaveFrom dibatalkan atau kedaluwarsa.')
      return Math.min(perRequestMs, left)
   }
   const wait = async ms => {
      try { await delay(Math.max(0, Math.min(ms, remaining())), undefined, { signal }) }
      catch (cause) { throw downloaderError('DOWNLOADER_TIMEOUT', 'Permintaan SaveFrom dibatalkan atau kedaluwarsa.', { cause }) }
      if (remaining() <= 0) throw downloaderError('DOWNLOADER_TIMEOUT', 'Konversi SaveFrom belum selesai sebelum batas waktu.')
   }
   // Every request goes through the bounded transport: public-URL and
   // redirect validation, response-size cap, per-request timeout. Provider
   // bodies and signing material never reach error messages.
   const transportError = cause => {
      if (cause?.name === 'DownloaderError' && cause.code !== 'DOWNLOADER_BAD_URL') return cause
      const status = /^HTTP_\d+$/.test(cause?.code || '') ? Number(cause.code.slice(5)) : undefined
      if (cause?.code === 'DOWNLOAD_LIMIT') return downloaderError('DOWNLOADER_UNAVAILABLE', 'Respons SaveFrom terlalu besar.', { cause })
      if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError' || signal.aborted) {
         return downloaderError('DOWNLOADER_TIMEOUT', 'SaveFrom tidak merespons tepat waktu.', { cause })
      }
      return downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveFrom tidak dapat dihubungi.', { status, cause })
   }
   const requestJson = async (url, { method = 'GET', headers = {}, body } = {}) => {
      let result
      try {
         result = await fetchBuffer(url, {
            method, body, fetchImpl, signal, timeoutMs: requestTimeout(), maxBytes: API_LIMIT, readErrorBody: true,
            headers: { 'user-agent': USER_AGENT, accept: 'application/json', referer: `${SITE}/`, ...headers },
            validateRedirect: target => {
               const next = httpsUrl(target.href)
               if (!next) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveFrom mengalihkan permintaan ke URL yang tidak diizinkan.')
               return next
            }
         })
      } catch (cause) { throw transportError(cause) }
      let data
      try { data = JSON.parse(result.buffer.toString('utf8')) } catch (cause) {
         throw downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveFrom mengembalikan respons yang tidak valid.', { status: result.status, cause })
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
         throw downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveFrom mengembalikan data yang tidak valid.', { status: result.status })
      }
      return { data, status: result.status }
   }
   const providerFailure = (data, status) => {
      const hint = text(typeof data?.error === 'string' ? data.error : data?.error?.message || data?.message, 240)
      const blocked = /dmca|blocked|private|login|not available|unsupported|unavailable in|age.?restrict/i.test(hint)
      return downloaderError(blocked ? 'DOWNLOADER_BLOCKED' : 'DOWNLOADER_UNAVAILABLE',
         blocked ? 'SaveFrom tidak dapat memproses media ini (diblokir atau tidak tersedia).' : `SaveFrom menolak permintaan (${status}).`,
         { status })
   }

   const pollTask = async taskId => {
      // Touch is optional in the toolkit flow; its failure never fails the job.
      try {
         await fetchBuffer(`${CONVERTER_ORIGIN}/tasks/${encodeURIComponent(taskId)}/touch?v=${randomUUID()}`, {
            method: 'POST', fetchImpl, signal, timeoutMs: requestTimeout(), maxBytes: 64 * 1024, readErrorBody: true,
            headers: { 'user-agent': USER_AGENT, accept: '*/*', referer: `${SITE}/` }
         })
      } catch { /* polling below decides the outcome */ }
      for (let attempt = 0; attempt < maxPolls; attempt++) {
         const { data, status } = await requestJson(`${CONVERTER_ORIGIN}/tasks/${encodeURIComponent(taskId)}/status?v=${randomUUID()}`)
         if (status >= 400) throw providerFailure(data, status)
         const downloadUrl = httpsUrl(data.downloadUrl)
         if (downloadUrl) return downloadUrl
         const state = String(data.status ?? '').trim().toLowerCase()
         if (FAILED_STATUSES.has(state)) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Konversi SaveFrom gagal atau dibatalkan.')
         if (READY_STATUSES.has(state)) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Konversi SaveFrom selesai tetapi tautan unduhan kosong.')
         if (attempt + 1 < maxPolls) await wait(pollIntervalMs)
      }
      throw downloaderError('DOWNLOADER_TIMEOUT', 'Konversi SaveFrom belum selesai sebelum batas waktu.')
   }

   const resolveConverter = async converterUrl => {
      let resource
      try {
         // Header probe only: redirects are followed and validated by the
         // transport, the final body (often the media file itself) is never
         // read, so maxBytes is unbounded here by design.
         resource = await fetchResource(converterUrl, {
            fetchImpl, signal, timeoutMs: requestTimeout(), maxBytes: Infinity,
            headers: {
               'user-agent': USER_AGENT, referer: `${SITE}/`,
               accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
               'accept-language': 'id-ID,id;q=0.9,en;q=0.8'
            },
            validateRedirect: target => {
               const next = httpsUrl(target.href)
               if (!next) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Converter SaveFrom mengalihkan ke URL yang tidak diizinkan.')
               return next
            }
         })
      } catch (cause) { throw transportError(cause) }
      const finalUrl = resource.url, contentType = (resource.response.headers.get('content-type') || '').toLowerCase()
      resource.stream.destroy()
      const parsed = new URL(finalUrl)
      if (parsed.hostname.toLowerCase() === CONVERTER_HOST) {
         const taskId = parsed.pathname === '/go' || parsed.pathname.startsWith('/go/') ? parsed.searchParams.get('t') : null
         if (taskId && /^[A-Za-z0-9._~-]{1,200}$/.test(taskId)) return pollTask(taskId)
         throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Converter SaveFrom tidak memberikan tautan berkas.')
      }
      if (/^(?:text\/html|application\/json)/.test(contentType)) {
         throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Converter SaveFrom tidak memberikan tautan berkas.')
      }
      const downloadUrl = httpsUrl(finalUrl)
      if (!downloadUrl) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Converter SaveFrom memberikan URL yang tidak valid.')
      return downloadUrl
   }

   const videoUrl = `https://www.youtube.com/watch?v=${videoId}`
   let payload, status
   for (let attempt = 0; ; attempt++) {
      ;({ data: payload, status } = await requestJson(API_URL, {
         method: 'POST',
         headers: {
            accept: 'application/json, text/plain, */*', 'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
            'content-type': 'application/x-www-form-urlencoded', origin: SITE
         },
         body: signedBody(videoUrl)
      }))
      // One bounded retry for transient gateway failures, with a fresh
      // signature; rate limits and other rejections are reported at once.
      if (![502, 503, 504].includes(status) || attempt >= 1) break
      await wait(700)
   }
   if (status >= 400 || payload.invalid_request === true || payload.info === -1 || payload.success === false ||
      (payload.error && payload.error !== 0 && payload.error !== '0')) throw providerFailure(payload, status)

   const { title, duration, options: mediaOptions } = parseSavefromResponse(payload)
   const candidates = rankOptions(mediaOptions, selected)
   let lastError, converterAttempts = 0
   for (const candidate of candidates) {
      if (!candidate.isConverter) {
         return { downloadUrl: candidate.url, title, duration, format: selected.format, quality: qualityLabel(candidate, selected.type), provider: PROVIDER }
      }
      if (converterAttempts >= MAX_CONVERTER_ATTEMPTS) break
      converterAttempts++
      try {
         const downloadUrl = await resolveConverter(candidate.url)
         return { downloadUrl, title, duration, format: selected.format, quality: qualityLabel(candidate, selected.type), provider: PROVIDER }
      } catch (error) {
         lastError = error
         if (signal.aborted || remaining() <= 0) throw error?.code === 'DOWNLOADER_TIMEOUT' ? error : downloaderError('DOWNLOADER_TIMEOUT', 'Permintaan SaveFrom dibatalkan atau kedaluwarsa.', { cause: error })
      }
   }
   throw lastError || downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveFrom tidak memberikan tautan unduhan yang valid.')
}
