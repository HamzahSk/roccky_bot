import { ImageToolsError, downloadImage, normalizeImageToolSlug } from '../scrapers/imagetools.js'
import { createTaskQueue } from '../runtime.js'

export const IMAGE_TOOL_MAX_BYTES = 8 * 1024 * 1024
export const IMAGE_TOOL_MAX_PIXELS = 4_000_000
export const IMAGE_TOOL_MAX_DIMENSION = 2048
let sharpModule
const getSharp = async () => (sharpModule ||= import('sharp').then(module => module.default || module))
const imageQueue = createTaskQueue({ concurrency: 1, maxPending: 4 })
const FORMATS = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', tiff: 'image/tiff', bmp: 'image/bmp', ppm: 'image/x-portable-pixmap' }
export const IMAGE_TOOL_FORMATS = Object.keys(FORMATS)
const usage = (description, example, args = [], options = {}) => ({ description, example, args, options })
export const IMAGE_TOOL_OPERATIONS = {
   grayscale: usage('Hitam-putih.', 'grayscale'), negate: usage('Balik warna (negatif).', 'negate'), sepia: usage('Efek sepia.', 'sepia'),
   threshold: usage('Ambang hitam-putih, 0–255.', 'threshold 128', ['level'], { level: [0, 255, 128] }),
   solarize: usage('Solarisasi, ambang 0–255.', 'solarize 128', ['level'], { level: [0, 255, 128] }),
   brightness: usage('Kecerahan, -255–255.', 'brightness 25', ['amount'], { amount: [-255, 255, 20] }),
   contrast: usage('Kontras, -255–255.', 'contrast 30', ['amount'], { amount: [-255, 255, 20] }),
   'remove-contrast': usage('Kurangi kontras, 0–255.', 'remove-contrast 30', ['amount'], { amount: [0, 255, 30] }),
   modulate: usage('Kecerahan dan saturasi 0–300%; tidak mengubah hue.', 'modulate 110 120', ['brightness', 'saturation'], { brightness: [0, 300, 100], saturation: [0, 300, 100] }),
   level: usage('Black/white 0–255 dan gamma 0.1–10.', 'level 10 240 1.2', ['black', 'white', 'gamma'], { black: [0, 255, 0], white: [0, 255, 255], gamma: [0.1, 10, 1] }),
   'linear-stretch': usage('Rentangkan rentang luminansi.', 'linear-stretch'), normalize: usage('Sama dengan linear-stretch.', 'normalize'),
   'auto-enhance': usage('Perbaikan klasik (bukan AI).', 'auto-enhance'),
   quantize: usage('Perkiraan 2–256 warna; tanpa dithering.', 'quantize 16', ['colors'], { colors: [2, 256, 16] }),
   'add-noise': usage('Tambahkan noise, 0–255.', 'add-noise 25', ['amount'], { amount: [0, 255, 25] }),
   'change-color': usage('Ganti warna #RRGGBB; toleransi 0–255.', 'change-color #ffffff #ff0000 30', ['source', 'to', 'tolerance'], { source: 'color:#ffffff', to: 'color:#000000', tolerance: [0, 255, 30] }),
   'color-transparent': usage('Jadikan warna transparan; toleransi 0–255.', 'color-transparent #ffffff 30', ['color', 'tolerance'], { color: 'color:#ffffff', tolerance: [0, 255, 30] }),
   'transparent-color': usage('Isi transparansi dengan warna latar.', 'transparent-color #ffffff', ['color'], { color: 'color:#ffffff' }),
   blur: usage('Blur kotak; radius 1–10.', 'blur 2', ['radius'], { radius: [1, 10, 2] }),
   sharpen: usage('Pertajam gambar.', 'sharpen'), emboss: usage('Efek timbul.', 'emboss'),
   'canny-edge': usage('Perkiraan tepi (Laplacian).', 'canny-edge'), sketch: usage('Perkiraan sketsa.', 'sketch'), charcoal: usage('Perkiraan arang.', 'charcoal'),
   morphology: usage('Erosi/dilasi; mode erode atau dilate.', 'morphology dilate', ['mode'], { mode: ['erode', 'dilate'] }),
   vignette: usage('Gelapkan tepi; kekuatan 0–1.', 'vignette 0.5', ['strength'], { strength: [0, 1, 0.5] }),
   wave: usage('Gelombang; amplitudo 0–100, panjang 1–1000.', 'wave 5 40', ['amplitude', 'wavelength'], { amplitude: [0, 100, 5], wavelength: [1, 1000, 40] }),
   resize: usage('Lebar/tinggi; satu sisi menjaga rasio.', 'resize 800x600', ['width', 'height'], { width: [1, IMAGE_TOOL_MAX_DIMENSION], height: [1, IMAGE_TOOL_MAX_DIMENSION] }),
   crop: usage('Potong x y lebar tinggi (dalam gambar).', 'crop 10 10 300 200', ['x', 'y', 'width', 'height'], { x: [0, IMAGE_TOOL_MAX_DIMENSION - 1, 0], y: [0, IMAGE_TOOL_MAX_DIMENSION - 1, 0], width: [1, IMAGE_TOOL_MAX_DIMENSION], height: [1, IMAGE_TOOL_MAX_DIMENSION] }),
   shave: usage('Buang pinggir sejumlah piksel.', 'shave 10', ['pixels'], { pixels: [1, IMAGE_TOOL_MAX_DIMENSION, 10] }),
   trim: usage('Pangkas latar seragam; toleransi 0–255.', 'trim 10', ['tolerance'], { tolerance: [0, 255, 10] }),
   extent: usage('Kanvas tengah; boleh memilih warna.', 'extent 800 600 #ffffff', ['width', 'height', 'color'], { width: [1, IMAGE_TOOL_MAX_DIMENSION], height: [1, IMAGE_TOOL_MAX_DIMENSION], color: 'color:#ffffff' }),
   'add-border': usage('Bingkai; ukuran 1–500 dan warna.', 'add-border 10 #000000', ['size', 'color'], { size: [1, 500, 10], color: 'color:#000000' }),
   'flip-flop': usage('flip = vertikal; flop = horizontal.', 'flip-flop flop', ['mode'], { mode: ['flop', 'flip'] }),
   rotate: usage('Rotasi sudut bebas; transparansi di sudut.', 'rotate 45', ['degrees'], { degrees: [-3600, 3600, 90] }),
   composite: usage('Tempel gambar kedua; kirim dua gambar atau --url.', 'composite 10 20', ['x', 'y', 'url'], { x: [-IMAGE_TOOL_MAX_DIMENSION, IMAGE_TOOL_MAX_DIMENSION, 0], y: [-IMAGE_TOOL_MAX_DIMENSION, IMAGE_TOOL_MAX_DIMENSION, 0], url: 'url' }),
   compare: usage('Bandingkan RGB dua gambar berukuran sama.', 'compare', ['url'], { url: 'url' }),
   convert: usage('PNG/JPG/WebP/AVIF/GIF/TIFF/BMP/PPM; quality 1–100 untuk JPEG/WebP/AVIF.', 'convert webp 85', ['format', 'quality'], { format: Object.keys(FORMATS), quality: [1, 100, 85] }),
   compress: usage('PNG lossless; ukuran tidak dijamin lebih kecil.', 'compress'),
   'strip-metadata': usage('Hapus metadata PNG/JPEG tanpa mengubah piksel.', 'strip-metadata')
}
const INTEGER_KEYS = new Set(['level', 'amount', 'colors', 'tolerance', 'radius', 'width', 'height', 'x', 'y', 'pixels', 'size', 'quality'])
const KEY_ALIASES = { w: 'width', h: 'height', r: 'radius', a: 'amount', q: 'quality', second: 'url', overlay: 'url', from: 'source' }
const error = (code, message) => new ImageToolsError(code, message)
const bad = message => error('IMAGETOOLSORG_BAD_INPUT', message)
const normalizeMode = (value, slug) => {
   if (slug === 'flip-flop') return ({ horizontal: 'flop', vertikal: 'flip', vertical: 'flip', horizontalmirror: 'flop' })[value] || value
   return value
}
const color = value => {
   const hex = String(value ?? '').trim().replace(/^#/, '')
   if (!/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) throw bad('Warna harus #RGB, #RGBA, #RRGGBB atau #RRGGBBAA.')
   const expanded = hex.length <= 4 ? [...hex].map(char => char + char).join('') : hex
   return [parseInt(expanded.slice(0, 2), 16), parseInt(expanded.slice(2, 4), 16), parseInt(expanded.slice(4, 6), 16), expanded.length === 8 ? parseInt(expanded.slice(6, 8), 16) : 255]
}
const formatName = value => {
   const format = String(value ?? 'png').trim().toLowerCase().replace(/^\./, '')
   if (!Object.hasOwn(FORMATS, format)) throw error('IMAGETOOLSORG_NOT_LIVE', `Format ${format || '?'} tidak tersedia lokal. Format: ${Object.keys(FORMATS).join(', ')}.`)
   return format
}
const optionValue = (slug, key, value, spec) => {
   if (spec === 'url') {
      if (!/^https?:\/\//i.test(value)) throw bad('Gunakan URL HTTP/HTTPS untuk gambar kedua.')
      return value
   }
   if (typeof spec === 'string' && spec.startsWith('color:')) { const parsed = color(value); const hex = String(value).replace('#', ''); return `#${parsed.slice(0, hex.length === 4 || hex.length === 8 ? 4 : 3).map(number => number.toString(16).padStart(2, '0')).join('')}` }
   if (Array.isArray(spec) && typeof spec[0] === 'string') {
      const normalized = normalizeMode(String(value).toLowerCase(), slug)
      if (!spec.includes(normalized)) throw bad(`${key} harus salah satu dari: ${spec.join(', ')}.`)
      return normalized
   }
   if (Array.isArray(spec)) {
      const number = Number(value)
      if (value === '' || !Number.isFinite(number) || number < spec[0] || number > spec[1] || (INTEGER_KEYS.has(key) && !Number.isInteger(number))) throw bad(`${key} harus ${INTEGER_KEYS.has(key) ? 'bilangan bulat ' : ''}${spec[0]}–${spec[1]}.`)
      return number
   }
   return value
}
export const parseImageToolArguments = (slug, tokens = []) => {
   const operation = normalizeImageToolSlug(slug)
   const spec = IMAGE_TOOL_OPERATIONS[operation]
   if (!spec) {
      if (['deskew', 'rescale', 'oil-paint', 'annotate'].includes(operation)) throw error('IMAGETOOLSORG_NOT_LIVE', 'Tool ini belum tersedia lokal; lihat .imagetools info ' + operation + '.')
      throw error('IMAGETOOLSORG_NOT_FOUND', 'Tool tidak ditemukan. Gunakan .imagetools cari <kata>.')
   }
   const options = {}, used = new Set(), args = Array.isArray(tokens) ? tokens : String(tokens ?? '').trim().split(/\s+/).filter(Boolean)
   if (slug === 'flip' || slug === 'flop' || slug === 'mirror') options.mode = slug === 'flip' ? 'flip' : 'flop'
   const set = (key, value) => {
      const option = KEY_ALIASES[key] || key
      if (!Object.hasOwn(spec.options, option)) throw bad(`Opsi tidak dikenal: ${key}. Lihat .imagetools info ${operation}.`)
      if (used.has(option)) throw bad(`Opsi ${option} diisi dua kali.`)
      options[option] = optionValue(operation, option, value, spec.options[option])
      used.add(option)
   }
   for (let i = 0; i < args.length; i++) {
      const token = String(args[i])
      if (token.startsWith('--') || /^[a-z]+=/i.test(token)) {
         const match = token.replace(/^--/, '').match(/^([a-z-]+)(?:=(.*))?$/i)
         if (!match) throw bad(`Opsi tidak dikenal: ${token}.`)
         const value = match[2] ?? args[++i]
         if (value === undefined || value.startsWith('--')) throw bad(`Nilai opsi ${match[1]} diperlukan.`)
         set(match[1].toLowerCase(), value)
      } else if (operation === 'resize' && /^\d+x\d+$/i.test(token) && !used.has('width') && !used.has('height')) {
         const [width, height] = token.toLowerCase().split('x')
         set('width', width); set('height', height)
      } else {
         const key = /^https?:\/\//i.test(token) && spec.args.includes('url') ? 'url' : spec.args.find(item => !used.has(item) && item !== 'url')
         if (!key) throw bad(`Argumen tidak dikenal: ${token}. Lihat .imagetools info ${operation}.`)
         set(key, token)
      }
   }
   for (const [key, setting] of Object.entries(spec.options)) {
      if (options[key] !== undefined) continue
      if (Array.isArray(setting) && typeof setting[0] === 'number' && setting.length === 3) options[key] = setting[2]
      else if (Array.isArray(setting) && typeof setting[0] === 'string' && key === 'mode') options[key] = setting[0]
      else if (typeof setting === 'string' && setting.startsWith('color:')) options[key] = setting.slice(6)
      else if (key === 'format') options[key] = 'png'
   }
   return { operation, options }
}

const dimensions = (width, height) => {
   if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > IMAGE_TOOL_MAX_DIMENSION || height > IMAGE_TOOL_MAX_DIMENSION || width * height > IMAGE_TOOL_MAX_PIXELS)
      throw bad(`Ukuran gambar harus 1–${IMAGE_TOOL_MAX_DIMENSION}px per sisi dan maksimal ${IMAGE_TOOL_MAX_PIXELS.toLocaleString('id-ID')} piksel.`)
   return { width, height }
}
const rawImage = async input => {
   if (!Buffer.isBuffer(input) || !input.length) throw bad('Gambar tidak valid atau kosong.')
   if (input.length > IMAGE_TOOL_MAX_BYTES) throw bad('Gambar maksimal 8 MB.')
   try {
      const sharp = await getSharp()
      const meta = await sharp(input, { limitInputPixels: IMAGE_TOOL_MAX_PIXELS, failOn: 'error', animated: false }).metadata()
      if (!['png', 'jpeg', 'webp', 'gif', 'tiff', 'heif', 'avif', 'bmp'].includes(meta.format)) throw error('IMAGETOOLSORG_FORMAT', 'Format input tidak didukung; gunakan PNG/JPEG/WebP/GIF/TIFF/AVIF.')
      dimensions(meta.width, meta.height)
      const { data, info } = await sharp(input, { limitInputPixels: IMAGE_TOOL_MAX_PIXELS, failOn: 'error', animated: false, sequentialRead: true }).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      dimensions(info.width, info.height)
      return { width: info.width, height: info.height, pixels: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), format: meta.format }
   } catch (cause) {
      if (cause instanceof ImageToolsError) throw cause
      throw error('IMAGETOOLSORG_FORMAT', 'Gambar rusak, terlalu besar atau formatnya tidak didukung (maks. 8 MB / 4 juta piksel).')
   }
}
const raw = (width, height, pixels = new Uint8ClampedArray(width * height * 4)) => ({ ...dimensions(width, height), pixels })
const clone = image => raw(image.width, image.height, new Uint8ClampedArray(image.pixels))
const clamp = value => Math.max(0, Math.min(255, value))
const gray = (p, i) => 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]
const pixel = (image, fn) => {
   for (let i = 0; i < image.pixels.length; i += 4) fn(image.pixels, i)
   return image
}
const geometry = (source, width, height, sample, background) => {
   const output = raw(width, height)
   if (background) for (let i = 0; i < output.pixels.length; i += 4) output.pixels.set(background, i)
   for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const [sx, sy] = sample(x, y)
      if (sx < 0 || sy < 0 || sx >= source.width || sy >= source.height) continue
      const from = (Math.floor(sy) * source.width + Math.floor(sx)) * 4, to = (y * width + x) * 4
      output.pixels.set(source.pixels.subarray(from, from + 4), to)
   }
   return output
}
const convolution = (image, kernel, divisor = 1, offset = 0) => {
   const { width, height, pixels } = image, output = clone(image)
   for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) for (let c = 0; c < 3; c++) {
      let sum = 0
      for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) sum += pixels[((y + ky) * width + x + kx) * 4 + c] * kernel[(ky + 1) * 3 + kx + 1]
      output.pixels[(y * width + x) * 4 + c] = clamp(sum / divisor + offset)
   }
   return output
}
const blur = (image, radius) => {
   const { width, height, pixels } = image, horizontal = new Uint8ClampedArray(pixels.length), output = clone(image)
   for (let y = 0; y < height; y++) {
      const sum = [0, 0, 0, 0]
      for (let x = 0; x <= radius && x < width; x++) for (let c = 0; c < 4; c++) sum[c] += pixels[(y * width + x) * 4 + c]
      for (let x = 0; x < width; x++) {
         const start = Math.max(0, x - radius), end = Math.min(width - 1, x + radius), count = end - start + 1
         for (let c = 0; c < 4; c++) horizontal[(y * width + x) * 4 + c] = sum[c] / count
         if (x - radius >= 0) for (let c = 0; c < 4; c++) sum[c] -= pixels[(y * width + x - radius) * 4 + c]
         if (x + radius + 1 < width) for (let c = 0; c < 4; c++) sum[c] += pixels[(y * width + x + radius + 1) * 4 + c]
      }
   }
   for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0, 0]
      for (let y = 0; y <= radius && y < height; y++) for (let c = 0; c < 4; c++) sum[c] += horizontal[(y * width + x) * 4 + c]
      for (let y = 0; y < height; y++) {
         const start = Math.max(0, y - radius), end = Math.min(height - 1, y + radius), count = end - start + 1
         for (let c = 0; c < 4; c++) output.pixels[(y * width + x) * 4 + c] = sum[c] / count
         if (y - radius >= 0) for (let c = 0; c < 4; c++) sum[c] -= horizontal[((y - radius) * width + x) * 4 + c]
         if (y + radius + 1 < height) for (let c = 0; c < 4; c++) sum[c] += horizontal[((y + radius + 1) * width + x) * 4 + c]
      }
   }
   return output
}
const stretch = image => {
   let min = 255, max = 0
   for (let i = 0; i < image.pixels.length; i += 4) { const value = gray(image.pixels, i); min = Math.min(min, value); max = Math.max(max, value) }
   return max - min < 1 ? image : level(image, { black: min, white: max, gamma: 1 })
}
const level = (image, { black = 0, white = 255, gamma = 1 } = {}) => {
   if (white <= black) throw bad('white harus lebih besar dari black.')
   return pixel(image, (p, i) => { for (let c = 0; c < 3; c++) p[i + c] = 255 * Math.pow(clamp((p[i + c] - black) / (white - black) * 255) / 255, 1 / gamma) })
}
const modulate = (image, { brightness = 100, saturation = 100 } = {}) => pixel(image, (p, i) => {
   const value = gray(p, i)
   for (let c = 0; c < 3; c++) p[i + c] = clamp((value + (p[i + c] - value) * saturation / 100) * brightness / 100)
})
const contrast = (image, amount) => pixel(image, (p, i) => {
   const factor = (259 * (amount + 255)) / (255 * (259 - amount))
   for (let c = 0; c < 3; c++) p[i + c] = clamp(factor * (p[i + c] - 128) + 128)
})
const replaceColor = (image, from, to, tolerance, replaceAlpha = false) => pixel(image, (p, i) => {
   if (Math.abs(p[i] - from[0]) <= tolerance && Math.abs(p[i + 1] - from[1]) <= tolerance && Math.abs(p[i + 2] - from[2]) <= tolerance) {
      if (to) { p[i] = to[0]; p[i + 1] = to[1]; p[i + 2] = to[2]; if (replaceAlpha) p[i + 3] = to[3] }
      else p[i + 3] = 0
   }
})
const morphology = (image, mode) => {
   const { width, height, pixels } = image, output = clone(image)
   for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) for (let c = 0; c < 3; c++) {
      let value = mode === 'dilate' ? 0 : 255
      for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) {
         const sample = pixels[((y + ky) * width + x + kx) * 4 + c]
         value = mode === 'dilate' ? Math.max(value, sample) : Math.min(value, sample)
      }
      output.pixels[(y * width + x) * 4 + c] = value
   }
   return output
}
const trim = (image, tolerance) => {
   const { width, height, pixels } = image
   let minX = width, minY = height, maxX = -1, maxY = -1
   for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (Math.abs(pixels[i + 3] - pixels[3]) > tolerance || (pixels[i + 3] > tolerance && (Math.abs(pixels[i] - pixels[0]) > tolerance || Math.abs(pixels[i + 1] - pixels[1]) > tolerance || Math.abs(pixels[i + 2] - pixels[2]) > tolerance))) {
         minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
      }
   }
   if (maxX < 0) return image
   return geometry(image, maxX - minX + 1, maxY - minY + 1, (x, y) => [x + minX, y + minY])
}
const extent = (image, width, height, background) => {
   const ox = Math.floor((width - image.width) / 2), oy = Math.floor((height - image.height) / 2)
   return geometry(image, width, height, (x, y) => [x - ox, y - oy], background)
}
const rotate = (image, degrees) => {
   const angle = ((degrees % 360) + 360) % 360
   if (angle === 0) return image
   if (angle === 90 || angle === 270) return geometry(image, image.height, image.width, (x, y) => angle === 90 ? [y, image.height - 1 - x] : [image.width - 1 - y, x])
   if (angle === 180) return geometry(image, image.width, image.height, (x, y) => [image.width - 1 - x, image.height - 1 - y])
   const radians = angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians)
   const width = Math.ceil(Math.abs(image.width * cos) + Math.abs(image.height * sin)), height = Math.ceil(Math.abs(image.width * sin) + Math.abs(image.height * cos))
   return geometry(image, width, height, (x, y) => { const dx = x - width / 2, dy = y - height / 2; return [dx * cos + dy * sin + image.width / 2, -dx * sin + dy * cos + image.height / 2] })
}
const composite = (base, overlay, x = 0, y = 0) => {
   const output = clone(base)
   for (let py = 0; py < overlay.height; py++) for (let px = 0; px < overlay.width; px++) {
      const dx = px + x, dy = py + y
      if (dx < 0 || dy < 0 || dx >= base.width || dy >= base.height) continue
      const src = (py * overlay.width + px) * 4, dst = (dy * base.width + dx) * 4, alpha = overlay.pixels[src + 3] / 255
      for (let c = 0; c < 3; c++) output.pixels[dst + c] = overlay.pixels[src + c] * alpha + output.pixels[dst + c] * (1 - alpha)
      output.pixels[dst + 3] = Math.max(output.pixels[dst + 3], overlay.pixels[src + 3])
   }
   return output
}
const compare = (first, second) => {
   if (first.width !== second.width || first.height !== second.height) return { sameSize: false, first: { width: first.width, height: first.height }, second: { width: second.width, height: second.height }, similarity: null }
   let diff = 0
   for (let i = 0; i < first.pixels.length; i += 4) diff += Math.abs(first.pixels[i] - second.pixels[i]) + Math.abs(first.pixels[i + 1] - second.pixels[i + 1]) + Math.abs(first.pixels[i + 2] - second.pixels[i + 2])
   return { sameSize: true, width: first.width, height: first.height, similarity: Math.round((1 - diff / (first.width * first.height * 3 * 255)) * 10000) / 100, meanChannelDiff: Math.round(diff / (first.width * first.height * 3) * 100) / 100 }
}
const stripMetadata = input => {
   if (input.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      const keep = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']), parts = [input.subarray(0, 8)]
      let offset = 8, size
      while (offset + 12 <= input.length) {
         const length = input.readUInt32BE(offset), end = offset + 12 + length
         if (end > input.length) throw error('IMAGETOOLSORG_FORMAT', 'PNG rusak.')
         const type = input.toString('ascii', offset + 4, offset + 8)
         if (type === 'IHDR' && length === 13) size = dimensions(input.readUInt32BE(offset + 8), input.readUInt32BE(offset + 12))
         if (keep.has(type)) parts.push(input.subarray(offset, end))
         offset = end
         if (type === 'IEND' && size) return { buffer: Buffer.concat(parts), mime: 'image/png', extension: 'png', ...size }
      }
      throw error('IMAGETOOLSORG_FORMAT', 'PNG tidak lengkap.')
   }
   if (input[0] === 0xff && input[1] === 0xd8) {
      const parts = [input.subarray(0, 2)], frames = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])
      let offset = 2, size
      while (offset + 4 <= input.length) {
         if (input[offset] !== 0xff) break
         const marker = input[offset + 1]
         if (marker === 0xda || marker === 0xd9) { if (!size) break; parts.push(input.subarray(offset)); return { buffer: Buffer.concat(parts), mime: 'image/jpeg', extension: 'jpg', ...size } }
         if (marker === 0xff) { offset++; continue }
         const length = input.readUInt16BE(offset + 2), end = offset + 2 + length
         if (length < 2 || end > input.length) break
         if (frames.has(marker) && length >= 8) size = dimensions(input.readUInt16BE(offset + 7), input.readUInt16BE(offset + 5))
         if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) parts.push(input.subarray(offset, end))
         offset = end
      }
      throw error('IMAGETOOLSORG_FORMAT', 'JPEG tidak lengkap.')
   }
   throw error('IMAGETOOLSORG_FORMAT', 'strip-metadata mendukung PNG dan JPEG saja.')
}
const encode = async (image, format = 'png', quality = 85) => {
   const target = formatName(format), { width, height, pixels } = image
   const result = (buffer, extension = target) => ({ buffer, mime: FORMATS[extension], extension, width, height })
   if (target === 'ppm') {
      const body = Buffer.alloc(width * height * 3)
      for (let i = 0; i < width * height; i++) { body[i * 3] = pixels[i * 4]; body[i * 3 + 1] = pixels[i * 4 + 1]; body[i * 3 + 2] = pixels[i * 4 + 2] }
      return result(Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), body]))
   }
   if (target === 'bmp') {
      const stride = Math.ceil(width * 3 / 4) * 4, buffer = Buffer.alloc(54 + stride * height)
      buffer.write('BM'); buffer.writeUInt32LE(buffer.length, 2); buffer.writeUInt32LE(54, 10); buffer.writeUInt32LE(40, 14); buffer.writeInt32LE(width, 18); buffer.writeInt32LE(height, 22); buffer.writeUInt16LE(1, 26); buffer.writeUInt16LE(24, 28); buffer.writeUInt32LE(stride * height, 34)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const src = ((height - 1 - y) * width + x) * 4, dst = 54 + y * stride + x * 3; buffer[dst] = pixels[src + 2]; buffer[dst + 1] = pixels[src + 1]; buffer[dst + 2] = pixels[src] }
      return result(buffer)
   }
   const sharp = await getSharp()
   let pipeline = sharp(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), { raw: { width, height, channels: 4 } })
   if (target === 'jpg' || target === 'jpeg') pipeline = pipeline.flatten({ background: '#ffffff' }).jpeg({ quality })
   else if (target === 'webp') pipeline = pipeline.webp({ quality })
   else if (target === 'avif') pipeline = pipeline.avif({ quality, effort: 2 })
   else if (target === 'gif') pipeline = pipeline.gif()
   else if (target === 'tiff') pipeline = pipeline.tiff({ compression: 'lzw' })
   else pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true })
   return result(await pipeline.toBuffer(), target)
}

const runImageTool = async (slug, input, options = {}) => {
   const operation = normalizeImageToolSlug(slug), spec = IMAGE_TOOL_OPERATIONS[operation]
   if (!spec) {
      if (['deskew', 'rescale', 'oil-paint', 'annotate'].includes(operation)) throw error('IMAGETOOLSORG_NOT_LIVE', 'Tool ini belum tersedia lokal; lihat .imagetools info ' + operation + '.')
      throw error('IMAGETOOLSORG_NOT_FOUND', 'Tool tidak ditemukan.')
   }
   if (!Buffer.isBuffer(input) || !input.length) throw bad('Gambar tidak valid atau kosong.')
   if (input.length > IMAGE_TOOL_MAX_BYTES) throw bad('Gambar maksimal 8 MB.')
   if (operation === 'strip-metadata') return stripMetadata(input)
   const normalized = parseImageToolArguments(operation, Object.entries(options).filter(([key]) => key !== 'overlay' && key !== 'second').flatMap(([key, value]) => [`--${key}`, String(value)]))
   const o = normalized.options
   let image = await rawImage(input)
   const mode = slug === 'flip' || slug === 'flop' || slug === 'mirror' ? (slug === 'flip' ? 'flip' : 'flop') : o.mode
   switch (operation) {
      case 'grayscale': pixel(image, (p, i) => { const value = gray(p, i); p[i] = p[i + 1] = p[i + 2] = value }); break
      case 'negate': pixel(image, (p, i) => { for (let c = 0; c < 3; c++) p[i + c] = 255 - p[i + c] }); break
      case 'sepia': pixel(image, (p, i) => { const r = p[i], g = p[i + 1], b = p[i + 2]; p[i] = clamp(r * .393 + g * .769 + b * .189); p[i + 1] = clamp(r * .349 + g * .686 + b * .168); p[i + 2] = clamp(r * .272 + g * .534 + b * .131) }); break
      case 'threshold': pixel(image, (p, i) => { const value = gray(p, i) >= o.level ? 255 : 0; p[i] = p[i + 1] = p[i + 2] = value }); break
      case 'solarize': pixel(image, (p, i) => { for (let c = 0; c < 3; c++) if (p[i + c] > o.level) p[i + c] = 255 - p[i + c] }); break
      case 'brightness': pixel(image, (p, i) => { for (let c = 0; c < 3; c++) p[i + c] = clamp(p[i + c] + o.amount) }); break
      case 'contrast': image = contrast(image, o.amount); break
      case 'remove-contrast': image = contrast(image, -Math.abs(o.amount)); break
      case 'modulate': image = modulate(image, o); break
      case 'level': image = level(image, o); break
      case 'normalize': case 'linear-stretch': image = stretch(image); break
      case 'auto-enhance': image = modulate(stretch(image), { brightness: 103, saturation: 115 }); break
      case 'quantize': { const step = Math.max(1, Math.round(256 / Math.cbrt(o.colors))); pixel(image, (p, i) => { for (let c = 0; c < 3; c++) p[i + c] = Math.round(p[i + c] / step) * step }); break }
      case 'add-noise': pixel(image, (p, i) => { const noise = (Math.random() - .5) * 2 * o.amount; for (let c = 0; c < 3; c++) p[i + c] = clamp(p[i + c] + noise) }); break
      case 'change-color': image = replaceColor(image, color(o.source), color(o.to), o.tolerance, o.to.length === 5 || o.to.length === 9); break
      case 'color-transparent': image = replaceColor(image, color(o.color), null, o.tolerance); break
      case 'transparent-color': { const background = color(o.color); pixel(image, (p, i) => { const alpha = p[i + 3] / 255; for (let c = 0; c < 3; c++) p[i + c] = p[i + c] * alpha + background[c] * (1 - alpha); p[i + 3] = 255 }); break }
      case 'blur': image = blur(image, o.radius); break
      case 'sharpen': image = convolution(image, [0, -1, 0, -1, 5, -1, 0, -1, 0]); break
      case 'emboss': image = convolution(image, [-2, -1, 0, -1, 1, 1, 0, 1, 2], 1, 128); break
      case 'canny-edge': image = convolution(pixel(image, (p, i) => { const value = gray(p, i); p[i] = p[i + 1] = p[i + 2] = value }), [-1, -1, -1, -1, 8, -1, -1, -1, -1]); break
      case 'sketch': image = pixel(convolution(pixel(image, (p, i) => { const value = gray(p, i); p[i] = p[i + 1] = p[i + 2] = value }), [-1, -1, -1, -1, 8, -1, -1, -1, -1]), (p, i) => { for (let c = 0; c < 3; c++) p[i + c] = 255 - p[i + c] }); break
      case 'charcoal': image = blur(pixel(convolution(pixel(image, (p, i) => { const value = gray(p, i); p[i] = p[i + 1] = p[i + 2] = value }), [-1, -1, -1, -1, 8, -1, -1, -1, -1]), (p, i) => { for (let c = 0; c < 3; c++) p[i + c] = 255 - p[i + c] }), 1); break
      case 'morphology': image = morphology(image, o.mode); break
      case 'vignette': { const { width, height } = image; for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const dx = (x / width - .5) * 2, dy = (y / height - .5) * 2, factor = 1 - o.strength * Math.min(1, (dx * dx + dy * dy) / 2), i = (y * width + x) * 4; for (let c = 0; c < 3; c++) image.pixels[i + c] *= factor } break }
      case 'wave': image = geometry(image, image.width, image.height, (x, y) => [x + Math.sin(y / o.wavelength * Math.PI * 2) * o.amplitude, y]); break
      case 'resize': { if (o.width === undefined && o.height === undefined) break; const width = o.width ?? Math.max(1, Math.round(image.width * o.height / image.height)), height = o.height ?? Math.max(1, Math.round(image.height * width / image.width)); image = geometry(image, width, height, (x, y) => [x * image.width / width, y * image.height / height]); break }
      case 'crop': { const width = o.width ?? image.width - o.x, height = o.height ?? image.height - o.y; if (o.x + width > image.width || o.y + height > image.height) throw bad('Area crop keluar dari gambar.'); image = geometry(image, width, height, (x, y) => [x + o.x, y + o.y]); break }
      case 'shave': if (o.pixels * 2 >= image.width || o.pixels * 2 >= image.height) throw bad('Shave terlalu besar untuk gambar ini.'); image = geometry(image, image.width - o.pixels * 2, image.height - o.pixels * 2, (x, y) => [x + o.pixels, y + o.pixels]); break
      case 'trim': image = trim(image, o.tolerance); break
      case 'extent': image = extent(image, o.width ?? image.width, o.height ?? image.height, color(o.color)); break
      case 'add-border': image = extent(image, image.width + o.size * 2, image.height + o.size * 2, color(o.color)); break
      case 'flip-flop': image = geometry(image, image.width, image.height, (x, y) => mode === 'flip' ? [x, image.height - 1 - y] : [image.width - 1 - x, y]); break
      case 'rotate': image = rotate(image, o.degrees); break
      case 'composite': { const overlay = Buffer.isBuffer(options.overlay) ? options.overlay : o.url ? (await downloadImage(o.url)).buffer : null; if (!overlay) throw bad('Composite memerlukan gambar kedua (kirim dua gambar atau --url).'); image = composite(image, await rawImage(overlay), o.x, o.y); break }
      case 'compare': { const second = Buffer.isBuffer(options.second) ? options.second : o.url ? (await downloadImage(o.url)).buffer : null; if (!second) throw bad('Compare memerlukan gambar kedua (kirim dua gambar atau --url).'); return compare(image, await rawImage(second)) }
      case 'convert': return encode(image, o.format, o.quality)
      case 'compress': break
   }
   return encode(image)
}

export const processImageTool = async (slug, input, options = {}) => {
   try { return await imageQueue.add('imagetools', () => runImageTool(slug, input, options)) }
   catch (cause) {
      if (cause?.code === 'QUEUE_FULL') throw new ImageToolsError('IMAGETOOLSORG_BUSY', 'Antrian edit gambar sedang penuh. Coba lagi sebentar.', { cause })
      throw cause
   }
}
