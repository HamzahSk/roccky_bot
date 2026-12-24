import { nexray } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'ocr',
   category: 'tools',
   async run(m, {
      sock,
      isPrefix,
      command
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!isMimeImage(mimetype))
            return m.reply('💭 Provide an image to recognize the characters.')
         await m.react('🕒')
         const upload = await uguu(
            await q.download()
         )
         const data = await nexray('tools/ocr', {
            url: upload
         })
         if (!data.status)
            return m.reply('❌ Failed to get data.')
         await m.reply(data.result.text)
      }
      catch (error) {
         reportError('Plugin tools/character-recognition', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}