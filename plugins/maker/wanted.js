import { nexray } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'
import { resizeImage } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'wanted',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!isMimeImage(mimetype))
            return m.reply('💭 Provide an image.')
         await m.react('🕒')
         const buffer = await resizeImage(
            await q.download(),
            720, null
         )
         const upload = await uguu(buffer)
         const data = await nexray('editor/wanted', {
            url: upload
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m, {
            sticker: true
         })
      }
      catch (error) {
         reportError('Plugin maker/wanted', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}