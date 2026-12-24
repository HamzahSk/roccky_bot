import { nexray } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'blurface',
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
            return m.reply('💭 Provide an image to blur face.')
         await m.react('🕒')
         const upload = await uguu(
            await q.download()
         )
         const data = await nexray('tools/blurface', {
            url: upload
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin tools/blur-face', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}