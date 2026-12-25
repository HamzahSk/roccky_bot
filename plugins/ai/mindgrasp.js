import {
   summarize, transcribeYoutube, notes, flashcards, quiz, paraphrase,
   grammarCheck, plagiarismReview, homeworkHelper, mathSolver,
   questionGenerator, practiceTest, essayWriter, thesisGenerator,
   academicWriter, MindgraspError
} from '../../lib/scrapers/mindgrasp.js'
import { downloadLimit } from '../../lib/http.js'
import { reportError } from '../../lib/runtime.js'
import { completeJob, createJob, registerJobHandler, updateJob } from '../../lib/job-recovery.js'

// Mindgrasp study tools (lib/scrapers/mindgrasp.js). Input text/URLs/files are
// sent to Mindgrasp's guest API; the guest quota (2 uses per tool per 24h) is
// tied to the bot's shared IP, so it can run out quickly for everyone.
const TOOL_FUNCTIONS = {
   summarize, transcribeYoutube, notes, flashcards, quiz, paraphrase,
   grammarCheck, plagiarismReview, homeworkHelper, mathSolver,
   questionGenerator, practiceTest, essayWriter, thesisGenerator, academicWriter
}

export const MINDGRASP_TOOLS = {
   summarize: { command: 'ringkas', title: '📝 Ringkasan', label: 'Ringkas teks, artikel, video, atau file', example: 'https://www.youtube.com/watch?v=VIDEO_ID' },
   notes: { command: 'catatan', title: '🗒️ Catatan', label: 'Buat catatan belajar terstruktur', example: 'https://contoh.com/artikel-pelajaran' },
   flashcards: { command: 'flashcard', title: '🃏 Flashcard', label: 'Buat kartu tanya-jawab untuk menghafal', example: 'Fotosintesis adalah proses tumbuhan membuat makanan dari cahaya matahari, air, dan karbon dioksida.' },
   quiz: { command: 'quizmaker', title: '❓ Kuis', label: 'Buat kuis pilihan ganda + kunci jawaban', example: 'Materi: sistem tata surya dan planet-planetnya', quantity: true },
   questionGenerator: { command: 'soal', title: '📚 Generator Soal', label: 'Buat soal latihan dari materi', example: 'Materi: pecahan dan operasi hitung campuran', quantity: true },
   practiceTest: { command: 'latihan', title: '✍️ Tes Latihan', label: 'Buat tes latihan + kunci jawaban', example: 'Materi: tata bahasa Inggris dasar (tenses)', quantity: true },
   paraphrase: { command: 'parafrase', title: '🔁 Parafrase', label: 'Tulis ulang teks dengan kata lain', example: 'Belajar secara konsisten setiap hari lebih efektif daripada belajar semalam suntuk.' },
   grammarCheck: { command: 'grammar', title: '✅ Cek Grammar', label: 'Periksa dan perbaiki tata bahasa', example: 'She go to school every day and dont likes homework.' },
   plagiarismReview: { command: 'plagiat', title: '🔍 Ulasan Orisinalitas', label: 'Ulasan orisinalitas AI (bukan cek database)', example: 'Tempel teks yang ingin diulas orisinalitasnya di sini.' },
   homeworkHelper: { command: 'pr', title: '🏠 Bantuan PR', label: 'Bantu kerjakan dan jelaskan PR', example: 'Jelaskan perbedaan mitosis dan meiosis dengan contoh.' },
   mathSolver: { command: 'math', title: '🧮 Pemecah Matematika', label: 'Selesaikan soal matematika langkah demi langkah', example: 'Selesaikan 2x + 6 = 14, lalu tentukan nilai x.' },
   essayWriter: { command: 'esai', title: '📄 Penulis Esai', label: 'Tulis esai dari topik atau kerangka', example: 'Dampak media sosial terhadap konsentrasi belajar siswa' },
   thesisGenerator: { command: 'tesis', title: '🎓 Generator Tesis', label: 'Bantu susun tesis dari topik penelitian', example: 'Pengaruh pembelajaran daring terhadap motivasi belajar mahasiswa' },
   academicWriter: { command: 'akademik', title: '🏫 Penulis Akademik', label: 'Tulis teks akademik dari topik/materi', example: 'Tinjauan pustaka tentang energi terbarukan di Indonesia' },
   transcribeYoutube: { command: 'transkripyt', title: '🎬 Transkrip YouTube', label: 'Transkrip + ringkasan video YouTube', example: 'https://www.youtube.com/watch?v=VIDEO_ID' }
}

// Visible command -> tool key ('mindgrasp' itself shows the menu).
export const MINDGRASP_COMMAND_TOOLS = {
   mindgrasp: 'menu',
   ringkas: 'summarize',
   catatan: 'notes',
   flashcard: 'flashcards',
   quizmaker: 'quiz',
   parafrase: 'paraphrase',
   grammar: 'grammarCheck',
   plagiat: 'plagiarismReview',
   pr: 'homeworkHelper',
   math: 'mathSolver',
   soal: 'questionGenerator',
   latihan: 'practiceTest',
   esai: 'essayWriter',
   tesis: 'thesisGenerator',
   akademik: 'academicWriter',
   transkripyt: 'transcribeYoutube',
   // Hidden aliases
   summarize: 'summarize',
   notes: 'notes',
   buatkuis: 'quiz',
   paraphrase: 'paraphrase',
   plagiarism: 'plagiarismReview',
   homework: 'homeworkHelper',
   matematika: 'mathSolver',
   questiongen: 'questionGenerator',
   practicetest: 'practiceTest',
   essay: 'essayWriter',
   thesis: 'thesisGenerator',
   academic: 'academicWriter',
   transcribe: 'transcribeYoutube'
}
export const MINDGRASP_VISIBLE_COMMANDS = ['mindgrasp', 'ringkas', 'catatan', 'flashcard', 'quizmaker', 'parafrase', 'grammar', 'plagiat', 'pr', 'math', 'soal', 'latihan', 'esai', 'tesis', 'akademik', 'transkripyt']
export const MINDGRASP_HIDDEN_COMMANDS = ['summarize', 'notes', 'buatkuis', 'paraphrase', 'plagiarism', 'homework', 'matematika', 'questiongen', 'practicetest', 'essay', 'thesis', 'academic', 'transcribe']

export const MINDGRASP_FILE_EXTENSIONS = ['pdf', 'docx', 'doc', 'pptx', 'ppt', 'txt', 'epub', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'gif', 'mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'mp4', 'mov', 'avi', 'webm', 'mkv']
const MIME_EXTENSIONS = {
   'application/pdf': 'pdf',
   'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
   'application/msword': 'doc',
   'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
   'application/vnd.ms-powerpoint': 'ppt',
   'text/plain': 'txt',
   'application/epub+zip': 'epub',
   'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
   'image/heic': 'heic', 'image/heif': 'heic', 'image/gif': 'gif',
   'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
   'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
   'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/ogg': 'ogg',
   'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/x-msvideo': 'avi',
   'video/webm': 'webm', 'video/x-matroska': 'mkv'
}
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MESSAGE_LIMIT = 3500
const YOUTUBE_URL = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?[^\s]*|shorts\/[\w-]+|live\/[\w-]+|embed\/[\w-]+)|youtu\.be\/[\w-]+)/i

const inputError = message => Object.assign(new Error(message), { code: 'MINDGRASP_PLUGIN_INPUT' })
const clean = value => typeof value === 'string' ? value.trim() : ''

// Parse `--lang xx` / `--lang=xx` and `--jumlah n` / `--jumlah=n` out of the
// command text; everything else stays as the tool input.
export const parseMindgraspArgs = (text = '') => {
   let language = 'id', quantity
   const input = String(text || '').replace(/(^|\s)--(lang|jumlah)(?:=(\S+)|[ \t]+(\S+))?/gi, (match, lead, flag, inline, next) => {
      const value = inline ?? next
      if (!value || value.startsWith('--'))
         throw inputError(flag.toLowerCase() === 'lang'
            ? 'Opsi --lang butuh kode bahasa, contoh: --lang en'
            : 'Opsi --jumlah butuh angka 1–20, contoh: --jumlah 10')
      if (flag.toLowerCase() === 'lang') {
         if (!/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(value))
            throw inputError(`Kode bahasa "${value}" tidak valid. Gunakan kode seperti id, en, atau en-US.`)
         language = value.toLowerCase()
      } else {
         if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 20)
            throw inputError('Opsi --jumlah harus angka 1–20, contoh: --jumlah 10')
         quantity = Number(value)
      }
      return ' '
   }).replace(/[ \t]+\n/g, '\n').trim()
   return { input, language, ...(quantity === undefined ? {} : { quantity }) }
}

const subjectsLine = subjects => {
   const list = (Array.isArray(subjects) ? subjects : [subjects]).map(clean).filter(Boolean)
   return list.length ? `🏷️ ${list.join(', ')}` : ''
}
const optionText = option => clean(typeof option === 'string' ? option : option?.text ?? option?.label ?? option?.value)
const optionId = option => option && typeof option === 'object' ? option.id : undefined
const letter = index => String.fromCharCode(65 + index)

const formatQuiz = (tool, result) => {
   const questions = Array.isArray(result?.questions) ? result.questions : []
   const blocks = [], keys = []
   questions.forEach((question, index) => {
      const text = clean(question?.text ?? question?.question)
      if (!text) return
      const options = (Array.isArray(question.options) ? question.options : []).map(option => ({ id: optionId(option), text: optionText(option) })).filter(option => option.text)
      blocks.push([`*${index + 1}.* ${text}`, ...options.map((option, i) => `${letter(i)}. ${option.text}`)].join('\n'))
      let answer = ''
      const correctIds = [question.correctOptionId, ...(Array.isArray(question.correctOptionIds) ? question.correctOptionIds : [])].filter(value => value !== undefined && value !== null && value !== '')
      const matched = correctIds.map(id => {
         const byId = options.findIndex(option => option.id !== undefined && String(option.id) === String(id))
         if (byId >= 0) return byId
         const byText = options.findIndex(option => option.text === String(id))
         if (byText >= 0) return byText
         const numeric = Number(id)
         return Number.isInteger(numeric) && numeric >= 0 && numeric < options.length ? numeric : -1
      }).filter(i => i >= 0)
      if (matched.length) answer = matched.map(i => `${letter(i)}. ${options[i].text}`).join('; ')
      else if (Array.isArray(question.correctAnswers) && question.correctAnswers.length) answer = question.correctAnswers.map(clean).filter(Boolean).join('; ')
      else answer = clean(question.correctAnswer)
      keys.push([`*${index + 1}.* ${answer || '(kunci tidak diberikan provider)'}`, clean(question.explanation), subjectsLine(question.subjects)].filter(Boolean).join('\n'))
   })
   if (!blocks.length) return ''
   const name = clean(result?.name)
   return [
      `${MINDGRASP_TOOLS[tool].title}${name ? ` — ${name}` : ''}`,
      blocks.join('\n\n'),
      '🔑 *KUNCI JAWABAN & PENJELASAN*',
      keys.join('\n\n')
   ].join('\n\n')
}

// Format a scraper result for WhatsApp; '' means the provider returned nothing usable.
export const formatMindgraspResult = (tool, result) => {
   if (!result || typeof result !== 'object') return ''
   const title = MINDGRASP_TOOLS[tool]?.title || '🧠 Mindgrasp'
   if (tool === 'summarize' || tool === 'transcribeYoutube') {
      const summary = clean(result.summary), transcript = clean(result.transcript)
      const head = [title, result.videoTitle ? `🎬 *${clean(result.videoTitle)}*` : '', result.videoDuration ? `⏱️ ${clean(String(result.videoDuration))}` : ''].filter(Boolean).join('\n')
      const parts = tool === 'transcribeYoutube'
         ? [transcript && `*Transkrip:*\n${transcript}`, summary && `*Ringkasan:*\n${summary}`]
         : [summary && `*Ringkasan:*\n${summary}`, transcript && transcript !== summary && `*Transkrip:*\n${transcript}`]
      const body = parts.filter(Boolean).join('\n\n')
      return body ? `${head}\n\n${body}` : ''
   }
   if (tool === 'notes') {
      const sections = (Array.isArray(result.sections) ? result.sections : []).map(section => clean(section?.content ?? section?.text)).filter(Boolean)
      const body = sections.length ? sections.map((content, i) => `*Bagian ${i + 1}*\n${content}`).join('\n\n') : clean(result.text) || clean(result.content)
      return body ? `${title}\n\n${body}` : ''
   }
   if (tool === 'flashcards') {
      const cards = (Array.isArray(result.cards) ? result.cards : []).filter(card => clean(card?.question) || clean(card?.answer))
      if (!cards.length) return clean(result.content) ? `${title}\n\n${clean(result.content)}` : ''
      return `${title}\n\n` + cards.map((card, i) => [
         `*${i + 1}. ❓ ${clean(card.question)}*`,
         clean(card.answer) && `💡 ${clean(card.answer)}`,
         subjectsLine(card.subjects)
      ].filter(Boolean).join('\n')).join('\n\n')
   }
   if (Array.isArray(result.questions) && result.questions.length) return formatQuiz(tool, result)
   const content = clean(result.content) || clean(result.text)
   return content ? `${title}\n\n${content}` : ''
}

// Split long output at paragraph/line/word boundaries; never silently truncate.
export const splitMindgraspMessage = (text, limit = MESSAGE_LIMIT) => {
   const max = Math.max(200, limit - 24) // room for the part marker
   const chunks = []
   let rest = String(text || '').trim()
   while (rest.length > max) {
      let cut = rest.lastIndexOf('\n\n', max)
      if (cut < max * 0.5) cut = rest.lastIndexOf('\n', max)
      if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max)
      if (cut <= 0) cut = max
      chunks.push(rest.slice(0, cut).trim())
      rest = rest.slice(cut).trim()
   }
   if (rest) chunks.push(rest)
   if (chunks.length <= 1) return chunks
   return chunks.map((chunk, i) => `📄 *Bagian ${i + 1}/${chunks.length}*\n\n${chunk}`)
}

const QUOTA_NOTE = '⚠️ Input (teks/URL/file) dikirim ke Mindgrasp untuk diproses. Kuota guest Mindgrasp hanya 2x per tool per 24 jam dan terikat IP bot yang dipakai bersama, jadi bisa cepat habis.'
export const mindgraspMenuText = (prefix = '.') => [
   '🧠 *Mindgrasp — Tool Belajar AI*',
   '',
   ...Object.values(MINDGRASP_TOOLS).map(tool => `• ${prefix}${tool.command} — ${tool.label}`),
   '',
   'Cara pakai: kirim teks/URL setelah perintah, balas (reply) pesan teks/file dengan perintahnya, atau kirim file dengan caption perintah. Opsi: --lang en untuk bahasa hasil (default id); --jumlah 10 untuk quizmaker/soal/latihan.',
   QUOTA_NOTE,
   '🔍 Catatan: .plagiat adalah ulasan orisinalitas oleh AI, bukan pengecekan ke database plagiarisme.'
].join('\n')

export const mindgraspUsage = (tool, prefix = '.', command) => {
   const meta = MINDGRASP_TOOLS[tool]
   const cmd = command || meta.command
   const lines = [
      `${meta.title} — ${meta.label}`,
      '',
      `Contoh: ${prefix}${cmd} ${meta.example}`
   ]
   if (tool === 'transcribeYoutube') {
      lines.push(`Hanya menerima URL YouTube (watch/shorts/live/youtu.be); file dan teks biasa tidak didukung. Bisa juga membalas pesan berisi URL YouTube dengan ${prefix}${cmd}.`)
   } else {
      lines.push(
         `Bisa juga: balas (reply) pesan teks/URL/file dengan ${prefix}${cmd}, atau kirim file (pdf, docx, pptx, txt, epub, gambar, audio, video; maks. 20 MB) dengan caption ${prefix}${cmd}.`,
         'Jika membalas file sambil menulis teks singkat, file-nya yang diproses dan teks itu dianggap instruksi, bukan input.'
      )
   }
   lines.push(`Opsi: --lang en untuk bahasa hasil (default id)${meta.quantity ? ', --jumlah 10 untuk jumlah soal (1–20)' : ''}. Contoh: ${prefix}${cmd} ${meta.example} --lang en${meta.quantity ? ' --jumlah 10' : ''}`)
   if (tool === 'plagiarismReview')
      lines.push('🔍 Hasilnya ulasan orisinalitas oleh AI, bukan pengecekan ke database plagiarisme.')
   lines.push(QUOTA_NOTE)
   return lines.join('\n')
}

const safeReact = async (m, emoji) => { try { await m.react?.(emoji) } catch { /* reaksi gagal tidak menggagalkan */ } }
const fileSize = meta => {
   const value = meta?.fileLength
   if (typeof value === 'number') return value
   if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
   if (value && typeof value === 'object' && Number.isFinite(value.low)) return value.low + (value.high || 0) * 2 ** 32
   return null
}
const safeFileName = (name, extension) => {
   const base = String(name || '').split(/[\\/]/).pop().replace(/[^\w.\- ]+/g, '_').trim().slice(0, 100)
   const stem = base.replace(/\.[^.]*$/, '').trim() || 'mindgrasp-input'
   return `${stem}.${extension}`
}

export default {
   command: MINDGRASP_VISIBLE_COMMANDS,
   hidden: MINDGRASP_HIDDEN_COMMANDS,
   category: 'ai',
   limit: 1,
   async run(m, { sock, db, user, isPartner, text = '', command = '', isPrefix = '.' } = {}) {
      const prefix = isPrefix || '.'
      const cmd = String(command || '').toLowerCase()
      const tool = MINDGRASP_COMMAND_TOOLS[cmd] || 'menu'

      if (tool === 'menu') {
         const wanted = String(text || '').trim().toLowerCase().replace(/^\./, '')
         const wantedTool = MINDGRASP_COMMAND_TOOLS[wanted]
         if (wantedTool && wantedTool !== 'menu') return m.reply(mindgraspUsage(wantedTool, prefix, wanted))
         const fallbackText = mindgraspMenuText(prefix)
         if (typeof sock?.sendList !== 'function') return m.reply(fallbackText)
         const row = key => {
            const meta = MINDGRASP_TOOLS[key]
            return { title: `${prefix}${meta.command}`, description: meta.label, id: `${prefix}${meta.command}` }
         }
         try {
            return await sock.sendList(m.chat, {
               header: '🧠 Mindgrasp',
               title: 'Pilih tool belajar',
               text: `Pilih tool, lalu kirim teks/URL atau balas file dengan perintahnya.\n\n${QUOTA_NOTE}\n🔍 .plagiat = ulasan orisinalitas AI, bukan cek database plagiarisme.`,
               footer: 'Mindgrasp guest • kuota 2x/tool/24 jam per IP bot',
               sections: [
                  { title: '📝 Ringkasan & Catatan', rows: ['summarize', 'notes', 'transcribeYoutube', 'flashcards'].map(row) },
                  { title: '❓ Kuis & Latihan', rows: ['quiz', 'questionGenerator', 'practiceTest'].map(row) },
                  { title: '✍️ Tulis & Perbaiki', rows: ['paraphrase', 'grammarCheck', 'plagiarismReview', 'academicWriter', 'essayWriter', 'thesisGenerator'].map(row) },
                  { title: '🏠 Bantu Belajar', rows: ['homeworkHelper', 'mathSolver'].map(row) }
               ],
               fallbackText,
               quoted: m
            })
         } catch (error) {
            reportError('Mindgrasp menu', error)
            return m.reply(fallbackText)
         }
      }

      let parsed
      try { parsed = parseMindgraspArgs(text) }
      catch (error) { return m.reply(`❌ ${error.message}\n\n${mindgraspUsage(tool, prefix, cmd)}`) }

      // A quoted/current media file wins over argument text: short text typed
      // while replying to a file is an instruction, not the tool input.
      const q = (m.quoted?.url || m.quoted?.directPath) ? m.quoted : m
      const meta = q?.msg || q || {}
      const mimetype = clean(meta.mimetype).split(';')[0].toLowerCase()
      const hasMedia = typeof q?.download === 'function' && Boolean(mimetype || meta.fileName) && (q !== m || Boolean(m.msg?.mimetype || m.msg?.fileName))
      const maxBytes = Math.min(MAX_FILE_BYTES, downloadLimit())
      let file = null
      if (hasMedia) {
         if (tool === 'transcribeYoutube')
            return m.reply(`❌ ${prefix}${cmd} hanya menerima URL YouTube, bukan file.\n\n${mindgraspUsage(tool, prefix, cmd)}`)
         const namedExtension = clean(meta.fileName).split('.').pop()?.toLowerCase()
         const extension = MINDGRASP_FILE_EXTENSIONS.includes(namedExtension) ? namedExtension : MIME_EXTENSIONS[mimetype]
         if (!extension || !MINDGRASP_FILE_EXTENSIONS.includes(extension))
            return m.reply(`❌ Jenis file tidak didukung Mindgrasp. Format yang diterima: ${MINDGRASP_FILE_EXTENSIONS.join(', ')}.`)
         const knownSize = fileSize(meta)
         if (knownSize !== null && knownSize > maxBytes)
            return m.reply(`❌ File terlalu besar (${(knownSize / 1024 / 1024).toFixed(1)} MB). Maksimal ${(maxBytes / 1024 / 1024).toFixed(0)} MB untuk Mindgrasp.`)
         file = { q, extension, name: safeFileName(meta.fileName, extension), contentType: mimetype || undefined }
      }

      let input = parsed.input
      if (!file && !input) input = clean(m.quoted?.body) || clean(m.quoted?.text)
      if (!file && !input) return m.reply(mindgraspUsage(tool, prefix, cmd))
      if (tool === 'transcribeYoutube') {
         const url = input.match(/https?:\/\/[^\s<>]+/i)?.[0]?.replace(/[),.!?]+$/, '') || ''
         if (!YOUTUBE_URL.test(url))
            return m.reply(`❌ ${prefix}${cmd} hanya menerima URL YouTube yang valid (youtube.com/watch, /shorts, /live, atau youtu.be).\n\n${mindgraspUsage(tool, prefix, cmd)}`)
         input = url
      }

      await safeReact(m, '🕒')
      // Job persisten sebelum task dibuat: task_id provider dicatat lewat
      // onTaskCreated, jadi restart cukup melanjutkan polling task yang
      // sama. Input teks sangat panjang tidak muat payload job; fitur
      // tetap jalan tanpa pemulihan untuk kasus itu.
      let job = null
      if (db && String(input || '').length <= 60000) {
         try {
            job = await createJob(db, {
               type: 'mindgrasp',
               payload: {
                  tool, input: file ? '' : input, language: parsed.language,
                  quantity: parsed.quantity ?? null, hasFile: Boolean(file), taskId: null
               },
               chatJid: m.chat, sender: m.sender,
               limitReserved: isPartner ? 0 : 1,
               limitResetDate: user?.limitResetDate || null
            })
         } catch (error) { reportError('Mindgrasp job', error) }
      }
      try {
         let payload = input
         if (file) {
            let data
            try { data = await file.q.download() }
            catch (error) {
               if (error?.code === 'DOWNLOAD_LIMIT')
                  throw inputError(`File melebihi batas unduhan bot (maks. ${(maxBytes / 1024 / 1024).toFixed(0)} MB untuk Mindgrasp).`)
               throw error
            }
            if (!Buffer.isBuffer(data) && data instanceof Uint8Array) data = Buffer.from(data)
            if (!Buffer.isBuffer(data) || !data.length) throw inputError('File gagal diunduh dari WhatsApp atau kosong. Coba kirim ulang filenya.')
            if (data.length > maxBytes)
               throw inputError(`File terlalu besar (${(data.length / 1024 / 1024).toFixed(1)} MB). Maksimal ${(maxBytes / 1024 / 1024).toFixed(0)} MB untuk Mindgrasp.`)
            payload = { name: file.name, data, ...(file.contentType ? { contentType: file.contentType } : {}) }
         }
         const options = {
            language: parsed.language,
            onTaskCreated: async taskId => {
               if (job) await updateJob(db, job.id, { payload: { taskId } }, { flush: true })
            }
         }
         if (parsed.quantity !== undefined && MINDGRASP_TOOLS[tool].quantity) {
            options.quantity = parsed.quantity
            options.questionCount = parsed.quantity
         }
         const result = await TOOL_FUNCTIONS[tool](payload, options)
         const formatted = formatMindgraspResult(tool, result)
         if (!formatted) {
            await safeReact(m, '❌')
            if (job) await completeJob(db, job.id).catch(() => {})
            return m.reply('❌ Mindgrasp tidak mengembalikan hasil untuk input ini. Coba input lain atau ulangi nanti.')
         }
         for (const chunk of splitMindgraspMessage(formatted)) await m.reply(chunk)
         await safeReact(m, '✅')
         if (job) await completeJob(db, job.id).catch(() => {})
         return undefined
      } catch (error) {
         if (job) await completeJob(db, job.id).catch(() => {})
         await safeReact(m, '❌')
         if (error?.code === 'MINDGRASP_PLUGIN_INPUT') return m.reply(`❌ ${error.message}`)
         if (error instanceof MindgraspError) {
            let message = `❌ ${error.message}`
            if (error.code === 'QUOTA' && !/kuota/i.test(message))
               message += '\nKuota guest Mindgrasp (2x per tool per 24 jam, terikat IP bot bersama) kemungkinan sudah habis; coba lagi nanti.'
            // Retry button only where retrying can help and the short text
            // input is safe to repeat; never for files or exhausted quota.
            const retryable = ['TIMEOUT', 'NETWORK'].includes(error.code) && !file &&
               input.length <= 500 && !input.includes('\n')
            if (retryable && typeof sock?.sendButton === 'function') {
               const retry = `${prefix}${cmd} ${input}${parsed.language !== 'id' ? ` --lang ${parsed.language}` : ''}${parsed.quantity !== undefined && MINDGRASP_TOOLS[tool].quantity ? ` --jumlah ${parsed.quantity}` : ''}`
               const fallbackText = `${message}\n\nCoba lagi: ${retry}`
               try {
                  return await sock.sendButton(m.chat, {
                     text: message,
                     buttons: [{ type: 'reply', displayText: '🔁 Coba lagi', id: retry }],
                     fallbackText,
                     quoted: m
                  })
               } catch (buttonError) {
                  reportError('Mindgrasp retry button', buttonError)
                  return m.reply(fallbackText)
               }
            }
            return m.reply(message)
         }
         reportError('Mindgrasp', error)
         return m.reply('❌ Tool Mindgrasp gagal diproses. Coba lagi nanti.')
      }
   }
}


registerJobHandler('mindgrasp', async (job, ctx) => {
   const { tool, input = '', language = 'id', quantity, hasFile, taskId } = job.payload || {}
   if (!TOOL_FUNCTIONS[tool]) throw new Error('tool Mindgrasp tidak dikenal')
   if (hasFile && !taskId)
      throw new Error('file Mindgrasp hilang saat bot restart sebelum task dibuat, kirim ulang filenya')
   await ctx.sock.sendText(job.chatJid, taskId
      ? '🔄 Bot sempat restart; task Mindgrasp dilanjutkan dari task yang sama…'
      : '🔄 Bot sempat restart; permintaan Mindgrasp diulang (kuota guest bisa terpakai lagi)…')
   const options = { language, resumeTaskId: taskId || undefined }
   if (quantity !== null && quantity !== undefined && MINDGRASP_TOOLS[tool].quantity) {
      options.quantity = quantity
      options.questionCount = quantity
   }
   const result = await TOOL_FUNCTIONS[tool](input, options)
   const formatted = formatMindgraspResult(tool, result)
   if (!formatted) throw new Error('Mindgrasp tidak mengembalikan hasil untuk task ini')
   for (const chunk of splitMindgraspMessage(formatted))
      await ctx.sock.sendText(job.chatJid, chunk)
}, { label: 'Mindgrasp', ttlMs: 6 * 60 * 60 * 1000 })
