import { isUnlimitedUser, prepareUser, dailyLimit, nextLevelExp, findProgressionUser, levelFromExp } from '../../lib/user-progression.js'
import { extractNumber } from '../../lib/serialize.js'
import { premiumStatus, userTier, maskPhoneNumber, formatDateTime } from '../../lib/premium.js'
import { getNextMidnight } from '../../lib/functions/date-time.js'

const clean = (value, max = 60) => String(value || '').replace(/[\r\n`*_~]/g, ' ').trim().slice(0, max)
const dateText = value => Number(value) > 0 ? formatDateTime(Number(value)) : '-'
const TIER_BADGE = { owner: '👑 Owner', partner: '🤝 Partner', premium: '💎 Premium', free: '🌱 Free' }

export const expBar = user => {
   const level = levelFromExp(user.exp)
   const start = 100 * (level - 1) ** 2
   const end = 100 * level ** 2
   const ratio = Math.min(1, Math.max(0, ((user.exp || 0) - start) / Math.max(1, end - start)))
   const filled = Math.round(ratio * 10)
   return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${Math.floor(ratio * 100)}%`
}

export const profileRank = (db, target, sock, setting) => {
   const users = [...new Set(db.users.values())]
   for (const user of users) prepareUser(user)
   const sorted = [...users].sort((a, b) => {
      const aUnlimited = isUnlimitedUser(a, sock, setting)
      const bUnlimited = isUnlimitedUser(b, sock, setting)
      if (aUnlimited !== bUnlimited) return aUnlimited ? -1 : 1
      return (b.limit || 0) - (a.limit || 0) || (b.exp || 0) - (a.exp || 0)
   })
   const index = sorted.findIndex(user => user === target ||
      (target.jid && user.jid === target.jid) || (target.lid && user.lid === target.lid))
   return { rank: index >= 0 ? index + 1 : null, total: users.length }
}

export const formatProfile = ({ userData, db, sock, setting, isSelf, warningPoint, now = Date.now(), prefix = '.' }) => {
   const tier = userTier(userData, sock, setting, now)
   const unlimited = tier === 'owner' || tier === 'partner'
   const premium = premiumStatus(userData, now)
   const { rank, total } = profileRank(db, userData, sock, setting)
   const resetAt = now + getNextMidnight(now)
   const phoneJid = userData.jid?.endsWith('@s.whatsapp.net') ? userData.jid : null
   const identity = isSelf
      ? `◦ ɴᴏᴍᴏʀ : ${maskPhoneNumber(phoneJid)}`
      : phoneJid ? `◦ ᴘᴇɴɢɢᴜɴᴀ : @${phoneJid.split('@')[0]}` : '◦ ᴘᴇɴɢɢᴜɴᴀ : -'
   const premiumLine = tier === 'owner' || tier === 'partner'
      ? `${TIER_BADGE[tier]} (tanpa batas)`
      : premium.permanent ? '💎 Premium permanen'
         : premium.active ? `💎 Premium — sisa ${premium.remainingDays} hari (berakhir ${dateText(premium.expiry)})`
            : '🌱 Free'
   const afk = userData.afkTimestamp > 0 && userData.afkContext && Object.keys(userData.afkContext).length
   const lines = [
      '⌜ ᴘʀᴏғɪʟᴇ ᴘᴇɴɢɢᴜɴᴀ ⌟',
      `> ◦ ɴᴀᴍᴀ : *${clean(userData.name) || 'Tidak diketahui'}*`,
      `> ${identity}`,
      `> ◦ ᴛɪᴇʀ : *${TIER_BADGE[tier]}*`,
      `> ◦ ʟᴇᴠᴇʟ : *${userData.level}* | EXP ${userData.exp}/${nextLevelExp(userData)}`,
      `> ◦ ᴘʀᴏɢʀᴇs : ${expBar(userData)}`,
      `> ◦ ᴘᴇʀɪɴɢᴋᴀᴛ : *${rank ? `#${rank}` : '-'}* dari ${total} pengguna`,
      `> ◦ ʟɪᴍɪᴛ : *${unlimited ? '♾️ Tidak terbatas' : userData.limit}* (jatah harian ${dailyLimit(userData, now)})`,
      `> ◦ ʀᴇsᴇᴛ ʟɪᴍɪᴛ : ${dateText(resetAt)} (${global.localTimezone || 'Asia/Jakarta'})`,
      `> ◦ ᴇɴᴇʀɢɪ : *${unlimited ? '♾️ Tidak terbatas' : userData.energy}*`,
      `> ◦ ᴘʀᴇᴍɪᴜᴍ : ${premiumLine}`,
      `> ◦ ᴄᴏᴍᴍᴀɴᴅ : *${userData.commandUsage || 0}x* digunakan`,
      `> ◦ ᴘᴇʀɪɴɢᴀᴛᴀɴ : *${warningPoint ?? '-'}* poin${warningPoint === undefined ? '' : ' (grup ini)'}`,
      `> ◦ ᴀғᴋ : ${afk ? `✅ sejak ${dateText(userData.afkTimestamp)}${isSelf && userData.afkReason ? ` — ${clean(userData.afkReason, 80)}` : ''}` : '❌'}`,
      `> ◦ ᴅɪʙʟᴏᴋɪʀ : ${userData.banned ? '✅' : '❌'}`,
      `> ◦ ᴛᴇʀᴅᴀғᴛᴀʀ : ${dateText(userData.createdAt)}`,
      `> ◦ ᴛᴇʀᴀᴋʜɪʀ ᴀᴋᴛɪғ : ${dateText(userData.lastActiveAt || userData.lastSeen)}`,
      '⌞─────────────────⌟',
      '',
      '*Pilihan:*',
      `• Beli/perpanjang premium: *${prefix}buyprem*`,
      `• Klaim limit: *${prefix}claim*`,
      `• Leaderboard: *${prefix}leaderboard*`,
      `• Transfer limit: *${prefix}transferlimit @pengguna jumlah*`
   ]
   return { text: lines.join('\n'), tier, premium, rank, total, mentionJid: !isSelf && phoneJid ? phoneJid : null }
}

export default {
   command: 'profile',
   hidden: 'me',
   category: 'user info',
   async run(m, { sock, db, setting, isPrefix }) {
      const userId = extractNumber(m) || m.sender
      const userData = findProgressionUser(db, userId)
      if (!userData)
         return m.reply('❌ Pengguna tidak ditemukan.')

      prepareUser(userData)
      db.requestWrite()

      const participants = m.isGroup ? db.getGroup(m.chat)?.participants : null
      const warningPoint = participants?.[userId]?.warningPoint ??
         participants?.[userData.jid]?.warningPoint ??
         participants?.[userData.lid]?.warningPoint
      const isSelf = userData.jid === m.sender || userData.lid === m.sender || userData.lid === m.senderLid
      const prefix = isPrefix || '.'
      const { text, mentionJid } = formatProfile({
         userData, db, sock, setting, isSelf, warningPoint, prefix
      })
      const buttons = [
         { type: 'reply', displayText: '💎 Beli Premium', id: `${prefix}buyprem` },
         { type: 'reply', displayText: '🎁 Claim', id: `${prefix}claim` },
         { type: 'reply', displayText: '🏆 Leaderboard', id: `${prefix}leaderboard` },
         { type: 'reply', displayText: '🔁 Transfer Limit', id: `${prefix}transferlimit` }
      ]
      if (typeof sock.sendButton === 'function') {
         try {
            return await sock.sendButton(m.chat, {
               text,
               buttons,
               fallbackText: text,
               quoted: m,
               ...(mentionJid ? { contextInfo: { mentionedJid: [mentionJid] } } : {})
            })
         } catch { /* jatuh ke teks biasa di bawah */ }
      }
      return sock.sendMessage(m.chat, {
         text,
         ...(mentionJid ? { mentions: [mentionJid] } : {})
      }, { quoted: m })
   }
}
