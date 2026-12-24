import { faa, nexray } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { bratSticker, fetchAsBuffer } from '../../lib/functions/utilities.js'
import { bratVideoSticker } from '../../lib/functions/ffmpeg.js'
import { unlink } from 'node:fs/promises'
import { reportError } from '../../lib/runtime.js'

export default {
   command: ['brathd', 'bratvidhd'],
   category: 'maker',
   async run (m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      let filePath
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} i'm here`)
         if (text.length > 150)
            return m.reply('❌ Maximum 150 characters.')
         await m.react('🕒')
         const isImage = command === 'brathd'
         filePath = await (
            isImage ?
               bratSticker(text) :
               bratVideoSticker(text)
         )
         const upload = await uguu(
            await fetchAsBuffer(filePath)
         )
         const endpoint = isImage ?
            nexray :
            faa
         const path = isImage ?
            'tools/remini' :
            'hdvid'
         const data = await endpoint(path, {
            url: upload
         })
         await sock.sendMedia(m.chat, data.result?.download_url || data, '', m, {
            sticker: true
         })
      }
      catch (error) {
         reportError('Plugin maker/brat-hd', error)
         await m.reply('❌ ' + error.message)
      }
      finally {
         if (filePath) await unlink(filePath).catch(() => {})
      }
   },
   premium: true,
   limit: 1
}
