import { REACTION_TEXTS } from '../../lib/constants.js'
import { request } from '../../lib/request.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: Object.keys(REACTION_TEXTS),
   category: 'reaction',
   async run(m, {
      sock,
      command
   }) {
      try {
         await m.react('🕒')
         const path = command === 'kicked' ?
            'kick' :
            command
         const data = await request(`https://api.waifu.pics/sfw/${path}`)
         if (!data?.url) return m.reply('❌ Failed to get data.')
         const userId =
            m.quoted?.sender ||
            m.mentionedJid[0]
         const message = REACTION_TEXTS[command]
         const context = await sock.sendMedia(m.chat, data.url, '', m, {
            sticker: true
         })
         if (userId && message)
            await sock.sendText(
               m.chat,
               `✨ @${m.sender.split('@')[0]} ${message} ${
                  userId === m.sender
                     ? 'themselves'
                     : `@${userId.split('@')[0]}`
               }`,
               context,
               { mentions: [m.sender, userId] }
            )
      }
      catch (error) {
         reportError('Plugin maker/reaction', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: true
}