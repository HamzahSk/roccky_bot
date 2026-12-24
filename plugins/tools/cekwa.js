import { extractNumber } from '../../lib/serialize.js'
import { frame } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'cekwa',
   hidden: 'onwa',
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
         const number = userId.split('@')[0]
         await m.react('🕒')
         const [result] = await sock.onWhatsApp(number)
         if (!result?.exists)
            return m.reply(frame('CEK WA', [
               `*Number*: ${number}`,
               `*Status*: ❌ Belum terdaftar di WhatsApp`
            ], '📱'))
         const print = frame('CEK WA', [
            `*Number*: ${result.jid?.split('@')[0] || number}`,
            `*Status*: ✅ Terdaftar di WhatsApp`
         ], '📱')
         await m.reply(print)
      }
      catch (error) {
         reportError('Plugin tools/cekwa', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}