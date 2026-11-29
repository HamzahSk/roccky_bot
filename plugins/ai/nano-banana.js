import { faa } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'

export default {
   command: 'nanobanana',
   category: 'ai',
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
            return m.reply('💭 Provide an image to edit it.')
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} add eye glasses!`)
         await m.react('🕒')
         const upload = await uguu(
            await q.download()
         )
         const data = await faa('nano-banana', {
            url: upload,
            prompt: text
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}