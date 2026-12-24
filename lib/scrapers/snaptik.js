// TikTok videos, slideshows and audio through SnapTik (snaptik.fi), adapted
// from the standalone snaptik toolkit. Metadata/URL resolution only: unlike
// the toolkit this never downloads media to disk, and it returns the TikWM
// shape ({ title, cover, music, images?, play?, hdplay?, wmplay?, duration?,
// author? }) that downloader.js resolveTikTok already reads, with absent
// fields omitted instead of set to null/undefined.
//
// Provider API (the public endpoint the SnapTik page itself calls):
//   POST https://snaptik.fi/api/tiktok   {"url":"https://vt.tiktok.com/..."}
// The JSON answer carries title/description, cover, duration, author,
// photos[] for slideshows, audio, and download_link with no_watermark_hd /
// no_watermark / watermark_hd / watermark / mp3 / slideshow / zip entries
// (no_watermark is an array of photo URLs for slideshow/album posts).
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'snaptik'
const ORIGIN = 'https://snaptik.fi'
const API_URL = `${ORIGIN}/api/tiktok`
const TOOL_URL = `${ORIGIN}/id/download-tiktok-video`
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
// The API answer is small JSON metadata; media itself is never fetched here.
const RESPONSE_LIMIT = 2 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 20000
const MAX_TIMEOUT_MS = 30000
const MAX_IMAGES = 35

const fail = (code, message, { status, cause } = {}) =>
   Object.assign(new Error(message, cause ? { cause } : undefined), { name: 'DownloaderError', code, provider: PROVIDER, status })

const text = (value, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''

// Input must be an https URL on tiktok.com or a subdomain (www/vm/vt/...).
// A URL pasted inside share text is extracted first, as the toolkit did, but
// http, schemeless, credentialed, ported and lookalike hosts are rejected.
const tiktokUrl = input => {
   const raw = typeof input === 'string' || input instanceof URL ? String(input).trim() : ''
   const embedded = raw.match(/https:\/\/[^\s<>"']+/i)?.[0].replace(/[)\]}>.,;:!?'"`]+$/, '')
   let url
   try { url = publicUrl(embedded || raw, { maxLength: 2048 }) } catch (cause) {
      throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL TikTok HTTPS yang valid (tiktok.com, vm.tiktok.com, atau vt.tiktok.com).', { cause })
   }
   const host = url.hostname.toLowerCase().replace(/\.$/, '')
   if (url.protocol !== 'https:' || url.port || !(host === 'tiktok.com' || host.endsWith('.tiktok.com')))
      throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL TikTok HTTPS yang valid (tiktok.com, vm.tiktok.com, atau vt.tiktok.com).')
   return url.href
}

// Provider-supplied media/cover/avatar links: https public URLs only
// (publicUrl rejects private/local hosts and userinfo; signed query strings
// stay allowed). Invalid entries are dropped, never passed through.
const mediaUrl = value => {
   if (typeof value !== 'string' || !value.trim()) return null
   try {
      const url = publicUrl(value.trim(), { maxLength: 8192 })
      return url.protocol === 'https:' ? url.href : null
   } catch { return null }
}

// A download_link entry is a URL string, an array of them (photos), or an
// object carrying the URL under a url-like key.
const linkValue = value => {
   if (typeof value === 'string') return value
   if (Array.isArray(value)) {
      for (const item of value) { const found = linkValue(item); if (found) return found }
      return null
   }
   if (value && typeof value === 'object')
      for (const key of ['url', 'download_url', 'play_url', 'src', 'href']) if (typeof value[key] === 'string') return value[key]
   return null
}
const mediaLink = value => mediaUrl(linkValue(value))

const imageUrls = data => {
   const links = data.download_link && typeof data.download_link === 'object' ? data.download_link : {}
   const sources = [data.photos, data.images, links.photos, links.images, Array.isArray(links.no_watermark) ? links.no_watermark : null]
   for (const source of sources) {
      if (!Array.isArray(source)) continue
      const images = [...new Set(source.map(item => mediaLink(item)).filter(Boolean))].slice(0, MAX_IMAGES)
      if (images.length) return images
   }
   return []
}

const authorOf = data => {
   const raw = data.author && typeof data.author === 'object' ? data.author : {}
   const author = {}
   const nickname = text(raw.nickname || data.artist, 160)
   const uniqueId = text(raw.unique_id || raw.uniqueId, 160)
   const avatar = mediaUrl(raw.avatar || raw.avatarThumb || raw.avatar_thumb)
   if (nickname) author.nickname = nickname
   if (uniqueId) author.unique_id = uniqueId
   if (avatar) author.avatar = avatar
   return Object.keys(author).length ? author : null
}

const durationOf = value => {
   if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null
   const seconds = Number(value)
   return Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 ? seconds : null
}

// Classify a provider failure from its message/code without ever echoing the
// provider body back to the caller.
const providerFailure = (payload, status) => {
   const hint = `${text(payload?.code, 80)} ${text(typeof payload?.error === 'string' ? payload.error : payload?.message, 300)}`.toLowerCase()
   if (/private|login|log in|not public/.test(hint))
      return fail('DOWNLOADER_PRIVATE', 'Konten TikTok ini privat atau membutuhkan login.', { status })
   if (/captcha|blocked|rate.?limit|too many|cloudflare|verify/.test(hint) || [401, 403, 429].includes(status))
      return fail('DOWNLOADER_BLOCKED', 'SnapTik menolak permintaan dari server ini.', { status })
   return fail('DOWNLOADER_UNAVAILABLE', 'SnapTik tidak dapat memproses tautan TikTok ini.', { status })
}

// Pure parser for the SnapTik API payload, exported for offline tests.
export const parseSnapTikResponse = (payload, status) => {
   if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      throw fail('DOWNLOADER_UNAVAILABLE', 'SnapTik mengembalikan respons yang tidak valid.', { status })
   if (payload.error || payload.success === false || /^(error|failed?)$/i.test(text(payload.status, 20)))
      throw providerFailure(payload, status)
   // The API answers with the media object itself; tolerate a data/result
   // wrapper if the provider ever adds one.
   const data = payload.download_link || payload.photos || payload.title || payload.description
      ? payload
      : [payload.data, payload.result].find(value => value && typeof value === 'object' && !Array.isArray(value)) || payload
   if (data !== payload && (data.error || data.success === false)) throw providerFailure(data, status)

   const links = data.download_link && typeof data.download_link === 'object' ? data.download_link : {}
   const images = imageUrls(data)
   const result = {}
   const title = text(data.title || data.description, 500)
   const cover = mediaUrl(data.cover) || mediaUrl(data.origin_cover) || mediaLink(links.thumbnail) || mediaUrl(data.thumbnail) ||
      (Array.isArray(data.cover_alternates) ? data.cover_alternates.map(mediaUrl).find(Boolean) : null)
   const music = mediaLink(links.mp3) || mediaLink(data.audio)
   if (title) result.title = title
   if (cover) result.cover = cover
   if (music) result.music = music
   if (images.length) {
      // Slideshow/album: images are the media; video links (including the
      // rendered slideshow MP4 and the photos ZIP) are not mixed in.
      result.images = images
   } else {
      const hdplay = mediaLink(links.no_watermark_hd)
      const play = mediaLink(links.no_watermark) || mediaLink(links.slideshow) || mediaLink(data.download_slideshow_link) || mediaLink(data.slideshow_link)
      const wmplay = mediaLink(links.watermark_hd) || mediaLink(links.watermark)
      if (play) result.play = play
      if (hdplay) result.hdplay = hdplay
      if (wmplay) result.wmplay = wmplay
      if (!play && !hdplay && !wmplay)
         throw fail('DOWNLOADER_UNAVAILABLE', 'SnapTik tidak mengembalikan tautan media yang valid.', { status })
   }
   const duration = durationOf(data.duration)
   const author = authorOf(data)
   if (duration != null) result.duration = duration
   if (author) result.author = author
   return result
}

export const snaptik = async (input, options = {}) => {
   const url = tiktokUrl(input)
   const { fetchImpl, signal } = options || {}
   if (fetchImpl !== undefined && typeof fetchImpl !== 'function')
      throw fail('DOWNLOADER_BAD_INPUT', 'fetchImpl harus berupa fungsi fetch.')
   if (signal?.aborted) throw fail('DOWNLOADER_TIMEOUT', 'Permintaan SnapTik dibatalkan.')
   let result
   try {
      result = await fetchBuffer(API_URL, {
         method: 'POST',
         headers: {
            'user-agent': USER_AGENT,
            accept: 'application/json',
            'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
            'content-type': 'application/json',
            origin: ORIGIN,
            referer: TOOL_URL
         },
         body: JSON.stringify({ url }),
         maxBytes: RESPONSE_LIMIT,
         timeoutMs: positiveInt(options?.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
         signal,
         fetchImpl,
         readErrorBody: true,
         // Redirect hops are already public-URL validated by the transport;
         // additionally refuse an https downgrade.
         validateRedirect: target => {
            if (target.protocol !== 'https:') throw fail('DOWNLOADER_UNAVAILABLE', 'SnapTik mengalihkan permintaan ke URL yang tidak aman.')
            return target
         }
      })
   } catch (cause) {
      if (cause?.name === 'DownloaderError') throw cause
      if (signal?.aborted || ['TimeoutError', 'AbortError'].includes(cause?.name))
         throw fail('DOWNLOADER_TIMEOUT', 'SnapTik tidak merespons tepat waktu.', { cause })
      if (cause?.code === 'DOWNLOAD_LIMIT')
         throw fail('DOWNLOADER_UNAVAILABLE', 'Respons SnapTik melebihi batas ukuran yang diizinkan.', { cause })
      throw fail('DOWNLOADER_UNAVAILABLE', 'SnapTik tidak dapat dihubungi.', { cause })
   }
   if (signal?.aborted) throw fail('DOWNLOADER_TIMEOUT', 'Permintaan SnapTik dibatalkan.')
   let payload
   try { payload = JSON.parse(result.buffer.toString('utf8')) } catch { payload = null }
   if (result.status < 200 || result.status >= 300)
      throw providerFailure(payload && typeof payload === 'object' ? payload : {}, result.status)
   return parseSnapTikResponse(payload, result.status)
}
