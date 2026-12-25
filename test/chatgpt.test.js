import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
   ChatgptError, createChatgptSession, parseChatgptCookies, solveProofOfWork
} from '../lib/scrapers/chatgpt.js'
import {
   ChatgptSessionError, clearChatgptSession, getChatgptSession, setChatgptSession
} from '../lib/chatgpt-session.js'
import { createChatgptPlugin } from '../plugins/ai/chatgpt.js'
import gatewayChatbot from '../plugins/ai/_chatbot.js'

const SECRET = 'fake-test-session-secret-at-least-32-chars'
const savedSecret = globalThis.sessionSecret
beforeEach(() => { globalThis.sessionSecret = SECRET })
afterEach(() => {
   if (savedSecret === undefined) delete globalThis.sessionSecret
   else globalThis.sessionSecret = savedSecret
})

const FAKE_COOKIE = '__Secure-next-auth.session-token=FAKE-TEST-TOKEN-AAAA; oai-did=fake-device'

test('parse cookie string + Netscape: domain asing dibuang', () => {
   const fromString = parseChatgptCookies(FAKE_COOKIE)
   assert.deepEqual(fromString.map(c => c.name), ['__Secure-next-auth.session-token', 'oai-did'])
   const netscape = [
      '# Netscape HTTP Cookie File',
      '#HttpOnly_.chatgpt.com\tTRUE\t/\tTRUE\t1893456000\t__Secure-next-auth.session-token\tFAKE-TEST-TOKEN-BBBB',
      '.evil.example\tTRUE\t/\tTRUE\t1893456000\tsession\tFAKE',
      'chatgpt.com\tFALSE\t/\tTRUE\t0\toai-did\tfake-device'
   ].join('\n')
   const fromFile = parseChatgptCookies(netscape)
   assert.equal(fromFile.length, 2)
   assert.equal(fromFile[0].httpOnly, true)
   assert.ok(!JSON.stringify(fromFile).includes('evil'))
})

test('enkripsi sesi: plaintext tidak di record, AAD beda user gagal, secret kosong ditolak', () => {
   const user = {}
   const cookies = parseChatgptCookies(FAKE_COOKIE)
   setChatgptSession(user, '62811@s.whatsapp.net', cookies)
   assert.ok(!JSON.stringify(user).includes('FAKE-TEST-TOKEN'))
   assert.equal(getChatgptSession(user, '62811@s.whatsapp.net')[0].value, 'FAKE-TEST-TOKEN-AAAA')
   assert.throws(() => getChatgptSession(user, '62822@s.whatsapp.net'),
      error => error instanceof ChatgptSessionError && error.code === 'SESSION_CORRUPT')
   const other = {}
   assert.throws(() => setChatgptSession(other, '62811@s.whatsapp.net', cookies, ''),
      error => error.code === 'SESSION_SECRET_MISSING')
   assert.equal(other.chatgptSession, undefined)
   assert.equal(clearChatgptSession(user), true)
   assert.equal(getChatgptSession(user, '62811@s.whatsapp.net'), null)
})

test('proof-of-work sentinel menghasilkan token gAAAAAB', () => {
   const token = solveProofOfWork({ seed: 'seed', difficulty: 'fffff' })
   assert.match(token, /^gAAAAAB.+~S$/)
})

const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
const mockFetch = (overrides = {}) => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const parsed = new URL(url)
      calls.push({ url: parsed.href, method: init.method || 'GET', headers: init.headers, body: init.body })
      const route = overrides[parsed.pathname]
      if (route) return route(parsed, init)
      if (parsed.pathname === '/')
         return new Response('<html data-build="test-build"></html>', { headers: { 'content-type': 'text/html' } })
      if (parsed.pathname === '/api/auth/session')
         return Response.json({ accessToken: 'FAKE-ACCESS-TOKEN', expires: '2099-01-01T00:00:00Z', user: { id: 'u1' }, account: { id: 'acc1', planType: 'plus' } })
      if (parsed.pathname === '/backend-api/sentinel/chat-requirements/prepare')
         return Response.json({ prepare_token: 'prepare-token' })
      if (parsed.pathname === '/backend-api/sentinel/chat-requirements')
         return Response.json({ token: 'requirements-token', proofofwork: { required: true, seed: 'seed', difficulty: 'fffff' } })
      if (parsed.pathname === '/backend-api/conversation')
         return new Response(sse([
            { conversation_id: 'conv-1', message: { id: 'msg-1', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Halo '] } } },
            { p: '/message/content/parts/0', o: 'append', v: 'dunia' },
            { type: 'message_stream_complete' }
         ]), { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'oai-sc=rotated; Domain=.chatgpt.com; Path=/; Secure' } })
      if (parsed.pathname === '/backend-api/models')
         return Response.json({ default_model_slug: 'auto', models: [{ slug: 'gpt-test', title: 'GPT Test' }] })
      if (parsed.pathname === '/backend-api/files')
         return Response.json({ file_id: 'file-1', upload_url: 'https://acct.blob.core.windows.net/c/file-1?sig=fake' })
      if (parsed.hostname.endsWith('.blob.core.windows.net'))
         return new Response('', { status: 201 })
      if (parsed.pathname === '/backend-api/files/file-1/uploaded')
         return Response.json({ file_name: 'lampiran.jpg', mime_type: 'image/jpeg', size_bytes: 3 })
      if (parsed.pathname === '/backend-api/files/img-1/download')
         return Response.json({ download_url: 'https://files.oaiusercontent.com/img-1.png', file_name: 'img-1.png', mime_type: 'image/png' })
      if (parsed.hostname === 'files.oaiusercontent.com')
         return new Response(Buffer.from([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } })
      return new Response('not found', { status: 404 })
   }
   return { fetchImpl, calls }
}

test('scraper chat SSE + sentinel + rotasi cookie, token tidak di error', async () => {
   const { fetchImpl, calls } = mockFetch()
   const session = createChatgptSession({ cookies: parseChatgptCookies(FAKE_COOKIE), fetchImpl })
   const result = await session.chat('halo', { model: 'auto' })
   assert.equal(result.text, 'Halo dunia')
   assert.equal(result.conversationId, 'conv-1')
   assert.equal(result.parentMessageId, 'msg-1')
   const conversation = calls.find(call => call.url.includes('/backend-api/conversation'))
   assert.equal(conversation.headers.get('authorization'), 'Bearer FAKE-ACCESS-TOKEN')
   assert.ok(conversation.headers.get('openai-sentinel-proof-token').startsWith('gAAAAAB'))
   assert.ok(session.cookies.toArray().some(cookie => cookie.name === 'oai-sc' && cookie.value === 'rotated'))
})

test('scraper upload lampiran + generate image unduh hasil', async () => {
   const { fetchImpl } = mockFetch({
      '/backend-api/conversation': () => new Response(sse([
         { conversation_id: 'conv-2', message: { id: 'msg-2', author: { role: 'assistant' }, content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'file-service://img-1', width: 10, height: 10 }, 'jadi'] } } }
      ]), { headers: { 'content-type': 'text/event-stream' } })
   })
   const session = createChatgptSession({ cookies: parseChatgptCookies(FAKE_COOKIE), fetchImpl })
   const uploaded = await session.uploadFile({ data: Buffer.from([1, 2, 3]), name: 'lampiran.jpg', mimeType: 'image/jpeg' })
   assert.equal(uploaded.fileId, 'file-1')
   const result = await session.generateImage('kucing')
   assert.equal(result.images.length, 1)
   assert.ok(Buffer.isBuffer(result.images[0].data))
})

test('scraper cookie kedaluwarsa -> CHATGPT_UNAUTHORIZED tanpa bocor', async () => {
   const { fetchImpl } = mockFetch({ '/api/auth/session': () => Response.json({}) })
   const session = createChatgptSession({ cookies: parseChatgptCookies(FAKE_COOKIE), fetchImpl })
   await assert.rejects(session.ensureAuth(), error => {
      assert.equal(error.code, 'CHATGPT_UNAUTHORIZED')
      assert.ok(!error.message.includes('FAKE'))
      return true
   })
})

/* ------------------------------------------------------------ plugin */

const fakeSessionFactory = (overrides = {}) => {
   const calls = []
   const make = options => {
      const session = {
         cookies: { toArray: () => options.cookies },
         conversationId: options.conversationId ?? null,
         parentMessageId: options.parentMessageId ?? null,
         ensureAuth: async () => { calls.push(['auth']); return 'token' },
         listModels: async () => ({ defaultModel: 'auto', models: [{ slug: 'gpt-test', title: 'GPT Test' }] }),
         uploadFile: async file => { calls.push(['upload', file.name]); return { fileId: 'file-1', name: file.name, mimeType: file.mimeType, sizeBytes: file.data.length } },
         chat: async (prompt, opts) => {
            calls.push(['chat', prompt, opts])
            session.conversationId = 'conv-9'
            session.parentMessageId = 'msg-9'
            return { text: `balas: ${prompt}`, conversationId: 'conv-9', parentMessageId: 'msg-9', images: [] }
         },
         generateImage: async prompt => {
            calls.push(['gambar', prompt])
            session.conversationId = 'conv-9'
            return { text: 'gambar jadi', conversationId: 'conv-9', parentMessageId: 'msg-9', images: [{ data: Buffer.from([1]), mimeType: 'image/png' }] }
         },
         editImage: async (prompt, image) => {
            calls.push(['edit', prompt, image.name])
            return { text: 'edit jadi', conversationId: 'conv-9', parentMessageId: 'msg-9', images: [{ data: Buffer.from([1]), mimeType: 'image/png' }] }
         },
         ...overrides
      }
      return session
   }
   return { make, calls }
}

let seq = 0
const harness = ({ plugin, user = { limit: 5, limitResetDate: '2026-12-25' }, isGroup = false, isPartner = false } = {}) => {
   const replies = [], media = [], reactions = []
   const sender = `62811${++seq}@s.whatsapp.net`
   const m = {
      chat: isGroup ? '120363@g.us' : sender,
      sender, isGroup, isPrivate: !isGroup, fromMe: false, isStatus: false,
      isHasPrefix: false, mentionedJid: [], quoted: null, msg: {},
      reply: async text => { replies.push(String(text)) },
      react: async text => { reactions.push(text) }
   }
   const sock = {
      user: { decodedId: '62899@s.whatsapp.net', decodedLid: '999@lid' },
      sendMedia: async (jid, buffer, caption) => { media.push({ jid, buffer, caption }) },
      sendMessage: async () => ({ key: { id: 'x' } })
   }
   const db = { requestWrite: () => {} }
   const context = { sock, db, user, isPartner, isPremium: true, isPrefix: '.', text: '', body: '', setting: {} }
   return { m, context, replies, media, reactions, user, sender, plugin }
}
const loginUser = (h, plugin) => plugin.commandHandler.run(h.m, { ...h.context, text: `login ${FAKE_COOKIE}` })

test('plugin login grup ditolak sebelum cookie diproses; login pribadi terenkripsi', async () => {
   const { make } = fakeSessionFactory()
   const plugin = createChatgptPlugin({ createSession: make })
   const group = harness({ plugin, isGroup: true })
   await plugin.commandHandler.run(group.m, { ...group.context, text: `login ${FAKE_COOKIE}` })
   assert.match(group.replies.join('\n'), /chat pribadi/)
   assert.equal(group.user.chatgptSession, undefined)

   const priv = harness({ plugin })
   await loginUser(priv, plugin)
   assert.match(priv.replies.join('\n'), /Login ChatGPT berhasil/)
   assert.ok(!JSON.stringify(priv.user).includes('FAKE-TEST-TOKEN'))
   assert.ok(!priv.replies.join('\n').includes('FAKE'))
})

test('plugin chat + gambar + model + reset, limit terpotong sekali', async () => {
   const { make, calls } = fakeSessionFactory()
   const plugin = createChatgptPlugin({ createSession: make })
   const h = harness({ plugin })
   await loginUser(h, plugin)
   await plugin.commandHandler.run(h.m, { ...h.context, text: 'halo apa kabar' })
   await plugin.whenIdle()
   assert.match(h.replies.join('\n'), /balas: halo apa kabar/)
   assert.equal(h.user.limit, 4)
   assert.equal(h.user.chatgpt.conversationId, 'conv-9')

   await plugin.commandHandler.run(h.m, { ...h.context, text: 'gambar kucing' })
   await plugin.whenIdle()
   assert.equal(h.media.length, 1)
   assert.equal(h.user.limit, 3)

   await plugin.commandHandler.run(h.m, { ...h.context, text: 'model gpt-test' })
   assert.equal(h.user.chatgpt.model, 'gpt-test')
   await plugin.commandHandler.run(h.m, { ...h.context, text: 'model ngawur' })
   assert.match(h.replies.join('\n'), /tidak tersedia/)
   await plugin.commandHandler.run(h.m, { ...h.context, text: 'reset' })
   assert.equal(h.user.chatgpt.conversationId, null)
   assert.ok(calls.some(call => call[0] === 'gambar'))
})

test('plugin belum login + gagal chat refund limit + cookie kedaluwarsa bersihkan sesi', async () => {
   const failing = fakeSessionFactory({
      chat: async () => { throw new ChatgptError('CHATGPT_RATE_LIMIT', 'ChatGPT membatasi akun ini sementara (rate limit/kuota). Coba lagi nanti.', 429) }
   })
   const plugin = createChatgptPlugin({ createSession: failing.make })
   const h = harness({ plugin })
   await plugin.commandHandler.run(h.m, { ...h.context, text: 'halo' })
   await plugin.whenIdle()
   assert.match(h.replies.join('\n'), /belum login/)
   assert.equal(h.user.limit, 5)

   await loginUser(h, plugin)
   await plugin.commandHandler.run(h.m, { ...h.context, text: 'halo' })
   await plugin.whenIdle()
   assert.match(h.replies.join('\n'), /rate limit/)
   assert.equal(h.user.limit, 5, 'limit direfund')

   const expired = createChatgptPlugin({
      createSession: fakeSessionFactory({
         chat: async () => { throw new ChatgptError('CHATGPT_UNAUTHORIZED', 'kedaluwarsa', 401) }
      }).make
   })
   const h2 = harness({ plugin: expired })
   await loginUser(h2, expired)
   await expired.commandHandler.run(h2.m, { ...h2.context, text: 'chatbot on' })
   assert.ok(h2.user.chatgpt.chatbot)
   await expired.commandHandler.run(h2.m, { ...h2.context, text: 'halo' })
   await expired.whenIdle()
   assert.equal(h2.user.chatgptSession, undefined)
   assert.equal(h2.user.chatgpt, undefined)
   assert.match(h2.replies.join('\n'), /kedaluwarsa/)
})

test('mode chatbot hanya chat itu, grup mention-only, auto-reset 6 jam', async () => {
   let clock = 1_000_000
   const { make, calls } = fakeSessionFactory()
   const plugin = createChatgptPlugin({ createSession: make, now: () => clock })
   const h = harness({ plugin, isGroup: true })
   // login harus pribadi: pakai user yang sama lewat chat pribadi dulu
   const priv = { ...h.m, chat: h.sender, isGroup: false, isPrivate: true }
   await plugin.commandHandler.run(priv, { ...h.context, text: `login ${FAKE_COOKIE}` })
   await plugin.commandHandler.run(h.m, { ...h.context, text: 'chatbot on' })
   assert.equal(h.user.chatgpt.chatbot.chatJid, '120363@g.us')

   // grup tanpa mention: diam
   await plugin.passiveHandler.run(h.m, { ...h.context, body: 'halo grup' })
   await plugin.whenIdle()
   assert.ok(!calls.some(call => call[0] === 'chat'))
   // mention bot: balas
   h.m.mentionedJid = ['62899@s.whatsapp.net']
   clock += 10000
   await plugin.passiveHandler.run(h.m, { ...h.context, body: '@62899 halo bot' })
   await plugin.whenIdle()
   assert.ok(calls.some(call => call[0] === 'chat' && call[1] === 'halo bot'))
   // chat lain: diam
   const other = { ...h.m, chat: '120999@g.us' }
   clock += 10000
   await plugin.passiveHandler.run(other, { ...h.context, body: '@62899 halo' })
   await plugin.whenIdle()
   assert.equal(calls.filter(call => call[0] === 'chat').length, 1)
   // idle > 6 jam: auto-reset + pemberitahuan
   h.user.chatgpt.lastUsedAt = clock - 7 * 60 * 60 * 1000
   clock += 10000
   await plugin.passiveHandler.run(h.m, { ...h.context, body: '@62899 lagi' })
   await plugin.whenIdle()
   assert.match(h.replies.join('\n'), /otomatis direset/)
})

test('gateway chatbot tidak dobel balas saat mode .chatgpt aktif', async () => {
   const replies = []
   const user = {
      limit: 5, limitResetDate: '2026-12-25',
      chatgptSession: { v: 1, iv: 'x', tag: 'y', data: 'z' },
      chatgpt: { chatbot: { chatJid: 'chat@test' } }
   }
   const m = {
      chat: 'chat@test', sender: '62811@s.whatsapp.net', fromMe: false,
      quoted: null, msg: {}, reply: async text => { replies.push(text) }
   }
   await gatewayChatbot.run(m, {
      sock: { sendMessage: async () => ({ key: { id: 'x' } }) },
      body: 'halo', setting: { chatBot: true }, func: {}, user,
      db: { requestWrite: () => {} }, isPremium: true, isPartner: false, isPrefix: '.'
   })
   assert.deepEqual(replies, [])
   assert.equal(user.limit, 5)
})
