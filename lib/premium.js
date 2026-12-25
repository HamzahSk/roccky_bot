import { DAY } from './constants.js'
import { dailyLimit, prepareUser } from './user-progression.js'
import { reportError } from './runtime.js'

// Premium permanen disimpan sebagai expiry sangat jauh agar semua jalur
// lama yang memeriksa premiumExpiry > now (limit, listener, amrender)
// mengenalinya tanpa flag paralel. Tampilan/scheduler mengenalinya
// sebagai permanen lewat ambang ini, bukan sebagai tanggal nyata.
export const PERMANENT_PREMIUM_EXPIRY = Date.UTC(9999, 11, 31)
const PERMANENT_THRESHOLD = Date.UTC(9000, 0, 1)
export const PURCHASE_COOLDOWN_MS = 60 * 1000
const EXTRA_ENERGY_PER_DAY = 35

export const PREMIUM_PACKAGES = [
   { id: '7', days: 7, label: '7 hari' },
   { id: '30', days: 30, label: '30 hari' },
   { id: '90', days: 90, label: '90 hari' },
   { id: 'permanen', days: null, label: 'Permanen' }
]

export const isPermanentPremium = user => Number(user?.premiumExpiry) >= PERMANENT_THRESHOLD
export const isPremiumUser = (user, now = Date.now()) => Number(user?.premiumExpiry) > now

export const premiumStatus = (user, now = Date.now()) => {
   const expiry = Number(user?.premiumExpiry) || 0
   const permanent = isPermanentPremium(user)
   const active = expiry > now
   return {
      active,
      permanent: active && permanent,
      expiry: active && !permanent ? expiry : 0,
      remainingMs: active && !permanent ? expiry - now : 0,
      remainingDays: active && !permanent ? Math.ceil((expiry - now) / DAY) : 0
   }
}

export const userTier = (user, sock, setting, now = Date.now()) => {
   const ids = [user?.jid, user?.lid].filter(Boolean)
   if (ids.includes(`${global.ownerNumber}@s.whatsapp.net`) ||
      ids.includes(sock?.user?.decodedId) || ids.includes(sock?.user?.decodedLid))
      return 'owner'
   if ((setting?.partner || []).some(id => ids.includes(id))) return 'partner'
   return isPremiumUser(user, now) ? 'premium' : 'free'
}

// Setting lama belum punya premiumStore; normalisasi di tempat agar
// harga/info pembayaran/permintaan pending persisten di database.
export const premiumStore = setting => {
   if (!setting.premiumStore || typeof setting.premiumStore !== 'object' || Array.isArray(setting.premiumStore))
      setting.premiumStore = {}
   const store = setting.premiumStore
   if (!store.prices || typeof store.prices !== 'object' || Array.isArray(store.prices)) store.prices = {}
   if (typeof store.paymentInfo !== 'string') store.paymentInfo = ''
   if (!Array.isArray(store.pending)) store.pending = []
   return store
}

export const findPremiumPackage = value => {
   const key = String(value || '').trim().toLowerCase().replace(/hari$/, '')
   return PREMIUM_PACKAGES.find(pkg => pkg.id === key ||
      (pkg.days && String(pkg.days) === key) ||
      (!pkg.days && ['permanent', 'selamanya', 'lifetime'].includes(key))) || null
}

export const packagePrice = (setting, pkg) => {
   const price = premiumStore(setting).prices[pkg.id]
   return typeof price === 'string' && price.trim() ? price.trim() : null
}

export const formatPrice = value => {
   const text = String(value || '').trim()
   if (/^\d+$/.test(text))
      return 'Rp' + Number(text).toLocaleString('id-ID')
   return text
}

// Aktivasi/perpanjangan satu jalur untuk owner + partner: masa aktif
// menumpuk dari expiry lama, permanen tidak pernah turun, dan selisih
// jatah harian hanya ditambahkan saat pertama kali menjadi premium.
export const grantPremium = (user, days, now = Date.now()) => {
   prepareUser(user, now)
   const wasPremium = isPremiumUser(user, now)
   const previousLimit = dailyLimit(user, now)
   if (days === null || days === 'permanen') {
      user.premiumExpiry = PERMANENT_PREMIUM_EXPIRY
   } else {
      if (!Number.isSafeInteger(days) || days <= 0) throw new TypeError('Durasi premium tidak valid')
      if (!isPermanentPremium(user))
         user.premiumExpiry = Math.max(now, Number(user.premiumExpiry) || 0) + days * DAY
      user.energy = (Number.isFinite(user.energy) ? user.energy : 100) + EXTRA_ENERGY_PER_DAY * days
   }
   if (!wasPremium) user.limit += dailyLimit(user, now) - previousLimit
   user._notifiedPremium = false
   return premiumStatus(user, now)
}

export const revokePremium = (user, now = Date.now()) => {
   prepareUser(user, now)
   user.premiumExpiry = 0
   user.energy = 100
   user.limit = Math.min(user.limit, dailyLimit(user, now))
   user._notifiedPremium = false
   return premiumStatus(user, now)
}

export const recordPurchaseRequest = (setting, user, pkg, now = Date.now()) => {
   const store = premiumStore(setting)
   const jid = user.jid
   const recent = store.pending.find(item => item.jid === jid)
   if (recent && now - recent.requestedAt < PURCHASE_COOLDOWN_MS)
      return { recorded: false, cooldownMs: PURCHASE_COOLDOWN_MS - (now - recent.requestedAt), request: recent }
   const request = {
      jid,
      name: String(user.name || '').slice(0, 80),
      packageId: pkg.id,
      days: pkg.days,
      label: pkg.label,
      price: packagePrice(setting, pkg),
      requestedAt: now
   }
   store.pending = store.pending.filter(item => item.jid !== jid)
   store.pending.push(request)
   // Batasi daftar agar setting tidak tumbuh tanpa batas.
   if (store.pending.length > 100) store.pending = store.pending.slice(-100)
   return { recorded: true, request }
}

export const resolvePurchaseRequests = (setting, jid) => {
   const store = premiumStore(setting)
   const before = store.pending.length
   store.pending = store.pending.filter(item => item.jid !== jid)
   return before - store.pending.length
}

// Beri tahu user di chat pribadi; bila command sudah di chat pribadi
// user itu, balasan command adalah notifikasinya (tidak dobel).
export const notifyPremiumUser = async (sock, user, text, commandChat) => {
   const jid = user?.jid
   if (!jid?.endsWith('@s.whatsapp.net') || jid === commandChat || typeof sock?.sendText !== 'function')
      return false
   try {
      await sock.sendText(jid, text)
      return true
   } catch (error) {
      reportError('Notifikasi premium', error)
      return false
   }
}

export const maskPhoneNumber = jid => {
   const digits = String(jid || '').split('@')[0].replace(/\D/g, '')
   if (digits.length < 7) return '-'
   return `+${digits.slice(0, 3)}•••${digits.slice(-4)}`
}

// Formatter tanggal mandiri (tidak bergantung namespace Func yang
// dimuat worker) dengan zona waktu konfigurasi.
export const formatDateTime = value => {
   const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: global.localTimezone || 'Asia/Jakarta',
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false
   }).formatToParts(Number(value))
   const map = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
   return `${map.day}/${map.month}/${map.year} ${map.hour}:${map.minute}`
}
