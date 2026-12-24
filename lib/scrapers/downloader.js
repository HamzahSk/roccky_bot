import { createTaskQueue } from '../runtime.js'
import { publicUrl } from '../http.js'
import { facebook } from './facebook.js'
import { instagram } from './instagram.js'
import { pinterest } from './pinterest.js'
import { reddit } from './reddit.js'
import { savetik } from './savetik.js'
import { snaptik } from './snaptik.js'
import { savefrom } from './savefrom.js'
import { tikwm } from './tiktok.js'
import { twitter } from './twitter.js'
import { y2mate } from './y2mate.js'
import { parseVidSave, vidSave } from './vidsave.js'
import { realY2mate } from './real-y2mate.js'
import { ytDownloaderHub } from './ytdownloaderhub.js'
import { fdown } from './fdown.js'
import { fDownloader } from './fdownloader.js'

// Input helpers shared by the downloader commands. Scrapers keep their own copies.
export const DOWNLOADER_MAX_ITEMS = 3
// Each scraper is one file, so its errors are matched by name instead of a shared class.
export class DownloaderError extends Error {
   static [Symbol.hasInstance](error) { return error?.name === 'DownloaderError' }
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
      const url = publicUrl(base ? new URL(value, base) : value, { maxLength: 8192 })
      if (httpsOnly && url.protocol !== 'https:') throw new Error('HTTPS required')
      return url.href
   } catch (cause) { throw downloaderError('DOWNLOADER_BAD_URL', `URL harus ${httpsOnly ? 'HTTPS' : 'HTTP/HTTPS'} publik dan tidak boleh berisi kredensial.`, { cause }) }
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

const queue = createTaskQueue({ concurrency: 1, maxPending: 4 })
const queued = run => queue.add('downloaders', run).catch(error => {
   if (error?.code === 'QUEUE_FULL') throw downloaderError('DOWNLOADER_BUSY', 'Antrian unduhan sedang penuh. Coba lagi sebentar.')
   throw error
})
const text = (value, max) => downloaderText(value, max)
const number = value => downloaderNumber(value)
const safeUrl = value => {
   if (!value || typeof value !== 'string') return null
   try { return downloaderUrl(value, undefined, { httpsOnly: false }) } catch { return null }
}
const normalize = (data, defaults = {}) => {
   const downloadUrl = safeUrl(data?.downloadUrl || data?.download_url || data?.url)
   if (!downloadUrl) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider tidak memberikan tautan media yang valid.')
   return { downloadUrl, url: downloadUrl, title: text(data.title, 250) || defaults.title || null, filename: text(data.filename || data.file_name, 160) || null, duration: number(data.duration ?? data.duration_seconds) ?? defaults.duration ?? null, type: data.type || defaults.type || 'video', format: text(data.format || data.ext, 20)?.toLowerCase() || defaults.format || null, quality: text(data.quality || data.selectedQuality, 40) || defaults.quality || null, provider: data.provider || defaults.provider || null, source: data.source || data.provider || defaults.provider || null, filesize: number(data.filesize), availableQualities: Array.isArray(data.availableQualities || data.available_qualities) ? (data.availableQualities || data.available_qualities).filter(value => typeof value === 'string').slice(0, 30) : [] }
}
const fallbackError = (errors, fallback) => {
   const meaningful = errors.find(error => error?.code === 'DOWNLOADER_PRIVATE') || errors.find(error => error?.code === 'DOWNLOADER_BLOCKED') || errors.at(-1)
   return downloaderError('DOWNLOADER_UNAVAILABLE', meaningful?.message ? `${fallback} ${meaningful.message}` : fallback, { cause: meaningful })
}
const vidSaveOptions = options => {
   const baseFetch = options.fetchImpl || globalThis.fetch
   return { timeoutMs: options.timeoutMs || 15000, ...(options.fetchImpl || options.signal ? { fetchImpl: options.signal ? (url, init = {}) => baseFetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, options.signal]) : options.signal }) : baseFetch } : {}) }
}
const typeFormat = (options = {}) => {
   const type = options.type === 'audio' ? 'audio' : 'video'
   const format = String(options.format || (type === 'audio' ? 'mp3' : 'mp4')).trim().toLowerCase().replace(/^\./, '')
   if (type === 'audio' && !['mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac'].includes(format)) throw downloaderError('DOWNLOADER_BAD_FORMAT', 'Format audio: mp3, wav, m4a, ogg, opus, flac.')
   if (type === 'video' && !['mp4', 'webm', 'mkv'].includes(format)) throw downloaderError('DOWNLOADER_BAD_FORMAT', 'Format video: mp4, webm, mkv.')
   return { type, format }
}

export const resolveYouTubeDownload = (input, options = {}) => queued(async () => {
   const url = youtubeDownloaderUrl(input), { type, format } = typeFormat(options), providers = options.providers || {}, errors = []
   const real = providers.real || realY2mate, vidsave = typeof providers.vidsave === 'function' ? providers.vidsave : providers.vidsave?.vidSave || vidSave, legacy = providers.legacy || y2mate, hub = providers.hub || ytDownloaderHub
   const qualityValue = String(options.quality || '').toLowerCase(), bitrateValue = String(options.bitrate || (type === 'audio' && qualityValue !== 'list' ? options.quality : '') || '').toLowerCase()
   const requestedQuality = type === 'video' ? (qualityValue && !['auto', 'highest'].includes(qualityValue) ? qualityValue : (qualityValue === 'highest' ? '2160p' : undefined)) : undefined
   const requestedBitrate = type === 'audio' && bitrateValue && !['auto', 'highest'].includes(bitrateValue) ? bitrateValue : undefined
   const realOptions = { ...options, type, format, quality: requestedQuality, bitrate: requestedBitrate || (type === 'audio' && bitrateValue === 'highest' ? (format === 'mp3' ? '320k' : '128k') : undefined) }
   try {
      const data = await real.resolve(url, realOptions)
      return normalize(data, { type, format, provider: 'real-y2mate', quality: requestedQuality })
   } catch (error) { if (error?.code === 'DOWNLOADER_BAD_FORMAT' && !((type === 'audio' && format === 'mp3') || (type === 'video' && format === 'mp4'))) throw error; errors.push(error) }
   if ((type === 'audio' && format === 'mp3') || (type === 'video' && format === 'mp4')) {
      try {
         const rawQuality = type === 'audio' ? (bitrateValue || 'auto') : (qualityValue || 'auto')
         const quality = type === 'audio' && !['auto', 'highest'].includes(rawQuality) ? rawQuality.replace(/(?:kbps|k)$/i, '') : rawQuality
         const result = await vidsave(url, { type, quality, ...vidSaveOptions(options) })
         const data = result?.data
         const selected = data?.selected_resource || {}
         const selectedFormat = String(selected.format || '').toLowerCase().split('/').at(-1).replace(/^x-/, '').replace(/^mpeg$/, 'mp3')
         if (selectedFormat && selectedFormat !== format) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'VidSave tidak menyediakan format yang diminta.')
         return normalize({ downloadUrl: data?.download?.download_url, title: data?.metadata?.title, duration: data?.metadata?.duration, type, format: selectedFormat || format, quality: selected.quality, availableQualities: data?.available_qualities, provider: 'vidsave' }, { type, format, provider: 'vidsave' })
      } catch (error) { errors.push(error) }
   }
   const viaY2mate = async () => normalize(await legacy(url, { format, timeoutMs: options.timeoutMs || 90000, signal: options.signal }), { type, format, provider: 'y2mate' })
   const viaHub = async () => normalize(await hub.download(url, undefined, { ...options, type, format, quality: qualityValue === 'highest' ? '2160p' : qualityValue === 'auto' ? undefined : options.quality }), { type, format, provider: 'ytdownloaderhub', quality: requestedQuality })
   const main = format === (type === 'audio' ? 'mp3' : 'mp4'), attempts = [...(main ? [viaY2mate] : []), ...(main || format === 'm4a' ? [viaHub] : [])]
   // Y2Mate always answers with 720p MP4 (or the source's best below it), so any other quality asks the Hub first.
   if (requestedQuality && !/^720p?$/.test(requestedQuality)) attempts.reverse()
   for (const attempt of attempts) {
      try { return await attempt() } catch (error) { errors.push(error); if (options.signal?.aborted) break }
   }
   // SaveFrom only speaks MP4/MP3, so it is the last fallback for those formats.
   if (main && !options.signal?.aborted) {
      try {
         const data = await (providers.savefrom || savefrom)(url, { ...options, type, format, quality: type === 'audio' ? requestedBitrate || (bitrateValue === 'highest' ? 'highest' : undefined) : requestedQuality || (qualityValue === 'highest' ? 'highest' : undefined) })
         return normalize(data, { type, format, provider: 'savefrom', quality: requestedQuality })
      } catch (error) { errors.push(error) }
   }
   throw fallbackError(errors, 'Semua provider YouTube gagal.')
})

const normalizeSearchItem = (item, source) => {
   const id = youtubeDownloaderId(item.url || item.id || item.videoId)
   const type = item.type === 'stream' || item.type === 'video' || item.type === 'videos' ? 'stream' : item.type || (id ? 'stream' : null)
   const seconds = number(item.seconds ?? item.duration?.seconds ?? item.duration)
   let url = null
   try { url = youtubeDownloaderItemUrl({ type, url: item.url, id: item.id, videoId: item.videoId }) } catch { /* skip unsafe provider URL */ }
   return { type, id, url: url || (id ? `https://www.youtube.com/watch?v=${id}` : null), title: text(item.title, 250) || null, thumbnail: text(item.thumbnailUrl || item.thumbnail || item.image, 2048) || null, uploader: text(item.uploaderName || item.author?.name, 160) || null, seconds, timestamp: text(item.timestamp || item.duration?.timestamp, 30) || downloaderTimestamp(seconds), views: number(item.viewCount ?? item.views), ago: text(item.uploadDate || item.ago, 80) || null, source }
}
export const searchYouTube = async (query, options = {}) => {
   const value = text(query, 200)
   if (!value) throw downloaderError('DOWNLOADER_BAD_INPUT', 'Kata pencarian YouTube diperlukan.')
   const providers = options.providers || {}, real = providers.real || realY2mate, fallback = providers.searchFallback
   let realResult, realError
   try {
      realResult = await real.search(value, options)
      const rawVideos = Array.isArray(realResult.videos) ? realResult.videos : (realResult.items || []).filter(item => ['stream', 'video', 'videos'].includes(item.type))
      if (realResult.items?.length && rawVideos.length) {
         const items = realResult.items.map(item => normalizeSearchItem(item, 'real-y2mate'))
         return { all: items, videos: items.filter(item => item.type === 'stream'), channels: items.filter(item => item.type === 'channel'), playlists: items.filter(item => item.type === 'playlist'), nextPageToken: realResult.nextPageToken || null, hasNextPage: realResult.hasNextPage === true, source: 'real-y2mate' }
      }
   } catch (error) { realError = error }
   try {
      const search = fallback || (await import('yt-search')).default
      const data = await search(value)
      const raw = Array.isArray(data?.all) ? data.all : Array.isArray(data?.videos) ? data.videos : []
      const items = raw.slice(0, options.limit || 10).map(item => normalizeSearchItem(item, 'yt-search')).filter(item => item.url)
      if (items.length) return { all: items, videos: items.filter(item => item.type === 'stream'), channels: items.filter(item => item.type === 'channel'), playlists: items.filter(item => item.type === 'playlist'), nextPageToken: null, hasNextPage: false, source: 'yt-search' }
   } catch (error) { if (!realError) realError = error }
   if (realResult?.items?.length) {
      const items = realResult.items.map(item => normalizeSearchItem(item, 'real-y2mate'))
      return { all: items, videos: items.filter(item => item.type === 'stream'), channels: items.filter(item => item.type === 'channel'), playlists: items.filter(item => item.type === 'playlist'), nextPageToken: realResult.nextPageToken || null, hasNextPage: realResult.hasNextPage === true, source: 'real-y2mate' }
   }
   if (realError) throw realError
   return { all: [], videos: [], channels: [], playlists: [], nextPageToken: null, hasNextPage: false, source: null }
}
export const getYouTubePlaylist = (input, options = {}) => (options.providers?.real || realY2mate).playlist(input, options)
export const getYouTubeQualities = async (input, options = {}) => {
   const url = youtubeDownloaderUrl(input), type = options.type === 'audio' ? 'audio' : 'video', providers = options.providers || {}, errors = []
   const vidsave = providers.vidsaveParse || providers.vidsave?.parseVidSave || parseVidSave, hub = providers.hub || ytDownloaderHub
   try {
      const data = await vidsave(url, vidSaveOptions(options))
      const available = data?.available_qualities?.[type]
      if (Array.isArray(available) && available.length) return { type, qualities: [...new Set(available.filter(value => typeof value === 'string'))], source: 'vidsave' }
   } catch (error) { errors.push(error) }
   try {
      const data = await hub.info(url, options)
      const optionsList = Array.isArray(data?.options) ? data.options : []
      const qualities = [...new Set(optionsList.filter(item => item.kind === type && (item.quality || item.qualityLabel)).map(item => item.quality || item.qualityLabel))]
      if (qualities.length) return { type, qualities, source: 'ytdownloaderhub' }
   } catch (error) { errors.push(error) }
   if (errors.length) throw fallbackError(errors, 'Kualitas YouTube tidak tersedia.')
   return { type, qualities: [], source: null }
}
export const getYouTubeInfo = async (input, options = {}) => {
   const id = youtubeDownloaderId(input)
   if (!id) throw downloaderError('DOWNLOADER_BAD_URL', 'Gunakan URL YouTube/Shorts atau ID video 11 karakter.')
   const providers = options.providers || {}, real = providers.real || realY2mate, hub = providers.hub || ytDownloaderHub, errors = []
   try { const data = await real.videoInfo(id, options); if (data?.title || data?.authorName || data?.thumbnailUrl) return { ...data, id, source: 'real-y2mate' } } catch (error) { errors.push(error) }
   try { const data = await hub.info(youtubeDownloaderUrl(id), options); return { id, url: youtubeDownloaderUrl(id), title: data.title, authorName: data.uploader, thumbnailUrl: data.thumbnail, duration: data.duration, options: data.options, source: 'ytdownloaderhub' } } catch (error) { errors.push(error) }
   try { const data = await searchYouTube(id, options); const item = data.videos.find(video => video.id === id); if (item) return { id, url: item.url, title: item.title, authorName: item.uploader, thumbnailUrl: item.thumbnail, duration: item.seconds, source: item.source } } catch (error) { errors.push(error) }
   throw fallbackError(errors, 'Metadata YouTube tidak tersedia.')
}

const media = (value, type = 'video', extra = {}) => {
   const url = safeUrl(value)
   return url ? { type, url, ...extra } : null
}
// Each platform's own public page or API comes first; third-party sites are only fallbacks.
const DIRECT = { facebook, instagram, pinterest, reddit, twitter }
const direct = (platform, options) => options.providers?.[platform] || DIRECT[platform]

// TikWM shape for both sources, so the TikTok command and the shared resolver read the same fields.
export const resolveTikTok = async (input, options = {}) => {
   const call = { timeoutMs: options.timeoutMs || 20000, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) }
   const errors = []
   // TikWM first (richest metadata), then SaveTik, then SnapTik; each returns
   // the same TikWM shape, including images[] for album/slideshow posts.
   const attempts = [
      async () => {
         const data = await (options.providers?.tiktok || tikwm)(input, call)
         if (!data || typeof data !== 'object') throw downloaderError('DOWNLOADER_UNAVAILABLE', 'TikTok tidak mengembalikan informasi.', { provider: 'tikwm' })
         return { ...data, source: 'tikwm' }
      },
      async () => {
         const data = await (options.providers?.tiktokFallback || savetik)(input, call), images = (data?.photos || []).map(item => item.downloadUrl).filter(Boolean)
         if (!data?.videoUrl && !images.length) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'SaveTik tidak mengembalikan media.', { provider: 'savetik' })
         return { title: data.title, cover: data.thumbnail, music: data.mp3Url || undefined, ...(images.length ? { images } : { play: data.videoUrl }), source: 'savetik' }
      },
      async () => {
         const data = await (options.providers?.snaptik || options.providers?.tiktokFallback2 || snaptik)(input, call)
         if (!data?.images?.length && !data?.play && !data?.hdplay && !data?.wmplay) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'SnapTik tidak mengembalikan media.', { provider: 'snaptik' })
         return { ...data, source: 'snaptik' }
      }
   ]
   for (const attempt of attempts) {
      try { return await attempt() } catch (error) { errors.push(error); if (options.signal?.aborted) throw error }
   }
   const meaningful = errors.find(error => error?.code === 'DOWNLOADER_PRIVATE') || errors.find(error => error?.code === 'DOWNLOADER_BLOCKED')
   if (meaningful) throw meaningful
   throw fallbackError(errors, 'TikWM, SaveTik, dan SnapTik tidak dapat memproses tautan TikTok ini.')
}
const tiktokDownload = async (url, options) => {
   const data = await resolveTikTok(url, options)
   const items = options.type === 'audio' ? [media(data.music, 'audio')] : Array.isArray(data.images) && data.images.length ? data.images.map(value => media(value, 'image')) : [media(data.hdplay || data.play, 'video')]
   if (!items.some(Boolean)) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'TikTok tidak mengembalikan media.')
   return { platform: 'tiktok', source: data.source, title: text(data.title, 250) || null, media: items.filter(Boolean) }
}

// Facebook's own page, then FDownloader.net, then fdown.vn. A private page source is parsed locally first
// and is only ever sent to the site the user agreed to.
const facebookProvider = async (method, input, options) => {
   const quality = method === 'download' && options.type !== 'audio' ? String(options.quality || '').toLowerCase() : '', errors = []
   const wanted = /^(?:highest|[248]k)$/.test(quality) ? Infinity : Number(quality.match(/\d{3,4}/)?.[0]) || 0
   const page = direct('facebook', options)
   let nearest
   for (const provider of [page, options.providers?.fdownloader || fDownloader, ...(options.html ? [] : [options.providers?.fdown || fdown])]) {
      try {
         const data = await provider[method](input, options)
         // The page has no 1080p MP4 with sound; the other sites can render one.
         if (provider === page && wanted > (parseInt(data.media?.[0]?.quality, 10) || Infinity)) { nearest = data; continue }
         return data
      } catch (error) {
         if (nearest && !options.signal?.aborted) continue
         errors.push(error)
         if (options.signal?.aborted || ['DOWNLOADER_BAD_URL', 'DOWNLOADER_BAD_INPUT', 'DOWNLOADER_PRIVATE'].includes(error?.code)) throw error
      }
   }
   if (nearest) return nearest
   const [first, ...others] = errors, specific = errors.find(error => error?.code && error.code !== 'DOWNLOADER_UNAVAILABLE') || first
   throw downloaderError(specific?.code || 'DOWNLOADER_UNAVAILABLE', [first?.message, ...others.map(error => `Cadangan: ${error?.message}`)].join('\n'), { provider: specific?.provider, status: specific?.status, cause: specific })
}
export const getSocialDownloadInfo = async (input, options = {}) => {
   const platform = ytDownloaderHub.detect(input)
   if (platform === 'tiktok') {
      const url = new URL(downloaderUrl(input, undefined, { httpsOnly: false })); url.protocol = 'https:'
      const data = await resolveTikTok(url.href, options)
      return { platform, title: text(data.title, 250) || null, uploader: text(data.author?.nickname || data.author?.unique_id, 160) || null, duration: number(data.duration), thumbnail: safeUrl(data.cover || data.origin_cover), options: [data.music ? { formatId: 'audio:mp3', kind: 'audio', ext: 'mp3', label: 'Audio • MP3' } : null, data.hdplay || data.play ? { formatId: 'video:mp4', kind: 'video', ext: 'mp4', label: 'Video • MP4' } : null].filter(Boolean), source: data.source }
   }
   if (platform === 'facebook') return facebookProvider('info', input, options)
   if (platform === 'youtube') {
      try { return await (options.providers?.hub || ytDownloaderHub).info(input, options) }
      catch (error) {
         try {
            const data = await (options.providers?.real || realY2mate).videoInfo(input, options)
            return { platform, title: data.title, uploader: data.authorName, duration: data.duration ?? null, thumbnail: data.thumbnailUrl, options: [], source: 'real-y2mate' }
         } catch { throw error }
      }
   }
   const provider = direct(platform, options)
   try { if (provider) return await provider.info(input, options) }
   catch (error) {
      if (options.signal?.aborted || error?.code === 'DOWNLOADER_PRIVATE') throw error
      try { return await (options.providers?.hub || ytDownloaderHub).info(input, options) } catch { throw error }
   }
   return (options.providers?.hub || ytDownloaderHub).info(input, options)
}
export const resolveSocialDownload = async (input, options = {}) => {
   const hub = options.providers?.hub || ytDownloaderHub, platform = ytDownloaderHub.detect(input)
   if (!platform) throw downloaderError('DOWNLOADER_BAD_URL', 'Platform belum didukung. Gunakan URL Facebook, Instagram, X/Twitter, Pinterest, Reddit, TikTok atau YouTube.')
   if (platform === 'youtube') {
      const data = await resolveYouTubeDownload(input, options)
      return { platform, source: data.source, title: data.title, duration: data.duration, media: [{ type: data.type, url: data.downloadUrl, format: data.format, quality: data.quality }] }
   }
   if (platform === 'facebook') return queued(() => facebookProvider('download', input, options))
   return queued(async () => {
      const url = new URL(downloaderUrl(input, undefined, { httpsOnly: false })); url.protocol = 'https:'
      const requestedType = options.type === 'audio' ? 'audio' : 'video', format = options.format || (requestedType === 'audio' ? 'mp3' : 'mp4'), errors = []
      const hubDownload = async () => {
         const info = await hub.info(url.href, options)
         const select = hub.selectFormat || ytDownloaderHub.selectFormat
         let selected = select(info.options, { type: requestedType, format, quality: options.quality, formatId: options.formatId })
         if (!selected && requestedType === 'audio' && !options.formatId) {
            if (format === 'mp3') selected = select(info.options, { type: 'audio', format: 'm4a' })
            if (!selected) selected = select(info.options, { type: 'video', format: 'mp4', quality: options.quality })
         }
         if (!selected) throw downloaderError('DOWNLOADER_BAD_FORMAT', 'Format yang diminta tidak tersedia dari provider.', { provider: 'ytdownloaderhub' })
         const job = await hub.download(url.href, selected.formatId, options)
         const kind = selected.kind || (selected.formatId?.startsWith('video:') ? 'video' : selected.formatId?.startsWith('audio:') ? 'audio' : requestedType)
         const item = media(job.downloadUrl, kind, { format: selected.ext, quality: selected.quality, filename: job.filename })
         if (!item) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider tidak memberikan tautan media yang valid.', { provider: 'ytdownloaderhub' })
         return { platform, source: 'ytdownloaderhub', title: info.title, duration: info.duration, thumbnail: info.thumbnail, media: [item], options: info.options }
      }
      if (platform === 'tiktok') return tiktokDownload(url.href, options)
      for (const attempt of [() => direct(platform, options).download(url.href, { ...options, type: requestedType, format }), hubDownload]) {
         try { return await attempt() }
         catch (error) { errors.push(error); if (options.signal?.aborted || error?.code === 'DOWNLOADER_PRIVATE') break }
      }
      // The platform's own answer explains the problem better than the fallback site.
      throw fallbackError(errors.slice(0, 1), `Tidak ada provider ${platform} yang berhasil.`)
   })
}
