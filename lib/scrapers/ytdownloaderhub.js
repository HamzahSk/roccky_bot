import { setTimeout as delay } from 'node:timers/promises'
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const DOWNLOADER_API_LIMIT = 512 * 1024
// /api/info took 12-28 seconds in live checks, and render jobs took over a minute.
const DOWNLOADER_REQUEST_TIMEOUT = 45000
const DOWNLOADER_POLL_TIMEOUT = 180000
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
const downloaderHost = value => {
   try { return new URL(downloaderUrl(value, undefined, { httpsOnly: false })).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') } catch { return '' }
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
   timeout: positiveInt(options.pollTimeoutMs, DOWNLOADER_POLL_TIMEOUT, 300000),
   interval: positiveInt(options.pollIntervalMs, DOWNLOADER_POLL_INTERVAL, 10000)
})

// Public YTDownloaderHub API contract from the supplied gist. No account or browser.
export const YT_DOWNLOADER_HUB_SITE = 'https://ytdownloaderhub.com'
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
const headers = { 'user-agent': USER_AGENT, origin: YT_DOWNLOADER_HUB_SITE, referer: `${YT_DOWNLOADER_HUB_SITE}/` }
const TOOLS = [
   { platform: 'youtube', name: 'YouTube Video Downloader', path: '/youtube-video-downloader' },
   { platform: 'youtube-shorts', name: 'YouTube Shorts Downloader', path: '/youtube-shorts-downloader' },
   { platform: 'tiktok', name: 'TikTok Video Downloader', path: '/tiktok-video-downloader' },
   { platform: 'facebook', name: 'Facebook Video Downloader', path: '/facebook-video-downloader' },
   { platform: 'instagram', name: 'Instagram Video Downloader', path: '/instagram-video-downloader' },
   { platform: 'twitter', name: 'Twitter / X Video Downloader', path: '/twitter-video-downloader' },
   { platform: 'pinterest', name: 'Pinterest Video Downloader', path: '/pinterest-video-downloader' },
   { platform: 'reddit', name: 'Reddit Video Downloader', path: '/reddit-video-downloader' }
]
const hostMatches = (host, domain) => host === domain || host.endsWith(`.${domain}`)
const request = (path, options = {}) => downloaderJson(`${YT_DOWNLOADER_HUB_SITE}${path}`, { ...options, provider: 'ytdownloaderhub', headers: { ...headers, ...(options.headers || {}) } })
const post = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body })
const text = (value, max) => downloaderText(value, max)
const number = value => downloaderNumber(value)
const safeUrl = (value, base = YT_DOWNLOADER_HUB_SITE) => {
   if (!value) return null
   try { return downloaderUrl(value, base) } catch { return null }
}
const jobId = value => {
   const id = String(value || '')
   if (!/^[a-f0-9]{32}$/i.test(id)) throw downloaderError('DOWNLOADER_BAD_INPUT', 'ID job harus 32 karakter heksadesimal.', { provider: 'ytdownloaderhub' })
   return id.toLowerCase()
}

export const ytDownloaderHubTools = () => TOOLS.map(tool => ({ ...tool, url: `${YT_DOWNLOADER_HUB_SITE}${tool.path}` }))
export const ytDownloaderHubLimits = () => ({ free: true, accountRequired: false, maxFileMb: 500, maxDurationHours: 2, publicLinksOnly: true, playlist: false, youtubeStatus: 'mostly-paused-upstream-cached-may-work', tiktokStatus: 'not-live' })
export const ytDownloaderHubDetect = value => {
   const host = downloaderHost(value)
   if (!host) return null
   try { if (new URL(downloaderUrl(value, undefined, { httpsOnly: false })).port) return null } catch { return null }
   if (hostMatches(host, 'youtube.com') || hostMatches(host, 'youtu.be') || hostMatches(host, 'youtube-nocookie.com')) return 'youtube'
   if (hostMatches(host, 'tiktok.com')) return 'tiktok'
   if (hostMatches(host, 'facebook.com') || hostMatches(host, 'fb.watch') || hostMatches(host, 'fb.com')) return 'facebook'
   if (hostMatches(host, 'instagram.com') || hostMatches(host, 'instagr.am')) return 'instagram'
   if (hostMatches(host, 'twitter.com') || hostMatches(host, 'x.com') || hostMatches(host, 't.co')) return 'twitter'
   if (hostMatches(host, 'pinterest.com') || hostMatches(host, 'pin.it') || /(^|\.)pinterest\.(?:[a-z]{2}|co\.[a-z]{2})$/.test(host)) return 'pinterest'
   if (hostMatches(host, 'reddit.com') || hostMatches(host, 'redd.it')) return 'reddit'
   return null
}
const normalizePlatformUrl = value => {
   const platform = ytDownloaderHubDetect(value)
   if (!platform) throw downloaderError('DOWNLOADER_BAD_URL', 'Platform belum didukung. Gunakan URL Facebook, Instagram, X/Twitter, Pinterest, Reddit, TikTok atau YouTube.')
   const url = new URL(downloaderUrl(value, undefined, { httpsOnly: false }))
   if (url.port) throw downloaderError('DOWNLOADER_BAD_URL', 'Port khusus tidak diizinkan pada URL platform.')
   return { platform, url: url.href.replace(/^http:/, 'https:') }
}
// The API answers with 'video+audio', 'video-only' or 'audio-only' as well as plain kinds.
const kindOf = (formatId, value = '') => [formatId, value.toLowerCase()].map(item => item.match(/^(?:video|audio)/)?.[0]).find(Boolean) || null
const normalizeOption = option => {
   if (!option || typeof option !== 'object') return null
   const formatId = text(option.format_id || option.formatId, 250)
   if (!formatId) return null
   return {
      formatId, label: text(option.label, 200) || null, kind: kindOf(formatId, text(option.kind, 40)), ext: text(option.ext, 20)?.toLowerCase() || (formatId.startsWith('audio:') ? formatId.slice(6) : formatId.startsWith('video:') && ['mp4', 'webm', 'mkv'].includes(formatId.slice(6)) ? formatId.slice(6) : null),
      quality: text(option.quality_label || option.resolution || option.quality, 80) || null, qualityHeight: number(option.quality_height ?? option.qualityHeight),
      hasAudio: typeof option.has_audio === 'boolean' ? option.has_audio : typeof option.hasAudio === 'boolean' ? option.hasAudio : null, filesize: number(option.filesize), filesizeMb: number(option.filesize_mb ?? option.filesizeMb),
      sizeKind: text(option.size_kind || option.sizeKind, 40) || null, sizeOverLimit: option.size_over_limit === true || option.sizeOverLimit === true
   }
}
const normalizeJob = data => {
   if (!data || typeof data !== 'object' || !data.id) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Provider tidak mengembalikan job unduhan.', { provider: 'ytdownloaderhub' })
   return {
      id: jobId(data.id), status: text(data.status, 40)?.toLowerCase() || 'unknown', stage: text(data.stage, 80) || null,
      progress: number(data.progress), queuePosition: number(data.queue_position), filename: text(data.filename, 160) || null,
      filesize: number(data.filesize ?? data.size), filesizeMb: number(data.filesize_mb), downloadedBytes: number(data.downloaded_bytes),
      downloadUrl: safeUrl(data.download_url), error: text(data.error?.message || data.error, 240) || null
   }
}

export const ytDownloaderHubHealth = async (options = {}) => request('/health', options)
export const ytDownloaderHubInfo = async (input, options = {}) => {
   const { platform, url } = normalizePlatformUrl(input)
   const data = await request('/api/info', { ...options, ...post({ url }) })
   const optionsList = (Array.isArray(data.options) ? data.options : []).map(normalizeOption).filter(Boolean).slice(0, 50)
   return { platform: text(data.platform, 40) || platform, title: text(data.title, 250) || null, uploader: text(data.uploader, 160) || null, duration: number(data.duration), thumbnail: safeUrl(data.thumbnail), options: optionsList }
}
export const ytDownloaderHubSelectFormat = (options = [], { type = 'video', format = type === 'video' ? 'mp4' : 'mp3', quality, formatId } = {}) => {
   if (formatId) return options.find(option => option.formatId === formatId && !option.sizeOverLimit) || null
   const requested = String(format || '').toLowerCase().replace(/^\./, '')
   const list = options.filter(option => !option.sizeOverLimit && (option.kind ? option.kind === type : option.formatId?.startsWith(`${type}:`)) && (!requested || option.ext === requested))
   if (!list.length) return null
   if (type === 'audio') return list.find(option => option.ext === requested) || list[0]
   const qualityHeight = Number(String(quality || '').match(/\d{3,4}/)?.[0] || (String(quality).toLowerCase() === '4k' ? 2160 : 0))
   // The same height comes in several encodings; the smallest is quicker and more likely to fit WhatsApp.
   const sorted = [...list].sort((a, b) => (Number(b.hasAudio === true) - Number(a.hasAudio === true)) || (Number(b.qualityHeight || 0) - Number(a.qualityHeight || 0)) || ((a.filesizeMb ?? Infinity) - (b.filesizeMb ?? Infinity) || 0))
   if (qualityHeight) return sorted.find(option => option.qualityHeight === qualityHeight) || sorted.find(option => option.qualityHeight && option.qualityHeight <= qualityHeight) || sorted.at(-1)
   return sorted.find(option => option.qualityHeight && option.qualityHeight <= 720) || sorted.at(-1)
}
export const ytDownloaderHubStart = async (input, formatId, options = {}) => {
   const { platform, url } = normalizePlatformUrl(input)
   if (platform === 'tiktok') throw downloaderError('DOWNLOADER_BLOCKED', 'YTDownloaderHub tidak aktif untuk TikTok; gunakan downloader TikTok Rocky.', { provider: 'ytdownloaderhub' })
   if (!formatId) throw downloaderError('DOWNLOADER_BAD_FORMAT', 'Pilih format dari informasi video terlebih dahulu.', { provider: 'ytdownloaderhub' })
   const data = await request('/api/download', { ...options, ...post({ url, format_id: formatId }) })
   return normalizeJob(data.job)
}
export const ytDownloaderHubJob = async (id, options = {}) => {
   const data = await request(`/api/jobs/${jobId(id)}`, options)
   return normalizeJob(data.job)
}
export const ytDownloaderHubCancel = async (id, options = {}) => {
   const valid = jobId(id)
   const data = await request(`/api/jobs/${valid}`, { ...options, method: 'DELETE' })
   return data.job ? normalizeJob(data.job) : { id: valid, status: 'cancelled' }
}
export const ytDownloaderHubWait = async (id, options = {}) => {
   const valid = jobId(id), polling = downloaderPollOptions(options), deadline = Date.now() + polling.timeout
   let job = options.initialJob
   while (Date.now() < deadline) {
      if (!job) job = await ytDownloaderHubJob(valid, options)
      if (job.status === 'completed') {
         if (!job.downloadUrl) throw downloaderError('DOWNLOADER_UNAVAILABLE', 'Job selesai tetapi tautan unduhan kosong.', { provider: 'ytdownloaderhub', job })
         return job
      }
      if (['failed', 'cancelled', 'expired'].includes(job.status)) throw downloaderError('DOWNLOADER_UNAVAILABLE', job.error || `Job ${job.status}.`, { provider: 'ytdownloaderhub', job })
      await downloaderWait(Math.min(polling.interval, Math.max(0, deadline - Date.now())), options.signal)
      job = null
   }
   throw downloaderError('DOWNLOADER_TIMEOUT', 'Job unduhan belum selesai sebelum batas waktu.', { provider: 'ytdownloaderhub', job: { id: valid } })
}
export const ytDownloaderHubDownload = async (input, formatId, options = {}) => {
   const { platform, url } = normalizePlatformUrl(input)
   if (platform === 'tiktok') throw downloaderError('DOWNLOADER_BLOCKED', 'YTDownloaderHub tidak aktif untuk TikTok; gunakan downloader TikTok Rocky.', { provider: 'ytdownloaderhub' })
   if (!formatId) {
      const info = await ytDownloaderHubInfo(url, options)
      const selected = ytDownloaderHubSelectFormat(info.options, options)
      if (!selected) throw downloaderError('DOWNLOADER_BAD_FORMAT', 'Format yang diminta tidak tersedia dari provider.', { provider: 'ytdownloaderhub' })
      formatId = selected.formatId
   }
   const started = await ytDownloaderHubStart(url, formatId, options)
   try { return await ytDownloaderHubWait(started.id, { ...options, initialJob: started }) }
   catch (error) {
      if (error.code === 'DOWNLOADER_TIMEOUT') await ytDownloaderHubCancel(started.id, options).catch(() => {})
      throw error
   }
}
export const ytDownloaderHubFileUrl = id => `${YT_DOWNLOADER_HUB_SITE}/api/files/${jobId(id)}`
export const ytDownloaderHub = { tools: ytDownloaderHubTools, limits: ytDownloaderHubLimits, detect: ytDownloaderHubDetect, detectPlatform: ytDownloaderHubDetect, health: ytDownloaderHubHealth, info: ytDownloaderHubInfo, resolve: ytDownloaderHubInfo, selectFormat: ytDownloaderHubSelectFormat, start: ytDownloaderHubStart, startDownload: ytDownloaderHubStart, job: ytDownloaderHubJob, jobStatus: ytDownloaderHubJob, cancel: ytDownloaderHubCancel, cancelJob: ytDownloaderHubCancel, wait: ytDownloaderHubWait, waitJob: ytDownloaderHubWait, download: ytDownloaderHubDownload, fileUrl: ytDownloaderHubFileUrl }
