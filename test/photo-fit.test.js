import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {
   PHOTO_FIT_MODES, PhotoFitError, fitPhoto, normalizePhotoFitMode, parsePhotoFitRatio
} from '../lib/photo-fit.js'

// Gambar uji dibuat lokal dengan sharp (offline, tanpa jaringan):
// foto landscape 800x400 separuh merah separuh biru agar bar/latar
// bisa dibedakan dari piksel sudut.
const makePhoto = async () => {
   const left = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 220, g: 30, b: 30 } }
   }).png().toBuffer()
   const right = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 30, g: 30, b: 220 } }
   }).png().toBuffer()
   return sharp({
      create: { width: 800, height: 400, channels: 3, background: { r: 0, g: 0, b: 0 } }
   }).composite([{ input: left, left: 0, top: 0 }, { input: right, left: 400, top: 0 }])
      .jpeg({ quality: 92 }).toBuffer()
}

const pixelAt = async (buffer, x, y) => {
   const { data, info } = await sharp(buffer)
      .extract({ left: x, top: y, width: 1, height: 1 })
      .raw().toBuffer({ resolveWithObject: true })
   return { r: data[0], g: data[1], b: data[2], channels: info.channels }
}
const isBlack = pixel => pixel.r < 25 && pixel.g < 25 && pixel.b < 25

test('parsePhotoFitRatio: bentuk metadata + penolakan', () => {
   assert.equal(parsePhotoFitRatio({ width: 1080, height: 1920 }).ratio, 0.5625)
   assert.equal(parsePhotoFitRatio('9:16').ratio, 9 / 16)
   assert.equal(parsePhotoFitRatio('1080x1920').ratio, 0.5625)
   assert.equal(parsePhotoFitRatio({ ratio: '4/5' }).ratio, 0.8)
   assert.equal(parsePhotoFitRatio({ ratios: ['bukan', '1:1'] }).ratio, 1)
   assert.equal(parsePhotoFitRatio(1.5).ratio, 1.5)
   assert.equal(parsePhotoFitRatio(null), null)
   assert.equal(parsePhotoFitRatio({}), null)
   assert.equal(parsePhotoFitRatio('abc'), null)
   assert.equal(parsePhotoFitRatio({ width: 0, height: 10 }), null)
   assert.equal(parsePhotoFitRatio({ width: 10000, height: 10 }), null, 'rasio ekstrem ditolak')
})

test('normalizePhotoFitMode: alias + tidak dikenal', () => {
   assert.deepEqual(PHOTO_FIT_MODES, ['normal', 'crop', 'fit', 'blur'])
   assert.equal(normalizePhotoFitMode('BLUR'), 'blur')
   assert.equal(normalizePhotoFitMode('cover'), 'crop')
   assert.equal(normalizePhotoFitMode('contain'), 'fit')
   assert.equal(normalizePhotoFitMode('asli'), 'normal')
   assert.equal(normalizePhotoFitMode('acak'), null)
   assert.equal(normalizePhotoFitMode(''), null)
})

test('normal: buffer dikembalikan apa adanya', async () => {
   const photo = await makePhoto()
   assert.equal(await fitPhoto(photo, { mode: 'normal' }), photo)
   assert.equal(await fitPhoto(photo, {}), photo, 'default normal')
})

test('crop: dimensi persis rasio target, tanpa bar hitam', async () => {
   const photo = await makePhoto()
   const out = await fitPhoto(photo, { mode: 'crop', ratio: '9:16' })
   const meta = await sharp(out).metadata()
   assert.equal(meta.format, 'jpeg')
   assert.equal(meta.width, 450)
   assert.equal(meta.height, 800)
   assert.ok(!isBlack(await pixelAt(out, 5, 5)), 'sudut terisi foto, bukan bar')
   assert.ok(!isBlack(await pixelAt(out, 444, 794)))
})

test('fit: foto utuh + bar hitam atas/bawah', async () => {
   const photo = await makePhoto()
   const out = await fitPhoto(photo, { mode: 'fit', ratio: { width: 1080, height: 1920 } })
   const meta = await sharp(out).metadata()
   assert.equal(meta.width, 450)
   assert.equal(meta.height, 800)
   assert.ok(isBlack(await pixelAt(out, 225, 5)), 'bar atas hitam')
   assert.ok(isBlack(await pixelAt(out, 225, 794)), 'bar bawah hitam')
   const center = await pixelAt(out, 100, 400)
   assert.ok(center.r > 120 && center.b < 100, 'tengah kiri tetap merah foto asli')
})

test('blur: foto utuh di tengah, latar blur bukan hitam polos', async () => {
   const photo = await makePhoto()
   const out = await fitPhoto(photo, { mode: 'blur', ratio: '9:16' })
   const meta = await sharp(out).metadata()
   assert.equal(meta.width, 450)
   assert.equal(meta.height, 800)
   const topLeft = await pixelAt(out, 10, 10)
   const topRight = await pixelAt(out, 439, 10)
   assert.ok(!isBlack(topLeft), 'latar atas bukan bar hitam')
   assert.ok(topLeft.r > topLeft.b, 'latar kiri kemerahan dari foto')
   assert.ok(topRight.b > topRight.r, 'latar kanan kebiruan dari foto')
   const center = await pixelAt(out, 100, 400)
   assert.ok(center.r > 120 && center.b < 100, 'foto utuh tetap tajam di tengah')
})

test('sisi terpanjang dibatasi 1920 dan foto kecil tidak di-upscale', async () => {
   const big = await sharp({
      create: { width: 4000, height: 2000, channels: 3, background: { r: 10, g: 120, b: 60 } }
   }).jpeg().toBuffer()
   const outBig = await fitPhoto(big, { mode: 'crop', ratio: '9:16' })
   const metaBig = await sharp(outBig).metadata()
   assert.equal(metaBig.height, 1920)
   assert.equal(metaBig.width, 1080)

   const small = await sharp({
      create: { width: 200, height: 100, channels: 3, background: { r: 10, g: 120, b: 60 } }
   }).jpeg().toBuffer()
   const metaSmall = await sharp(await fitPhoto(small, { mode: 'fit', ratio: '9:16' })).metadata()
   assert.equal(metaSmall.height, 200, 'tidak upscale melewati sisi terpanjang asli')
})

test('maxBytes dihormati bertahap (batas CapCut 2 MiB)', async () => {
   // Foto ramai (noise) agar JPEG besar dan penurunan kualitas/dimensi bekerja.
   const width = 1600, height = 1200
   const raw = Buffer.alloc(width * height * 3)
   let seed = 42
   for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      raw[i] = seed % 256
   }
   const noisy = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 95 }).toBuffer()
   const out = await fitPhoto(noisy, { mode: 'blur', ratio: '9:16', maxBytes: 200 * 1024 })
   assert.ok(out.length <= 200 * 1024, `hasil ${out.length} <= 200 KiB`)
   const meta = await sharp(out).metadata()
   assert.ok(Math.abs(meta.width / meta.height - 9 / 16) < 0.02, 'rasio tetap terjaga')
})

test('mode/rasio/input tidak valid: error bertipe jelas', async () => {
   const photo = await makePhoto()
   await assert.rejects(fitPhoto(photo, { mode: 'acak', ratio: '9:16' }),
      error => error instanceof PhotoFitError && error.code === 'PHOTO_FIT_BAD_MODE')
   await assert.rejects(fitPhoto(photo, { mode: 'crop', ratio: null }),
      error => error instanceof PhotoFitError && error.code === 'PHOTO_FIT_NO_RATIO')
   await assert.rejects(fitPhoto(photo, { mode: 'blur', ratio: {} }),
      error => error.code === 'PHOTO_FIT_NO_RATIO')
   await assert.rejects(fitPhoto(Buffer.alloc(0), { mode: 'fit', ratio: '9:16' }),
      error => error.code === 'PHOTO_FIT_BAD_INPUT')
   await assert.rejects(fitPhoto(Buffer.from('bukan gambar'), { mode: 'fit', ratio: '9:16' }),
      error => error.code === 'PHOTO_FIT_BAD_INPUT')
})
