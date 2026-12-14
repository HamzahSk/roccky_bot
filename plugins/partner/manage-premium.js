import { isLidUser } from 'baileys'

import { DAY } from '../../lib/constants.js'
import { extractNumber } from '../../lib/serialize.js'
import { formatTime } from '../../lib/functions/date-time.js'
import { frame } from '../../lib/functions/utilities.js'

import { dailyLimit, prepareUser } from '../../lib/user-progression.js'

const EXTRA_ENERGY = 35

export default {
   command: ['+premium', '-premium'],
   hidden: ['+prem', '-prem'],
   category: 'partner',
   async run(m, {
      sock,
      db,
      setting,
      isPrefix,
      command
   }) {
      const userId = extractNumber(m)
      if (!userId)
         return m.reply(
            frame('CONTOH', [
               `${isPrefix + command} 7 <reply user message>`,
               `${isPrefix + command} @0 7`,
               `${isPrefix + command} ${m.sender.split('@')[0]} 7`
            ], '👉🏻')
         )
      if (isLidUser(userId))
         return m.reply('❌ Identitas LID belum dapat dikelola untuk akses premium.')
      if (userId.startsWith(ownerNumber))
         return m.reply('❌ Owner sudah memiliki akses tanpa batas.')
      if (userId === sock.user.decodedId)
         return m.reply('❌ Akun bot sudah memiliki akses tanpa batas.')
      if (setting.partner.includes(userId))
         return m.reply('❌ Partner sudah memiliki akses tanpa batas.')
      const userData = db.getUser(userId)
      if (!userData?.jid)
         return m.reply('❌ Pengguna tidak ditemukan.')
      const now = Date.now()
      prepareUser(userData, now)
      if (command === '+premium' || command === '+prem') {
         const days = Number(
            m.args.find(arg => {
               return /^\d{1,4}$/.test(arg)
            })
         )
         if (!Number.isSafeInteger(days) || days <= 0)
            return m.reply('💭 Masukkan durasi premium dalam jumlah hari yang positif.')
         const isPremium = userData.premiumExpiry > now
         const previousLimit = dailyLimit(userData, now)
         const expiry = DAY * days
         userData.energy += EXTRA_ENERGY * days
         userData.premiumExpiry = isPremium ?
            userData.premiumExpiry + expiry :
            Date.now() + expiry
         userData.limit += dailyLimit(userData, now) - previousLimit
         userData._notifiedPremium = false
         db.requestWrite()
         await m.reply(`✅ Premium @${userData.jid.split('@')[0]} aktif sampai ${formatTime(undefined, userData.premiumExpiry)}. Jatah limit harian: ${dailyLimit(userData)}.`)
      }
      else if (command === '-premium' || command === '-prem') {
         userData.energy = 100
         userData.premiumExpiry = 0
         userData.limit = Math.min(userData.limit, dailyLimit(userData, now))
         db.requestWrite()
         userData._notifiedPremium = false
         await m.reply(`✅ Akses premium @${userData.jid.split('@')[0]} telah dihapus.`)
      }
   },
   partner: true
}