import { extractNumber } from '../../lib/serialize.js'
import { frame } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'cekstatus',
   hidden: 'about',
   category: 'tools',
   async run(m, {
      sock,
      command,
      isPrefix
   }) {
      try {
         const userId = extractNumber(m)
         if (!userId)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 6281234567890`)
         if (userId.startsWith(ownerNumber))
            return m.reply('❌ Can\'t get owner status.')
         await m.react('🕒')
         const status = await sock.fetchStatus(userId)
         if (!status?.status)
            return m.reply('❌ User didn\'t set a status.')
         const print = frame('ABOUT', status.status.split(/\r?\n/), '💭')
         await m.reply(print)
      }
      catch (error) {
         reportError('Plugin tools/cekstatus', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}