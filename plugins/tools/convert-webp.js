import { isMimeWebP } from '../../lib/functions/common.js'
import { stickerToImage, stickerToVideo } from '../../lib/functions/ffmpeg.js'
import { reportError } from '../../lib/runtime.js'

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
         // Real ffmpeg conversion (lib/functions/ffmpeg.js): the helpers own
         // their UUID-named temp files and unlink them in a finally block.
         const data = isNeedVideoConvert ? await stickerToVideo(buffer) : await stickerToImage(buffer)
         if (!Buffer.isBuffer(data) || !data.length)
            return m.reply('❌ Failed to convert the sticker.')
         await sock.sendMedia(m.chat, data, '', m, {
            type: isNeedVideoConvert ? 'video' : 'image',
            mimetype: isNeedVideoConvert ? 'video/mp4' : 'image/png'
         })
      }
      catch (error) {
         reportError('tools convert-webp', error)
         await m.reply('❌ ' + (error?.message || 'Failed to convert the sticker.'))
      }
   },
   limit: 1
}
