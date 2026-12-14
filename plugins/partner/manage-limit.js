import { extractNumber } from '../../lib/serialize.js'
import { findProgressionUser, prepareUser } from '../../lib/user-progression.js'

export const manageLimit = async (m, { db, args, command, isPrefix }) => {
   const id = extractNumber(m)
   const target = id && findProgressionUser(db, id)
   const amountText = m.quoted ? args[0] : args[1]
   const amount = /^\d+$/.test(amountText || '') ? Number(amountText) : NaN
   if (!target || !Number.isSafeInteger(amount) || amount < 0)
      return m.reply(`👉 Gunakan ${isPrefix + command} @pengguna jumlah, nomor jumlah, atau balas pesan dengan ${isPrefix + command} jumlah.`)
   prepareUser(target)
   const balance = command === 'setlimit' ? amount :
      ['addlimit', '+limit'].includes(command) ? target.limit + amount : Math.max(0, target.limit - amount)
   if (!Number.isSafeInteger(balance)) return m.reply('❌ Jumlah limit terlalu besar.')
   target.limit = balance
   db.requestWrite()
   await m.reply(`✅ Saldo limit ${target.name || 'pengguna'} sekarang ${balance}. Owner dan partner tetap bebas biaya fitur.`)
}

export default {
   command: ['+limit', '-limit'],
   category: 'partner',
   partner: true,
   run: manageLimit
}
