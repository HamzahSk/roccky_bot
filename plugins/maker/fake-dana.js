import { zenzxz } from '../../lib/request.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'fakedana',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 100000`)
         await m.react('🕒')
         const path = text.includes('--crop') ?
            'fakedana' :
            'fakedanav2'
         const data = await zenzxz('maker/' + path, {
            nominal: text.replace('--crop', '')
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin maker/fake-dana', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}