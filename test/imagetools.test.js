import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { catalog, categories, searchTools, toolInfo, appInfo, extractImages, youtubeThumbnail, downloadImage, validatePublicUrl, imageToolsPlatform, LOCAL_IMAGE_TOOL_SLUGS, ImageToolsError } from '../lib/scrapers/imagetools.js'
import { IMAGE_TOOL_OPERATIONS, IMAGE_TOOL_FORMATS, IMAGE_TOOL_MAX_BYTES, IMAGE_TOOL_MAX_PIXELS, IMAGE_TOOL_MAX_DIMENSION, parseImageToolArguments, processImageTool } from '../lib/functions/image-tools.js'
import plugins, { parseGalleryArguments, parseThumbnailArguments } from '../plugins/tools/imagetools.js'

const png = async (width = 8, height = 6, color = null) => {
   const pixels = Buffer.alloc(width * height * 4)
   for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (color) pixels.set(color, i)
      else pixels.set([x * 31, y * 37, (x + y) * 19, 255], i)
   }
   return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
}
const raw = async buffer => sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const message = (overrides = {}) => {
   const replies = [], reactions = []
   return { chat: 'test@g.us', sender: 'sender@s.whatsapp.net', replies, reactions, async reply(text) { replies.push(text) }, async react(value) { reactions.push(value) }, ...overrides }
}
const socket = () => { const sent = []; return { sent, async sendMedia(...args) { sent.push(args) } } }
const crc = (type, data) => {
   let value = 0xffffffff
   for (const byte of Buffer.concat([Buffer.from(type), data])) { value ^= byte; for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1 }
   return (value ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => { const buffer = Buffer.alloc(data.length + 12); buffer.writeUInt32BE(data.length); buffer.write(type, 4, 4, 'ascii'); data.copy(buffer, 8); buffer.writeUInt32BE(crc(type, data), 8 + data.length); return buffer }

test('Chromium dependencies are isolated from the bot and image work is bounded', async () => {
   const root = JSON.parse(await readFile('package.json', 'utf8')), ci = JSON.parse(await readFile('.github/chromium/package.json', 'utf8'))
   const rootLock = await readFile('bun.lock', 'utf8'), ciLock = await readFile('.github/chromium/bun.lock', 'utf8')
   for (const name of ['playwright-core', '@sparticuz/chromium', 'tar-fs']) {
      assert.equal(root.dependencies?.[name], undefined)
      assert.equal(root.devDependencies?.[name], undefined)
      assert.equal(rootLock.includes(`"${name}"`), false)
      assert.ok(ci.dependencies[name])
      assert.equal(ciLock.includes(`"${name}"`), true)
   }
   assert.equal(IMAGE_TOOL_MAX_BYTES, 8 * 1024 * 1024)
   assert.equal(IMAGE_TOOL_MAX_PIXELS, 4_000_000)
   assert.equal(IMAGE_TOOL_MAX_DIMENSION, 2048)
})

test('ImageTools catalog has 49 tools, 6 categories, 21 conversion pages and 40 local operations', () => {
   const data = catalog()
   assert.equal(data.totalTools, 49)
   assert.equal(data.tools.length, 49)
   assert.equal(categories().length, 6)
   assert.equal(data.convertPages.length, 21)
   assert.deepEqual(data.locales, ['en', 'de', 'es', 'pt', 'fr', 'no'])
   assert.equal(data.tools.filter(tool => tool.local).length, 40)
   assert.deepEqual(new Set(LOCAL_IMAGE_TOOL_SLUGS), new Set(Object.keys(IMAGE_TOOL_OPERATIONS)))
   assert.equal(toolInfo('/gray').slug, 'grayscale')
   assert.equal(toolInfo('compare').redirectsTo, 'https://www.textcompare.org/image/')
   assert.equal(toolInfo('deskew').unavailable.includes('WASM'), true)
   assert.ok(searchTools('warna').some(tool => tool.slug === 'change-color'))
   assert.ok(searchTools('edge').some(tool => tool.slug === 'canny-edge'))
   assert.deepEqual(appInfo().notLive, ['deskew', 'rescale', 'oil-paint', 'annotate'])
   assert.throws(() => toolInfo('missing'), { code: 'IMAGETOOLSORG_NOT_FOUND' })
})

test('ImageTools validates public URLs and platform hosts', () => {
   assert.equal(validatePublicUrl('https://example.test/gallery').hostname, 'example.test')
   for (const value of ['http://localhost/a', 'http://127.1/a', 'http://10.0.0.1/a', 'http://169.254.169.254/a', 'http://[::1]/a', 'http://[fc00::1]/a', 'http://[::ffff:127.0.0.1]/a', 'http://metadata.google.internal/a', 'file:///etc/passwd', 'https://user:pass@example.com/a']) assert.throws(() => validatePublicUrl(value), ImageToolsError, value)
   assert.equal(imageToolsPlatform('https://www.pinterest.com/pin/123', 'pinterest').hostname, 'www.pinterest.com')
   assert.equal(imageToolsPlatform('https://www.reddit.com/r/test', 'reddit').hostname, 'www.reddit.com')
   assert.equal(imageToolsPlatform('https://x.com/user/status/123', 'twitter').hostname, 'x.com')
   assert.throws(() => imageToolsPlatform('https://pinterest.com.evil.test/pin/123', 'pinterest'), ImageToolsError)
})

test('gallery API uses the gist endpoint, normalizes results, filters unsafe URLs and caches', async () => {
   const calls = []
   const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), options })
      return json({ title: ' Cats ', total: 4, images: [{ url: '/cat.png', filename: 'cat.png', extension: '.PNG' }, { url: 'http://127.0.0.1/private.png' }, { url: 'https://gallery.example.test/cat.png' }, { url: 'https://cdn.example.test/other.jpg' }] })
   }
   const url = 'https://gallery.example.test/page?x=1'
   const data = await extractImages(url, { fetchImpl, cache: true })
   assert.equal(calls.length, 1)
   assert.equal(calls[0].url, `https://api.imagetools.org/api/extract-images?url=${encodeURIComponent(url)}`)
   assert.equal(calls[0].options.headers.get('origin'), 'https://www.imagetools.org')
   assert.equal(calls[0].options.headers.get('referer'), 'https://www.imagetools.org/')
   assert.ok(calls[0].options.signal instanceof AbortSignal)
   assert.equal(data.title, 'Cats')
   assert.equal(data.total, 4)
   assert.deepEqual(data.images.map(item => item.index), [1, 4])
   assert.equal(data.images[0].url, 'https://gallery.example.test/cat.png')
   assert.equal(data.images[0].extension, 'png')
   assert.equal(await extractImages(url, { fetchImpl: () => { throw new Error('must use cache') }, cache: true }), data)
})

test('gallery API preserves a useful 422 error and rejects invalid responses', async () => {
   await assert.rejects(extractImages('https://unsupported.example.test/', { fetchImpl: async () => json({ error: 'Unsupported site' }, 422) }), error => error.code === 'IMAGETOOLSORG_EXTRACT_FAILED' && error.status === 422 && error.message === 'Unsupported site')
   await assert.rejects(extractImages('https://invalid.example.test/', { fetchImpl: async () => json({ images: 'invalid' }) }), { code: 'IMAGETOOLSORG_EXTRACT_FAILED' })
   await assert.rejects(extractImages('http://127.0.0.1/', { fetchImpl: async () => { throw new Error('must not fetch') } }), { code: 'IMAGETOOLSORG_BAD_INPUT' })
})

test('YouTube thumbnails support IDs, watch, shorts, embed, live and youtu.be', () => {
   const id = 'dQw4w9WgXcQ'
   for (const input of [id, `https://www.youtube.com/watch?v=${id}`, `https://youtu.be/${id}?si=x`, `https://m.youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}`, `https://youtube.com/live/${id}`]) {
      const data = youtubeThumbnail(input)
      assert.equal(data.videoId, id)
      assert.deepEqual(data.thumbnails.map(item => item.size), ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default'])
      assert.equal(data.thumbnails[0].url, `https://img.youtube.com/vi/${id}/maxresdefault.jpg`)
   }
   assert.throws(() => youtubeThumbnail(`https://evil.test/watch?v=${id}`), { code: 'IMAGETOOLSORG_BAD_INPUT' })
   assert.throws(() => youtubeThumbnail('bad'), { code: 'IMAGETOOLSORG_BAD_INPUT' })
})

test('image downloads validate MIME, size and redirects', async () => {
   const image = await png(2, 2)
   const data = await downloadImage('https://cdn.example.test/a.png', { fetchImpl: async () => new Response(image, { headers: { 'content-type': 'image/png' } }) })
   assert.deepEqual(data.buffer, image)
   assert.equal(data.mime, 'image/png')
   await assert.rejects(downloadImage('https://cdn.example.test/html', { fetchImpl: async () => new Response('<html>not an image</html>', { headers: { 'content-type': 'text/html' } }) }), { code: 'IMAGETOOLSORG_DOWNLOAD_FAILED' })
   await assert.rejects(downloadImage('https://cdn.example.test/large', { maxBytes: 10, fetchImpl: async () => new Response(image, { headers: { 'content-length': '100', 'content-type': 'image/png' } }) }), { code: 'DOWNLOAD_LIMIT' })
   await assert.rejects(downloadImage('https://cdn.example.test/redirect', { fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }) }), { code: 'IMAGETOOLSORG_BAD_INPUT' })
})

test('image option parsing supports positional values, aliases and validation', () => {
   assert.deepEqual(parseImageToolArguments('resize', ['300x200']).options, { width: 300, height: 200 })
   assert.deepEqual(parseImageToolArguments('change-color', [`--from`, '#fff', '--to=#000']).options, { source: '#ffffff', to: '#000000', tolerance: 30 })
   assert.equal(parseImageToolArguments('flip', []).options.mode, 'flip')
   assert.equal(parseImageToolArguments('flop', []).options.mode, 'flop')
   assert.equal(parseImageToolArguments('flip-flop', []).options.mode, 'flop')
   assert.equal(parseImageToolArguments('composite', ['10', '20', 'https://cdn.example.test/a.png']).options.url, 'https://cdn.example.test/a.png')
   assert.equal(parseImageToolArguments('convert', ['webp', '85']).options.quality, 85)
   assert.throws(() => parseImageToolArguments('blur', ['11']), { code: 'IMAGETOOLSORG_BAD_INPUT' })
   assert.throws(() => parseImageToolArguments('deskew', []), { code: 'IMAGETOOLSORG_NOT_LIVE' })
})

test('all 40 local operations produce valid output and compare returns a result', async () => {
   const image = await png(), second = await png()
   const options = { resize: { width: 4, height: 3 }, crop: { x: 1, y: 1, width: 4, height: 3 }, shave: { pixels: 1 }, extent: { width: 10, height: 8 }, composite: { overlay: second }, compare: { second } }
   for (const slug of LOCAL_IMAGE_TOOL_SLUGS) {
      const result = await processImageTool(slug, image, options[slug] || {})
      if (slug === 'compare') { assert.equal(result.sameSize, true); assert.equal(result.similarity, 100); continue }
      assert.ok(Buffer.isBuffer(result.buffer), slug)
      assert.equal(result.mime, 'image/png', slug)
      const metadata = await sharp(result.buffer).metadata()
      assert.equal(metadata.format, 'png', slug)
      assert.ok(metadata.width > 0 && metadata.height > 0, slug)
   }
})

test('image edits serialize globally and reject excess queued work', async () => {
   const image = await png(4, 4)
   const results = await Promise.allSettled(Array.from({ length: 6 }, () => processImageTool('grayscale', image)))
   assert.equal(results.filter(result => result.status === 'fulfilled').length, 5)
   assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'IMAGETOOLSORG_BUSY').length, 1)
})

test('pixel operations preserve alpha and implement geometry and comparison correctly', async () => {
   const red = await png(2, 1, [255, 0, 0, 255]), blue = await png(2, 1, [0, 0, 255, 255])
   const gray = await processImageTool('grayscale', red)
   assert.deepEqual([...((await raw(gray.buffer)).data.subarray(0, 4))], [76, 76, 76, 255])
   const inverted = await processImageTool('negate', red)
   assert.deepEqual([...((await raw(inverted.buffer)).data.subarray(0, 4))], [0, 255, 255, 255])
   const transparent = await processImageTool('color-transparent', red, { color: '#ff0000', tolerance: 0 })
   assert.equal((await raw(transparent.buffer)).data[3], 0)
   const translucent = await png(2, 1, [255, 0, 0, 128])
   const recolored = await processImageTool('change-color', translucent, { source: '#ff0000', to: '#0000ff', tolerance: 0 })
   assert.deepEqual([...(await raw(recolored.buffer)).data.subarray(0, 4)], [0, 0, 255, 128])
   const recoloredAlpha = await processImageTool('change-color', translucent, { source: '#ff0000', to: '#0000ff40', tolerance: 0 })
   assert.deepEqual([...(await raw(recoloredAlpha.buffer)).data.subarray(0, 4)], [0, 0, 255, 64])
   const resized = await processImageTool('resize', await png(8, 4), { width: 4 })
   assert.deepEqual([resized.width, resized.height], [4, 2])
   const rotated = await processImageTool('rotate', await png(8, 4), { degrees: 90 })
   assert.deepEqual([rotated.width, rotated.height], [4, 8])
   const trimmed = await processImageTool('trim', red)
   assert.deepEqual([trimmed.width, trimmed.height], [2, 1])
   const comparison = await processImageTool('compare', red, { second: blue })
   assert.equal(comparison.sameSize, true)
   assert.ok(comparison.similarity < 100)
   const mismatch = await processImageTool('compare', red, { second: await png(1, 1) })
   assert.equal(mismatch.sameSize, false)
   assert.equal(mismatch.similarity, null)
})

test('conversion outputs supported formats and strip-metadata removes PNG/JPEG metadata losslessly', async () => {
   const image = await png(4, 4)
   assert.deepEqual(IMAGE_TOOL_FORMATS, ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ppm'])
   for (const format of IMAGE_TOOL_FORMATS) {
      const result = await processImageTool('convert', image, { format })
      assert.ok(result.buffer.length > 0, format)
      if (format === 'bmp') assert.equal(result.buffer.subarray(0, 2).toString(), 'BM')
      else if (format === 'ppm') assert.equal(result.buffer.subarray(0, 2).toString(), 'P6')
      else { const metadata = await sharp(result.buffer).metadata(); assert.equal(metadata.format, format === 'jpg' || format === 'jpeg' ? 'jpeg' : format === 'avif' ? 'heif' : format); if (format === 'avif') assert.equal(metadata.compression, 'av1') }
   }
   const text = chunk('tEXt', Buffer.from('Comment\0test'))
   const tagged = Buffer.concat([image.subarray(0, 33), text, image.subarray(33)])
   const stripped = await processImageTool('strip-metadata', tagged)
   assert.equal(stripped.buffer.includes(Buffer.from('tEXt')), false)
   assert.deepEqual((await raw(stripped.buffer)).data, (await raw(image)).data)
   const jpeg = await sharp(image).jpeg().toBuffer(), marker = Buffer.from([0xff, 0xe1, 0, 6, 0, 0, 0, 0])
   const taggedJpeg = Buffer.concat([jpeg.subarray(0, 2), marker, jpeg.subarray(2)])
   const strippedJpeg = await processImageTool('strip-metadata', taggedJpeg)
   assert.equal(strippedJpeg.buffer.equals(jpeg), true)
})

test('metadata stripping rejects oversized dimensions and oversized input without decoding', async () => {
   const image = await png(4, 4), pngHeader = Buffer.from(image.subarray(16, 29))
   pngHeader.writeUInt32BE(2049, 0)
   const oversizedPng = Buffer.concat([image.subarray(0, 8), chunk('IHDR', pngHeader), image.subarray(33)])
   await assert.rejects(processImageTool('strip-metadata', oversizedPng), { code: 'IMAGETOOLSORG_BAD_INPUT' })
   const jpeg = await sharp(image).jpeg().toBuffer(), oversizedJpeg = Buffer.from(jpeg), frame = oversizedJpeg.indexOf(Buffer.from([0xff, 0xc0]))
   assert.ok(frame >= 0)
   oversizedJpeg.writeUInt16BE(2049, frame + 7)
   await assert.rejects(processImageTool('strip-metadata', oversizedJpeg), { code: 'IMAGETOOLSORG_BAD_INPUT' })
   await assert.rejects(processImageTool('strip-metadata', Buffer.alloc(IMAGE_TOOL_MAX_BYTES + 1)), { code: 'IMAGETOOLSORG_BAD_INPUT' })
})

test('gallery and thumbnail parsers support pagination, selection and size aliases', () => {
   assert.deepEqual(parseGalleryArguments('https://example.test/a --page 2 --send 1,3-4'), { page: 2, send: [1, 3, 4], url: 'https://example.test/a' })
   assert.throws(() => parseGalleryArguments('https://example.test/a --send 1-4'), { code: 'IMAGETOOLSORG_BAD_INPUT' })
   assert.equal(parseThumbnailArguments('dQw4w9WgXcQ hq').size, 'hqdefault')
   assert.equal(parseThumbnailArguments('dQw4w9WgXcQ --list').list, true)
})

test('WhatsApp catalog and edit commands are registered and execute with fake media', async () => {
   const catalogPlugin = plugins.find(plugin => plugin.command === 'imagetools'), editPlugin = plugins.find(plugin => plugin.command === 'imgedit')
   assert.ok(catalogPlugin.hidden.includes('imgtools'))
   assert.equal(catalogPlugin.limit, false)
   const m = message(), sock = socket()
   await catalogPlugin.run(m, { text: 'kategori', isPrefix: '.' })
   assert.ok(m.replies[0].includes('resize'))
   const image = await png(4, 4)
   const edit = message({ msg: { mimetype: 'image/png' }, async download() { return image } })
   await editPlugin.run(edit, { sock, text: 'grayscale', isPrefix: '.' })
   assert.equal(sock.sent.length, 1)
   assert.equal(sock.sent[0][4].type, 'image')
   assert.equal((await sharp(sock.sent[0][1]).metadata()).format, 'png')
})

test('WhatsApp gallery lists, sends a selected image and rejects wrong platform URLs', async t => {
   const gallery = plugins.find(plugin => Array.isArray(plugin.command) && plugin.command.includes('gallery'))
   const image = await png(2, 2), calls = []
   t.mock.method(globalThis, 'fetch', async (url, options) => {
      const address = String(url); calls.push(address)
      if (address.startsWith('https://api.imagetools.org/')) return json({ title: 'Plugin gallery', total: 2, images: [{ url: 'https://cdn.example.test/one.png', filename: 'one.png' }, { url: 'https://cdn.example.test/two.png', filename: 'two.png' }] })
      if (address === 'https://cdn.example.test/two.png') return new Response(image, { headers: { 'content-type': 'image/png' } })
      throw new Error(`Unexpected URL ${address}`)
   })
   const m = message(), sock = socket(), url = 'https://plugin-gallery.example.test/page'
   await gallery.run(m, { sock, text: url, command: 'gallery', isPrefix: '.' })
   assert.ok(m.replies[0].includes('Plugin gallery'))
   assert.ok(m.replies[0].includes('#2'))
   await gallery.run(m, { sock, text: `${url} --send 2`, command: 'gallery', isPrefix: '.' })
   assert.equal(sock.sent.length, 1)
   assert.equal(sock.sent[0][4].fileName, 'two.png')
   assert.equal(calls.filter(address => address.startsWith('https://api.imagetools.org/')).length, 1)
   const wrong = message()
   await gallery.run(wrong, { sock, text: 'https://example.test/not-pinterest', command: 'pinterestimg', isPrefix: '.' })
   assert.ok(wrong.replies[0].includes('Pinterest'))
})

test('WhatsApp thumbnail lists without network and falls back to the next size', async t => {
   const thumbnail = plugins.find(plugin => plugin.command === 'ytthumb'), id = 'dQw4w9WgXcQ', image = await png(2, 2), calls = []
   t.mock.method(globalThis, 'fetch', async url => { const address = String(url); calls.push(address); return address.endsWith('/hqdefault.jpg') ? new Response(image, { headers: { 'content-type': 'image/png' } }) : new Response('missing', { status: 404 }) })
   const list = message(), sock = socket()
   await thumbnail.run(list, { sock, text: `${id} list`, isPrefix: '.' })
   assert.equal(calls.length, 0)
   assert.ok(list.replies[0].includes('maxresdefault'))
   const send = message()
   await thumbnail.run(send, { sock, text: id, isPrefix: '.' })
   assert.equal(calls.length, 3)
   assert.equal(sock.sent.length, 1)
   assert.ok(sock.sent[0][2].includes('hqdefault (fallback)'))
})
