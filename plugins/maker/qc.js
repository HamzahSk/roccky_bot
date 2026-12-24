import { nekolabs } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { fetchAsBuffer } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'qc',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} hello`)
         if (text.length > 150)
            return m.reply('❌ Maximum 150 characters.')
         await m.react('🕒')
         const profilePicture = await sock.profilePicture(m.sender)
         const upload = await uguu(
            await fetchAsBuffer(profilePicture)
         )
         const data = await nekolabs('canvas/quote-chat', {
            text,
            name: m.pushName,
            profile: upload,
            color: '#000000'
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m, {
            sticker: true
         })
      }
      catch (error) {
         reportError('Plugin maker/qc', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}