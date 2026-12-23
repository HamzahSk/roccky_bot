// fdown.vn (public Facebook video and MP3), the fallback for FDownloader.net.
// Page session (cookie + CSRF) -> /api/download -> direct link, or render -> progress.
// The site may refuse clients other than its own web page; that is reported as blocked, not worked around.
import * as cheerio from 'cheerio'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const downloaderError = (code, message, { provider, status, cause, job } = {}) =>
   Object.assign(new Error(message, cause ? { cause } : undefined), { name: 'DownloaderError', code, provider, status, ...(job ? { job } : {}) })
const downloaderText = (value, max = 300) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
const downloaderUrl = (value, base, { httpsOnly = true } = {}) => {
   try {
      if (typeof value !== 'string' && !(value instanceof URL)) throw new Error('Invalid URL type')
      // Signed media links (fdown.vn) run to about 4,000 characters.
      const url = publicUrl(base ? new URL(value, base) : value, { maxLength: 8192 })
      if (httpsOnly && url.protocol !== 'https:') throw new Error('HTTPS required')
      return url.href
   } catch (cause) { throw downloaderError('DOWNLOADER_BAD_URL', `URL harus ${httpsOnly ? 'HTTPS' : 'HTTP/HTTPS'} publik dan tidak boleh berisi kredensial.`, { cause }) }
}
const downloaderDuration = value => {
   const raw = String(value ?? '').trim()
   if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
   if (!/^\d{1,3}(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(raw)) return null
   const parts = raw.split(':').map(Number)
   if (parts.slice(1).some(part => part >= 60)) return null
   return parts.reduce((total, part) => total * 60 + part, 0)
}
const downloaderWait = async (ms, signal) => {
   try { await delay(Math.max(0, ms), undefined, { signal }) }
   catch (cause) { if (signal?.aborted) throw downloaderError('DOWNLOADER_TIMEOUT', 'Permintaan unduhan dibatalkan atau kedaluwarsa.', { cause }); throw cause }
}

const PROVIDER = 'fdown'
const ORIGIN = 'https://fdown.vn'
const PAGE = `${ORIGIN}/en`
const RESPONSE_LIMIT = 2 * 1024 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const fail = (code, message, extra = {}) => downloaderError(code, message, { provider: PROVIDER, ...extra })
const siteUrl = value => { try { return value ? downloaderUrl(String(value).trim(), ORIGIN) : null } catch { return null } }

const hostIs = (hostname, domain) => hostname === domain || hostname.endsWith(`.${domain}`)
const facebookUrl = input => {
   const url = new URL(downloaderUrl(input, undefined, { httpsOnly: false }))
   if (url.port || !['facebook.com', 'fb.watch', 'fb.com'].some(domain => hostIs(url.hostname.toLowerCase(), domain))) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Facebook atau fb.watch yang valid.')
   url.protocol = 'https:'
   return url.href
}
const heightOf = label => {
   const text = String(label || '')
   const height = Number(text.match(/(\d{3,4})\s*p/i)?.[1])
   if (height) return height
   const named = text.match(/\b([248])k\b/i)?.[1]
   return named ? { 2: 1440, 4: 2160, 8: 4320 }[named] : /\bHD\b/i.test(text) ? 720 : /\bSD\b/i.test(text) ? 360 : null
}
const selectFormats = (formats = [], { type = 'video', format, quality, bitrate, formatId } = {}) => {
   if (formatId) return formats.filter(item => item.formatId === formatId)
   const list = formats.filter(item => item.kind === type), wanted = String((type === 'audio' ? bitrate || quality : quality) || '').toLowerCase()
   if (type === 'audio') {
      const original = list.filter(item => item.formatId === 'audio:original')
      if (format === 'm4a') return original.filter(item => item.ext === 'm4a')
      const target = wanted === 'highest' ? 320 : Number(wanted.match(/\d{2,3}/)?.[0]) || 128
      return [...list.filter(item => item.formatId !== 'audio:original').sort((a, b) => Math.abs((a.bitrate || 0) - target) - Math.abs((b.bitrate || 0) - target)), ...original]
   }
   const height = item => item.qualityHeight || 0
   if (wanted === 'highest') return list.sort((a, b) => height(b) - height(a) || a.render - b.render)
   const explicit = heightOf(wanted) || Number(wanted.match(/^\d{3,4}$/)?.[0]) || 0, target = explicit || 720
   const rank = item => height(item) <= target ? target - height(item) : 10000 + height(item)
   return list.sort((a, b) => (explicit ? 0 : a.render - b.render) || rank(a) - rank(b) || a.render - b.render)
}

const request = async (url, session, { data, timeoutMs, signal, fetchImpl = globalThis.fetch } = {}) => {
   const { cookies } = session
   let result
   try {
      result = await fetchBuffer(url, {
         ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
         headers: {
            'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9',
            ...(cookies.size ? { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
            ...(data ? {
               accept: 'application/json, text/plain, */*', 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest', 'x-locale': 'en',
               'x-csrf-token': session.csrf, ...(session.xsrf ? { 'x-xsrf-token': session.xsrf } : {}), origin: ORIGIN, referer: PAGE
            } : { accept: 'text/html,application/xhtml+xml' })
         },
         timeoutMs: positiveInt(timeoutMs, 45000, 120000), maxBytes: RESPONSE_LIMIT, signal, readErrorBody: true,
         // fetchBuffer returns no headers, so the Laravel session cookies are collected here.
         fetchImpl: async (...args) => {
            const response = await fetchImpl(...args)
            for (const cookie of response.headers.getSetCookie()) {
               const pair = cookie.split(';', 1)[0], split = pair.indexOf('=')
               if (split > 0) cookies.set(pair.slice(0, split).trim(), pair.slice(split + 1).trim())
            }
            return response
         },
         validateRedirect: target => {
            const next = downloaderUrl(target)
            if (new URL(next).origin !== ORIGIN) throw fail('DOWNLOADER_UNAVAILABLE', 'fdown.vn mengalihkan permintaan ke host yang tidak diizinkan.')
            return next
         }
      })
   } catch (cause) {
      if (cause?.name === 'DownloaderError') throw cause
      if (['TimeoutError', 'AbortError'].includes(cause?.name)) throw fail('DOWNLOADER_TIMEOUT', 'fdown.vn tidak merespons tepat waktu.', { cause })
      throw fail('DOWNLOADER_UNAVAILABLE', 'fdown.vn tidak dapat dihubungi.', { cause })
   }
   const body = result.buffer.toString('utf8'), { status } = result
   if ([403, 503].includes(status) && /cloudflare|just a moment|cf[-_]chl/i.test(body)) throw fail('DOWNLOADER_BLOCKED', 'fdown.vn menolak permintaan dari server ini (firewall Cloudflare).', { status })
   if (status === 429) throw fail('DOWNLOADER_UNAVAILABLE', 'fdown.vn membatasi permintaan. Coba lagi sekitar satu menit lagi.', { status })
   return { status, body }
}

const post = async (path, session, data, options) => {
   const { status, body } = await request(`${ORIGIN}${path}`, session, { ...options, data })
   let result
   try { result = JSON.parse(body) } catch { /* handled below */ }
   if (!result || typeof result !== 'object' || Array.isArray(result)) throw fail('DOWNLOADER_UNAVAILABLE', `fdown.vn mengembalikan respons yang tidak valid (${status}).`, { status })
   if (typeof result.d === 'string') throw fail('DOWNLOADER_BLOCKED', 'fdown.vn hanya memberi hasil terenkripsi untuk halaman webnya sendiri.', { status })
   if (status < 400 && result.success !== false) return result
   if (/turnstile/i.test(`${result.code || ''} ${result.error || ''} ${result.message || ''}`)) throw fail('DOWNLOADER_BLOCKED', 'fdown.vn meminta verifikasi manusia (Turnstile).', { status })
   const message = downloaderText(result.errors?.url?.[0] || result.message, 240)
   throw fail(/\bprivate\b/i.test(message) ? 'DOWNLOADER_PRIVATE' : 'DOWNLOADER_UNAVAILABLE', message ? `fdown.vn: ${message}` : `fdown.vn menolak permintaan (${status}).`, { status })
}

export const parseFdownResult = html => {
   const $ = cheerio.load(String(html || '')), formats = []
   $('.media-item').each((_, element) => {
      const row = $(element), ext = downloaderText(row.find('.media-item__ext').first().text(), 10).toLowerCase()
      const kind = row.hasClass('media-item--audio') || ['mp3', 'm4a'].includes(ext) ? 'audio' : 'video'
      const badge = downloaderText(row.find('.badge').first().text(), 40), name = downloaderText(row.find('.media-item__quality').first().text(), 40)
      const button = row.find('.btn-render').first(), url = siteUrl(row.find('a.btn-download').first().attr('href'))
      const job = { download_url: button.attr('data-download-url') || '', provider: button.attr('data-provider') || '' }
      if (!url && !job.download_url) return
      const height = kind === 'video' ? heightOf(badge) || heightOf(name) : null
      const bitrate = kind === 'audio' ? Number(`${badge} ${name}`.match(/(\d{2,3})\s*k/i)?.[1]) || null : null
      const quality = kind === 'video' ? height ? `${height}p` : badge || name : bitrate ? `${bitrate}kbps` : ''
      const base = `${kind}:${height || bitrate || 'default'}${url ? '' : ':render'}`
      let formatId = base
      for (let copy = 2; formats.some(item => item.formatId === formatId); copy++) formatId = `${base}:${copy}`
      formats.push({
         formatId, kind, ext: ext || (kind === 'audio' ? 'mp3' : 'mp4'), quality, ...(kind === 'video' ? { qualityHeight: height, hasAudio: true } : { bitrate }),
         label: `${kind === 'audio' ? 'MP3' : 'MP4'} ${quality}${url ? '' : ' (render)'}`.replace(/\s+/g, ' '), render: !url, ...(url ? { url } : { job })
      })
   })
   return {
      title: downloaderText($('.media-result__title').first().text(), 250) || null,
      duration: downloaderDuration($('.media-result__duration').first().text()),
      thumbnail: siteUrl($('.media-result__thumb').first().attr('src')),
      formats
   }
}

const search = async (input, options) => {
   const url = facebookUrl(input), session = { cookies: new Map() }
   const page = await request(PAGE, session, options)
   session.csrf = page.body.match(/<meta\b[^>]*\bname="csrf-token"[^>]*\bcontent="([^"]+)"/i)?.[1]
   if (page.status >= 400 || !session.csrf) throw fail('DOWNLOADER_UNAVAILABLE', 'Token fdown.vn tidak ditemukan; struktur situs mungkin berubah.', { status: page.status })
   try { session.xsrf = decodeURIComponent(session.cookies.get('XSRF-TOKEN') || '') } catch { /* the CSRF meta token is enough */ }
   const result = parseFdownResult((await post('/api/download', session, { url }, options)).html)
   if (!result.formats.length) throw fail('DOWNLOADER_UNAVAILABLE', 'fdown.vn tidak menemukan media pada tautan ini.')
   return { ...result, session }
}

const render = async (session, job, options) => {
   const started = await post('/api/download/render', session, job, options)
   if (!started.process_id) throw fail('DOWNLOADER_UNAVAILABLE', 'fdown.vn gagal memulai render.')
   const data = { process_id: started.process_id, download_url: started.download_url || job.download_url, provider: started.provider || job.provider }
   const deadline = Date.now() + positiveInt(options.convertTimeoutMs, 120000, 180000), interval = positiveInt(options.pollIntervalMs, 3000, 10000)
   while (Date.now() < deadline) {
      await downloaderWait(interval, options.signal)
      const progress = await post('/api/download/progress', session, data, options)
      if (progress.status === 'failed') break
      if (progress.status !== 'completed') continue
      const url = siteUrl(progress.download_url)
      if (url) return url
      break
   }
   if (Date.now() >= deadline) throw fail('DOWNLOADER_TIMEOUT', 'Render fdown.vn melebihi batas waktu.')
   throw fail('DOWNLOADER_UNAVAILABLE', 'fdown.vn gagal memproses media.')
}

const publicInfo = result => ({
   platform: 'facebook', id: null, title: result.title, uploader: null, duration: result.duration, thumbnail: result.thumbnail, source: PROVIDER,
   options: result.formats.map(({ url, job: _job, ...item }) => item)
})
export const fdownInfo = async (input, options = {}) => publicInfo(await search(input, options))
export const fdownDownload = async (input, options = {}) => {
   const type = options.type === 'audio' ? 'audio' : 'video', format = String(options.format || (type === 'audio' ? 'mp3' : 'mp4')).toLowerCase()
   if (!options.formatId && format !== (type === 'audio' ? 'mp3' : 'mp4')) throw fail('DOWNLOADER_BAD_FORMAT', 'fdown.vn hanya menyediakan MP4 dan MP3.')
   const result = await search(input, options)
   let candidates = selectFormats(result.formats, { ...options, type, format })
   // The caller extracts audio locally when the site offers no MP3.
   if (!candidates.length && type === 'audio' && !options.formatId) candidates = selectFormats(result.formats, { type: 'video', quality: '360p' }).filter(item => !item.render)
   if (!candidates.length) throw fail('DOWNLOADER_BAD_FORMAT', 'Format atau kualitas yang diminta tidak tersedia untuk video ini.')
   let failure
   for (const item of candidates.slice(0, 2)) {
      try {
         const url = item.url || await render(result.session, item.job, options)
         return { ...publicInfo(result), media: [{ type: item.kind, url, format: item.ext, quality: item.quality || null, formatId: item.formatId }] }
      } catch (error) { failure = error; if (options.signal?.aborted || error.code === 'DOWNLOADER_BLOCKED') break }
   }
   throw failure
}

export const fdown = { url: facebookUrl, info: fdownInfo, download: fdownDownload, select: selectFormats, parse: parseFdownResult }
