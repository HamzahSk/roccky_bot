import {
   PREMIUM_PACKAGES, premiumStore, findPremiumPackage, packagePrice, formatPrice,
   premiumStatus, recordPurchaseRequest, userTier, formatDateTime
} from '../../lib/premium.js'
import { prepareUser } from '../../lib/user-progression.js'

const BENEFITS = [
   'Jatah limit harian 4x pengguna free di level yang sama',
   'Akses command khusus premium',
   'JJAM/amrender: pilihan resolusi sampai maksimum + prioritas antrean render',
   'Chatbot premium (bila diaktifkan owner)'
]

export const premiumPackageLines = (setting, prefix = '.') => PREMIUM_PACKAGES.map((pkg, index) => {
   const price = packagePrice(setting, pkg)
   return `${index + 1}. *${pkg.label}* — ${price ? formatPrice(price) : 'harga belum diatur owner'} ` +
      `(ketik *${prefix}buyprem ${pkg.id}*)`
})

const ownerWaLink = (user, pkg, price) => {
   const owner = String(global.ownerNumber || '').replace(/\D/g, '')
   if (!/^\d{8,15}$/.test(owner)) return null
   const buyer = String(user.jid || '').split('@')[0]
   const message = `Halo owner, saya ${user.name || 'pengguna'} (${buyer}) mau beli premium paket ${pkg.label}` +
      `${price ? ` (${formatPrice(price)})` : ''}. Mohon info pembayarannya.`
   return `https://wa.me/${owner}?text=${encodeURIComponent(message)}`
}

export default {
   command: 'buyprem',
   hidden: ['beliprem', 'buypremium'],
   category: 'user info',
   async run(m, { sock, db, user, setting, args, isPrefix, isOwner }) {
      const prefix = isPrefix || '.'
      const store = premiumStore(setting)
      const sub = String(args?.[0] || '').toLowerCase()

      // Owner melihat permintaan pembelian yang masuk.
      if (sub === 'list' || sub === 'pending') {
         if (!isOwner) return m.reply('⚠️ Daftar permintaan premium hanya untuk owner.')
         if (!store.pending.length) return m.reply('📭 Belum ada permintaan pembelian premium.')
         const lines = store.pending
            .slice()
            .sort((a, b) => a.requestedAt - b.requestedAt)
            .map((item, index) =>
               `${index + 1}. *${item.name || 'Pengguna'}* — paket ${item.label}` +
               `${item.price ? ` (${formatPrice(item.price)})` : ''}\n` +
               `   ${formatDateTime(item.requestedAt)} • aktifkan: *${prefix}addprem ${String(item.jid).split('@')[0]} ${item.days || 'permanen'}*`)
         return m.reply(`💎 *Permintaan premium pending (${store.pending.length})*\n\n${lines.join('\n')}`)
      }

      prepareUser(user)
      const tier = userTier(user, sock, setting)
      const status = premiumStatus(user)
      if (tier === 'owner' || tier === 'partner')
         return m.reply(`♾️ Kamu ${tier === 'owner' ? 'owner' : 'partner'} — aksesmu sudah tanpa batas, tidak perlu membeli premium.`)
      if (status.permanent)
         return m.reply('💎 Premium kamu sudah *permanen*, tidak perlu diperpanjang.')

      const pkg = findPremiumPackage(sub)
      if (!pkg) {
         const lines = [
            '💎 *Beli Premium*',
            ...(status.active
               ? [`Premium kamu aktif, sisa *${status.remainingDays} hari* (berakhir ${formatDateTime(status.expiry)}). Membeli lagi akan memperpanjang dari sisa masa aktif.`]
               : ['Kamu saat ini pengguna free.']),
            '',
            '*Keuntungan premium:*',
            ...BENEFITS.map(benefit => `• ${benefit}`),
            '',
            '*Pilih paket:*',
            ...premiumPackageLines(setting, prefix),
            '',
            store.paymentInfo
               ? `*Pembayaran:* ${store.paymentInfo}`
               : '*Pembayaran:* info pembayaran belum diatur owner — hubungi owner setelah memilih paket.',
            'Setelah memilih, hubungi owner untuk pembayaran; premium diaktifkan manual oleh owner.'
         ]
         const text = lines.join('\n')
         if (typeof sock.sendList === 'function') {
            try {
               return await sock.sendList(m.chat, {
                  title: '💎 Pilih Paket Premium',
                  text,
                  buttonText: 'Pilih paket',
                  footer: 'Premium diaktifkan manual oleh owner',
                  sections: [{
                     title: 'Paket premium',
                     rows: PREMIUM_PACKAGES.map(item => ({
                        title: item.label,
                        description: packagePrice(setting, item) ? formatPrice(packagePrice(setting, item)) : 'Harga belum diatur owner',
                        id: `${prefix}buyprem ${item.id}`
                     }))
                  }],
                  fallbackText: text,
                  quoted: m
               })
            } catch { /* jatuh ke teks biasa */ }
         }
         return m.reply(text)
      }

      const price = packagePrice(setting, pkg)
      const { recorded, cooldownMs } = recordPurchaseRequest(setting, user, pkg)
      db.requestWrite()
      if (!recorded)
         return m.reply(`⏰ Permintaan premium kamu baru saja tercatat. Tunggu ${Math.ceil(cooldownMs / 1000)} detik sebelum memilih paket lagi, atau langsung hubungi owner.`)
      const link = ownerWaLink(user, pkg, price)
      const lines = [
         `💎 Paket dipilih: *${pkg.label}*${price ? ` — ${formatPrice(price)}` : ' (harga belum diatur owner)'}`,
         ...(status.active ? [`Ini akan memperpanjang premium kamu yang sisa ${status.remainingDays} hari.`] : []),
         store.paymentInfo
            ? `*Pembayaran:* ${store.paymentInfo}`
            : '*Pembayaran:* info pembayaran belum diatur owner — tanyakan langsung ke owner.',
         link
            ? `Hubungi owner untuk pembayaran: ${link}`
            : `Hubungi owner lewat *${prefix}owner* untuk pembayaran.`,
         'Setelah pembayaran terverifikasi, owner mengaktifkan premium kamu manual dan kamu akan diberi tahu.'
      ]
      const text = lines.join('\n')
      if (link && typeof sock.sendButton === 'function') {
         try {
            return await sock.sendButton(m.chat, {
               text,
               buttons: [{ type: 'url', displayText: '💬 Hubungi Owner', url: link }],
               fallbackText: text,
               quoted: m
            })
         } catch { /* jatuh ke teks biasa */ }
      }
      return m.reply(text)
   }
}
