import { extractNumber } from '../../lib/serialize.js'
import { findProgressionUser, prepareUser } from '../../lib/user-progression.js'

export default {
   command: 'transferlimit',
   hidden: 'tflimit',
   category: 'user info',
   async run(m, { db, user, args, isPrefix }) {
      const id = extractNumber(m)
      const target = id && findProgressionUser(db, id)
      const amountText = m.quoted ? args[0] : args[1]
      const amount = /^\d+$/.test(amountText || '') ? Number(amountText) : NaN
      if (!target || !Number.isSafeInteger(amount) || amount <= 0)
         return m.reply(`👉 Gunakan ${isPrefix}transferlimit @pengguna jumlah, nomor jumlah, atau balas pesan dengan ${isPrefix}transferlimit jumlah. Penerima harus sudah menggunakan bot.`)
      if (target === user) return m.reply('❌ Tidak bisa mengirim limit ke diri sendiri.')
      const now = Date.now()
      prepareUser(user, now)
      prepareUser(target, now)
      if (user.limit < amount) return m.reply('❌ Saldo limit kamu tidak mencukupi.')
      if (!Number.isSafeInteger(target.limit + amount)) return m.reply('❌ Saldo penerima terlalu besar.')
      // Validasi dan kedua mutasi tanpa await: transfer antarchat tidak dapat menyela saldo.
      user.limit -= amount
      target.limit += amount
      db.requestWrite()
      await m.reply(`✅ Berhasil mentransfer ${amount} limit kepada ${target.name || 'pengguna'}.\nSisa limit: ${user.limit}.`)
   }
}
