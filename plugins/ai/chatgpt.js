// plugins/ai/chatgpt.js — .chatgpt: ChatGPT web memakai cookie akun
// pengguna sendiri (per pengguna, terenkripsi; lihat lib/chatgpt-session.js
// dan lib/scrapers/chatgpt.js). Mode auto hanya membalas di chat tempat
// mode dinyalakan, dengan sesi percakapan milik pengirimnya.
//
// Chat/generate berjalan di background (handler tidak menunggu stream yang
// bisa 5 menit) supaya tidak kena pluginTimeoutMs; limit 1 dipotong manual
// saat mulai dan direfund penuh bila gagal — pola amrender/auto gateway.
import {
   ChatgptError, chatgptMimeForName, createChatgptSession, parseChatgptCookies
} from '../../lib/scrapers/chatgpt.js'
import {
   ChatgptSessionError, chatgptSessionStatus, chatgptState, clearChatgptSession,
   getChatgptSession, setChatgptSession, setChatgptState
} from '../../lib/chatgpt-session.js'
import { downloadLimit } from '../../lib/http.js'
import { reportError } from '../../lib/runtime.js'
import { completeJob, createJob, registerJobHandler } from '../../lib/job-recovery.js'
import { messageOwnedByFeatureSession, registerFeatureSessionProvider } from '../../lib/feature-sessions.js'

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
export const CHATGPT_IDLE_RESET_MS = 6 * 60 * 60 * 1000
const MAX_PROMPT_CHARS = 8000
const MAX_COOKIE_FILE_BYTES = 256 * 1024
const SUBCOMMANDS = ['login', 'akun', 'status', 'logout', 'gambar', 'edit', 'model', 'reset', 'auto', 'help', 'bantuan', 'menu']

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
export { splitText as splitChatgptText }

const mediaSource = m => {
   const quoted = m.quoted?.download ? m.quoted : null
   const source = quoted || (m.download ? m : null)
   if (!source) return null
   const msg = source.msg || source
   const mimetype = msg?.mimetype || source.mimetype || ''
   if (!mimetype) return null
   return { source, mimetype, fileName: msg?.fileName || source.fileName || null }
}

const extensionForMime = mimetype => ({
   'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
   'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'application/pdf': 'pdf',
   'text/plain': 'txt'
}[mimetype] || 'bin')

export const createChatgptPlugin = (deps = {}) => {
   const makeSession = deps.createSession || (options => createChatgptSession(options))
   const now = deps.now || Date.now
   const inFlight = new Set()
   const cooldownUntil = new Map()
   const background = new Set()
   const track = promise => {
      background.add(promise)
      promise.finally(() => background.delete(promise)).catch(() => {})
      return promise
   }
   const whenIdle = async () => { while (background.size) await Promise.allSettled([...background]) }

   const help = prefix => [
      '🤖 *ChatGPT (akun kamu sendiri)*',
      '',
      `${prefix}chatgpt login <cookie> — login di chat pribadi (cookie string Cookie-Editor atau quote file Netscape .txt)`,
      `${prefix}chatgpt <prompt> — chat, konteks nyambung; quote gambar/file untuk lampiran`,
      `${prefix}chatgpt gambar <prompt> — buat gambar`,
      `${prefix}chatgpt edit <prompt> — edit gambar yang di-quote`,
      `${prefix}chatgpt model [nama] — lihat/ganti model`,
      `${prefix}chatgpt reset — mulai percakapan baru`,
      `${prefix}chatgpt auto on/off — mode balas otomatis di chat ini saja`,
      `${prefix}chatgpt akun — status login`,
      `${prefix}chatgpt logout — hapus cookie + sesi dari bot`,
      '',
      '⚠️ Cookie adalah kunci akun ChatGPT-mu: kirim hanya di chat pribadi, jangan bagikan ke siapa pun, hapus pesan cookie setelah login. Cookie disimpan terenkripsi per pengguna dan hanya dipakai ke chatgpt.com untuk akunmu sendiri.',
      'Cara ambil: buka chatgpt.com di browser (sudah login), ekspor cookie dengan Cookie-Editor untuk domain chatgpt.com, lalu tempel hasilnya.'
   ].join('\n')

   // Returns { cookies, state } or null after replying why not.
   const requireLogin = async (m, user, prefix) => {
      let cookies
      try {
         cookies = getChatgptSession(user, m.sender)
      } catch (error) {
         if (error instanceof ChatgptSessionError && error.code === 'SESSION_SECRET_MISSING') {
            await m.reply('❌ sessionSecret belum diatur owner di config.js (string acak minimal 32 karakter), jadi sesi ChatGPT tidak bisa dibaca dengan aman. Minta owner mengaturnya.')
            return null
         }
         clearChatgptSession(user)
         await m.reply(`❌ Sesi ChatGPT tersimpan tidak dapat dibaca dan sudah dihapus. Login ulang di chat pribadi: ${prefix}chatgpt login <cookie>`)
         return null
      }
      if (!cookies) {
         await m.reply(`🔒 Kamu belum login ChatGPT. Login dulu di chat pribadi bot:\n${prefix}chatgpt login <cookie>\nCookie adalah kunci akunmu — jangan kirim di grup dan hapus pesan cookie setelah login.`)
         return null
      }
      return { cookies, state: chatgptState(user) }
   }

   const openSession = (cookies, state) => makeSession({
      cookies,
      conversationId: state.conversationId,
      parentMessageId: state.parentMessageId
   })

   // Persist rotated cookies + conversation state after any server contact.
   const persist = (user, m, session, statePatch = {}) => {
      try { setChatgptSession(user, m.sender, session.cookies.toArray()) } catch { /* secret berubah: sesi lama tetap */ }
      setChatgptState(user, {
         conversationId: session.conversationId ?? null,
         parentMessageId: session.parentMessageId ?? null,
         lastUsedAt: now(),
         ...statePatch
      })
   }

   const handleAuthFailure = async (m, user, prefix) => {
      clearChatgptSession(user)
      await m.reply(`❌ Cookie ChatGPT kamu sudah kedaluwarsa/tidak login lagi, sesi dan mode auto dihapus. Login ulang di chat pribadi: ${prefix}chatgpt login <cookie>`)
   }

   const reserveLimit = (m, context) => {
      const { user, db, isPartner } = context
      if (isPartner) return { ok: true, refund: () => {} }
      const limit = Number.isFinite(user?.limit) ? user.limit : 0
      if (!user || limit < LIMIT_COST) return { ok: false }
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

   const downloadAttachment = async m => {
      const media = mediaSource(m)
      if (!media) return null
      const buffer = await media.source.download()
      if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Media lampiran kosong/gagal diunduh.')
      if (buffer.length > Math.min(downloadLimit(), 32 * 1024 * 1024))
         throw new Error('Media lampiran terlalu besar.')
      const name = media.fileName || `lampiran.${extensionForMime(media.mimetype)}`
      return { data: buffer, name, mimeType: media.mimetype || chatgptMimeForName(name) }
   }

   const sendResult = async (m, context, result, { captionPrefix = '' } = {}) => {
      const { sock } = context
      const images = (result.images ?? []).filter(image => Buffer.isBuffer(image.data) && image.data.length)
      const text = (result.text || '').trim()
      if (images.length) {
         for (const [index, image] of images.entries()) {
            const caption = index === 0
               ? [captionPrefix, text].filter(Boolean).join('\n').slice(0, 1000)
               : ''
            await sock.sendMedia(m.chat, image.data, caption, m, { mimetype: image.mimeType || 'image/png' })
         }
         if (text.length > 1000)
            for (const chunk of splitText(text)) await m.reply(chunk)
         return
      }
      const chunks = splitText(text || '(ChatGPT tidak memberikan teks)')
      for (const [index, chunk] of chunks.entries())
         await m.reply(chunks.length > 1 ? `${chunk}\n\n(${index + 1}/${chunks.length})` : chunk)
   }

   // Shared chat execution for command + passive auto mode.
   // prepaidJobId: pemulihan setelah restart — limit sudah direservasi job
   // persisten, jadi tidak dipotong lagi dan refund menjadi urusan framework.
   const executeChat = async (m, context, { prompt, mode = 'chat', prefix = '.', prepaidJobId = null }) => {
      const { user, db } = context
      const login = await requireLogin(m, user, prefix)
      if (!login) return false
      const flightKey = m.sender || m.chat
      if (inFlight.has(flightKey)) {
         await m.reply('Tunggu sebentar, permintaan ChatGPT sebelumnya masih diproses.')
         return false
      }
      const reservation = prepaidJobId
         ? { ok: true, refund: () => {} }
         : reserveLimit(m, context)
      if (!reservation.ok) {
         await m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}) untuk memakai ChatGPT. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
         return false
      }
      inFlight.add(flightKey)
      // Catat job persisten sebelum menghubungi ChatGPT: restart di tengah
      // stream tidak menghilangkan permintaan. Payload hanya prompt+mode;
      // cookie tetap terenkripsi di record user, tidak masuk job. Lampiran
      // media tidak bisa disimpan, jadi job berlampiran ditandai jujur.
      let jobId = prepaidJobId
      if (!jobId) {
         try {
            const job = await createJob(context.db, {
               type: 'chatgpt',
               payload: { prompt: String(prompt).slice(0, MAX_PROMPT_CHARS), mode, prefix, hasAttachment: Boolean(mediaSource(m)) },
               chatJid: m.chat, sender: m.sender,
               limitReserved: context.isPartner ? 0 : LIMIT_COST,
               limitResetDate: user?.limitResetDate || null
            })
            jobId = job.id
         } catch (error) { reportError('ai chatgpt job', error) }
      }
      let autoReset = false
      try {
         await m.react('🕒').catch(() => {})
         const state = login.state
         if (state.conversationId && state.lastUsedAt && now() - state.lastUsedAt > CHATGPT_IDLE_RESET_MS) {
            state.conversationId = null
            state.parentMessageId = null
            autoReset = true
         }
         const session = openSession(login.cookies, state)
         let result
         try {
            if (mode === 'gambar') {
               result = await session.generateImage(prompt.slice(0, MAX_PROMPT_CHARS), { model: state.model })
            } else if (mode === 'edit') {
               const attachment = await downloadAttachment(m)
               if (!attachment) throw new Error('Quote gambar yang mau diedit dulu.')
               result = await session.editImage(prompt.slice(0, MAX_PROMPT_CHARS), attachment, { model: state.model })
            } else {
               const attachment = await downloadAttachment(m).catch(error => {
                  if (/terlalu besar|kosong/.test(error.message)) throw error
                  return null
               })
               const attachments = attachment ? [await session.uploadFile(attachment)] : []
               result = await session.chat(prompt.slice(0, MAX_PROMPT_CHARS), { model: state.model, attachments })
               const withImages = (result.images ?? []).filter(image => image.fileId)
               if (withImages.length)
                  result.images = await Promise.all(withImages.slice(0, 4).map(async image => ({
                     ...image, ...(await session.downloadFile(image.fileId))
                  })))
            }
         } catch (error) {
            persist(user, m, session)
            db?.requestWrite?.()
            throw error
         }
         persist(user, m, session)
         db?.requestWrite?.()
         if (autoReset)
            await m.reply('ℹ️ Sesi ChatGPT otomatis direset karena lebih dari 6 jam tidak dipakai. Mulai percakapan baru.')
         await sendResult(m, context, result, {
            captionPrefix: mode === 'gambar' ? '🎨 Hasil gambar ChatGPT' : mode === 'edit' ? '🎨 Hasil edit ChatGPT' : ''
         })
         await m.react('✅').catch(() => {})
         if (jobId && !prepaidJobId) await completeJob(context.db, jobId).catch(() => {})
         return true
      } catch (error) {
         reservation.refund()
         if (jobId && !prepaidJobId) await completeJob(context.db, jobId).catch(() => {})
         await m.react('❌').catch(() => {})
         if (error instanceof ChatgptError && error.code === 'CHATGPT_UNAUTHORIZED') {
            await handleAuthFailure(m, user, prefix)
            db?.requestWrite?.()
            return false
         }
         if (error instanceof ChatgptError || /lampiran|Quote gambar/.test(error?.message || ''))
            await m.reply(`❌ ${error.message} Limit tidak terpotong.`)
         else {
            reportError('ai chatgpt', error)
            await m.reply('❌ Terjadi kesalahan saat menghubungi ChatGPT. Limit tidak terpotong.')
         }
         return false
      } finally {
         inFlight.delete(flightKey)
         if (!context.isPartner) cooldownUntil.set(flightKey, now() + COOLDOWN_MS)
      }
   }

   const commandHandler = {
      command: 'chatgpt',
      hidden: ['gpt'],
      category: 'ai',
      limit: false, // manual: background + refund, subcommand akun gratis
      async run(m, context) {
         const { user, db, isPrefix } = context
         const prefix = isPrefix || '.'
         const input = (context.text || '').trim()
         const [firstWord = '', ...restWords] = input.split(/\s+/).filter(Boolean)
         const subcommand = firstWord.toLowerCase()
         const rest = input.slice(firstWord.length).trim()
         const isGroupChat = Boolean(m.isGroup)

         if (!input && !mediaSource(m)) return m.reply(help(prefix))
         if (['help', 'bantuan', 'menu'].includes(subcommand)) return m.reply(help(prefix))

         if (['login', 'akun', 'status', 'logout'].includes(subcommand)) {
            if (isGroupChat)
               return m.reply(`🔒 Perintah akun ChatGPT hanya bisa di chat pribadi, demi keamanan sesimu. Chat bot secara pribadi lalu gunakan ${prefix}chatgpt ${subcommand}${subcommand === 'login' ? ' <cookie>' : ''}. Jangan pernah mengirim cookie di grup.`)
            if (!user || typeof user !== 'object')
               return m.reply('❌ Data pengguna tidak tersedia, jadi sesi ChatGPT tidak bisa dikelola saat ini.')
            if (subcommand === 'logout') {
               const removed = clearChatgptSession(user)
               if (removed) db?.requestWrite?.()
               await m.react(removed ? '✅' : '❌').catch(() => {})
               return m.reply(removed
                  ? '✅ Cookie, sesi, dan mode auto ChatGPT kamu sudah dihapus dari bot.'
                  : 'ℹ️ Kamu memang belum login ChatGPT, jadi tidak ada sesi yang dihapus.')
            }
            if (subcommand === 'akun' || subcommand === 'status') {
               const status = chatgptSessionStatus(user)
               if (!status.loggedIn)
                  return m.reply(`👤 Kamu belum login ChatGPT. Login di chat pribadi: ${prefix}chatgpt login <cookie>`)
               const state = chatgptState(user)
               return m.reply([
                  '✅ Kamu login ChatGPT.',
                  `Model: ${state.model}`,
                  `Mode auto: ${state.autoReply ? `aktif di chat ini${state.autoReply.chatJid === m.chat ? '' : ' (chat lain)'}` : 'mati'}`,
                  `Sesi percakapan: ${state.conversationId ? 'berlanjut' : 'baru'}`,
                  state.lastUsedAt ? `Terakhir dipakai: ${new Date(state.lastUsedAt).toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta' })}` : null,
                  `Logout: ${prefix}chatgpt logout`
               ].filter(Boolean).join('\n'))
            }
            // login: cookie string argumen, atau file Netscape yang di-quote/dikirim
            let cookieText = rest
            if (!cookieText) {
               const media = mediaSource(m)
               if (media) {
                  const buffer = await media.source.download().catch(() => null)
                  if (Buffer.isBuffer(buffer) && buffer.length && buffer.length <= MAX_COOKIE_FILE_BYTES)
                     cookieText = buffer.toString('utf8')
               }
            }
            if (!cookieText)
               return m.reply(`👉🏻 *Contoh*: ${prefix}chatgpt login <cookie>\nTempel cookie string dari Cookie-Editor (domain chatgpt.com), atau kirim/quote file Netscape .txt sambil caption itu. Cookie adalah kunci akun: jangan bagikan ke siapa pun dan hapus pesan cookie setelah login.`)
            if (cookieText.length > MAX_COOKIE_FILE_BYTES)
               return m.reply('❌ Cookie terlalu besar. Ekspor ulang hanya cookie domain chatgpt.com.')
            const cookies = parseChatgptCookies(cookieText)
            if (!cookies.length)
               return m.reply('❌ Tidak ada cookie chatgpt.com/openai.com yang valid di kiriman itu. Ekspor cookie dari chatgpt.com (sudah login) lalu coba lagi.')
            await m.react('🕒').catch(() => {})
            const session = makeSession({ cookies })
            try {
               await session.ensureAuth()
            } catch (error) {
               await m.react('❌').catch(() => {})
               if (error instanceof ChatgptError && error.code === 'CHATGPT_UNAUTHORIZED')
                  return m.reply('❌ Cookie itu tidak lagi login ke ChatGPT. Buka chatgpt.com, pastikan sudah login, ekspor ulang cookie-nya, lalu coba lagi. Sesi lama (kalau ada) tidak diubah.')
               reportError('ai chatgpt login', error)
               return m.reply('❌ Gagal memverifikasi cookie ke ChatGPT (jaringan/rate limit). Coba lagi nanti; sesi lama tidak diubah.')
            }
            try {
               setChatgptSession(user, m.sender, session.cookies.toArray())
            } catch (error) {
               await m.react('❌').catch(() => {})
               if (error instanceof ChatgptSessionError && error.code === 'SESSION_SECRET_MISSING')
                  return m.reply('❌ sessionSecret belum diatur owner di config.js (string acak minimal 32 karakter), jadi sesi tidak bisa disimpan dengan aman dan tidak disimpan. Minta owner mengaturnya lalu coba lagi.')
               throw error
            }
            setChatgptState(user, { ...chatgptState(user), lastUsedAt: now() })
            db?.requestWrite?.()
            await m.react('✅').catch(() => {})
            return m.reply(`✅ Login ChatGPT berhasil, cookie tersimpan terenkripsi untuk akunmu. Segera hapus pesan berisi cookie tadi.\nCoba: ${prefix}chatgpt Halo! atau nyalakan mode balas otomatis: ${prefix}chatgpt auto on`)
         }

         if (subcommand === 'reset') {
            const login = await requireLogin(m, user, prefix)
            if (!login) return
            setChatgptState(user, { conversationId: null, parentMessageId: null, lastUsedAt: now() })
            db?.requestWrite?.()
            await m.react('✅').catch(() => {})
            return m.reply('✅ Sesi percakapan ChatGPT direset. Pesan berikutnya mulai konteks baru; cookie tetap login.')
         }

         if (subcommand === 'auto') {
            const action = restWords[0]?.toLowerCase()
            if (!['on', 'off'].includes(action))
               return m.reply(`👉🏻 *Contoh*: ${prefix}chatgpt auto on\nMode auto membalas otomatis hanya di chat ini, memakai sesi ChatGPT kamu. Di grup hanya merespons mention/quote bot.`)
            if (action === 'off') {
               const state = chatgptState(user)
               if (!state.autoReply) return m.reply('ℹ️ Mode auto ChatGPT memang sedang mati.')
               setChatgptState(user, { autoReply: null })
               db?.requestWrite?.()
               return m.reply('✅ Mode auto ChatGPT dimatikan.')
            }
            const login = await requireLogin(m, user, prefix)
            if (!login) return
            setChatgptState(user, { autoReply: { chatJid: m.chat, enabledAt: now() } })
            db?.requestWrite?.()
            await m.react('✅').catch(() => {})
            return m.reply(isGroupChat
               ? '✅ Mode auto ChatGPT aktif di grup ini. Mention atau quote bot untuk dibalas memakai sesi ChatGPT kamu. Matikan dengan .chatgpt auto off'
               : '✅ Mode auto ChatGPT aktif di chat ini. Kirim pesan apa pun (teks/gambar/file) untuk dibalas otomatis. Matikan dengan .chatgpt auto off')
         }

         if (subcommand === 'model') {
            const login = await requireLogin(m, user, prefix)
            if (!login) return
            const session = openSession(login.cookies, login.state)
            try {
               await m.react('🕒').catch(() => {})
               const { models, defaultModel } = await session.listModels()
               persist(user, m, session)
               db?.requestWrite?.()
               const wanted = rest.trim()
               if (!wanted) {
                  const lines = models.slice(0, 30).map(model =>
                     `${model.slug === login.state.model ? '✅' : '•'} ${model.slug} — ${model.title}`)
                  return m.reply([
                     `🤖 Model ChatGPT akunmu (sekarang: ${login.state.model}${defaultModel ? `, default akun: ${defaultModel}` : ''})`,
                     ...lines,
                     '',
                     `Ganti: ${prefix}chatgpt model <nama> (atau auto)`
                  ].join('\n'))
               }
               if (wanted !== 'auto' && !models.some(model => model.slug === wanted))
                  return m.reply(`❌ Model "${wanted}" tidak tersedia untuk akunmu. Lihat daftar: ${prefix}chatgpt model`)
               setChatgptState(user, { model: wanted })
               db?.requestWrite?.()
               await m.react('✅').catch(() => {})
               return m.reply(`✅ Model ChatGPT diganti ke ${wanted}.`)
            } catch (error) {
               await m.react('❌').catch(() => {})
               if (error instanceof ChatgptError && error.code === 'CHATGPT_UNAUTHORIZED') {
                  await handleAuthFailure(m, user, prefix)
                  db?.requestWrite?.()
                  return
               }
               reportError('ai chatgpt model', error)
               return m.reply('❌ Gagal mengambil daftar model ChatGPT. Coba lagi nanti.')
            }
         }

         if (subcommand === 'gambar' || subcommand === 'edit') {
            if (!rest) return m.reply(`👉🏻 *Contoh*: ${prefix}chatgpt ${subcommand} kucing astronot di bulan${subcommand === 'edit' ? ' (sambil quote gambar)' : ''}`)
            track(executeChat(m, context, { prompt: rest, mode: subcommand, prefix }))
            return
         }

         // Chat biasa: seluruh input adalah prompt (termasuk kata pertama
         // yang bukan subcommand).
         const prompt = SUBCOMMANDS.includes(subcommand) ? rest : input
         if (!prompt && !mediaSource(m)) return m.reply(help(prefix))
         track(executeChat(m, context, {
            prompt: prompt || 'Jelaskan media ini.',
            mode: 'chat',
            prefix
         }))
      }
   }

   const passiveHandler = {
      async run(m, context) {
         const { user, isPrefix } = context
         if (m.fromMe || m.isStatus) return
         if (m.isHasPrefix) return // command bot lain / tidak dikenal: jangan balas
         const state = chatgptState(user)
         if (!state.autoReply || state.autoReply.chatJid !== m.chat) return
         if (!chatgptSessionStatus(user).loggedIn) return
         if (m.isGroup) {
            const botIds = [context.sock?.user?.decodedId, context.sock?.user?.decodedLid, context.sock?.user?.id].filter(Boolean)
            const mentioned = (m.mentionedJid ?? []).some(jid => botIds.includes(jid))
            const quotedBot = Boolean(m.quoted?.fromMe) ||
               botIds.includes(m.quoted?.sender) || botIds.includes(m.quoted?.senderLid)
            if (!mentioned && !quotedBot) return
         }
         // Passive ini termuat sebelum pemilik sesi (busuu/capcut/
         // duolingo/amrender): gas/jawaban learn/foto sesi aktif bukan
         // prompt ChatGPT, mengalah supaya pemilik sesi yang menjawab.
         if (messageOwnedByFeatureSession({
            m, user, group: context.group, setting: context.setting,
            db: context.db, body: context.body
         }, { excludeIds: ['chatgpt-auto', 'chatgpt'] })) return
         const flightKey = m.sender || m.chat
         if (inFlight.has(flightKey)) return
         if (!context.isPartner && (cooldownUntil.get(flightKey) || 0) > now()) return
         const text = (context.body || '').trim()
         const media = mediaSource(m)
         if (!text && !media) return
         const prompt = text.replace(/@\d{5,16}/g, '').trim() || 'Jelaskan media ini.'
         track(executeChat(m, context, { prompt, mode: 'chat', prefix: isPrefix || '.' }))
         return true // consumed: agent must not double-reply
      }
   }

   // Pemulihan setelah restart: jalankan ulang permintaan sekali memakai
   // sesi terenkripsi user. Konteks percakapan bisa maju satu langkah bila
   // request lama sebenarnya sempat terkirim sebelum bot mati — hasil
   // tetap dikirim dan tidak ada limit ganda.
   const resumeJob = async (job, ctx) => {
      const { prompt, mode = 'chat', prefix = '.', hasAttachment } = job.payload || {}
      if (!prompt) throw new Error('prompt ChatGPT tidak tercatat')
      if (hasAttachment)
         throw new Error('lampiran media permintaan ChatGPT hilang saat bot restart, kirim ulang medianya')
      const user = ctx.db?.getUser?.(job.sender)
      if (!user) throw new Error('data pengguna tidak ditemukan')
      const m = {
         chat: job.chatJid, sender: job.sender, isGroup: job.chatJid.endsWith('@g.us'),
         reply: text => ctx.sock.sendText(job.chatJid, text),
         react: async () => {}
      }
      await ctx.sock.sendText(job.chatJid, '🔄 Bot sempat restart; permintaan ChatGPT dilanjutkan…')
      const ok = await executeChat(m, {
         sock: ctx.sock, db: ctx.db, user,
         isPartner: (job.limitReserved || 0) === 0
      }, { prompt, mode, prefix, prepaidJobId: job.id })
      if (!ok) throw Object.assign(new Error('permintaan ChatGPT gagal dilanjutkan'), { silent: true })
   }

   const featureSessionInfo = ({ m, user, prefix = '.' } = {}) => {
      const infos = []
      if (inFlight.has(m?.sender) || inFlight.has(m?.chat))
         infos.push({
            id: 'chatgpt', feature: 'ChatGPT', state: 'job',
            title: 'Permintaan ChatGPT berjalan',
            detail: 'hasil tetap dikirim; jangan kirim prompt yang sama lagi',
            chat: m?.chat, sameChat: true, consumes: false,
            startCommands: [{ names: ['chatgpt', 'gpt'],
               isStart: rest => !/^(akun|status|help|bantuan|menu|logout|auto\s+off)\b/i.test(rest) }],
            commands: { status: `${prefix}chatgpt akun` }
         })
      return infos
   }
   return { commandHandler, passiveHandler, whenIdle, resumeJob, featureSessionInfo }
}

const instance = createChatgptPlugin()
registerJobHandler('chatgpt', instance.resumeJob, { label: 'ChatGPT', ttlMs: 6 * 60 * 60 * 1000 })
registerFeatureSessionProvider('chatgpt', instance.featureSessionInfo)
export default [instance.commandHandler, instance.passiveHandler]
