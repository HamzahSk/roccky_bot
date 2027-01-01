import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import {
   xptChat, xptLoginCode, xptLoginPassword, xptParseToken, xptProfile,
   xptSendCode
} from '../lib/scrapers/xpt.js'
import {
   getXptSession, setXptSession, xptSessionStatus
} from '../lib/xpt-session.js'
import { createXptPlugin, parseXptCommand } from '../plugins/ai/xpt.js'

const SECRET = 'test-secret-xpt-0123456789abcdef0123'
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data),
   { status, headers: { 'content-type': 'application/json' } })

test('xpt send code: domain temp-mail ditolak jujur, captcha jujur', async () => {
   // Bentuk asli terverifikasi live 2027-01-02.
   const domain = async () => jsonResponse(
      { code: 400, message: 'This email domain is not supported for registration' }, 400)
   await assert.rejects(xptSendCode('a@edgepodlab.com', { fetchImpl: domain }),
      error => error.code === 'XPT_DOMAIN')
   const captcha = async () => jsonResponse(
      { code: 400, error: 'captcha_required', message: 'captcha required' }, 400)
   await assert.rejects(xptSendCode('a@gmail.com', { fetchImpl: captcha }),
      error => error.code === 'XPT_CAPTCHA')
   let body
   const ok = async (url, init) => { body = JSON.parse(init.body); return jsonResponse({ code: 200, data: {} }) }
   await xptSendCode('User@Gmail.com', { fetchImpl: ok, fingerprint: 'fp-1' })
   assert.deepEqual(body, { email: 'user@gmail.com', type: 'login', fingerprint: 'fp-1' })
})

test('xpt login kode + password + token parse toleran', async () => {
   const fetchImpl = async (url, init) => {
      const parsed = JSON.parse(init.body)
      if (parsed.verifyCode) return jsonResponse({ code: 200, data: { token: 'tok-code', isNewUser: true } })
      assert.equal(parsed.password, 'rahasia pw')
      return jsonResponse({ code: 200, data: { token: 'tok-pw' } })
   }
   assert.deepEqual(await xptLoginCode('a@gmail.com', '123456', { fetchImpl }),
      { token: 'tok-code', isNewUser: true })
   assert.equal((await xptLoginPassword('a@gmail.com', 'rahasia pw', { fetchImpl })).token, 'tok-pw')
   assert.equal(xptParseToken('Bearer abc.def'), 'abc.def')
   assert.equal(xptParseToken('foo=1; uncensai.authToken=xyz%2E123; bar=2'), 'xyz.123')
   assert.throws(() => xptParseToken('ada spasi'), /Token XPT/)
})

test('xpt profile: kredit + model dari versionInfo', async () => {
   const fetchImpl = async (url, init) => {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer tok')
      assert.equal(new Headers(init.headers).get('x-parent-id'), 'UNCENSAI')
      return jsonResponse({ code: 200, data: {
         email: 'a@gmail.com', nickname: 'Rocky', creditBalance: 42,
         versionInfo: { version_key: 'pro', credit_balance: 42, models: { models: [
            { key: 'xpt-1', name: 'XPT 1.0', tier: 'basic' },
            { key: 'claude-sonnet', name: 'Claude Sonnet', tier: 'advanced' },
            { name: 'rusak' }
         ] } }
      } })
   }
   const profile = await xptProfile('tok', { fetchImpl })
   assert.equal(profile.creditBalance, 42)
   assert.deepEqual(profile.models.map(m => m.key), ['xpt-1', 'claude-sonnet'])
})

class FakeWs extends EventEmitter {
   constructor(url, options) {
      super()
      this.url = url
      this.options = options
      this.sent = []
      queueMicrotask(() => this.emit('open'))
   }
   send(data) {
      const parsed = JSON.parse(data)
      this.sent.push(parsed)
      if (parsed.action === 'auth')
         queueMicrotask(() => this.emit('message', JSON.stringify({ type: 'auth.success' })))
      if (parsed.action === 'iweaver_chat') {
         queueMicrotask(() => {
            this.emit('message', JSON.stringify({ type: 'run.started', topic_id: parsed.topic_id }))
            this.emit('message', JSON.stringify({ type: 'reasoning.available', text: 'berpikir dulu' }))
            this.emit('message', JSON.stringify({ type: 'message.delta', delta: 'Halo ' }))
            this.emit('message', JSON.stringify({ type: 'message.delta', delta: 'dunia' }))
            this.emit('message', JSON.stringify({ type: 'run.completed', output: 'Halo dunia' }))
         })
      }
   }
   close() { this.emit('close') }
}

test('xpt chat websocket streaming thinking + delta asli', async () => {
   const deltas = [], thinkings = []
   let instance
   class Ws extends FakeWs { constructor(...args) { super(...args); instance = this } }
   const result = await xptChat('tok', {
      topicId: 7, messages: [{ role: 'user', content: 'halo' }], model: 'xpt-1',
      wsImpl: Ws, onDelta: text => deltas.push(text),
      onThinking: text => thinkings.push(text)
   })
   assert.equal(result.text, 'Halo dunia')
   assert.equal(result.thinking, 'berpikir dulu')
   assert.deepEqual(deltas, ['Halo ', 'Halo dunia'])
   assert.deepEqual(thinkings, ['berpikir dulu'])
   assert.equal(instance.sent[0].action, 'auth')
   assert.equal(instance.sent[1].action, 'iweaver_chat')
   assert.equal(instance.sent[1].topic_id, 7)
   assert.equal(instance.sent[1].model, 'xpt-1')
})

test('xpt session terenkripsi per user, fail-closed', () => {
   const user = {}
   setXptSession(user, '6281@s.whatsapp.net', {
      token: 'token-rahasia', email: 'temp@example.com', method: 'temp-mail'
   }, SECRET)
   assert.equal(xptSessionStatus(user).maskedEmail, 't***@example.com')
   assert.ok(!JSON.stringify(user).includes('token-rahasia'))
   assert.equal(getXptSession(user, '6281@s.whatsapp.net', SECRET).token, 'token-rahasia')
   assert.throws(() => getXptSession(user, '6282@s.whatsapp.net', SECRET), /tidak dapat dibaca/)
   assert.throws(() => setXptSession({}, '6281@s.whatsapp.net',
      { token: 'x', method: 'token' }, 'pendek'), /sessionSecret/)
})

const fakeCtx = (overrides = {}) => {
   const sent = []
   const m = {
      chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', isPrivate: true,
      reply: async text => { sent.push(text); return { key: {} } },
      react: async () => {}
   }
   const ctx = {
      sock: {
         sendText: async (chat, text) => { sent.push(text); return { key: { id: 'p' } } },
         sendMessage: async (chat, msg) => { sent.push(msg.text); return {} },
         sendButton: async (chat, opts) => { sent.push(opts.text); return {} },
         sendList: async (chat, opts) => { sent.push(opts.fallbackText); return {} }
      },
      user: { limit: 10, limitResetDate: '2027-01-02' },
      db: { requestWrite() {} },
      isPrefix: '.', isPremium: true, text: '', ...overrides
   }
   return { m, ctx, sent }
}

test('plugin xpt: free digerbang, premium chat streaming limit, gagal refund', async () => {
   globalThis.sessionSecret = SECRET
   let fail = false
   const api = {
      xptCreateTopic: async () => ({ id: 99, name: 'halo' }),
      xptHistory: async () => [],
      xptChat: async (token, { onThinking, onDelta }) => {
         if (fail) throw new Error('kredit habis')
         onThinking('mikir')
         onDelta('Jawaban ')
         onDelta('Jawaban akhir')
         return { text: 'Jawaban akhir', thinking: 'mikir' }
      }
   }
   const plugin = createXptPlugin({ api })
   const free = fakeCtx({ isPremium: false, text: 'halo' })
   await plugin.run(free.m, free.ctx)
   assert.match(free.sent.join('\n'), /khusus pengguna premium/)
   assert.equal(free.ctx.user.limit, 10)

   const premium = fakeCtx({ text: 'halo xpt' })
   setXptSession(premium.ctx.user, premium.m.sender,
      { token: 'tok', method: 'password', email: 'a@gmail.com' }, SECRET)
   await plugin.run(premium.m, premium.ctx)
   assert.match(premium.sent.join('\n'), /Jawaban akhir/)
   assert.equal(premium.ctx.user.limit, 9)
   assert.equal(premium.ctx.user.xpt.topics['6281@s.whatsapp.net'], 99)

   fail = true
   premium.ctx.text = 'lagi'
   await plugin.run(premium.m, premium.ctx)
   assert.match(premium.sent.join('\n'), /kredit habis/)
   assert.equal(premium.ctx.user.limit, 9) // refund
   assert.deepEqual(parseXptCommand('model claude'), { sub: 'model', rest: 'claude' })
   assert.deepEqual(parseXptCommand('halo apa kabar'), { sub: 'chat', rest: 'halo apa kabar' })
})

test('plugin xpt: login password tidak menyimpan password, grup ditolak', async () => {
   globalThis.sessionSecret = SECRET
   const api = {
      xptLoginPassword: async () => ({ token: 'tok-baru' }),
      xptProfile: async () => ({ email: 'a@gmail.com', creditBalance: 10, models: [] })
   }
   const plugin = createXptPlugin({ api })
   const { m, ctx, sent } = fakeCtx({ text: 'login a@gmail.com password-rahasia' })
   await plugin.run(m, ctx)
   assert.match(sent.join('\n'), /Login XPT berhasil/)
   assert.ok(!JSON.stringify(ctx.user).includes('password-rahasia'))
   assert.ok(!JSON.stringify(ctx.user).includes('tok-baru'))

   const group = fakeCtx({ text: 'login a@gmail.com password-rahasia' })
   group.m.isPrivate = false
   group.m.chat = '123@g.us'
   await plugin.run(group.m, group.ctx)
   assert.match(group.sent.join('\n'), /hanya di chat pribadi/)
})

test('plugin xpt: login temp-mail gagal tidak membakar cooldown sejam', async () => {
   globalThis.sessionSecret = SECRET
   let clock = 1_700_000_000_000
   let attempts = 0
   const api = {
      tempMailReceiveCode: async () => {
         attempts++
         throw Object.assign(new Error('XPT menolak domain email ini'), { code: 'XPT_DOMAIN' })
      }
   }
   const plugin = createXptPlugin({ api, now: () => clock })
   const { m, ctx, sent } = fakeCtx({ text: 'login' })
   await plugin.run(m, ctx)
   assert.equal(attempts, 1)
   assert.match(sent.join('\n'), /Cooldown 1 jam tidak berlaku/)
   assert.equal(ctx.user.xpt.lastSuccessCreateAt, null)
   await plugin.run(m, ctx)
   assert.equal(attempts, 1) // jeda anti-spam 1 menit
   clock += 61 * 1000
   await plugin.run(m, ctx)
   assert.equal(attempts, 2)
})
