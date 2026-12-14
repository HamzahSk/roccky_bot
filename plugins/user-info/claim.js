import { toTime } from '../../lib/functions/common.js'
import { CLAIM_COOLDOWN, dailyLimit, prepareUser } from '../../lib/user-progression.js'

export default {
   command: 'claim',
   category: 'user info',
   async run(m, { user, isPartner, db }) {
      if (isPartner) return m.reply('♾️ Limit kamu tidak terbatas, tidak perlu klaim.')
      const now = Date.now()
      prepareUser(user, now)
      const remaining = CLAIM_COOLDOWN - (now - (user.lastClaim || 0))
      if (remaining > 0) return m.reply(`⏰ Kamu bisa klaim lagi dalam ${toTime(remaining)}.`)
      const capacity = dailyLimit(user, now)
      if (user.limit >= capacity) return m.reply('💭 Saldo limit sudah mencapai jatah harianmu.')
      const reward = Math.min(capacity - user.limit, Math.max(1, Math.floor(capacity * 0.2)))
      user.limit += reward
      user.lastClaim = now
      db.requestWrite()
      await m.reply(`🎁 Kamu mendapat +${reward} limit!\nSaldo: ${user.limit}/${capacity}. Klaim kembali setiap 2 jam.`)
   }
}
