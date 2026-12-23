// Public Google Drive files in one file, using Drive's own download page.
import * as cheerio from 'cheerio'
import { fetchResource, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'google-drive'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const fail = (code, message, extra = {}) => Object.assign(new Error(message, extra.cause ? { cause: extra.cause } : undefined), { name: 'DownloaderError', code, provider: PROVIDER, status: extra.status })
const text = (value, max = 250) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || null : null
const UNITS = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }
const isDrive = url => url.protocol === 'https:' && !url.port && /^(?:drive|docs|drive\.usercontent)\.google\.com$|\.googleusercontent\.com$/.test(url.hostname)
const filename = header => {
   const encoded = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
   try { if (encoded) return text(decodeURIComponent(encoded)) } catch { /* use the plain name */ }
   return text(header?.match(/filename="([^"]+)"/i)?.[1])
}
// => { id, name, size, mimetype, downloadUrl, source }
export const googleDrive = async (input, options = {}) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Google Drive yang valid.') }
   if (!isDrive(url)) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Google Drive yang valid.')
   if (/\/folders\//.test(url.pathname)) throw fail('DOWNLOADER_BAD_URL', 'Folder Google Drive tidak didukung. Kirim tautan file satu per satu.')
   const id = url.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([\w-]{10,120})/)?.[1] || url.searchParams.get('id')
   if (!/^[\w-]{10,120}$/.test(id || '')) throw fail('DOWNLOADER_BAD_URL', 'URL Google Drive harus mengarah ke sebuah file.')
   const downloadUrl = `https://drive.usercontent.google.com/download?id=${id}&export=download`, chunks = []
   let response, length = 0
   try {
      const resource = await fetchResource(downloadUrl, {
         headers: { 'user-agent': USER_AGENT }, timeoutMs: positiveInt(options.timeoutMs, 20000, 120000), maxBytes: Infinity, signal: options.signal, fetchImpl: options.fetchImpl,
         validateRedirect: target => {
            if (target.hostname === 'accounts.google.com') throw fail('DOWNLOADER_PRIVATE', 'File Google Drive ini belum dibagikan untuk "siapa saja yang memiliki link".')
            if (!isDrive(target)) throw fail('DOWNLOADER_UNAVAILABLE', 'Google Drive mengalihkan permintaan ke host yang tidak diizinkan.')
         }
      })
      response = resource.response
      const mimetype = response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream', disposition = response.headers.get('content-disposition')
      if (disposition) {
         // Only the headers are needed; the caller downloads the file.
         resource.stream.destroy()
         return { id, name: filename(disposition) || id, size: Number(response.headers.get('content-length')) || null, mimetype, downloadUrl, source: PROVIDER }
      }
      for await (const chunk of resource.stream) { chunks.push(chunk); if ((length += chunk.length) > 1024 * 1024) break }
   } catch (cause) {
      if (cause?.name === 'DownloaderError' || options.signal?.aborted) throw cause
      const status = Number(String(cause?.code).match(/^HTTP_(\d+)$/)?.[1]) || undefined
      throw status === 404 ? fail('DOWNLOADER_UNAVAILABLE', 'File Google Drive tidak ditemukan.', { status, cause }) : fail(cause?.name === 'TimeoutError' ? 'DOWNLOADER_TIMEOUT' : 'DOWNLOADER_UNAVAILABLE', status ? `Google Drive menolak permintaan (${status}).` : 'Google Drive tidak dapat dihubungi.', { status, cause })
   }
   // Files too large for Google's virus scan show a "Download anyway" form first.
   const $ = cheerio.load(Buffer.concat(chunks).toString('utf8')), form = $('#download-form')
   let confirmed
   try { confirmed = new URL(form.attr('action')) } catch { /* handled below */ }
   if (!confirmed || !isDrive(confirmed)) throw fail('DOWNLOADER_UNAVAILABLE', /quota|too many users/i.test($.text()) ? 'Kuota unduhan file Google Drive ini sudah habis. Coba lagi nanti.' : 'Google Drive tidak memberikan tautan unduhan untuk file ini.')
   form.find('input[type="hidden"][name]').each((_, element) => { confirmed.searchParams.set($(element).attr('name'), $(element).attr('value') || '') })
   const size = $('.uc-name-size').text().match(/\(([\d.]+)\s*([KMG])B?\)\s*$/i)
   return { id, name: text($('.uc-name-size a').first().text()) || id, size: size ? Math.round(Number(size[1]) * UNITS[size[2].toUpperCase()]) : null, mimetype: 'application/octet-stream', downloadUrl: confirmed.href, source: PROVIDER }
}
