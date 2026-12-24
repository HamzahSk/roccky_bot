import { deline } from '../../lib/request.js'
import { randomInteger } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'fakexnxx',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         const [caption, name = m.pushName] = text.split('|')
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} brother!? | itsliaaa`)
         await m.react('🕒')
         const data = await deline('maker/fake-xnxx', {
            name,
            quote: caption,
            likes: randomInteger(100, 1000),
            dislikes: randomInteger(1, 10)
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin maker/fake-xnxx', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}