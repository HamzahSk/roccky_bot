import { nexray } from '../../lib/request.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'fakeff',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} itsliaaa`)
         await m.react('🕒')
         const data = await nexray('maker/fakelobyff', {
            nickname: text
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin maker/fake-ff', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}