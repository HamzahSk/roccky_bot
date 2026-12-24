import { isMimeGif, isMimeImage, isMimeVideo, isMimeWebP } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'sticker',
   hidden: ['s', 'stiker', 'svid'],
   category: 'maker',
   async run (m, {
      sock,
      text
   }) {
      try {
         const q = m.quoted?.download ? m.quoted : m
         const mimetype = q?.msg?.mimetype || q?.mimetype || ''
         if (!q?.download || (!isMimeImage(mimetype) && !isMimeVideo(mimetype) && !isMimeGif(mimetype) && !isMimeWebP(mimetype)))
            return m.reply('💭 Send or reply to an image, GIF, video, or sticker to make it as a sticker.')
         const [stickerPackName = '', stickerPackPublisher = ''] = (text || '').split('|').map(value => value.trim())
         await m.react('🕒')
         const media = await q.download()
         if (!Buffer.isBuffer(media) || !media.length)
            return m.reply('❌ Failed to download the media.')
         await sock.sendMedia(m.chat, media, '', m, {
            sticker: true,
            mimetype,
            ...(stickerPackName && { stickerPackName }),
            ...(stickerPackPublisher && { stickerPackPublisher })
         })
      }
      catch (error) {
         reportError('Plugin maker/sticker', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
