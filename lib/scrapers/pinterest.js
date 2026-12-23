// Pinterest images, videos, idea pins and carousels in one file: Pinterest's own pin data, then the pin page.
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'pinterest'
const NAME = 'Pinterest'
const HOSTS = ['pinterest.com', 'pin.it']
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

const pinId = async (input, options) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Pinterest yang valid.') }
   if (url.port || !/(^|\.)(?:pin\.it|pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2}))$/.test(url.hostname)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Pinterest yang valid.')
   url.protocol = 'https:'
   if (/(^|\.)pin\.it$/.test(url.hostname)) url = new URL((await load(url, options)).url)
   const id = url.pathname.match(/\/pin\/(?:[^/]*--)?(\d{5,25})/)?.[1]
   if (!id) throw fail('DOWNLOADER_BAD_URL', 'URL Pinterest harus mengarah ke sebuah pin.')
   return id
}
const videoItem = list => {
   const variants = Object.values(list || {}).flatMap(video => {
      const url = mediaUrl(video?.url)
      return url && /\.mp4(?:\?|$)/.test(url) ? [{ url, height: Number(url.match(/\/(\d{3,4})p\//)?.[1]) || heightOf(video.width, video.height) }] : []
   })
   return variants.length ? [{ type: 'video', variants }] : []
}
const imageItem = images => {
   const list = Object.entries(images || {}), best = (list.find(([name]) => /^orig/.test(name)) || list.sort((a, b) => (b[1]?.width || 0) - (a[1]?.width || 0))[0])?.[1]
   const url = mediaUrl(best?.url)
   return url ? [{ type: 'image', url, ext: url.match(/\.(\w+)(?:\?|$)/)?.[1] }] : []
}
const parsePin = (pin, id) => {
   const pages = (pin.story_pin_data?.pages || []).flatMap(page => (page?.blocks || []).flatMap(block => {
      const video = videoItem(block?.video?.video_list)
      return video.length ? video : imageItem(block?.image?.images)
   }))
   const slides = (pin.carousel_data?.carousel_slots || []).flatMap(slot => { const video = videoItem(slot?.videos?.video_list); return video.length ? video : imageItem(slot?.images) })
   const video = videoItem(pin.videos?.video_list), items = [pages, slides, video].find(list => list.length) || imageItem(pin.images), first = Object.values(pin.videos?.video_list || {})[0]
   return {
      id, title: text(pin.title || pin.grid_title || pin.closeup_unified_title || pin.description), uploader: text(pin.native_creator?.full_name || pin.pinner?.full_name, 160),
      duration: Number(first?.duration) > 0 ? first.duration / 1000 : null, thumbnail: mediaUrl(first?.thumbnail) || imageItem(pin.images)[0]?.url || null, items
   }
}
const fromApi = async (id, options) => {
   const query = encodeURIComponent(JSON.stringify({ options: { field_set_key: 'unauth_react_main_pin', id } }))
   const { status, body } = await load(`https://www.pinterest.com/resource/PinResource/get/?data=${query}`, options, { 'user-agent': PAGE_HEADERS['user-agent'], accept: 'application/json', 'x-pinterest-pws-handler': 'www/pin/[id].js' })
   let pin
   try { pin = JSON.parse(body).resource_response?.data } catch { /* handled below */ }
   if (!pin || typeof pin !== 'object') throw missing(status, 'Pin tidak ditemukan atau tidak publik.')
   return parsePin(pin, id)
}
const fromPage = async (id, options) => {
   const { status, body } = await load(`https://www.pinterest.com/pin/${id}/`, options)
   for (const data of pageJson(body)) {
      const pin = data?.initialReduxState?.pins?.[id]
      if (pin) return parsePin(pin, id)
   }
   throw missing(status, 'Pin tidak ditemukan atau tidak publik.')
}
const read = async (input, options) => {
   const id = await pinId(input, options)
   let post
   try { post = await fromApi(id, options) }
   catch (error) {
      if (options.signal?.aborted) throw error
      try { post = await fromPage(id, options) } catch { throw error }
   }
   if (!post.items.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Pin ini tidak memuat gambar atau video yang dapat diunduh.')
   return post
}

export const pinterestInfo = async (input, options = {}) => describe(await read(input, options))
export const pinterestDownload = async (input, options = {}) => {
   const post = await read(input, options)
   return { ...describe(post), media: select(post, options) }
}
export const pinterest = { info: pinterestInfo, download: pinterestDownload }
