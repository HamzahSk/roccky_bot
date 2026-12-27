// plugins/tools/duolingo.js — .duolingo: Duolingo API scraper interaktif (v2).
// Login via cookie browser (mirip busuu & chatgpt), simpan per pengguna di database,
// lalu cek progress, leaderboard, stories, achievements, dan dashboard.
//
// Tidak butuh Chromium/Playwright. Menggunakan lib/scrapers/duolingo-v2.js
// (undici native fetch). Cookie disimpan per pengguna di database.
//
// 🎯 Fitur belajar interaktif siap dikembangkan: struktur state belajar
// per chat sudah disiapkan (mirip busuu), tinggal tambahkan endpoint
// lesson/answer Duolingo saat ditemukan dari reverse engineering.
import { login as duolingoLogin, parseDuolingoCookie, verifyDuolingoCookie, getProfile, getLeaderboard, getStories, getAchievements } from '../../lib/scrapers/duolingo-v2.js'
import { reportError } from '../../lib/runtime.js'

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const MAX_COOKIE_CHARS = 16384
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
   `${prefix}duolingo login <cookie> — login via cookie browser (lebih akurat, tanpa reCAPTCHA)`,
   `${prefix}duolingo status — status login`,
   `${prefix}duolingo logout — hapus cookie tersimpan`,
   '',
   '⚠️ Cookie Duolingo adalah kunci akun-mu: kirim hanya di chat pribadi, jangan bagikan ke siapa pun, hapus pesan cookie setelah login. Disimpan per pengguna di database bot.',
   'Cara ambil cookie: buka duolingo.com di browser (sudah login), buka DevTools → Application → Cookies → duolingo.com, salin semua cookie sebagai nama=nilai; nama2=nilai2.'
].join('\n')

const requestWrite = (db) => { if (typeof db?.requestWrite === 'function') db.requestWrite() }

const getStoredAuth = (user) => {
   return user?.duolingoAuth || null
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

      // ---------- LOGIN COOKIE (chat pribadi saja) ----------
      if (sub === 'login') {
         if (isGroupChat)
            return m.reply(`🔒 Login Duolingo hanya bisa di chat pribadi, demi keamanan cookienya. Jangan pernah mengirim cookie di grup.`)
         if (!user || typeof user !== 'object')
            return m.reply('❌ Data pengguna tidak tersedia.')
         if (!rest) {
            await m.reply(`👉🏻 *Contoh*: ${prefix} login jwt_token=abc123; _ga=xyz789\n\nCara ambil:\n1. Buka duolingo.com di browser (sudah login)\n2. DevTools → Application → Cookies → duolingo.com\n3. Salin semua cookie sebagai nama=nilai; nama2=nilai2`)
            return
         }
         if (rest.length > MAX_COOKIE_CHARS) {
            await m.reply('❌ Cookie terlalu panjang.')
            return
         }
         await m.react('🕒')
         try {
            const verified = await verifyDuolingoCookie(rest)
            if (!verified.valid) {
               await m.reply(`❌ Cookie tidak valid: ${verified.reason}\n\n💡 Cara perbaiki:\n1. Pastikan login di duolingo.com di browser\n2. DevTools → Application → Cookies → duolingo.com\n3. Salin semua cookie (jwt_token, logged_in, dll)\n4. Coba lagi: ${prefix} login <cookie_baru>`)
               return
            }
            db.updateUser(m.sender, { duolingoAuth: rest, duolingoUsername: verified.username })
            requestWrite(db)
            await m.react('✅')
            await m.reply(`✅ Login Duolingo via cookie berhasil!\nAkun: ${verified.username}\nCookie disimpan untuk akunmu.\n\nMulai dengan:\n${prefix} progress\n${prefix} leaderboard\n${prefix} stories\n${prefix} achievements`)
         } catch (error) {
            reportError('Duolingo login', error)
            await m.react('❌')
            await m.reply(`❌ Login via cookie gagal: ${error.message}.`)
         }
         return
      }

      // ---------- LOGOUT ----------
      if (sub === 'logout') {
         if (isGroupChat)
            return m.reply('🔒 Logout hanya bisa di chat pribadi.')
         if (!user?.duolingoAuth) {
            await m.reply('❌ Belum ada auth Duolingo yang tersimpan.')
            return
         }
         db.updateUser(m.sender, { duolingoAuth: null, duolingoUsername: null })
         requestWrite(db)
         await m.react('✅')
         await m.reply('✅ Auth Duolingo dihapus.')
         return
      }

      // ---------- STATUS ----------
      if (sub === 'status') {
         const auth = getStoredAuth(user)
         const username = user?.duolingoUsername
         if (!auth) {
            await m.reply(`❌ Belum login ke Duolingo. Login dulu:\n${prefix}duolingo login <cookie>\n\nKetik ${prefix} help untuk lihat cara ambil cookie.`)
            return
         }
         await m.reply(`✅ Sudah login ke Duolingo.\n${username ? `Akun: ${username}\n` : ''}Cookie disimpan.\nGunakan ${prefix} progress / ${prefix} leaderboard / ${prefix} stories / ${prefix} achievements.`)
         return
      }

      // ---------- DASHBOARD (default bila sudah login) ----------
      if (sub === '' || sub === 'duolingo') {
         const auth = getStoredAuth(user)
         if (!auth) return m.reply(help(prefix))
         await m.react('🕒')
         try {
            const profile = await getProfile(auth)
            const courses = profile?.courses || []
            const activeCourse = courses.find(c => c.learningLanguage === profile?.learningLanguage) || courses[0] || {}
            const lines = [
               '🦉 *Dashboard Duolingo*',
               '',
               `*Nama*: ${profile?.name || profile?.username || '—'}`,
               `*Username*: ${profile?.username || '—'}`,
               `*XP*: ${profile?.xp || activeCourse?.xp || '—'}`,
               `*Streak*: ${profile?.streak || '—'} hari`,
               `*Level*: ${profile?.level || '—'}`,
               `*Bahasa*: ${profile?.learningLanguage || '—'}`,
               `*Crowns*: ${profile?.crowns || activeCourse?.crowns || '—'}`,
               `*Lingots*: ${profile?.lingots || '—'}`,
               `*Gems*: ${profile?.gems || '—'}`,
               `*Courses*: ${courses.length} aktif`,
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
            await m.reply(`❌ Gagal ambil dashboard: ${error.message}\n💡 Coba ${prefix} logout lalu ${prefix} login <cookie_baru>`)
         }
         return
      }

      // ---------- PROGRESS ----------
      if (sub === 'progress') {
         const auth = getStoredAuth(user)
         if (!auth) return m.reply(`❌ Belum login ke Duolingo. Login dulu:\n${prefix}duolingo login <cookie>`)
         await m.react('🕒')
         try {
            const profile = await getProfile(auth)
            const courses = profile?.courses || []
            const activeCourse = courses.find(c => c.learningLanguage === profile?.learningLanguage) || courses[0] || {}
            const lines = [
               '📊 *Progress Duolingo*',
               '',
               `*Nama*: ${profile?.name || profile?.username || '—'}`,
               `*Username*: ${profile?.username || '—'}`,
               `*XP*: ${profile?.xp || activeCourse?.xp || '—'}`,
               `*Streak*: ${profile?.streak || '—'} hari`,
               `*Level*: ${profile?.level || '—'}`,
               `*Bahasa*: ${profile?.learningLanguage || '—'}`,
               `*Crowns*: ${profile?.crowns || activeCourse?.crowns || '—'}`,
               `*Lingots*: ${profile?.lingots || '—'}`,
               `*Gems*: ${profile?.gems || '—'}`,
               `*Courses*: ${courses.length} aktif`,
            ].filter(Boolean).join('\n')
            await m.reply(splitText(lines)[0])
         } catch (error) {
            reportError('Duolingo progress', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil progress: ${error.message}\n💡 Coba ${prefix} logout lalu ${prefix} login <cookie_baru>`)
         }
         return
      }

      // ---------- LEADERBOARD ----------
      if (sub === 'leaderboard') {
         const auth = getStoredAuth(user)
         if (!auth) return m.reply(`❌ Belum login ke Duolingo. Login dulu:\n${prefix}duolingo login <cookie>`)
         await m.react('🕒')
         try {
            const board = await getLeaderboard(auth)
            if (!board || board.message) {
               await m.reply(`🏆 *Duolingo Leaderboard*\n\n${board?.message || 'Leaderboard tidak tersedia via API Duolingo.'}`)
               return
            }
            let lines = ['🏆 *Duolingo Leaderboard*', '']
            const entries = board?.users || board?.leaderboard || board || []
            entries.slice(0, 10).forEach((e, i) => {
               lines.push(`${i + 1}. ${e?.name || e?.username || '—'} — ${e?.xp || '—'} XP`)
            })
            await m.reply(splitText(lines.join('\n'))[0])
         } catch (error) {
            reportError('Duolingo leaderboard', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil leaderboard: ${error.message}\n💡 Coba ${prefix} logout lalu ${prefix} login <cookie_baru>`)
         }
         return
      }

      // ---------- STORIES ----------
      if (sub === 'stories') {
         const auth = getStoredAuth(user)
         if (!auth) return m.reply(`❌ Belum login ke Duolingo. Login dulu:\n${prefix}duolingo login <cookie>`)
         await m.react('🕒')
         try {
            const stories = await getStories(auth)
            if (!stories || stories.message) {
               await m.reply(`📖 *Duolingo Stories*\n\n${stories?.message || 'Stories tidak tersedia via API Duolingo.'}`)
               return
            }
            const list = stories?.stories || stories?.data || stories || []
            let lines = ['📖 *Duolingo Stories*', '']
            list.slice(0, 10).forEach((s, i) => {
               lines.push(`${i + 1}. ${s?.title || s?.name || '—'} (${s?.language || '—'})`)
            })
            await m.reply(splitText(lines.join('\n'))[0])
         } catch (error) {
            reportError('Duolingo stories', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil stories: ${error.message}\n💡 Coba ${prefix} logout lalu ${prefix} login <cookie_baru>`)
         }
         return
      }

      // ---------- ACHIEVEMENTS ----------
      if (sub === 'achievements') {
         const auth = getStoredAuth(user)
         if (!auth) return m.reply(`❌ Belum login ke Duolingo. Login dulu:\n${prefix}duolingo login <cookie>`)
         await m.react('🕒')
         try {
            const ach = await getAchievements(auth)
            const list = ach?.achievements || ach?.data || ach || []
            if (!list || list.length === 0) {
               await m.reply('🏅 *Duolingo Achievements*\n\nBelum ada achievements yang tersedia.')
               return
            }
            let lines = ['🏅 *Duolingo Achievements*', '']
            list.slice(0, 10).forEach((a, i) => {
               lines.push(`${i + 1}. ${a?.name || a?.title || '—'} — ${a?.status || '—'}`)
            })
            await m.reply(splitText(lines.join('\n'))[0])
         } catch (error) {
            reportError('Duolingo achievements', error)
            await m.react('❌')
            await m.reply(`❌ Gagal ambil achievements: ${error.message}\n💡 Coba ${prefix} logout lalu ${prefix} login <cookie_baru>`)
         }
         return
      }

      // ---------- UNKNOWN ----------
      await m.reply(`❌ Perintah tidak dikenal: ${sub}\nKetik ${prefix} help untuk lihat daftar perintah.`)
   },
   limit: LIMIT_COST,
   cooldown: COOLDOWN_MS
}
