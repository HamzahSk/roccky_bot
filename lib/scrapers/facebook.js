// Public Facebook videos and reels in one file, read from the data inside Facebook's own page.
// Progressive MP4 (SD/HD) has sound; higher resolutions exist only as separate video and audio tracks.
import * as cheerio from 'cheerio'
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'facebook'
const NAME = 'Facebook'
const HOSTS = ['facebook.com', 'fb.watch', 'fb.com']
const PAGE_HEADERS = {
   'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
   accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9',
   'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-user': '?1', 'upgrade-insecure-requests': '1'
}

const fail = (code, message, extra = {}) => Object.assign(new Error(message, extra.cause ? { cause: extra.cause } : undefined), { name: 'DownloaderError', code, provider: PROVIDER, status: extra.status })
// A refusal is about this server; anything else is about the post.
const missing = (status, message) => [403, 429].includes(status) ? fail('DOWNLOADER_BLOCKED', `${NAME} menolak permintaan dari server ini (${status}).`, { status }) : fail('DOWNLOADER_UNAVAILABLE', message, { status })
const text = (value, max = 250) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || null : null
const mediaUrl = value => { try { const url = publicUrl(value, { maxLength: 8192 }); return url.protocol === 'https:' ? url.href : null } catch { return null } }
const allowed = url => url.protocol === 'https:' && !url.port && HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
const load = async (address, options = {}, headers = PAGE_HEADERS) => {
   let url = String(address), result
   try {
      result = await fetchBuffer(url, {
         headers, timeoutMs: positiveInt(options.timeoutMs, 20000, 120000), maxBytes: 8 * 1024 * 1024, maxRedirects: 6, signal: options.signal, fetchImpl: options.fetchImpl, readErrorBody: true,
         validateRedirect: target => {
            if (!allowed(target)) throw fail('DOWNLOADER_UNAVAILABLE', `${NAME} mengalihkan permintaan ke host yang tidak diizinkan.`)
            return url = target.href
         }
      })
   } catch (cause) {
      if (cause?.name === 'DownloaderError') throw cause
      if (['TimeoutError', 'AbortError'].includes(cause?.name)) throw fail('DOWNLOADER_TIMEOUT', `${NAME} tidak merespons tepat waktu.`, { cause })
      throw fail('DOWNLOADER_UNAVAILABLE', `${NAME} tidak dapat dihubungi.`, { cause })
   }
   return { url, status: result.status, body: result.buffer.toString('utf8') }
}
const pageJson = html => [...html.matchAll(/<script\b[^>]*type="application\/json"[^>]*>([^]*?)<\/script>/g)].flatMap(match => { try { return [JSON.parse(match[1])] } catch { return [] } })
const walk = (value, visit) => {
   if (!value || typeof value !== 'object') return
   if (!Array.isArray(value)) visit(value)
   for (const child of Object.values(value)) walk(child, visit)
}
// Closest quality at or below the request; 720p when none is given.
const pick = (list, quality) => {
   const value = String(quality || '').toLowerCase(), target = value === 'highest' ? Infinity : { '2k': 1440, '4k': 2160 }[value] || Number(value.match(/\d{3,4}/)?.[0]) || 720
   const sorted = [...list].sort((a, b) => (b.height || 0) - (a.height || 0))
   return sorted.find(item => (item.height || 0) <= target) || sorted.at(-1)
}

const videoId = url => url.searchParams.get('v')?.match(/^\d+$/)?.[0] || url.pathname.match(/\/(?:reel|videos(?:\/[^/]+)?)\/(\d+)/)?.[1] || null
// The signed URL names its own encoding, e.g. "dash_h264-basic-gen2_720p".
const heightOf = (url, fallback) => {
   try { return Number(JSON.parse(Buffer.from(new URL(url).searchParams.get('efg'), 'base64').toString('utf8')).vencode_tag.match(/_(\d{3,4})p/)[1]) || fallback } catch { return fallback }
}
export const parseFacebookPage = (html, id = null) => {
   const videos = new Map(), details = new Map(), audio = new Map(), owners = new Map()
   for (const data of pageJson(String(html || ''))) walk(data, item => {
      const key = String(item.id || '')
      if (key && (item.browser_native_sd_url || item.browser_native_hd_url) && !videos.has(key)) videos.set(key, item)
      if (key && (item.playable_duration_in_ms || item.length_in_second || item.thumbnailImage || item.preferred_thumbnail || item.owner?.name)) details.set(key, { ...item, ...details.get(key) })
      if (item.video_owner?.name && item.playback_video?.id) owners.set(String(item.playback_video.id), item.video_owner.name)
      if (item.video_id && Array.isArray(item.representations)) {
         const track = item.representations.filter(value => value?.mime_type === 'audio/mp4' && mediaUrl(value.base_url)).sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0]
         // A listed video without an audio track is silent, not unknown.
         if (track || !audio.has(String(item.video_id))) audio.set(String(item.video_id), track || null)
      }
   })
   // Reel pages also carry the next reels, so a known id must match exactly.
   const key = id || videos.keys().next().value, video = videos.get(key)
   if (!video) return null
   const variants = [[video.browser_native_hd_url, 720], [video.browser_native_sd_url, 360]].flatMap(([value, fallback]) => mediaUrl(value) ? [{ url: mediaUrl(value), height: heightOf(value, fallback) }] : [])
   const detail = details.get(key) || {}, $ = cheerio.load(String(html).match(/<head\b[^]*?<\/head>/i)?.[0] || ''), track = audio.get(key)
   const title = $('meta[property="og:title"]').attr('content') || $('title').text()
   return {
      id: key, title: text(title.replace(/^(?:[\d.,]+[KMB]? (?:views|reactions|shares|comments)(?: · )?)+ \| /, '')), uploader: text(owners.get(key) || detail.owner?.name, 160),
      duration: detail.length_in_second || detail.playable_duration_in_ms / 1000 || null, thumbnail: mediaUrl(detail.thumbnailImage?.uri || detail.preferred_thumbnail?.image?.uri || $('meta[property="og:image"]').attr('content')),
      variants, hasAudio: track !== null, audio: track ? { url: mediaUrl(track.base_url), bitrate: Math.round(track.bandwidth / 1000) || null } : null
   }
}
const read = async (input, options) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Facebook yang valid.') }
   url.protocol = 'https:'
   if (!allowed(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Facebook yang valid.')
   // options.html is a page source the user saved; it is parsed here and not uploaded.
   const page = options.html ? { url: url.href, body: String(options.html) } : await load(url, options)
   const video = parseFacebookPage(page.body, videoId(new URL(page.url)) || videoId(url))
   if (!video?.variants.length) throw missing(page.status, /\/(?:login|checkpoint)/.test(new URL(page.url).pathname) ? 'Facebook meminta login untuk tautan ini.' : 'Video Facebook tidak ditemukan atau tidak publik.')
   return video
}
const describe = video => ({
   platform: PROVIDER, id: video.id, title: video.title, uploader: video.uploader, duration: video.duration, thumbnail: video.thumbnail, source: PROVIDER,
   options: [
      ...video.variants.map(({ height }) => ({ formatId: `video:${height}`, kind: 'video', ext: 'mp4', quality: `${height}p`, qualityHeight: height, hasAudio: video.hasAudio, label: `MP4 ${height}p`, render: false })),
      ...(video.audio ? [{ formatId: 'audio:original', kind: 'audio', ext: 'm4a', quality: 'original', bitrate: video.audio.bitrate, label: 'M4A asli', render: false }] : [])
   ]
})
export const facebookInfo = async (input, options = {}) => describe(await read(input, options))
export const facebookDownload = async (input, options = {}) => {
   const wantsAudio = options.type === 'audio' || options.formatId === 'audio:original'
   if (!wantsAudio && options.format && options.format !== 'mp4') throw fail('DOWNLOADER_BAD_FORMAT', 'Video Facebook hanya tersedia sebagai MP4.')
   const video = await read(input, options), info = describe(video)
   if (options.formatId && !info.options.some(item => item.formatId === options.formatId)) throw fail('DOWNLOADER_BAD_FORMAT', 'Format yang diminta tidak tersedia untuk video ini.')
   if (wantsAudio && video.audio) return { ...info, media: [{ type: 'audio', url: video.audio.url, format: 'm4a', quality: 'original', formatId: 'audio:original' }] }
   if (wantsAudio && !video.hasAudio) throw fail('DOWNLOADER_BAD_FORMAT', 'Video Facebook ini tidak punya audio.')
   const item = pick(video.variants, wantsAudio ? '360p' : options.formatId?.split(':')[1] || options.quality)
   return { ...info, media: [{ type: 'video', url: item.url, format: 'mp4', quality: `${item.height}p`, formatId: `video:${item.height}` }] }
}
export const facebook = { info: facebookInfo, download: facebookDownload, parse: parseFacebookPage }
