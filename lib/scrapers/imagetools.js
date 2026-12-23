import { isIP } from 'node:net'
import { fileTypeFromBuffer } from 'file-type'
import { LRUCache } from 'lru-cache'
import { fetchBuffer, downloadLimit } from '../http.js'
import { positiveInt } from '../runtime.js'

// Static catalog and endpoint behavior from the public ImageTools.org gist:
// https://gist.github.com/ayashiiiyo/51eab4fab66faf87238d15958eccba2d
export const IMAGETOOLS_BASE = 'https://www.imagetools.org'
const API = 'https://api.imagetools.org'
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
const API_HEADERS = { 'user-agent': USER_AGENT, accept: 'application/json', origin: IMAGETOOLS_BASE, referer: `${IMAGETOOLS_BASE}/` }
const CONVERT_PAGES = ['avif', 'avif-to-jpg', 'avif-to-png', 'bmp', 'gif', 'heic-to-jpg', 'heic-to-png', 'ico', 'jpeg', 'jpg-to-png', 'jpg-to-webp', 'jxl', 'png', 'png-to-jpg', 'png-to-webp', 'svg', 'tga', 'tiff', 'webp', 'webp-to-jpg', 'webp-to-png']
const LOCALES = ['en', 'de', 'es', 'pt', 'fr', 'no']
const CATEGORY_DATA = [
   { id: 'resize', name: 'Resize and crop', tools: [['crop', 'Crop Images'], ['deskew', 'Deskew Images'], ['extent', 'Extend Images'], ['flip-flop', 'Flip or Flop'], ['rescale', 'Rescale Images'], ['resize', 'Resize Images'], ['rotate', 'Rotate Images'], ['shave', 'Shave Images'], ['trim', 'Trim Images']] },
   { id: 'convert', name: 'Convert and compress', tools: [['compress', 'Compress Images'], ['convert', 'Convert Images'], ['strip-metadata', 'Strip Metadata']] },
   { id: 'color', name: 'Adjust color and light', tools: [['auto-enhance', 'Auto Enhance'], ['brightness', 'Edit Brightness'], ['change-color', 'Change Colors'], ['color-transparent', 'Color to Transparent'], ['contrast', 'Contrast'], ['level', 'Level Colors'], ['linear-stretch', 'Linear Stretch Colors'], ['modulate', 'Modulate Images'], ['normalize', 'Normalize Images'], ['quantize', 'Quantize Colors'], ['remove-contrast', 'Remove Contrast'], ['transparent-color', 'Transparent to Color']] },
   { id: 'effects', name: 'Effects', tools: [['add-noise', 'Add Noise'], ['blur', 'Blur Images'], ['canny-edge', 'Edge Detection'], ['charcoal', 'Charcoal Effect'], ['emboss', 'Emboss Effect'], ['grayscale', 'Grayscale'], ['morphology', 'Morphology'], ['negate', 'Negate Colors'], ['oil-paint', 'Oil Paint Images'], ['sepia', 'Sepia Effect'], ['sharpen', 'Sharpen Images'], ['sketch', 'Sketch Effect'], ['solarize', 'Solarize Effect'], ['threshold', 'Threshold Colors'], ['wave', 'Wave Effect']] },
   { id: 'combine', name: 'Combine and mark', tools: [['add-border', 'Add Border'], ['annotate', 'Add Watermark'], ['compare', 'Compare Images'], ['composite', 'Composite Images'], ['vignette', 'Vignette Images']] },
   { id: 'download', name: 'Image downloaders', tools: [['gallery-downloader', 'Gallery Downloader'], ['pinterest-image-downloader', 'Pinterest Image Downloader'], ['reddit-image-downloader', 'Reddit Image Downloader'], ['twitter-image-downloader', 'Twitter/X Image Downloader'], ['youtube-thumbnail-downloader', 'YouTube Thumbnail Downloader']] }
]
const NOT_LIVE = {
   deskew: 'Estimasi rotasi otomatis memerlukan ImageMagick WASM; tidak tersedia di bot.',
   rescale: 'Liquid rescale/seam carving memerlukan ImageMagick WASM; tidak tersedia di bot.',
   'oil-paint': 'Oil paint memerlukan ImageMagick WASM; tidak tersedia di bot.',
   annotate: 'Watermark teks belum tersedia di bot (memerlukan rasterisasi font).'
}
const TOOL_NOTES = {
   compare: 'Perbandingan lokal hanya persentase kemiripan RGB; bukan textcompare.org.',
   'canny-edge': 'Perkiraan deteksi tepi (kernel Laplacian), bukan Canny penuh.',
   sketch: 'Perkiraan efek sketsa.', charcoal: 'Perkiraan efek arang.',
   normalize: 'Menggunakan peregangan rentang yang sama dengan linear-stretch.',
   'linear-stretch': 'Menggunakan peregangan rentang yang sama dengan normalize.',
   modulate: 'Kecerahan dan saturasi saja; hue tidak tersedia.',
   composite: 'Alpha compositing saja; mode blend tidak tersedia.',
   crop: 'Potong persegi panjang saja; mode lingkaran tidak tersedia.',
   quantize: 'Perkiraan jumlah warna; tanpa dithering.',
   compress: 'Mengode ulang PNG tanpa kehilangan piksel; tidak menjamin ukuran lebih kecil.',
   convert: 'Lokal: PNG, JPG/JPEG, WebP, AVIF, GIF, TIFF, BMP dan PPM. JXL/HEIC/ICO/SVG/TGA tidak tersedia secara lokal; tautan katalog tetap dapat dibuka.'
}
export const LOCAL_IMAGE_TOOL_SLUGS = CATEGORY_DATA.filter(item => item.id !== 'download').flatMap(item => item.tools.map(([slug]) => slug)).filter(slug => !Object.hasOwn(NOT_LIVE, slug))
const TOOL_ALIASES = { gray: 'grayscale', invert: 'negate', bw: 'threshold', edge: 'canny-edge', border: 'add-border', metadata: 'strip-metadata', flip: 'flip-flop', flop: 'flip-flop', mirror: 'flip-flop', gallery: 'gallery-downloader', pinterest: 'pinterest-image-downloader', reddit: 'reddit-image-downloader', twitter: 'twitter-image-downloader', youtube: 'youtube-thumbnail-downloader', ytthumb: 'youtube-thumbnail-downloader' }
const SEARCH_TERMS = { warna: 'color', gambar: 'image', unduh: 'download', unduhan: 'download', potong: 'crop', ubah: 'convert', konversi: 'convert', efek: 'effect', ukuran: 'resize', terang: 'brightness', gelap: 'contrast', putar: 'rotate', bingkai: 'border', transparan: 'transparent' }
const toolList = () => CATEGORY_DATA.flatMap(category => category.tools.map(([slug, name]) => ({
   slug, name, category: category.id, categoryName: category.name, url: `${IMAGETOOLS_BASE}/${slug}`,
   local: LOCAL_IMAGE_TOOL_SLUGS.includes(slug), localPng: LOCAL_IMAGE_TOOL_SLUGS.includes(slug), downloader: category.id === 'download',
   ...(NOT_LIVE[slug] ? { unavailable: NOT_LIVE[slug] } : {}),
   ...(TOOL_NOTES[slug] ? { note: TOOL_NOTES[slug] } : {}),
   ...(slug === 'compare' ? { redirectsTo: 'https://www.textcompare.org/image/' } : {})
})))

export const catalog = () => ({ base: IMAGETOOLS_BASE, totalTools: 49, categories: categories(), tools: toolList(), convertPages: CONVERT_PAGES.map(slug => ({ slug: `convert/${slug}`, url: `${IMAGETOOLS_BASE}/convert/${slug}` })), locales: [...LOCALES] })
export const categories = () => CATEGORY_DATA.map(({ id, name, tools }) => ({ id, name, count: tools.length }))
export const searchTools = query => {
   const terms = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean).map(term => SEARCH_TERMS[term] || term)
   return toolList().filter(tool => terms.every(term => `${tool.slug} ${tool.name} ${tool.category} ${tool.categoryName}`.toLowerCase().includes(term)))
}
export const normalizeImageToolSlug = slug => {
   const value = String(slug ?? '').trim().toLowerCase().replace(/^\//, '').replace(/_/g, '-')
   return TOOL_ALIASES[value] || value
}
export const toolInfo = slug => {
   const normalized = normalizeImageToolSlug(slug)
   const tool = toolList().find(item => item.slug === normalized)
   if (!tool) throw new ImageToolsError('IMAGETOOLSORG_NOT_FOUND', 'Tool tidak ditemukan. Gunakan .imagetools cari <kata>.')
   return tool
}
export const appInfo = () => ({ name: 'ImageTools.org', base: IMAGETOOLS_BASE, version: '2.0.57', operator: 'CoreCraft Infotech', totalTools: 49, convertPages: 21, locales: [...LOCALES], accountsCreated: 0, processing: 'Editing di situs 100% sisi klien (ImageMagick WASM); file tidak diunggah. Galeri memakai API anonim, thumbnail YouTube dibangun di klien.', pricing: 'Tool gratis tanpa akun; Pro menghilangkan iklan. Detail harga/durasi situs tidak konsisten.', live: ['extractImages', 'gallery/pinterest/reddit/twitter downloaders', 'youtubeThumbnail', 'local image ops'], notLive: Object.keys(NOT_LIVE), unavailable: { ...NOT_LIVE } })

export class ImageToolsError extends Error {
   constructor(code, message, { status, cause } = {}) {
      super(message, cause ? { cause } : undefined)
      this.name = 'ImageToolsError'
      this.code = code
      this.status = status
   }
}
const badInput = message => new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', message)
const privateIpv4 = address => {
   const [a, b, c] = address.split('.').map(Number)
   return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113)
}
const privateIpv6 = address => {
   const host = address.toLowerCase().replace(/^\[|\]$/g, '')
   if (host.startsWith('::ffff:')) {
      const mapped = host.slice(7)
      if (isIP(mapped) === 4) return privateIpv4(mapped)
      const parts = mapped.split(':')
      if (parts.length === 2 && parts.every(part => /^[0-9a-f]{1,4}$/.test(part))) {
         const value = parts.map(part => parseInt(part, 16))
         return privateIpv4(`${value[0] >> 8}.${value[0] & 255}.${value[1] >> 8}.${value[1] & 255}`)
      }
      return privateIpv4(parts.join(':'))
   }
   if (host === '::' || host === '::1' || host.startsWith('::') || /^(fc|fd|fe[89ab])/i.test(host)) return true
   return /^(2001:(db8|0):|2002:|3fff:|ff)/i.test(host) || !/^[23][0-9a-f]{3}:/i.test(host)
}
const isPrivateHost = hostname => {
   const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '')
   if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home)$/.test(host) || host === 'metadata' || host === 'instance-data') return true
   const type = isIP(host)
   if (type === 4) return privateIpv4(host)
   if (type === 6) return privateIpv6(host)
   return !host.includes('.') || host.includes('%')
}
export const validatePublicUrl = (value, { allowPrivate = false, maxLength = 2048 } = {}) => {
   if (typeof value !== 'string' && !(value instanceof URL)) throw badInput('URL harus diawali http:// atau https://.')
   const raw = String(value).trim()
   if (!raw || raw.length > maxLength) throw badInput(`URL tidak valid atau terlalu panjang (maks. ${maxLength} karakter).`)
   let url
   try { url = new URL(raw) } catch { throw badInput('URL harus diawali http:// atau https://.') }
   if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw badInput('Gunakan URL HTTP/HTTPS publik tanpa kredensial.')
   if (!allowPrivate && isPrivateHost(url.hostname)) throw badInput('URL pribadi/lokal tidak diizinkan; gunakan URL publik.')
   return url
}
const apiRedirect = url => {
   const target = validatePublicUrl(url)
   if (target.hostname !== 'api.imagetools.org' || target.protocol !== 'https:') throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', 'Redirect API tidak diizinkan.')
   return target
}
const imageRedirect = url => validatePublicUrl(url)
const safeText = (value, max = 160) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
const galleryCache = new LRUCache({ max: 20, ttl: 5 * 60 * 1000 })

export const extractImages = async (input, { fetchImpl, timeoutMs = 15000, cache = !fetchImpl } = {}) => {
   const url = validatePublicUrl(input)
   const key = url.href
   if (cache && galleryCache.has(key)) return galleryCache.get(key)
   let result
   try {
      result = await fetchBuffer(`${API}/api/extract-images?url=${encodeURIComponent(String(input).trim())}`, { headers: API_HEADERS, timeoutMs, maxBytes: 512 * 1024, fetchImpl, validateRedirect: apiRedirect, readErrorBody: true })
   } catch (error) {
      if (error?.code === 'DOWNLOAD_LIMIT') throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', 'Respons galeri terlalu besar.', { cause: error })
      if (error?.code?.startsWith('HTTP_')) throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', `ImageTools menolak permintaan galeri (${error.code.slice(5)}). Situs mungkin tidak didukung.`, { status: Number(error.code.slice(5)), cause: error })
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', 'ImageTools tidak merespons tepat waktu.', { cause: error })
      if (error instanceof ImageToolsError) throw error
      throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', 'Layanan galeri tidak dapat dihubungi.', { cause: error })
   }
   let data
   try { data = JSON.parse(result.buffer.toString('utf8')) } catch { throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', 'ImageTools mengembalikan respons yang tidak valid.', { status: result.status }) }
   if (result.status >= 400 || !data || typeof data !== 'object' || data.error || (data.images != null && !Array.isArray(data.images)))
      throw new ImageToolsError('IMAGETOOLSORG_EXTRACT_FAILED', safeText(data?.error || data?.message, 160) || (result.status === 422 ? 'Situs mungkin tidak didukung oleh ImageTools (422).' : 'ImageTools tidak mengembalikan galeri yang valid.'), { status: result.status })
   const seen = new Set(), images = []
   for (const [position, image] of (data.images || []).entries()) {
      if (!image || typeof image !== 'object' || typeof image.url !== 'string') continue
      let address
      try { address = validatePublicUrl(new URL(image.url, url)).href } catch { continue }
      if (seen.has(address)) continue
      seen.add(address)
      const filename = safeText(image.filename, 160) || null
      const extension = safeText(image.extension, 16).replace(/^\./, '').toLowerCase() || null
      images.push({ index: position + 1, url: address, filename, extension })
   }
   const total = Number(data.total)
   const output = { url: String(input).trim(), title: safeText(data.title, 200) || null, total: Number.isSafeInteger(total) && total >= 0 ? total : (data.images || []).length, images }
   if (cache) galleryCache.set(key, output)
   return output
}
export const galleryDownloader = extractImages
export const pinterestDownloader = extractImages
export const redditDownloader = extractImages
export const twitterDownloader = extractImages

const YOUTUBE_SIZES = ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default']
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be', 'www.youtu.be'])
export const youtubeThumbnail = input => {
   const value = String(input ?? '').trim()
   let id
   if (/^[A-Za-z0-9_-]{11}$/.test(value)) id = value
   else {
      let url
      try { url = new URL(value) } catch { throw badInput('Masukkan URL YouTube atau ID video 11 karakter.') }
      if (!['http:', 'https:'].includes(url.protocol) || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password) throw badInput('URL harus berasal dari YouTube/youtu.be.')
      if (url.hostname.toLowerCase().endsWith('youtu.be')) id = url.pathname.split('/')[1]
      else if (url.pathname === '/watch') id = url.searchParams.get('v')
      else id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1]
   }
   if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) throw badInput('ID video YouTube tidak valid (harus 11 karakter).')
   return { videoId: id, thumbnails: YOUTUBE_SIZES.map(size => ({ size, url: `https://img.youtube.com/vi/${id}/${size}.jpg` })) }
}
export const downloadImage = async (input, { fetchImpl, timeoutMs = 15000, maxBytes } = {}) => {
   const url = validatePublicUrl(input)
   const limit = Math.min(8 * 1024 * 1024, positiveInt(maxBytes, downloadLimit()))
   try {
      const result = await fetchBuffer(url, { headers: { 'user-agent': USER_AGENT, accept: 'image/*;q=0.9,*/*;q=0.5' }, timeoutMs, maxBytes: limit, fetchImpl, validateRedirect: imageRedirect })
      const declared = result.contentType.split(';')[0].toLowerCase()
      const detected = declared.startsWith('image/') ? { mime: declared } : await fileTypeFromBuffer(result.buffer)
      if (!detected?.mime?.startsWith('image/')) throw new ImageToolsError('IMAGETOOLSORG_DOWNLOAD_FAILED', 'URL tidak mengembalikan gambar.')
      return { buffer: result.buffer, mime: detected.mime, url: url.href }
   } catch (error) {
      if (error instanceof ImageToolsError) throw error
      const code = error?.code === 'DOWNLOAD_LIMIT' ? 'DOWNLOAD_LIMIT' : error?.code?.startsWith('HTTP_') ? error.code : 'IMAGETOOLSORG_DOWNLOAD_FAILED'
      throw new ImageToolsError(code, code === 'DOWNLOAD_LIMIT' ? 'Gambar melebihi batas 8 MB.' : code.startsWith('HTTP_') ? `Gambar tidak tersedia (${code.slice(5)}).` : 'Gambar tidak dapat diunduh.', { cause: error })
   }
}
export const imageToolsPlatform = (input, platform) => {
   const url = validatePublicUrl(input), host = url.hostname.toLowerCase()
   const match = platform === 'pinterest' ? /(^|\.)(pinterest\.(com|[a-z]{2}|co\.[a-z]{2})|pin\.it)$/.test(host) : platform === 'reddit' ? /(^|\.)(reddit\.com|redd\.it)$/.test(host) : platform === 'twitter' ? /(^|\.)(twitter\.com|x\.com|t\.co)$/.test(host) : true
   if (!match) throw badInput(`Gunakan URL ${platform === 'twitter' ? 'Twitter/X' : platform === 'pinterest' ? 'Pinterest' : 'Reddit'} yang valid.`)
   return url
}
