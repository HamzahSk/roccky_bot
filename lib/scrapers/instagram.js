// Public Instagram posts, reels and carousels in one file: the post page data, then the embed page.
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'instagram'
const NAME = 'Instagram'
const HOSTS = ['instagram.com', 'instagr.am']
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
const heightOf = (width, height) => Number(width) > 0 && Number(height) > 0 ? Math.min(width, height) : null
// Closest quality at or below the request; 720p when none is given.
const pick = (list, quality) => {
   const value = String(quality || '').toLowerCase(), target = value === 'highest' ? Infinity : { '2k': 1440, '4k': 2160 }[value] || Number(value.match(/\d{3,4}/)?.[0]) || 720
   const sorted = [...list].sort((a, b) => (b.height || 0) - (a.height || 0))
   return sorted.find(item => (item.height || 0) <= target) || sorted.at(-1)
}
const describe = post => {
   const video = post.items.find(item => item.type === 'video'), seen = new Set()
   return {
      platform: PROVIDER, id: post.id, title: post.title, uploader: post.uploader, duration: post.duration ?? null, thumbnail: post.thumbnail, source: PROVIDER,
      options: video
         ? [...video.variants].sort((a, b) => (b.height || 0) - (a.height || 0)).flatMap(({ height, ext }) => {
            const formatId = `video:${height || 'default'}`
            return seen.has(formatId) ? [] : (seen.add(formatId), [{ formatId, kind: 'video', ext: ext || 'mp4', quality: height ? `${height}p` : null, qualityHeight: height || null, hasAudio: video.hasAudio !== false, label: `MP4 ${height ? `${height}p` : ''}`.trim() }])
         })
         : [{ formatId: 'image:original', kind: 'image', ext: 'jpg', quality: null, qualityHeight: null, hasAudio: false, label: `${post.items.length} gambar` }]
   }
}
const select = (post, options) => {
   const wantsAudio = options.type === 'audio', videos = post.items.filter(item => item.type === 'video')
   if (wantsAudio && !videos.some(item => item.hasAudio !== false)) throw fail('DOWNLOADER_BAD_FORMAT', `Postingan ${NAME} ini tidak punya audio.`)
   if (options.formatId && !describe(post).options.some(item => item.formatId === options.formatId)) throw fail('DOWNLOADER_BAD_FORMAT', 'Format yang diminta tidak tersedia.')
   if (!wantsAudio && videos.length && options.format && options.format !== 'mp4') throw fail('DOWNLOADER_BAD_FORMAT', `Video ${NAME} hanya tersedia sebagai MP4.`)
   const quality = options.formatId?.split(':')[1] || options.quality
   return (wantsAudio ? videos.filter(item => item.hasAudio !== false).slice(0, 1) : post.items).map(item => {
      if (item.type === 'image') return { type: 'image', url: item.url, format: item.ext || 'jpg' }
      // The caller extracts the audio track locally, so the smallest file is enough.
      const variant = wantsAudio ? [...item.variants].sort((a, b) => (a.height || 0) - (b.height || 0))[0] : pick(item.variants, quality)
      return { type: 'video', url: variant.url, format: variant.ext || 'mp4', quality: variant.height ? `${variant.height}p` : null }
   })
}

const locate = url => url.pathname.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]{5,64})/)
const resolveInput = async (input, options) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Instagram yang valid.') }
   url.protocol = 'https:'
   if (!allowed(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Instagram yang valid.')
   let match = locate(url)
   if (!match && /^\/share\//.test(url.pathname)) match = locate(new URL((await load(url, options)).url))
   if (!match) throw fail('DOWNLOADER_UNAVAILABLE', 'Hanya postingan, reel, dan carousel Instagram publik yang didukung.')
   return { kind: match[1].startsWith('reel') ? 'reel' : 'p', code: match[2] }
}
const imageItem = item => {
   const best = [...(item.image_versions2?.candidates || [])].sort((a, b) => (b.width || 0) - (a.width || 0))[0]
   const url = mediaUrl(item.display_uri || best?.url || item.display_url)
   return url ? [{ type: 'image', url }] : []
}
const mediaItem = item => {
   const variants = (item.video_versions || []).flatMap(video => mediaUrl(video.url) ? [{ url: mediaUrl(video.url), height: heightOf(video.width, video.height) }] : [])
   if (mediaUrl(item.video_url)) variants.push({ url: mediaUrl(item.video_url), height: heightOf(item.dimensions?.width, item.dimensions?.height) })
   return variants.length ? [{ type: 'video', variants, hasAudio: item.has_audio !== false }] : imageItem(item)
}
const fromPage = async ({ kind, code }, options) => {
   const { status, body, url } = await load(`https://www.instagram.com/${kind}/${code}/`, options)
   let found
   for (const data of pageJson(body)) walk(data, item => {
      if (item.code === code && item.media_type && (!found || (!found.video_versions && item.video_versions))) found = item
   })
   if (!found) throw missing(status, /\/accounts\/login/.test(url) ? 'Instagram meminta login untuk postingan ini.' : 'Postingan Instagram tidak ditemukan atau tidak publik.')
   return {
      id: code, title: text(found.caption?.text), uploader: text(found.user?.username, 160), duration: found.video_duration ?? null, thumbnail: imageItem(found)[0]?.url || null,
      items: found.carousel_media?.length ? found.carousel_media.flatMap(mediaItem) : mediaItem(found)
   }
}
const fromEmbed = async ({ code }, options) => {
   const { body } = await load(`https://www.instagram.com/p/${code}/embed/captioned/`, options)
   // contextJSON is a JSON string inside a JSON object inside the page script.
   const raw = body.match(/"contextJSON":("(?:[^"\\]|\\.)*")/)?.[1]
   let media
   try { media = JSON.parse(JSON.parse(raw)).gql_data?.shortcode_media } catch { /* handled below */ }
   if (!media) throw fail('DOWNLOADER_UNAVAILABLE', 'Halaman embed Instagram tidak memuat media.')
   const nodes = (media.edge_sidecar_to_children?.edges || []).map(edge => edge?.node).filter(Boolean), items = (nodes.length ? nodes : [media])
   if (items.some(item => item.is_video && !item.video_url)) throw fail('DOWNLOADER_UNAVAILABLE', 'Halaman embed Instagram tidak memuat tautan video.')
   return {
      id: code, title: text(media.edge_media_to_caption?.edges?.[0]?.node?.text), uploader: text(media.owner?.username, 160), duration: media.video_duration ?? null, thumbnail: mediaUrl(media.display_url),
      items: items.flatMap(mediaItem)
   }
}
const read = async (input, options) => {
   const target = await resolveInput(input, options)
   let post
   try { post = await fromPage(target, options) }
   catch (error) {
      if (options.signal?.aborted) throw error
      try { post = await fromEmbed(target, options) } catch { throw error }
   }
   if (!post.items.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Postingan Instagram ini tidak memuat media yang dapat diunduh.')
   return post
}

export const instagramInfo = async (input, options = {}) => describe(await read(input, options))
export const instagramDownload = async (input, options = {}) => {
   const post = await read(input, options)
   return { ...describe(post), media: select(post, options) }
}
export const instagram = { info: instagramInfo, download: instagramDownload }
