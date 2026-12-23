import { downloaderError, downloaderHost, downloaderJson, downloaderNumber, downloaderPollOptions, downloaderText, downloaderUrl, downloaderWait } from './downloader-utils.js'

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
const normalizeOption = option => {
   if (!option || typeof option !== 'object') return null
   const formatId = text(option.format_id || option.formatId, 250)
   if (!formatId) return null
   return {
      formatId, label: text(option.label, 200) || null, kind: text(option.kind, 40)?.toLowerCase() || (formatId.startsWith('video:') ? 'video' : formatId.startsWith('audio:') ? 'audio' : null), ext: text(option.ext, 20)?.toLowerCase() || (formatId.startsWith('audio:') ? formatId.slice(6) : formatId.startsWith('video:') && ['mp4', 'webm', 'mkv'].includes(formatId.slice(6)) ? formatId.slice(6) : null),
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
   const sorted = [...list].sort((a, b) => (Number(b.hasAudio === true) - Number(a.hasAudio === true)) || (Number(b.qualityHeight || 0) - Number(a.qualityHeight || 0)))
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
