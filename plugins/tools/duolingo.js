// plugins/tools/duolingo.js — .duolingo: dashboard/progress/courses/
// achievements + learn interaktif Duolingo memakai sesi pengguna sendiri
// (terenkripsi per pengguna, lib/duolingo-session.js; pola busuu). Login
// hanya di chat pribadi, dua cara: cookie browser atau email/username +
// password (password tidak disimpan/di-echo; sesi hasil login yang
// disimpan). Sesi plaintext lama (user.duolingoAuth dari versi
// sebelumnya) dimigrasi ke record terenkripsi saat pertama dipakai lalu
// dihapus.
//
// `.duolingo learn` default menargetkan lesson path terbaru: node
// aktif dari currentCourse.pathSectioned (bukti live 2026-12-28)
// kursus aktif akun, sesi LESSON/LEVEL_REVIEW/LEXEME_PRACTICE/
// UNIT_REVIEW sesuai tipe node; node story/chest/dll. diarahkan
// jujur ke aplikasi + tawaran mode practice. `.duolingo learn
// practice` = GLOBAL_PRACTICE eksplisit (latihan pengulangan).
// Kursus pilihan non-aktif tidak punya pathSectioned, jadi learn
// untuknya memakai practice berlabel jujur (atau ganti kursus aktif
// di aplikasi untuk lesson terbaru). Soal dikirim satu-satu sebagai
// tombol/teks WhatsApp, jawaban pengguna dinilai lalu disubmit agar
// XP naik; sesudah submit node aktif + totalXp diambil ulang untuk
// verifikasi laporan. Soal salah diulang sekali di akhir, tipe tak
// didukung dilewati jujur. State learn di record pengguna
// (user.duolingoLearn, kedaluwarsa 30 menit) tahan restart bot.
//
// `.duolingo auto [1-3]`: AI menyelesaikan sesi untuk kejar streak.
// Solver berlapis: jawaban pasti payload dulu, baru AI gateway bot
// (lib/ai-gateway.js; bukan sesi .chatgpt cookie pengguna lain).
// Berjalan di latar belakang (antrean per-chat tetap bebas) agar
// ketik batal bisa menghentikan sebelum submit; progres satu pesan
// diedit, limit 1 per sesi refund bila gagal/batal. Antar jawaban ada
// delay acak 3-7 detik (manusiawi); soal dengarkan tanpa transkrip
// dilewati seperti tombol "tidak bisa mendengar sekarang", bukan
// menghentikan sesi.
//
// Limit manual (limit: false): ambil data/learn 1 limit, refund bila
// gagal mulai, data tidak tersedia, atau submit gagal total;
// menu/help/login/status/logout/kursus-pilih gratis. Partner/owner bebas.
import {
   verifyDuolingoCookie, loginDuolingoWithPassword, getDuolingoProfile,
   getDuolingoLeaderboard, getDuolingoStories, getDuolingoAchievements,
   startDuolingoSession, startDuolingoPathSession, submitDuolingoSession,
   getDuolingoActivePathNode, formatDuolingoPathNodeLabel,
   duolingoPathNodeSupported,
   normalizeDuolingoChallenge, gradeDuolingoAnswer, isDuolingoMediaUrl,
   solveDuolingoChallengePayload, duolingoChallengeNeedsAudio,
   buildDuolingoAiPrompt, parseDuolingoAiAnswer, DUOLINGO_PRACTICE_LABEL,
   DuolingoError
} from '../../lib/scrapers/duolingo-v2.js'
import { askAiGateway, isAiGatewayConfigured } from '../../lib/ai-gateway.js'
import { fetchBuffer } from '../../lib/http.js'
import {
   setDuolingoSession, getDuolingoSession, clearDuolingoSession,
   duolingoSessionStatus, assertDuolingoSessionSecret, validateDuolingoCookie,
   DuolingoSessionError
} from '../../lib/duolingo-session.js'
import { reportError } from '../../lib/runtime.js'

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const MAX_COOKIE_CHARS = 16384
const LEARN_TTL_MS = 30 * 60 * 1000
// Delay manusiawi auto learn antar jawaban (acak 3-7 detik) agar
// prosesnya tidak selesai sekejap seperti bot; bisa diinjeksi di test.
const AUTO_DELAY_MIN_MS = 3000
const AUTO_DELAY_MAX_MS = 7000
const MEDIA_LIMIT = 8 * 1024 * 1024

const LANGUAGE_NAMES = {
   en: 'Inggris', es: 'Spanyol', fr: 'Prancis', de: 'Jerman', it: 'Italia',
   pt: 'Portugis', ru: 'Rusia', ja: 'Jepang', zh: 'Mandarin', ar: 'Arab',
   ko: 'Korea', tr: 'Turki', pl: 'Polandia', id: 'Indonesia', nl: 'Belanda',
   sv: 'Swedia', uk: 'Ukraina', hi: 'Hindi', vi: 'Vietnam', th: 'Thailand',
   tl: 'Tagalog', fil: 'Filipino'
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

export const formatDuolingoCourses = (profile, selected = null) => {
   const courses = Array.isArray(profile?.courses) ? profile.courses : []
   if (!courses.length)
      return '📚 *Courses Duolingo*\n\nDaftar course tidak dikembalikan API profil untuk akun ini. Dashboard/progress tetap bisa dilihat.'
   const isActive = course =>
      course.learningLanguage === profile.learningLanguage &&
      course.fromLanguage === profile.fromLanguage
   const isSelected = course => selected &&
      course.learningLanguage === selected.learningLanguage &&
      course.fromLanguage === selected.fromLanguage
   return [
      '📚 *Courses Duolingo*', '',
      ...courses.slice(0, 15).map((course, i) =>
         `${i + 1}. ${truncate(course.title || languageName(course.learningLanguage), 60)}` +
         `${course.fromLanguage ? ` (dari ${languageName(course.fromLanguage)})` : ''}` +
         ` — XP ${show(course.xp)}, crowns ${show(course.crowns)}` +
         `${isActive(course) ? ' ⭐ aktif di akun' : ''}` +
         `${isSelected(course) ? ' 🎯 dipilih untuk learn' : ''}`)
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
   `${prefix}duolingo learn — kerjakan lesson path terbaru yang belum selesai (jawabanmu disubmit, XP naik)`,
   `${prefix}duolingo learn practice — latihan pengulangan (materi bisa yang sudah selesai)`,
   `${prefix}duolingo auto [1-3] — AI menyelesaikan lesson path terbaru untuk kejar streak (maks 3 sesi)`,
   `${prefix}duolingo auto practice [1-3] — AI menyelesaikan latihan pengulangan`,
   `ℹ️ Default learn/auto = node aktif path kursus aktif akun; practice = ${DUOLINGO_PRACTICE_LABEL}.`,
   `${prefix}duolingo kursus — daftar kursus + pilih kursus learn (default kursus aktif akun)`,
   `${prefix}duolingo progress — progress & streak belajar`,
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
   'Ambil data/learn: limit 1; auto: limit 1 per sesi (refund bila gagal mulai/submit gagal). Menu/login/status gratis.',
   'Saat learn: ketuk tombol atau ketik jawaban/nomornya di chat ini; batal kapan saja dengan kata batal.'
].join('\n')

export const createDuolingoPlugin = (deps = {}) => {
   const api = {
      verifyDuolingoCookie, loginDuolingoWithPassword, getDuolingoProfile,
      getDuolingoLeaderboard, getDuolingoStories, getDuolingoAchievements,
      startDuolingoSession, startDuolingoPathSession, submitDuolingoSession,
      getDuolingoActivePathNode, formatDuolingoPathNodeLabel,
      duolingoPathNodeSupported,
      normalizeDuolingoChallenge, gradeDuolingoAnswer,
      solveDuolingoChallengePayload, duolingoChallengeNeedsAudio,
      buildDuolingoAiPrompt, parseDuolingoAiAnswer,
      // Auto learn memakai AI gateway bot (bukan sesi .chatgpt cookie).
      askAiGateway, isAiGatewayConfigured,
      autoAnswerDelayMs: () => AUTO_DELAY_MIN_MS +
         Math.floor(Math.random() * (AUTO_DELAY_MAX_MS - AUTO_DELAY_MIN_MS + 1)),
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      setDuolingoSession, getDuolingoSession, clearDuolingoSession,
      duolingoSessionStatus, assertDuolingoSessionSecret, validateDuolingoCookie,
      // Media soal hanya host Duolingo/CDN terverifikasi, bounded.
      fetchMedia: async url => {
         if (!isDuolingoMediaUrl(url)) throw new Error('Host media Duolingo tidak diizinkan')
         const { buffer } = await fetchBuffer(url, {
            maxBytes: MEDIA_LIMIT, timeoutMs: 30000,
            validateRedirect: next => {
               if (!isDuolingoMediaUrl(next.href))
                  throw new Error(`Redirect media ke host tak terduga (${next.hostname})`)
               return next
            }
         })
         return buffer
      },
      ...deps
   }
   const lastUse = new Map()
   // Auto learn berjalan di latar belakang: registry per chat+sender
   // agar perintah batal (antrean per-chat bebas) bisa menghentikannya
   // sebelum submit sesi yang sedang berjalan.
   const autoRuns = new Map()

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

      // header opsional {buffer, mimetype}: gambar soal menyatu dengan
      // tombol (pola busuu); gagal header -> media caption + tombol
      // terpisah, soal teks tidak hilang.
      const sendButtons = async (bodyText, buttons, header = null) => {
         if (typeof sock?.sendButton === 'function' && buttons?.length) {
            try {
               return await sock.sendButton(m.chat, {
                  text: bodyText, header: '🦉 Duolingo',
                  footer: 'Learn • Dashboard • Progress • Kursus',
                  buttons, fallbackText: bodyText, quoted: m,
                  ...(header ? {
                     image: header.buffer, mimetype: header.mimetype,
                     fallback: false
                  } : {})
               })
            } catch (error) {
               if (!header) { /* jatuh ke teks biasa */ }
               else {
                  reportError('duolingo-media-header', error)
                  try {
                     await sock.sendMedia(m.chat, header.buffer, bodyText, m, {
                        type: 'image', mimetype: header.mimetype,
                        fileName: 'duolingo-soal.jpg'
                     })
                     return sendButtons('👆 Soal di atas — ketuk tombol atau ketik jawabanmu di chat ini.', buttons)
                  } catch (mediaError) { reportError('duolingo-media-fallback', mediaError) }
               }
            }
         } else if (header && typeof sock?.sendMedia === 'function') {
            try {
               return await sock.sendMedia(m.chat, header.buffer, bodyText, m, {
                  type: 'image', mimetype: header.mimetype,
                  fileName: 'duolingo-soal.jpg'
               })
            } catch (error) { reportError('duolingo-media-fallback', error) }
         }
         return typeof sock?.sendText === 'function'
            ? sock.sendText(m.chat, bodyText, m) : m.reply(bodyText)
      }
      const menuButtons = () => [
         { type: 'reply', displayText: '▶️ Learn', id: `${prefix}duolingo learn` },
         { type: 'reply', displayText: '🤖 Auto Learn', id: `${prefix}duolingo auto` },
         { type: 'reply', displayText: '📊 Progress', id: `${prefix}duolingo progress` },
         { type: 'reply', displayText: '📚 Kursus', id: `${prefix}duolingo kursus` },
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

      const reserveLimit = (amount = LIMIT_COST) => {
         if (ctx.isOwner || ctx.isPartner) return { ok: true, refund: () => {} }
         if (!user || !(Number(user.limit) >= amount)) return { ok: false, refund: () => {} }
         user.limit -= amount
         const resetDate = user.limitResetDate
         requestWrite()
         let refunded = 0
         return {
            ok: true,
            // refund(n): kembalikan n limit (auto per sesi), maks total
            // yang direservasi; tanpa argumen = semua.
            refund: (n = amount) => {
               const give = Math.min(Math.max(0, n), amount - refunded)
               if (!give) return
               refunded += give
               if (user.limitResetDate === resetDate) {
                  user.limit += give
                  requestWrite()
               }
            }
         }
      }

      // Ambil data berbayar limit: cooldown, reservasi, refund bila
      // gagal/tidak tersedia, pesan error jujur tanpa cookie.
      const withData = async (feature, work, { free = false } = {}) => {
         let cookie
         try { cookie = storedCookie() } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
         if (!cookie)
            return m.reply(`❌ Belum login ke Duolingo. Login dulu di chat pribadi:\n${prefix}duolingo login <cookie>\natau ${prefix}duolingo login <email/username> <password>\nKetik ${prefix}duolingo help untuk caranya.`)
         const now = Date.now()
         if (!free && now - (lastUse.get(m.sender) || 0) < COOLDOWN_MS)
            return m.reply('⏳ Tunggu sebentar sebelum mengambil data Duolingo lagi.')
         if (!free) lastUse.set(m.sender, now)
         const reservation = free ? { ok: true, refund: () => {} } : reserveLimit()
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

      // ---------- LEARN ----------
      const learnState = () => {
         const state = user?.duolingoLearn
         if (!state || state.chatJid !== m.chat) return null
         if (!state.expiresAt || state.expiresAt < Date.now()) {
            delete user.duolingoLearn; requestWrite()
            return null
         }
         return state
      }
      const saveLearn = state => { user.duolingoLearn = state; requestWrite() }
      const clearLearn = () => {
         if (user?.duolingoLearn) { delete user.duolingoLearn; requestWrite() }
      }
      const refundLearn = state => {
         if (!state?.limitReserved || state.limitRefunded) return
         state.limitRefunded = true
         if (user && user.limitResetDate === state.limitResetDate) {
            user.limit += LIMIT_COST
            requestWrite()
         }
      }
      const challengesOf = state => state.session.challenges
         .map((raw, i) => api.normalizeDuolingoChallenge(raw, i))

      const imageMimetype = buffer => {
         if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null
         if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg'
         if (buffer.toString('ascii', 1, 4) === 'PNG') return 'image/png'
         if (buffer.toString('ascii', 0, 4) === 'RIFF' &&
            buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
         if (buffer.toString('ascii', 0, 3) === 'GIF') return 'image/gif'
         return null
      }
      const isAudioBuffer = buffer => Buffer.isBuffer(buffer) && buffer.length > 12 && (
         buffer.toString('ascii', 0, 3) === 'ID3' ||
         (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) ||
         buffer.toString('ascii', 0, 4) === 'OggS' ||
         buffer.toString('ascii', 0, 4) === 'RIFF' ||
         buffer.toString('ascii', 4, 8) === 'ftyp')

      // Audio soal -> voice note terpisah; gambar soal -> header tombol.
      // Kegagalan media tidak menggagalkan soal teksnya.
      const prepareMedia = async challenge => {
         let header = null
         let note = ''
         if (challenge.audioUrl) {
            try {
               const buffer = await api.fetchMedia(challenge.audioUrl)
               if (!isAudioBuffer(buffer)) throw new Error('Buffer audio Duolingo tidak dikenali')
               await sock.sendMedia(m.chat, buffer, '', m, { ptt: true })
            } catch (error) {
               reportError('duolingo-audio', error)
               note += '\n⚠️ Audio soal tidak bisa dimuat; soal tetap bisa dikerjakan dari teksnya.'
            }
         }
         if (challenge.imageUrl) {
            try {
               const buffer = await api.fetchMedia(challenge.imageUrl)
               const mimetype = imageMimetype(buffer)
               if (!mimetype) throw new Error('Buffer gambar Duolingo tidak dikenali')
               header = { buffer, mimetype }
            } catch (error) {
               reportError('duolingo-image', error)
               note += '\n⚠️ Gambar soal tidak bisa dimuat; soal tetap bisa dikerjakan dari teksnya.'
            }
         }
         return { header, note }
      }

      // Verifikasi sesudah submit lesson path: ambil ulang node aktif
      // + totalXp, bandingkan dengan sebelum. Laporan hanya mengklaim
      // yang terbukti angka/node-nya; gagal verifikasi disebut jujur.
      const verifyAfterSubmit = async (cookie, beforeNode, beforeTotalXp) => {
         if (!beforeNode) return null
         try {
            const after = await api.getDuolingoActivePathNode(cookie)
            const node = after?.node
            const xpDelta = after?.totalXp != null && beforeTotalXp != null
               ? after.totalXp - beforeTotalXp : null
            const advanced = !node || node.id !== beforeNode.id ||
               (node.finishedSessions ?? 0) > (beforeNode.finishedSessions ?? 0)
            const parts = []
            if (xpDelta != null)
               parts.push(xpDelta > 0
                  ? `total XP akun naik +${xpDelta} (sekarang ${after.totalXp})`
                  : `total XP akun belum berubah (${after.totalXp})`)
            parts.push(advanced
               ? node
                  ? `node aktif maju ke ${api.formatDuolingoPathNodeLabel(node)}`
                  : 'node aktif selesai (tidak ada node aktif berikutnya terbaca)'
               : `node aktif masih ${api.formatDuolingoPathNodeLabel(node)}`)
            return `🔎 Verifikasi server: ${parts.join('; ')}.`
         } catch (error) {
            reportError('duolingo-verify-after-submit', error)
            return '🔎 Verifikasi node/XP sesudah submit gagal diambil; cek dashboard untuk memastikan.'
         }
      }

      const finishLearn = async state => {
         state.finished = true
         saveLearn(state)
         let cookie
         try { cookie = storedCookie() } catch { cookie = null }
         const graded = state.graded
         const score = graded ? Math.round((state.correct / graded) * 100) : 100
         const summary = [
            '🎉 *Lesson selesai!*',
            `🦉 ${state.courseTitle || languageName(state.learningLanguage)}` +
               `${state.pathLabel ? ` • ${state.pathLabel}` : ''}`,
            `✅ Benar ${state.correct}/${graded} (${score}%)` +
               `${state.wrong ? ` • salah ${state.wrong}` : ''}` +
               `${state.skipped ? ` • dilewati ${state.skipped}` : ''}`
         ]
         if (!cookie) {
            refundLearn(state)
            clearLearn()
            return m.reply([...summary,
               '⚠️ Sesi Duolingo tidak tersedia, jadi hasil lesson tidak bisa disubmit dan XP tidak naik. Limit dikembalikan.'].join('\n'))
         }
         try {
            const result = await api.submitDuolingoSession(cookie, state.session, {
               answers: state.answers,
               startedAt: state.startedAt,
               endedAt: Date.now(),
               pathNode: state.pathNode || null
            })
            const verification = await verifyAfterSubmit(cookie,
               state.pathNode || null, state.beforeTotalXp ?? null)
            clearLearn()
            await react('✅')
            return sendButtons([...summary,
               result.xpGained != null
                  ? `⭐ XP naik +${result.xpGained} dari Duolingo.`
                  : '⭐ Submit diterima Duolingo; jumlah XP tidak dilaporkan server, cek dashboard.',
               ...(result.heartsLeft != null ? [`❤️ Hearts tersisa menurut server: ${result.heartsLeft}`] : []),
               ...(verification ? [verification] : []),
               '',
               `Lanjut lesson berikutnya: ${prefix}duolingo learn`
            ].join('\n'), [
               { type: 'reply', displayText: '▶️ Learn Lagi', id: `${prefix}duolingo learn` },
               { type: 'reply', displayText: '📊 Progress', id: `${prefix}duolingo progress` }
            ])
         } catch (error) {
            // Submit gagal total: refund, state disimpan untuk coba lagi.
            refundLearn(state)
            saveLearn(state)
            await react('❌')
            const reason = error instanceof DuolingoError
               ? error.message : 'Submit ke Duolingo gagal.'
            return sendButtons([...summary,
               `⚠️ ${reason}`,
               'XP belum naik dari lesson ini. Limit dikembalikan.',
               `Coba submit lagi: ${prefix}duolingo submit • Batal: ${prefix}duolingo batal`
            ].join('\n'), [
               { type: 'reply', displayText: '🔁 Submit Lagi', id: `${prefix}duolingo submit` },
               { type: 'reply', displayText: '🛑 Batal', id: `${prefix}duolingo batal` }
            ])
         }
      }

      const sendQuestion = async (state, prefixNote = '') => {
         const challenges = challengesOf(state)
         const skippedTypes = []
         while (state.pos < state.queue.length &&
            challenges[state.queue[state.pos]].kind === 'unsupported') {
            skippedTypes.push(challenges[state.queue[state.pos]].type)
            state.skipped += 1
            state.pos += 1
         }
         if (state.pos >= state.queue.length) return finishLearn(state)
         saveLearn(state)
         const challenge = challenges[state.queue[state.pos]]
         const supportedTotal = challenges.filter(item => item.kind !== 'unsupported').length
         const shown = Math.min(state.answered + 1, supportedTotal + state.retried)
         const heading = `🦉 *Lesson ${state.courseTitle || languageName(state.learningLanguage)}* ` +
            `(soal ${shown}/${supportedTotal}${state.retried ? ` +${state.retried} ulangan` : ''})`
         const skipNote = skippedTypes.length
            ? `\n⏭️ ${skippedTypes.length} soal tipe ${[...new Set(skippedTypes)].join(', ')} dilewati (tidak didukung di chat).`
            : ''
         const { header, note } = await prepareMedia(challenge)
         const view = `${prefixNote}${heading}\n\n${challenge.prompt}${skipNote}${note}`
         if (challenge.kind === 'choice') {
            const lines = challenge.options.map((option, i) => `${i + 1}. ${option.text}`)
            const buttons = challenge.options.slice(0, 9).map((option, i) => ({
               type: 'reply',
               displayText: truncate(`${i + 1}. ${option.text}`, 24),
               id: `${prefix}duolingo jawab ${i + 1}`
            }))
            buttons.push(
               { type: 'reply', displayText: '⏭️ Lewati', id: `${prefix}duolingo jawab skip` },
               { type: 'reply', displayText: '🛑 Batal', id: `${prefix}duolingo batal` })
            return sendButtons(
               `${view}\n\n${lines.join('\n')}\n\nKetuk tombol atau ketik nomor/jawabannya.`,
               buttons, header)
         }
         if (challenge.kind === 'match') {
            const pairs = challenge.pairs
            const rightShown = pairs.map((_, i) => pairs[(i + 1) % pairs.length].right)
            const left = pairs.map((pair, i) => `${i + 1}. ${pair.left}`)
            const right = rightShown.map((word, i) =>
               `${String.fromCharCode(97 + i)}. ${word}`)
            return sendButtons(
               `${view}\n\nKiri:\n${left.join('\n')}\n\nKanan:\n${right.join('\n')}\n\n` +
               'Ketik pasangannya, mis. 1=a, 2=b — atau langsung: ' +
               `${pairs[0].left} = ${pairs[0].right}`,
               [
                  { type: 'reply', displayText: '⏭️ Lewati', id: `${prefix}duolingo jawab skip` },
                  { type: 'reply', displayText: '🛑 Batal', id: `${prefix}duolingo batal` }
               ], header)
         }
         const bank = challenge.bank?.length
            ? `\n\n🧩 Bank kata: ${challenge.bank.join(' • ')}` : ''
         return sendButtons(
            `${view}${bank}\n\nKetik jawabanmu di chat ini.`,
            [
               { type: 'reply', displayText: '⏭️ Lewati', id: `${prefix}duolingo jawab skip` },
               { type: 'reply', displayText: '🛑 Batal', id: `${prefix}duolingo batal` }
            ], header)
      }

      const answerLearn = async rawAnswer => {
         const state = learnState()
         if (!state) return m.reply(`Tidak ada sesi learn aktif. Mulai dengan ${prefix}duolingo learn`)
         if (state.finished)
            return m.reply(`Lesson sudah selesai, tinggal submit: ${prefix}duolingo submit (atau ${prefix}duolingo batal)`)
         const challenges = challengesOf(state)
         const challenge = challenges[state.queue[state.pos]]
         if (!challenge) return finishLearn(state)
         const input = String(rawAnswer ?? '').trim()
         const isSkip = /^(skip|lewati|pass)$/i.test(input)
         const graded = isSkip
            ? { recognized: true, correct: false, pickedIndex: null, answerText: '' }
            : api.gradeDuolingoAnswer(challenge, input)
         if (!graded.recognized)
            return m.reply(challenge.kind === 'choice'
               ? `Jawaban tidak dikenali. Ketik nomor 1-${challenge.options.length}, ketuk tombolnya, atau ketik skip.`
               : challenge.kind === 'match'
                  ? 'Ketik semua pasangannya, mis. 1=a, 2=b (atau kiri = kanan per baris), atau ketik skip.'
                  : 'Ketik jawabanmu dulu ya (atau skip untuk melewati).')
         const firstAttempt = !state.answers[challenge.index]
         if (firstAttempt) {
            state.answers[challenge.index] = {
               correct: graded.correct,
               answerText: graded.answerText,
               skipped: isSkip
            }
            state.graded += 1
            if (graded.correct) state.correct += 1
            else state.wrong += 1
            if (isSkip) state.skipped += 1
         }
         state.answered += 1
         state.pos += 1
         // Soal salah/skip diulang sekali di akhir, seperti lesson asli.
         let feedback
         if (graded.correct) feedback = '✅ Benar!\n\n'
         else {
            feedback = `❌ Kurang tepat. Jawaban benar: *${challenge.correctText}*\n\n`
            if (firstAttempt && !state.retriedIndexes.includes(challenge.index)) {
               state.retriedIndexes.push(challenge.index)
               state.queue.push(challenge.index)
               state.retried += 1
               feedback = `❌ Kurang tepat. Jawaban benar: *${challenge.correctText}*\nSoal ini diulang sekali di akhir lesson.\n\n`
            }
         }
         state.expiresAt = Date.now() + LEARN_TTL_MS
         saveLearn(state)
         return sendQuestion(state, feedback)
      }

      // Kursus learn/auto: default kursus aktif akun; pilihan tersimpan
      // (.duolingo kursus) atau kode eksplisit hanya dipakai bila kursus
      // itu ada di akun. Kursus aktif akun tidak pernah diubah.
      const resolveCourse = (profile, courseCode = '') => {
         let course = null
         if (courseCode) {
            course = profile.courses.find(item =>
               item.learningLanguage === courseCode.toLowerCase()) || null
            if (!course) return { error: 'not-found' }
         } else if (user.duolingoCourse) {
            course = profile.courses.find(item =>
               item.learningLanguage === user.duolingoCourse.learningLanguage &&
               item.fromLanguage === user.duolingoCourse.fromLanguage) || null
         }
         const learningLanguage = course?.learningLanguage || profile.learningLanguage
         const fromLanguage = course?.fromLanguage || profile.fromLanguage
         if (!learningLanguage || !fromLanguage) return { error: 'unreadable' }
         return {
            course, learningLanguage, fromLanguage,
            courseTitle: course?.title || languageName(learningLanguage),
            nonActive: learningLanguage !== profile.learningLanguage ||
               fromLanguage !== profile.fromLanguage,
            explicit: Boolean(courseCode)
         }
      }

      const startLearn = async (courseCode, practiceMode = false) => {
         let cookie
         try { cookie = storedCookie() } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
         if (!cookie)
            return m.reply(`❌ Belum login ke Duolingo. Login dulu di chat pribadi:\n${prefix}duolingo login <cookie>\natau ${prefix}duolingo login <email/username> <password>`)
         const existing = learnState()
         if (existing && !existing.finished)
            return sendQuestion(existing, '▶️ Melanjutkan lesson yang sedang berjalan.\n\n')
         if (existing?.finished) return finishLearn(existing)
         const reservation = reserveLimit()
         if (!reservation.ok)
            return m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}) untuk learn. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
         await react('🕒')
         try {
            const profile = await api.getDuolingoProfile(cookie)
            if (profile.username) user.duolingoUsername = profile.username
            const resolved = resolveCourse(profile, courseCode)
            if (resolved.error === 'not-found') {
               reservation.refund()
               return m.reply(`❌ Kursus bahasa "${truncate(courseCode, 20)}" tidak ada di akunmu. Lihat daftarnya: ${prefix}duolingo kursus\nLimit tidak terpotong.`)
            }
            if (resolved.error) {
               reservation.refund()
               return m.reply('❌ Kursus aktif akunmu tidak terbaca dari profil Duolingo. Buka aplikasi Duolingo sekali, lalu coba lagi.\nLimit tidak terpotong.')
            }
            const { course, learningLanguage, fromLanguage } = resolved
            // Default = lesson path terbaru node aktif (hanya kursus
            // aktif yang punya pathSectioned). Mode practice eksplisit
            // atau kursus pilihan non-aktif = GLOBAL_PRACTICE berlabel
            // latihan pengulangan, dijelaskan di pesan mulai.
            let session, pathNode = null, beforeTotalXp = null, pathLabel = null
            const usePath = !practiceMode && !(resolved.nonActive && resolved.explicit)
            if (usePath) {
               const active = await api.getDuolingoActivePathNode(cookie)
               pathNode = active?.node || null
               beforeTotalXp = active?.totalXp ?? null
               if (!pathNode) {
                  reservation.refund()
                  return sendButtons(
                     'ℹ️ Tidak ada node aktif terbaca di path kursus aktifmu (mungkin path selesai). ' +
                     `Kerjakan latihan pengulangan: ${prefix}duolingo learn practice
Limit tidak terpotong.`,
                     [{ type: 'reply', displayText: '🔁 Learn Practice', id: `${prefix}duolingo learn practice` }])
               }
               if (!api.duolingoPathNodeSupported(pathNode)) {
                  reservation.refund()
                  return sendButtons(
                     `ℹ️ Node aktif berikutnya adalah *${api.formatDuolingoPathNodeLabel(pathNode)}* ` +
                     `(tipe ${pathNode.type || 'tidak dikenal'}), yang tidak bisa dikerjakan lewat bot. ` +
                     'Selesaikan node ini di aplikasi Duolingo, lalu learn di sini lanjut ke lesson berikutnya. ' +
                     `Atau kerjakan latihan pengulangan sekarang: ${prefix}duolingo learn practice
Limit tidak terpotong.`,
                     [{ type: 'reply', displayText: '🔁 Learn Practice', id: `${prefix}duolingo learn practice` }])
               }
               pathLabel = api.formatDuolingoPathNodeLabel(pathNode)
               // Pasangan bahasa node = currentCourse pemilik path,
               // bukan profil/pilihan lama (bisa beda kursus: live
               // 2026-12-29 aktif en/id, pilihan lama en/tl -> 400
               // semua varian). Pilihan lama yang tak cocok diabaikan.
               const pair = active.course?.learningLanguage && active.course?.fromLanguage
                  ? active.course : { fromLanguage, learningLanguage }
               const started = await api.startDuolingoPathSession(cookie, pathNode, pair)
               session = started.session
               if (started.fallbackPractice) {
                  pathLabel += ' — sesi path ditolak server, ini latihan pengulangan (node tidak maju)'
                  pathNode = null
               } else if (pathNode.type === 'practice')
                  pathLabel += ` (node practice, sesi ${started.requestType})`
            } else {
               session = await api.startDuolingoSession(cookie,
                  { fromLanguage, learningLanguage })
            }
            const state = {
               chatJid: m.chat,
               session,
               learningLanguage, fromLanguage,
               courseTitle: course?.title || languageName(learningLanguage),
               pathNode, beforeTotalXp, pathLabel,
               mode: pathNode ? 'path' : 'practice',
               queue: session.challenges.map((_, i) => i),
               pos: 0, answered: 0, graded: 0, correct: 0, wrong: 0,
               skipped: 0, retried: 0, retriedIndexes: [],
               answers: [], finished: false,
               limitReserved: !(ctx.isOwner || ctx.isPartner),
               limitRefunded: false,
               limitResetDate: user.limitResetDate,
               startedAt: Date.now(),
               expiresAt: Date.now() + LEARN_TTL_MS
            }
            if (!challengesOf(state).some(item => item.kind !== 'unsupported')) {
               reservation.refund()
               return m.reply('❌ Sesi lesson dari Duolingo tidak memuat soal yang bisa dikerjakan di chat. Coba lagi nanti.\nLimit tidak terpotong.')
            }
            saveLearn(state)
            await react('✅')
            return sendQuestion(state,
               `🦉 *Lesson ${state.courseTitle}* dimulai.\n` +
               (pathNode
                  ? `🎯 Lesson path terbaru: *${pathLabel}*\n`
                  : `ℹ️ Ini ${DUOLINGO_PRACTICE_LABEL}.\n` +
                    (resolved.nonActive && !practiceMode
                       ? 'ℹ️ Kursus pilihanmu bukan kursus aktif akun, jadi node path terbarunya tidak terbaca; ' +
                         'sesi ini latihan pengulangan untuk bahasa itu. Untuk lesson terbaru kursus itu, ' +
                         'jadikan kursus aktif di aplikasi Duolingo dulu.\n'
                       : '')) +
               'Jawabanmu dinilai di sini lalu disubmit ke Duolingo agar XP naik. ' +
               `Batal kapan saja: ${prefix}duolingo batal\n\n`)
         } catch (error) {
            reservation.refund()
            await react('❌')
            if (error instanceof DuolingoError || error instanceof DuolingoSessionError)
               return m.reply(`❌ ${error.message}\nLimit tidak terpotong.`)
            reportError('Plugin tools/duolingo learn', error)
            return m.reply('❌ Gagal memulai lesson Duolingo. Coba lagi nanti.\nLimit tidak terpotong.')
         }
      }

      // ---------- AUTO LEARN ----------
      // AI menyelesaikan 1-3 sesi untuk kejar streak. Berjalan di latar
      // belakang agar antrean per-chat bebas dan ketik batal bisa
      // menghentikan sebelum submit sesi yang sedang berjalan.
      // Solver: jawaban pasti payload dulu; bila tidak ada, AI gateway
      // bot (bukan sesi .chatgpt cookie). Gateway mati/gagal/format
      // jawaban AI tidak valid = berhenti jujur + refund sesi sisa.
      const autoKey = () => `${m.chat}:${m.sender}`
      const startAuto = async rawArgs => {
         const tokens = String(rawArgs ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
         const practiceMode = tokens.includes('practice') || tokens.includes('latihan')
         const countText = tokens.find(token => /^\d+$/.test(token)) || ''
         const total = countText === '' ? 1 : Number(countText)
         if (!Number.isInteger(total) || total < 1 || total > 3 ||
            tokens.some(token => !/^\d+$/.test(token) && token !== 'practice' && token !== 'latihan'))
            return m.reply(`❌ Jumlah sesi auto harus 1-3. Contoh: ${prefix}duolingo auto 2 (lesson terbaru) atau ${prefix}duolingo auto practice 2 (latihan pengulangan)`)
         let cookie
         try { cookie = storedCookie() } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
         if (!cookie)
            return m.reply(`❌ Belum login ke Duolingo. Login dulu di chat pribadi:\n${prefix}duolingo login <cookie>\natau ${prefix}duolingo login <email/username> <password>`)
         if (autoRuns.has(autoKey()) || user?.duolingoAuto?.active)
            return m.reply(`🤖 Auto learn sedang berjalan. Batalkan dulu dengan ketik batal atau ${prefix}duolingo batal`)
         const existing = learnState()
         if (existing && !existing.finished)
            return m.reply(`▶️ Masih ada sesi learn manual berjalan. Selesaikan atau batalkan dulu (${prefix}duolingo batal), baru auto.`)
         const now = Date.now()
         if (now - (lastUse.get(m.sender) || 0) < COOLDOWN_MS)
            return m.reply('⏳ Tunggu sebentar sebelum auto learn lagi.')
         lastUse.set(m.sender, now)
         const reservation = reserveLimit(total * LIMIT_COST)
         if (!reservation.ok)
            return m.reply(`⚠️ Limit tidak cukup (perlu ${total * LIMIT_COST} untuk ${total} sesi auto). Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
         const runState = { cancelled: false }
         autoRuns.set(autoKey(), runState)
         user.duolingoAuto = {
            chatJid: m.chat, active: true, cancelled: false,
            total, done: 0, startedAt: now, expiresAt: now + LEARN_TTL_MS
         }
         requestWrite()
         await react('🤖')

         // Satu pesan progres yang diedit di tempat (pola capcut/amrender);
         // edit tidak tersedia/gagal -> pesan akhir baru.
         let progressKey = null, progressBroken = false, lastProgress = ''
         const sendProgress = async (text, { final = false } = {}) => {
            if (text === lastProgress) return
            lastProgress = text
            if (progressKey && !progressBroken &&
               typeof sock?.sendMessage === 'function') {
               try {
                  await sock.sendMessage(m.chat, { text, edit: progressKey })
                  return
               } catch (error) {
                  progressBroken = true
                  reportError('duolingo-auto-progress', error)
                  if (!final) return
               }
            }
            if (progressKey && !final) return
            try {
               const sent = typeof sock?.sendText === 'function'
                  ? await sock.sendText(m.chat, text, m) : await m.reply(text)
               progressKey = sent?.key || progressKey
            } catch (error) { reportError('duolingo-auto-progress', error) }
         }

         const task = (async () => {
            let done = 0, xpTotal = 0, xpUnknown = 0, listeningSkippedTotal = 0
            let finalModeLabel = practiceMode
               ? DUOLINGO_PRACTICE_LABEL
               : 'lesson path terbaru yang belum selesai'
            const summaries = []
            let stopReason = null
            try {
               const profile = await api.getDuolingoProfile(cookie)
               if (profile.username) user.duolingoUsername = profile.username
               const resolved = resolveCourse(profile)
               if (resolved.error)
                  throw new DuolingoError('API_ERROR',
                     'Kursus aktif akunmu tidak terbaca dari profil Duolingo. Buka aplikasi Duolingo sekali, lalu coba lagi.')
               const { learningLanguage, fromLanguage, courseTitle } = resolved
               // Default = lesson path terbaru node aktif tiap sesi
               // (node diambil ulang per sesi agar sesi berikutnya
               // lanjut ke node sesudahnya). Practice eksplisit atau
               // kursus non-aktif = GLOBAL_PRACTICE berlabel jujur.
               const usePath = !practiceMode
               if (!usePath) finalModeLabel = DUOLINGO_PRACTICE_LABEL
               let modeLabel = usePath
                  ? 'lesson path terbaru yang belum selesai'
                  : DUOLINGO_PRACTICE_LABEL
               await sendProgress(
                  `🤖 *Auto learn ${courseTitle}* — ${total} sesi\n` +
                  `ℹ️ Ini ${modeLabel}.\n` +
                  (resolved.nonActive && !practiceMode
                     ? 'ℹ️ Kursus pilihanmu bukan kursus aktif akun, jadi node path terbarunya tidak terbaca; ' +
                       'jadikan kursus aktif di aplikasi untuk lesson terbaru kursus itu.\n'
                     : '') +
                  `AI menjawab soal lalu sesi disubmit ke Duolingo. Batal: ketik batal`)
               for (let sessionNo = 1; sessionNo <= total; sessionNo++) {
                  if (runState.cancelled) { stopReason = 'cancelled'; break }
                  const startedAt = Date.now()
                  let session, pathNode = null, beforeTotalXp = null
                  if (usePath) {
                     const active = await api.getDuolingoActivePathNode(cookie)
                     pathNode = active?.node || null
                     beforeTotalXp = active?.totalXp ?? null
                     if (!pathNode)
                        throw new DuolingoError('PATH_NODE_UNSUPPORTED',
                           'Tidak ada node aktif terbaca di path kursus aktifmu (mungkin path selesai). ' +
                           `Kerjakan latihan pengulangan: ${prefix}duolingo auto practice`)
                     if (!api.duolingoPathNodeSupported(pathNode))
                        throw new DuolingoError('PATH_NODE_UNSUPPORTED',
                           `Node aktif berikutnya adalah ${api.formatDuolingoPathNodeLabel(pathNode)} ` +
                           `(tipe ${pathNode.type || 'tidak dikenal'}), yang tidak bisa dikerjakan lewat bot. ` +
                           'Selesaikan node ini di aplikasi Duolingo, atau pakai ' +
                           `${prefix}duolingo auto practice untuk latihan pengulangan.`)
                     modeLabel = `lesson path terbaru: ${api.formatDuolingoPathNodeLabel(pathNode)}`
                     const pair = active.course?.learningLanguage && active.course?.fromLanguage
                        ? active.course : { fromLanguage, learningLanguage }
                     const startedPath = await api.startDuolingoPathSession(cookie, pathNode, pair)
                     session = startedPath.session
                     if (startedPath.fallbackPractice) {
                        modeLabel += ' — sesi path ditolak server, ini latihan pengulangan (node tidak maju)'
                        pathNode = null
                     } else if (pathNode.type === 'practice')
                        modeLabel += ` (node practice, sesi ${startedPath.requestType})`
                  } else {
                     session = await api.startDuolingoSession(cookie,
                        { fromLanguage, learningLanguage })
                  }
                  const challenges = session.challenges.map((raw, i) =>
                     api.normalizeDuolingoChallenge(raw, i, { allowUnknownAnswer: true }))
                  const supported = challenges.filter(item => item.kind !== 'unsupported')
                  // Sesi yang isinya soal dengarkan semua tetap jalan:
                  // semuanya dilewati (tidak bisa mendengar) lalu submit.
                  if (!supported.length &&
                     !challenges.some(item => api.duolingoChallengeNeedsAudio(item)))
                     throw new DuolingoError('API_ERROR',
                        'Sesi dari Duolingo tidak memuat soal yang bisa dikerjakan AI di chat.')
                  const answers = []
                  const lines = []
                  let correct = 0, wrong = 0, skipped = 0, aiUsed = 0
                  let listeningSkipped = 0
                  for (const challenge of challenges) {
                     if (runState.cancelled) break
                     if (challenge.kind === 'unsupported' &&
                        !api.duolingoChallengeNeedsAudio(challenge)) {
                        answers[challenge.index] = { correct: false, answerText: '', skipped: true }
                        skipped += 1
                        lines.push(`⏭️ ${challenge.type}: dilewati (tidak didukung di chat)`)
                        continue
                     }
                     // Delay manusiawi sebelum menjawab/melewati soal,
                     // progres menunjukkan sedang berpikir; batal dicek
                     // lagi setelah delay agar tidak submit bila dibatalkan.
                     await sendProgress(
                        `🤖 *Auto learn ${courseTitle}* — sesi ${sessionNo}/${total}, ` +
                        `soal ${correct + wrong + skipped + 1}/${challenges.length}\n` +
                        `🤔 Sedang berpikir…\n` +
                        `✅ ${correct} • ❌ ${wrong}${skipped ? ` • ⏭️ ${skipped}` : ''}` +
                        `${aiUsed ? ` • AI dipakai ${aiUsed}x` : ''}\n` +
                        `ℹ️ ${modeLabel}.\nBatal: ketik batal`)
                     await api.sleep(api.autoAnswerDelayMs())
                     if (runState.cancelled) break
                     // Soal dengarkan tanpa transkrip: lewati seperti
                     // tombol "tidak bisa mendengar sekarang" di aplikasi
                     // (skipped + jawaban kosong), lanjut soal berikut —
                     // jangan berhenti, sesi tetap disubmit.
                     if (api.duolingoChallengeNeedsAudio(challenge)) {
                        answers[challenge.index] = {
                           correct: false, answerText: '', skipped: true,
                           listeningSkipped: true
                        }
                        skipped += 1
                        listeningSkipped += 1
                        lines.push(`⏭️ ${truncate(challenge.prompt || challenge.type, 60)}: dilewati (tidak bisa mendengar sekarang)`)
                        await sendProgress(
                           `🤖 *Auto learn ${courseTitle}* — sesi ${sessionNo}/${total}, ` +
                           `soal ${correct + wrong + skipped}/${challenges.length}\n` +
                           `✅ ${correct} • ❌ ${wrong} • ⏭️ ${skipped} (🎧 ${listeningSkipped} dilewati)` +
                           `${aiUsed ? ` • AI dipakai ${aiUsed}x` : ''}\n` +
                           `ℹ️ ${modeLabel}.\nBatal: ketik batal`)
                        continue
                     }
                     let solved = api.solveDuolingoChallengePayload(challenge)
                     if (!solved) {
                        if (!api.isAiGatewayConfigured())
                           throw new DuolingoError('AI_UNAVAILABLE',
                              'AI gateway bot belum dikonfigurasi owner, jadi soal tanpa jawaban payload tidak bisa diselesaikan auto.')
                        let reply
                        try {
                           reply = await api.askAiGateway(
                              api.buildDuolingoAiPrompt(challenge,
                                 { learningLanguage, fromLanguage }))
                        } catch (error) {
                           reportError('duolingo-auto-ai', error)
                           throw new DuolingoError('AI_UNAVAILABLE',
                              'AI gateway bot gagal menjawab soal ini.')
                        }
                        const parsed = api.parseDuolingoAiAnswer(challenge, reply)
                        if (!parsed)
                           throw new DuolingoError('AI_UNAVAILABLE',
                              'Jawaban AI tidak valid untuk soal ini (di luar pilihan/format salah), auto dihentikan daripada menebak.')
                        aiUsed += 1
                        const graded = api.gradeDuolingoAnswer(challenge, parsed.answerText)
                        solved = {
                           source: 'ai', pickedIndex: parsed.pickedIndex,
                           answerText: parsed.answerText,
                           // Kebenaran hanya diketahui bila payload memuat
                           // jawaban; selain itu belum terverifikasi lokal.
                           correct: challenge.correctText || challenge.correctIndex != null
                              ? graded.correct : null
                        }
                     }
                     answers[challenge.index] = {
                        // Ditandai sesuai penilaian lokal sebenarnya;
                        // jawaban AI tanpa kunci payload tidak diklaim benar.
                        correct: solved.correct === true,
                        answerText: solved.answerText, skipped: false
                     }
                     if (solved.correct === false) wrong += 1
                     else correct += 1
                     lines.push(
                        `${solved.correct === false ? '❌' : '✅'} ${truncate(challenge.prompt, 60)} → ` +
                        `${truncate(solved.answerText, 60)}` +
                        `${solved.source === 'ai'
                           ? solved.correct == null ? ' (AI, belum terverifikasi)' : ' (AI)'
                           : ''}`)
                     await sendProgress(
                        `🤖 *Auto learn ${courseTitle}* — sesi ${sessionNo}/${total}, ` +
                        `soal ${correct + wrong + skipped}/${challenges.length}\n` +
                        `✅ ${correct} • ❌ ${wrong}${skipped ? ` • ⏭️ ${skipped}` : ''}` +
                        `${aiUsed ? ` • AI dipakai ${aiUsed}x` : ''}\n` +
                        `ℹ️ ${modeLabel}.\nBatal: ketik batal`)
                  }
                  if (runState.cancelled) { stopReason = 'cancelled'; break }
                  const result = await api.submitDuolingoSession(cookie, session, {
                     answers, startedAt, endedAt: Date.now(), pathNode
                  })
                  const verification = await verifyAfterSubmit(cookie,
                     pathNode, beforeTotalXp)
                  done += 1
                  listeningSkippedTotal += listeningSkipped
                  if (user.duolingoAuto) { user.duolingoAuto.done = done; requestWrite() }
                  if (result.xpGained != null) xpTotal += result.xpGained
                  else xpUnknown += 1
                  summaries.push([
                     `*Sesi ${sessionNo}* — ✅ ${correct} ❌ ${wrong}` +
                        `${skipped ? ` ⏭️ ${skipped}` : ''}` +
                        `${listeningSkipped ? ` (🎧 ${listeningSkipped} dilewati)` : ''}` +
                        `${result.xpGained != null ? ` • ⭐ +${result.xpGained} XP` : ' • ⭐ XP tidak dilaporkan server'}`,
                     ...(verification ? [verification] : []),
                     ...lines.slice(0, 12),
                     ...(lines.length > 12 ? [`…dan ${lines.length - 12} soal lain`] : [])
                  ].join('\n'))
                  await sendProgress(
                     `🤖 *Auto learn ${courseTitle}* — sesi ${done}/${total} selesai\n` +
                     `⭐ XP dari server sejauh ini: +${xpTotal}` +
                     `${xpUnknown ? ` (+${xpUnknown} sesi tanpa laporan XP)` : ''}\n` +
                     'Batal: ketik batal')
               }
            } catch (error) {
               stopReason = error
            } finally {
               const remaining = total - done
               if (remaining > 0) reservation.refund(remaining * LIMIT_COST)
               autoRuns.delete(autoKey())
               if (user?.duolingoAuto) { delete user.duolingoAuto; requestWrite() }
            }
            const header = stopReason === 'cancelled'
               ? '🛑 *Auto learn dibatalkan*'
               : stopReason ? '⚠️ *Auto learn berhenti*' : '🎉 *Auto learn selesai!*'
            const reason = stopReason === 'cancelled'
               ? 'Sesi yang sedang berjalan tidak disubmit. Limit sesi yang belum selesai dikembalikan.'
               : stopReason instanceof DuolingoError
                  ? `${stopReason.message}\nLimit sesi yang belum selesai dikembalikan. ` +
                    `Kerjakan manual saja: ${prefix}duolingo learn`
                  : stopReason
                     ? `Auto learn gagal di tengah jalan. Limit sesi yang belum selesai dikembalikan. ` +
                       `Kerjakan manual saja: ${prefix}duolingo learn`
                     : null
            if (stopReason && !(stopReason instanceof DuolingoError) &&
               stopReason !== 'cancelled')
               reportError('Plugin tools/duolingo auto', stopReason)
            await react(stopReason ? '❌' : '✅')
            await sendProgress([
               header,
               `🦉 Sesi selesai disubmit: ${done}/${total}`,
               `⭐ Total XP dari server: +${xpTotal}` +
                  `${xpUnknown ? ` (${xpUnknown} sesi XP tidak dilaporkan server, cek dashboard)` : ''}`,
               ...(listeningSkippedTotal
                  ? [`🎧 Soal dengarkan dilewati (tidak bisa mendengar sekarang): ${listeningSkippedTotal}`]
                  : []),
               `ℹ️ Ini ${finalModeLabel}.`,
               ...(summaries.length ? ['', ...summaries] : []),
               ...(reason ? ['', reason] : []),
               '',
               `Lagi: ${prefix}duolingo auto • Manual: ${prefix}duolingo learn • Progress: ${prefix}duolingo progress`
            ].join('\n'), { final: true })
         })()
         // Latar belakang: handler selesai sekarang agar batal bisa masuk;
         // kegagalan tak terduga di task tidak boleh jadi unhandled.
         task.catch(error => reportError('Plugin tools/duolingo auto task', error))
         return undefined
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
         const autoRun = autoRuns.get(autoKey())
         if (autoRun) autoRun.cancelled = true
         delete user.duolingoLearn
         delete user.duolingoAuto
         delete user.duolingoCourse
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

      // ---------- LEARN / JAWAB / BATAL / SUBMIT ----------
      if (sub === 'learn' || sub === 'belajar') {
         const tokens = rest.trim().toLowerCase().split(/\s+/).filter(Boolean)
         const practiceMode = tokens.includes('practice') || tokens.includes('latihan')
         const courseCode = tokens.find(token =>
            token !== 'practice' && token !== 'latihan') || ''
         return startLearn(courseCode, practiceMode)
      }
      if (sub === 'auto') return startAuto(rest)
      if (sub === 'jawab') return answerLearn(rest)
      if (sub === 'batal' || sub === 'stop' || sub === 'cancel') {
         const autoRun = autoRuns.get(autoKey())
         if (autoRun) {
            autoRun.cancelled = true
            if (user?.duolingoAuto) user.duolingoAuto.cancelled = true
            requestWrite()
            return m.reply('🛑 Membatalkan auto learn… sesi yang sedang berjalan tidak akan disubmit.')
         }
         const state = learnState()
         if (!state) return m.reply('Tidak ada sesi learn/auto aktif.')
         // Belum menjawab apa pun / submit sudah gagal: limit kembali.
         if (!state.answered || state.finished) refundLearn(state)
         clearLearn()
         return m.reply(state.answered && !state.finished
            ? '🛑 Sesi learn dibatalkan. Lesson tidak disubmit, jadi XP tidak naik dari sesi ini.'
            : '🛑 Sesi learn dibatalkan. Limit dikembalikan.')
      }
      if (sub === 'submit') {
         const state = learnState()
         if (!state) return m.reply('Tidak ada sesi learn aktif.')
         if (!state.finished)
            return m.reply('Lesson belum selesai; jawab soal yang sedang tampil dulu.')
         return finishLearn(state)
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

      // ---------- KURSUS: daftar + pilih kursus learn ----------
      // Memilih hanya menyimpan pilihan per pengguna untuk learn
      // berikutnya; kursus aktif akun Duolingo tidak diubah.
      if (sub === 'courses' || sub === 'kursus' || sub === 'course') {
         const choice = rest.trim().toLowerCase()
         if (choice === 'default' || choice === 'aktif') {
            delete user.duolingoCourse
            requestWrite()
            return m.reply(`✅ Pilihan kursus learn dikembalikan ke kursus aktif akunmu (default). Mulai: ${prefix}duolingo learn`)
         }
         return withData('kursus', async cookie => {
            const profile = await api.getDuolingoProfile(cookie)
            if (!profile.courses.length)
               return { unavailable: formatDuolingoCourses(profile) }
            if (choice) {
               const number = Number.parseInt(choice, 10)
               const course = /^\d+$/.test(choice)
                  ? profile.courses[number - 1]
                  : profile.courses.find(item => item.learningLanguage === choice)
               if (!course?.learningLanguage || !course?.fromLanguage)
                  return { unavailable: `❌ Kursus "${truncate(choice, 20)}" tidak ditemukan. Pilih nomor 1-${profile.courses.length} dari daftar:\n\n${formatDuolingoCourses(profile, user.duolingoCourse)}` }
               user.duolingoCourse = {
                  learningLanguage: course.learningLanguage,
                  fromLanguage: course.fromLanguage,
                  title: course.title || languageName(course.learningLanguage)
               }
               requestWrite()
               const isActive = course.learningLanguage === profile.learningLanguage &&
                  course.fromLanguage === profile.fromLanguage
               return { send: () => sendButtons(
                  `🎯 Kursus learn dipilih: *${user.duolingoCourse.title}* ` +
                  `(${languageName(course.learningLanguage)} dari ${languageName(course.fromLanguage)}).\n` +
                  (isActive
                     ? 'Ini kursus aktif akunmu.'
                     : 'Kursus aktif akun Duolingo-mu tidak diubah. Node path terbaru hanya terbaca untuk kursus aktif, ' +
                       'jadi learn/auto kursus ini memakai latihan pengulangan (practice); untuk lesson terbarunya, ' +
                       'jadikan kursus aktif di aplikasi Duolingo dulu.') +
                  `\n\nMulai: ${prefix}duolingo learn • Kembali default: ${prefix}duolingo kursus default`,
                  [{ type: 'reply', displayText: '▶️ Learn', id: `${prefix}duolingo learn` }]) }
            }
            const buttons = profile.courses.slice(0, 9).map((course, i) => ({
               type: 'reply',
               displayText: truncate(`🎯 ${i + 1}. ${course.title || languageName(course.learningLanguage)}`, 24),
               id: `${prefix}duolingo kursus ${i + 1}`
            }))
            buttons.push({ type: 'reply', displayText: '▶️ Learn', id: `${prefix}duolingo learn` })
            return { send: () => sendButtons(
               `${formatDuolingoCourses(profile, user.duolingoCourse)}\n\n` +
               `Ketuk kursus untuk memilihnya buat learn berikutnya (kursus aktif akun tidak diubah), ` +
               `atau ${prefix}duolingo kursus default untuk kembali ke kursus aktif.`,
               buttons) }
         }, { free: Boolean(choice) })
      }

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

   // Jawaban ketik saat sesi learn aktif (tanpa prefix command), pola
   // busuu: jangan cek body.startsWith(isPrefix) karena untuk pesan
   // non-command m.prefix adalah huruf pertama body itu sendiri.
   const passive = {
      async run(m, ctx) {
         const body0 = String(ctx.body ?? m.body ?? m.text ?? '').trim()
         const prefixes0 = Array.isArray(ctx.setting?.prefixes) && ctx.setting.prefixes.length
            ? ctx.setting.prefixes : ['.']
         if (ctx.user?.duolingoAuto?.active && ctx.user.duolingoAuto.chatJid === m.chat &&
            /^(batal|stop|cancel)$/i.test(body0) && !m.isHasPrefix) {
            const result = await run(m, { ...ctx, isPrefix: prefixes0[0], text: 'batal' })
            await result?.send?.()
            return true
         }
         const state = ctx.user?.duolingoLearn
         if (!state || state.chatJid !== m.chat || state.finished ||
            !state.expiresAt || state.expiresAt < Date.now()) return
         const body = String(ctx.body ?? m.body ?? m.text ?? '').trim()
         const prefixes = Array.isArray(ctx.setting?.prefixes) && ctx.setting.prefixes.length
            ? ctx.setting.prefixes : ['.']
         if (!body || m.isHasPrefix || prefixes.some(prefix => body.startsWith(prefix))) return
         if (/^(batal|stop|cancel)$/i.test(body)) {
            const result = await run(m, { ...ctx, isPrefix: prefixes[0], text: 'batal' })
            await result?.send?.()
            return true
         }
         const result = await run(m, { ...ctx, isPrefix: prefixes[0], text: `jawab ${body}` })
         await result?.send?.()
         return true // jawaban learn dikonsumsi; agent diam
      }
   }

   const handler = {
      command: ['duolingo'],
      hidden: ['duo'],
      category: 'tools',
      limit: false, // manual: ambil data/learn 1, menu/login/status gratis
      run,
      passiveHandler: passive
   }
   return handler
}

const instance = createDuolingoPlugin()
export default [instance, instance.passiveHandler]
