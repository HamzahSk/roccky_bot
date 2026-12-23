// MediaFire file links in one file, read from the public file page.
import * as cheerio from 'cheerio'
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'mediafire'
const NAME = 'MediaFire'
const HOSTS = ['mediafire.com']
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

const UNITS = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }
// => { name, size, sizeText, downloadUrl, source }; size is approximate because the page rounds it.
export const mediafire = async (input, options = {}) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL MediaFire yang valid.') }
   url.protocol = 'https:'
   if (!allowed(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL MediaFire yang valid.')
   if (/^\/folder\//.test(url.pathname)) throw fail('DOWNLOADER_BAD_URL', 'Folder MediaFire tidak didukung. Kirim tautan file satu per satu.')
   const page = await load(url, options), $ = cheerio.load(page.body), button = $('#downloadButton').first()
   // Some pages keep the link base64-encoded until their own script runs.
   const scrambled = button.attr('data-scrambled-url'), downloadUrl = mediaUrl(scrambled ? Buffer.from(scrambled, 'base64').toString('utf8') : button.attr('href'))
   if (!downloadUrl || !allowed(new URL(downloadUrl))) throw missing(page.status, 'File MediaFire tidak ditemukan, dihapus, atau dilindungi kata sandi.')
   let name = new URL(downloadUrl).pathname.split('/').at(-1)
   try { name = decodeURIComponent(name.replaceAll('+', ' ')) } catch { /* keep the raw name */ }
   const size = button.text().match(/([\d.,]+)\s*(B|KB|MB|GB)\b/i)
   return { name: text(name) || text($('meta[property="og:title"]').attr('content')) || 'file', size: size ? Math.round(Number(size[1].replaceAll(',', '')) * UNITS[size[2].toUpperCase()]) : null, sizeText: size ? `${size[1]} ${size[2].toUpperCase()}` : null, downloadUrl, source: PROVIDER }
}
