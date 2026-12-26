// Relay WebSocket form pendaftaran mini app aiRich.
// Satu Durable Object = satu room: koneksi bot (header secret) dan
// koneksi form (token HMAC sekali pakai dari bot). Submit form
// diteruskan ke bot, ack bot diteruskan balik ke form. Data
// pendaftaran TIDAK disimpan di Worker — bot offline = error jujur.
import { isValidSubmitData, parseRelayMessage, timingSafeEqualBytes, verifyFormToken } from './relay-core.js'

const encoder = new TextEncoder()
const secretMatches = (given, expected) =>
   Boolean(given && expected) && timingSafeEqualBytes(encoder.encode(given), encoder.encode(expected))

export class FormRelay {
   constructor(state, env) {
      this.state = state
      this.env = env
   }

   socketsByRole(role) {
      return this.state.getWebSockets().filter(socket => socket.deserializeAttachment()?.role === role)
   }

   async fetch(request) {
      if (request.headers.get('Upgrade') !== 'websocket')
         return new Response('WebSocket only', { status: 426 })
      const url = new URL(request.url)
      const role = url.searchParams.get('role')
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)
      if (role === 'bot') {
         if (!secretMatches(request.headers.get('x-form-relay-secret'), this.env.FORM_RELAY_SECRET))
            return new Response('Unauthorized', { status: 401 })
         // Satu bot saja: koneksi bot lama ditutup.
         for (const old of this.socketsByRole('bot')) {
            try { old.close(4000, 'digantikan koneksi bot baru') } catch { /* sudah putus */ }
         }
         this.state.acceptWebSocket(server)
         server.serializeAttachment({ role: 'bot' })
      } else {
         this.state.acceptWebSocket(server)
         server.serializeAttachment({ role: 'form', authed: false })
      }
      return new Response(null, { status: 101, webSocket: client })
   }

   async webSocketMessage(socket, raw) {
      const attachment = socket.deserializeAttachment() || {}
      const message = parseRelayMessage(raw)
      const send = payload => { try { socket.send(JSON.stringify(payload)) } catch { /* putus */ } }
      if (!message) return send({ type: 'error', ok: false, message: 'Pesan tidak valid.' })

      if (attachment.role === 'bot') {
         if (message.type !== 'ack' || typeof message.id !== 'string') return
         const form = this.socketsByRole('form')
            .find(candidate => candidate.deserializeAttachment()?.submitId === message.id)
         if (form) {
            try {
               form.send(JSON.stringify({
                  type: 'ack', ok: Boolean(message.ok),
                  message: String(message.message || '').slice(0, 300)
               }))
               form.close(1000, 'selesai')
            } catch { /* form sudah putus */ }
         }
         return
      }

      // Peran form: wajib auth token dulu, satu submit saja.
      if (!attachment.authed) {
         if (message.type !== 'auth' || message.role !== 'form')
            return send({ type: 'error', ok: false, message: 'Auth dulu.' })
         const verified = await verifyFormToken(message.token, this.env.FORM_RELAY_SECRET)
         if (!verified.ok) {
            send({ type: 'error', ok: false, message: `Form ditolak: ${verified.reason}.` })
            return socket.close(4001, 'token ditolak')
         }
         socket.serializeAttachment({ role: 'form', authed: true, token: message.token, nonce: verified.payload.nonce })
         return send({ type: 'auth-ok' })
      }
      if (attachment.submitted)
         return send({ type: 'error', ok: false, message: 'Form ini sudah dikirim.' })
      if (message.type !== 'submit' || !isValidSubmitData(message.data))
         return send({ type: 'error', ok: false, message: 'Data form tidak valid.' })
      const bot = this.socketsByRole('bot')[0]
      if (!bot) {
         send({ type: 'error', ok: false, message: 'Bot sedang offline, pendaftaran belum bisa diterima. Coba lagi nanti.' })
         return socket.close(4002, 'bot offline')
      }
      const id = crypto.randomUUID()
      socket.serializeAttachment({ ...attachment, submitted: true, submitId: id })
      try {
         bot.send(JSON.stringify({ type: 'submit', id, token: attachment.token, data: message.data }))
      } catch {
         send({ type: 'error', ok: false, message: 'Bot tidak terhubung, coba lagi nanti.' })
         socket.close(4002, 'bot putus')
      }
   }

   webSocketClose() { /* hibernation API membersihkan sendiri */ }
   webSocketError() { /* idem */ }
}

export default {
   async fetch(request, env) {
      const id = env.FORM_RELAY.idFromName('relay')
      return env.FORM_RELAY.get(id).fetch(request)
   }
}
