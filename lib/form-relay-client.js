// Client relay form aiRich: bot connect persisten ke Cloudflare Worker
// (workers/form-relay), menerima submit form, memverifikasi token sesi,
// menyimpan pendaftaran, lalu ack balik ke form + konfirmasi WhatsApp.
// Secret hanya hidup di config lokal; tidak pernah di-log/dikirim ke chat.
import WebSocket from 'ws'
import { reportError } from './runtime.js'
import { createFormToken, formAppConfig, identityHash, validateRegistration, verifyFormToken } from './form-app.js'

const MAX_REGISTRATIONS = 500
const MAX_MESSAGE_BYTES = 16 * 1024

export const createFormRelayClient = (deps = {}) => {
   const WebSocketImpl = deps.WebSocketImpl || WebSocket
   const sessions = new Map() // nonce -> { sender, chat, exp, used }
   let socket = null
   let context = null // { sock, db, setting }
   let reconnectTimer = null
   let reconnectDelay = 1000
   let stopped = true

   const pruneSessions = (now = Date.now()) => {
      for (const [nonce, session] of sessions)
         if (session.exp <= now) sessions.delete(nonce)
   }

   const issueToken = ({ sender, chat }) => {
      const config = formAppConfig(deps.config)
      if (!config.configured) return null
      pruneSessions()
      const { token, payload } = createFormToken({ secret: config.secret, sender, chat })
      sessions.set(payload.nonce, { sender, chat, exp: payload.exp, used: false })
      return { token, config }
   }

   const handleSubmit = async message => {
      const config = formAppConfig(deps.config)
      const reply = (ok, text) => {
         try { socket?.send(JSON.stringify({ type: 'ack', id: message.id, ok, message: text })) } catch { /* relay putus */ }
      }
      const verified = verifyFormToken(message.token, { secret: config.secret })
      if (!verified.ok) return reply(false, `Form ditolak: ${verified.reason}.`)
      const session = sessions.get(verified.payload.nonce)
      if (!session) return reply(false, 'Form ditolak: sesi tidak dikenal (bot mungkin baru restart), minta form baru dengan .daftar.')
      if (session.used) return reply(false, 'Form ditolak: form ini sudah pernah dipakai, minta form baru dengan .daftar.')
      if (verified.payload.sub !== identityHash(config.secret, session.sender, session.chat))
         return reply(false, 'Form ditolak: token tidak cocok dengan sesi.')
      const valid = validateRegistration(message.data)
      if (!valid.ok) return reply(false, `Form ditolak: ${valid.reason}.`)
      session.used = true
      const setting = context?.setting || context?.db?.getSetting?.()
      if (!setting) return reply(false, 'Bot belum siap menyimpan, coba lagi sebentar.')
      if (!Array.isArray(setting.registrations)) setting.registrations = []
      const record = {
         ...valid.value,
         sender: session.sender,
         chat: session.chat,
         at: Date.now()
      }
      setting.registrations.push(record)
      if (setting.registrations.length > MAX_REGISTRATIONS)
         setting.registrations.splice(0, setting.registrations.length - MAX_REGISTRATIONS)
      context.db?.requestWrite?.()
      reply(true, 'Pendaftaran diterima. Terima kasih!')
      try {
         await context.sock.sendMessage(session.chat, {
            text: `✅ Pendaftaran diterima!\n\n• Nama: *${record.name}*\n• Kota: ${record.city}\n• Minat: ${record.interest}\n\nData tersimpan di bot. Owner bisa melihatnya dengan .daftar list.`
         })
      } catch (error) { reportError('Form aiRich konfirmasi', error) }
   }

   const connect = () => {
      const config = formAppConfig(deps.config)
      if (!config.configured || stopped) return
      const url = new URL(config.wsUrl)
      url.searchParams.set('role', 'bot')
      socket = new WebSocketImpl(url.href, {
         headers: { 'x-form-relay-secret': config.secret },
         maxPayload: MAX_MESSAGE_BYTES,
         handshakeTimeout: 15000
      })
      socket.on('open', () => { reconnectDelay = 1000 })
      socket.on('message', raw => {
         if (raw.length > MAX_MESSAGE_BYTES) return
         let message
         try { message = JSON.parse(raw.toString()) } catch { return }
         if (message?.type === 'submit')
            void handleSubmit(message).catch(error => reportError('Form aiRich submit', error))
      })
      const scheduleReconnect = () => {
         if (stopped || reconnectTimer) return
         reconnectTimer = setTimeout(() => {
            reconnectTimer = null
            reconnectDelay = Math.min(reconnectDelay * 2, 60000)
            connect()
         }, reconnectDelay)
         reconnectTimer.unref?.()
      }
      socket.on('close', scheduleReconnect)
      socket.on('error', scheduleReconnect)
   }

   return {
      sessions,
      issueToken,
      handleSubmit,
      start(nextContext) {
         context = nextContext
         if (!stopped) return
         stopped = false
         connect()
      },
      stop() {
         stopped = true
         if (reconnectTimer) clearTimeout(reconnectTimer)
         reconnectTimer = null
         try { socket?.close() } catch { /* sudah putus */ }
         socket = null
      },
      get connected() { return socket?.readyState === 1 }
   }
}

// Singleton proses: plugin .daftar dan lifecycle koneksi berbagi client ini.
export const formRelayClient = createFormRelayClient()
