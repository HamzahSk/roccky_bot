import { frame } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: ['listbanned', 'listtoxic'],
   category: 'other',
   async run(m, {
      sock,
      db,
      setting,
      command
   }) {
      try {
         if (command === 'listbanned') {
            const users = [...new Set(db.users.values())]
               .filter(user => user.banned)
            if (!users.length)
               return m.reply('❌ No users have been banned at this time.')
            const printList = frame('BANNED LIST', users.map(user => '@ ' + user.jid.split('@')[0]), '🚫')
            await m.reply(printList)
         }
         else if (command === 'listtoxic') {
            const printList = frame('TOXIC LIST', setting.forbiddenWords.map(word => word), '🗣️')
            await m.reply(printList)
         }
      }
      catch (error) {
         reportError('Plugin other/list-data', error)
         await m.reply('❌ ' + error.message)
      }
   }
}