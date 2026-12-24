import { isAiGatewayConfigured } from '../../lib/ai-gateway.js'
import { AIFreeSession } from '../../lib/scrapers/freeai.js'
import { reportError } from '../../lib/runtime.js'

// Passive text chatbot for premium users, backed by the operator-configured
// AI gateway (lib/ai-gateway.js). This plugin deliberately has no tools or
// actions: model output is only ever sent back as plain text. It never
// executes code, never fetches URLs from the model or the user, and never
// downloads or uploads attached media.
//
// When the gateway is not configured (empty/placeholder apiKey, model, or
// endpoint) the chatbot stays completely silent: no reply and no per-message
// log, so an unconfigured deployment does not spam chats. Attached media gets
// one honest explanation instead of being processed or uploaded.

const MAX_USER_CHARS = 4000
const MAX_QUOTED_CHARS = 2000
const inFlight = new Set()

function buildSystemPrompt() {
   const date = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'full', timeStyle: 'long' })
   return `Kamu ROCKYY, AI asisten WhatsApp yang ramah dan membantu.
Waktu: ${date} WIB.

Jawab hanya dengan teks. Kamu tidak bisa menjalankan kode, membuka URL, mengakses internet, mengirim atau mengedit media, membuat stiker, atau mengunggah file, dan jangan pernah mengklaim bisa melakukannya. Untuk pertanyaan pemrograman, jelaskan jawabannya dan berikan contoh kode sebagai teks biasa. Jika pengguna meminta sesuatu yang butuh kemampuan di luar teks, jelaskan dengan jujur bahwa kamu belum bisa melakukannya.`
}

export default {
   async run(m, { sock, body, setting, func, isPremium }) {
      if (globalThis[Symbol.for('roccky.owner-agent.runtime')]?.activeChats?.has(m.chat)) return
      if (!setting?.chatBot || !isPremium || m.fromMe) return
      if (!isAiGatewayConfigured()) return

      const quoted = m.quoted || m
      const mimetype = (quoted.msg || quoted)?.mimetype || ''
      if (mimetype)
         return m.reply('Maaf, gateway AI teks saat ini belum memproses media (gambar, video, audio, stiker, atau file), jadi media kamu tidak diunduh atau diunggah ke mana pun. Silakan kirim pertanyaan dalam bentuk teks.')

      const text = (body || '').trim()
      if (!text) return

      const flightKey = `${m.chat}:${m.sender || ''}`
      if (inFlight.has(flightKey))
         return m.reply('Tunggu sebentar, pesan sebelumnya masih diproses.')
      inFlight.add(flightKey)

      const quotedText = m.quoted?.text?.trim()
      const userMessage = quotedText
         ? `[Pesan yang dikutip]\n${quotedText.slice(0, MAX_QUOTED_CHARS)}\n\n[Pesan pengguna]\n${text.slice(0, MAX_USER_CHARS)}`
         : text.slice(0, MAX_USER_CHARS)

      let thinking = null
      try {
         thinking = await sock.sendMessage(m.chat, { text: '🧠 ROCKYY berpikir...' }, { quoted: m }).catch(() => null)
         const answer = await AIFreeSession.getSession(m.sender || m.chat)
            .ask(userMessage, { system: buildSystemPrompt() })
         if (thinking?.key)
            await sock.sendMessage(m.chat, { delete: thinking.key }).catch(() => {})
         if (!answer)
            return m.reply('❌ AI gateway tidak memberikan respons. Coba lagi nanti.')
         if (func?.sendAI)
            return func.sendAI(sock, m.chat, answer, { quoted: m })
         return m.reply(answer)
      } catch (error) {
         reportError('chatbot', error)
         if (thinking?.key)
            await sock.sendMessage(m.chat, { delete: thinking.key }).catch(() => {})
         return m.reply('❌ Terjadi kesalahan saat menghubungi AI gateway.')
      } finally {
         inFlight.delete(flightKey)
      }
   }
}
