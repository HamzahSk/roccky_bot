import { catalog, categories, searchTools, toolInfo, appInfo, extractImages, youtubeThumbnail, downloadImage, imageToolsPlatform, ImageToolsError } from '../../lib/scrapers/imagetools.js'
import { IMAGE_TOOL_OPERATIONS, parseImageToolArguments, processImageTool } from '../../lib/functions/image-tools.js'
import { reportError } from '../../lib/runtime.js'

const galleryAliases = { gallery: 'gallery', gallerydl: 'gallery', extractimages: 'gallery', imgextract: 'gallery', 'gallery-downloader': 'gallery', pinterestimg: 'pinterest', pindl: 'pinterest', pinterestimages: 'pinterest', 'pinterest-image-downloader': 'pinterest', redditimg: 'reddit', redditimages: 'reddit', 'reddit-image-downloader': 'reddit', twitterimg: 'twitter', twimg: 'twitter', twitterimages: 'twitter', 'twitter-image-downloader': 'twitter' }
const thumbnailAliases = { max: 'maxresdefault', maxres: 'maxresdefault', maxresdefault: 'maxresdefault', hd: 'maxresdefault', '1280': 'maxresdefault', sd: 'sddefault', sddefault: 'sddefault', standard: 'sddefault', '640': 'sddefault', hq: 'hqdefault', hqdefault: 'hqdefault', high: 'hqdefault', '480': 'hqdefault', mq: 'mqdefault', mqdefault: 'mqdefault', medium: 'mqdefault', '320': 'mqdefault', default: 'default', low: 'default', small: 'default', '120': 'default' }
const cleanUrl = value => String(value || '').replace(/[),.!?]+$/, '')
const urlFrom = (text, m) => {
   const explicit = String(text || '').match(/https?:\/\/[^\s<>]+/i)?.[0]
   if (explicit) return cleanUrl(explicit)
   const quoted = m?.quoted?.text || m?.quoted?.body || ''
   return cleanUrl(String(quoted).match(/https?:\/\/[^\s<>]+/i)?.[0] || '')
}
const safeFile = (value, fallback) => String(value || fallback).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || fallback
const mimeExtension = mime => ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/tiff': 'tiff', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/x-icon': 'ico' })[mime] || 'bin'
const media = message => {
   const mime = message?.msg?.mimetype || message?.mimetype || ''
   return typeof mime === 'string' && mime.toLowerCase().startsWith('image/') && typeof message.download === 'function' ? message : null
}
const asBuffer = value => Buffer.isBuffer(value) ? value : value instanceof Uint8Array ? Buffer.from(value) : null
const replyError = async (m, error) => {
   if (error instanceof ImageToolsError) return m.reply('❌ ' + error.message)
   if (error?.code === 'DOWNLOAD_LIMIT') return m.reply('❌ Gambar melebihi batas unduhan bot (maks. 8 MB untuk ImageTools).')
   reportError('ImageTools', error)
   return m.reply('❌ Fitur ImageTools gagal diproses. Coba lagi nanti.')
}

export const parseGalleryArguments = (text = '') => {
   const tokens = String(text).trim().split(/\s+/).filter(Boolean), options = { page: 1, send: [], url: '' }
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (/^https?:\/\//i.test(token)) { options.url = cleanUrl(token); continue }
      const flag = token.match(/^--(page|halaman|send|kirim)(?:=(.*))?$/i)
      if (flag) {
         const value = flag[2] ?? tokens[i + 1]
         if (flag[2] === undefined && value && !value.startsWith('--')) i++
         if (flag[1].toLowerCase() === 'page' || flag[1].toLowerCase() === 'halaman') {
            if (!/^\d+$/.test(value || '') || Number(value) < 1 || Number(value) > 1000) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Halaman harus 1–1000.')
            options.page = Number(value)
         } else {
            const selection = value && !value.startsWith('--') ? value : '1'
            if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(selection)) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Pilih nomor gambar, contoh: --send 1,3-4 (maks. 3).')
            for (const part of selection.split(',')) {
               const [first, last = first] = part.split('-').map(Number)
               if (first < 1 || last < first || last > 1000 || last - first >= 3) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Nomor gambar harus 1–1000; maksimal 3 gambar per perintah.')
               for (let number = first; number <= last; number++) if (!options.send.includes(number)) options.send.push(number)
            }
            if (options.send.length > 3) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Maksimal 3 gambar per perintah. Contoh: --send 1,3-4.')
         }
      } else if (/^\d+$/.test(token) && options.url) options.page = Number(token)
      else if (token === '--list') continue
      else throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Opsi galeri tidak dikenal. Gunakan --page 2 atau --send 1,3-4.')
   }
   if (options.page < 1 || options.page > 1000) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Halaman harus 1–1000.')
   return options
}
export const parseThumbnailArguments = (text = '') => {
   const tokens = String(text).trim().split(/\s+/).filter(Boolean), options = { input: '', size: 'maxresdefault', list: false }
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], lower = token.toLowerCase()
      if (lower === 'list' || lower === '--list') options.list = true
      else if (lower === '--size' || lower === '--ukuran') { const value = tokens[++i]?.toLowerCase(); if (!thumbnailAliases[value]) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Ukuran: max, sd, hq, mq, default.'); options.size = thumbnailAliases[value] }
      else if (lower.startsWith('--size=') || lower.startsWith('--ukuran=')) { const value = lower.split('=')[1]; if (!thumbnailAliases[value]) throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Ukuran: max, sd, hq, mq, default.'); options.size = thumbnailAliases[value] }
      else if (thumbnailAliases[lower]) options.size = thumbnailAliases[lower]
      else if (!options.input) options.input = cleanUrl(token)
      else throw new ImageToolsError('IMAGETOOLSORG_BAD_INPUT', 'Gunakan satu URL/ID YouTube dan ukuran opsional.')
   }
   return options
}

const catalogHelp = prefix => `🖼️ *ImageTools.org*\n49 tool • 6 kategori • 21 halaman konversi • 6 bahasa.\n\n• ${prefix}imagetools kategori — daftar kategori\n• ${prefix}imagetools <kategori> — tool dalam kategori\n• ${prefix}imagetools cari <kata> — pencarian\n• ${prefix}imagetools info <slug> — detail/opsi\n• ${prefix}imagetools formats — 21 tautan konversi\n• ${prefix}imagetools all — semua 49 tool\n\n• ${prefix}imgedit <tool> [opsi] — kirim/balas gambar\n• ${prefix}gallery <url> [--page 2|--send 1,3-4]\n• ${prefix}ytthumb <url|id> [max|sd|hq|mq|default|list]\n• ${prefix}pinterestimg / ${prefix}redditimg / ${prefix}twitterimg <url>`
const editHelp = prefix => `🖼️ *ImageTools • Edit lokal*\nKirim gambar dengan caption atau balas gambar:\n${prefix}imgedit grayscale\n${prefix}imgedit resize 800x600\n${prefix}imgedit convert webp 85\n${prefix}imgedit compare (dua gambar / --url)\n\nTool: ${Object.keys(IMAGE_TOOL_OPERATIONS).join(', ')}.\nDetail: ${prefix}imagetools info <slug>. Maks. 8 MB / 4 juta piksel / 2048 px per sisi.`
const galleryHelp = (prefix, command) => `🖼️ *ImageTools • Galeri*\n${prefix}${command} <url> — daftar 10 gambar per halaman\n${prefix}${command} <url> --page 2 — halaman berikutnya\n${prefix}${command} <url> --send 1,3-4 — kirim maksimal 3 gambar\nBisa juga membalas pesan yang berisi URL. Hanya URL publik.`
const thumbnailHelp = prefix => `🖼️ *ImageTools • YouTube Thumbnail*\n${prefix}ytthumb <url|id> [max|sd|hq|mq|default|list]\nContoh: ${prefix}ytthumb dQw4w9WgXcQ hq\n${prefix}ytthumb <url> list — tampilkan 5 tautan tanpa unduh.`

const catalogPlugin = {
   command: 'imagetools', hidden: ['imgtools', 'itools', 'image-tools'], category: 'tools', limit: false,
   async run(m, { text = '', isPrefix = '.' }) {
      const [first = '', ...rest] = text.trim().split(/\s+/), query = rest.join(' '), lower = first.toLowerCase()
      if (!first || ['help', 'bantuan'].includes(lower)) return m.reply(catalogHelp(isPrefix))
      if (['kategori', 'categories', 'list'].includes(lower)) return m.reply('🖼️ *Kategori ImageTools*\n' + categories().map(item => `• ${item.id} — ${item.name} (${item.count})`).join('\n'))
      if (['format', 'formats', 'konversi', 'convert-pages'].includes(lower)) return m.reply('🖼️ *21 halaman konversi*\n' + catalog().convertPages.map(item => `• ${item.slug}: ${item.url}`).join('\n'))
      if (['all', 'tools', 'semua'].includes(lower)) return m.reply('🖼️ *49 tool ImageTools*\n' + categories().map(category => `*${category.id}* (${category.count}): ${catalog().tools.filter(tool => tool.category === category.id).map(tool => tool.slug).join(', ')}`).join('\n'))
      if (['cari', 'search'].includes(lower)) {
         if (!query) return m.reply(`Contoh: ${isPrefix}imagetools cari resize`)
         const found = searchTools(query)
         return m.reply(found.length ? `🖼️ *Hasil: ${query}* (${found.length})\n` + found.map(tool => `• ${tool.slug} — ${tool.name}${tool.local ? ' [lokal]' : tool.downloader ? ' [unduh]' : ' [web/tidak lokal]'}`).join('\n') : 'Tool tidak ditemukan. Coba kata lain atau lihat kategori.')
      }
      if (lower === 'info' && !query) { const info = appInfo(); return m.reply(`🖼️ *${info.name}*\nVersi situs: ${info.version}\nOperator: ${info.operator}\n${info.totalTools} tool / ${info.convertPages} halaman konversi / ${info.locales.join(', ')}\n${info.processing}`) }
      const category = categories().find(item => item.id === lower)
      if (category) return m.reply(`🖼️ *${category.name}* (${category.count})\n` + catalog().tools.filter(tool => tool.category === category.id).map(tool => `• ${tool.slug} — ${tool.name}${tool.local ? ' [lokal]' : tool.downloader ? ' [unduh]' : ' [web/tidak lokal]'}`).join('\n') + (category.id === 'convert' ? `\n21 tautan format: ${isPrefix}imagetools formats` : ''))
      const slug = lower === 'info' ? query : first
      try {
         const tool = toolInfo(slug), operation = IMAGE_TOOL_OPERATIONS[tool.slug]
         const lines = [`🖼️ *${tool.name}*`, `Slug: ${tool.slug}`, `Kategori: ${tool.categoryName}`, `Status: ${tool.local ? 'lokal di bot' : tool.downloader ? 'unduhan via API/URL' : 'tidak tersedia lokal'}`, tool.url]
         if (tool.unavailable) lines.push(tool.unavailable)
         if (tool.note) lines.push(tool.note)
         if (operation) lines.push(`${operation.description}\nContoh: ${isPrefix}imgedit ${operation.example}`)
         if (tool.redirectsTo) lines.push(`Situs: ${tool.redirectsTo}`)
         return m.reply(lines.join('\n'))
      } catch (error) { return replyError(m, error) }
   }
}

const editPlugin = {
   command: 'imgedit', hidden: ['imageedit', 'imgtool', 'imagetool'], category: 'tools', limit: 1,
   async run(m, { sock, text = '', isPrefix = '.' }) {
      const [slug = '', ...tokens] = text.trim().split(/\s+/)
      if (!slug || ['help', 'bantuan', 'list'].includes(slug.toLowerCase())) return m.reply(editHelp(isPrefix))
      try {
         const parsed = parseImageToolArguments(slug.toLowerCase(), tokens), { operation, options } = parsed
         if (['resize', 'extent'].includes(operation) && !tokens.length) return m.reply(`💭 ${IMAGE_TOOL_OPERATIONS[operation].description}\nContoh: ${isPrefix}imgedit ${IMAGE_TOOL_OPERATIONS[operation].example}`)
         const current = media(m), quoted = media(m.quoted), base = quoted || current
         if (!base) return m.reply(`💭 Kirim atau balas gambar dengan ${isPrefix}imgedit ${operation}.`)
         if (['compare', 'composite'].includes(operation) && !options.url && !(current && quoted)) return m.reply(`💭 ${operation} memerlukan dua gambar: kirim gambar dengan caption sambil membalas gambar lain, atau tambahkan --url <gambar-kedua>.`)
         await m.react?.('🕒')
         const input = asBuffer(await base.download())
         if (!input) return m.reply('❌ Gambar gagal diunduh dari WhatsApp.')
         const second = current && quoted && ['compare', 'composite'].includes(operation) ? asBuffer(await current.download()) : null
         if (current && quoted && ['compare', 'composite'].includes(operation) && !second) return m.reply('❌ Gambar kedua gagal diunduh dari WhatsApp.')
         const result = await processImageTool(operation, input, { ...options, ...(second && operation === 'compare' ? { second } : {}), ...(second && operation === 'composite' ? { overlay: second } : {}) })
         if (operation === 'compare') return m.reply(result.sameSize ? `🖼️ *Perbandingan gambar*\nUkuran: ${result.width}×${result.height}\nKemiripan RGB: ${result.similarity}%\nRata-rata beda kanal: ${result.meanChannelDiff}/255` : `🖼️ *Perbandingan gambar*\nUkuran berbeda: ${result.first.width}×${result.first.height} vs ${result.second.width}×${result.second.height}. Persentase hanya tersedia untuk ukuran yang sama.`)
         const document = !['png', 'jpg', 'jpeg', 'webp'].includes(result.extension)
         return sock.sendMedia(m.chat, result.buffer, `✅ ${operation}${result.width ? ` • ${result.width}×${result.height}` : ''}`, m, { type: document ? 'document' : 'image', mimetype: result.mime, fileName: `imagetools-${operation}.${result.extension}` })
      } catch (error) { return replyError(m, error) }
   }
}

const galleryPlugin = {
   command: ['gallery', 'pinterestimg', 'redditimg', 'twitterimg'], hidden: ['gallerydl', 'extractimages', 'imgextract', 'gallery-downloader', 'pindl', 'pinterestimages', 'pinterest-image-downloader', 'redditimages', 'reddit-image-downloader', 'twimg', 'twitterimages', 'twitter-image-downloader'], category: 'download', limit: 1,
   async run(m, { sock, text = '', command = 'gallery', isPrefix = '.' }) {
      const platform = galleryAliases[command] || 'gallery'
      if (['help', 'bantuan', '--help'].includes(text.trim().toLowerCase())) return m.reply(galleryHelp(isPrefix, command))
      try {
         const options = parseGalleryArguments(text), url = options.url || urlFrom(text, m)
         if (!url) return m.reply(galleryHelp(isPrefix, command))
         if (platform !== 'gallery') imageToolsPlatform(url, platform)
         await m.react?.('🕒')
         const result = await extractImages(url)
         if (!result.images.length) return m.reply('❌ Tidak ada gambar yang bisa diekstrak dari URL ini.')
         if (options.send.length) {
            const selected = options.send.map(index => result.images.find(image => image.index === index)).filter(Boolean)
            if (!selected.length) return m.reply('❌ Nomor gambar tidak tersedia. Gunakan daftar galeri untuk melihat nomor yang valid.')
            const failed = []
            for (const image of selected) {
               try {
                  const downloaded = await downloadImage(image.url), extension = mimeExtension(downloaded.mime), document = !['image/png', 'image/jpeg', 'image/webp'].includes(downloaded.mime)
                  const filename = image.filename ? safeFile(image.filename, `image-${image.index}.${extension}`) : `image-${image.index}.${extension}`
                  await sock.sendMedia(m.chat, downloaded.buffer, `🖼️ #${image.index}${image.filename ? ` • ${safeFile(image.filename, '')}` : ''}`, m, { type: document ? 'document' : 'image', mimetype: downloaded.mime, fileName: filename.includes('.') ? filename : `${filename}.${extension}` })
               } catch (error) { failed.push(`#${image.index}`); if (!(error instanceof ImageToolsError)) reportError('ImageTools gallery media', error) }
            }
            if (failed.length) return m.reply(`⚠️ Gagal mengunduh ${failed.join(', ')}. URL mungkin kedaluwarsa atau tidak dapat diakses.`)
            return
         }
         const pageSize = 10, pages = Math.ceil(result.images.length / pageSize)
         if (options.page > pages) return m.reply(`❌ Halaman tidak tersedia. Total ${pages} halaman (${result.images.length} gambar yang dapat diunduh).`)
         const items = result.images.slice((options.page - 1) * pageSize, options.page * pageSize)
         return m.reply(`🖼️ *ImageTools • Galeri*\n${result.title || 'Tanpa judul'}\nTotal: ${result.total} • Halaman ${options.page}/${pages}\n\n` + items.map(image => `#${image.index} ${image.filename || 'Gambar'}\n${image.url}`).join('\n\n') + `\n\nKirim: ${isPrefix}${command} ${url} --send ${items[0].index}${items[1] ? `,${items[1].index}` : ''}`)
      } catch (error) { return replyError(m, error) }
   }
}

const thumbnailPlugin = {
   command: 'ytthumb', hidden: ['ytthumbnail', 'youtubethumb', 'youtubethumbnail', 'thumbyt', 'youtube-thumbnail-downloader'], category: 'download', limit: 1,
   async run(m, { sock, text = '', isPrefix = '.' }) {
      if (['help', 'bantuan', '--help'].includes(text.trim().toLowerCase())) return m.reply(thumbnailHelp(isPrefix))
      try {
         const options = parseThumbnailArguments(text), input = options.input || urlFrom(text, m)
         if (!input) return m.reply(thumbnailHelp(isPrefix))
         const result = youtubeThumbnail(input)
         if (options.list) return m.reply(`🖼️ *YouTube • ${result.videoId}*\n` + result.thumbnails.map(item => `${item.size}: ${item.url}`).join('\n'))
         await m.react?.('🕒')
         const start = result.thumbnails.findIndex(item => item.size === options.size)
         for (const item of result.thumbnails.slice(start)) {
            try {
               const downloaded = await downloadImage(item.url)
               return sock.sendMedia(m.chat, downloaded.buffer, `🖼️ YouTube • ${item.size}${item.size !== options.size ? ' (fallback)' : ''}`, m, { type: 'image', mimetype: downloaded.mime, fileName: `youtube-${result.videoId}-${item.size}.jpg` })
            } catch (error) { if (!(error instanceof ImageToolsError)) reportError('ImageTools thumbnail', error) }
         }
         return m.reply('❌ Thumbnail tidak tersedia. Video mungkin privat/dihapus atau CDN menolak permintaan.')
      } catch (error) { return replyError(m, error) }
   }
}

export default [catalogPlugin, editPlugin, galleryPlugin, thumbnailPlugin]
