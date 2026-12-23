import { createTaskQueue } from '../runtime.js'
import { nexray, nekolabs } from '../request.js'
import { reelsvideo, tikwm } from './reels.js'
import { y2mate } from './y2mate.js'
import { youtubeToolkit } from './youtube-toolkit.js'
import { parseVidSave, vidSave } from './vidsave.js'
import { realY2mate } from './real-y2mate.js'
import { ytDownloaderHub } from './ytdownloaderhub.js'
import { fdown } from './fdown.js'
import { fDownloader } from './fdownloader.js'
import { extractImages } from './imagetools.js'
import { downloaderError, downloaderNumber, downloaderText, downloaderTimestamp, downloaderUrl, youtubeDownloaderId, youtubeDownloaderItemUrl, youtubeDownloaderUrl } from './downloader-utils.js'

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
   const meaningful = errors.find(error => error?.code === 'DOWNLOADER_BLOCKED') || errors.at(-1)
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
   const real = providers.real || realY2mate, vidsave = typeof providers.vidsave === 'function' ? providers.vidsave : providers.vidsave?.vidSave || vidSave, legacy = providers.legacy || y2mate, toolkit = providers.toolkit || youtubeToolkit, hub = providers.hub || ytDownloaderHub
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
   if (type === 'audio' && format === 'mp3') {
      try { return normalize(await legacy(url, { timeoutMs: options.timeoutMs || 30000, signal: options.signal }), { type, format, provider: 'y2mate-legacy' }) }
      catch (error) { errors.push(error) }
   }
   if (type === 'video' && format === 'mp4') {
      const quality = String(qualityValue === 'highest' ? '2160p' : qualityValue === 'auto' ? '720p' : qualityValue || '720p').replace(/p$/, '')
      if (['360', '480', '720', '1080', '1440', '2160', '4k'].includes(quality)) {
         try {
            const data = await toolkit(url, { quality, timeoutMs: options.timeoutMs || 15000, maxPolls: options.maxPolls || 10, pollIntervalMs: options.pollIntervalMs || 2000, signal: options.signal })
            return normalize(data?.result, { type, format, provider: 'youtubetoolkit', quality: options.quality || '720p' })
         } catch (error) { errors.push(error) }
      }
   }
   if ((type === 'audio' && ['mp3', 'm4a'].includes(format)) || (type === 'video' && format === 'mp4')) {
      try {
         const data = await hub.download(url, undefined, { ...options, type, format, quality: qualityValue === 'highest' ? '2160p' : qualityValue === 'auto' ? undefined : options.quality })
         return normalize(data, { type, format, provider: 'ytdownloaderhub', quality: requestedQuality })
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
const inferType = value => /\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(value || '') ? 'image' : /\.(?:mp3|m4a|ogg|opus|wav)(?:\?|$)/i.test(value || '') ? 'audio' : 'video'
const legacySocial = async (platform, url, options) => {
   const providers = options.providers || {}, timeoutMs = options.timeoutMs || 15000
   if (platform === 'instagram') {
      const call = providers.instagram || reelsvideo
      const data = await call(url, { timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
      const items = (Array.isArray(data?.media) ? data.media : []).map(item => media(item.url, item.type || inferType(item.url))).filter(Boolean)
      if (!items.length) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Instagram lama tidak mengembalikan media.')
      return { platform, source: 'reelsvideo', title: text(data.username, 160) || null, media: items }
   }
   if (platform === 'twitter') {
      const call = providers.twitter || nexray
      const data = await call('downloader/twitter', { url }, { timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
      const list = Array.isArray(data?.result?.download_url) ? data.result.download_url : Array.isArray(data?.result) ? data.result : []
      const items = list.map(item => media(item.url, item.type || inferType(item.url))).filter(Boolean)
      if (!data?.status || !items.length) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Twitter lama tidak mengembalikan media.')
      return { platform, source: 'nexray', title: text(data.result?.title, 250) || null, media: items }
   }
   if (platform === 'pinterest') {
      const call = providers.pinterest || nekolabs
      const data = await call('downloader/pinterest', { url }, { timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
      const items = (Array.isArray(data?.result?.medias) ? data.result.medias : []).map(item => media(item.url, item.type || inferType(item.url))).filter(Boolean)
      if (!data?.success || !items.length) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Pinterest lama tidak mengembalikan media.')
      return { platform, source: 'nekolabs', title: text(data.result?.title, 250) || null, media: items }
   }
   if (platform === 'tiktok') {
      const call = providers.tiktok || tikwm
      const data = await call(url, { timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
      const items = options.type === 'audio' ? [media(data?.music, 'audio')] : Array.isArray(data?.images) && data.images.length ? data.images.map(value => media(value, 'image')) : [media(data?.hdplay || data?.play, 'video')]
      const filtered = items.filter(Boolean)
      if (!filtered.length) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'TikTok tidak mengembalikan media.')
      return { platform, source: 'tikwm', title: text(data.title, 250) || null, media: filtered }
   }
   if (platform === 'reddit' && options.type !== 'audio') {
      const call = providers.reddit || extractImages
      const data = await call(url, { timeoutMs, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
      const items = (Array.isArray(data?.images) ? data.images : []).map(item => media(item.url, 'image', { format: item.extension, filename: item.filename })).filter(Boolean)
      if (!items.length) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Reddit tidak mengembalikan gambar.', { provider: 'imagetools' })
      return { platform, source: 'imagetools', title: text(data.title, 250) || null, media: items }
   }
   throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Tidak ada fallback lokal untuk platform ini.')
}

// FDownloader.net first, then fdown.vn. A private page source is only ever sent to the site the user agreed to.
const facebookProvider = async (method, input, options) => {
   try { return await (options.providers?.facebook || fDownloader)[method](input, options) }
   catch (error) {
      if (options.html || options.signal?.aborted || ['DOWNLOADER_BAD_URL', 'DOWNLOADER_BAD_INPUT', 'DOWNLOADER_PRIVATE'].includes(error?.code)) throw error
      try { return await (options.providers?.facebookFallback || fdown)[method](input, options) }
      catch (fallback) {
         if (fallback?.code === 'DOWNLOADER_PRIVATE') throw fallback
         throw downloaderError(error?.code || 'DOWNLOADER_UNAVAILABLE', `${error?.message}\nCadangan: ${fallback?.message}`, { provider: error?.provider, status: error?.status, cause: error })
      }
   }
}
export const getSocialDownloadInfo = async (input, options = {}) => {
   const platform = ytDownloaderHub.detect(input)
   if (platform === 'tiktok') {
      const call = options.providers?.tiktok || tikwm
      const url = new URL(downloaderUrl(input, undefined, { httpsOnly: false })); url.protocol = 'https:'
      const data = await call(url.href, { timeoutMs: options.timeoutMs || 15000, ...(options.signal ? { signal: options.signal } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) })
      if (!data || typeof data !== 'object') throw downloaderError('DOWNLOADER_UNAVAILABLE', 'TikTok tidak mengembalikan informasi.')
      return { platform, title: text(data.title, 250) || null, uploader: text(data.author?.nickname || data.author?.unique_id, 160) || null, duration: number(data.duration), thumbnail: safeUrl(data.cover || data.origin_cover), options: [data.music ? { formatId: 'audio:mp3', kind: 'audio', ext: 'mp3', label: 'Audio • MP3' } : null, data.hdplay || data.play ? { formatId: 'video:mp4', kind: 'video', ext: 'mp4', label: 'Video • MP4' } : null].filter(Boolean), source: 'tikwm' }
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
      const legacy = async () => legacySocial(platform, url.href, options)
      const hubDownload = async () => {
         if (platform === 'tiktok') throw downloaderError('DOWNLOADER_BLOCKED', 'YTDownloaderHub tidak aktif untuk TikTok; gunakan TikWM.', { provider: 'ytdownloaderhub' })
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
      const instagramPost = platform === 'instagram' && /^\/(?:p|tv)\//.test(url.pathname)
      const attempts = platform === 'tiktok' ? [legacy] : platform === 'reddit' ? [hubDownload, legacy] : instagramPost ? [legacy, hubDownload] : [hubDownload, legacy]
      for (const attempt of attempts) {
         try { return await attempt() } catch (error) { if (error?.code === 'DOWNLOADER_BAD_URL') throw error; errors.push(error) }
      }
      throw fallbackError(errors, `Tidak ada provider ${platform} yang berhasil.`)
   })
}
