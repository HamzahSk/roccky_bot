import { setTimeout as delay } from 'node:timers/promises'
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const DOWNLOADER_API_LIMIT = 512 * 1024
const DOWNLOADER_REQUEST_TIMEOUT = 15000
const DOWNLOADER_POLL_TIMEOUT = 60000
const DOWNLOADER_POLL_INTERVAL = 2000
const downloaderError = (code, message, { provider, status, cause, job } = {}) =>
   Object.assign(new Error(message, cause ? { cause } : undefined), { name: 'DownloaderError', code, provider, status, ...(job ? { job } : {}) })
const downloaderText = (value, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
const downloaderNumber = value => {
   if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null
   const number = Number(value)
   return Number.isFinite(number) && number >= 0 ? number : null
}
const downloaderUrl = (value, base, { httpsOnly = true } = {}) => {
   try {
      if (typeof value !== 'string' && !(value instanceof URL)) throw new Error('Invalid URL type')
      // Signed media links (fdown.vn) run to about 4,000 characters.
      const url = publicUrl(base ? new URL(value, base) : value, { maxLength: 8192 })
      if (httpsOnly && url.protocol !== 'https:') throw new Error('HTTPS required')
      return url.href
   } catch (cause) { throw downloaderError('DOWNLOADER_BAD_URL', `URL harus ${httpsOnly ? 'HTTPS' : 'HTTP/HTTPS'} publik dan tidak boleh berisi kredensial.`, { cause }) }
}
const downloaderJson = async (input, { provider, fetchImpl, timeoutMs = DOWNLOADER_REQUEST_TIMEOUT, signal, method = 'GET', headers = {}, body, allowRedirect = false } = {}) => {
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
      if (cause?.name === 'DownloaderError') throw cause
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
const downloaderWait = async (ms, signal) => {
   try { await delay(Math.max(0, ms), undefined, { signal }) }
   catch (cause) { if (signal?.aborted) throw downloaderError('DOWNLOADER_TIMEOUT', 'Permintaan unduhan dibatalkan atau kedaluwarsa.', { cause }); throw cause }
}
const downloaderPollOptions = options => ({
   timeout: positiveInt(options.pollTimeoutMs, DOWNLOADER_POLL_TIMEOUT, 120000),
   interval: positiveInt(options.pollIntervalMs, DOWNLOADER_POLL_INTERVAL, 10000)
})
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be', 'www.youtu.be'])
const youtubeDownloaderId = input => {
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
const youtubeDownloaderUrl = input => {
   const id = youtubeDownloaderId(input)
   if (!id) throw downloaderError('DOWNLOADER_BAD_URL', 'Gunakan URL YouTube/Shorts atau ID video 11 karakter.')
   return `https://www.youtube.com/watch?v=${id}`
}
const youtubeDownloaderPlaylistId = input => {
   const value = String(input ?? '').trim()
   if (/^[A-Za-z0-9_-]{5,128}$/.test(value)) return value
   let url
   try { url = new URL(downloaderUrl(value, undefined, { httpsOnly: false })) } catch { return null }
   if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.port) return null
   const id = url.searchParams.get('list') || url.pathname.match(/^\/playlist\/([^/]+)/)?.[1]
   return /^[A-Za-z0-9_-]{5,128}$/.test(id || '') ? id : null
}
const youtubeDownloaderItemUrl = item => {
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

// Public real-y2mate.com / convert1s hub v3 contract from the supplied gist.
// The old ytdl.convert1s.com / cnv.y2mp3.co / nobetube.y2mp3.co planes are not used.
export const REAL_Y2MATE_SITE = 'https://real-y2mate.com'
const HUB = 'https://hub.convert1s.com'
const META = 'https://yt-meta.convert1s.com'
const SUPPORTER = 'https://ytmp3-supporter.ytmp3.gg'
const DMCA = 'https://dmca.ytmp3.gg'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const headers = { 'user-agent': USER_AGENT, origin: REAL_Y2MATE_SITE, referer: `${REAL_Y2MATE_SITE}/` }
const AUDIO = { mp3: ['320k', '192k', '128k', '64k'], wav: ['128k'], m4a: ['128k'], ogg: ['128k'], opus: ['128k'], flac: ['128k'] }
const VIDEO = ['mp4', 'webm', 'mkv']
const QUALITIES = ['2160p', '1440p', '1080p', '720p', '480p', '360p', '144p']
const TOOLS = ['youtube-to-mp3', 'youtube-to-mp4', 'youtube-shorts', 'download-mp3-youtube-playlist', 'multi-youtube-downloader', 'youtube-cut-video']

const request = (url, options = {}) => downloaderJson(url, { ...options, provider: 'real-y2mate', headers: { ...headers, ...(options.headers || {}) } })
const text = (value, max) => downloaderText(value, max)
const number = value => downloaderNumber(value)
const safeUrl = value => {
   if (!value || typeof value !== 'string') return null
   try { const url = new URL(downloaderUrl(value, 'https://www.youtube.com/', { httpsOnly: false })); url.protocol = 'https:'; return url.href } catch { return null }
}
const format = (value, fallback) => String(value || fallback).trim().toLowerCase().replace(/^\./, '')
const quality = value => {
   const raw = String(value || '').trim().toLowerCase()
   if (!raw) return undefined
   const normalized = raw === '4k' || raw === '2160' ? '2160p' : /^\d{3,4}$/.test(raw) ? `${raw}p` : raw
   if (!QUALITIES.includes(normalized)) throw downloaderError('DOWNLOADER_BAD_FORMAT', `Kualitas video: ${QUALITIES.join(', ')}.`)
   return normalized
}
const bitrate = (value, type) => {
   const raw = String(value || '128k').trim().toLowerCase().replace(/kbps$/, 'k')
   const normalized = /^\d+$/.test(raw) ? `${raw}k` : raw
   if (!AUDIO[type].includes(normalized)) throw downloaderError('DOWNLOADER_BAD_FORMAT', `Bitrate ${type}: ${AUDIO[type].join(', ')}.`)
   return normalized
}

export const realY2mateFormats = () => ({
   audio: Object.entries(AUDIO).map(([name, bitrates]) => ({ format: name, bitrates: bitrates.map(value => value.replace(/k$/, 'kbps')) })),
   video: VIDEO.map(name => ({ format: name, qualities: [...QUALITIES] }))
})
export const realY2mateTools = () => [{ id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be', 'music.youtube.com'], tools: [...TOOLS] }]
export const realY2mateDetect = input => youtubeDownloaderId(input) ? 'youtube' : null
export const realY2mateVideoId = youtubeDownloaderId

export const realY2mateAllowedFeatures = async (options = {}) => {
   const data = await request(`${META}/allowed-features`, options)
   return { allowedFeatures: Array.isArray(data.allowed_features) ? data.allowed_features.filter(value => typeof value === 'string').slice(0, 30) : [], country: text(data.country, 80) || null }
}
export const realY2mateVpnStatus = async (options = {}) => {
   const data = await request(`${REAL_Y2MATE_SITE}/vpn-status`, options)
   return { blocked: Number(data.blocked) === 1, country: text(data.country, 80) || null }
}
export const realY2matePricing = async (options = {}) => {
   const data = await request(`${SUPPORTER}/api/pricing`, options)
   const plans = data.plans && typeof data.plans === 'object' ? Object.entries(data.plans).map(([id, plan]) => ({ id, price: plan?.price ?? null })) : []
   return { country: text(data.country, 80) || null, tier: text(data.tier, 80) || null, plans: plans.slice(0, 20) }
}

export const realY2mateSearch = async (query, options = {}) => {
   const value = text(query, 200)
   if (!value) throw downloaderError('DOWNLOADER_BAD_INPUT', 'Kata pencarian YouTube diperlukan.')
   const params = new URLSearchParams({ q: value })
   if (options.limit != null) {
      const limit = Number(options.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw downloaderError('DOWNLOADER_BAD_INPUT', 'Limit pencarian harus 1–20.')
      params.set('limit', String(limit))
   }
   if (options.pageToken) params.set('page', String(options.pageToken).slice(0, 500))
   const data = await request(`${META}/search?${params}`, options)
   const items = (Array.isArray(data.items) ? data.items : []).slice(0, 20).flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const rawType = text(item.type, 30)?.toLowerCase() || null
      const type = rawType === 'video' || rawType === 'videos' ? 'stream' : rawType || (youtubeDownloaderId(item.id) || youtubeDownloaderId(item.url) ? 'stream' : null)
      let url = null
      try { url = youtubeDownloaderItemUrl({ ...item, type }) } catch { /* skip unsafe provider URL */ }
      return [{ type, id: text(item.id, 2048) || null, url, title: text(item.title, 250) || null, thumbnailUrl: safeUrl(item.thumbnailUrl), uploaderName: text(item.uploaderName, 160) || null, duration: number(item.duration), viewCount: number(item.viewCount), uploadDate: text(item.uploadDate, 80) || null }]
   })
   return { total: items.length, items, videos: items.filter(item => item.type === 'stream'), channels: items.filter(item => item.type === 'channel'), playlists: items.filter(item => item.type === 'playlist'), nextPageToken: text(data.nextPageToken, 500) || null, hasNextPage: data.hasNextPage === true }
}

export const realY2matePlaylist = async (input, options = {}) => {
   const id = youtubeDownloaderPlaylistId(input)
   if (!id) throw downloaderError('DOWNLOADER_BAD_URL', 'Gunakan URL playlist YouTube atau ID playlist.')
   const data = await request(`${META}/playlist?id=${encodeURIComponent(id)}`, options)
   const seen = new Set(), items = []
   for (const item of Array.isArray(data.items) ? data.items.slice(0, 200) : []) {
      if (!item || typeof item !== 'object') continue
      const videoId = youtubeDownloaderId(item.id) || youtubeDownloaderId(item.videoId) || youtubeDownloaderId(item.url)
      if (!videoId || seen.has(videoId)) continue
      seen.add(videoId)
      items.push({ id: videoId, title: text(item.title, 250) || null, channel: text(item.channel, 160) || null, thumbnail: safeUrl(item.thumbnail), url: `https://www.youtube.com/watch?v=${videoId}` })
   }
   return { id, title: text(data.playlist?.title, 250) || null, thumbnail: safeUrl(data.playlist?.thumbnail) || items[0]?.thumbnail || null, items }
}

export const realY2mateVideoInfo = async (input, options = {}) => {
   const id = youtubeDownloaderId(input)
   if (!id) throw downloaderError('DOWNLOADER_BAD_URL', 'Gunakan URL YouTube/Shorts atau ID video 11 karakter.')
   const url = `https://www.youtube.com/watch?v=${id}`
   const data = await request(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, options)
   return { id, url, title: text(data.title, 250) || null, authorName: text(data.author_name, 160) || null, authorUrl: safeUrl(data.author_url), thumbnailUrl: safeUrl(data.thumbnail_url) }
}
export const realY2mateAppPolicy = async (input, options = {}) => {
   const url = youtubeDownloaderUrl(input)
   const data = await request(`${HUB}/api/app-policy?url=${encodeURIComponent(url)}`, options)
   return { appRequired: data.appRequired === true, code: text(data.code, 80) || null, appName: text(data.appName, 120) || null, message: text(data.message, 240) || null }
}
export const realY2mateCheckBlocked = async (input, options = {}) => {
   const url = youtubeDownloaderUrl(input)
   const data = await request(`${DMCA}/api/check?url=${encodeURIComponent(url)}`, options)
   return { blocked: data.blocked === true, message: text(data.message, 240) || null, videoId: text(data.video_id, 20) || null }
}

const normalizeResult = (data, fallback = {}) => {
   const download = data.downloadUrl || data.download_url
   if (!download) return null
   return {
      downloadUrl: downloaderUrl(download, HUB), filename: text(data.filename, 160) || fallback.filename || null,
      title: text(data.title, 250) || fallback.title || null, duration: number(data.duration) ?? fallback.duration ?? null,
      status: text(data.status, 40) || 'completed', qualityChanged: data.qualityChanged === true,
      selectedQuality: text(data.selectedQuality, 40) || null, requestedQuality: text(data.requestedQuality, 40) || null
   }
}
export const realY2mateResolve = async (input, options = {}) => {
   const url = youtubeDownloaderUrl(input), type = options.type === 'video' ? 'video' : 'audio'
   const selectedFormat = format(options.format, type === 'video' ? 'mp4' : 'mp3')
   if (type === 'audio' && !Object.hasOwn(AUDIO, selectedFormat)) throw downloaderError('DOWNLOADER_BAD_FORMAT', `Format audio: ${Object.keys(AUDIO).join(', ')}.`)
   if (type === 'video' && !VIDEO.includes(selectedFormat)) throw downloaderError('DOWNLOADER_BAD_FORMAT', `Format video: ${VIDEO.join(', ')}.`)
   const selectedQuality = type === 'video' ? quality(options.quality) : undefined
   const selectedBitrate = type === 'audio' ? bitrate(options.bitrate, selectedFormat) : undefined
   const policy = await realY2mateAppPolicy(url, options)
   if (policy.appRequired) throw downloaderError('DOWNLOADER_BLOCKED', policy.message || `Provider meminta aplikasi (${policy.code || 'APP_REQUIRED'}).`, { provider: 'real-y2mate' })
   const body = { url, os: options.os || 'windows', output: { type, format: selectedFormat, ...(selectedQuality ? { quality: selectedQuality } : {}) }, ...(type === 'audio' ? { audio: { bitrate: selectedBitrate } } : {}) }
   const job = await request(`${HUB}/api/download`, { ...options, method: 'POST', headers: { 'content-type': 'application/json' }, body, timeoutMs: options.timeoutMs || 30000 })
   const immediate = normalizeResult(job)
   if (immediate) return { ...immediate, provider: 'real-y2mate', type, format: selectedFormat }
   if (job.status && ['failed', 'error'].includes(String(job.status).toLowerCase())) throw downloaderError('DOWNLOADER_UNAVAILABLE', text(job.message || job.error?.message, 240) || 'Konversi gagal.', { provider: 'real-y2mate' })
   if (!job.statusUrl) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider tidak memberikan tautan unduhan atau status konversi.', { provider: 'real-y2mate' })
   const statusUrl = downloaderUrl(job.statusUrl, HUB), polling = downloaderPollOptions(options), deadline = Date.now() + polling.timeout
   while (Date.now() < deadline) {
      await downloaderWait(Math.min(polling.interval, Math.max(0, deadline - Date.now())), options.signal)
      const status = await request(statusUrl, { ...options, allowRedirect: true, timeoutMs: Math.min(options.timeoutMs || 15000, 30000) })
      const ready = normalizeResult(status, job)
      if (ready) return { ...ready, provider: 'real-y2mate', type, format: selectedFormat }
      if (status.status && ['failed', 'error'].includes(String(status.status).toLowerCase())) throw downloaderError('DOWNLOADER_UNAVAILABLE', text(status.message || status.error?.message, 240) || 'Konversi gagal.', { provider: 'real-y2mate' })
   }
   throw downloaderError('DOWNLOADER_TIMEOUT', 'Konversi belum selesai sebelum batas waktu.', { provider: 'real-y2mate' })
}

export const realY2mate = { tools: realY2mateTools, platforms: realY2mateTools, formats: realY2mateFormats, detect: realY2mateDetect, detectPlatform: realY2mateDetect, videoId: realY2mateVideoId, allowedFeatures: realY2mateAllowedFeatures, vpnStatus: realY2mateVpnStatus, pricing: realY2matePricing, search: realY2mateSearch, playlist: realY2matePlaylist, videoInfo: realY2mateVideoInfo, appPolicy: realY2mateAppPolicy, checkBlocked: realY2mateCheckBlocked, resolve: realY2mateResolve }
