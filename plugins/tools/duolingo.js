// plugins/tools/duolingo.js — .duolingo: Duolingo API scraper interaktif (v2).
// Login via email + password, simpan DuoJWT per pengguna di database,
// lalu cek progress, leaderboard, stories, achievements.
//
// Tidak butuh Chromium/Playwright. Menggunakan lib/scrapers/duolingo-v2.js
// (undici native fetch). Token disimpan per pengguna di database (plaintext;
// saran: atur sessionSecret di config.js bila ingin enkripsi di masa depan).
import { login as duolingoLogin, getProfile, getLeaderboard, getStories, getAchievements } from '../../lib/scrapers/duolingo-v2.js'
import { reportError } from '../../lib/runtime.js'

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const MAX_EMAIL_CHARS = 254

const help = prefix => [
   '🦉 *Duolingo (akun kamu sendiri)*',
   '',
   `${prefix}duolingo login <email> <password> — login di chat pribadi, dapatkan token DuoJWT`,
   `${prefix}duolingo progress — lihat progress belajar (XP, streak, level, bahasa)`,
   `${prefix}duolingo leaderboard — lihat leaderboard lingkar mu`,
   `${prefix}duolingo stories — lihat cerita Duolingo`,
   `${prefix}duolingo achievements — lihat prestasi yang sudah terkumpul`,
   `${prefix}duolingo status — cek status login (token tersimpan atau tidak)`,
   `${prefix}duolingo logout — hapus token Duolingo dari bot`,
   '',
   '⚠️ Token DuoJWT adalah kunci akun Duolingo-mu: kirim hanya di chat pribadi, jangan bagikan ke siapa pun, hapus pesan setelah login. Token disimpan per pengguna di database bot.',
   'Cara dapat email/password: gunakan akun Duolingo yang sudah terdaftar di duolingo.com.'
].join('\n')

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

const requireLogin = async (m, user, prefix) => {
   const token = user?.duolingoToken
   if (!token) {
      await m.reply(`❌ Belum login ke Duolingo. Login dulu di chat pribadi:\n${prefix}duolingo login <email> <password>`)
      return null
   }
   return token
}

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
      const sub = (args[0] || '').toLowerCase()
      const rest = args.slice(1)
      const prefix = isPrefix + command
      const user = db.getUser(m.sender)

      // ---------- HELP ----------
      if (sub === 'help' || sub === 'bantuan' || !sub) {
         await m.reply(help(prefix))
         return
      }

      // ---------- LOGIN ----------
      if (sub === 'login') {
         const email = rest[0]
         const password = rest.slice(1).join(' ')
         if (!email || !password) {
            await m.reply(`👉🏻 *Example*: ${prefix} login email@gmail.com password123`)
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
            await m.react('✅')
            await m.reply(`✅ Login Duolingo berhasil!\nToken disimpan untuk akunmu.\nGunakan ${prefix} progress, ${prefix} leaderboard, ${prefix} stories, atau ${prefix} achievements.`)
         } catch (error) {
            reportError('Duolingo login', error)
            await m.react('❌')
            await m.reply(`❌ Login gagal: ${error.message}. Periksa email dan password, coba lagi nanti.`)
         }
         return
      }

      // ---------- LOGOUT ----------
      if (sub === 'logout') {
         if (!user?.duolingoToken) {
            await m.reply('❌ Belum ada token Duolingo yang tersimpan.')
            return
         }
         db.updateUser(m.sender, { duolingoToken: null })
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

      // ---------- PROGRESS ----------
      if (sub === 'progress') {
         const token = await requireLogin(m, user, prefix)
         if (!token) return
         await m.react('🕒')
         try {
            const profile = await getProfile(token)
            const lines = [
               '🦉 *Duolingo Progress*',
               '',
               `*Name*: ${profile?.name || profile?.username || '—'}`,
               `*XP*: ${profile?.xp || profile?.totalXp || '—'}`,
               `*Streak*: ${profile?.streak || profile?.streakDays || '—'} hari`,
               `*Level*: ${profile?.level || '—'}`,
               `*Language*: ${profile?.learningLanguage || profile?.targetLanguage || '—'}`,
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
      await m.reply(`❌ Subcommand tidak dikenal: ${sub}\nKetik ${prefix} help untuk lihat daftar perintah.`)
   },
   limit: LIMIT_COST,
   cooldown: COOLDOWN_MS
}
