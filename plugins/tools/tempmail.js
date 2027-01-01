// plugins/tools/tempmail.js — .tempmail: inbox sementara
// generator.email (domain .com dll, dari snippet "Generator Email
// .com" HaidarCodes). Gratis semua user, limit 1 manual refund bila
// gagal (menu/domain gratis), partner/owner bebas. Alamat terakhir
// disimpan per user (user.tempMail, hanya alamat+provider — bukan
// kredensial: inbox generator.email publik, siapa pun yang tahu
// alamatnya bisa membaca, jadi UI memperingatkan jangan pakai untuk
// akun penting dan jangan sebar alamatnya).
import {
   generatorEmailCreateInbox, generatorEmailDomains,
   generatorEmailInbox, generatorEmailReadMessage,
   generatorEmailWaitForCode
} from '../../lib/scrapers/generator-email.js'
import { reportError } from '../../lib/runtime.js'

export const TEMPMAIL_LIMIT_COST = 1
export const TEMPMAIL_OTP_TIMEOUT_MS = 60000

export const parseTempmailCommand = text => {
   const input = String(text || '').trim()
   if (!input) return { sub: 'menu', rest: '' }
   const [first = '', ...restWords] = input.split(/\s+/).filter(Boolean)
   const sub = first.toLowerCase()
   const known = ['menu', 'help', 'bantuan', 'cara', 'buat', 'create', 'baru',
      'domain', 'domains', 'inbox', 'cek', 'baca', 'read', 'otp', 'kode',
      'hapus', 'delete', 'lupa']
   if (known.includes(sub)) return { sub, rest: restWords.join(' ') }
   if (/^[^\s@]+@[^\s@]+$/.test(input)) return { sub: 'inbox', rest: input }
   return { sub: 'menu', rest: input }
}

export const createTempmailPlugin = (deps = {}) => {
   const api = {
      generatorEmailCreateInbox, generatorEmailDomains,
      generatorEmailInbox, generatorEmailReadMessage,
      generatorEmailWaitForCode, ...(deps.api || {})
   }
   const now = deps.now || Date.now

   const usage = prefix => [
      '📬 *Temp Mail — inbox sementara generator.email*',
      '',
      `✉️ ${prefix}tempmail buat [nama] [@domain] — alamat baru (acak bila kosong)`,
      `🌐 ${prefix}tempmail domain — daftar domain aktif`,
      `📥 ${prefix}tempmail inbox [email] — pesan masuk (default alamat terakhirmu)`,
      `📖 ${prefix}tempmail baca <nomor> — isi pesan dari inbox terakhir`,
      `🔑 ${prefix}tempmail otp — tunggu kode OTP masuk (maks. 60 detik)`,
      `🗑️ ${prefix}tempmail hapus — lupakan alamat tersimpan`,
      '',
      '⚠️ Inbox ini publik: siapa pun yang tahu alamatnya bisa membaca isinya. Jangan sebar alamatnya dan jangan pakai untuk akun penting.',
      'Limit 1 per buat/inbox/baca/otp, refund bila gagal.'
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
      if (!user || !(Number(user.limit) >= TEMPMAIL_LIMIT_COST)) return { ok: false, refund: () => {} }
      user.limit -= TEMPMAIL_LIMIT_COST
      const resetDate = user.limitResetDate
      db?.requestWrite?.()
      let refunded = false
      return {
         ok: true,
         refund: () => {
            if (refunded) return
            refunded = true
            if (user.limitResetDate === resetDate) {
               user.limit += TEMPMAIL_LIMIT_COST
               db?.requestWrite?.()
            }
         }
      }
   }
   const withLimit = async (m, ctx, work) => {
      const reservation = reserveLimit(ctx.user, ctx.db, ctx.isOwner || ctx.isPartner)
      if (!reservation.ok)
         return m.reply(`⚠️ Limit tidak cukup (perlu ${TEMPMAIL_LIMIT_COST}) untuk Temp Mail. Reset pukul 00.00, atau gunakan \`${ctx.isPrefix || '.'}claim\`.`)
      try { return await work() } catch (error) { reservation.refund(); throw error }
   }

   const stored = ctx => {
      const value = ctx.user?.tempMail
      return value && typeof value.email === 'string' ? value : null
   }
   const menu = (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const current = stored(ctx)
      return sendButtons(m, ctx.sock, {
         text: `${usage(prefix)}${current ? `\n\n✉️ Alamat terakhirmu: ${current.email}` : ''}`,
         header: '📬 Temp Mail', footer: 'generator.email • inbox sementara',
         buttons: [
            { type: 'reply', displayText: '✉️ Buat alamat', id: `${prefix}tempmail buat` },
            { type: 'reply', displayText: '📥 Cek inbox', id: `${prefix}tempmail inbox` },
            { type: 'reply', displayText: '🔑 Tunggu OTP', id: `${prefix}tempmail otp` },
            { type: 'reply', displayText: '🌐 Domain', id: `${prefix}tempmail domain` }
         ]
      })
   }

   const create = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      const words = String(rest || '').split(/\s+/).filter(Boolean)
      const domainWord = words.find(word => word.startsWith('@'))
      const name = words.find(word => !word.startsWith('@'))
      const inbox = await api.generatorEmailCreateInbox({
         name: name || undefined,
         domain: domainWord ? domainWord.slice(1) : undefined
      })
      ctx.user.tempMail = { email: inbox.email, provider: inbox.provider, createdAt: now(), messages: [] }
      ctx.db?.requestWrite?.()
      return sendButtons(m, ctx.sock, {
         text: [
            '✉️ *Alamat temp mail kamu*',
            inbox.email,
            '',
            `📥 Cek pesan: ${prefix}tempmail inbox`,
            `🔑 Tunggu OTP: ${prefix}tempmail otp`,
            '⚠️ Jangan sebar alamat ini — inbox-nya publik bagi yang tahu alamatnya.'
         ].join('\n'),
         header: '📬 Temp Mail', footer: 'Alamat aktif, tanpa registrasi',
         buttons: [
            { type: 'reply', displayText: '📥 Cek inbox', id: `${prefix}tempmail inbox` },
            { type: 'reply', displayText: '🔑 Tunggu OTP', id: `${prefix}tempmail otp` },
            { type: 'reply', displayText: '✉️ Buat lagi', id: `${prefix}tempmail buat` }
         ]
      })
   }

   const domains = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const list = await api.generatorEmailDomains()
      const shown = list.slice(0, 15)
      const fallbackText = [
         '🌐 *Domain aktif generator.email*', '',
         ...shown.map((domain, i) => `${i + 1}. @${domain}`),
         '', `Buat alamat: ${prefix}tempmail buat [nama] @${shown[0]}`
      ].join('\n')
      return sendList(m, ctx.sock, {
         title: 'Domain Temp Mail',
         text: 'Pilih domain untuk alamat barumu.',
         buttonText: '🌐 Pilih domain',
         footer: 'generator.email domains',
         rows: shown.map(domain => ({
            title: `@${domain}`.slice(0, 24),
            description: 'Buat alamat di domain ini',
            id: `${prefix}tempmail buat @${domain}`
         })),
         fallbackText
      })
   }

   const resolveEmail = (m, ctx, rest) => {
      const explicit = String(rest || '').trim().split(/\s+/)[0]
      if (explicit && explicit.includes('@')) return explicit
      const current = stored(ctx)
      if (current) return current.email
      const prefix = ctx.isPrefix || '.'
      m.reply(`📭 Kamu belum punya alamat temp mail. Buat dulu: ${prefix}tempmail buat`).catch(() => {})
      return null
   }

   const inbox = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      const email = resolveEmail(m, ctx, rest)
      if (!email) return null
      const result = await api.generatorEmailInbox(email)
      if (stored(ctx)?.email === email) {
         ctx.user.tempMail.messages = result.messages.slice(0, 10)
            .map(({ from, subject, date, link }) => ({ from, subject, date, link }))
         ctx.db?.requestWrite?.()
      }
      if (!result.messages.length)
         return sendButtons(m, ctx.sock, {
            text: `📭 Inbox ${email} masih kosong.\n\nKirim email/OTP ke alamat itu, lalu cek lagi atau tunggu dengan ${prefix}tempmail otp.`,
            header: '📬 Temp Mail', footer: 'Inbox kosong',
            buttons: [
               { type: 'reply', displayText: '🔄 Cek lagi', id: `${prefix}tempmail inbox` },
               { type: 'reply', displayText: '🔑 Tunggu OTP', id: `${prefix}tempmail otp` }
            ]
         })
      const shown = result.messages.slice(0, 10)
      const fallbackText = [
         `📥 *Inbox ${email}* (${result.total} pesan)`, '',
         ...shown.map((message, i) =>
            `${i + 1}. *${message.subject || '(tanpa subjek)'}*\n   Dari: ${message.from || '-'}${message.date ? ` • ${message.date}` : ''}\n   ${prefix}tempmail baca ${i + 1}`)
      ].join('\n')
      return sendList(m, ctx.sock, {
         title: 'Inbox Temp Mail',
         text: `Pesan masuk ke ${email}. Pilih untuk membaca isinya.`,
         buttonText: '📥 Pilih pesan',
         footer: `${result.total} pesan`,
         rows: shown.map((message, i) => ({
            title: (message.subject || '(tanpa subjek)').slice(0, 24),
            description: `${message.from || '-'}${message.date ? ` • ${message.date}` : ''}`.slice(0, 72),
            id: `${prefix}tempmail baca ${i + 1}`
         })),
         fallbackText
      })
   }

   const read = async (m, ctx, rest) => {
      const prefix = ctx.isPrefix || '.'
      const current = stored(ctx)
      if (!current) return m.reply(`📭 Kamu belum punya alamat temp mail. Buat dulu: ${prefix}tempmail buat`)
      const index = Number.parseInt(String(rest || '').trim(), 10)
      let message = Number.isInteger(index) && index >= 1 ? current.messages?.[index - 1] : null
      if (!message) {
         const result = await api.generatorEmailInbox(current.email)
         message = Number.isInteger(index) && index >= 1 ? result.messages[index - 1] : result.messages[0]
      }
      if (!message?.link)
         return m.reply(`📭 Pesan tidak ditemukan. Cek daftarnya: ${prefix}tempmail inbox`)
      const detail = await api.generatorEmailReadMessage(current.email, message.link)
      const text = [
         `📖 *${detail.subject || message.subject || '(tanpa subjek)'}*`,
         `Dari: ${detail.from || message.from || '-'}`,
         detail.date || message.date ? `Tanggal: ${detail.date || message.date}` : null,
         detail.otp ? `\n🔑 Kode OTP: *${detail.otp}*` : null,
         detail.verificationLink ? `\n🔗 Link verifikasi: ${detail.verificationLink}` : null,
         detail.bodyText ? `\n${detail.bodyText.slice(0, 3000)}` : '\n(Isi pesan kosong/tidak terbaca.)'
      ].filter(Boolean).join('\n')
      return sendButtons(m, ctx.sock, {
         text, header: '📬 Temp Mail', footer: current.email,
         buttons: [
            { type: 'reply', displayText: '📥 Inbox', id: `${prefix}tempmail inbox` },
            { type: 'reply', displayText: '🔑 Tunggu OTP', id: `${prefix}tempmail otp` }
         ]
      })
   }

   const otp = async (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      const current = stored(ctx)
      if (!current) return m.reply(`📭 Kamu belum punya alamat temp mail. Buat dulu: ${prefix}tempmail buat`)
      await m.react?.('🕒').catch(() => {})
      const code = await api.generatorEmailWaitForCode(
         { email: current.email }, { timeoutMs: TEMPMAIL_OTP_TIMEOUT_MS })
      return m.reply(`🔑 Kode OTP untuk ${current.email}: *${code}*`)
   }

   const run = async (m, ctx) => {
      const { sub, rest } = parseTempmailCommand(ctx.text)
      try {
         if (sub === 'menu' || sub === 'help' || sub === 'bantuan' || sub === 'cara')
            return menu(m, ctx)
         if (sub === 'hapus' || sub === 'delete' || sub === 'lupa') {
            const had = Boolean(stored(ctx))
            ctx.user.tempMail = null
            ctx.db?.requestWrite?.()
            return m.reply(had
               ? '🗑️ Alamat temp mail tersimpan dilupakan bot. (Inbox di generator.email tetap ada bagi yang tahu alamatnya.)'
               : 'Kamu memang belum punya alamat temp mail tersimpan.')
         }
         if (sub === 'domain' || sub === 'domains')
            return await domains(m, ctx)
         if (sub === 'buat' || sub === 'create' || sub === 'baru')
            return await withLimit(m, ctx, () => create(m, ctx, rest))
         if (sub === 'inbox' || sub === 'cek')
            return await withLimit(m, ctx, () => inbox(m, ctx, rest))
         if (sub === 'baca' || sub === 'read')
            return await withLimit(m, ctx, () => read(m, ctx, rest))
         if (sub === 'otp' || sub === 'kode')
            return await withLimit(m, ctx, () => otp(m, ctx))
         return menu(m, ctx)
      } catch (error) {
         reportError('Plugin tools/tempmail', error)
         return m.reply(`❌ ${error.message || 'Fitur Temp Mail gagal.'}`)
      }
   }

   return {
      handlers: [{
         command: ['tempmail'],
         hidden: ['emailgen', 'genemail'],
         category: 'tools',
         limit: false,
         run
      }],
      run
   }
}

export default createTempmailPlugin().handlers
