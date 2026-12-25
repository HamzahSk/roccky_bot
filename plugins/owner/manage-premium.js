import { isLidUser } from 'baileys'

import {
   PREMIUM_PACKAGES, premiumStore, findPremiumPackage, packagePrice, formatPrice,
   premiumStatus, grantPremium, revokePremium, resolvePurchaseRequests, notifyPremiumUser, formatDateTime
} from '../../lib/premium.js'
import { findProgressionUser, dailyLimit, prepareUser } from '../../lib/user-progression.js'

const DURATION_WORDS = ['permanen', 'permanent', 'selamanya', 'lifetime']
const isDuration = token => /^\d{1,4}$/.test(token || '') || DURATION_WORDS.includes(String(token || '').toLowerCase())
const parseDuration = token => DURATION_WORDS.includes(String(token || '').toLowerCase())
   ? null
   : /^\d{1,4}$/.test(token || '') && Number(token) > 0 ? Number(token) : undefined

// Target dari quote/mention/nomor; durasi boleh di posisi mana pun
// selain nomor target (nomor telepon jauh lebih panjang dari hari).
export const parsePremiumTarget = (m, args = []) => {
   const tokens = args.map(arg => String(arg))
   let targetId = m.quoted?.sender || m.mentionedJid?.[0] || null
   let rest = tokens
   if (!targetId) {
      const numberIndex = tokens.findIndex(token => /^\d{8,15}$/.test(token))
      if (numberIndex >= 0) {
         targetId = `${tokens[numberIndex]}@s.whatsapp.net`
         rest = tokens.filter((_, index) => index !== numberIndex)
      }
   }
   const durationToken = rest.find(isDuration)
   return { targetId, duration: durationToken === undefined ? undefined : parseDuration(durationToken) }
}

const statusText = (user, now = Date.now()) => {
   const status = premiumStatus(user, now)
   if (status.permanent) return '💎 Premium *permanen*'
   if (status.active)
      return `💎 Premium aktif — sisa *${status.remainingDays} hari* (berakhir ${formatDateTime(status.expiry)})`
   return '🌱 Free (premium tidak aktif)'
}

const guardTarget = (m, sock, setting, targetId) => {
   if (!targetId) return '❌ Tentukan pengguna: mention, balas pesannya, atau tulis nomornya.'
   if (isLidUser(targetId)) return '❌ Identitas LID belum dapat dikelola untuk akses premium.'
   if (targetId === `${global.ownerNumber}@s.whatsapp.net`) return '❌ Owner sudah memiliki akses tanpa batas.'
   if (targetId === sock.user?.decodedId) return '❌ Akun bot sudah memiliki akses tanpa batas.'
   if ((setting.partner || []).includes(targetId)) return '❌ Partner sudah memiliki akses tanpa batas.'
   return null
}

export default [
   {
      command: ['addprem', 'delprem', 'cekprem'],
      hidden: ['addpremium', 'delpremium', 'cekpremium'],
      category: 'owner',
      owner: true,
      async run(m, { sock, db, user, setting, args, command, isPrefix }) {
         const prefix = isPrefix || '.'
         if (command === 'cekprem' || command === 'cekpremium') {
            const { targetId } = parsePremiumTarget(m, args)
            const target = targetId ? findProgressionUser(db, targetId) : user
            if (!target) return m.reply('❌ Pengguna tidak ditemukan.')
            prepareUser(target)
            return m.reply(`👤 *${target.name || 'Pengguna'}*\n${statusText(target)}\nJatah limit harian: ${dailyLimit(target)}.`)
         }

         const { targetId, duration } = parsePremiumTarget(m, args)
         const guard = guardTarget(m, sock, setting, targetId)
         if (guard) return m.reply(guard)
         const target = findProgressionUser(db, targetId)
         if (!target?.jid) return m.reply('❌ Pengguna tidak ditemukan. Pengguna harus sudah pernah memakai bot.')
         const mention = `@${target.jid.split('@')[0]}`

         if (command === 'addprem' || command === 'addpremium') {
            if (duration === undefined)
               return m.reply(`👉 Gunakan ${prefix}addprem @pengguna <hari|permanen>, contoh ${prefix}addprem @pengguna 30.`)
            const status = grantPremium(target, duration)
            const resolved = resolvePurchaseRequests(setting, target.jid)
            db.requestWrite()
            const detail = status.permanent
               ? 'Premium *permanen* aktif.'
               : `Premium aktif sampai ${formatDateTime(status.expiry)} (sisa ${status.remainingDays} hari).`
            await notifyPremiumUser(sock, target,
               `💎 ${detail}\nJatah limit harian kamu sekarang ${dailyLimit(target)}. Selamat menikmati premium!`, m.chat)
            return m.reply(`✅ Premium ${mention} diaktifkan. ${detail} Jatah limit harian: ${dailyLimit(target)}.` +
               (resolved ? ` Permintaan pembelian pending pengguna ini ditutup.` : ''))
         }

         // delprem
         const wasActive = premiumStatus(target).active
         revokePremium(target)
         db.requestWrite()
         if (wasActive)
            await notifyPremiumUser(sock, target, '📣 Akses premium kamu telah dicabut oleh owner.', m.chat)
         return m.reply(`✅ Akses premium ${mention} telah dihapus.`)
      }
   },
   {
      command: 'listprem',
      hidden: ['listpremium'],
      category: 'owner',
      owner: true,
      async run(m, { db }) {
         const now = Date.now()
         const active = [...new Set(db.users.values())]
            .filter(user => premiumStatus(user, now).active)
            .sort((a, b) => {
               const aStatus = premiumStatus(a, now), bStatus = premiumStatus(b, now)
               if (aStatus.permanent !== bStatus.permanent) return aStatus.permanent ? 1 : -1
               return aStatus.expiry - bStatus.expiry
            })
         if (!active.length) return m.reply('📭 Belum ada pengguna premium aktif.')
         const lines = active.map((user, index) => {
            const status = premiumStatus(user, now)
            return `${index + 1}. *${user.name || 'Pengguna'}* — ${status.permanent
               ? 'permanen'
               : `sisa ${status.remainingDays} hari (${formatDateTime(status.expiry)})`}`
         })
         return m.reply(`💎 *Premium aktif (${active.length})*\n\n${lines.join('\n')}`)
      }
   },
   {
      command: ['setpremprice', 'setprempayment'],
      category: 'owner',
      owner: true,
      async run(m, { db, setting, args, text, command, isPrefix }) {
         const prefix = isPrefix || '.'
         const store = premiumStore(setting)
         if (command === 'setprempayment') {
            const value = String(text || '').trim()
            if (!value)
               return m.reply(`👉 Gunakan ${prefix}setprempayment <info pembayaran>, contoh ${prefix}setprempayment DANA 08xx a.n. Owner. Ketik "hapus" untuk mengosongkan.` +
                  (store.paymentInfo ? `\nSaat ini: ${store.paymentInfo}` : '\nSaat ini belum diatur.'))
            store.paymentInfo = value.toLowerCase() === 'hapus' ? '' : value.slice(0, 500)
            db.requestWrite()
            return m.reply(store.paymentInfo
               ? `✅ Info pembayaran premium diatur: ${store.paymentInfo}`
               : '✅ Info pembayaran premium dikosongkan.')
         }
         const pkg = findPremiumPackage(args?.[0])
         const price = String(args?.slice(1).join(' ') || '').trim()
         if (!pkg || !price) {
            const current = PREMIUM_PACKAGES.map(item =>
               `• ${item.label}: ${packagePrice(setting, item) ? formatPrice(packagePrice(setting, item)) : 'belum diatur'}`).join('\n')
            return m.reply(`👉 Gunakan ${prefix}setpremprice <7|30|90|permanen> <harga>, contoh ${prefix}setpremprice 30 25000. Harga "hapus" untuk mengosongkan.\n\nHarga saat ini:\n${current}`)
         }
         if (price.toLowerCase() === 'hapus') delete store.prices[pkg.id]
         else store.prices[pkg.id] = formatPrice(price.slice(0, 40))
         db.requestWrite()
         return m.reply(packagePrice(setting, pkg)
            ? `✅ Harga paket ${pkg.label}: ${formatPrice(packagePrice(setting, pkg))}.`
            : `✅ Harga paket ${pkg.label} dikosongkan.`)
      }
   }
]
