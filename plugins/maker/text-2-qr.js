import { faa } from '../../lib/request.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'text2qr',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} I love you, big brother.`)
         await m.react('🕒')
         const data = await faa('qr-create', {
            text
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin maker/text-2-qr', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}