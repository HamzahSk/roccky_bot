import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
   createChatgptAgentAsk, parseChatgptToolReply, resolveAgentBackend
} from '../lib/agent-chatgpt.js'
import { createAgentTools, runAgentLoop } from '../lib/agent.js'
import { parseChatgptCookies, processChatgptSseEvent } from '../lib/scrapers/chatgpt.js'
import { setChatgptSession } from '../lib/chatgpt-session.js'
import agentPlugins from '../plugins/ai/agent.js'

const SECRET = 'fake-test-session-secret-at-least-32-chars'
const savedSecret = globalThis.sessionSecret
beforeEach(() => { globalThis.sessionSecret = SECRET })
afterEach(() => {
   if (savedSecret === undefined) delete globalThis.sessionSecret
   else globalThis.sessionSecret = savedSecret
})

const SENDER = '62811@s.whatsapp.net'
const loggedInUser = () => {
   const user = { agentMemory: [], agentReminders: [], chatgpt: { model: 'auto', conversationId: 'conv-auto-milik-chatgpt' } }
   setChatgptSession(user, SENDER, parseChatgptCookies('oai-did=fake-device; __Secure-next-auth.session-token=fake-token-uji'))
   return user
}
const toolsCtx = user => ({
   m: { chat: 'chat-1', sender: SENDER, pushName: 'Uji' },
   user, db: { requestWrite() {} }, sock: {}, prefix: 'R',
   confirm: async () => true
})

test('backend: user biasa otomatis ChatGPT, belum login diarahkan, fallback owner', () => {
   const user = loggedInUser()
   assert.equal(resolveAgentBackend({ setting: {}, user }).backend, 'chatgpt')
   const guest = {}
   const needs = resolveAgentBackend({ setting: {}, user: guest, gatewayConfigured: true })
   assert.deepEqual([needs.backend, needs.needsLogin], ['chatgpt', true])
   const fallback = resolveAgentBackend({
      setting: { agentGatewayFallback: true }, user: guest, gatewayConfigured: true
   })
   assert.deepEqual([fallback.backend, fallback.fallback], ['gateway', true])
})

test('backend owner: chatgpt/gateway/auto persisten di record owner', () => {
   const owner = loggedInUser()
   assert.equal(resolveAgentBackend({ setting: {}, user: owner, isOwner: true }).backend, 'chatgpt')
   owner.agentBackend = 'gateway'
   assert.equal(resolveAgentBackend({ setting: {}, user: owner, isOwner: true }).backend, 'gateway')
   owner.agentBackend = 'chatgpt'
   assert.equal(resolveAgentBackend({ setting: {}, user: { agentBackend: 'chatgpt' }, isOwner: true }).needsLogin, true)
   assert.equal(resolveAgentBackend({ setting: {}, user: { agentBackend: 'auto' }, isOwner: true }).backend, 'gateway')
})

test('parser tool ChatGPT: persis, fenced, tertanam, bukan tool ditolak', () => {
   assert.equal(parseChatgptToolReply('{"tool":"calculator","arguments":{"expression":"2+2"}}').name, 'calculator')
   assert.equal(parseChatgptToolReply('```json\n{"tool":"get_time","arguments":{}}\n```').name, 'get_time')
   assert.equal(parseChatgptToolReply('Baik, kuhitung dulu. {"tool":"calculator","arguments":{"expression":"3*3"}}').name, 'calculator')
   assert.equal(parseChatgptToolReply('Jawaban biasa tanpa tool.'), null)
   assert.equal(parseChatgptToolReply('{"bukan":"tool"}'), null)
})

test('agent ChatGPT: thinking stream, tool JSON loop, percakapan terpisah dari .chatgpt auto', async () => {
   const user = loggedInUser()
   const prompts = []
   let turn = 0
   const createSession = options => {
      assert.equal(options.conversationId, null) // bukan conv-auto-milik-chatgpt
      return {
         cookies: { toArray: () => options.cookies },
         conversationId: 'conv-agent-1', parentMessageId: 'msg-agent-1',
         async uploadFile() { throw new Error('tidak ada gambar di test ini') },
         async chat(prompt, { onDelta }) {
            prompts.push(prompt)
            turn++
            if (turn === 1) {
               onDelta({ text: '', thinking: 'pengguna minta hitung, pakai calculator' })
               return { text: '{"tool":"calculator","arguments":{"expression":"12*8+4"}}', thinking: 'pengguna minta hitung' }
            }
            onDelta({ text: 'Hasilnya 100.', thinking: '' })
            return { text: 'Hasilnya 100.\nSUGGESTIONS: Rcapcut status | Hitung lagi', thinking: '' }
         }
      }
   }
   const thinkingSeen = []
   const ask = createChatgptAgentAsk({
      user, sender: SENDER, chat: 'chat-1', prefix: 'R', createSession
   })
   const result = await runAgentLoop({
      ask, system: 'SISTEM AGENT', history: [{ role: 'user', content: 'halo sebelumnya' }],
      userText: '12*8+4 berapa?', tools: createAgentTools(toolsCtx(user)),
      onThinking: text => thinkingSeen.push(text)
   })
   assert.equal(result.answer, 'Hasilnya 100.')
   assert.deepEqual(thinkingSeen, ['pengguna minta hitung, pakai calculator'])
   assert.match(prompts[0], /SISTEM AGENT/)
   assert.match(prompts[0], /TOOLS AGENT/)
   assert.match(prompts[0], /run_command\(command\)/)
   assert.match(prompts[0], /halo sebelumnya/)
   assert.match(prompts[1], /\[HASIL TOOL\]\n100/)
   // Percakapan agent tersimpan per chat, percakapan .chatgpt tidak disentuh.
   assert.equal(user.agentChatgptConversations['chat-1'].conversationId, 'conv-agent-1')
   assert.equal(user.chatgpt.conversationId, 'conv-auto-milik-chatgpt')
})

test('agent ChatGPT vision: stiker dikutip jadi attachment, gagal upload tetap tools', async () => {
   const user = loggedInUser()
   const uploads = []
   const okSession = options => ({
      cookies: { toArray: () => options.cookies },
      conversationId: 'conv-vision', parentMessageId: 'msg-vision',
      async uploadFile(file) { uploads.push(file); return { fileId: 'file-1', ...file, sizeBytes: file.data.length } },
      async chat(prompt, { attachments }) {
         assert.equal(attachments.length, 1)
         assert.match(prompt, /terlampir di pesan ini untuk dilihat/)
         return { text: 'Itu stiker kucing.', thinking: '' }
      }
   })
   const image = { kind: 'stiker', label: 'dikutip', mime: 'image/png', dataUri: `data:image/png;base64,${Buffer.from([137, 80, 78, 71]).toString('base64')}` }
   const ask = createChatgptAgentAsk({
      user, sender: SENDER, chat: 'chat-1', prefix: 'R', images: [image], createSession: okSession
   })
   const reply = await ask(
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'stiker apa ini?' }],
      createAgentTools(toolsCtx(user)).definitions, {})
   assert.equal(reply.text, 'Itu stiker kucing.')
   assert.equal(uploads[0].mimeType, 'image/png')
   assert.match(uploads[0].name, /stiker/)

   const failSession = options => ({
      cookies: { toArray: () => options.cookies },
      conversationId: 'conv-vision-2', parentMessageId: 'msg-2',
      async uploadFile() { throw new Error('upload ditolak') },
      async chat(prompt, { attachments }) {
         assert.equal(attachments.length, 0)
         assert.match(prompt, /gagal diunggah ke ChatGPT/)
         assert.match(prompt, /jangan bilang tidak bisa convert/)
         return { text: '{"tool":"run_command","arguments":{"command":"toimage"}}', thinking: '' }
      }
   })
   const askFail = createChatgptAgentAsk({
      user, sender: SENDER, chat: 'chat-2', prefix: 'R', images: [image], createSession: failSession
   })
   const replyFail = await askFail(
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'ubah ke image' }],
      createAgentTools(toolsCtx(user)).definitions, {})
   assert.equal(replyFail.visionRejected, true)
   assert.equal(replyFail.toolCalls[0].name, 'run_command')
})

test('agent ChatGPT belum login: error arahan login, sesi orang lain tidak dipakai', async () => {
   const ask = createChatgptAgentAsk({
      user: {}, sender: SENDER, chat: 'chat-1', prefix: 'R',
      createSession: () => { throw new Error('tidak boleh membuka sesi') }
   })
   await assert.rejects(
      ask([{ role: 'user', content: 'halo' }], [], {}),
      error => error.code === 'CHATGPT_NOT_LOGGED_IN' && /Rchatgpt login/.test(error.message))
})

test('SSE ChatGPT: thoughts jadi thinking, teks final terpisah', () => {
   const state = {
      conversationId: null, messages: new Map(), activeAssistant: null,
      text: '', thinking: '', assets: new Map()
   }
   processChatgptSseEvent({ data: JSON.stringify({
      conversation_id: 'conv-1',
      message: { id: 'm-think', author: { role: 'assistant' }, channel: 'analysis',
         content: { content_type: 'thoughts', parts: [{ summary: 'menganalisis', content: 'pakai tool' }] } }
   }) }, state)
   assert.match(state.thinking, /menganalisis/)
   assert.equal(state.text, '')
   processChatgptSseEvent({ data: JSON.stringify({
      message: { id: 'm-final', author: { role: 'assistant' }, channel: 'final',
         content: { content_type: 'text', parts: ['Jawaban '] } }
   }) }, state)
   processChatgptSseEvent({ data: JSON.stringify({ p: '/message/content/parts/0', o: 'append', v: 'akhir' }) }, state)
   assert.equal(state.text, 'Jawaban akhir')
   assert.equal(state.finalMessageId, 'm-final')
})

test('.agent backend: owner ganti mode, user biasa otomatis ChatGPT', async () => {
   const [commandPlugin] = agentPlugins
   const replies = []
   const m = { chat: 'chat-1', sender: SENDER, reply: async text => { replies.push(text); return text } }
   const owner = loggedInUser()
   await commandPlugin.run(m, {
      sock: {}, setting: { prefixes: ['R'] }, user: owner, db: { requestWrite() {} },
      isOwner: true, isPrefix: 'R', args: ['backend', 'gateway'], text: 'backend gateway'
   })
   assert.equal(owner.agentBackend, 'gateway')
   await commandPlugin.run(m, {
      sock: {}, setting: { prefixes: ['R'] }, user: {}, db: { requestWrite() {} },
      isOwner: false, isPrefix: 'R', args: ['backend', 'gateway'], text: 'backend gateway'
   })
   assert.match(replies.at(-1), /otomatis ChatGPT akunmu sendiri/)
})
