import { videy } from '../../lib/scrapers/videy.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'videy',
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://videy.co/v?id=7ZH1ZRIF`)
         if (!args[0].includes('videy.co'))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await videy(args[0])
         await sock.sendMedia(m.chat, data.downloadUrl, '', m)
      }
      catch (error) {
         reportError('Plugin download/videy', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
