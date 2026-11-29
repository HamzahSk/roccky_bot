import { isMimeWebP, stickerToImage, stickerToVideo } from '../../lib/Utilities.js'

export default {
   command: ['toimage', 'tovideo'],
   hidden: ['toimg', 'tovid'],
   category: 'tools',
   async run (m, { sock, command }) {
      try {
         const q = m.quoted?.download ? m.quoted : m
         const mimetype = q?.msg?.mimetype || q?.mimetype || ''
         if (!q?.download || !isMimeWebP(mimetype))
            return m.reply('💭 Send or reply to a WebP sticker.')
         await m.react('🕒')
         const buffer = await q.download()
         if (!Buffer.isBuffer(buffer) || !buffer.length)
            return m.reply('❌ Failed to download the sticker.')
         const isNeedVideoConvert = command === 'tovid' || command === 'tovideo'
         const data = isNeedVideoConvert ? await stickerToVideo(buffer) : await stickerToImage(buffer)
         await sock.sendMedia(m.chat, data, '', m, {
            type: isNeedVideoConvert ? 'video' : 'image',
            mimetype: isNeedVideoConvert ? 'video/mp4' : 'image/png'
         })
      }
      catch (error) {
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
