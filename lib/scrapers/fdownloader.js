// FDownloader.net (Facebook video, reels, story, MP3 and private video) in one file.
// Mirrors the site's own client: page tokens -> userverify -> ajaxSearch -> convert -> /sub/<job>.
import * as cheerio from 'cheerio'
import WebSocket from 'ws'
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

const PROVIDER = 'fdownloader'
const ORIGIN = 'https://fdownloader.net'
const PAGE = `${ORIGIN}/en`
const PRIVATE_PAGE = `${PAGE}/download-private-video`
const VERIFY = `${ORIGIN}/api/userverify`
const SEARCH = 'https://v3.fdownloader.net/api/ajaxSearch'
const RESPONSE_LIMIT = 2 * 1024 * 1024
const PRIVATE_LIMIT = 8 * 1024 * 1024
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const fail = (code, message, extra = {}) => downloaderError(code, message, { provider: PROVIDER, ...extra })
const mediaUrl = value => { try { return downloaderUrl(String(value || '').trim(), undefined, { httpsOnly: false }) } catch { return null } }
const hostIs = (hostname, domain) => hostname === domain || hostname.endsWith(`.${domain}`)
const challenged = (status, body) => [403, 429, 503].includes(status) && /just a moment|challenges\.cloudflare\.com|cf[-_]chl/i.test(body)
const scriptValue = (source, name) => source.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`))?.[1] || ''

const request = async (url, { data, referer = PAGE, timeoutMs, signal, fetchImpl } = {}) => {
   const address = downloaderUrl(url)
   let result
   try {
      result = await fetchBuffer(address, {
         ...(data ? { method: 'POST', body: new URLSearchParams(data).toString() } : {}),
         headers: {
            'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9', referer,
            ...(data ? { accept: '*/*', origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' } : { accept: 'text/html,application/xhtml+xml' })
         },
         timeoutMs: positiveInt(timeoutMs, 30000, 120000), maxBytes: RESPONSE_LIMIT, signal, fetchImpl, readErrorBody: true,
         validateRedirect: target => {
            const next = new URL(downloaderUrl(target))
            // A redirected POST would resend its body, so it must stay on the exact host.
            if (data ? next.origin !== new URL(address).origin : !hostIs(next.hostname, 'fdownloader.net')) throw fail('DOWNLOADER_UNAVAILABLE', 'FDownloader mengalihkan permintaan ke host yang tidak diizinkan.')
            return next.href
         }
      })
   } catch (cause) {
      if (cause?.name === 'DownloaderError') throw cause
      if (['TimeoutError', 'AbortError'].includes(cause?.name)) throw fail('DOWNLOADER_TIMEOUT', 'FDownloader tidak merespons tepat waktu.', { cause })
      throw fail('DOWNLOADER_UNAVAILABLE', 'FDownloader tidak dapat dihubungi.', { cause })
   }
   const body = result.buffer.toString('utf8')
   if (challenged(result.status, body)) throw fail('DOWNLOADER_BLOCKED', 'FDownloader memblokir IP server ini (verifikasi Cloudflare). Coba lagi nanti atau jalankan bot dari hosting/jaringan lain.', { status: result.status })
   if (result.status >= 400) throw fail('DOWNLOADER_UNAVAILABLE', `FDownloader menolak permintaan (${result.status}).`, { status: result.status })
   return body
}
const requestJson = async (url, options) => {
   const body = await request(url, options)
   try {
      const data = JSON.parse(body)
      if (data && typeof data === 'object' && !Array.isArray(data)) return data
   } catch { /* handled below */ }
   throw fail('DOWNLOADER_UNAVAILABLE', 'FDownloader mengembalikan respons yang tidak valid.')
}

export const fDownloaderUrl = input => {
   const url = new URL(downloaderUrl(input, undefined, { httpsOnly: false }))
   if (url.port || !['facebook.com', 'fb.watch', 'fb.com'].some(domain => hostIs(url.hostname.toLowerCase(), domain))) throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Facebook atau fb.watch yang valid.')
   url.protocol = 'https:'
   return url.href
}

// Facebook page sources embed session tokens. The extractor only needs media URLs, so drop the tokens before upload.
export const fDownloaderSanitizeSource = value => {
   const source = String(value || '')
   if (Buffer.byteLength(source) > PRIVATE_LIMIT) throw fail('DOWNLOADER_BAD_INPUT', 'Source halaman terlalu besar (maks. 8 MB).')
   if (!/<html|<script/i.test(source) || !/facebook|fbcdn/i.test(source)) throw fail('DOWNLOADER_BAD_INPUT', 'File bukan source halaman Facebook (Ctrl+U lalu simpan sebagai .html/.txt).')
   return source
      .replace(/("(?:token|async_get_token|accessToken|access_token|fb_dtsg|fb_dtsg_ag|lsd|jazoest)"\s*:\s*")[^"]*/gi, '$1')
      .replace(/<input\b[^>]*\bname="(?:fb_dtsg|jazoest|lsd)"[^>]*>/gi, '')
}

export const fDownloaderHeight = label => {
   const text = String(label || '')
   const height = Number(text.match(/(\d{3,4})\s*p/i)?.[1])
   if (height) return height
   const named = text.match(/\b([248])k\b/i)?.[1]
   return named ? { 2: 1440, 4: 2160, 8: 4320 }[named] : /\bHD\b/i.test(text) ? 720 : /\bSD\b/i.test(text) ? 360 : null
}

export const parseFDownloaderResult = html => {
   const $ = cheerio.load(String(html || '')), formats = [], seen = new Set()
   const audioUrl = mediaUrl($('#audioUrl').val()), audioType = downloaderText($('#audioType').val(), 60)
   const add = item => {
      const base = item.kind === 'video' ? `video:${item.qualityHeight || 'default'}` : `audio:${item.bitrate || 'default'}`
      const key = item.url || `${base}:render`
      if (seen.has(key)) return
      seen.add(key)
      let formatId = item.render && item.kind === 'video' ? `${base}:render` : base
      for (let copy = 2; formats.some(value => value.formatId === formatId); copy++) formatId = `${base}:${copy}`
      formats.push({ formatId, ...item })
   }
   $('table tr').each((_, element) => {
      const row = $(element), quality = downloaderText(row.find('.video-quality').first().text() || row.find('td').first().text(), 40)
      const link = row.find('a[href]').first(), button = row.find('button').first()
      const kindOf = text => /\bmp3\b|\d+\s*kbps/i.test(text) ? 'audio' : 'video'
      if (link.length) {
         const url = mediaUrl(link.attr('href'))
         if (!url) return
         const kind = kindOf(`${quality} ${link.text()} ${link.attr('title') || ''}`)
         add(kind === 'audio'
            ? { kind, ext: 'mp3', quality, bitrate: Number(quality.match(/\d{2,3}/)?.[0]) || null, label: `MP3 ${quality}`.trim(), render: false, url }
            : { kind, ext: 'mp4', quality, qualityHeight: fDownloaderHeight(quality), hasAudio: true, label: `MP4 ${quality}`.trim(), render: false, url })
         return
      }
      if (!button.length) return
      const requested = button.attr('onclick')?.match(/convertFile\([^)]*['"](mp3|mp4)['"]/i)?.[1]?.toLowerCase() || (button.attr('data-videourl') ? 'mp4' : kindOf(`${quality} ${button.text()}`) === 'audio' ? 'mp3' : null)
      const fquality = downloaderText(button.attr('data-fquality'), 40)
      if (requested === 'mp3' && audioUrl) {
         add({ kind: 'audio', ext: 'mp3', quality: quality || fquality, bitrate: Number(`${fquality} ${quality}`.match(/\d{2,3}/)?.[0]) || null, label: `MP3 ${quality || fquality}`.trim(), render: true, convert: { fquality } })
      } else if (requested === 'mp4' && mediaUrl(button.attr('data-videourl'))) {
         add({ kind: 'video', ext: 'mp4', quality: quality || fquality, qualityHeight: fDownloaderHeight(quality) || fDownloaderHeight(fquality), hasAudio: true, label: `MP4 ${quality || fquality} (render)`, render: true, convert: { fquality, videoUrl: button.attr('data-videourl'), videoType: button.attr('data-videotype') || '', videoCodec: button.attr('data-videocodec') || '' } })
      }
   })
   if (audioUrl) formats.push({ formatId: 'audio:original', kind: 'audio', ext: /mpeg|mp3/i.test(audioType) ? 'mp3' : 'm4a', quality: 'original', bitrate: null, label: 'Audio asli', render: false, url: audioUrl })
   const detail = $('.content').first(), info = downloaderText((detail.length ? detail : $('.clearfix').first()).find('p').text(), 200)
   return {
      id: downloaderText($('#FbId').val(), 100) || null,
      title: downloaderText($('.content h3, .detail h3').first().text(), 250) || null,
      duration: downloaderDuration(info.match(/\d{1,3}(?::\d{1,2}){1,2}/)?.[0]),
      thumbnail: mediaUrl($('.thumbnail img, .image-fb img').first().attr('src')),
      live: /\bk_live\s*=\s*(?:true|1|["'](?:true|1)["'])/i.test(html),
      formats,
      audio: { url: $('#audioUrl').val() || '', type: audioType },
      tokens: { exp: scriptValue(html, 'k_exp'), token: scriptValue(html, 'c_token'), convertUrl: scriptValue(html, 'k_url_convert'), name: scriptValue(html, 'k_prefix_name') }
   }
}

const search = async (input, options = {}) => {
   const url = fDownloaderUrl(input), html = options.html ? fDownloaderSanitizeSource(options.html) : ''
   const referer = html ? PRIVATE_PAGE : PAGE, common = { ...options, referer }
   const page = await request(referer, common)
   const config = Object.fromEntries(['k_exp', 'k_token', 'k_url_search', 'k_url_convert', 'k_prefix_name', 'c_token'].map(name => [name, scriptValue(page, name)]))
   if (!config.k_token || !config.k_exp) throw fail('DOWNLOADER_UNAVAILABLE', 'Token FDownloader tidak ditemukan; struktur situs mungkin berubah.')
   let endpoint = SEARCH
   try { if (hostIs(new URL(config.k_url_search).hostname, 'fdownloader.net')) endpoint = downloaderUrl(config.k_url_search) } catch { /* keep the known endpoint */ }
   let cftoken = ''
   try { cftoken = downloaderText((await requestJson(VERIFY, { ...common, data: { url } })).token, 4096) }
   catch (error) { if (['DOWNLOADER_BLOCKED', 'DOWNLOADER_TIMEOUT'].includes(error.code)) throw error /* optional handshake otherwise */ }
   const data = await requestJson(endpoint, { ...common, data: { k_exp: config.k_exp, k_token: config.k_token, q: url, html, lang: 'en', web: 'fdownloader.net', v: 'v2', w: '', cftoken } })
   if (data.status !== 'ok' || typeof data.data !== 'string' || !data.data.trim()) {
      const reason = downloaderText(cheerio.load(String(data.mess || data.message || data.msg || '')).text(), 240)
      if (/private|log ?in|not public/i.test(reason)) throw fail('DOWNLOADER_PRIVATE', `Video privat atau butuh login. ${reason}`.trim())
      throw fail('DOWNLOADER_UNAVAILABLE', reason ? `FDownloader: ${reason}` : 'FDownloader tidak menemukan video pada tautan ini.')
   }
   const result = parseFDownloaderResult(data.data)
   if (!result.formats.length) throw fail('DOWNLOADER_UNAVAILABLE', result.live ? 'Livestream masih berlangsung; unduh setelah siaran selesai.' : 'FDownloader tidak menemukan media yang dapat diunduh.')
   result.tokens = { exp: result.tokens.exp || config.k_exp, token: result.tokens.token || config.c_token, convertUrl: result.tokens.convertUrl || config.k_url_convert, name: result.tokens.name || config.k_prefix_name || 'FDownloader.net' }
   return { url, ...result }
}

// Ordered candidates: an explicit formatId is exact, a quality falls back to the nearest one available.
export const fDownloaderSelect = (formats = [], { type = 'video', format, quality, bitrate, formatId } = {}) => {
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
   const explicit = fDownloaderHeight(wanted) || Number(wanted.match(/^\d{3,4}$/)?.[0]) || 0, target = explicit || 720
   const rank = item => height(item) <= target ? target - height(item) : 10000 + height(item)
   return list.sort((a, b) => (explicit ? 0 : a.render - b.render) || rank(a) - rank(b) || a.render - b.render)
}

const waitJob = (convertUrl, jobId, name, { signal, convertTimeoutMs, WebSocketImpl = WebSocket } = {}) => new Promise((resolve, reject) => {
   const target = new URL(convertUrl)
   const socket = new WebSocketImpl(`wss://${target.host}/sub/${encodeURIComponent(jobId)}?fname=${encodeURIComponent(name)}`, { origin: ORIGIN, headers: { 'user-agent': USER_AGENT }, maxPayload: 256 * 1024, handshakeTimeout: 15000 })
   let settled = false
   const finish = (error, value) => {
      if (settled) return
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort)
      try { socket.terminate ? socket.terminate() : socket.close() } catch { /* already closed */ }
      error ? reject(error) : resolve(value)
   }
   const abort = () => finish(fail('DOWNLOADER_TIMEOUT', 'Konversi FDownloader dibatalkan.'))
   const timer = setTimeout(() => finish(fail('DOWNLOADER_TIMEOUT', 'Konversi FDownloader melebihi batas waktu.')), positiveInt(convertTimeoutMs, 90000, 180000))
   // Terminating a connecting socket emits an error after settlement; keep the listener attached.
   socket.on('error', cause => finish(fail('DOWNLOADER_UNAVAILABLE', 'Koneksi konversi FDownloader gagal.', { cause })))
   socket.on('close', () => finish(fail('DOWNLOADER_UNAVAILABLE', 'Konversi FDownloader terputus sebelum selesai.')))
   socket.on('message', raw => {
      let data
      try { data = JSON.parse(String(raw)) } catch { return }
      if (data?.action === 'success') finish(null, data.url)
      else if (data?.action === 'error') finish(fail('DOWNLOADER_UNAVAILABLE', 'FDownloader gagal mengonversi media.'))
   })
   signal?.addEventListener('abort', abort, { once: true })
   if (signal?.aborted) abort()
})

const convert = async (result, item, options) => {
   if (result.live) throw fail('DOWNLOADER_UNAVAILABLE', 'Livestream masih berlangsung; konversi tersedia setelah siaran selesai.')
   const { exp, token, name } = result.tokens
   if (!result.tokens.convertUrl || !token) throw fail('DOWNLOADER_UNAVAILABLE', 'FDownloader tidak memberikan token konversi.')
   const convertUrl = downloaderUrl(result.tokens.convertUrl)
   const { fquality, ...video } = item.convert
   const data = await requestJson(convertUrl, { ...options, referer: `${ORIGIN}/`, data: { ftype: item.ext, v_id: result.id || '', ...video, audioUrl: result.audio.url, audioType: result.audio.type, fquality, fname: name, exp, token, cv: 'v2' } })
   const code = data.status === 'success' ? Number(data.statusCode) : 0
   const url = mediaUrl(code === 200 ? data.result : code === 300 && data.jobId ? await waitJob(convertUrl, String(data.jobId), name, options) : null)
   if (!url) throw fail('DOWNLOADER_UNAVAILABLE', 'FDownloader gagal mengonversi media.')
   return url
}

const publicInfo = result => ({
   platform: 'facebook', id: result.id, title: result.title, uploader: null, duration: result.duration, thumbnail: result.thumbnail, source: PROVIDER,
   options: result.formats.map(({ url, convert: _convert, ...item }) => item)
})
export const fDownloaderInfo = async (input, options = {}) => publicInfo(await search(input, options))
export const fDownloaderDownload = async (input, options = {}) => {
   const type = options.type === 'audio' ? 'audio' : 'video', format = String(options.format || (type === 'audio' ? 'mp3' : 'mp4')).toLowerCase()
   if (!options.formatId && !(type === 'audio' ? ['mp3', 'm4a'] : ['mp4']).includes(format)) throw fail('DOWNLOADER_BAD_FORMAT', 'Facebook hanya tersedia dalam MP4, MP3, atau M4A.')
   const result = await search(input, options)
   let candidates = fDownloaderSelect(result.formats, { ...options, type, format })
   // The caller extracts audio locally when the site offers no separate audio track.
   if (!candidates.length && type === 'audio' && !options.formatId && format === 'mp3') candidates = fDownloaderSelect(result.formats, { type: 'video', quality: '360p' }).filter(item => !item.render)
   if (!candidates.length) throw fail('DOWNLOADER_BAD_FORMAT', 'Format atau kualitas yang diminta tidak tersedia untuk video ini.')
   let failure
   for (const item of candidates.slice(0, 3)) {
      try {
         const url = item.url || await convert(result, item, options)
         return { ...publicInfo(result), media: [{ type: item.kind, url, format: item.ext, quality: item.quality || null, formatId: item.formatId }] }
      } catch (error) { failure = error; if (options.signal?.aborted) break }
   }
   throw failure
}

export const fDownloader = { url: fDownloaderUrl, info: fDownloaderInfo, download: fDownloaderDownload, select: fDownloaderSelect, parse: parseFDownloaderResult }
