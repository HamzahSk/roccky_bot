// X/Twitter photos, GIFs and videos in one file: FxTwitter's public JSON API, then vxTwitter.
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'twitter'
const NAME = 'X/Twitter'
const HOSTS = ['twitter.com', 'x.com', 't.co', 'fxtwitter.com', 'vxtwitter.com']
const PAGE_HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; RockyBot)', accept: 'application/json,*/*;q=0.8' }

const fail = (code, message, extra = {}) => Object.assign(new Error(message, extra.cause ? { cause: extra.cause } : undefined), { name: 'DownloaderError', code, provider: PROVIDER, status: extra.status })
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

const statusId = async (input, options) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL X/Twitter yang valid.') }
   url.protocol = 'https:'
   if (!allowed(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL X/Twitter yang valid.')
   if (url.hostname === 't.co') url = new URL((await load(url, options)).url)
   const id = url.pathname.match(/\/status(?:es)?\/(\d{2,20})/)?.[1]
   if (!id) throw fail('DOWNLOADER_BAD_URL', 'URL X/Twitter harus berisi /status/<id>.')
   return id
}
const json = async (url, options) => {
   const { status, body } = await load(url, options)
   let data
   try { data = JSON.parse(body) } catch { /* handled below */ }
   if (!data || typeof data !== 'object' || (status >= 400 && ![401, 404].includes(data.code))) throw fail('DOWNLOADER_UNAVAILABLE', `${new URL(url).hostname} menolak permintaan (${status}).`, { status })
   return data
}
const fromFx = async (id, options) => {
   const { code, tweet } = await json(`https://api.fxtwitter.com/status/${id}`, options)
   if (code === 401) throw fail('DOWNLOADER_PRIVATE', 'Postingan ini berasal dari akun X/Twitter privat.')
   if (code === 404 || !tweet) throw fail('DOWNLOADER_UNAVAILABLE', 'Postingan X/Twitter tidak ditemukan atau sudah dihapus.')
   // A quote post without its own media still shows the media of the quoted post.
   const list = tweet.media?.all || tweet.quote?.media?.all || []
   return {
      id, title: text(tweet.text), uploader: text(tweet.author?.name, 160), duration: list.find(item => item.duration)?.duration, thumbnail: mediaUrl(list[0]?.thumbnail_url || list[0]?.url),
      items: list.flatMap(item => {
         if (item.type === 'photo') return mediaUrl(item.url) ? [{ type: 'image', url: mediaUrl(item.url), ext: new URL(item.url).pathname.match(/\.(\w+)$/)?.[1] }] : []
         const variants = (item.formats || []).flatMap(format => {
            const url = format.container === 'mp4' && mediaUrl(format.url), size = url && url.match(/\/(\d{2,4})x(\d{2,4})\//)
            return url ? [{ url, height: size ? heightOf(size[1], size[2]) : null }] : []
         })
         if (!variants.length && mediaUrl(item.url)) variants.push({ url: mediaUrl(item.url), height: heightOf(item.width, item.height) })
         return variants.length ? [{ type: 'video', variants, hasAudio: item.type !== 'gif' }] : []
      })
   }
}
const fromVx = async (id, options) => {
   const data = await json(`https://api.vxtwitter.com/x/status/${id}`, options), list = Array.isArray(data.media_extended) ? data.media_extended : []
   return {
      id, title: text(data.text), uploader: text(data.user_name, 160), duration: list.find(item => item.duration_millis)?.duration_millis / 1000 || null, thumbnail: mediaUrl(list[0]?.thumbnail_url || list[0]?.url),
      items: list.flatMap(item => {
         const url = mediaUrl(item.url)
         if (!url) return []
         return item.type === 'image' ? [{ type: 'image', url }] : [{ type: 'video', hasAudio: item.type !== 'gif', variants: [{ url, height: heightOf(item.size?.width, item.size?.height) }] }]
      })
   }
}
const read = async (input, options) => {
   const id = await statusId(input, options)
   let post
   try { post = await fromFx(id, options) }
   catch (error) {
      if (options.signal?.aborted || error.code === 'DOWNLOADER_PRIVATE') throw error
      try { post = await fromVx(id, options) } catch { throw error }
   }
   if (!post.items.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Postingan X/Twitter ini tidak memuat foto atau video.')
   return post
}

export const twitterInfo = async (input, options = {}) => describe(await read(input, options))
export const twitterDownload = async (input, options = {}) => {
   const post = await read(input, options)
   return { ...describe(post), media: select(post, options) }
}
export const twitter = { info: twitterInfo, download: twitterDownload }
