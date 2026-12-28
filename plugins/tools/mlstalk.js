// Stalker Mobile Legends (.mlstalk): profil/statistik publik via protokol
// game resmi Moonton (lib/scrapers/mlbb.js, guest login satu-satu).
// Subcommand stats/hero/match memakai cache 5 menit agar tombol tidak
// guest-login berulang; limit 1 manual hanya saat benar-benar mengambil
// data, refund penuh bila gagal total.
import { mlbbStalk, parseMlbbTarget, MlbbError } from '../../lib/scrapers/mlbb.js'
import { reportError } from '../../lib/runtime.js'

const LIMIT_COST = 1
const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE_MAX = 100
const SUBCOMMANDS = ['profile', 'stats', 'hero', 'match']

const clean = (value, max = 80) => String(value ?? '')
   .replace(/[\r\n`*_~]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const num = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('id-ID') : '-'
const pct = value => Number.isFinite(Number(value)) ? `${Number(value).toFixed(2).replace('.', ',')}%` : '-'
const dateText = value => {
   const date = value ? new Date(value) : null
   if (!date || Number.isNaN(date.getTime())) return null
   return new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: global.localTimezone || 'Asia/Jakarta'
   }).format(date)
}

export const parseMlStalkArgs = text => {
   const tokens = String(text || '').trim().split(/\s+/).filter(Boolean)
   const sub = SUBCOMMANDS.includes(tokens[0]?.toLowerCase()) ? tokens.shift().toLowerCase() : 'profile'
   return { sub, target: tokens.join(' ') }
}

export const formatMlbbProfile = (result, prefix = '.') => {
   const p = result.profile || {}
   const title = [p.nameDisplay?.title, p.nameDisplay?.tag && `[${p.nameDisplay.tag}]`].filter(Boolean).join(' ')
   const location = [...(p.location || []), p.countryCode?.toUpperCase()].filter(Boolean).join(', ')
   const qualities = p.collection?.qualities || {}
   const qualityText = [
      ['common', 'Common'], ['exceptional', 'Exceptional'], ['deluxe', 'Deluxe'],
      ['exquisite', 'Exquisite'], ['grand', 'Grand'], ['legend', 'Legend']
   ].filter(([key]) => qualities[key]).map(([key, label]) => `${label} ${num(qualities[key])}`).join(' • ')
   const rankStars = p.rank?.stars != null ? ` ★${p.rank.stars}` : ''
   const collection = p.collection ? {
      tier: p.collection.tier || p.collection.level,
      level: p.collection.allTypeLevel || p.collection.level,
      points: p.collection.allTypePoints || p.collection.points,
      nextLevelPoints: p.collection.nextLevelPoints
   } : null
   const affinity = (p.affinity || []).map(item =>
      `${item.relation === 'partner' ? '💞 Pasangan' : item.relation === 'besties' ? '👊 Besties' : item.relation === 'confidant' ? '🤝 Confidant' : '🔗 Afinitas'}: *${clean(item.name) || '-'}* (${clean(item.roleId, 30)}${item.zoneId ? ` (${item.zoneId})` : ''})`)
   const lines = [
      '⌜ ᴍʟʙʙ sᴛᴀʟᴋᴇʀ ⌟',
      `> ◦ ɴᴀᴍᴀ : *${clean(p.name) || 'Tidak diketahui'}*${p.certified ? ' ✅' : ''}${title ? ` — ${clean(title, 100)}` : ''}`,
      `> ◦ ɪᴅ : *${result.roleId} (${result.zoneId})* | ʟᴇᴠᴇʟ *${num(p.level)}*`,
      `> ◦ ʀᴀɴᴋ : *${clean(p.rank?.fullName, 60) || '-'}${rankStars}* | ᴘᴏɪɴ *${num(p.rankPoints)}* (tertinggi ${num(p.highestRankPoints)})`,
      `> ◦ ʀᴀɴᴋ ᴛᴇʀᴛɪɴɢɢɪ : ${p.historyRankLevel != null ? num(p.historyRankLevel) : '-'}${p.rank?.stars != null ? ` ★${p.rank.stars}` : ''}`,
      `> ◦ ᴄʀᴇᴅɪᴛ sᴄᴏʀᴇ : *${num(p.creditScore)}*${location ? ` | ʟᴏᴋᴀsɪ : ${clean(location, 100)}` : ''}`,
      p.signature ? `> ◦ sɪɢɴᴀᴛᴜʀᴇ : ${clean(p.signature, 160)}` : null,
      `> ◦ ᴍᴀᴛᴄʜ : *${num(p.totalMatches)}* | ʟɪᴋᴇ *${num(p.likes)}* (battle ${num(p.battleLikes)})`,
      `> ◦ sᴏsɪᴀʟ : *${num(p.followers)}* followers • *${num(p.following)}* following • ${num(p.watcherNum)} penonton`,
      `> ◦ ᴋᴏʟᴇᴋsɪ : *${num(p.heroCount)}* hero • *${num(p.skinCount)}* skin`,
      collection ? `> ◦ ᴋᴏʟᴇᴋᴛᴏʀ : ${collection.tier} (level ${num(collection.level)}) | ${num(collection.points)}/${num(collection.nextLevelPoints)} poin` : null,
      qualityText ? `> ◦ ᴋᴜᴀʟɪᴛᴀs sᴋɪɴ : ${qualityText}` : null,
      dateText(p.lastLoginAt) ? `> ◦ ᴛᴇʀᴀᴋʜɪʀ ʟᴏɢɪɴ : ${dateText(p.lastLoginAt)}` : null,
      ...affinity.map(line => `> ◦ ${line}`),
      '⌞─────────────────⌟'
   ].filter(Boolean)
   if (result.errors?.stats)
      lines.push('', `⚠️ Statistik tidak dapat diambil: ${clean(result.errors.stats.message, 160)}`)
   lines.push('', '*Pilihan:*',
      `• Statistik: *${prefix}mlstalk stats ${result.roleId} ${result.zoneId}*`,
      `• Hero teratas: *${prefix}mlstalk hero ${result.roleId} ${result.zoneId}*`,
      `• Match terakhir: *${prefix}mlstalk match ${result.roleId} ${result.zoneId}*`,
      `• Profil lagi: *${prefix}mlstalk ${result.roleId} (${result.zoneId})*`)
   return lines.join('\n')
}

export const formatMlbbStats = result => {
   const s = result.stats
   if (!s) return `❌ Statistik MLBB tidak tersedia${result.errors?.stats ? `: ${clean(result.errors.stats.message, 160)}` : '.'}`
   const modes = Object.entries(s.byType || {})
      .sort((a, b) => b[1].matches - a[1].matches).slice(0, 6)
      .map(([type, mode]) => `> ◦ ᴍᴏᴅᴇ ${type} : *${num(mode.matches)}* match • WR ${pct(mode.winRate)} • MVP ${num(mode.mvp)} • KDA ${Number(mode.avg?.kda || 0).toFixed(2).replace('.', ',')}`)
   return [
      '⌜ ᴍʟʙʙ sᴛᴀᴛɪsᴛɪᴋ ⌟',
      `> ◦ ɴᴀᴍᴀ : *${clean(s.name || result.profile?.name) || '-'}* (${result.roleId} (${result.zoneId}))`,
      `> ◦ ᴍᴀᴛᴄʜ : *${num(s.totalMatches)}* | ᴍᴇɴᴀɴɢ *${num(s.wins)}* | ᴋᴀʟᴀʜ *${num(s.losses)}* | ᴡʀ *${pct(s.winRate)}*`,
      `> ◦ ᴍᴠᴘ : *${num(s.mvp)}* (kalah MVP ${num(s.loseMvp)}) | ʀᴇᴘᴜᴛᴀsɪ *${num(s.reputation)}*`,
      `> ◦ ᴋᴅᴀ ʀᴀᴛᴀ-ʀᴀᴛᴀ : *${Number(s.avg?.kda || 0).toFixed(2).replace('.', ',')}* | ᴊᴏɪɴ ${pct(s.avg?.join)}`,
      `> ◦ ᴅᴀᴍᴀɢᴇ : *${num(s.avg?.damage)}* | ɢᴏʟᴅ *${num(s.avg?.money)}* | ᴛᴏᴡᴇʀ *${num(s.avg?.tower)}*`,
      s.popularity ? `> ◦ ᴄʜᴀʀɪsᴍᴀ : *${num(s.popularity)}* | ᴅᴜᴋᴜɴɢᴀɴ : *${num(s.beSupport)}*` : null,
      `> ◦ ᴍᴜʟᴛɪ ᴋɪʟʟ : Double ${num(s.kills?.double)} • Triple ${num(s.kills?.triple)} • Quadra ${num(s.kills?.quadra)} • Penta ${num(s.kills?.penta)}`,
      ...modes,
      '⌞─────────────────⌟'
   ].join('\n')
}

export const formatMlbbHeroes = result => {
   const heroes = [...(result.stats?.heroes || [])].sort((a, b) => b.matches - a.matches).slice(0, 10)
   if (!heroes.length) return '❌ Daftar hero MLBB tidak tersedia untuk pemain ini.'
   return [
      `🦸 *Hero teratas ${clean(result.profile?.name || result.stats?.name) || ''}*`.trim(),
      ...heroes.map((hero, index) =>
         `${index + 1}. Hero #${hero.heroId} — *${num(hero.matches)}* match • WR ${pct(hero.winRate)} (${num(hero.wins)} menang)`)
   ].join('\n')
}

export const formatMlbbMatches = result => {
   const matches = result.stats?.matches || []
   if (!matches.length) return '❌ Match terakhir MLBB tidak tersedia untuk pemain ini.'
   return [
      `⚔️ *Match terakhir ${clean(result.profile?.name || result.stats?.name) || ''}*`.trim(),
      ...matches.slice(0, 10).map((match, index) => {
         const when = match.time ? dateText(match.time * 1000) : null
         const duration = match.duration ? `${Math.floor(match.duration / 60)}m ${match.duration % 60}s` : '-'
         const d = match.detail || {}
         const won = match.win ?? (Number(match.winCamp) > 0 && Number(d.camp) === Number(match.winCamp))
         return `${index + 1}. ${won ? '✅ Menang' : '❌ Kalah'} • Hero #${d.heroId || '-'} • KDA ${num(d.kills)}/${num(d.deaths)}/${num(d.assists)} • ${duration}${when ? ` • ${when}` : ''}`
      })
   ].join('\n')
}

const reserveLimit = (context) => {
   const { user, db, isPartner } = context
   if (isPartner) return { ok: true, refund: () => {} }
   if (!user || !Number.isFinite(user.limit) || user.limit < LIMIT_COST) return { ok: false }
   user.limit -= LIMIT_COST
   const resetDate = user.limitResetDate
   db?.requestWrite?.()
   let refunded = false
   return {
      ok: true,
      refund: () => {
         if (refunded) return
         refunded = true
         if (user.limitResetDate === resetDate) {
            user.limit += LIMIT_COST
            db?.requestWrite?.()
         }
      }
   }
}

export const createMlStalkPlugin = ({ stalkImpl = mlbbStalk, now = Date.now, cache = new Map() } = {}) => ({
   command: 'mlstalk',
   hidden: 'mlbbstalk',
   category: 'tools',
   limit: false, // manual: cache gratis, fetch 1 limit + refund gagal total
   async run(m, context) {
      const { sock, Scrap, isPrefix, text } = context
      const prefix = isPrefix || '.'
      const { sub, target } = parseMlStalkArgs(text)
      let ids
      try {
         ids = parseMlbbTarget(target)
      } catch {
         return m.reply([
            '👉🏻 *Format*:',
            `${prefix}mlstalk 8961254 (2201)`,
            `${prefix}mlstalk 8961254 2201`,
            `${prefix}mlstalk stats|hero|match 8961254 2201`
         ].join('\n'))
      }
      const key = `${ids.roleId}:${ids.zoneId}`
      let entry = cache.get(key)
      if (entry && now() - entry.at > CACHE_TTL_MS) {
         cache.delete(key)
         entry = null
      }
      if (!entry) {
         const reservation = reserveLimit(context)
         if (!reservation.ok)
            return m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}). Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
         await m.react?.('🕒').catch(() => {})
         try {
            const stalkFn = Scrap?.mlbbStalk || stalkImpl
            const result = await stalkFn(`${ids.roleId} (${ids.zoneId})`)
            entry = { at: now(), result }
            cache.set(key, entry)
            while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
         } catch (error) {
            reservation.refund()
            if (!(error instanceof MlbbError)) reportError('Plugin tools/mlstalk', error)
            return m.reply('❌ ' + (error instanceof MlbbError
               ? error.message
               : 'Gagal mengambil data MLBB. Limit dikembalikan.'))
         }
      }
      const result = entry.result
      const view = sub === 'stats' ? formatMlbbStats(result)
         : sub === 'hero' ? formatMlbbHeroes(result)
            : sub === 'match' ? formatMlbbMatches(result)
               : formatMlbbProfile(result, prefix)
      const buttons = [
         { type: 'reply', displayText: '📊 Statistik', id: `${prefix}mlstalk stats ${ids.roleId} ${ids.zoneId}` },
         { type: 'reply', displayText: '🦸 Hero Teratas', id: `${prefix}mlstalk hero ${ids.roleId} ${ids.zoneId}` },
         { type: 'reply', displayText: '⚔️ Match Terakhir', id: `${prefix}mlstalk match ${ids.roleId} ${ids.zoneId}` },
         { type: 'reply', displayText: '👤 Profil', id: `${prefix}mlstalk ${ids.roleId} (${ids.zoneId})` }
      ]
      if (typeof sock?.sendButton === 'function') {
         try {
            return await sock.sendButton(m.chat, { text: view, buttons, fallbackText: view, quoted: m })
         } catch { /* jatuh ke teks biasa */ }
      }
      return m.reply(view)
   }
})

export default createMlStalkPlugin()
