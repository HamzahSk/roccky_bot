import { localDateKey } from './functions/date-time.js'
import { reportError } from './runtime.js'

export const CLAIM_COOLDOWN = 2 * 60 * 60 * 1000
const EXP_COOLDOWN = 60 * 1000
const MAIN_GROUP_EXP_COOLDOWN = 30 * 1000
const nonnegative = value => Number.isSafeInteger(value) && value >= 0 ? value : 0

export const levelFromExp = exp => 1 + Math.floor(Math.sqrt(nonnegative(exp) / 100))
export const nextLevelExp = user => 100 * levelFromExp(user.exp) ** 2
export const dailyLimit = (user, now = Date.now()) => {
   const base = Number.isSafeInteger(global.defaultLimit) && global.defaultLimit > 0 ? global.defaultLimit : 25
   // Bertambah 15% dari jatah dasar per level, bukan bunga majemuk.
   const regular = Math.floor(base * (1 + 0.15 * (levelFromExp(user.exp) - 1)))
   return regular * (user.premiumExpiry > now ? 4 : 1)
}

export const prepareUser = (user, now = Date.now()) => {
   user.exp = nonnegative(user.exp)
   user.level = levelFromExp(user.exp)
   user.limit = Number.isFinite(user.limit) && user.limit >= 0 && user.limit <= Number.MAX_SAFE_INTEGER ? user.limit : 0
   const date = localDateKey(now)
   if (!user.limitResetDate) {
      // Migrasi data lama: pertahankan saldo sampai pergantian hari berikutnya.
      user.limitResetDate = date
   } else if (user.limitResetDate !== date) {
      user.limit = dailyLimit(user, now)
      user.energy = 100
      user.limitResetDate = date
   }
   return user
}

export const resetUserLimit = (user, now = Date.now()) => {
   prepareUser(user, now)
   user.limit = dailyLimit(user, now)
   user.limitResetDate = localDateKey(now)
}

export const isUnlimitedUser = (user, sock, setting) => {
   const ids = [user.jid, user.lid].filter(Boolean)
   return ids.includes(`${global.ownerNumber}@s.whatsapp.net`) ||
      ids.includes(sock.user?.decodedId) || ids.includes(sock.user?.decodedLid) ||
      (setting.partner || []).some(id => ids.includes(id))
}

export const findProgressionUser = (db, id) => db.getUser(id) ||
   [...db.users.values()].find(user => user.jid === id || user.lid === id)

export const featureLimitCost = plugin => {
   if (plugin.limit !== undefined) return plugin.limit === true ? 1 : Number(plugin.limit)
   return ['download', 'downloader', 'maker', 'explore', 'ai'].includes(plugin.category?.trim().toLowerCase()) ? 1 : 0
}

export const gainExp = (user, { now = Date.now(), mainGroup = false } = {}) => {
   prepareUser(user, now)
   const cooldown = mainGroup ? MAIN_GROUP_EXP_COOLDOWN : EXP_COOLDOWN
   if (user.lastExpAt && now - user.lastExpAt < cooldown) return null
   const previousLevel = user.level
   const previousLimit = dailyLimit(user, now)
   user.exp += mainGroup ? 15 : 10
   user.lastExpAt = now
   user.level = levelFromExp(user.exp)
   if (user.level === previousLevel) return null
   const bonus = 5 * (user.level - previousLevel)
   user.limit += bonus + dailyLimit(user, now) - previousLimit
   return { previousLevel, level: user.level, bonus, daily: dailyLimit(user, now) }
}

// Satu cache per socket; tidak bergabung otomatis dan tidak membuat timer baru.
export const createMainGroupResolver = () => {
   let cachedUrl = '', jid = null, retryAt = 0, pending = null
   return async (sock, now = Date.now()) => {
      const url = global.botGroupUrl || ''
      if (url !== cachedUrl) { cachedUrl = url; jid = null; retryAt = 0 }
      if (!url) return null
      if (jid) return jid
      if (pending) return pending
      if (now < retryAt) return null
      retryAt = now + 5 * 60 * 1000
      pending = (async () => {
         try {
            const invite = new URL(url)
            const code = invite.pathname.match(/^\/([A-Za-z0-9]+)\/?$/)?.[1]
            if (invite.protocol !== 'https:' || invite.hostname !== 'chat.whatsapp.com' || !code)
               throw new Error('botGroupUrl harus berupa URL undangan grup WhatsApp yang valid')
            const info = await sock.groupGetInviteInfo(code)
            if (!info?.id?.endsWith('@g.us')) throw new Error('JID grup utama tidak ditemukan')
            if (cachedUrl === url) jid = info.id
            return cachedUrl === url ? jid : null
         } catch (error) {
            reportError('Resolusi grup utama', new Error('Gagal membaca undangan grup utama; periksa botGroupUrl dan koneksi'))
            return null
         } finally { pending = null }
      })()
      return pending
   }
}

export const announceLevelUp = async (m, { sock, isPrefix }, reward) => {
   const text = `🎉 Selamat! Kamu naik ke *level ${reward.level}*!\n✨ Terima kasih sudah aktif menggunakan bot.\n🎁 Bonus: +${reward.bonus} limit.\n📈 Jatah harian sekarang: ${reward.daily} limit.`
   try {
      await sock.sendButton(m.chat, {
         text,
         buttons: [
            { type: 'reply', displayText: '📊 Profil saya', id: `${isPrefix || '.'}profile` },
            { type: 'reply', displayText: '🎁 Klaim limit', id: `${isPrefix || '.'}claim` }
         ],
         quoted: m,
         fallback: false
      })
   } catch {
      try { await m.reply(text) }
      catch (error) { reportError('Ucapan naik level', error) }
   }
}
