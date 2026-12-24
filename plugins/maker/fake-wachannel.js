import { zenzxz } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { fetchAsBuffer } from '../../lib/functions/utilities.js'
import { randomInteger } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'fakewachannel',
   category: 'maker',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         const [name = m.pushName, followers = `${randomInteger(100, 10000)}`, desc = 'Weekly fresh updates', date = '27/05/26'] = text.split('|')
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} Starseed | 1000 | Weekly fresh updates | 27/05/26`)
         await m.react('🕒')
         let profilePicture
         if (mimetype)
            profilePicture = await q.download()
         else
            profilePicture = await sock.profilePicture(m.sender)
         const upload = await uguu(
            await fetchAsBuffer(profilePicture)
         )
         const data = await zenzxz('maker/fakechannel', {
            url: upload,
            name,
            followers,
            desc,
            date
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin maker/fake-wachannel', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}