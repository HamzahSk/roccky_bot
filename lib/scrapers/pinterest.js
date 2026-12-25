// Pinterest images, videos, idea pins and carousels in one file: Pinterest's own pin data, then the pin page.
// Search/stalk/board/visual-search adapted from gist ayashiiiyo/a404c7ed9f388cb549d1bc3c68cd63ab
// (anon web resource API); all traffic goes through the bounded transport.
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
const mediaUrl = value => { try { const url = publicUrl(value, { maxLength: 8192 }); return url.protocol === 'https:' && !url.port && (url.hostname === 'pinimg.com' || url.hostname.endsWith('.pinimg.com')) ? url.href : null } catch { return null } }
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
   if (/^\d{5,25}$/.test(String(input).trim())) return String(input).trim()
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

// --- Search / stalk / board / visual search (anon resource API) ---
const API_HEADERS = {
   'user-agent': PAGE_HEADERS['user-agent'], accept: 'application/json, text/javascript, */*; q=0.01',
   'accept-language': 'en-US,en;q=0.9', 'x-requested-with': 'XMLHttpRequest', 'x-pinterest-appstate': 'active'
}
const resource = async (name, options, sourceUrl, handler, fetchOptions = {}) => {
   const data = encodeURIComponent(JSON.stringify({ options, context: {} }))
   const url = `https://www.pinterest.com/resource/${name}/get/?source_url=${encodeURIComponent(sourceUrl)}&data=${data}`
   const { status, body } = await load(url, fetchOptions, {
      ...API_HEADERS, referer: `https://www.pinterest.com${sourceUrl}`,
      'x-pinterest-source-url': sourceUrl, 'x-pinterest-pws-handler': handler
   })
   let rr
   try { rr = JSON.parse(body).resource_response } catch { /* handled below */ }
   if (!rr || typeof rr !== 'object' || rr.error) throw missing(status, 'Pinterest tidak mengembalikan data untuk permintaan ini.')
   return rr
}
const num = value => Number.isFinite(Number(value)) && value != null ? Number(value) : null
const bestVideo = list => {
   const variants = Object.values(list || {}).flatMap(video => {
      const url = mediaUrl(video?.url)
      return url ? [{ url, width: num(video.width), height: num(video.height), duration: num(video.duration), thumbnail: mediaUrl(video.thumbnail) }] : []
   })
   const mp4 = variants.filter(v => /\.mp4(?:\?|$)/.test(v.url)).sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))
   const chosen = mp4[0] || variants.find(v => /\.m3u8(?:\?|$)/.test(v.url)) || null
   return chosen && { type: /\.mp4(?:\?|$)/.test(chosen.url) ? 'video' : 'hls', ...chosen }
}
const imageMedia = images => {
   const item = imageItem(images)[0]
   if (!item) return null
   const best = Object.values(images || {}).find(v => mediaUrl(v?.url) === item.url)
   return { type: /\.gif(?:\?|$)/.test(item.url) ? 'gif' : 'image', url: item.url, width: num(best?.width), height: num(best?.height) }
}
const pinMedia = pin => {
   const slides = (pin.carousel_data?.carousel_slots || []).flatMap(slot => {
      const video = bestVideo(slot?.videos?.video_list)
      return [video || imageMedia(slot?.images)].filter(Boolean)
   })
   if (slides.length) return slides
   const pages = (pin.story_pin_data?.pages || []).flatMap(page => (page?.blocks || []).flatMap(block => {
      if (block?.block_type === 3) return [bestVideo(block.video?.video_list)].filter(Boolean)
      if (block?.block_type === 2) return [imageMedia(block.image?.images)].filter(Boolean)
      const video = bestVideo(block?.video?.video_list)
      return [video || imageMedia(block?.image?.images)].filter(Boolean)
   }))
   if (pages.length) return pages
   return [bestVideo(pin.videos?.video_list), imageMedia(pin.images)].filter(Boolean)
}
export const cleanPin = pin => {
   if (!pin || typeof pin !== 'object') return null
   const media = pinMedia(pin)
   const kind = pin.carousel_data ? 'carousel' : pin.story_pin_data ? 'story'
      : media.some(item => item.type === 'video' || item.type === 'hls') ? 'video'
         : media.some(item => item.type === 'gif') ? 'gif' : 'image'
   return {
      id: pin.id != null ? String(pin.id) : null, kind,
      title: text(pin.title || pin.grid_title || pin.closeup_unified_title),
      description: text(pin.description, 500),
      saves: num(pin.aggregated_pin_data?.aggregated_stats?.saves ?? pin.repin_count),
      comments: num(pin.comment_count),
      pinner: pin.pinner ? { username: text(pin.pinner.username, 80), fullName: text(pin.pinner.full_name, 160) } : null,
      board: pin.board ? { id: pin.board.id != null ? String(pin.board.id) : null, name: text(pin.board.name, 160), url: text(pin.board.url, 300) } : null,
      cover: mediaUrl(pin.images?.orig?.url) || mediaUrl(pin.images?.['736x']?.url) || media.find(item => item.thumbnail)?.thumbnail || null,
      media,
      url: /^\d+$/.test(String(pin.id)) ? `https://www.pinterest.com/pin/${pin.id}/` : null
   }
}
const cleanList = (list, limit) => (Array.isArray(list) ? list : [])
   .filter(pin => pin?.type === 'pin' && (pin.images || pin.videos || pin.carousel_data || pin.story_pin_data))
   .map(cleanPin).filter(pin => pin?.media.length).slice(0, limit)
const clampLimit = (value, fallback = 10) => Math.min(25, Math.max(1, positiveInt(value, fallback, 25)))
const search = async (query, scope, options = {}) => {
   const q = text(query, 200)
   if (!q) throw fail('PINTEREST_BAD_QUERY', 'Kata kunci pencarian Pinterest kosong.')
   const limit = clampLimit(options.limit)
   const opts = { query: q, scope, page_size: Math.min(limit, 25) }
   if (options.bookmark) opts.bookmarks = [String(options.bookmark).slice(0, 500)]
   const rr = await resource('BaseSearchResource', opts, `/search/${scope}/?q=${encodeURIComponent(q)}`, 'www/search/[scope].js', options)
   return { query: q, scope, bookmark: rr.bookmark && rr.bookmark !== '-end-' ? String(rr.bookmark) : null, results: cleanList(rr.data?.results, limit) }
}
export const searchPins = (query, options = {}) => search(query, 'pins', options)
export const searchVideos = (query, options = {}) => search(query, 'videos', options)
export const searchGifs = async (query, options = {}) => {
   const limit = clampLimit(options.limit)
   const found = []
   let bookmark = options.bookmark || null
   for (let page = 0; page < 4 && found.length < limit; page++) {
      const result = await search(`${query} gif`, 'pins', { ...options, limit: 25, bookmark })
      for (const pin of result.results.filter(pin => pin.kind === 'gif'))
         if (!found.some(existing => existing.id === pin.id)) found.push(pin)
      bookmark = result.bookmark
      if (!bookmark) break
   }
   return { query: text(query, 200), scope: 'gifs', bookmark, results: found.slice(0, limit) }
}
export const getPin = async (input, options = {}) => {
   const id = await pinId(input, options)
   const rr = await resource('PinResource', {
      id, field_set_key: 'unauth_react_main_pin', add_connection_type: false,
      exclude_collection_pin: true, fetch_pin_join_by_default: true
   }, `/pin/${id}/`, 'www/pin/[id].js', options)
   const pin = cleanPin(rr.data)
   if (!pin?.media.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Pin tidak ditemukan, tidak publik, atau tidak memuat media.')
   return pin
}
export const downloadPin = getPin
export const pinIdOf = (input, options = {}) => pinId(input, options)
const usernameOf = value => {
   const name = String(value || '').trim().replace(/^@/, '').replace(/\/+$/, '')
   const fromUrl = name.match(/pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2})\/([A-Za-z0-9_.-]+)/i)?.[1]
   const username = fromUrl || name
   if (!/^[A-Za-z0-9_.-]{1,60}$/.test(username)) throw fail('PINTEREST_BAD_USERNAME', 'Username Pinterest tidak valid.')
   return username
}
export const stalkAccount = async (username, options = {}) => {
   const name = usernameOf(username), src = `/${name}/`
   const [user, boards, pins] = await Promise.all([
      resource('UserResource', { username: name, field_set_key: 'profile' }, src, 'www/[username].js', options),
      resource('BoardsFeedResource', { username: name, page_size: 25 }, src, 'www/[username]/_boards.js', options),
      resource('UserPinsResource', { username: name, field_set_key: 'grid_item', is_own_profile_pins: false, page_size: 25, gated: false }, src, 'www/[username].js', options)
   ])
   const u = user.data
   if (!u || typeof u !== 'object') throw fail('DOWNLOADER_UNAVAILABLE', 'Akun Pinterest tidak ditemukan atau tidak publik.')
   return {
      id: u.id != null ? String(u.id) : null, username: text(u.username, 80) || name,
      fullName: text(u.full_name, 160), about: text(u.about, 500),
      avatar: mediaUrl(u.image_xlarge_url) || mediaUrl(u.image_medium_url),
      website: text(u.website_url, 300), followers: num(u.follower_count), following: num(u.following_count),
      pinCount: num(u.pin_count), boardCount: num(u.board_count), profileViews: num(u.profile_views),
      isPrivate: u.is_private_profile ?? null,
      boards: (Array.isArray(boards.data) ? boards.data : []).filter(b => b?.type === 'board').map(b => ({
         id: b.id != null ? String(b.id) : null, name: text(b.name, 160), url: text(b.url, 300),
         pinCount: num(b.pin_count), followers: num(b.follower_count), description: text(b.description, 300)
      })),
      pins: cleanList(pins.data, 25),
      url: `https://www.pinterest.com/${name}/`
   }
}
export const boardPins = async (boardId, boardUrl, options = {}) => {
   if (!/^\d{5,25}$/.test(String(boardId))) throw fail('PINTEREST_BAD_BOARD', 'ID board Pinterest tidak valid.')
   const path = String(boardUrl || '')
   if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(path)) throw fail('PINTEREST_BAD_BOARD', 'URL board Pinterest tidak valid.')
   const limit = clampLimit(options.limit, 25)
   const opts = {
      board_id: String(boardId), board_url: path, field_set_key: 'react_grid_pin',
      filter_section_pins: false, sort: 'default', layout: 'default', page_size: limit, gated: false
   }
   if (options.bookmark) opts.bookmarks = [String(options.bookmark).slice(0, 500)]
   const rr = await resource('BoardFeedResource', opts, path, 'www/[username]/[slug].js', options)
   return { bookmark: rr.bookmark && rr.bookmark !== '-end-' ? String(rr.bookmark) : null, results: cleanList(rr.data, limit) }
}
export const visualSearch = async (input, options = {}) => {
   const id = await pinId(input, options)
   const crop = options.crop && typeof options.crop === 'object' ? options.crop : { x: 0, y: 0, w: 1, h: 1 }
   const ratio = value => Math.min(1, Math.max(0, Number(value) || 0))
   const rr = await resource('ApiResource', {
      url: `/v3/visual_search/flashlight/pin/${id}/`,
      data: { query_pin: id, x: ratio(crop.x), y: ratio(crop.y), w: ratio(crop.w) || 1, h: ratio(crop.h) || 1, request_source: 9 }
   }, `/pin/${id}/visual-search/`, 'www/pin/[id]/visual-search.js', options)
   const results = (Array.isArray(rr.data) ? rr.data : []).flatMap(pin => {
      const image = mediaUrl(pin?.image_large_url) || mediaUrl(pin?.image_medium_url)
      if (!pin?.id || !image) return []
      return [{
         id: String(pin.id), kind: 'image', title: text(pin.title), description: text(pin.description, 500),
         saves: num(pin.repin_count), comments: null, pinner: null, board: null, cover: image,
         media: [{ type: 'image', url: image, width: null, height: null }],
         url: /^\d+$/.test(String(pin.id)) ? `https://www.pinterest.com/pin/${pin.id}/` : null
      }]
   }).slice(0, clampLimit(options.limit, 25))
   return { pinId: id, bookmark: rr.bookmark && rr.bookmark !== '-end-' ? String(rr.bookmark) : null, results }
}
export const lensByUrl = async () => {
   throw fail('PINTEREST_LENS_NOT_LIVE', 'Pinterest Lens (upload/cari dari URL gambar) butuh login; gunakan .pinmirip dari pin yang sudah ada.')
}
export const lensUpload = lensByUrl

export const pinterest = {
   info: pinterestInfo, download: pinterestDownload,
   searchPins, searchVideos, searchGifs, getPin, downloadPin, pinIdOf,
   stalkAccount, boardPins, visualSearch, lensByUrl, lensUpload, cleanPin
}
