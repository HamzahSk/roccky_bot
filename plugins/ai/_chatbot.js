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
//
// Limit policy (the listener never charges passive events, so this plugin
// owns the cost, mirroring plugins/download/_auto-download.js): one answered
// request costs 1 limit, the same as the limit:1 AI commands. Partners
// (which include the owner) bypass the cost; premium users pay from their
// 4x daily allowance. The limit is reserved synchronously before the gateway
// call so concurrent messages/commands cannot spend the same last limit
// twice, and it is refunded in full when the gateway fails, returns no
// answer, or the answer cannot be delivered — users never pay for a
// provider error. No charge happens when the gateway is unconfigured, the
// text is empty, media is refused, another request from the same sender is
// still in flight, or the sender is inside the short post-request cooldown.

const MAX_USER_CHARS = 4000
const MAX_QUOTED_CHARS = 2000
const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const inFlight = new Set()
const cooldownUntil = new Map()

const MAX_INSTRUCTION_CHARS = 2000

// Owner instruction (setinstruction -> setting.botInstruction) defines the
// persona; the text-only guardrail below always stays appended so an
// instruction can never talk the model into claiming tools it does not have.
export function buildSystemPrompt(setting) {
   const date = new Date().toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta', dateStyle: 'full', timeStyle: 'long' })
   const instruction = typeof setting?.botInstruction === 'string' && setting.botInstruction.trim()
      ? setting.botInstruction.trim().slice(0, MAX_INSTRUCTION_CHARS)
      : 'Kamu ROCKYY, AI asisten WhatsApp yang ramah dan membantu.'
   return `${instruction}
Waktu: ${date}.

Jawab hanya dengan teks. Kamu tidak bisa menjalankan kode, membuka URL, mengakses internet, mengirim atau mengedit media, membuat stiker, atau mengunggah file, dan jangan pernah mengklaim bisa melakukannya. Untuk pertanyaan pemrograman, jelaskan jawabannya dan berikan contoh kode sebagai teks biasa. Jika pengguna meminta sesuatu yang butuh kemampuan di luar teks, jelaskan dengan jujur bahwa kamu belum bisa melakukannya.`
}

export default {
   async run(m, { sock, body, setting, func, user, db, isPremium, isPartner, isPrefix }) {
      if (globalThis[Symbol.for('roccky.owner-agent.runtime')]?.activeChats?.has(m.chat)) return
      // .chatgpt chatbot mode owns this sender in this chat: never double-reply.
      if (user?.chatgpt?.chatbot?.chatJid === m.chat && user?.chatgptSession) return
      // .busuu learn owns typed answers in this chat: never double-reply.
      if (user?.busuuLearn?.chatJid === m.chat && user.busuuLearn.expiresAt > Date.now()) return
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

      const senderKey = m.sender || m.chat
      if (!isPartner) {
         const remainingMs = (cooldownUntil.get(senderKey) || 0) - Date.now()
         if (remainingMs > 0)
            return m.reply(`Tunggu ${Math.ceil(remainingMs / 1000)} detik sebelum bertanya lagi ke AI.`)
         cooldownUntil.delete(senderKey)
      }

      // Reserve the limit synchronously (no await between check and deduct)
      // so a second chat or command cannot spend the same limit meanwhile.
      let reserved = false
      let reservedResetDate
      if (!isPartner) {
         const limit = Number.isFinite(user?.limit) ? user.limit : 0
         if (!user || limit < LIMIT_COST) {
            const prefix = isPrefix || setting?.prefixes?.[0] || '.'
            return m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}) untuk bertanya ke AI. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
         }
         user.limit -= LIMIT_COST
         reserved = true
         reservedResetDate = user.limitResetDate
         db?.requestWrite?.()
      }
      const refund = () => {
         if (!reserved) return
         reserved = false
         // A daily reset since the reservation already restored the full
         // allowance; refunding on top would exceed it.
         if (user.limitResetDate === reservedResetDate) {
            user.limit += LIMIT_COST
            db?.requestWrite?.()
         }
      }

      inFlight.add(flightKey)
      const quotedText = m.quoted?.text?.trim()
      const userMessage = quotedText
         ? `[Pesan yang dikutip]\n${quotedText.slice(0, MAX_QUOTED_CHARS)}\n\n[Pesan pengguna]\n${text.slice(0, MAX_USER_CHARS)}`
         : text.slice(0, MAX_USER_CHARS)

      let thinking = null
      try {
         thinking = await sock.sendMessage(m.chat, { text: '🧠 ROCKYY berpikir...' }, { quoted: m }).catch(() => null)
         const answer = await AIFreeSession.getSession(m.sender || m.chat)
            .ask(userMessage, { system: buildSystemPrompt(setting) })
         if (thinking?.key)
            await sock.sendMessage(m.chat, { delete: thinking.key }).catch(() => {})
         if (!answer) {
            refund()
            return m.reply('❌ AI gateway tidak memberikan respons. Limit kamu tidak terpotong. Coba lagi nanti.')
         }
         if (func?.sendAI)
            return await func.sendAI(sock, m.chat, answer, { quoted: m })
         return await m.reply(answer)
      } catch (error) {
         reportError('chatbot', error)
         refund()
         if (thinking?.key)
            await sock.sendMessage(m.chat, { delete: thinking.key }).catch(() => {})
         return m.reply('❌ Terjadi kesalahan saat menghubungi AI gateway. Limit kamu tidak terpotong.')
      } finally {
         inFlight.delete(flightKey)
         if (!isPartner) {
            if (cooldownUntil.size > 1000) {
               const now = Date.now()
               for (const [key, until] of cooldownUntil)
                  if (until <= now) cooldownUntil.delete(key)
            }
            cooldownUntil.set(senderKey, Date.now() + COOLDOWN_MS)
         }
      }
   }
}
