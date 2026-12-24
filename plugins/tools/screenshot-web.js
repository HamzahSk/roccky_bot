import { zenzxz } from '../../lib/request.js'
import { isURL } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'ssweb',
   category: 'tools',
   async run(m, {
      sock,
      isPrefix,
      command,
      args
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://www.npmjs.com/package/baileys/`)
         if (!isURL(args[0]))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await zenzxz('tools/ssweb', {
            url: args[0]
         })
         if (!data.status)
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data.result.url, '', m)
      }
      catch (error) {
         reportError('Plugin tools/screenshot-web', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}