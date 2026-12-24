import { capcut } from '../../lib/scrapers/capcut.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'capcut',
   hidden: 'cc',
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://www.capcut.com/watch/7178705274797067521?use_new_ui=0&template_id=7178705274797067521&share_token=66f8a56d-93a8-4339-a46f-795a2416809c&enter_from=template_detail&region=ID&language=in&platform=copy_link&is_copy_link=1/`)
         if (!args[0].includes('capcut.com'))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await capcut(args[0])
         await sock.sendMedia(m.chat, data.downloadUrl, data.title || '', m)
      }
      catch (error) {
         reportError('Plugin download/capcut', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
