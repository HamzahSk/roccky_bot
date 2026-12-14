import { isUnlimitedUser, prepareUser, dailyLimit, nextLevelExp } from '../../lib/user-progression.js'

import { frame } from '../../lib/functions/utilities.js'
import { medal } from '../../lib/functions/common.js'

export default {
   command: ['limit', 'leaderboard'],
   category: 'user info',
   async run(m, {
      sock,
      db,
      user: senderData,
      setting,
      command
   }) {
      const users = [...new Set(db.users.values())]
      for (const user of users) prepareUser(user)
      db.requestWrite()
      const isPartnerOrOwner = user => isUnlimitedUser(user, sock, setting)
      const sorted = users.sort((a, b) => {
         const aIsPartner = isPartnerOrOwner(a)
         const bIsPartner = isPartnerOrOwner(b)
         if (aIsPartner && !bIsPartner) return -1
         if (!aIsPartner && bIsPartner) return 1
         const aLimit = a.limit ?? 0
         const bLimit = b.limit ?? 0
         return bLimit - aLimit
      })
      const leaderboard = sorted.slice(0, 10).flatMap((userData, index, array) => {
         const lines = [
            `${medal(index)} ${userData.name}`,
            `*Limit*: ${isPartnerOrOwner(userData) ? '`♾️ Tidak terbatas`' : userData.limit}`
         ]
         if (index !== array.length - 1)
            lines.push('')
         return lines
      })
      const printMyLeaderboard = frame('LIMIT', [
         `*Nama*: ${senderData.name}`,
         `*Level*: ${senderData.level} | *EXP*: ${senderData.exp}/${nextLevelExp(senderData)}`,
         `*Jatah harian*: ${dailyLimit(senderData)} limit`,
         `*Reset*: 00.00 (${global.localTimezone || 'Asia/Jakarta'})`,
         `*Limit*: ${isPartnerOrOwner(senderData) ? '`♾️ Tidak terbatas`' : senderData.limit}`,
         `*Peringkat*: ${users.findIndex(user => user.jid === senderData.jid) + 1} dari ${users.length} pengguna`
      ], '👤')
      if (command === 'limit')
         return m.reply(printMyLeaderboard)
      const printLeaderboard = frame('LEADERBOARD', leaderboard, '📊')
      await m.reply(printMyLeaderboard + '\n\n' +
         printLeaderboard)
   }
}