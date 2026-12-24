import test from 'node:test'
import assert from 'node:assert/strict'
import '../config.js'
import afk from '../plugins/user-info/afk.js'
import { AIFreeSession } from '../lib/scrapers/freeai.js'

test('AFK retains a valid quote without retaining socket-bound message methods', async () => {
   const user = { lastSeen: Date.now() }, replies = []
   const message = { key: { id: 'afk', remoteJid: 'chat', participant: 'sender@lid' },
      message: { conversation: '.afk resting' }, sender: 'sender@lid',
      async reply(text) { replies.push(text) }, react() {}, download() {}, unrelated: Buffer.alloc(1024) }
   await afk.run(message, { text: 'resting', user })
   assert.deepEqual(user.afkContext, { key: message.key, message: message.message })
   assert.notEqual(user.afkContext.key, message.key)
   assert.deepEqual(Object.keys(user.afkContext), ['key', 'message'])
   assert.equal(user.afkReason, 'resting')
   assert.equal(user.afkTimestamp, user.lastSeen)
   assert.equal(replies.length, 1)
})

const gatewayConfig = (t, overrides = {}) => {
   const previous = globalThis.aiGateway
   globalThis.aiGateway = {
      apiKey: 'test-key',
      model: 'test-model',
      endpoint: 'https://ai-gateway.test/v1',
      apiType: 'chat-completions',
      timeoutMs: 60000,
      maxResponseBytes: 1048576,
      ...overrides
   }
   t.after(() => { globalThis.aiGateway = previous })
}

test('AI requests use the bounded gateway while preserving session replies and history', async t => {
   gatewayConfig(t)
   const calls = []
   t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls.push({ url: String(url), options })
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'reply' } }] }), {
         headers: { 'content-type': 'application/json' }
      })
   })
   const session = AIFreeSession.getSession('memory-test')
   t.after(() => session.clearSession())
   assert.equal(await session.ask('hello'), 'reply')
   assert.equal(calls.length, 1)
   assert.equal(calls[0].url, 'https://ai-gateway.test/v1/chat/completions')
   assert.ok(calls[0].options.signal instanceof AbortSignal)
   const payload = JSON.parse(calls[0].options.body)
   assert.equal(payload.model, 'test-model')
   assert.deepEqual(payload.messages, [{ role: 'user', content: 'hello' }])
   assert.deepEqual(session.conversationHistory, [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'reply' }])
   assert.equal(AIFreeSession.getSession('memory-test'), session)
})

test('AI returns failure for oversized or timed-out gateway responses', async t => {
   gatewayConfig(t, { maxResponseBytes: 32 })
   const session = AIFreeSession.getSession('failure-test')
   t.after(() => session.clearSession())
   t.mock.method(console, 'error', () => {})
   t.mock.method(globalThis, 'fetch', async () => new Response('x'.repeat(64), { headers: { 'content-length': '64' } }))
   assert.equal(await session.ask('oversized'), null)
   t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('Timed out', 'TimeoutError') })
   assert.equal(await session.ask('timeout'), null)
   assert.deepEqual(session.conversationHistory, [])
})
