// Reddit images, galleries and videos in one file, read from Reddit's public embed page.
import * as cheerio from 'cheerio'
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'reddit'
const NAME = 'Reddit'
const HOSTS = ['reddit.com', 'redd.it']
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

const locate = url => url.pathname.match(/^\/r\/(\w{2,50})\/comments\/(\w{4,12})(?:\/([^/]+))?/)
const resolveInput = async (input, options) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Reddit yang valid.') }
   url.protocol = 'https:'
   if (!allowed(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Reddit yang valid.')
   if (url.hostname === 'i.redd.it') return { direct: url.href }
   let match = locate(url)
   // Share links (/r/<sub>/s/<code>) and redd.it links only resolve when Reddit answers this server.
   if (!match) match = locate(new URL((await load(url, options)).url))
   if (!match) throw fail('DOWNLOADER_UNAVAILABLE', 'Tautan pendek Reddit tidak dapat dibuka dari server ini. Gunakan tautan lengkap /r/<subreddit>/comments/<id>/.')
   return { subreddit: match[1], id: match[2], slug: match[3] || 'post' }
}
const extension = url => new URL(url).pathname.match(/\.(\w{3,4})$/)?.[1]?.toLowerCase() || 'jpg'
const read = async (input, options) => {
   const { direct, subreddit, id, slug } = await resolveInput(input, options)
   if (direct) return { id: null, title: null, uploader: null, thumbnail: direct, items: [{ type: 'image', url: direct, ext: extension(direct) }] }
   const { status, body } = await load(`https://embed.reddit.com/r/${subreddit}/comments/${id}/${slug}/`, options)
   const $ = cheerio.load(body), contexts = $('[data-faceplate-tracking-context]').get().flatMap(element => { try { return [JSON.parse($(element).attr('data-faceplate-tracking-context')).post] } catch { return [] } })
   const post = contexts.find(item => item?.id === `t3_${id}`)
   if (!post) throw missing(status, 'Postingan Reddit tidak ditemukan atau tidak publik.')
   const player = $('shreddit-player, shreddit-player-2').first(), items = []
   let duration = null, thumbnail = mediaUrl(player.attr('poster'))
   if (player.length) {
      let files
      try { files = JSON.parse(player.attr('packaged-media-json')).playbackMp4s } catch { /* handled below */ }
      const variants = (files?.permutations || []).flatMap(({ source } = {}) => mediaUrl(source?.url) ? [{ url: mediaUrl(source.url), height: heightOf(source.dimensions?.width, source.dimensions?.height) }] : [])
      if (!variants.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Reddit tidak menyediakan MP4 siap unduh untuk video ini.')
      duration = Number(files.duration) || null
      items.push({ type: 'video', variants })
   } else if ($('gallery-carousel').length) {
      const seen = new Set()
      $('gallery-carousel img[src]').each((_, element) => {
         // preview.redd.it/<slug>-v0-<file> is a resized copy of i.redd.it/<file>.
         const file = $(element).attr('src').match(/^https:\/\/preview\.redd\.it\/(?:[^?]*-v0-)?(\w+\.(?:jpe?g|png|webp|gif))(?:\?|$)/i)?.[1]
         if (!file || seen.has(file)) return
         seen.add(file)
         items.push({ type: 'image', url: `https://i.redd.it/${file}`, ext: extension(`https://i.redd.it/${file}`) })
      })
   } else if (/^https:\/\/i\.redd\.it\//.test(post.url || '')) items.push({ type: 'image', url: post.url, ext: extension(post.url) })
   if (!items.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Postingan Reddit ini tidak memuat gambar atau video.')
   if (!thumbnail && items[0].type === 'image') thumbnail = items[0].url
   return { id, title: text($('h1').first().text()), uploader: `r/${subreddit}`, duration, thumbnail, items }
}

export const redditInfo = async (input, options = {}) => describe(await read(input, options))
export const redditDownload = async (input, options = {}) => {
   const post = await read(input, options)
   return { ...describe(post), media: select(post, options) }
}
export const reddit = { info: redditInfo, download: redditDownload }
