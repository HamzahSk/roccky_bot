// plugins/ai/manus.js — .manus: akun/task Manus (manus.im, agen AI
// otonom) dari gist hazeloffc (klien cookie session_id api.manus.im).
// Menu/cara gratis; login cookie + akun/model/task/sesi KHUSUS premium
// (pola .capcut/.deeparena), limit 1 manual refund bila gagal,
// partner/owner bebas. Login temp-mail otomatis TIDAK tersedia:
// registrasi email Manus dilindungi Turnstile/hCaptcha dan setelah
// kode email masih ada verifikasi nomor HP, jadi bot tidak bisa
// menyelesaikannya dan captcha tidak dibypass — perintah login
// menjelaskan itu dan mengarahkan ke cookie akun sendiri (chat
// pribadi). Membuat task baru juga tidak dikarang: web Manus memakai
// websocket chat yang protokolnya tidak terdokumentasi.
import {
   manusAccount, manusModels, manusParseCookies, manusSessions, manusTask
} from '../../lib/scrapers/manus.js'
import {
   assertManusSessionSecret, clearManusSession, getManusSession,
   manusSessionStatus, manusState, maskEmail, setManusSession,
   setManusState
} from '../../lib/manus-session.js'
import { reportError } from '../../lib/runtime.js'

export const MANUS_LIMIT_COST = 1

export const parseManusCommand = text => {
   const input = String(text || '').trim()
   if (!input) return { sub: 'menu', rest: '' }
   const [first = '', ...restWords] = input.split(/\s+/).filter(Boolean)
   const sub = first.toLowerCase()
   const known = ['menu', 'help', 'bantuan', 'cara', 'login', 'akun', 'status',
      'model', 'models', 'sesi', 'sessions', 'task', 'logout', 'recreate']
   if (known.includes(sub)) return { sub, rest: restWords.join(' ') }
   if (/^[A-Za-z0-9_-]{6,80}$/.test(input)) return { sub: 'task', rest: input }
   return { sub: 'menu', rest: input }
}

export const createManusPlugin = (deps = {}) => {
   const api = { manusAccount, manusModels, manusParseCookies, manusSessions, manusTask, ...(deps.api || {}) }
   const now = deps.now || Date.now
   const canUse = ctx => ctx.isOwner || ctx.isPartner || ctx.isPremium

   const usage = (prefix, ctx) => [
      '🤖 *Manus — agen AI otonom (manus.im)*',
      '',
      `🔐 ${prefix}manus login cookie <cookie> — hubungkan akun sendiri (chat pribadi, premium)`,
      `👤 ${prefix}manus akun — status akun + kredit Manus`,
      `🧠 ${prefix}manus model — kandidat model utama akunmu`,
      `🗂️ ${prefix}manus sesi — daftar task/sesi terakhir`,
      `📋 ${prefix}manus task <id> — ringkasan task dari URL manus.im/app/<id>`,
      `🚪 ${prefix}manus logout — hapus sesi tersimpan`,
      '',
      '📬 Login temp-mail otomatis tidak tersedia: registrasi email Manus dilindungi captcha (Turnstile/hCaptcha) dan sesudah kode email masih ada verifikasi nomor HP.',
      canUse(ctx)
         ? 'Sesi cookie tersimpan terenkripsi per pengguna.'
         : `👑 Login/akun/task khusus premium — beli di ${prefix}buyprem.`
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

   const reserveLimit = (user, db, bypass) => {
      if (bypass) return { ok: true, refund: () => {} }
      if (!user || !(Number(user.limit) >= MANUS_LIMIT_COST)) return { ok: false, refund: () => {} }
      user.limit -= MANUS_LIMIT_COST
      const resetDate = user.limitResetDate
      db?.requestWrite?.()
      let refunded = false
      return {
         ok: true,
         refund: () => {
            if (refunded) return
            refunded = true
            if (user.limitResetDate === resetDate) {
               user.limit += MANUS_LIMIT_COST
               db?.requestWrite?.()
            }
         }
      }
   }

   // Jalankan aksi berlimit dengan refund bila gagal.
   const withLimit = async (m, ctx, work) => {
      const reservation = reserveLimit(ctx.user, ctx.db, ctx.isOwner || ctx.isPartner)
      if (!reservation.ok)
         return m.reply(`⚠️ Limit tidak cukup (perlu ${MANUS_LIMIT_COST}) untuk fitur Manus. Reset pukul 00.00, atau gunakan \`${ctx.isPrefix || '.'}claim\`.`)
      try { return await work() } catch (error) { reservation.refund(); throw error }
   }

   const requireSession = (m, ctx) => {
      const session = getManusSession(ctx.user, m.sender)
      if (session) return session
      const prefix = ctx.isPrefix || '.'
      sendButtons(m, ctx.sock, {
         text: `🔐 Kamu belum login Manus.\n\nHubungkan akun sendiri di chat pribadi:\n${prefix}manus login cookie <cookie>\n\nLogin temp-mail otomatis tidak tersedia (captcha + verifikasi nomor HP di registrasi email Manus).`,
         header: '🤖 Manus', footer: 'Belum login',
         buttons: [{ type: 'reply', displayText: '❓ Cara pakai', id: `${prefix}manus cara` }]
      }).catch(() => {})
      return null
   }

   const menu = (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      return sendButtons(m, ctx.sock, {
         text: usage(prefix, ctx),
         header: '🤖 Manus',
         footer: 'Akun • Kredit • Task • Premium',
         buttons: [
            { type: 'reply', displayText: '👤 Akun saya', id: `${prefix}manus akun` },
            { type: 'reply', displayText: '🗂️ Sesi terakhir', id: `${prefix}manus sesi` },
            { type: 'reply', displayText: '🧠 Model', id: `${prefix}manus model` },
            { type: 'reply', displayText: '❓ Cara pakai', id: `${prefix}manus cara` }
         ]
      })
   }

   const loginTempMailUnavailable = (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      return m.reply([
         '📬 *Login temp-mail Manus tidak bisa otomatis.*',
         'Registrasi email di manus.im memakai password + kode verifikasi email, form-nya dilindungi captcha Turnstile/hCaptcha, dan sesudahnya masih ada verifikasi nomor HP — inbox sementara saja tidak cukup dan captcha tidak dibypass bot.',
         '',
         `🍪 Jalur yang bisa: buat/login akun di manus.im (Google/Apple/Microsoft/email), lalu hubungkan cookie-nya di chat pribadi bot:`,
         `${prefix}manus login cookie <cookie>`,
         'Salin header Cookie lengkap dari request api.manus.im (harus ada session_id), atau tempel nilai session_id-nya saja.'
      ].join('\n'))
   }

   const loginCookie = async (m, ctx, cookieText) => {
      const prefix = ctx.isPrefix || '.'
      if (!m.isPrivate && !ctx.isPrivate)
         return m.reply('🔒 Login cookie Manus hanya di chat pribadi bot, jangan di grup.')
      assertManusSessionSecret()
      const cookies = api.manusParseCookies(cookieText)
      const account = await api.manusAccount({ cookies })
      setManusSession(ctx.user, m.sender, {
         cookies, email: account.email, method: 'cookie',
         name: account.name, createdAt: now()
      })
      ctx.db?.requestWrite?.()
      return m.reply([
         '✅ *Login Manus berhasil* (cookie sendiri)',
         account.name ? `👤 Nama: ${account.name}` : null,
         account.email ? `📧 Email: ${maskEmail(account.email)}` : null,
         account.totalCredits != null ? `🪙 Kredit: ${account.totalCredits}` : null,
         '',
         `🗂️ Lihat task: ${prefix}manus sesi`
      ].filter(Boolean).join('\n'))
   }

   const account = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const status = manusSessionStatus(ctx.user)
      if (!status.loggedIn) return requireSession(m, ctx)
      const session = getManusSession(ctx.user, m.sender)
      const info = await api.manusAccount(session)
      return sendButtons(m, ctx.sock, {
         text: [
            '👤 *Akun Manus*',
            info.name ? `Nama: ${info.name}` : null,
            status.maskedEmail ? `📧 Email: ${status.maskedEmail}` : null,
            info.type ? `📌 Tipe: ${info.type}` : null,
            info.totalCredits != null ? `🪙 Kredit total: ${info.totalCredits}` : '🪙 Kredit: tidak ditampilkan server',
            info.freeCredits != null ? `🎁 Kredit gratis: ${info.freeCredits}` : null,
            info.periodicCredits != null ? `🔄 Kredit berkala: ${info.periodicCredits}` : null,
            info.nextRefreshTime ? `⏰ Refresh berikutnya: ${info.nextRefreshTime}` : null,
            info.expiresAt ? `🔑 Sesi berlaku s.d. ${new Date(info.expiresAt).toISOString().slice(0, 10)}` : null
         ].filter(Boolean).join('\n'),
         header: '🤖 Manus', footer: 'Akun terhubung',
         buttons: [
            { type: 'reply', displayText: '🗂️ Sesi terakhir', id: `${prefix}manus sesi` },
            { type: 'reply', displayText: '🧠 Model', id: `${prefix}manus model` },
            { type: 'reply', displayText: '🚪 Logout', id: `${prefix}manus logout` }
         ]
      })
   }

   const models = async (m, ctx) => {
      const session = requireSession(m, ctx)
      if (!session) return null
      const list = await api.manusModels(session)
      if (!list.length) return m.reply('🧠 Server Manus tidak mengembalikan kandidat model untuk akun ini.')
      const shown = list.slice(0, 10)
      const fallbackText = [
         '🧠 *Kandidat model utama Manus*', '',
         ...shown.map((model, i) => `${i + 1}. *${model.name}*${model.description ? `\n   ${model.description}` : ''}`)
      ].join('\n')
      return sendList(m, ctx.sock, {
         title: 'Model Manus',
         text: 'Kandidat model utama untuk akun Manus kamu.',
         buttonText: '🧠 Pilih model',
         footer: 'Manus main model candidates',
         rows: shown.map(model => ({
            title: model.name.slice(0, 24),
            description: (model.description || model.id || '').slice(0, 72),
            id: `${ctx.isPrefix || '.'}manus model`
         })),
         fallbackText
      })
   }

   const sessions = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const session = requireSession(m, ctx)
      if (!session) return null
      const list = await api.manusSessions(session)
      if (!list.length)
         return m.reply(`🗂️ Belum ada task/sesi Manus yang dikembalikan server. Buat task di manus.im/app, lalu cek lagi di sini.`)
      const shown = list.slice(0, 10)
      const fallbackText = [
         '🗂️ *Task/sesi Manus terakhir*', '',
         ...shown.map((item, i) =>
            `${i + 1}. *${item.title || 'Tanpa judul'}*${item.status ? ` (${item.status})` : ''}\n   ${prefix}manus task ${item.id}`)
      ].join('\n')
      return sendList(m, ctx.sock, {
         title: 'Sesi Manus',
         text: 'Pilih task untuk melihat ringkasannya.',
         buttonText: '🗂️ Pilih task',
         footer: 'Manus sessions',
         rows: shown.map(item => ({
            title: (item.title || 'Tanpa judul').slice(0, 24),
            description: (item.status || item.updatedAt || '').slice(0, 72),
            id: `${prefix}manus task ${item.id}`
         })),
         fallbackText
      })
   }

   const task = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      const id = String(rest || '').trim().split(/\s+/)[0]
      if (!id) return m.reply(`👉 Contoh: ${prefix}manus task <id dari URL manus.im/app/<id>>\nAtau lihat daftarnya: ${prefix}manus sesi`)
      const session = requireSession(m, ctx)
      if (!session) return null
      await m.react?.('🕒').catch(() => {})
      const result = await api.manusTask(session, id)
      const text = [
         `📋 *Task Manus*${result.title ? `: ${result.title}` : ''}`,
         result.status ? `📌 Status: ${result.status}` : null,
         result.texts.length ? `\n${result.texts.join('\n\n')}` : '\nServer tidak mengembalikan cuplikan hasil untuk task ini.',
         result.files.length ? `\n📁 File: ${result.files.join(', ')}` : null,
         `\n🌐 https://manus.im/app/${result.id}`
      ].filter(Boolean).join('\n')
      return sendButtons(m, ctx.sock, {
         text, header: '🤖 Manus', footer: 'Ringkasan task',
         buttons: [
            { type: 'reply', displayText: '🗂️ Sesi terakhir', id: `${prefix}manus sesi` },
            { type: 'reply', displayText: '👤 Akun saya', id: `${prefix}manus akun` }
         ]
      })
   }

   const run = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const { sub, rest } = parseManusCommand(ctx.text)
      try {
         if (sub === 'menu' || sub === 'help' || sub === 'bantuan' || sub === 'cara')
            return menu(m, ctx)
         if (sub === 'logout') {
            const { lastSuccessCreateAt, lastAttemptAt } = manusState(ctx.user)
            const had = clearManusSession(ctx.user)
            if (lastSuccessCreateAt || lastAttemptAt)
               setManusState(ctx.user, { lastSuccessCreateAt, lastAttemptAt })
            ctx.db?.requestWrite?.()
            return m.reply(had ? '🚪 Sesi Manus dihapus dari bot.' : 'Kamu memang belum login Manus.')
         }
         if (!canUse(ctx))
            return m.reply([
               '👑 *Login/akun/task Manus khusus pengguna premium.*',
               `Beli/perpanjang premium di ${prefix}buyprem (pilih paket, hubungi owner, diaktifkan manual), lalu coba lagi.`
            ].join('\n'))
         if (sub === 'login' || sub === 'recreate') {
            const cookieMatch = rest.match(/^cookie\s+([\s\S]+)$/i)
            if (cookieMatch) return await loginCookie(m, ctx, cookieMatch[1])
            return loginTempMailUnavailable(m, ctx)
         }
         if (sub === 'akun' || sub === 'status')
            return await withLimit(m, ctx, () => account(m, ctx))
         if (sub === 'model' || sub === 'models')
            return await withLimit(m, ctx, () => models(m, ctx))
         if (sub === 'sesi' || sub === 'sessions')
            return await withLimit(m, ctx, () => sessions(m, ctx))
         if (sub === 'task')
            return await withLimit(m, ctx, () => task(m, ctx, rest))
         return menu(m, ctx)
      } catch (error) {
         reportError('Plugin ai/manus', error)
         return m.reply(`❌ ${error.message || 'Fitur Manus gagal.'}`)
      }
   }

   return {
      handlers: [{
         command: ['manus'],
         hidden: ['manusai'],
         category: 'ai',
         limit: false,
         run
      }],
      run
   }
}

export default createManusPlugin().handlers
