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

test('AI requests use bounded transport while preserving session replies and history', async t => {
   const calls = []
   t.mock.method(globalThis, 'fetch', async (_url, options) => {
      calls.push(options)
      return new Response(JSON.stringify(options.method === 'GET' ? { nonce: 'test' } : { answer: 'reply' }), {
         headers: { 'content-type': 'application/json' }
      })
   })
   const session = AIFreeSession.getSession('memory-test')
   t.after(() => session.clearSession())
   assert.equal(await session.ask('hello'), 'reply')
   assert.equal(calls.length, 2)
   for (const options of calls) assert.ok(options.signal instanceof AbortSignal)
   const payload = JSON.parse(calls[1].body)
   assert.equal(payload.interactionProof.nonce, 'test')
   assert.equal(payload.question, 'hello')
   assert.deepEqual(session.conversationHistory, [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'reply' }])
   assert.equal(AIFreeSession.getSession('memory-test'), session)
})

test('AI returns failure for oversized or timed-out provider responses', async t => {
   const previous = global.maxDownloadBytes
   global.maxDownloadBytes = 32
   t.after(() => { global.maxDownloadBytes = previous })
   const session = AIFreeSession.getSession('failure-test')
   t.after(() => session.clearSession())
   t.mock.method(console, 'error', () => {})
   t.mock.method(globalThis, 'fetch', async () => new Response('x'.repeat(64), { headers: { 'content-length': '64' } }))
   assert.equal(await session.ask('oversized'), null)
   t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('Timed out', 'TimeoutError') })
   assert.equal(await session.ask('timeout'), null)
   assert.deepEqual(session.conversationHistory, [])
})
