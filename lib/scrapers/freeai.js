import fs from 'node:fs'
import path from 'node:path'
import { fetchBuffer } from '../http.js'
import { reportError } from '../runtime.js'

// Restored from repository history: the chatbot and memory tests still reference it.
const PROXY_URL = 'http://93.115.101.150:11584/proxy?url='
const API_NONCE = 'https://aifreeforever.com/api/chat-nonce'
const API_ANSWER = 'https://aifreeforever.com/api/generate-ai-answer'
const baseHeaders = {
   Accept: '*/*',
   'Accept-Encoding': 'gzip, deflate, br, zstd',
   'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
   Origin: 'https://aifreeforever.com',
   Referer: 'https://aifreeforever.com/tools/free-chat-gpt-no-login',
   'Sec-Ch-Ua': '"Chromium";v="127", "Not)A;Brand";v="99", "Microsoft Edge Simulate";v="127", "Lemur";v="127"',
   'Sec-Ch-Ua-Mobile': '?1',
   'Sec-Ch-Ua-Platform': '"Android"',
   'Sec-Fetch-Dest': 'empty',
   'Sec-Fetch-Mode': 'cors',
   'Sec-Fetch-Site': 'same-origin',
   'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36'
}

function getMimeType(fileName) {
   const ext = path.extname(fileName).toLowerCase()
   const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.txt': 'text/plain' }
   return mimeMap[ext] || 'application/octet-stream'
}

const sessions = new Map()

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

   async _getNonce() {
      try {
         const { buffer } = await fetchBuffer(`${PROXY_URL}${API_NONCE}`, { method: 'GET', headers: baseHeaders })
         const data = JSON.parse(buffer.toString('utf8'))
         return data.nonce
      } catch (error) {
         reportError('AI nonce', error)
         return null
      }
   }

   async ask(question, fileData = null) {
      this.resetTimeout()
      const nonce = await this._getNonce()
      if (!nonce) return null

      let filePayload = null
      if (fileData) {
         try {
            if (typeof fileData === 'string') {
               const absolutePath = path.resolve(fileData)
               if (fs.existsSync(absolutePath)) filePayload = { data: fs.readFileSync(absolutePath).toString('base64'), name: path.basename(absolutePath), type: getMimeType(absolutePath) }
            } else if (fileData.buffer) {
               filePayload = { data: fileData.buffer.toString('base64'), name: fileData.name || 'file', type: fileData.mime || 'application/octet-stream' }
            }
         } catch (error) { reportError('AI file', error) }
      }

      const currentTime = Date.now()
      const payload = {
         question, tone: 'friendly', aiName: '', aiRole: 'assistant', conversationHistory: this.conversationHistory, file: filePayload, format: 'paragraph',
         interactionProof: { nonce, keystrokeCount: 0, pasteEvents: 0, startTime: currentTime, submitTime: currentTime, totalTypingTime: 0 }
      }

      try {
         const { buffer } = await fetchBuffer(`${PROXY_URL}${API_ANSWER}`, { method: 'POST', headers: { ...baseHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
         const responseText = buffer.toString('utf8')
         let aiResponse = responseText
         try {
            const json = JSON.parse(responseText)
            if (json.answer) aiResponse = json.answer
            else if (json.text) aiResponse = json.text
            else if (json.content) aiResponse = json.content
         } catch { /* plain-text responses are also supported */ }

         this.conversationHistory.push({ role: 'user', content: question }, { role: 'assistant', content: aiResponse })
         if (this.conversationHistory.length > 10) this.conversationHistory = this.conversationHistory.slice(-10)
         return aiResponse
      } catch (error) {
         reportError('AI answer', error)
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
