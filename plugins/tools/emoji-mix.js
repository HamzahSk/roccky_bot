import { nexray } from '../../lib/request.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'emojimix',
   hidden: 'mix',
   category: 'tools',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         const [emoji1, emoji2] = text.split('+')
         if (!emoji1 || !emoji2)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 😁+😆`)
         await m.react('🕒')
         const data = await nexray('tools/emojimix', {
            emoji1,
            emoji2
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m, {
            sticker: true
         })
      }
      catch (error) {
         reportError('Plugin tools/emoji-mix', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}