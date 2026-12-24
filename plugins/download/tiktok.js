import { unlink, stat } from 'node:fs/promises'
import { fileTypeFromFile } from 'file-type'
import sharp from 'sharp'
import { reportError } from '../../lib/runtime.js'
import { sendAlbumMedia } from '../../lib/functions/downloader.js'

const formatCount = value => {
   const count = Number(value)
   return value != null && Number.isFinite(count) && count >= 0
      ? count.toLocaleString('id-ID')
      : '-'
}

const sendActions = async (m, sock, options) => {
   if (typeof sock.sendButton === 'function') {
      try {
         return await sock.sendButton(m.chat, {
            ...options,
            fallbackText: options.text,
            fallback: false
         })
      }
      catch {
         // Satu fallback teks, termasuk jika klien tidak mendukung tombol.
      }
   }
   return m.reply(options.text)
}

export default {
   command: ['tiktok', 'tikwm', 'ttmp3', 'ttvn'],
   hidden: ['tt', 'ttmp4', 'ttwm'],
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args = [],
      text,
      Func,
      Scrap
   }) {
      const prefix = isPrefix || ''
      const exampleUrl = 'https://vt.tiktok.com/ZSUYJLQfg/'
      const usage = `👉🏻 *Contoh*: ${prefix + command} ${exampleUrl}\n\n` +
         `🎬 ${prefix}tiktok <url> — video tanpa watermark\n` +
         `🎞️ ${prefix}tikwm <url> — video dengan watermark\n` +
         `🎵 ${prefix}ttmp3 <url> — audio MP3\n` +
         `🎙️ ${prefix}ttvn <url> — voice note`
      let sourceUrl
      const owned = new Set()

      try {
         const candidates = String(text || args.join(' ')).match(/(?:https?:\/\/[^\s<>"']+|(?<![\w./@-])(?:[a-z0-9-]+\.)*tiktok\.com\/[^\s<>"']+)/gi) || []
         if (!candidates.length) return m.reply(usage)
         try {
            const candidate = candidates[0].replace(/[),.!?;]+$/, '')
            const url = new URL(candidate.includes('://') ? candidate : `https://${candidate}`)
            if (!['http:', 'https:'].includes(url.protocol) ||
               !(url.hostname === 'tiktok.com' || url.hostname.endsWith('.tiktok.com')) ||
               url.username || url.password || url.port)
               return m.reply(`❌ Gunakan tautan TikTok yang valid.\n\n${usage}`)
            sourceUrl = url.href
         }
         catch {
            return m.reply(`❌ Gunakan tautan TikTok yang valid.\n\n${usage}`)
         }

         await m.react('🕒')

         const isNeedAudio = command === 'ttmp3' || command === 'ttvn'
         const isNeedWatermark = command === 'tikwm' || command === 'ttwm'
         let data, formats, selectedFormat, downloads
         // Re-extract once when a CDN URL has expired or returns invalid content.
         for (let attempt = 0; attempt < 2; attempt++) {
            try {
               data = await Scrap.resolveTikTok(sourceUrl)
               if (!data || typeof data !== 'object') throw new Error('Invalid TikTok response')
               const images = Array.isArray(data.images) ? data.images : []
               formats = [
                  { command: 'ttmp3', label: '🎵 Audio MP3', title: 'Audio MP3', urls: [data.music], type: 'audio' },
                  { command: 'ttvn', label: '🎙️ Voice Note', title: 'Voice note', urls: [data.music], type: 'audio' },
                  ...(images.length ? [
                     { command: 'ttmp4', label: '🖼️ Slideshow', title: 'Slideshow', urls: images, type: 'image' }
                  ] : [
                     { command: 'ttmp4', label: '🎬 Tanpa Watermark', title: 'Video tanpa watermark', urls: [data.hdplay || data.play], type: 'video' },
                     { command: 'tikwm', label: '🎞️ Dengan Watermark', title: 'Video dengan watermark', urls: [data.wmplay], type: 'video' }
                  ])
               ].filter(format => format.urls.length && format.urls.every(url => typeof url === 'string' && url.length))
               const requested = isNeedAudio ? command : isNeedWatermark ? 'tikwm' : 'ttmp4'
               selectedFormat = formats.find(format => format.command === requested)
               if (!selectedFormat) throw new Error('Requested format unavailable')
               if (selectedFormat.urls.length > 35) throw new Error('Too many slideshow images')
               downloads = []
               let totalBytes = 0
               // Validate all slides before sending any of them. Never pass untrusted URLs to sendMedia.
               for (const value of selectedFormat.urls) {
                  const url = new URL(value, 'https://www.tikwm.com')
                  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
                     throw new Error('Invalid media URL')
                  const file = await Func.persistToFile(url.href)
                  owned.add(file)
                  const detected = await fileTypeFromFile(file)
                  const type = selectedFormat.type
                  if (!detected || !detected.mime.startsWith(`${type}/`)) throw new Error('Invalid downloaded media')
                  if (type === 'video' && detected.mime !== 'video/mp4') throw new Error('Unsupported video container')
                  if (type === 'image') await sharp(file).stats()
                  else {
                     const probe = await Func.probeMedia(file)
                     if (!probe.streams?.some(stream => stream.codec_type === type) || !(Number(probe.format?.duration) > 0))
                        throw new Error('Invalid downloaded media')
                  }
                  totalBytes += (await stat(file)).size
                  if (totalBytes > (Number(global.maxDownloadBytes) || 32 * 1024 * 1024))
                     throw new Error('TikTok media exceeds configured download limit')
                  downloads.push({ file, ...detected })
               }
               break
            }
            catch (error) {
               for (const file of owned) await unlink(file).catch(cleanupError => reportError('TikTok cleanup', cleanupError))
               owned.clear()
               if (attempt === 1) throw error
            }
         }

         const duration = Number(data.duration)
         const durationText = data.duration != null && Number.isFinite(duration) && duration >= 0 ? `${duration}s` : '-'
         const author = data.author || {}
         let caption = `🎬 *TIKTOK DOWNLOADER*\n\n`
         caption += `📝 *Title*: ${data.title || 'Tanpa judul'}\n`
         caption += `👤 *Author*: ${author.nickname || author.unique_id || 'Tidak diketahui'}${author.unique_id ? ` (@${author.unique_id})` : ''}\n`
         caption += `⏱️ *Duration*: ${durationText}\n`
         caption += `📥 *Format*: ${selectedFormat.title}\n\n`
         caption += `📊 *Statistics*:\n`
         caption += ` └  👁️ *Views*: ${formatCount(data.play_count)}\n`
         caption += ` └  ❤️ *Likes*: ${formatCount(data.digg_count)}\n`
         caption += ` └  💬 *Comments*: ${formatCount(data.comment_count)}\n`
         caption += ` └  🔁 *Shares*: ${formatCount(data.share_count)}\n\n`
         caption += `🎵 *Music*: ${data.music_info?.title || 'Tidak diketahui'}\n`
         caption += `🔗 *Source*: ${sourceUrl}`

         const cleanTitle = String(data.title || 'tiktok_media').replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 80)

         let sentMedia
         let isOver = false
         // Slideshow: one WhatsApp album message from the already downloaded
         // and validated local files (never raw provider URLs), caption on
         // the first item. Oversized images keep the per-file document path
         // below; a single image also stays an ordinary send. Album failure
         // falls back to per-image sends inside sendAlbumMedia, and the
         // finally block below still cleans up every owned temp file.
         const albumDownloads = selectedFormat.type === 'image' && downloads.length > 1 &&
            (await Promise.all(downloads.map(async download => (await stat(download.file)).size))).every(size => size <= 50 * 1024 * 1024)
            ? downloads
            : null
         if (albumDownloads) {
            sentMedia = await sendAlbumMedia(m, sock, albumDownloads.map(download => ({
               type: 'image',
               source: download.file,
               mimetype: download.mime
            })), {
               caption,
               numbered: true,
               sendOne: (item, index, itemCaption) => sock.sendMessage(m.chat, {
                  image: { url: item.source },
                  mimetype: item.mimetype,
                  fileName: `${cleanTitle}_${index + 1}.${albumDownloads[index].ext}`,
                  caption: itemCaption
               }, { quoted: m })
            })
         }
         for (const [index, download] of (albumDownloads ? [] : downloads).entries()) {
            let file = download.file
            let mime = download.mime
            let extension = download.ext
            if (isNeedAudio) {
               file = command === 'ttvn' ? await Func.toPTT(file) : await Func.toAudio(file)
               owned.add(file)
               mime = command === 'ttvn' ? 'audio/ogg; codecs=opus' : 'audio/mpeg'
               extension = command === 'ttvn' ? 'ogg' : 'mp3'
            }
            isOver = (await stat(file)).size > 50 * 1024 * 1024
            const type = isOver ? 'document' : selectedFormat.type
            sentMedia = await sock.sendMessage(m.chat, {
               [type]: { url: file },
               mimetype: mime,
               fileName: `${cleanTitle}${downloads.length > 1 ? `_${index + 1}` : ''}.${extension}`,
               ...(type !== 'audio' ? { caption: index === 0 ? caption : `${index + 1}/${downloads.length}` } : { ptt: command === 'ttvn' })
            }, { quoted: m })
         }

         await m.react('✅')

         // DOCS_BAILEYS.md: quick_reply tanpa campuran CTA/list agar kompatibel di Web.
         const buttons = formats.filter(format => format !== selectedFormat).map(format => ({
            type: 'reply',
            displayText: format.label,
            id: `${prefix + format.command} ${sourceUrl}`
         }))
         if (buttons.length) {
            // Audio/voice note biasa tidak menampilkan caption.
            const text = (isNeedAudio && !isOver ? `${caption}\n\n` : '') +
               `✅ *${selectedFormat.title} terkirim${isOver ? ' sebagai dokumen' : ''}.*\n\n` +
               'Pilih format lain untuk tautan ini.\nJika tombol tidak muncul, ketik:\n' +
               buttons.map(button => `${button.displayText}: ${button.id}`).join('\n')
            try {
               await sendActions(m, sock, {
                  header: '📥 Format TikTok',
                  text,
                  footer: 'Pilih format yang ingin diunduh',
                  buttons,
                  quoted: sentMedia || m
               })
            }
            catch (error) {
               // Kegagalan menu opsional tidak membatalkan unduhan yang sudah terkirim.
               reportError('TikTok format menu', error)
            }
         }
      }
      catch (error) {
         reportError('TikTok', error)
         await m.react('❌')
         const reason = ['TimeoutError', 'AbortError'].includes(error?.name)
            ? 'Layanan TikTok terlalu lama merespons. Coba lagi sebentar.'
            : 'Gagal mengunduh format TikTok ini. Tautan mungkin kedaluwarsa, unggahan tidak tersedia, atau format tidak didukung. Coba lagi sebentar.'
         const retryCommand = `${prefix + command} ${sourceUrl}`
         await sendActions(m, sock, {
            text: `❌ ${reason}\n\n🔄 Coba lagi:\n${retryCommand}`,
            buttons: [{ type: 'reply', displayText: '🔄 Coba Lagi', id: retryCommand }],
            quoted: m
         })
      }
      finally {
         for (const file of owned) await unlink(file).catch(error => reportError('TikTok cleanup', error))
      }
   },
   limit: 1
}
