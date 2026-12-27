// plugins/tools/duolingo.js — .duolingo: Duolingo API scraper interaktif (v2).
// Login via email + password, simpan DuoJWT per pengguna di database,
// lalu cek progress, leaderboard, stories, achievements, dan dashboard.
//
// Tidak butuh Chromium/Playwright. Menggunakan lib/scrapers/duolingo-v2.js
// (undici native fetch). Token disimpan per pengguna di database.
//
// 🎯 Fitur belajar interaktif siap dikembangkan: struktur state belajar
// per chat sudah disiapkan (mirip busuu), tinggal tambahkan endpoint
// lesson/answer Duolingo saat ditemukan dari reverse engineering.
import { login as duolingoLogin, getProfile, getLeaderboard, getStories, getAchievements } from '../../lib/scrapers/duolingo-v2.js'
import { reportError } from '../../lib/runtime.js'

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const MAX_EMAIL_CHARS = 254
const LEARN_TTL_MS = 30 * 60 * 1000

const LANGUAGE_NAMES = {
   en: 'Inggris', es: 'Spanyol', fr: 'Prancis', de: 'Jerman', it: 'Italia',
   pt: 'Portugis', ru: 'Rusia', ja: 'Jepang', zh: 'Mandarin', ar: 'Arab',
   ko: 'Korea', tr: 'Turki', pl: 'Polandia', id: 'Indonesia'
}
const languageName = code => LANGUAGE_NAMES[code] || String(code || '').toUpperCase()
const truncate = (value, max) => {
   const text = String(value ?? '')
   return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const splitText = (text, size = 3500) => {
   const chunks = []
   let rest = String(text ?? '')
   while (rest.length > size) {
      let cut = rest.lastIndexOf('\n', size)
      if (cut < size / 2) cut = size
      chunks.push(rest.slice(0, cut))
      rest = rest.slice(cut).replace(/^\n/, '')
   }
   if (rest) chunks.push(rest)
   return chunks
}

const help = prefix => [
   '🦉 *Duolingo — Belajar Bahasa*',
   '',
   `${prefix}duolingo — dashboard akun`,
   `${prefix}duolingo progress — progress & streak belajar`,
   `${prefix}duolingo leaderboard — leaderboard lingkaran mu`,
   `${prefix}duolingo stories — cerita Duolingo`,
   `${prefix}duolingo achievements — prestasi kamu`,
   '',
   '*Akun (chat pribadi saja)*',
   `${prefix}duolingo login <email> <password> — login Duolingo (simpan token per kamu)`,
   `${prefix}duolingo status — status login`,
   `${prefix}duolingo logout — hapus token tersimpan`,
   '',
   '⚠️ Token DuoJWT adalah kunci akun Duolingo-mu: kirim hanya di chat pribadi, jangan bagikan ke siapa pun, hapus pesan setelah login. Token disimpan per pengguna di database bot.'
].join('\n')

const requireLogin = async (m, user, prefix) => {
   const token = user?.duolingoToken
   if (!token) {
      await m.reply(`👤 Kamu belum login Duolingo.\nLogin: ${prefix}duolingo login <email> <password>\n\nKetik ${prefix}duolingo help untuk lihat semua perintah.`)
      return null
   }
   return token
}

const requestWrite = (db) => { if (typeof db?.requestWrite === 'function') db.requestWrite() }

export default {
   command: 'duolingo',
   category: 'tools',
   async run(m, {
      sock,
      isPrefix,
      command,
      args,
      db,
      Func
   }) {
      const prefix = isPrefix + command
      const input = String(m.text ?? m.body ?? '').trim()
      const [firstWord = '', ...restWords] = input.split(/\s+/)
      const sub = firstWord.toLowerCase()
      const rest = input.slice(firstWord.length).trim()
      const user = db.getUser(m.sender)
      const isGroupChat = Boolean(m.isGroup) || String(m.chat || '').endsWith('@g.us')

      // ---------- HELP / DEFAULT ----------
      if (sub === 'help' || sub === 'bantuan' || sub === 'menu' || !sub) {
         await m.reply(help(prefix))
         return
      }

      // ---------- LOGIN (chat pribadi saja) ----------
      if (sub === 'login') {
         if (isGroupChat)
            return m.reply(`🔒 Login Duolingo hanya bisa di chat pribadi, demi keamanan tokenmu. Jangan pernah mengirim password di grup.`)
         if (!user || typeof user !== 'object')
            return m.reply('❌ Data pengguna tidak tersedia.')
         if (!rest)
            return m.reply(`👉🏻 *Contoh*: ${prefix} login email@gmail.com password123\nGunakan email dan password akun Duolingo yang sudah terdaftar di duolingo.com.`)
         const parts = rest.split(/\s+/)
         const email = parts[0]
         const password = parts.slice(1).join(' ')
         if (!email || !password) {
            await m.reply(`👉🏻 *Contoh*: ${prefix} login email@gmail.com password123`)
            return
         }
         if (email.length > MAX_EMAIL_CHARS) {
            await m.reply('❌ Email terlalu panjang.')
            return
         }
         await m.react('🕒')
         try {
            const result = await duolingoLogin(email, password)
            const token = result.token
            if (!token) {
               await m.reply('❌ Login berhasil tapi tidak menemukan token DuoJWT di response. Coba email/password lain atau coba lagi nanti.')
               return
            }
            db.updateUser(m.sender, { duolingoToken: token })
            requestWrite(db)
            await m.react('✅')
            await m.reply(
               `✅ Login Duolingo berhasil!\nToken disimpan untuk akunmu.\n\n` +
               `Mulai dengan:\n${prefix} progress\n${prefix} leaderboard\n${prefix} stories\n${prefix} achievements`
            )
         } catch (error) {
            reportError('Duolingo login', error)
            await m.react('❌')
            await m.reply(`❌ Login gagal: ${error.message}. Periksa email dan password, coba lagi nanti.`)
         }
         return
      }

      // ---------- LOGOUT ----------
      if (sub === 'logout') {
         if (isGroupChat)
            return m.reply('🔒 Logout hanya bisa di chat pribadi.')
         if (!user?.duolingoToken) {
            await m.reply('❌ Belum ada token Duolingo yang tersimpan.')
            return
         }
         db.updateUser(m.sender, { duolingoToken: null })
         requestWrite(db)
         await m.react('✅')
         await m.reply('✅ Token Duolingo dihapus.')
         return
      }

      // ---------- STATUS ----------
      if (sub === 'status') {
         const token = user?.duolingoToken
         if (!token) {
            await m.reply(`❌ Belum login ke Duolingo. Login dulu:\n${prefix}duolingo login <email> <password>`)
            return
         }
         await m.reply(`✅ Sudah login ke Duolingo.\nToken: ${token.slice(0, 12)}...\nGunakan ${prefix} progress / ${prefix} leaderboard / ${prefix} stories / ${prefix} achievements.`)
         return
      }

      // ---------- DASHBOARD (default bila sudah login) ----------
      if (sub === '' || sub === 'duolingo') {
         const token = await requireLogin(m, user, prefix)
         if (!token) return
         await m.react('🕒')
         try {
            const profile = await getProfile(token)
            const lines = [
               '🦉 *Dashboard Duolingo*',
               '',
               `*Nama*: ${profile?.name || profile?.username || '—'}`,
               `*XP*: ${profile?.xp || profile?.totalXp || '—'}`,
               `*Streak*: ${profile?.streak || profile?.streakDays || '—'} hari`,
               `*Level*: ${profile?.level || '—'}`,
               `*Bahasa*: ${profile?.learningLanguage || profile?.targetLanguage || '—'}`,
               `*Crown*: ${profile?.crown || profile?.totalCrowns || '—'}`,
               `*Lingot*: ${profile?.lingot || '—'}`,
               `*Gem*: ${profile?.gem || '—'}`,
               '',
               'Mau lihat apa? Ketik:',
               `${prefix} progress — detail progress`,
               `${prefix} leaderboard — leaderboard`,
               `${prefix} stories — cerita`,
               `${prefix} achievements — prestasi`
            ].filter(Boolean).join('\n')
            await m.reply(splitText(lines)[0])
         } catch (error) {
            reportError('Duolingo dashboard', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil dashboard: ${error.message}. Coba ${prefix} logout lalu login ulang.`)
         }
         return
      }

      // ---------- PROGRESS ----------
      if (sub === 'progress') {
         const token = await requireLogin(m, user, prefix)
         if (!token) return
         await m.react('🕒')
         try {
            const profile = await getProfile(token)
            const lines = [
               '📊 *Progress Duolingo*',
               '',
               `*Nama*: ${profile?.name || profile?.username || '—'}`,
               `*XP*: ${profile?.xp || profile?.totalXp || '—'}`,
               `*Streak*: ${profile?.streak || profile?.streakDays || '—'} hari`,
               `*Level*: ${profile?.level || '—'}`,
               `*Bahasa*: ${profile?.learningLanguage || profile?.targetLanguage || '—'}`,
               `*Crown*: ${profile?.crown || profile?.totalCrowns || '—'}`,
               `*Lingot*: ${profile?.lingot || '—'}`,
               `*Gem*: ${profile?.gem || '—'}`,
            ].filter(Boolean).join('\n')
            await m.reply(splitText(lines)[0])
         } catch (error) {
            reportError('Duolingo progress', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil progress: ${error.message}. Coba ${prefix} logout lalu login ulang.`)
         }
         return
      }

      // ---------- LEADERBOARD ----------
      if (sub === 'leaderboard') {
         const token = await requireLogin(m, user, prefix)
         if (!token) return
         await m.react('🕒')
         try {
            const board = await getLeaderboard(token)
            let lines = ['🏆 *Duolingo Leaderboard*', '']
            const entries = board?.users || board?.leaderboard || board || []
            entries.slice(0, 10).forEach((e, i) => {
               lines.push(`${i + 1}. ${e?.name || e?.username || '—'} — ${e?.xp || '—'} XP`)
            })
            await m.reply(splitText(lines.join('\n'))[0])
         } catch (error) {
            reportError('Duolingo leaderboard', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil leaderboard: ${error.message}.`)
         }
         return
      }

      // ---------- STORIES ----------
      if (sub === 'stories') {
         const token = await requireLogin(m, user, prefix)
         if (!token) return
         await m.react('🕒')
         try {
            const stories = await getStories(token)
            const list = stories?.stories || stories?.data || stories || []
            let lines = ['📖 *Duolingo Stories*', '']
            list.slice(0, 10).forEach((s, i) => {
               lines.push(`${i + 1}. ${s?.title || s?.name || '—'} (${s?.language || '—'})`)
            })
            await m.reply(splitText(lines.join('\n'))[0])
         } catch (error) {
            reportError('Duolingo stories', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil stories: ${error.message}.`)
         }
         return
      }

      // ---------- ACHIEVEMENTS ----------
      if (sub === 'achievements') {
         const token = await requireLogin(m, user, prefix)
         if (!token) return
         await m.react('🕒')
         try {
            const ach = await getAchievements(token)
            const list = ach?.achievements || ach?.data || ach || []
            let lines = ['🏅 *Duolingo Achievements*', '']
            list.slice(0, 10).forEach((a, i) => {
               lines.push(`${i + 1}. ${a?.name || a?.title || '—'} — ${a?.status || '—'}`)
            })
            await m.reply(splitText(lines.join('\n'))[0])
         } catch (error) {
            reportError('Duolingo achievements', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil achievements: ${error.message}.`)
         }
         return
      }

      // ---------- UNKNOWN ----------
      await m.reply(`❌ Perintah tidak dikenal: ${sub}\nKetik ${prefix} help untuk lihat daftar perintah.`)
   },
   limit: LIMIT_COST,
   cooldown: COOLDOWN_MS
}
