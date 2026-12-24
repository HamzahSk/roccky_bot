import { zenzxz } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { fetchAsBuffer } from '../../lib/functions/utilities.js'
import { randomInteger } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'fakettprofile',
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
         const [name = m.pushName, username = m.pushName, following = `${randomInteger(1, 1000)}`, followers = `${randomInteger(1, 1000)}`, likes = `${randomInteger(1, 100000)}`] = text.split('|')
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} Lia Wynn | @itsliaaa | 10 | 100 | 1000 | 100000`)
         await m.react('🕒')
         let profilePicture
         if (mimetype)
            profilePicture = await q.download()
         else
            profilePicture = await sock.profilePicture(m.sender)
         const upload = await uguu(
            await fetchAsBuffer(profilePicture)
         )
         const data = await zenzxz('maker/faketiktok', {
            name,
            username,
            following,
            followers,
            likes,
            url: upload
         })
         if (!Buffer.isBuffer(data))
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data, '', m)
      }
      catch (error) {
         reportError('Plugin maker/fake-ttprofile', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}