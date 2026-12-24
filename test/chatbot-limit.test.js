import test from 'node:test'
import assert from 'node:assert/strict'
import chatbot from '../plugins/ai/_chatbot.js'

// Offline mock tests for the passive chatbot limit/cooldown policy and the
// honest-failure replies of tourl/sfileupl. No config.js is imported: each
// test installs its own global.aiGateway and a mock fetch. tourl is imported
// dynamically because its uploader chain needs installed dependencies; where
// they are absent that one test skips instead of failing the whole file
// (the rest of the suite already requires the installed dependency tree).

const gatewayConfig = (overrides = {}) => ({
   apiKey: 'test-key',
   model: 'test-model',
   endpoint: 'https://ai-gateway.test/v1',
   apiType: 'chat-completions',
   timeoutMs: 60000,
   maxResponseBytes: 1048576,
   ...overrides
})

const chatReply = content => new Response(
   JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
   { status: 200, headers: { 'content-type': 'application/json' } }
)

let senderSeq = 0
const harness = ({ limit = 10, isPartner = false } = {}) => {
   const replies = [], aiReplies = []
   const m = {
      chat: 'chat@test',
      // Unique sender per harness: cooldown, in-flight, and gateway session
      // state are keyed by sender and must not leak between tests.
      sender: `sender-${++senderSeq}@test`,
      fromMe: false,
      quoted: null,
      msg: {},
      async reply(text) { replies.push(text) }
   }
   const sock = {
      async sendMessage() { return { key: { id: 'thinking' } } }
   }
   const func = { async sendAI(sockArg, chat, text) { aiReplies.push(text) } }
   const user = { limit, limitResetDate: '2026-12-24' }
   let writes = 0
   const db = { requestWrite() { writes++ } }
   const context = {
      sock,
      body: 'halo',
      setting: { chatBot: true, prefixes: ['.'] },
      func,
      user,
      db,
      isPremium: true,
      isPartner,
      isPrefix: '.'
   }
   return { m, context, replies, aiReplies, user, writes: () => writes }
}

const withGateway = (t, fetchImpl, config = gatewayConfig()) => {
   const previous = globalThis.aiGateway
   globalThis.aiGateway = config
   t.after(() => { globalThis.aiGateway = previous })
   let fetchCalls = 0
   t.mock.method(globalThis, 'fetch', async (...args) => {
      fetchCalls++
      return fetchImpl(...args)
   })
   return () => fetchCalls
}

test('chatbot charges premium users 1 limit per answered request', async t => {
   const fetchCalls = withGateway(t, async () => chatReply('halo juga'))
   const h = harness({ limit: 10 })
   await chatbot.run(h.m, h.context)
   assert.deepEqual(h.aiReplies, ['halo juga'])
   assert.equal(h.user.limit, 9)
   assert.ok(h.writes() >= 1)
   assert.equal(fetchCalls(), 1)
})

test('chatbot partner bypasses the limit cost entirely', async t => {
   const fetchCalls = withGateway(t, async () => chatReply('untuk partner'))
   const h = harness({ limit: 0, isPartner: true })
   await chatbot.run(h.m, h.context)
   assert.deepEqual(h.aiReplies, ['untuk partner'])
   assert.equal(h.user.limit, 0)
   assert.equal(fetchCalls(), 1)
})

test('chatbot refuses when limit is exhausted without calling the gateway', async t => {
   const fetchCalls = withGateway(t, async () => chatReply('tidak boleh'))
   const h = harness({ limit: 0 })
   await chatbot.run(h.m, h.context)
   assert.equal(fetchCalls(), 0)
   assert.deepEqual(h.aiReplies, [])
   assert.equal(h.replies.length, 1)
   assert.match(h.replies[0], /Limit tidak cukup/)
   assert.match(h.replies[0], /`\.claim`/)
   assert.equal(h.user.limit, 0)
})

test('chatbot refunds the reserved limit when the gateway fails', async t => {
   const fetchCalls = withGateway(t, async () => new Response('provider down', { status: 500 }))
   const h = harness({ limit: 3 })
   await chatbot.run(h.m, h.context)
   assert.equal(fetchCalls(), 1)
   assert.deepEqual(h.aiReplies, [])
   assert.equal(h.user.limit, 3)
   assert.match(h.replies.at(-1), /tidak terpotong/)
})

test('chatbot refunds the reserved limit on an empty gateway answer', async t => {
   withGateway(t, async () => chatReply(''))
   const h = harness({ limit: 3 })
   await chatbot.run(h.m, h.context)
   assert.deepEqual(h.aiReplies, [])
   assert.equal(h.user.limit, 3)
})

test('chatbot does not charge for media, empty text, or an unconfigured gateway', async t => {
   const fetchCalls = withGateway(t, async () => chatReply('ok'))

   const media = harness({ limit: 5 })
   media.m.msg = { mimetype: 'image/jpeg' }
   await chatbot.run(media.m, media.context)
   assert.match(media.replies[0], /belum memproses media/)
   assert.equal(media.user.limit, 5)

   const empty = harness({ limit: 5 })
   await chatbot.run(empty.m, { ...empty.context, body: '   ' })
   assert.deepEqual(empty.replies, [])
   assert.equal(empty.user.limit, 5)
   assert.equal(fetchCalls(), 0)

   const unconfigured = harness({ limit: 5 })
   globalThis.aiGateway = gatewayConfig({ apiKey: '', model: '' })
   await chatbot.run(unconfigured.m, unconfigured.context)
   assert.deepEqual(unconfigured.replies, [])
   assert.equal(unconfigured.user.limit, 5)
   assert.equal(fetchCalls(), 0)
})

test('chatbot cooldown blocks an immediate second question without charging', async t => {
   const fetchCalls = withGateway(t, async () => chatReply('jawaban'))
   const h = harness({ limit: 10 })
   await chatbot.run(h.m, h.context)
   assert.equal(h.user.limit, 9)
   await chatbot.run(h.m, h.context)
   assert.equal(fetchCalls(), 1)
   assert.equal(h.user.limit, 9)
   assert.match(h.replies.at(-1), /Tunggu \d+ detik/)
})

test('chatbot in-flight guard reserves the limit only once', async t => {
   let release
   const gate = new Promise(resolve => { release = resolve })
   const fetchCalls = withGateway(t, async () => {
      await gate
      return chatReply('selesai')
   })
   const h = harness({ limit: 1 })
   const first = chatbot.run(h.m, h.context)
   // The reservation is synchronous: the last limit is already spent while
   // the gateway call is still in flight.
   assert.equal(h.user.limit, 0)
   await chatbot.run(h.m, h.context)
   assert.match(h.replies.at(-1), /masih diproses/)
   assert.equal(fetchCalls(), 1)
   release()
   await first
   assert.deepEqual(h.aiReplies, ['selesai'])
   assert.equal(h.user.limit, 0)
})

const mediaMessage = () => {
   const replies = [], reactions = []
   const m = {
      chat: 'chat@test',
      sender: 'sender@test',
      quoted: null,
      msg: { mimetype: 'image/jpeg' },
      async download() { return Buffer.from('fake-image') },
      async reply(text) { replies.push(text) },
      async react(emoji) { reactions.push(emoji) }
   }
   return { m, replies, reactions }
}

test('tourl reports failure honestly when every upload host fails', async t => {
   let tourl
   try {
      // tourl's frame/uploader chain reads config globals and the loaded
      // Func namespace, like the architecture/media tests set up.
      try { await import('../config.js') } catch {
         globalThis.ownerName ??= 'Test Owner'
         globalThis.ownerNumber ??= '628000000000'
         globalThis.botName ??= 'ROCCKY BOT'
      }
      tourl = (await import('../plugins/tools/tourl.js')).default
      const { default: loadFunc } = await import('#func')
      await loadFunc()
   } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND')
         return t.skip('dependencies not installed in this checkout')
      throw error
   }
   const failing = async () => { throw new Error('host down') }
   const allFail = mediaMessage()
   await tourl.run(allFail.m, {
      sock: {},
      command: 'tourl',
      Scrap: { catbox: failing, uguu: failing, quax: failing }
   })
   assert.equal(allFail.replies.length, 1)
   assert.match(allFail.replies[0], /Upload gagal ke semua host/)
   assert.doesNotMatch(allFail.replies[0], /TO URL/)
   assert.ok(allFail.reactions.includes('❌'))

   // Fulfilled-but-not-a-URL values are failures too, not empty successes.
   const junk = mediaMessage()
   await tourl.run(junk.m, {
      sock: {},
      command: 'tourl',
      Scrap: { catbox: async () => '', uguu: async () => undefined, quax: async () => 'bukan url' }
   })
   assert.match(junk.replies[0], /Upload gagal ke semua host/)

   const partial = mediaMessage()
   await tourl.run(partial.m, {
      sock: {},
      command: 'tourl',
      Scrap: {
         catbox: failing,
         uguu: async () => 'https://uguu.test/file.jpg',
         quax: failing
      }
   })
   assert.match(partial.replies[0], /https:\/\/uguu\.test\/file\.jpg/)
})

test('sfileupl does not claim success for a chunk-only or linkless result', async () => {
   // lib/constants.js reads these config globals at module load.
   globalThis.ownerName ??= 'Test Owner'
   globalThis.ownerNumber ??= '628000000000'
   globalThis.botName ??= 'ROCCKY BOT'
   const sfileupl = (await import('../plugins/tools/sfile-upl.js')).default
   const func = {
      frame: (title, lines) => `${title}\n${lines.join('\n')}`,
      isURL: value => /^https?:\/\//.test(value || '')
   }
   const runWith = async result => {
      const { m, replies, reactions } = mediaMessage()
      await sfileupl.run(m, {
         sock: {},
         command: 'sfileupl',
         text: '',
         func,
         scrap: { SfileMobi: { upload: async () => result } }
      })
      return { replies, reactions }
   }

   const chunk = await runWith({ status: 'success', chunk_received: true, message: 'Chunk received' })
   assert.match(chunk.replies[0], /belum terkonfirmasi selesai/)
   assert.doesNotMatch(chunk.replies[0], /Upload successful/)
   assert.ok(!chunk.reactions.includes('✅'))

   const linkless = await runWith({ status: 'success', file: { id: 1 } })
   assert.match(linkless.replies[0], /belum terkonfirmasi selesai/)
   assert.ok(!linkless.reactions.includes('✅'))

   const done = await runWith({ status: 'success', share_url: 'https://sfile.co/file' })
   assert.match(done.replies[0], /https:\/\/sfile\.co\/file/)
   assert.ok(done.reactions.includes('✅'))
})
