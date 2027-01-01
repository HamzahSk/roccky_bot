// plugins/ai/xpt.js — .xpt: chat AI multi-model XPT (xpt.chat) dengan
// streaming websocket asli di-edit realtime di satu pesan (thinking
// provider reasoning.available bila ada, tidak dikarang).
// Login/chat KHUSUS premium (kredit akun XPT terpakai, pola .chatgpt):
// - .xpt login: akun temp-mail otomatis (TempMail.id -> generator.email).
//   Catatan jujur: XPT menolak domain temp-mail umum dan form web-nya
//   dilindungi reCAPTCHA, jadi jalur ini bisa gagal dengan error jelas.
// - .xpt login <email> <password>: akun sendiri, chat pribadi saja,
//   password tidak disimpan (hanya token hasil login, terenkripsi).
// - .xpt login token <token>: token uncensai.authToken dari browser.
// Menu gratis; chat limit 1 manual refund bila gagal; partner/owner bebas.
// Sesi percakapan per chat (topic XPT tersimpan per chat), model dipilih
// dari daftar model akun (.xpt model).
import { randomUUID } from 'node:crypto'
import {
   xptChat, xptCreateTopic, xptHistory, xptLoginCode, xptLoginPassword,
   xptParseToken, xptProfile, xptSendCode, xptTopics
} from '../../lib/scrapers/xpt.js'
import { tempMailReceiveCode } from '../../lib/temp-mail.js'
import {
   assertXptSessionSecret, clearXptSession, getXptSession, maskEmail,
   setXptSession, setXptState, xptSessionStatus, xptState
} from '../../lib/xpt-session.js'
import { reportError } from '../../lib/runtime.js'

export const XPT_LIMIT_COST = 1
export const XPT_CREATE_COOLDOWN_MS = 60 * 60 * 1000
export const XPT_ATTEMPT_COOLDOWN_MS = 60 * 1000

export const parseXptCommand = text => {
   const input = String(text || '').trim()
   if (!input) return { sub: 'menu', rest: '' }
   const [first = '', ...restWords] = input.split(/\s+/).filter(Boolean)
   const sub = first.toLowerCase()
   const known = ['menu', 'help', 'bantuan', 'cara', 'login', 'akun', 'status',
      'logout', 'recreate', 'model', 'models', 'chat', 'baru', 'new', 'reset',
      'riwayat', 'history', 'sesi']
   if (known.includes(sub)) return { sub, rest: restWords.join(' ') }
   return { sub: 'chat', rest: input }
}

export const createXptPlugin = (deps = {}) => {
   const api = {
      xptChat, xptCreateTopic, xptHistory, xptLoginCode, xptLoginPassword,
      xptParseToken, xptProfile, xptSendCode, xptTopics, tempMailReceiveCode,
      ...(deps.api || {})
   }
   const now = deps.now || Date.now
   const canUse = ctx => ctx.isOwner || ctx.isPartner || ctx.isPremium

   const usage = (prefix, ctx) => [
      '✨ *XPT — chat AI multi-model (xpt.chat)*',
      '',
      `💬 ${prefix}xpt <pesan> — chat streaming (premium, limit ${XPT_LIMIT_COST})`,
      `🧠 ${prefix}xpt model — daftar/pilih model akun`,
      `🆕 ${prefix}xpt baru — percakapan baru di chat ini`,
      `🗂️ ${prefix}xpt riwayat — percakapan tersimpan di akun`,
      `🔐 ${prefix}xpt login — akun temp-mail otomatis (premium)`,
      `📧 ${prefix}xpt login <email> <password> — akun sendiri, chat pribadi saja`,
      `🎟️ ${prefix}xpt login token <token> — token dari browser, chat pribadi saja`,
      `👤 ${prefix}xpt akun — status + kredit`,
      `♻️ ${prefix}xpt recreate — akun temp-mail baru (maks. 1x/jam setelah berhasil)`,
      `🚪 ${prefix}xpt logout — hapus sesi tersimpan`,
      '',
      canUse(ctx)
         ? 'Sesi tersimpan terenkripsi per pengguna; jawaban di-streaming realtime.'
         : `👑 Login/chat khusus premium — beli di ${prefix}buyprem.`
   ].join('\n')

   const sendButtons = async (m, sock, { text, header, footer, buttons }) => {
      if (typeof sock?.sendButton === 'function' && buttons?.length) {
         try {
            return await sock.sendButton(m.chat, {
               text, header, footer, buttons, fallbackText: text, quoted: m
            })
         } catch { /* teks biasa */ }
      }
      return sock.sendText(m.chat, text, m)
   }
   const sendList = async (m, sock, { title, text, buttonText, footer, rows, fallbackText }) => {
      if (typeof sock?.sendList === 'function' && rows?.length) {
         try {
            return await sock.sendList(m.chat, {
               title, text, buttonText, footer,
               sections: [{ title: title.slice(0, 24), rows }],
               quoted: m, fallbackText
            })
         } catch { /* teks biasa */ }
      }
      return m.reply(fallbackText)
   }

   const premiumGate = (m, prefix) => m.reply([
      '👑 *Login/chat XPT khusus pengguna premium.*',
      `Beli/perpanjang premium di ${prefix}buyprem (pilih paket, hubungi owner, diaktifkan manual), lalu coba lagi.`
   ].join('\n'))

   const reserveLimit = (user, db, cost, bypass) => {
      if (bypass) return { ok: true, refund: () => {} }
      if (!user || !(Number(user.limit) >= cost)) return { ok: false, refund: () => {} }
      user.limit -= cost
      const resetDate = user.limitResetDate
      db?.requestWrite?.()
      let refunded = false
      return {
         ok: true,
         refund: () => {
            if (refunded) return
            refunded = true
            if (user.limitResetDate === resetDate) {
               user.limit += cost
               db?.requestWrite?.()
            }
         }
      }
   }

   const menu = (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      return sendButtons(m, ctx.sock, {
         text: usage(prefix, ctx),
         header: '✨ XPT', footer: 'Chat AI • Streaming • Premium',
         buttons: [
            { type: 'reply', displayText: '🔐 Login temp-mail', id: `${prefix}xpt login` },
            { type: 'reply', displayText: '🧠 Model', id: `${prefix}xpt model` },
            { type: 'reply', displayText: '👤 Akun saya', id: `${prefix}xpt akun` },
            { type: 'reply', displayText: '❓ Cara pakai', id: `${prefix}xpt cara` }
         ]
      })
   }

   const saveLogin = async (m, ctx, { token, email, method }) => {
      const profile = await api.xptProfile(token)
      setXptSession(ctx.user, m.sender, {
         token, email: email || profile.email, method,
         fingerprint: randomUUID(), name: profile.name, createdAt: now()
      })
      ctx.db?.requestWrite?.()
      return profile
   }

   const loginTempMail = async (m, ctx, { recreate = false } = {}) => {
      const prefix = ctx.isPrefix || '.'
      assertXptSessionSecret()
      const bypass = ctx.isOwner || ctx.isPartner
      const state = xptState(ctx.user)
      if (!bypass && state.lastSuccessCreateAt &&
            now() - state.lastSuccessCreateAt < XPT_CREATE_COOLDOWN_MS) {
         const minutes = Math.ceil((XPT_CREATE_COOLDOWN_MS - (now() - state.lastSuccessCreateAt)) / 60000)
         return m.reply(`⏳ Akun temp-mail XPT baru berhasil dibuat; pembuatan berikutnya dibatasi 1x/jam. Coba lagi sekitar ${minutes} menit, atau login email+password/token sendiri (chat pribadi).`)
      }
      if (!bypass && state.lastAttemptAt &&
            now() - state.lastAttemptAt < XPT_ATTEMPT_COOLDOWN_MS) {
         const seconds = Math.ceil((XPT_ATTEMPT_COOLDOWN_MS - (now() - state.lastAttemptAt)) / 1000)
         return m.reply(`⏳ Percobaan login temp-mail XPT terlalu berdekatan. Coba lagi sekitar ${seconds} detik.`)
      }
      setXptState(ctx.user, { lastAttemptAt: now() })
      ctx.db?.requestWrite?.()
      await m.react?.('🕒').catch(() => {})
      const progress = await ctx.sock.sendText(m.chat,
         '📬 Membuat inbox sementara dan meminta kode verifikasi XPT…', m)
      const edit = async text => {
         try { await ctx.sock.sendMessage(m.chat, { text, edit: progress.key }) }
         catch { /* progres opsional */ }
      }
      try {
         const { email, code } = await api.tempMailReceiveCode(
            address => api.xptSendCode(address),
            {
               timeoutMs: 120000,
               onProgress: (label, stage) => {
                  if (stage === 'wait') edit(`📩 Kode verifikasi diminta ke inbox ${label}. Menunggu OTP masuk…`)
                  else if (stage === 'inbox') edit(`📬 Membuat inbox sementara ${label}…`)
               }
            })
         const login = await api.xptLoginCode(email, code)
         const profile = await saveLogin(m, ctx, { token: login.token, email, method: 'temp-mail' })
         setXptState(ctx.user, { lastSuccessCreateAt: now() })
         ctx.db?.requestWrite?.()
         await edit([
            `✅ *Login XPT berhasil* (${recreate ? 'akun baru' : 'temp-mail'}${login.isNewUser ? ', akun dibuat otomatis' : ''})`,
            `📧 Email: ${maskEmail(email)}`,
            profile.creditBalance != null ? `🪙 Kredit: ${profile.creditBalance}` : null,
            '',
            `💬 Coba: ${prefix}xpt halo, kamu model apa?`
         ].filter(Boolean).join('\n'))
      } catch (error) {
         await edit(`❌ Login temp-mail XPT gagal: ${error.message}\nCooldown 1 jam tidak berlaku untuk percobaan gagal. Alternatif: ${prefix}xpt login <email> <password> atau ${prefix}xpt login token <token> (chat pribadi).`)
      }
      return progress
   }

   const loginOwn = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      if (!m.isPrivate && !ctx.isPrivate)
         return m.reply('🔒 Login email/password/token XPT hanya di chat pribadi bot, jangan di grup.')
      assertXptSessionSecret()
      const tokenMatch = rest.match(/^token\s+([\s\S]+)$/i)
      if (tokenMatch) {
         const token = api.xptParseToken(tokenMatch[1])
         const profile = await saveLogin(m, ctx, { token, method: 'token' })
         return m.reply([
            '✅ *Login XPT berhasil* (token sendiri)',
            profile.email ? `📧 Email: ${maskEmail(profile.email)}` : null,
            profile.creditBalance != null ? `🪙 Kredit: ${profile.creditBalance}` : null,
            '', `💬 Coba: ${prefix}xpt halo`
         ].filter(Boolean).join('\n'))
      }
      const [email, ...passwordParts] = rest.split(/\s+/)
      const password = passwordParts.join(' ')
      if (!email || !password)
         return m.reply(`Format: ${prefix}xpt login <email> <password> atau ${prefix}xpt login token <token> (chat pribadi). Password tidak disimpan, hanya token sesi terenkripsi.`)
      const login = await api.xptLoginPassword(email, password)
      const profile = await saveLogin(m, ctx, { token: login.token, email, method: 'password' })
      return m.reply([
         '✅ *Login XPT berhasil* (email+password)',
         `📧 Email: ${maskEmail(email)}`,
         profile.creditBalance != null ? `🪙 Kredit: ${profile.creditBalance}` : null,
         '', `💬 Coba: ${prefix}xpt halo`
      ].filter(Boolean).join('\n'))
   }

   const needSession = (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      return sendButtons(m, ctx.sock, {
         text: `🔐 Kamu belum login XPT.\n\nLogin temp-mail otomatis: ${prefix}xpt login\nAtau akun sendiri di chat pribadi: ${prefix}xpt login <email> <password>`,
         header: '✨ XPT', footer: 'Belum login',
         buttons: [{ type: 'reply', displayText: '🔐 Login temp-mail', id: `${prefix}xpt login` }]
      })
   }

   const account = async (m, ctx) => {
      const status = xptSessionStatus(ctx.user)
      if (!status.loggedIn) return needSession(m, ctx)
      const prefix = ctx.isPrefix || '.'
      let profile
      try {
         profile = await api.xptProfile(getXptSession(ctx.user, m.sender).token)
      } catch (error) {
         return m.reply(`⚠️ Sesi XPT tersimpan (${status.method || 'login'}${status.maskedEmail ? `, ${status.maskedEmail}` : ''}) tapi tidak bisa diverifikasi: ${error.message}`)
      }
      const state = xptState(ctx.user)
      return sendButtons(m, ctx.sock, {
         text: [
            '👤 *Akun XPT*',
            profile.name ? `Nama: ${profile.name}` : null,
            status.maskedEmail ? `📧 Email: ${status.maskedEmail}` : null,
            `🔐 Metode: ${status.method}`,
            profile.creditBalance != null ? `🪙 Kredit: ${profile.creditBalance}` : '🪙 Kredit: tidak ditampilkan server',
            profile.versionKey ? `⭐ Paket: ${profile.versionKey}` : null,
            `🧠 Model: ${state.model || 'auto'}`
         ].filter(Boolean).join('\n'),
         header: '✨ XPT', footer: 'Akun terhubung',
         buttons: [
            { type: 'reply', displayText: '🧠 Model', id: `${prefix}xpt model` },
            { type: 'reply', displayText: '🗂️ Riwayat', id: `${prefix}xpt riwayat` },
            { type: 'reply', displayText: '🚪 Logout', id: `${prefix}xpt logout` }
         ]
      })
   }

   const models = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      const session = getXptSession(ctx.user, m.sender)
      if (!session) return needSession(m, ctx)
      const profile = await api.xptProfile(session.token)
      const wanted = rest.trim().toLowerCase()
      if (wanted) {
         const model = profile.models.find(item =>
            item.key.toLowerCase() === wanted || item.name.toLowerCase() === wanted)
         if (wanted !== 'auto' && !model)
            return m.reply(`❌ Model "${rest.trim()}" tidak ada di akunmu. Lihat ${prefix}xpt model`)
         setXptState(ctx.user, { model: wanted === 'auto' ? null : model.key })
         ctx.db?.requestWrite?.()
         return m.reply(`🧠 Model XPT diatur ke *${wanted === 'auto' ? 'auto' : model.name}*. Chat: ${prefix}xpt <pesan>`)
      }
      const state = xptState(ctx.user)
      const shown = profile.models.slice(0, 10)
      const lines = [
         `• *auto*${!state.model ? ' ✅' : ''} — XPT memilih model`,
         ...shown.map(model =>
            `• *${model.name}*${state.model === model.key ? ' ✅' : ''} — \`${model.key}\`${model.tier ? ` • ${model.tier}` : ''}`)
      ]
      const fallbackText = [
         '🧠 *Model XPT akunmu*', '', ...lines,
         profile.models.length > shown.length ? `…dan ${profile.models.length - shown.length} model lain.` : null,
         '', `Pilih: ${prefix}xpt model <kode>`
      ].filter(Boolean).join('\n')
      return sendList(m, ctx.sock, {
         title: 'Model XPT',
         text: 'Pilih model untuk chat berikutnya.',
         buttonText: '🧠 Pilih model', footer: 'XPT models',
         rows: [
            { title: 'auto', description: 'XPT memilih model', id: `${prefix}xpt model auto` },
            ...shown.map(model => ({
               title: model.name.slice(0, 24),
               description: `${model.key}${model.tier ? ` • ${model.tier}` : ''}`.slice(0, 72),
               id: `${prefix}xpt model ${model.key}`
            }))
         ],
         fallbackText
      })
   }

   const history = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const session = getXptSession(ctx.user, m.sender)
      if (!session) return needSession(m, ctx)
      const topics = await api.xptTopics(session.token)
      if (!topics.length) return m.reply(`🗂️ Belum ada percakapan XPT. Mulai: ${prefix}xpt halo`)
      const lines = topics.slice(0, 10).map((topic, i) => `${i + 1}. ${topic.name}`)
      return sendList(m, ctx.sock, {
         title: 'Riwayat XPT',
         text: 'Tap percakapan untuk melanjutkan di chat ini.',
         buttonText: '🗂️ Pilih percakapan', footer: 'XPT topics',
         rows: topics.slice(0, 10).map(topic => ({
            title: topic.name.slice(0, 24),
            description: 'Lanjutkan percakapan ini',
            id: `${prefix}xpt sesi ${topic.id}`
         })),
         fallbackText: ['🗂️ *Riwayat percakapan XPT*', '', ...lines, '',
            `Lanjutkan: ${prefix}xpt baru (percakapan baru di chat ini)`].join('\n')
      })
   }

   const chat = async (m, ctx, prompt) => {
      const prefix = ctx.isPrefix || '.'
      if (!prompt.trim())
         return m.reply(`👉 Contoh: ${prefix}xpt jelaskan lubang hitam dengan sederhana`)
      const session = getXptSession(ctx.user, m.sender)
      if (!session) return needSession(m, ctx)
      const reservation = reserveLimit(ctx.user, ctx.db, XPT_LIMIT_COST,
         ctx.isOwner || ctx.isPartner)
      if (!reservation.ok)
         return m.reply(`⚠️ Limit tidak cukup (perlu ${XPT_LIMIT_COST}) untuk chat XPT. Reset pukul 00.00, atau gunakan \`${prefix}claim\`.`)
      await m.react?.('🕒').catch(() => {})
      const progress = await ctx.sock.sendText(m.chat, '✨ XPT berpikir…', m)
      let lastEdit = 0, lastText = ''
      const edit = async (text, force = false) => {
         const shown = text.slice(0, 3500)
         if (!force && (now() - lastEdit < 1500 || shown === lastText)) return
         lastEdit = now(); lastText = shown
         try { await ctx.sock.sendMessage(m.chat, { text: shown, edit: progress.key }) }
         catch { /* edit opsional; jawaban akhir dikirim ulang bila perlu */ }
      }
      try {
         const state = xptState(ctx.user)
         let topicId = state.topics[m.chat]
         let messages = []
         if (topicId) {
            try {
               messages = (await api.xptHistory(session.token, topicId))
                  .map(entry => ({ role: entry.role, content: entry.content }))
            } catch { topicId = null }
         }
         if (!topicId) {
            const topic = await api.xptCreateTopic(session.token, prompt.slice(0, 35))
            topicId = topic.id
            setXptState(ctx.user, { topics: { ...state.topics, [m.chat]: topicId } })
            ctx.db?.requestWrite?.()
         }
         messages.push({ role: 'user', content: prompt.slice(0, 20000) })
         let thinkingShown = false
         const result = await api.xptChat(session.token, {
            topicId, messages, model: state.model || 'auto',
            onThinking: thinking => {
               if (!thinkingShown) { thinkingShown = true }
               edit(`💭 *Thinking (dari XPT)*\n${thinking.slice(-1200)}`)
            },
            onDelta: answer => edit(answer)
         })
         await edit(result.text, true)
         if (lastText !== result.text.slice(0, 3500))
            await ctx.sock.sendText(m.chat, result.text.slice(0, 10000), m)
         return progress
      } catch (error) {
         reservation.refund()
         await edit(`❌ ${error.message}`, true)
         return progress
      }
   }

   const run = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const { sub, rest } = parseXptCommand(ctx.text)
      try {
         if (sub === 'menu' || sub === 'help' || sub === 'bantuan' || sub === 'cara')
            return menu(m, ctx)
         if (sub === 'akun' || sub === 'status') return await account(m, ctx)
         if (sub === 'logout') {
            const { lastSuccessCreateAt, lastAttemptAt } = xptState(ctx.user)
            const had = clearXptSession(ctx.user)
            if (lastSuccessCreateAt || lastAttemptAt)
               setXptState(ctx.user, { lastSuccessCreateAt, lastAttemptAt })
            ctx.db?.requestWrite?.()
            return m.reply(had ? '🚪 Sesi XPT dihapus dari bot.' : 'Kamu memang belum login XPT.')
         }
         if (!canUse(ctx)) return premiumGate(m, prefix)
         if (sub === 'login')
            return rest ? await loginOwn(m, ctx, rest) : await loginTempMail(m, ctx)
         if (sub === 'recreate') return await loginTempMail(m, ctx, { recreate: true })
         if (sub === 'model' || sub === 'models') return await models(m, ctx, rest)
         if (sub === 'riwayat' || sub === 'history') return await history(m, ctx)
         if (sub === 'sesi') {
            const topicId = Number(rest.trim())
            if (!Number.isFinite(topicId)) return m.reply(`Format: ${prefix}xpt sesi <id> (lihat ${prefix}xpt riwayat)`)
            const state = xptState(ctx.user)
            setXptState(ctx.user, { topics: { ...state.topics, [m.chat]: topicId } })
            ctx.db?.requestWrite?.()
            return m.reply(`🗂️ Percakapan XPT dilanjutkan di chat ini. Kirim pesan: ${prefix}xpt <pesan>`)
         }
         if (sub === 'baru' || sub === 'new' || sub === 'reset') {
            const state = xptState(ctx.user)
            const topics = { ...state.topics }
            delete topics[m.chat]
            setXptState(ctx.user, { topics })
            ctx.db?.requestWrite?.()
            return m.reply(`🆕 Percakapan XPT baru untuk chat ini. Kirim pesan: ${prefix}xpt <pesan>`)
         }
         return await chat(m, ctx, rest)
      } catch (error) {
         reportError('Plugin ai/xpt', error)
         return m.reply(`❌ ${error.message || 'Fitur XPT gagal.'}`)
      }
   }

   return {
      handlers: [{
         command: ['xpt'],
         hidden: ['xptchat'],
         category: 'ai',
         limit: false,
         run
      }],
      run
   }
}

export default createXptPlugin().handlers
