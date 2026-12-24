import { faa } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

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
         const buffer = await q.download()
         if (!Buffer.isBuffer(buffer) || !buffer.length)
            return m.reply('❌ Failed to download the image.')
         const upload = await uguu(buffer)
         if (typeof upload !== 'string' || !/^https?:\/\//i.test(upload.trim()))
            return m.reply('❌ Failed to upload the image.')
         const data = await faa('nano-banana', {
            url: upload.trim(),
            prompt: text
         })
         // Non-image provider replies arrive as parsed JSON/text and an
         // empty body as an empty Buffer; neither is an edited image.
         if (!Buffer.isBuffer(data) || !data.length)
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('ai nano-banana', error)
         await m.reply('❌ ' + (error?.message || 'Failed to get data.'))
      }
   },
   limit: 1
}
