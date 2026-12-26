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
// opaque dan WebSocket form gagal. Primitive manual trusted-origin di
// section biasa pun live-nya hang (submit timeout tanpa onerror), jadi
// form dikirim sebagai embedded screen (bottom-sheet) — bentuk
// trusted-origin yang terbukti di komunitas (Yudzxml/Baileys:
// embedded:true, kontainer FOAIDNixelButtonSheets). Bubble-nya kecil
// berisi ajakan ketuk; form HTML duduk di satu tab sheet.
export const buildRegistrationSection = (html, { wsUrl, height = 560 } = {}) => {
   const primitive = registrationHtmlPrimitive({ html, wsUrl })
   primitive.payload = MB.lockHeight(height) + html
   return MB.AIRich.newLayout('Single', primitive)
}

export const buildRegistrationScreen = (html, { wsUrl, height = 560, title = 'Form Pendaftaran' } = {}) =>
   MB.embeddedScreen({
      title,
      typename: MB.EMBEDDED_SCREEN_TYPENAME,
      tabsTypename: 'FOAIDNixelButtonSheets',
      tabs: [MB.embeddedTab({
         id: 'tab_form',
         tabHeader: title,
         typename: MB.EMBEDDED_SCREEN_TAB_TYPENAME,
         sections: [buildRegistrationSection(html, { wsUrl, height })]
      })]
   })

export const sendRegistrationForm = async (sock, chat, html, { wsUrl, title = '', label, height = 560 } = {}) => {
   const rich = new MB.AIRich(sock)
   if (title) rich.setTitle(title)
   rich.addSection(
      MB.htmlSection('<div style="font-family:system-ui,sans-serif;padding:4px 2px">' +
         '<b>📝 Form Pendaftaran</b><br>Ketuk untuk membuka dan mengisi form.</div>'),
      label ? { text: String(label) } : {}
   )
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
