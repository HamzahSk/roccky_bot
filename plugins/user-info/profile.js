import { isUnlimitedUser, prepareUser, dailyLimit, nextLevelExp } from '../../lib/user-progression.js'

import { extractNumber } from '../../lib/serialize.js'
import { fetchAsBuffer, frame } from '../../lib/functions/utilities.js'
import { greeting } from '../../lib/functions/date-time.js'

export default {
   command: 'profile',
   hidden: 'me',
   category: 'user info',
   async run (m, {
      sock,
      db,
      setting
   }) {
      const userId = extractNumber(m) || m.sender
      const userData = db.getUser(userId)
      if (!userData)
         return m.reply('❌ Pengguna tidak ditemukan.')
      const isPartnerOrOwner = user => isUnlimitedUser(user, sock, setting)
      let warningPoint
      if (m.isGroup)
         warningPoint = db.getGroup(m.chat).participants[userId]?.warningPoint
      const isPartner = isPartnerOrOwner(userData)
      prepareUser(userData)
      db.requestWrite()
      const profilePicture = await sock.profilePicture(userData.jid)
      const printUserInfo = frame('INFO PENGGUNA', [
         `*Nama*: ${userData.name}`,
         `*Level*: ${userData.level} | *EXP*: ${userData.exp}/${nextLevelExp(userData)}`,
         `*Jatah harian*: ${dailyLimit(userData)} limit`,
         `*Limit*: ${isPartner ? '`♾️ Tidak terbatas`' : userData.limit}`,
         `*Energi*: ${isPartner ? '`♾️ Tidak terbatas`' : userData.energy}`,
      ], '👤')
      const printUserStats = frame('STATISTIK PENGGUNA', [
         `*Perintah digunakan*: ${userData.commandUsage}x`,
         `*Peringatan*: ${warningPoint ?? '-'} poin`,
         `*Partner*: ${isPartner ? '✅' : '❌'}`,
         `*Premium*: ${userData.premiumExpiry > Date.now() ? '✅' : '❌'}`,
         `*Diblokir*: ${userData.banned ? '✅' : '❌'}`
      ], '📊')
      await m.reply(printUserInfo + '\n\n' +
         printUserStats, {
         externalAdReply: {
            title: botName,
            body: greeting(),
            thumbnail: await fetchAsBuffer(profilePicture),
            largeThumbnail: true
         }
      })
   }
}