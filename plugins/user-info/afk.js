import { isURL, isWhatsAppURL } from '../../lib/functions/common.js'

export default {
   command: 'afk',
   category: 'user info',
   async run(m, {
      text,
      user
   }) {
      if (isURL(text) || isWhatsAppURL(text))
         return m.reply('❌ You can\'t set a link as your AFK reason.')
      user.afkReason = text
      // Quoting only needs the key and payload. Keeping m also keeps reply/react
      // closures, the socket and its live runtime reachable from the database.
      user.afkContext = { key: { ...m.key }, message: m.message }
      user.afkTimestamp = user.lastSeen
      await m.reply(`🏷️ @${m.sender.split('@')[0]} is now AFK.`)
   }
}
