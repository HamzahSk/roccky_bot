// plugins/tools/duolingo.js — .duolingo: dashboard/progress/courses/
// achievements Duolingo memakai sesi pengguna sendiri (terenkripsi per
// pengguna, lib/duolingo-session.js; pola busuu). Login hanya di chat
// pribadi, dua cara: cookie browser atau email/username + password
// (password tidak disimpan/di-echo; sesi hasil login yang disimpan).
// Sesi plaintext lama (user.duolingoAuth dari versi sebelumnya) dimigrasi
// ke record terenkripsi saat pertama dipakai lalu dihapus.
//
// Limit manual (limit: false): ambil data 1 limit, refund bila gagal
// atau data tidak tersedia; menu/help/login/status/logout gratis.
// Partner/owner bebas limit.
import {
   verifyDuolingoCookie, loginDuolingoWithPassword, getDuolingoProfile,
   getDuolingoLeaderboard, getDuolingoStories, getDuolingoAchievements,
   DuolingoError
} from '../../lib/scrapers/duolingo-v2.js'
import {
   setDuolingoSession, getDuolingoSession, clearDuolingoSession,
   duolingoSessionStatus, assertDuolingoSessionSecret, validateDuolingoCookie,
   DuolingoSessionError
} from '../../lib/duolingo-session.js'
import { reportError } from '../../lib/runtime.js'

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const MAX_COOKIE_CHARS = 16384

const LANGUAGE_NAMES = {
   en: 'Inggris', es: 'Spanyol', fr: 'Prancis', de: 'Jerman', it: 'Italia',
   pt: 'Portugis', ru: 'Rusia', ja: 'Jepang', zh: 'Mandarin', ar: 'Arab',
   ko: 'Korea', tr: 'Turki', pl: 'Polandia', id: 'Indonesia', nl: 'Belanda',
   sv: 'Swedia', uk: 'Ukraina', hi: 'Hindi', vi: 'Vietnam', th: 'Thailand'
}
const languageName = code => LANGUAGE_NAMES[code] || (code ? String(code).toUpperCase() : '—')
const show = value => value == null || value === '' ? '—' : String(value)
const truncate = (value, max) => {
   const text = String(value ?? '')
   return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export const formatDuolingoProfile = (profile, prefix, title = '🦉 *Dashboard Duolingo*') => [
   title,
   '',
   `*Nama*: ${show(profile?.name || profile?.username)}`,
   `*Username*: ${show(profile?.username)}`,
   `*XP*: ${show(profile?.xp)}`,
   `*Streak*: ${profile?.streak == null ? '—' : `${profile.streak} hari`}` +
      `${profile?.longestStreak != null ? ` (terpanjang ${profile.longestStreak} hari)` : ''}`,
   ...(profile?.hasPlus != null ? [`*Duolingo Plus*: ${profile.hasPlus ? 'Ya' : 'Tidak'}`] : []),
   ...(profile?.level != null ? [`*Level*: ${profile.level}`] : []),
   `*Bahasa*: ${languageName(profile?.learningLanguage)}`,
   `*Crowns*: ${show(profile?.crowns)}`,
   `*Lingots*: ${show(profile?.lingots)}`,
   `*Gems*: ${show(profile?.gems)}`,
   `*Courses*: ${profile?.courses?.length ?? 0} aktif`,
   '',
   `${prefix}duolingo progress • ${prefix}duolingo courses • ${prefix}duolingo achievements`
].join('\n')

export const formatDuolingoCourses = profile => {
   const courses = Array.isArray(profile?.courses) ? profile.courses : []
   if (!courses.length)
      return '📚 *Courses Duolingo*\n\nDaftar course tidak dikembalikan API profil untuk akun ini. Dashboard/progress tetap bisa dilihat.'
   return [
      '📚 *Courses Duolingo*', '',
      ...courses.slice(0, 15).map((course, i) =>
         `${i + 1}. ${truncate(course.title || languageName(course.learningLanguage), 60)}` +
         `${course.fromLanguage ? ` (dari ${languageName(course.fromLanguage)})` : ''}` +
         ` — XP ${show(course.xp)}, crowns ${show(course.crowns)}`)
   ].join('\n')
}

export const formatDuolingoAchievements = list => {
   const achievements = Array.isArray(list) ? list : []
   if (!achievements.length)
      return '🏅 *Achievements Duolingo*\n\nAPI profil mengembalikan daftar achievements kosong untuk akun ini — belum ada prestasi yang tercatat di sana.'
   return [
      '🏅 *Achievements Duolingo*', '',
      ...achievements.slice(0, 15).map((item, i) =>
         `${i + 1}. ${truncate(item.name || '—', 60)}` +
         `${item.status ? ` — ${item.status}` : ''}` +
         `${item.count != null && item.goal != null ? ` (${item.count}/${item.goal})` : ''}`)
   ].join('\n')
}

const helpText = prefix => [
   '🦉 *Duolingo — Belajar Bahasa*',
   '',
   `${prefix}duolingo — dashboard akun`,
   `${prefix}duolingo progress — progress & streak belajar`,
   `${prefix}duolingo courses — daftar course kamu`,
   `${prefix}duolingo achievements — prestasi kamu`,
   `${prefix}duolingo leaderboard — liga (tidak tersedia via API profil; lihat web setelah gabung minggu berjalan)`,
   `${prefix}duolingo stories — cerita (tidak tersedia via API profil/web)`,
   '',
   '*Akun (chat pribadi saja)*',
   `${prefix}duolingo login <cookie> — login via cookie browser`,
   `${prefix}duolingo login <email/username> <password> — login via password (password tidak disimpan)`,
   `${prefix}duolingo status — status login`,
   `${prefix}duolingo logout — hapus sesi tersimpan`,
   '',
   '⚠️ Cookie/password Duolingo adalah kunci akunmu: kirim hanya di chat pribadi, jangan bagikan ke siapa pun, hapus pesan login setelah berhasil. Sesi disimpan terenkripsi per pengguna; password tidak pernah disimpan.',
   'Cara ambil cookie: buka duolingo.com di browser (sudah login), DevTools → Application → Cookies → duolingo.com, salin semua cookie sebagai nama=nilai; nama2=nilai2 (harus ada jwt_token).',
   '',
   'Ambil data: limit 1 (refund bila gagal). Menu/login/status gratis.'
].join('\n')

export const createDuolingoPlugin = (deps = {}) => {
   const api = {
      verifyDuolingoCookie, loginDuolingoWithPassword, getDuolingoProfile,
      getDuolingoLeaderboard, getDuolingoStories, getDuolingoAchievements,
      setDuolingoSession, getDuolingoSession, clearDuolingoSession,
      duolingoSessionStatus, assertDuolingoSessionSecret, validateDuolingoCookie,
      ...deps
   }
   const lastUse = new Map()

   const run = async (m, ctx) => {
      const { sock, db, user, isPrefix, text, setting } = ctx
      const knownPrefixes = Array.isArray(setting?.prefixes) && setting.prefixes.length
         ? setting.prefixes : ['.']
      const prefix = knownPrefixes.includes(isPrefix) ? isPrefix : knownPrefixes[0]
      // Argumen command ada di ctx.text; m.text/m.body adalah body penuh
      // (".duolingo progress") sehingga subcommand tidak pernah cocok.
      const input = String(text ?? '').trim()
      const [firstWord = ''] = input.split(/\s+/)
      const sub = firstWord.toLowerCase()
      const rest = input.slice(firstWord.length).trim()
      const isGroupChat = Boolean(m.isGroup) || String(m.chat || '').endsWith('@g.us')
      const requestWrite = () => { if (typeof db?.requestWrite === 'function') db.requestWrite() }
      const react = async emoji => { try { await m.react?.(emoji) } catch { /* reaksi opsional */ } }

      const sendButtons = async (bodyText, buttons) => {
         if (typeof sock?.sendButton === 'function' && buttons?.length) {
            try {
               return await sock.sendButton(m.chat, {
                  text: bodyText, header: '🦉 Duolingo',
                  footer: 'Dashboard • Progress • Courses • Achievements',
                  buttons, fallbackText: bodyText, quoted: m
               })
            } catch { /* jatuh ke teks biasa */ }
         }
         return typeof sock?.sendText === 'function'
            ? sock.sendText(m.chat, bodyText, m) : m.reply(bodyText)
      }
      const menuButtons = () => [
         { type: 'reply', displayText: '📊 Progress', id: `${prefix}duolingo progress` },
         { type: 'reply', displayText: '📚 Courses', id: `${prefix}duolingo courses` },
         { type: 'reply', displayText: '🏅 Achievements', id: `${prefix}duolingo achievements` },
         { type: 'reply', displayText: '❓ Cara pakai', id: `${prefix}duolingo help` }
      ]

      // Cookie terdekripsi, atau null bila belum login. Sesi plaintext
      // lama dimigrasi ke terenkripsi (dan dihapus) saat pertama dipakai;
      // bila sessionSecret belum diatur, migrasi ditolak jujur dan
      // plaintext tidak dipakai diam-diam.
      const storedCookie = () => {
         const cookie = api.getDuolingoSession(user, m.sender)
         if (cookie) return cookie
         const legacy = typeof user?.duolingoAuth === 'string' ? user.duolingoAuth : null
         if (!legacy) return null
         api.setDuolingoSession(user, m.sender, legacy)
         delete user.duolingoAuth
         requestWrite()
         return api.getDuolingoSession(user, m.sender)
      }
      const loggedIn = () => api.duolingoSessionStatus(user).loggedIn ||
         typeof user?.duolingoAuth === 'string'

      const reserveLimit = () => {
         if (ctx.isOwner || ctx.isPartner) return { ok: true, refund: () => {} }
         if (!user || !(Number(user.limit) >= LIMIT_COST)) return { ok: false, refund: () => {} }
         user.limit -= LIMIT_COST
         const resetDate = user.limitResetDate
         requestWrite()
         let refunded = false
         return {
            ok: true,
            refund: () => {
               if (refunded) return
               refunded = true
               if (user.limitResetDate === resetDate) {
                  user.limit += LIMIT_COST
                  requestWrite()
               }
            }
         }
      }

      // Ambil data berbayar limit: cooldown, reservasi, refund bila
      // gagal/tidak tersedia, pesan error jujur tanpa cookie.
      const withData = async (feature, work) => {
         let cookie
         try { cookie = storedCookie() } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
         if (!cookie)
            return m.reply(`❌ Belum login ke Duolingo. Login dulu di chat pribadi:\n${prefix}duolingo login <cookie>\natau ${prefix}duolingo login <email/username> <password>\nKetik ${prefix}duolingo help untuk caranya.`)
         const now = Date.now()
         if (now - (lastUse.get(m.sender) || 0) < COOLDOWN_MS)
            return m.reply('⏳ Tunggu sebentar sebelum mengambil data Duolingo lagi.')
         lastUse.set(m.sender, now)
         const reservation = reserveLimit()
         if (!reservation.ok)
            return m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}) untuk ${feature}. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
         await react('🕒')
         try {
            const result = await work(cookie)
            if (result?.unavailable) {
               reservation.refund()
               await react('ℹ️')
               return m.reply(`${result.unavailable}\nLimit tidak terpotong.`)
            }
            await react('✅')
            return result?.send ? result.send() : undefined
         } catch (error) {
            reservation.refund()
            await react('❌')
            if (error instanceof DuolingoError || error instanceof DuolingoSessionError)
               return m.reply(`❌ ${error.message}\nLimit tidak terpotong.`)
            reportError('Plugin tools/duolingo', error)
            return m.reply(`❌ Gagal mengambil ${feature} Duolingo. Coba lagi nanti.\nLimit tidak terpotong.`)
         }
      }

      // ---------- HELP / MENU ----------
      if (['help', 'bantuan', 'menu', 'cara'].includes(sub))
         return sendButtons(helpText(prefix), menuButtons())

      // ---------- LOGIN (chat pribadi saja) ----------
      // Dua bentuk: login <cookie> (memuat jwt_token=/';'/JWT polos) atau
      // login <email/username> <password> (token pertama identifier,
      // sisanya password utuh termasuk spasi). Password tidak disimpan.
      if (sub === 'login') {
         if (isGroupChat)
            return m.reply('🔒 Login Duolingo hanya bisa di chat pribadi, demi keamanan cookie/passwordnya. Jangan pernah mengirimnya di grup.')
         if (!user || typeof user !== 'object')
            return m.reply('❌ Data pengguna tidak tersedia.')
         if (!rest)
            return m.reply(`👉🏻 *Contoh cookie*: ${prefix}duolingo login jwt_token=...; logged_in=...\n👉🏻 *Contoh password*: ${prefix}duolingo login email@contoh.com passwordkamu\n\nCara ambil cookie:\n1. Buka duolingo.com di browser (sudah login)\n2. DevTools → Application → Cookies → duolingo.com\n3. Salin semua cookie sebagai nama=nilai; nama2=nilai2`)
         if (rest.length > MAX_COOKIE_CHARS)
            return m.reply('❌ Input login terlalu panjang.')
         try { api.assertDuolingoSessionSecret() } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
         const looksLikeCookie = /jwt_token\s*=/.test(rest) || rest.includes(';') ||
            /^cookie\s*:/i.test(rest) || /^Bearer\s+\S+$/i.test(rest) ||
            /^[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}$/.test(rest)
         await react('🕒')
         try {
            let cookie, verified
            if (looksLikeCookie) {
               // Normalisasi DULU (buang pasangan rusak seperti g_state
               // ber-spasi), baru verifikasi + simpan bentuk yang sama —
               // login yang berhasil tidak boleh gagal saat dashboard.
               cookie = api.validateDuolingoCookie(rest)
               verified = await api.verifyDuolingoCookie(cookie)
               if (!verified.valid) {
                  await react('❌')
                  return m.reply(`❌ Cookie tidak valid: ${verified.reason}\n\n💡 Cara perbaiki:\n1. Pastikan login di duolingo.com di browser\n2. DevTools → Application → Cookies → duolingo.com\n3. Salin semua cookie (harus ada jwt_token)\n4. Coba lagi: ${prefix}duolingo login <cookie_baru>`)
               }
            } else {
               const space = rest.search(/\s/)
               const identifier = space === -1 ? rest : rest.slice(0, space)
               const password = space === -1 ? '' : rest.slice(space).trim()
               if (!password) {
                  await react('❌')
                  return m.reply(`❌ Format login belum lengkap.\n👉🏻 Cookie: ${prefix}duolingo login <cookie>\n👉🏻 Password: ${prefix}duolingo login <email/username> <password>`)
               }
               const loggedIn = await api.loginDuolingoWithPassword(identifier, password)
               cookie = loggedIn.cookie
               verified = loggedIn
            }
            api.setDuolingoSession(user, m.sender, cookie)
            delete user.duolingoAuth
            user.duolingoUsername = verified.username
            requestWrite()
            await react('✅')
            return sendButtons(
               `✅ Login Duolingo berhasil!\nAkun: ${verified.username}\nSesi disimpan terenkripsi untuk akunmu. Hapus pesan login tadi ya.\n\n${formatDuolingoProfile(verified.profile, prefix)}`,
               menuButtons())
         } catch (error) {
            await react('❌')
            if (error instanceof DuolingoSessionError || error instanceof DuolingoError)
               return m.reply(`❌ ${error.message}`)
            reportError('Plugin tools/duolingo login', error)
            return m.reply('❌ Login Duolingo gagal. Coba lagi nanti.')
         }
      }

      // ---------- LOGOUT ----------
      if (sub === 'logout') {
         if (isGroupChat)
            return m.reply('🔒 Logout hanya bisa di chat pribadi.')
         const removed = api.clearDuolingoSession(user)
         const hadLegacy = typeof user?.duolingoAuth === 'string'
         if (hadLegacy) delete user.duolingoAuth
         if (!removed && !hadLegacy)
            return m.reply('❌ Belum ada sesi Duolingo yang tersimpan.')
         user.duolingoUsername = null
         requestWrite()
         await react('✅')
         return m.reply('✅ Sesi Duolingo dihapus.')
      }

      // ---------- STATUS ----------
      if (sub === 'status' || sub === 'akun') {
         const status = api.duolingoSessionStatus(user)
         if (!status.loggedIn && !loggedIn())
            return m.reply(`❌ Belum login ke Duolingo. Login dulu di chat pribadi:\n${prefix}duolingo login <cookie>\natau ${prefix}duolingo login <email/username> <password>`)
         const since = status.since
            ? `\nSejak: ${new Date(status.since).toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta' })}`
            : ''
         return sendButtons(
            `✅ Sudah login ke Duolingo.${user?.duolingoUsername ? `\nAkun: ${user.duolingoUsername}` : ''}${since}\nSesi tersimpan terenkripsi.`,
            menuButtons())
      }

      // ---------- DASHBOARD / PROGRESS ----------
      if (sub === '' || sub === 'dashboard' || sub === 'progress') {
         if (sub === '' && !loggedIn())
            return sendButtons(helpText(prefix), menuButtons())
         const title = sub === 'progress' ? '📊 *Progress Duolingo*' : '🦉 *Dashboard Duolingo*'
         return withData(sub === 'progress' ? 'progress' : 'dashboard', async cookie => {
            const profile = await api.getDuolingoProfile(cookie)
            if (profile.username) user.duolingoUsername = profile.username
            return { send: () => sendButtons(formatDuolingoProfile(profile, prefix, title), menuButtons()) }
         })
      }

      // ---------- COURSES ----------
      if (sub === 'courses' || sub === 'kursus' || sub === 'course')
         return withData('courses', async cookie => {
            const profile = await api.getDuolingoProfile(cookie)
            if (!profile.courses.length)
               return { unavailable: formatDuolingoCourses(profile) }
            return { send: () => sendButtons(formatDuolingoCourses(profile), menuButtons()) }
         })

      // ---------- ACHIEVEMENTS ----------
      if (sub === 'achievements' || sub === 'achievement' || sub === 'prestasi')
         return withData('achievements', async cookie => {
            const list = await api.getDuolingoAchievements(cookie)
            if (!list.length)
               return { unavailable: formatDuolingoAchievements(list) }
            return { send: () => sendButtons(formatDuolingoAchievements(list), menuButtons()) }
         })

      // ---------- LEADERBOARD ----------
      if (sub === 'leaderboard' || sub === 'peringkat')
         return withData('leaderboard', async cookie => {
            const board = await api.getDuolingoLeaderboard(cookie)
            if (!board.available)
               return { unavailable: `🏆 *Duolingo Leaderboard*\n\n${board.message}` }
            const lines = ['🏆 *Duolingo Leaderboard*', '',
               ...board.entries.slice(0, 10).map((entry, i) =>
                  `${i + 1}. ${truncate(entry.name, 40)} — XP ${show(entry.xp)}`)]
            return { send: () => sendButtons(lines.join('\n'), menuButtons()) }
         })

      // ---------- STORIES ----------
      if (sub === 'stories' || sub === 'story' || sub === 'cerita')
         return withData('stories', async cookie => {
            const result = await api.getDuolingoStories(cookie)
            if (!result.available)
               return { unavailable: `📖 *Duolingo Stories*\n\n${result.message}` }
            const lines = ['📖 *Duolingo Stories*', '',
               ...result.stories.slice(0, 10).map((story, i) =>
                  `${i + 1}. ${truncate(story.title, 60)} (${languageName(story.language)})`)]
            return { send: () => sendButtons(lines.join('\n'), menuButtons()) }
         })

      return m.reply(`❌ Perintah tidak dikenal: ${truncate(sub, 40)}\nKetik ${prefix}duolingo help untuk daftar perintah.`)
   }

   return {
      command: ['duolingo'],
      hidden: ['duo'],
      category: 'tools',
      limit: false, // manual: ambil data 1, menu/login/status gratis
      run
   }
}

export default createDuolingoPlugin()
