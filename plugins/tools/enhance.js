import { faa, nexray } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { isMimeImage, isMimeVideo } from '../../lib/functions/common.js'

export default {
   command: 'hd',
   hidden: 'enhance',
   category: 'tools',
   async run(m, {
      sock,
      isPremium,
      isPrefix,
      command
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         const isVideo = isMimeVideo(mimetype)
         if (!isMimeImage(mimetype) && !isVideo)
            return m.reply('💭 Provide an image or video to enhance it.')
         if (isVideo && !isPremium)
            return m.reply('⚠️ This command only for premium.')
         await m.react('🕒')
         const upload = await uguu(
            await q.download()
         )
         const endpoint = isVideo ?
            faa :
            nexray
         const path = isVideo ?
            'hdvid' :
            'tools/remini'
         const data = await endpoint(path, {
            url: upload
         })
         await sock.sendMedia(m.chat, data.result?.download_url || data, '', m)
      }
      catch (error) {
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}