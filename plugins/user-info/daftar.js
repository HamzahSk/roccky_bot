// .daftar — form pendaftaran mini app aiRich (HTML di dalam bubble,
// submit lewat WebSocket ke relay Cloudflare Worker, lihat
// workers/form-relay/). Android saja; kartu bisa dipangkas gerbang
// unknown-sender WhatsApp, jadi selalu ada fallback teks.
import { MB } from 'baileys'
import { buildRegistrationHtml, formAppConfig, registrationHtmlPrimitive } from '../../lib/form-app.js'
import { formRelayClient } from '../../lib/form-relay-client.js'
import { reportError } from '../../lib/runtime.js'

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
   return MB.AIRich.newLayout('Single', primitive)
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

export const createDaftarPlugin = (deps = {}) => {
   const relay = deps.relay || formRelayClient
   const sendHtmlApp = deps.sendHtmlApp || sendRegistrationForm
   const now = deps.now || Date.now

   const handler = {
      command: ['daftar'],
      category: 'user info',
      limit: false,
      async run(m, ctx) {
         const prefix = ctx.isPrefix || '.'
         const sub = String(ctx.text || '').trim().toLowerCase()
         if (sub === 'list') {
            if (!ctx.isOwner) return m.reply('⚠️ Perintah ini hanya untuk owner.')
            const registrations = Array.isArray(ctx.setting?.registrations) ? ctx.setting.registrations : []
            if (!registrations.length) return m.reply('Belum ada pendaftaran masuk.')
            const lines = registrations.slice(-20).reverse().map((item, index) =>
               `${index + 1}. *${item.name}* — ${item.city}, minat ${item.interest}` +
               `${item.note ? `\n   Catatan: ${item.note}` : ''}`)
            return m.reply(`📋 *Pendaftaran terakhir* (${registrations.length} total)\n\n${lines.join('\n')}`)
         }
         const config = formAppConfig(deps.config)
         if (!config.configured)
            return m.reply('📝 Form pendaftaran belum aktif. Owner perlu deploy relay Cloudflare Worker (folder workers/form-relay) lalu isi formApp.wsUrl + formApp.secret di config.js bot.')
         const last = lastRequest.get(m.sender) || 0
         if (now() - last < COOLDOWN_MS)
            return m.reply('⏳ Tunggu sebentar sebelum minta form lagi (maksimal 1x per menit).')
         relay.start({ sock: ctx.sock, db: ctx.db, setting: ctx.setting })
         const issued = relay.issueToken({ sender: m.sender, chat: m.chat })
         if (!issued) return m.reply('📝 Form pendaftaran belum aktif (config relay belum lengkap).')
         lastRequest.set(m.sender, now())
         const html = buildRegistrationHtml({ wsUrl: config.wsUrl, token: issued.token })
         try {
            await sendHtmlApp(ctx.sock, m.chat, html, {
               wsUrl: config.wsUrl,
               title: 'Form Pendaftaran',
               label: '📝 Form pendaftaran — buka di WhatsApp Android untuk mengisi. ' +
                  'Form berlaku 15 menit dan sekali pakai. ' +
                  'Kalau kartu ini kosong/terpangkas di perangkatmu, balas pesan ini dan owner akan membantu pendaftaran manual.',
               height: 560
            })
         } catch (error) {
            reportError('Form aiRich kirim', error)
            return m.reply(`📝 Form pendaftaran gagal dikirim sebagai mini app. Coba lagi sebentar, atau daftar manual dengan mengirim nama, tanggal lahir, kota, dan minat ke chat ini. (${prefix}daftar untuk mencoba lagi)`)
         }
      },
      onConnect(sock, ctx) {
         // ctx lifecycle hanya membawa sock; db/setting diambil dari
         // global yang dipasang socket.js bila tersedia.
         relay.start({ sock, db: ctx?.db || globalThis.db, setting: ctx?.setting || globalThis.db?.getSetting?.() })
      },
      onDisconnect() {
         relay.stop()
      }
   }
   return handler
}

export default createDaftarPlugin()
