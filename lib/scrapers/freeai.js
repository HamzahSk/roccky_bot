import { askAiGateway, isAiGatewayConfigured } from '../ai-gateway.js'
import { reportError } from '../runtime.js'

// The AIFreeSession name and interface are kept for existing callers, but the
// old free-provider session behind a plaintext HTTP proxy is gone. Requests
// now go through the operator-configured HTTPS AI gateway
// (lib/ai-gateway.js, `global.aiGateway`) and carry text only: attached media
// is never uploaded anywhere by this module.
//
// Behaviour when the gateway is not configured: `ask()` returns null without
// any network request, so passive callers stay silent instead of spamming
// configuration errors into chats. Provider failures also return null (the
// previous contract); only the safe error code is logged.

const sessions = new Map()
const MAX_HISTORY_ENTRIES = 10
const MAX_STORED_CHARS = 4000

export class AIFreeSession {
   constructor(userId) {
      this.userId = userId
      this.conversationHistory = []
      this.timeout = null
      this.resetTimeout()
   }

   static getSession(userId) {
      if (!sessions.has(userId)) sessions.set(userId, new AIFreeSession(userId))
      return sessions.get(userId)
   }

   resetTimeout() {
      if (this.timeout) clearTimeout(this.timeout)
      this.timeout = setTimeout(() => this.clearSession(), 5 * 60 * 1000)
      this.timeout.unref?.()
   }

   // `options` may carry { system, config, fetchImpl, signal }. The legacy
   // second argument was file data (a path or { buffer, name, mime }); media
   // is not supported by the text gateway and is refused loudly instead of
   // being silently uploaded or ignored.
   async ask(question, options = {}) {
      this.resetTimeout()
      if (typeof options === 'string' || options?.buffer || options?.data)
         throw new TypeError('AIFreeSession hanya mendukung teks; media tidak diunggah atau diproses oleh gateway teks.')
      if (typeof question !== 'string' || !question.trim()) return null
      const { system, config, fetchImpl, signal } = options || {}
      if (!isAiGatewayConfigured(config)) return null
      const messages = [
         ...(system ? [{ role: 'system', content: system }] : []),
         ...this.conversationHistory,
         { role: 'user', content: question }
      ]
      try {
         const answer = await askAiGateway(messages, { config, fetchImpl, signal })
         this.conversationHistory.push(
            { role: 'user', content: question.slice(0, MAX_STORED_CHARS) },
            { role: 'assistant', content: answer.slice(0, MAX_STORED_CHARS) }
         )
         if (this.conversationHistory.length > MAX_HISTORY_ENTRIES)
            this.conversationHistory = this.conversationHistory.slice(-MAX_HISTORY_ENTRIES)
         return answer
      } catch (error) {
         reportError('AI gateway', error)
         return null
      }
   }

   clearSession() {
      if (this.timeout) clearTimeout(this.timeout)
      this.timeout = null
      this.conversationHistory = []
      sessions.delete(this.userId)
   }
}
