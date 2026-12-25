import { isLidUser } from 'baileys'

import { extractNumber } from '../../lib/serialize.js'
import { frame } from '../../lib/functions/utilities.js'
import { dailyLimit, prepareUser } from '../../lib/user-progression.js'
import { grantPremium, revokePremium, premiumStatus, notifyPremiumUser, resolvePurchaseRequests, formatDateTime } from '../../lib/premium.js'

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
         const permanent = m.args.some(arg => ['permanen', 'permanent', 'selamanya'].includes(String(arg).toLowerCase()))
         const days = permanent ? null : Number(
            m.args.find(arg => /^\d{1,4}$/.test(arg))
         )
         if (!permanent && (!Number.isSafeInteger(days) || days <= 0))
            return m.reply('💭 Masukkan durasi premium dalam jumlah hari yang positif, atau "permanen".')
         const status = grantPremium(userData, days, now)
         resolvePurchaseRequests(setting, userData.jid)
         db.requestWrite()
         const detail = status.permanent
            ? 'Premium *permanen* aktif.'
            : `Premium aktif sampai ${formatDateTime(status.expiry)}.`
         await notifyPremiumUser(sock, userData,
            `💎 ${detail}\nJatah limit harian kamu sekarang ${dailyLimit(userData)}. Selamat menikmati premium!`, m.chat)
         await m.reply(`✅ Premium @${userData.jid.split('@')[0]} ${status.permanent ? 'permanen' : `aktif sampai ${formatDateTime(status.expiry)}`}. Jatah limit harian: ${dailyLimit(userData)}.`)
      }
      else if (command === '-premium' || command === '-prem') {
         const wasActive = premiumStatus(userData, now).active
         revokePremium(userData, now)
         db.requestWrite()
         if (wasActive)
            await notifyPremiumUser(sock, userData, '📣 Akses premium kamu telah dicabut.', m.chat)
         await m.reply(`✅ Akses premium @${userData.jid.split('@')[0]} telah dihapus.`)
      }
   },
   partner: true
}
