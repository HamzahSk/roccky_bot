// plugins/ai/deeparena.js — .deeparena: generate image DeepArena
// (deeparena.ai, arena model AI) + login akun per user.
// Gist asal memakai puppeteer; di sini API web langsung karena panel
// tidak menjalankan Chromium. Generate + login KHUSUS premium (kredit
// akun DeepArena terpakai, pola .capcut): akun temp-mail dibuat
// otomatis per user (email + OTP 6 digit, tanpa password; provider
// TempMail.ee, TempMail.id, lalu GPTMail; domain GPTMail ditolak
// DeepArena),
// recreate,
// atau cookie sendiri di chat pribadi. Menu/daftar model publik gratis.
// Generate: limit 2 manual refund bila gagal; partner/owner bebas.
import { randomBytes } from 'node:crypto'
import {
   deeparenaAccount, deeparenaEmailLogin, deeparenaGenerateImage,
   deeparenaModels, deeparenaParseCookies, deeparenaSendEmailCode
} from '../../lib/scrapers/deeparena.js'
import { tempMailReceiveCode } from '../../lib/temp-mail.js'
import {
   assertDeeparenaSessionSecret, clearDeeparenaSession, deeparenaSessionStatus,
   deeparenaState, getDeeparenaSession, maskEmail, setDeeparenaSession,
   setDeeparenaState
} from '../../lib/deeparena-session.js'
import { reportError } from '../../lib/runtime.js'

export const DEEPARENA_LIMIT_COST = 2
export const DEEPARENA_CREATE_COOLDOWN_MS = 60 * 60 * 1000
export const DEEPARENA_ATTEMPT_COOLDOWN_MS = 60 * 1000

export const parseDeeparenaCommand = text => {
   const input = String(text || '').trim()
   if (!input) return { sub: 'menu', rest: '' }
   const [first = '', ...restWords] = input.split(/\s+/).filter(Boolean)
   const sub = first.toLowerCase()
   const known = ['menu', 'help', 'bantuan', 'cara', 'model', 'models', 'gambar',
      'img', 'image', 'generate', 'login', 'akun', 'status', 'logout', 'recreate']
   if (known.includes(sub)) return { sub, rest: restWords.join(' ') }
   return { sub: 'gambar', rest: input }
}

// "kucing lucu --model nano-banana-3" -> { prompt, modelCode }
export const parseDeeparenaPrompt = rest => {
   const input = String(rest || '').trim()
   const match = input.match(/^(.*?)\s*--model\s+([a-z0-9._-]+)\s*$/i)
   if (match) return { prompt: match[1].trim(), modelCode: match[2].toLowerCase() }
   return { prompt: input, modelCode: null }
}

export const createDeeparenaPlugin = (deps = {}) => {
   const api = {
      deeparenaModels, deeparenaSendEmailCode, deeparenaEmailLogin,
      deeparenaAccount, deeparenaGenerateImage, deeparenaParseCookies,
      tempMailReceiveCode, ...(deps.api || {})
   }
   const now = deps.now || Date.now

   const tierOf = ctx => ctx.isOwner ? 'owner' : ctx.isPartner ? 'partner'
      : ctx.isPremium ? 'premium' : 'free'
   const canUse = ctx => tierOf(ctx) !== 'free'

   const usage = (prefix, ctx) => [
      '🏟️ *DeepArena — generate image model AI*',
      '',
      `🖼️ ${prefix}deeparena gambar <prompt> [--model <kode>] — buat gambar (premium, limit ${DEEPARENA_LIMIT_COST})`,
      `🧠 ${prefix}deeparena model — daftar model image + kreditnya (gratis)`,
      `🔐 ${prefix}deeparena login — akun temp-mail otomatis (premium)`,
      `🍪 ${prefix}deeparena login cookie <cookie> — akun sendiri, chat pribadi saja`,
      `👤 ${prefix}deeparena akun — status akun + kredit`,
      `♻️ ${prefix}deeparena recreate — akun temp-mail baru (maks. 1x/jam setelah berhasil)`,
      `🚪 ${prefix}deeparena logout — hapus sesi tersimpan`,
      '',
      canUse(ctx)
         ? 'Login memakai email sementara + kode OTP; sesi tersimpan terenkripsi per pengguna.'
         : `👑 Generate/login khusus premium — beli di ${prefix}buyprem. Daftar model tetap gratis.`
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

   const premiumGate = (m, prefix, feature) => m.reply([
      `👑 *${feature} khusus pengguna premium.*`,
      `Beli/perpanjang premium di ${prefix}buyprem (pilih paket, hubungi owner, diaktifkan manual), lalu coba lagi.`,
      `Daftar model tetap bisa dilihat gratis: ${prefix}deeparena model`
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
         header: '🏟️ DeepArena',
         footer: 'Generate image • Login temp-mail • Premium',
         buttons: [
            { type: 'reply', displayText: '🧠 Daftar model', id: `${prefix}deeparena model` },
            { type: 'reply', displayText: '🔐 Login temp-mail', id: `${prefix}deeparena login` },
            { type: 'reply', displayText: '👤 Akun saya', id: `${prefix}deeparena akun` },
            { type: 'reply', displayText: '❓ Cara pakai', id: `${prefix}deeparena cara` }
         ]
      })
   }

   const models = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const list = await api.deeparenaModels()
      const shown = list.slice(0, 10)
      const lines = shown.map((model, i) => [
         `${i + 1}. *${model.name}*${model.vendor ? ` (${model.vendor})` : ''}`,
         `   kode: \`${model.code}\`${model.priceUnits != null ? ` • ${model.priceUnits} kredit` : ''}${model.locked ? ' • 🔒 perlu login/kredit' : ''}`
      ].join('\n'))
      const fallbackText = [
         '🧠 *Model image DeepArena*', '', ...lines, '',
         list.length > shown.length ? `…dan ${list.length - shown.length} model lain.` : null,
         `Pakai: ${prefix}deeparena gambar <prompt> --model <kode>`
      ].filter(Boolean).join('\n')
      return sendList(m, ctx.sock, {
         title: 'Model DeepArena',
         text: 'Pilih model untuk melihat cara pakainya. Generate khusus premium.',
         buttonText: '🧠 Pilih model',
         footer: 'DeepArena image models',
         rows: shown.map(model => ({
            title: model.name.slice(0, 24),
            description: `${model.code}${model.priceUnits != null ? ` • ${model.priceUnits} kredit` : ''}`.slice(0, 72),
            id: `${prefix}deeparena model ${model.code}`
         })),
         fallbackText
      })
   }

   const modelDetail = async (m, ctx, code) => {
      const prefix = ctx.isPrefix || '.'
      const list = await api.deeparenaModels()
      const model = list.find(item => item.code === code.toLowerCase())
      if (!model) return m.reply(`❌ Model "${code}" tidak ada. Lihat ${prefix}deeparena model`)
      const text = [
         `🧠 *${model.name}*`,
         model.vendor ? `🏢 Vendor: ${model.vendor}` : null,
         model.tier ? `⭐ Tier: ${model.tier}` : null,
         model.priceUnits != null ? `🪙 Biaya: ${model.priceUnits} kredit DeepArena` : null,
         model.imageEdit ? '✏️ Mendukung edit gambar di web DeepArena' : null,
         '',
         `🖼️ Pakai: ${prefix}deeparena gambar <prompt> --model ${model.code}`
      ].filter(Boolean).join('\n')
      return sendButtons(m, ctx.sock, {
         text, header: '🧠 Model DeepArena', footer: model.code,
         buttons: [
            { type: 'reply', displayText: '🧠 Semua model', id: `${prefix}deeparena model` },
            { type: 'reply', displayText: '🔐 Login', id: `${prefix}deeparena login` }
         ]
      })
   }

   const fingerprint = () => `roccky-${randomBytes(12).toString('hex')}`

   // Login temp-mail pola CapCut: inbox provider temp-mail
   // (TempMail.ee -> TempMail.id -> GPTMail) -> kirim OTP DeepArena -> tunggu kode
   // -> login email+OTP -> simpan sesi terenkripsi.
   const loginTempMail = async (m, ctx, { recreate = false } = {}) => {
      const prefix = ctx.isPrefix || '.'
      assertDeeparenaSessionSecret()
      const bypass = ctx.isOwner || ctx.isPartner
      const state = deeparenaState(ctx.user)
      if (!bypass && state.lastSuccessCreateAt &&
            now() - state.lastSuccessCreateAt < DEEPARENA_CREATE_COOLDOWN_MS) {
         const minutes = Math.ceil((DEEPARENA_CREATE_COOLDOWN_MS - (now() - state.lastSuccessCreateAt)) / 60000)
         return m.reply(`⏳ Akun temp-mail DeepArena baru berhasil dibuat; pembuatan berikutnya dibatasi 1x/jam. Coba lagi sekitar ${minutes} menit, atau login cookie sendiri: ${prefix}deeparena login cookie <cookie> (chat pribadi).`)
      }
      if (!bypass && state.lastAttemptAt &&
            now() - state.lastAttemptAt < DEEPARENA_ATTEMPT_COOLDOWN_MS) {
         const seconds = Math.ceil((DEEPARENA_ATTEMPT_COOLDOWN_MS - (now() - state.lastAttemptAt)) / 1000)
         return m.reply(`⏳ Percobaan login temp-mail DeepArena terlalu berdekatan. Coba lagi sekitar ${seconds} detik, atau login cookie sendiri: ${prefix}deeparena login cookie <cookie> (chat pribadi).`)
      }
      // Anti-spam anchor only; the 1x/hour cooldown starts on success, so
      // a rejected domain / missing OTP never locks the user out.
      setDeeparenaState(ctx.user, { lastAttemptAt: now() })
      ctx.db?.requestWrite?.()
      await m.react?.('🕒').catch(() => {})
      const progress = await ctx.sock.sendText(m.chat,
         '📬 Membuat inbox sementara dan meminta kode verifikasi DeepArena…', m)
      const edit = async text => {
         try { await ctx.sock.sendMessage(m.chat, { text, edit: progress.key }) }
         catch { /* progres opsional */ }
      }
      let email, code, login
      const fp = fingerprint()
      try {
      ;({ email, code } = await api.tempMailReceiveCode(
         address => api.deeparenaSendEmailCode(address),
         {
            timeoutMs: 120000,
            onProgress: (label, stage) => {
               if (stage === 'wait')
                  edit(`📩 Kode verifikasi diminta ke inbox ${label}. Menunggu OTP masuk…`)
               else if (stage === 'inbox')
                  edit(`📬 Membuat inbox sementara ${label}…`)
            }
         }))
      login = await api.deeparenaEmailLogin(email, code, { fingerprint: fp })
      } catch (error) {
         // Kegagalan tidak membakar cooldown 1 jam: cukup jeda anti-spam
         // 1 menit sejak percobaan dimulai, lalu boleh coba lagi.
         await edit(`❌ Login temp-mail DeepArena gagal: ${error.message}\nCooldown 1 jam tidak berlaku untuk percobaan gagal — coba lagi sekitar 1 menit, atau login cookie sendiri: ${prefix}deeparena login cookie <cookie> (chat pribadi).`)
         return progress
      }
      setDeeparenaSession(ctx.user, m.sender, {
         cookies: login.cookies, email, method: 'temp-mail',
         fingerprint: fp, name: login.nickname, createdAt: now()
      })
      setDeeparenaState(ctx.user, { lastSuccessCreateAt: now() })
      ctx.db?.requestWrite?.()
      await edit([
         `✅ *Login DeepArena berhasil* (${recreate ? 'akun baru' : 'temp-mail'})`,
         `📧 Email: ${maskEmail(email)}`,
         login.nickname ? `👤 Nama: ${login.nickname}` : null,
         '',
         `🖼️ Coba: ${prefix}deeparena gambar kucing lucu memakai topi`
      ].filter(Boolean).join('\n'))
      return progress
   }

   const loginCookie = async (m, ctx, cookieText) => {
      const prefix = ctx.isPrefix || '.'
      if (!m.isPrivate && !ctx.isPrivate)
         return m.reply('🔒 Login cookie DeepArena hanya di chat pribadi bot, jangan di grup.')
      assertDeeparenaSessionSecret()
      const cookies = api.deeparenaParseCookies(cookieText)
      const fp = fingerprint()
      const account = await api.deeparenaAccount({ cookies, fingerprint: fp })
      setDeeparenaSession(ctx.user, m.sender, {
         cookies: { ...cookies, ...(account.cookies || {}) },
         email: account.email, method: 'cookie', fingerprint: fp,
         name: account.nickname, createdAt: now()
      })
      ctx.db?.requestWrite?.()
      return m.reply([
         '✅ *Login DeepArena berhasil* (cookie sendiri)',
         account.nickname ? `👤 Nama: ${account.nickname}` : null,
         account.email ? `📧 Email: ${maskEmail(account.email)}` : null,
         account.credits != null ? `🪙 Kredit: ${account.credits}` : null,
         '',
         `🖼️ Coba: ${prefix}deeparena gambar kucing lucu memakai topi`
      ].filter(Boolean).join('\n'))
   }

   const account = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const status = deeparenaSessionStatus(ctx.user)
      if (!status.loggedIn)
         return sendButtons(m, ctx.sock, {
            text: `👤 Kamu belum login DeepArena.\n\nLogin temp-mail otomatis (premium): ${prefix}deeparena login`,
            header: '🏟️ DeepArena', footer: 'Belum login',
            buttons: [{ type: 'reply', displayText: '🔐 Login temp-mail', id: `${prefix}deeparena login` }]
         })
      let info = null
      try {
         const session = getDeeparenaSession(ctx.user, m.sender)
         info = await api.deeparenaAccount(session)
      } catch (error) {
         return m.reply(`⚠️ Sesi DeepArena tersimpan (${status.method || 'login'}${status.maskedEmail ? `, ${status.maskedEmail}` : ''}) tapi tidak bisa diverifikasi: ${error.message}`)
      }
      return sendButtons(m, ctx.sock, {
         text: [
            '👤 *Akun DeepArena*',
            info.nickname ? `Nama: ${info.nickname}` : null,
            status.maskedEmail ? `📧 Email: ${status.maskedEmail}` : null,
            `🔐 Metode: ${status.method === 'temp-mail' ? 'temp-mail otomatis' : 'cookie sendiri'}`,
            info.credits != null ? `🪙 Kredit: ${info.credits}` : '🪙 Kredit: tidak ditampilkan server',
            info.accountStatus ? `📌 Status: ${info.accountStatus}` : null
         ].filter(Boolean).join('\n'),
         header: '🏟️ DeepArena', footer: 'Akun terhubung',
         buttons: [
            { type: 'reply', displayText: '🧠 Daftar model', id: `${prefix}deeparena model` },
            { type: 'reply', displayText: '♻️ Recreate akun', id: `${prefix}deeparena recreate` },
            { type: 'reply', displayText: '🚪 Logout', id: `${prefix}deeparena logout` }
         ]
      })
   }

   const generate = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      const { prompt, modelCode } = parseDeeparenaPrompt(rest)
      if (!prompt)
         return m.reply(`👉 Contoh: ${prefix}deeparena gambar kucing lucu memakai topi\nModel tertentu: ${prefix}deeparena gambar <prompt> --model <kode> (lihat ${prefix}deeparena model)`)
      const session = getDeeparenaSession(ctx.user, m.sender)
      if (!session)
         return sendButtons(m, ctx.sock, {
            text: `🔐 Generate DeepArena butuh akun. Login temp-mail otomatis dulu:\n${prefix}deeparena login`,
            header: '🏟️ DeepArena', footer: 'Belum login',
            buttons: [{ type: 'reply', displayText: '🔐 Login temp-mail', id: `${prefix}deeparena login` }]
         })
      const reservation = reserveLimit(ctx.user, ctx.db, DEEPARENA_LIMIT_COST,
         ctx.isOwner || ctx.isPartner)
      if (!reservation.ok)
         return m.reply(`⚠️ Limit tidak cukup (perlu ${DEEPARENA_LIMIT_COST}) untuk generate DeepArena. Reset pukul 00.00, atau gunakan \`${prefix}claim\`.`)
      await m.react?.('🕒').catch(() => {})
      const progress = await ctx.sock.sendText(m.chat,
         `🎨 DeepArena membuat gambar…\n📝 ${prompt.slice(0, 200)}${modelCode ? `\n🧠 Model: ${modelCode}` : ''}`, m)
      let lastEdit = 0
      const onProgress = stage => {
         if (now() - lastEdit < 4000) return
         lastEdit = now()
         const label = stage === 'waiting' ? '⏳ Model sedang menggambar, menunggu hasil…'
            : stage === 'download' ? '⬇️ Mengunduh hasil gambar…'
               : '🎨 DeepArena membuat gambar…'
         ctx.sock.sendMessage(m.chat, {
            text: `${label}\n📝 ${prompt.slice(0, 200)}`, edit: progress.key
         }).catch(() => {})
      }
      try {
         const result = await api.deeparenaGenerateImage(session, { prompt, modelCode, onProgress })
         const caption = [
            '🏟️ *DeepArena*',
            `📝 ${prompt.slice(0, 300)}`,
            result.model ? `🧠 ${result.model.name}` : null
         ].filter(Boolean).join('\n')
         await ctx.sock.sendMedia(m.chat, result.buffer, caption, m)
         await ctx.sock.sendMessage(m.chat, {
            text: `✅ Gambar DeepArena selesai${result.model ? ` (${result.model.name})` : ''}.`, edit: progress.key
         }).catch(() => {})
         return progress
      } catch (error) {
         reservation.refund()
         throw error
      }
   }

   const run = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const { sub, rest } = parseDeeparenaCommand(ctx.text)
      try {
         if (sub === 'menu' || sub === 'help' || sub === 'bantuan' || sub === 'cara')
            return menu(m, ctx)
         if (sub === 'model' || sub === 'models')
            return await (rest ? modelDetail(m, ctx, rest.split(/\s+/)[0]) : models(m, ctx))
         if (sub === 'akun' || sub === 'status') return await account(m, ctx)
         if (sub === 'logout') {
            const { lastSuccessCreateAt, lastAttemptAt } = deeparenaState(ctx.user)
            const had = clearDeeparenaSession(ctx.user)
            // Cooldown buat akun tidak boleh ter-reset oleh logout.
            if (lastSuccessCreateAt || lastAttemptAt)
               setDeeparenaState(ctx.user, { lastSuccessCreateAt, lastAttemptAt })
            ctx.db?.requestWrite?.()
            return m.reply(had ? '🚪 Sesi DeepArena dihapus dari bot.' : 'Kamu memang belum login DeepArena.')
         }
         // Sisanya aksi akun/generate: premium seperti CapCut.
         if (!canUse(ctx)) return premiumGate(m, prefix, 'Generate/login DeepArena')
         if (sub === 'login') {
            const cookieMatch = rest.match(/^cookie\s+([\s\S]+)$/i)
            if (cookieMatch) return await loginCookie(m, ctx, cookieMatch[1])
            if (rest) return m.reply(`Format: ${prefix}deeparena login (temp-mail otomatis) atau ${prefix}deeparena login cookie <cookie> di chat pribadi.`)
            return await loginTempMail(m, ctx)
         }
         if (sub === 'recreate') return await loginTempMail(m, ctx, { recreate: true })
         return await generate(m, ctx, rest)
      } catch (error) {
         reportError('Plugin ai/deeparena', error)
         return m.reply(`❌ ${error.message || 'Fitur DeepArena gagal.'}`)
      }
   }

   return {
      handlers: [{
         command: ['deeparena'],
         hidden: ['arenaimg', 'deepimg'],
         category: 'ai',
         limit: false,
         run
      }],
      run
   }
}

export default createDeeparenaPlugin().handlers
