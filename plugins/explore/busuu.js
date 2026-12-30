// Busuu (.busuu): dashboard, kursus, progress, dan learn interaktif memakai
// cookie sesi pengguna sendiri (terenkripsi, lib/busuu-session.js).
// `.busuu learn` mengambil lesson berikutnya, mengirim exercise satu-satu
// sebagai tombol/teks WhatsApp, menilai jawaban yang dipilih pengguna, lalu
// mensubmit jawaban itu ke Busuu (lib/scrapers/busuu.js) sampai lesson
// selesai. Bukan auto-answer: yang disubmit selalu pilihan pengguna.
// Tipe exercise yang tidak bisa dikerjakan lewat chat (speaking, roleplay,
// match-up, dll.) dilewati dengan jujur dan tidak disubmit sebagai benar.
import {
   busuuMe, busuuUserUuid, busuuCourses, busuuProgress, busuuNextLesson,
   busuuSubmitExercise, busuuSubmitFinished, busuuSessionId,
   normalizeBusuuAnswer, BusuuError
} from '../../lib/scrapers/busuu.js'
import {
   setBusuuSession, getBusuuSession, clearBusuuSession,
   busuuSessionStatus, BusuuSessionError
} from '../../lib/busuu-session.js'
import { unlink } from 'node:fs/promises'
import { reportError } from '../../lib/runtime.js'
import { fetchBuffer } from '../../lib/http.js'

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

// Input login boleh header Cookie, JSON Cookie-Editor, atau storageState.
export const parseBusuuCookieInput = input => {
   const text = String(input ?? '').trim()
   if (!text.startsWith('{') && !text.startsWith('[')) return text
   let parsed
   try { parsed = JSON.parse(text) } catch { return text }
   const list = Array.isArray(parsed) ? parsed : parsed?.cookies
   if (!Array.isArray(list)) return text
   return list
      .filter(cookie => cookie?.name && (!cookie.domain || String(cookie.domain).includes('busuu.com')))
      .map(cookie => `${cookie.name}=${cookie.value ?? ''}`)
      .join('; ')
}

export const createBusuuPlugin = (deps = {}) => {
   const api = {
      busuuMe, busuuUserUuid, busuuCourses, busuuProgress, busuuNextLesson,
      busuuSubmitExercise, busuuSubmitFinished, busuuSessionId,
      fetchMedia: async url => {
         const { buffer, headers } = await fetchBuffer(url, { maxBytes: 16 * 1024 * 1024, timeoutMs: 60000 })
         const declared = Number(headers?.get?.('content-length'))
         if (declared > 0 && declared !== buffer.length)
            throw new Error(`Download media tidak utuh: ${buffer.length}/${declared} byte`)
         return buffer
      },
      ...deps
   }

   const run = async (m, { sock, db, user, isPrefix, text, setting, Func }) => {
      // m.prefix untuk pesan non-command adalah huruf pertama body (lihat
      // parseCommand), jadi hanya pakai isPrefix bila memang prefix bot.
      const knownPrefixes = Array.isArray(setting?.prefixes) && setting.prefixes.length
         ? setting.prefixes : ['.']
      const prefix = knownPrefixes.includes(isPrefix) ? isPrefix : knownPrefixes[0]
      const input = String(text ?? '').trim()
      const isGroupChat = Boolean(m.isGroup) || String(m.chat || '').endsWith('@g.us')
      const requestWrite = () => { if (typeof db?.requestWrite === 'function') db.requestWrite() }

      const menu = () => [
         '🦉 *Busuu — Belajar Bahasa*',
         '',
         `${prefix}busuu — dashboard akun`,
         `${prefix}busuu learn [bahasa] — kerjakan lesson berikutnya (jawabanmu disubmit ke Busuu, progress naik)`,
         `${prefix}busuu kursus — daftar kursus kamu`,
         `${prefix}busuu progress [bahasa] — progress & streak`,
         '',
         '*Akun (chat pribadi saja)*',
         `${prefix}busuu login <cookie> — simpan sesi Busuu kamu (terenkripsi)`,
         `${prefix}busuu akun — status login`,
         `${prefix}busuu logout — hapus sesi tersimpan`,
         'Cookie adalah kunci akunmu: jangan bagikan ke siapa pun, hapus pesan cookie setelah login. Cookie hanya dipakai untuk akunmu sendiri ke Busuu.'
      ].join('\n')

      const sessionCookie = async () => {
         try { return getBusuuSession(user, m.sender) }
         catch (error) {
            if (error instanceof BusuuSessionError && error.code === 'SESSION_CORRUPT') {
               clearBusuuSession(user); requestWrite()
               await m.reply(`❌ Sesi Busuu tersimpan tidak dapat dibaca dan sudah dihapus. Login ulang di chat pribadi: ${prefix}busuu login <cookie>`)
               return undefined
            }
            if (error instanceof BusuuSessionError && error.code === 'SESSION_SECRET_MISSING') {
               await m.reply('❌ sessionSecret belum diatur owner di config.js, jadi sesi Busuu tersimpan tidak bisa dibaca (sesi tidak dihapus). Minta owner mengaturnya.')
               return undefined
            }
            throw error
         }
      }

      const requireLogin = async () => {
         const cookie = await sessionCookie()
         if (cookie === undefined) return null
         if (!cookie) {
            await m.reply(isGroupChat
               ? `🔒 Kamu belum login Busuu. Login di chat pribadi: ${prefix}busuu login <cookie>`
               : `👤 Kamu belum login Busuu.\nLogin: ${prefix}busuu login <cookie>\n\n${menu()}`)
            return null
         }
         return cookie
      }

      const handleError = async error => {
         if (error instanceof BusuuError || error?.name === 'BusuuError') {
            if (error.code === 'SESSION_EXPIRED') {
               clearBusuuSession(user); requestWrite()
               await m.reply(`❌ Sesi Busuu kamu sudah kedaluwarsa atau tidak valid dan sudah dihapus. Login ulang di chat pribadi: ${prefix}busuu login <cookie>`)
            } else await m.reply(`❌ ${error.message}`)
            return true
         }
         if (error instanceof BusuuSessionError) {
            await m.reply(`❌ ${error.message}`)
            return true
         }
         return false
      }

      // header opsional: { type: 'video'|'image', buffer, mimetype,
      // jpegThumbnail?, seconds? } — media visual menyatu dengan soal +
      // tombol dalam satu pesan interaktif.
      const sendButtons = async (view, buttons, header = null) => {
         if (typeof sock?.sendButton === 'function' && buttons.length) {
            try {
               return await sock.sendButton(m.chat, {
                  text: view, buttons, fallbackText: view, quoted: m,
                  ...(header ? {
                     [header.type]: header.buffer,
                     mimetype: header.mimetype,
                     jpegThumbnail: header.jpegThumbnail,
                     seconds: header.seconds,
                     // fallback teks helper tidak boleh menelan kegagalan
                     // header media; tangani sendiri di bawah.
                     fallback: false
                  } : {})
               })
            } catch (error) {
               if (!header) { /* jatuh ke teks biasa */ }
               else {
                  reportError('busuu-media-header', error)
                  // Media sebagai caption soal + tombol terpisah: soal tidak hilang.
                  try {
                     await sock.sendMedia(m.chat, header.buffer, view, m, {
                        type: header.type,
                        mimetype: header.mimetype,
                        fileName: header.type === 'video' ? 'busuu-video.mp4' : 'busuu-image.jpg'
                     })
                     return sendButtons('👆 Soal di atas — ketuk tombol atau ketik jawabanmu di chat ini.', buttons)
                  } catch (mediaError) {
                     reportError('busuu-media-fallback', mediaError)
                  }
               }
            }
         } else if (header && typeof sock?.sendMedia === 'function') {
            try {
               return await sock.sendMedia(m.chat, header.buffer, view, m, {
                  type: header.type,
                  mimetype: header.mimetype,
                  fileName: header.type === 'video' ? 'busuu-video.mp4' : 'busuu-image.jpg'
               })
            } catch (error) { reportError('busuu-media-fallback', error) }
         }
         return m.reply(view)
      }

      // --- learn state ------------------------------------------------------
      const learnState = () => {
         const state = user?.busuuLearn
         if (!state || state.chatJid !== m.chat) return null
         if (!state.expiresAt || state.expiresAt < Date.now()) {
            delete user.busuuLearn; requestWrite()
            return null
         }
         return state
      }
      const saveLearn = state => { user.busuuLearn = state; requestWrite() }
      const clearLearn = () => { if (user?.busuuLearn) { delete user.busuuLearn; requestWrite() } }

      const flatExercises = state => state.lesson.activities.flatMap(activity =>
         activity.exercises.map(exercise => ({ activity, exercise })))

      // Validasi container MP4 sebelum media dikirim: ftyp + moov + mdat,
      // box tidak terpotong, codec H.264/AAC. Buffer bukan MP4 utuh
      // (redirect/HTML/download terpotong) tidak boleh terkirim sebagai
      // video rusak yang ditolak WhatsApp.
      const mp4Info = buffer => {
         if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null
         const boxes = []
         for (let offset = 0; offset + 8 <= buffer.length;) {
            const size = buffer.readUInt32BE(offset)
            const type = buffer.toString('ascii', offset + 4, offset + 8)
            if (!/^[a-zA-Z0-9 ]{4}$/.test(type) || size < 8 || offset + size > buffer.length) return null
            boxes.push(type)
            offset += size
            if (buffer.length - offset < 8) break
         }
         if (boxes[0] !== 'ftyp' || !boxes.includes('moov') || !boxes.includes('mdat')) return null
         return {
            boxes,
            moovBeforeMdat: boxes.indexOf('moov') < boxes.indexOf('mdat'),
            h264: buffer.includes('avc1'),
            aac: buffer.includes('mp4a')
         }
      }
      const imageMimetype = buffer => {
         if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null
         if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'image/jpeg'
         if (buffer.toString('ascii', 1, 4) === 'PNG') return 'image/png'
         if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
         if (buffer.toString('ascii', 0, 3) === 'GIF') return 'image/gif'
         return null
      }

      // Normalisasi video Busuu sebelum kirim. File sumber terprobe sehat
      // (avc1/mp4a, moov di depan), tapi WhatsApp tetap menolak sebagian
      // file aslinya ("something is wrong with the video file"), jadi
      // transcode ke H.264/AAC yuv420p faststart maks 720p bila ffmpeg ada,
      // sekalian ambil thumbnail + durasi. Tanpa ffmpeg: kirim asli hanya
      // bila container utuh + H.264 + moov di depan; selain itu lewati
      // video dengan catatan, jangan kirim file yang tidak bisa diputar.
      const normalizeVideo = async buffer => {
         const info = mp4Info(buffer)
         if (!info) throw new Error('Buffer video Busuu bukan MP4 utuh')
         if (!Func?.persistToFile || !Func?.ffmpeg || !Func?.fetchAsBuffer) {
            if (info.h264 && info.moovBeforeMdat) return { buffer }
            throw new Error('Video Busuu tidak kompatibel dan ffmpeg tidak tersedia')
         }
         let input = null, output = null, thumb = null
         try {
            input = await Func.persistToFile(buffer)
            output = await Func.ffmpeg(input, [], [
               '-vf', "scale='min(720,iw)':-2,format=yuv420p",
               '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26',
               '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart'
            ], 'mp4')
            const normalized = await Func.fetchAsBuffer(output)
            if (!mp4Info(normalized)) throw new Error('Hasil transcode video tidak valid')
            const meta = {}
            if (Func.probeMedia) {
               const probe = await Func.probeMedia(output).catch(() => null)
               const seconds = Math.round(Number(probe?.format?.duration) || 0)
               if (seconds > 0) meta.seconds = seconds
            }
            thumb = await Func.ffmpeg(output, [], ['-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5'], 'jpg')
               .catch(() => null)
            if (thumb) meta.jpegThumbnail = await Func.fetchAsBuffer(thumb).catch(() => undefined)
            return { buffer: normalized, ...meta }
         } catch (error) {
            reportError('busuu-video-transcode', error)
            if (info.h264 && info.moovBeforeMdat) return { buffer }
            throw error
         } finally {
            for (const file of [input, output, thumb]) if (file) await unlink(file).catch(() => {})
         }
      }

      // Audio soal -> voice note terpisah. Video/gambar -> header pesan
      // interaktif soal (satu pesan beserta tombol). Kegagalan media tidak
      // menggagalkan soal teksnya.
      const prepareExerciseMedia = async exercise => {
         let header = null
         let note = ''
         for (const media of exercise.media ?? []) {
            try {
               const buffer = await api.fetchMedia(media.url)
               if (media.type === 'audio') {
                  await sock.sendMedia(m.chat, buffer, '', m, { ptt: true })
               } else if (media.type === 'video' && !header) {
                  const normalized = await normalizeVideo(buffer)
                  header = { type: 'video', mimetype: 'video/mp4', ...normalized }
               } else if (media.type === 'image' && !header) {
                  const mimetype = imageMimetype(buffer)
                  if (!mimetype) throw new Error('Buffer gambar Busuu tidak dikenali')
                  header = { type: 'image', buffer, mimetype }
               } else if (media.type === 'video' || media.type === 'image') {
                  // Media visual tambahan di luar header utama.
                  const visual = media.type === 'video' ? (await normalizeVideo(buffer)).buffer : buffer
                  if (media.type === 'image' && !imageMimetype(buffer))
                     throw new Error('Buffer gambar Busuu tidak dikenali')
                  await sock.sendMedia(m.chat, visual, '', m, {
                     type: media.type,
                     mimetype: media.type === 'video' ? 'video/mp4' : imageMimetype(buffer),
                     fileName: media.type === 'video' ? 'busuu-video.mp4' : 'busuu-image.jpg'
                  })
               }
            } catch (error) {
               reportError('busuu-media', error)
               if (media.type === 'video')
                  note = '\n⚠️ Video soal tidak bisa dimuat dengan format yang bisa diputar WhatsApp, jadi dilewati. Soal tetap bisa dikerjakan.'
            }
         }
         return { header, note }
      }

      const sendExercise = async state => {
         const items = flatExercises(state)
         while (state.index < items.length && items[state.index].exercise.kind === 'unsupported') {
            state.skipped += 1
            state.index += 1
         }
         if (state.index >= items.length) return finishLesson(state)
         saveLearn(state)
         const { exercise } = items[state.index]
         // Penomoran hanya menghitung exercise yang benar-benar dikerjakan,
         // supaya tidak melompat saat tipe tak didukung dilewati.
         const supported = items.filter(item => item.exercise.kind !== 'unsupported')
         const shownIndex = items.slice(0, state.index + 1)
            .filter(item => item.exercise.kind !== 'unsupported').length
         const heading = `📚 *${state.lesson.objectiveTitle || 'Lesson Busuu'}* (${shownIndex}/${supported.length})`
         const { header, note } = await prepareExerciseMedia(exercise)
         if (exercise.kind === 'info') {
            const view = `${heading}\n\n${exercise.prompt}${note}\n\nKetuk Lanjut kalau sudah dibaca.`
            return sendButtons(view, [
               { type: 'reply', displayText: '▶️ Lanjut', id: `${prefix}busuu jawab lanjut` },
               { type: 'reply', displayText: '🛑 Batal', id: `${prefix}busuu batal` }
            ], header)
         }
         if (exercise.kind === 'choice') {
            const lines = exercise.options.map((option, i) => `${i + 1}. ${option.text}`)
            const view = `${heading}\n\n${exercise.prompt}${note}\n\n${lines.join('\n')}\n\nKetuk tombol atau ketik nomor/jawabannya.`
            const buttons = exercise.options.slice(0, 9).map((option, i) => ({
               type: 'reply',
               displayText: truncate(`${i + 1}. ${option.text}`, 24),
               id: `${prefix}busuu jawab ${i + 1}`
            }))
            buttons.push({ type: 'reply', displayText: '🛑 Batal', id: `${prefix}busuu batal` })
            return sendButtons(view, buttons, header)
         }
         // typing
         const view = `${heading}\n\n${exercise.prompt}${note}${exercise.hint ? `\n💡 ${exercise.hint}` : ''}\n\nKetik jawabanmu di chat ini.`
         return sendButtons(view, [
            { type: 'reply', displayText: '🛑 Batal', id: `${prefix}busuu batal` }
         ], header)
      }

      const finishLesson = async state => {
         const cookie = await sessionCookie()
         const graded = state.graded
         const score = graded ? Math.round((state.correct / graded) * 100) : 100
         let progressLine = ''
         if (cookie) {
            try {
               const me = await api.busuuMe(cookie)
               await api.busuuSubmitFinished(cookie, {
                  me,
                  language: state.lesson.language,
                  objectiveId: state.lesson.objectiveId,
                  unitId: state.lesson.unitId,
                  unitType: state.lesson.unitType,
                  activityId: state.lesson.activities[0]?.id,
                  activityType: state.lesson.activities[0]?.type,
                  startedAt: state.startedAt,
                  totalAttempts: graded,
                  successfulAttempts: state.correct
               })
               const progress = await api.busuuProgress(cookie, me, state.lesson.language)
               progressLine = `\n📈 Progress ${languageName(state.lesson.language)}: ${progress.completed}/${progress.entries} selesai` +
                  (progress.completedLessons ? ` • lesson selesai: ${progress.completedLessons.totalUnique} (hari ini ${progress.completedLessons.today})` : '')
            } catch (error) {
               reportError('busuu-finish', error)
               progressLine = '\n⚠️ Lesson selesai di chat, tapi konfirmasi penyelesaian ke Busuu gagal. Cek progress di aplikasi Busuu.'
            }
         }
         clearLearn()
         const view = [
            '🎉 *Lesson selesai!*',
            `📚 ${state.lesson.objectiveTitle || 'Lesson Busuu'}`,
            `✅ Benar ${state.correct}/${graded} (${score}%)${state.skipped ? ` • dilewati ${state.skipped} (tidak didukung di chat)` : ''}`,
            progressLine.trim(),
            '',
            `Lanjut lesson berikutnya: ${prefix}busuu learn`
         ].filter(Boolean).join('\n')
         return sendButtons(view, [
            { type: 'reply', displayText: '▶️ Lesson Berikutnya', id: `${prefix}busuu learn` },
            { type: 'reply', displayText: '📊 Progress', id: `${prefix}busuu progress` }
         ])
      }

      const answerLearn = async rawAnswer => {
         const state = learnState()
         if (!state) return m.reply(`Tidak ada sesi learn aktif. Mulai dengan ${prefix}busuu learn`)
         const items = flatExercises(state)
         const current = items[state.index]
         if (!current) return finishLesson(state)
         const { activity, exercise } = current
         const answer = String(rawAnswer ?? '').trim()

         let passed = null
         let inputText = answer || null
         let entityId = null
         if (exercise.kind === 'info') {
            passed = null
            inputText = null
         } else if (exercise.kind === 'choice') {
            let picked = null
            const number = Number.parseInt(answer, 10)
            if (Number.isInteger(number) && number >= 1 && number <= exercise.options.length)
               picked = number - 1
            else {
               const normalized = normalizeBusuuAnswer(answer)
               picked = exercise.options.findIndex(option => normalizeBusuuAnswer(option.text) === normalized)
               if (picked < 0) picked = null
            }
            if (picked === null)
               return m.reply(`Jawaban tidak dikenali. Ketik nomor 1-${exercise.options.length} atau ketuk tombolnya.`)
            passed = picked === exercise.correctIndex
            inputText = exercise.options[picked].text
            entityId = exercise.options[picked].entityId ?? null
         } else if (exercise.kind === 'typing') {
            if (!answer) return m.reply('Ketik jawabanmu dulu ya.')
            passed = normalizeBusuuAnswer(answer) === normalizeBusuuAnswer(exercise.correctText)
            inputText = answer
         }

         const cookie = await sessionCookie()
         if (!cookie) { clearLearn(); return m.reply(`❌ Sesi Busuu tidak tersedia, learn dibatalkan. Login ulang: ${prefix}busuu login <cookie>`) }
         try {
            const me = await api.busuuMe(cookie)
            const userUuid = state.userUuid || await api.busuuUserUuid(cookie)
            state.userUuid = userUuid
            await api.busuuSubmitExercise(cookie, {
               me, userUuid,
               language: state.lesson.language,
               courseId: state.lesson.courseId,
               packLevelId: state.lesson.packLevelId,
               objectiveId: state.lesson.objectiveId,
               activityId: activity.id,
               activityType: activity.type,
               exercise,
               order: state.index + 1,
               sessionId: state.sessionId,
               passed, inputText, entityId,
               startedAt: state.exerciseStartedAt
            })
         } catch (error) {
            if (await handleError(error)) return
            throw error
         }

         if (passed !== null) {
            state.graded += 1
            if (passed) state.correct += 1
         }
         state.index += 1
         state.exerciseStartedAt = Date.now()
         state.expiresAt = Date.now() + LEARN_TTL_MS
         saveLearn(state)

         if (passed !== null) {
            const feedback = passed
               ? '✅ Benar!'
               : `❌ Kurang tepat. Jawaban benar: *${exercise.correctText}*${exercise.explanation ? `\n💡 ${exercise.explanation}` : ''}`
            await m.reply(feedback)
         }
         return sendExercise(state)
      }

      try {
         const [firstWord = '', ...restWords] = input.split(/\s+/)
         const subcommand = firstWord.toLowerCase()
         const rest = input.slice(firstWord.length).trim()

         if (['bantuan', 'help', 'menu'].includes(subcommand)) return m.reply(menu())

         if (['login', 'akun', 'status', 'logout'].includes(subcommand)) {
            if (isGroupChat)
               return m.reply(`🔒 Perintah akun Busuu hanya bisa di chat pribadi, demi keamanan sesimu. Jangan pernah mengirim cookie di grup.`)
            if (!user || typeof user !== 'object')
               return m.reply('❌ Data pengguna tidak tersedia, jadi sesi Busuu tidak bisa dikelola saat ini.')
            if (subcommand === 'login') {
               if (!rest)
                  return m.reply(`👉🏻 *Contoh*: ${prefix}busuu login nama=FAKE-COOKIE; nama2=FAKE-COOKIE-2\nKirim header Cookie lengkap (atau JSON Cookie-Editor) dari akun Busuu kamu sendiri. Cookie adalah kunci akun: jangan bagikan ke siapa pun dan hapus pesan cookie setelah login.`)
               const cookieInput = parseBusuuCookieInput(rest)
               // Verifikasi ke Busuu sebelum menyimpan.
               try {
                  await api.busuuMe(cookieInput)
               } catch (error) {
                  if (await handleError(error)) return
                  throw error
               }
               try {
                  setBusuuSession(user, m.sender, cookieInput)
               } catch (error) {
                  if (error instanceof BusuuSessionError) {
                     return m.reply(error.code === 'SESSION_SECRET_MISSING'
                        ? '❌ sessionSecret belum diatur owner di config.js (string acak minimal 32 karakter), jadi sesi tidak bisa disimpan dengan aman dan tidak disimpan. Minta owner mengaturnya lalu coba lagi.'
                        : `❌ Format cookie tidak valid. Kirim header Cookie lengkap (nama=nilai; nama2=nilai2): ${prefix}busuu login <cookie>`)
                  }
                  throw error
               }
               requestWrite()
               await m.react?.('✅').catch(() => {})
               return sendButtons(
                  '✅ Login Busuu berhasil, sesi tersimpan terenkripsi untuk akunmu. Segera hapus pesan berisi cookie tadi.\n\nMulai belajar sekarang?',
                  [
                     { type: 'reply', displayText: '▶️ Learn', id: `${prefix}busuu learn` },
                     { type: 'reply', displayText: '🦉 Dashboard', id: `${prefix}busuu` }
                  ])
            }
            if (subcommand === 'logout') {
               const removed = clearBusuuSession(user)
               clearLearn()
               if (removed) requestWrite()
               return m.reply(removed
                  ? '✅ Sesi Busuu kamu sudah dihapus dari bot.'
                  : 'Kamu memang belum login Busuu.')
            }
            const status = busuuSessionStatus(user)
            return m.reply(status.loggedIn
               ? `✅ Kamu login Busuu${status.since ? ` sejak ${new Date(status.since).toLocaleString('id-ID')}` : ''}.`
               : `👤 Kamu belum login Busuu. Login: ${prefix}busuu login <cookie>`)
         }

         if (subcommand === 'batal' || subcommand === 'cancel') {
            const had = Boolean(learnState())
            clearLearn()
            return m.reply(had
               ? '🛑 Sesi learn dibatalkan. Jawaban yang sudah disubmit tetap tercatat di Busuu.'
               : 'Tidak ada sesi learn aktif.')
         }
         if (subcommand === 'jawab') return answerLearn(rest)

         if (subcommand === 'learn' || subcommand === 'belajar') {
            const cookie = await requireLogin()
            if (!cookie) return
            const me = await api.busuuMe(cookie)
            const language = (restWords[0] || me.learningDefault || 'en').toLowerCase()
            const lesson = await api.busuuNextLesson(cookie, me, { language })
            const state = {
               chatJid: m.chat,
               lesson,
               index: 0,
               correct: 0,
               graded: 0,
               skipped: 0,
               sessionId: api.busuuSessionId(),
               userUuid: await api.busuuUserUuid(cookie).catch(() => null),
               startedAt: Date.now(),
               exerciseStartedAt: Date.now(),
               expiresAt: Date.now() + LEARN_TTL_MS
            }
            saveLearn(state)
            await m.reply(`🦉 *Lesson ${languageName(language)} ${lesson.level?.toUpperCase() || ''}*\n📚 ${lesson.objectiveTitle || lesson.unitTitle || 'Lesson Busuu'}\n🧩 ${lesson.exerciseCount} exercise${lesson.points ? ` • ${lesson.points} poin` : ''}\n\nJawabanmu akan disubmit ke Busuu. Batal kapan saja: ${prefix}busuu batal`)
            return sendExercise(state)
         }

         if (subcommand === 'kursus' || subcommand === 'courses') {
            const cookie = await requireLogin()
            if (!cookie) return
            const me = await api.busuuMe(cookie)
            const courses = await api.busuuCourses(cookie, me)
            const owned = courses.filter(course => course.owned)
            const lines = owned.map(course =>
               `• *${languageName(course.language)}* (${course.language})${course.fluency ? ` — ${course.fluency}` : ''}${course.language === me.learningDefault ? ' ⭐ aktif' : ''}`)
            const view = `🦉 *Kursus Busuu Kamu*\n\n${lines.join('\n') || 'Belum ada kursus.'}\n\nLearn bahasa tertentu: ${prefix}busuu learn <kode> (mis. ${prefix}busuu learn es)`
            const buttons = owned.slice(0, 9).map(course => ({
               type: 'reply',
               displayText: truncate(`▶️ ${languageName(course.language)}`, 24),
               id: `${prefix}busuu learn ${course.language}`
            }))
            return sendButtons(view, buttons)
         }

         if (subcommand === 'progress') {
            const cookie = await requireLogin()
            if (!cookie) return
            const me = await api.busuuMe(cookie)
            const language = (restWords[0] || me.learningDefault || 'en').toLowerCase()
            const progress = await api.busuuProgress(cookie, me, language)
            const percent = progress.entries ? Math.round((progress.completed / progress.entries) * 100) : 0
            const view = [
               `📊 *Progress Busuu ${languageName(language)}*`,
               `✅ Selesai: ${progress.completed}/${progress.entries} (${percent}%)`,
               progress.completedLessons ? `📚 Lesson selesai: ${progress.completedLessons.totalUnique} (hari ini ${progress.completedLessons.today})` : null,
               progress.streak ? `🔥 Streak: ${progress.streak.streak} hari (terbaik ${progress.streak.latestStreak})` : null,
               me.exercisesDone !== null ? `🧩 Exercise dikerjakan: ${me.exercisesDone}` : null
            ].filter(Boolean).join('\n')
            return sendButtons(view, [
               { type: 'reply', displayText: '▶️ Learn', id: `${prefix}busuu learn ${language}` },
               { type: 'reply', displayText: '📚 Kursus', id: `${prefix}busuu kursus` }
            ])
         }

         if (!input) {
            // Dashboard bila sudah login; menu bila belum.
            const cookie = await sessionCookie()
            if (!cookie) return m.reply(menu())
            const me = await api.busuuMe(cookie)
            const language = me.learningDefault || 'en'
            const [courses, progress] = await Promise.all([
               api.busuuCourses(cookie, me),
               api.busuuProgress(cookie, me, language)
            ])
            const owned = courses.filter(course => course.owned)
            const percent = progress.entries ? Math.round((progress.completed / progress.entries) * 100) : 0
            const view = [
               '🦉 *Dashboard Busuu*',
               `⭐ Kursus aktif: ${languageName(language)}${me.isPremium ? ' • Premium' : ''}`,
               `📊 Progress: ${progress.completed}/${progress.entries} (${percent}%)`,
               progress.streak ? `🔥 Streak: ${progress.streak.streak} hari` : null,
               progress.completedLessons ? `📚 Lesson selesai hari ini: ${progress.completedLessons.today}` : null,
               `🌍 Bahasa dimiliki: ${owned.map(course => languageName(course.language)).join(', ') || '-'}`,
               '',
               'Mau belajar sekarang? Jawabanmu disubmit ke Busuu, progress naik.'
            ].filter(Boolean).join('\n')
            return sendButtons(view, [
               { type: 'reply', displayText: '▶️ Learn', id: `${prefix}busuu learn` },
               { type: 'reply', displayText: '📚 Kursus', id: `${prefix}busuu kursus` },
               { type: 'reply', displayText: '📊 Progress', id: `${prefix}busuu progress` }
            ])
         }

         return m.reply(menu())
      } catch (error) {
         if (await handleError(error)) return
         throw error
      }
   }

   // Jawaban ketik saat sesi learn aktif (tanpa prefix command).
   const passive = {
      async run(m, ctx) {
         const user = ctx.user
         const state = user?.busuuLearn
         if (!state || state.chatJid !== m.chat || !state.expiresAt || state.expiresAt < Date.now()) return
         const body = String(ctx.body ?? m.body ?? m.text ?? '').trim()
         // JANGAN cek body.startsWith(ctx.isPrefix): untuk pesan non-command
         // m.prefix adalah huruf pertama body itu sendiri (parseCommand),
         // sehingga cek itu selalu benar dan jawaban ketik selalu dibuang.
         const prefixes = Array.isArray(ctx.setting?.prefixes) && ctx.setting.prefixes.length
            ? ctx.setting.prefixes : ['.']
         if (!body || m.isHasPrefix || prefixes.some(prefix => body.startsWith(prefix))) return
         const result = await run(m, { ...ctx, isPrefix: prefixes[0], text: `jawab ${body}` })
         await result?.send?.()
         return true // jawaban learn dikonsumsi; agent diam
      }
   }

   return {
      commandHandler: {
         command: ['busuu'],
         category: 'explore',
         limit: 1,
         run
      },
      passiveHandler: passive
   }
}

const instance = createBusuuPlugin()
export default [instance.commandHandler, instance.passiveHandler]
