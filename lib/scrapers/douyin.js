// Douyin videos and photo posts in one file, read from the public share page.
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'douyin'
const NAME = 'Douyin'
const HOSTS = ['douyin.com', 'iesdouyin.com']
const PAGE_HEADERS = {
   'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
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

const locate = url => {
   const match = url.pathname.match(/\/(video|note|slides)\/(\d{8,25})/), modal = url.searchParams.get('modal_id')
   return match ? { kind: match[1] === 'video' ? 'video' : 'note', id: match[2] } : /^\d{8,25}$/.test(modal || '') ? { kind: 'video', id: modal } : null
}
const first = list => (Array.isArray(list) ? list : []).map(mediaUrl).find(Boolean) || null
// => { id, title, uploader, duration, thumbnail, media: [{ type, url }], source }
export const douyin = async (input, options = {}) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Douyin yang valid.') }
   url.protocol = 'https:'
   if (!allowed(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Douyin yang valid.')
   // Short links redirect to the share page; www.douyin.com itself needs its own scripts.
   const target = locate(url) || locate(new URL((await load(url, options)).url))
   if (!target) throw fail('DOWNLOADER_BAD_URL', 'URL Douyin harus mengarah ke video atau foto.')
   const page = await load(`https://www.iesdouyin.com/share/${target.kind}/${target.id}/`, options)
   let result
   try { result = Object.values(JSON.parse(page.body.match(/window\._ROUTER_DATA\s*=\s*([^]*?)<\/script>/)[1].trim().replace(/;$/, '')).loaderData).find(data => data?.videoInfoRes)?.videoInfoRes } catch { /* handled below */ }
   const post = result?.item_list?.[0]
   if (!post) throw missing(page.status, 'Postingan Douyin tidak ditemukan, dihapus, atau privat.')
   const images = (post.images || []).flatMap(image => first(image?.url_list) ? [{ type: 'image', url: first(image.url_list) }] : []), video = first(post.video?.play_addr?.url_list)
   const media = images.length ? images : video ? [{ type: 'video', url: video }] : []
   if (!media.length) throw fail('DOWNLOADER_UNAVAILABLE', 'Postingan Douyin ini tidak memuat media yang dapat diunduh.')
   return { id: target.id, title: text(post.desc), uploader: text(post.author?.nickname, 160), duration: post.video?.duration / 1000 || null, thumbnail: first(post.video?.cover?.url_list), media, source: PROVIDER }
}
