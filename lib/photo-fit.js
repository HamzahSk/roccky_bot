// lib/photo-fit.js — penyesuaian foto ke rasio template render
// (.jjam/.amrender + .capcut render).
//
// Mode:
// - normal: foto apa adanya (default sesi; buffer dikembalikan utuh).
// - crop:   foto memenuhi frame rasio template, kelebihan dipotong tengah.
// - fit:    foto utuh masuk frame (contain), sisa ruang bar hitam.
// - blur:   foto utuh di tengah, latarnya foto yang sama diperbesar
//           memenuhi frame + blur + sedikit digelapkan.
//
// Hasil mode crop/fit/blur selalu JPEG, sisi terpanjang maks 1920
// (tidak di-upscale melewati ukuran foto asli), orientasi EXIF
// dihormati. Opsi maxBytes menurunkan kualitas lalu dimensi bertahap
// sampai muat (dipakai CapCut: maks 2 MiB per foto).
// sharp di-load lazy (pola lib/functions/image-tools.js) agar startup
// bot tidak bergantung pada binary native sharp.
let sharpModule
const getSharp = async () => (sharpModule ||= import('sharp').then(module => module.default || module))

export const PHOTO_FIT_MODES = ['normal', 'crop', 'fit', 'blur']
export const PHOTO_FIT_LABELS = {
   normal: 'normal (apa adanya)',
   crop: 'crop (penuhi frame, potong tengah)',
   fit: 'fit (utuh + bar hitam)',
   blur: 'blur (utuh + latar blur)'
}
const MODE_ALIASES = {
   normal: 'normal', asli: 'normal', original: 'normal', default: 'normal',
   crop: 'crop', cover: 'crop', potong: 'crop',
   fit: 'fit', contain: 'fit',
   blur: 'blur'
}
export const normalizePhotoFitMode = value => {
   const key = String(value || '').trim().toLowerCase()
   return MODE_ALIASES[key] || null
}

export class PhotoFitError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'PhotoFitError'
      this.code = code
   }
}
const fail = (code, message) => { throw new PhotoFitError(code, message) }

const MAX_DIMENSION = 1920
const MAX_INPUT_PIXELS = 50_000_000
const MIN_RATIO = 0.05
const MAX_RATIO = 20

// Rasio target dari berbagai bentuk metadata template: angka (w/h),
// { width, height }, { ratio: '9:16' }, { ratios: ['9:16', ...] },
// string '9:16' / '9/16' / '1080x1920' / '1080×1920'.
// Mengembalikan { width, height, ratio } ternormalisasi atau null bila
// tidak diketahui/tidak masuk akal — pemanggil wajib jujur ke user,
// bukan menebak rasio.
export const parsePhotoFitRatio = input => {
   let width = null, height = null
   const fromPair = (w, h) => {
      const a = Number(w), b = Number(h)
      if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) { width = a; height = b }
   }
   if (typeof input === 'number') fromPair(input, 1)
   else if (typeof input === 'string') {
      const match = input.trim().match(/^(\d+(?:\.\d+)?)\s*[:/x×]\s*(\d+(?:\.\d+)?)$/i)
      if (match) fromPair(match[1], match[2])
      else if (/^\d+(?:\.\d+)?$/.test(input.trim())) fromPair(Number(input), 1)
   } else if (input && typeof input === 'object') {
      fromPair(input.width, input.height)
      if (!width && input.ratio != null) return parsePhotoFitRatio(input.ratio)
      if (!width && Array.isArray(input.ratios)) {
         for (const candidate of input.ratios) {
            const parsed = parsePhotoFitRatio(candidate)
            if (parsed) return parsed
         }
      }
   }
   if (!width || !height) return null
   const ratio = width / height
   if (ratio < MIN_RATIO || ratio > MAX_RATIO) return null
   return { width, height, ratio }
}

// Dimensi kanvas: rasio target, sisi terpanjang = min(maxDimension,
// sisi terpanjang foto) agar tidak upscale foto kecil.
const canvasSize = (ratio, sourceWidth, sourceHeight, maxDimension) => {
   const longest = Math.max(2, Math.min(maxDimension, Math.max(sourceWidth, sourceHeight)))
   if (ratio >= 1)
      return { width: longest, height: Math.max(2, Math.round(longest / ratio)) }
   return { width: Math.max(2, Math.round(longest * ratio)), height: longest }
}

const renderOnce = async (sharp, buffer, mode, width, height, quality) => {
   const base = () => sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, pages: 1 }).rotate()
   if (mode === 'crop')
      return base()
         .resize(width, height, { fit: 'cover', position: 'centre' })
         .flatten({ background: '#000000' })
         .jpeg({ quality, mozjpeg: true })
         .toBuffer()
   if (mode === 'fit')
      return base()
         .resize(width, height, { fit: 'contain', background: '#000000' })
         .flatten({ background: '#000000' })
         .jpeg({ quality, mozjpeg: true })
         .toBuffer()
   // blur: latar cover + blur + gelap, foto utuh (inside) di tengah.
   const sigma = Math.min(40, Math.max(8, Math.round(Math.min(width, height) / 40)))
   const background = await base()
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .blur(sigma)
      .modulate({ brightness: 0.75, saturation: 1.1 })
      .png()
      .toBuffer()
   const foreground = await base()
      .resize(width, height, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
   return sharp(background)
      .composite([{ input: foreground, gravity: 'centre' }])
      .flatten({ background: '#000000' })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer()
}

// fitPhoto(buffer, { mode, ratio, maxBytes?, maxDimension?, quality? })
// -> Buffer (normal: buffer asli; selain itu JPEG hasil proses).
// ratio menerima semua bentuk parsePhotoFitRatio (termasuk metadata
// template utuh { width, height, ratio, ratios }).
export const fitPhoto = async (buffer, options = {}) => {
   const mode = normalizePhotoFitMode(options.mode || 'normal')
   if (!mode)
      fail('PHOTO_FIT_BAD_MODE', `Mode foto tidak dikenal: ${options.mode}. Pilihan: ${PHOTO_FIT_MODES.join(', ')}.`)
   if (!Buffer.isBuffer(buffer) || !buffer.length)
      fail('PHOTO_FIT_BAD_INPUT', 'Foto kosong/tidak terbaca.')
   if (mode === 'normal') return buffer
   const target = parsePhotoFitRatio(options.ratio)
   if (!target)
      fail('PHOTO_FIT_NO_RATIO', 'Rasio template tidak diketahui, jadi foto tidak bisa disesuaikan.')
   const maxDimension = Math.min(MAX_DIMENSION,
      Math.max(64, Math.trunc(Number(options.maxDimension)) || MAX_DIMENSION))
   const quality = Math.min(95, Math.max(30, Math.trunc(Number(options.quality)) || 88))
   const maxBytes = Number.isFinite(Number(options.maxBytes)) && Number(options.maxBytes) > 0
      ? Math.trunc(Number(options.maxBytes)) : null

   let sharp
   try { sharp = await getSharp() } catch {
      fail('PHOTO_FIT_FAILED', 'Mesin proses foto (sharp) tidak tersedia di server ini.')
   }
   let metadata
   try {
      metadata = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, pages: 1 }).metadata()
   } catch {
      fail('PHOTO_FIT_BAD_INPUT', 'Foto tidak terbaca sebagai gambar.')
   }
   if (!metadata?.width || !metadata?.height)
      fail('PHOTO_FIT_BAD_INPUT', 'Dimensi foto tidak terbaca.')
   // Orientasi EXIF 5–8 menukar lebar/tinggi tampilan.
   const swapped = metadata.orientation >= 5 && metadata.orientation <= 8
   const sourceWidth = swapped ? metadata.height : metadata.width
   const sourceHeight = swapped ? metadata.width : metadata.height
   const canvas = canvasSize(target.ratio, sourceWidth, sourceHeight, maxDimension)

   const attempts = maxBytes
      ? [
         { scale: 1, quality }, { scale: 1, quality: 80 }, { scale: 0.85, quality: 76 },
         { scale: 0.7, quality: 72 }, { scale: 0.55, quality: 66 },
         { scale: 0.4, quality: 60 }, { scale: 0.3, quality: 52 }, { scale: 0.22, quality: 45 }
      ]
      : [{ scale: 1, quality }]
   let lastError = null
   for (const attempt of attempts) {
      const width = Math.max(2, Math.round(canvas.width * attempt.scale))
      const height = Math.max(2, Math.round(canvas.height * attempt.scale))
      try {
         const out = await renderOnce(sharp, buffer, mode, width, height, attempt.quality)
         if (!maxBytes || out.length <= maxBytes) return out
      } catch (error) { lastError = error }
   }
   if (lastError && !maxBytes)
      fail('PHOTO_FIT_FAILED', 'Foto gagal diproses.')
   fail('PHOTO_FIT_TOO_LARGE', 'Foto hasil proses tetap melebihi batas ukuran.')
}
