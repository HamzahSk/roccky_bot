import { deline } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'smeme',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!isMimeImage(mimetype))
            return m.reply('💭 Provide an image to create sticker.')
         const [top = '', bottom = ''] = text.split('|')
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} nice | gurl`)
         await m.react('🕒')
         const upload = await uguu(
            await q.download()
         )
         const data = await deline('maker/smeme', {
            top,
            bottom,
            image: upload
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m, {
            sticker: true
         })
      }
      catch (error) {
         reportError('Plugin maker/smeme', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}