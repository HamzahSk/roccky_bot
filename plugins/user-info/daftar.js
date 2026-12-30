// .daftar — form pendaftaran native a2ui_form (form_message multi-step,
// jawaban balik lewat nativeFlowResponseMessage). Tidak butuh config
// formApp/Worker lagi: mini app aiRich terbukti live tidak bisa membuka
// WebSocket dari WebView WhatsApp (2026-12-26), jadi jalur HTML/relay di
// bawah dipertahankan hanya sebagai legacy untuk form lama yang masih
// beredar; .daftar selalu mengirim form native.
import { MB } from 'baileys'
import {
   REGISTRATION_FORM_TTL_MS, parseA2UIFormAnswers, registrationFormMessage,
   registrationHtmlPrimitive, storeRegistration, validateNativeRegistration
} from '../../lib/form-app.js'
import { formRelayClient } from '../../lib/form-relay-client.js'
import { reportError } from '../../lib/runtime.js'
import { registerFeatureSessionProvider } from '../../lib/feature-sessions.js'
import { sendFormMessage } from '../../lib/functions/message.js'

const COOLDOWN_MS = 60 * 1000
const lastRequest = new Map()

// MB.sendHtmlApp fork elaina tidak mendukung field `url` pada primitive
// HTML, padahal tanpa url+trusted_sources WebView aiRich ber-origin
// opaque dan WebSocket form gagal. Riwayat live 2026-12-26: tanpa url
// submit onerror cepat; trusted-origin di section biasa hang; embedded
// screen via MB.embeddedScreen/embeddedTab (typename
// FOAUnifiedResponse* + id uuid screen, bubble HTML) tampil tapi submit
// timeout di tahap membuka koneksi. Jadi wire disamakan persis bentuk
// terbukti Yudzxml/Baileys sendHtmlApp embedded: body addText(label),
// embedded screen objek mentah tanpa typename screen/tab, kontainer
// FOAIDNixelButtonSheets, tab id 'tab_0', step_entries kosong di tab
// dan kontainer, section ber-wrapper GenAIUnifiedResponseSection
// (newLayout sudah menambahkannya).
export const buildRegistrationSection = (html, { wsUrl, height = 560 } = {}) => {
   const primitive = registrationHtmlPrimitive({ html, wsUrl })
   primitive.payload = MB.lockHeight(height) + html
   // Fork 1.5.1 newLayout tidak lagi menambah wrapper section; tambahkan
   // manual agar wire legacy sama seperti bentuk terbukti.
   return { __typename: 'GenAIUnifiedResponseSection', ...MB.AIRich.newLayout('Single', primitive) }
}

export const buildRegistrationScreen = (html, { wsUrl, height = 560, title = 'Form Pendaftaran' } = {}) => ({
   title,
   content: [{
      __typename: 'FOAIDNixelButtonSheets',
      tabs: [{
         id: 'tab_0',
         tab_header: title,
         sections: [buildRegistrationSection(html, { wsUrl, height })],
         step_entries: []
      }],
      step_entries: []
   }]
})

export const sendRegistrationForm = async (sock, chat, html, { wsUrl, title = '', label, height = 560 } = {}) => {
   const rich = new MB.AIRich(sock)
   if (title) rich.setTitle(title)
   rich.addText(label ? String(label) : (title || 'Form Pendaftaran'))
   rich.addEmbeddedScreen(buildRegistrationScreen(html, {
      wsUrl, height, title: title || 'Form Pendaftaran'
   }))
   return rich.send(chat, { bypassDownload: false })
}

const sessionKey = (chat, sender) => `${chat}\n${sender}`

// Jawaban form kita dikenali dari id field-nya; jawaban native-flow lain
// (button/list) tidak disentuh passive handler ini.
const looksLikeRegistrationAnswers = answers =>
   answers && typeof answers === 'object' &&
   ('name' in answers || 'city' in answers || 'birthDate' in answers) &&
   'interest' in answers

export const createDaftarPlugin = (deps = {}) => {
   const relay = deps.relay || formRelayClient
   const now = deps.now || Date.now
   const sessions = deps.sessions || new Map() // chat\nsender -> { exp, used }

   const pruneSessions = () => {
      // Sesi kedaluwarsa disimpan sebentar agar jawaban telat dapat pesan
      // jujur, lalu dibersihkan supaya peta tidak tumbuh tanpa batas.
      for (const [key, session] of sessions)
         if (session.exp + 60 * 60 * 1000 <= now()) sessions.delete(key)
   }

   const saveRegistration = async (m, ctx, value) => {
      const setting = ctx.setting || ctx.db?.getSetting?.()
      if (!setting) return m.reply('⚠️ Bot belum siap menyimpan, coba lagi sebentar.')
      const record = { ...value, sender: m.sender, chat: m.chat, at: now() }
      storeRegistration(setting, record)
      ctx.db?.requestWrite?.()
      return m.reply(
         `✅ Pendaftaran diterima!\n\n• Nama: *${record.name}*\n• Kota: ${record.city}\n` +
         `• Tanggal lahir: ${record.birthDate}\n• Minat: ${record.interest}` +
         `${record.note ? `\n• Catatan: ${record.note}` : ''}\n\n` +
         'Data tersimpan di bot. Owner bisa melihatnya dengan .daftar list.')
   }

   const commandHandler = {
      command: ['daftar'],
      category: 'user info',
      limit: false,
      async run(m, ctx) {
         const prefix = ctx.isPrefix || '.'
         const rawText = String(ctx.text || '').trim()
         if (rawText.toLowerCase() === 'list') {
            if (!ctx.isOwner) return m.reply('⚠️ Perintah ini hanya untuk owner.')
            const registrations = Array.isArray(ctx.setting?.registrations) ? ctx.setting.registrations : []
            if (!registrations.length) return m.reply('Belum ada pendaftaran masuk.')
            const lines = registrations.slice(-20).reverse().map((item, index) =>
               `${index + 1}. *${item.name}* — ${item.city}, minat ${item.interest}` +
               `${item.note ? `\n   Catatan: ${item.note}` : ''}`)
            return m.reply(`📋 *Pendaftaran terakhir* (${registrations.length} total)\n\n${lines.join('\n')}`)
         }
         // Fallback manual: .daftar Nama|Kota|2000-01-31|Minat|Catatan
         if (rawText.includes('|')) {
            const [name, city, birthDate, interest, note] = rawText.split('|').map(part => part.trim())
            const valid = validateNativeRegistration({ name, city, birthDate, interest, note })
            if (!valid.ok)
               return m.reply(`⚠️ Pendaftaran manual ditolak: ${valid.reason}.\nFormat: ${prefix}daftar Nama|Kota|2000-01-31|Minat|Catatan`)
            return saveRegistration(m, ctx, valid.value)
         }
         const last = lastRequest.get(m.sender) || 0
         if (now() - last < COOLDOWN_MS)
            return m.reply('⏳ Tunggu sebentar sebelum minta form lagi (maksimal 1x per menit).')
         // Bukan MB.sendA2UIForm: helper itu selalu menyisipkan biz node
         // stripped fork di depan additionalNodes (duplikat, tidak bisa
         // diganti) dan form tidak muncul live. sendFormMessage meniru
         // wire-nya dengan biz node lengkap gaya 1.4.7.
         const sendForm = deps.sendForm ||
            ((sock, chat, options) => sendFormMessage(sock, chat, {
               body: options.body, button: options.button, footer: options.footer,
               payload: options.payload
            }))
         try {
            await sendForm(ctx.sock, m.chat, registrationFormMessage())
         } catch (error) {
            reportError('Form native kirim', error)
            return m.reply(`📝 Form pendaftaran gagal dikirim. Daftar manual dengan format: ${prefix}daftar Nama|Kota|2000-01-31|Minat|Catatan`)
         }
         lastRequest.set(m.sender, now())
         pruneSessions()
         sessions.set(sessionKey(m.chat, m.sender), { exp: now() + REGISTRATION_FORM_TTL_MS, used: false })
      },
      onConnect(sock, ctx) {
         // Legacy relay mini app: tetap dihidupkan bila config formApp
         // terisi agar form HTML lama yang masih beredar bisa submit.
         // Form native tidak membutuhkannya.
         relay.start({ sock, db: ctx?.db || globalThis.db, setting: ctx?.setting || globalThis.db?.getSetting?.() })
      },
      onDisconnect() {
         relay.stop()
      }
   }

   // Passive: jawaban a2ui_form datang sebagai interactiveResponseMessage
   // tanpa command, jadi listener meneruskannya ke event handler.
   const answerHandler = {
      async run(m, ctx) {
         if (m.fromMe || m.type !== 'interactiveResponseMessage') return
         const paramsJson = m.msg?.nativeFlowResponseMessage?.paramsJson
         if (!paramsJson) return
         const answers = parseA2UIFormAnswers(paramsJson)
         if (!looksLikeRegistrationAnswers(answers)) return
         if (ctx) ctx.handled = true // form dikonsumsi; agent diam
         const key = sessionKey(m.chat, m.sender)
         const session = sessions.get(key)
         if (!session)
            return m.reply('⚠️ Form ini tidak dikenal (bot mungkin baru restart). Minta form baru dengan .daftar.')
         if (session.used)
            return m.reply('⚠️ Form ini sudah pernah dipakai. Minta form baru dengan .daftar bila perlu daftar lagi.')
         if (session.exp <= now()) {
            sessions.delete(key)
            return m.reply('⚠️ Form sudah kedaluwarsa (berlaku 15 menit). Minta form baru dengan .daftar.')
         }
         const valid = validateNativeRegistration(answers)
         if (!valid.ok)
            return m.reply(`⚠️ Pendaftaran ditolak: ${valid.reason}. Perbaiki lalu kirim form yang sama lagi, atau minta form baru dengan .daftar.`)
         session.used = true
         return saveRegistration(m, ctx, valid.value)
      }
   }

   // Ringkasan sesi untuk agent (lib/feature-sessions.js): form aktif =
   // jangan kirim form baru; jawaban form milik passive ini.
   const featureSessionInfo = ({ m, prefix = '.' } = {}) => {
      const session = sessions.get(sessionKey(m?.chat, m?.sender))
      if (!session || session.used || session.exp <= now()) return null
      const paramsJson = m?.type === 'interactiveResponseMessage'
         ? m.msg?.nativeFlowResponseMessage?.paramsJson : null
      return {
         id: 'daftar', feature: 'Form pendaftaran', state: 'form',
         title: 'Form Pendaftaran', detail: 'menunggu form diisi pengguna',
         chat: m?.chat, sameChat: true,
         consumes: Boolean(paramsJson) && looksLikeRegistrationAnswers(parseA2UIFormAnswers(paramsJson)),
         commands: { status: `${prefix}daftar` }
      }
   }

   return Object.assign([commandHandler, answerHandler], { featureSessionInfo })
}

const daftarPlugin = createDaftarPlugin()
registerFeatureSessionProvider('daftar', daftarPlugin.featureSessionInfo)
export default daftarPlugin
