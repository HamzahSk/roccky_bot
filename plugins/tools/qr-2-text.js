import { faa } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'qr2text',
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
            return m.reply('💭 Provide an image to read qr code.')
         await m.react('🕒')
         const upload = await uguu(
            await q.download()
         )
         const data = await faa('qr-detect', {
            url: upload
         })
         if (!data.status)
            return m.reply('❌ Failed to get data.')
         await m.reply(data.result)
      }
      catch (error) {
         reportError('Plugin tools/qr-2-text', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}