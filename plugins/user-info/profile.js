import { isUnlimitedUser, prepareUser, dailyLimit, nextLevelExp, findProgressionUser } from '../../lib/user-progression.js'

import { extractNumber } from '../../lib/serialize.js'
import { frame } from '../../lib/functions/utilities.js'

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
      const userData = findProgressionUser(db, userId)
      if (!userData)
         return m.reply('❌ Pengguna tidak ditemukan.')

      const isPartner = isUnlimitedUser(userData, sock, setting)
      prepareUser(userData)
      db.requestWrite()

      // Informasi warning tersimpan berdasarkan JID peserta. Gunakan JID milik
      // record juga sebagai fallback untuk mention/quoted dari akun LID.
      const participants = m.isGroup ? db.getGroup(m.chat)?.participants : null
      const warningPoint = participants?.[userId]?.warningPoint ??
         participants?.[userData.jid]?.warningPoint ??
         participants?.[userData.lid]?.warningPoint

      const printUserInfo = frame('INFO PENGGUNA', [
         `*Nama*: ${userData.name || 'Tidak diketahui'}`,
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

      // Gunakan sendMessage secara langsung agar pesan profile tidak bergantung
      // pada wrapper reply atau pengunduhan thumbnail/foto profil.
      return sock.sendMessage(m.chat, {
         text: printUserInfo + '\n\n' + printUserStats
      }, { quoted: m })
   }
}
