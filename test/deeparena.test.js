import assert from 'node:assert/strict'
import test from 'node:test'
import {
   deeparenaEmailLogin, deeparenaExtractImages, deeparenaGenerateImage,
   deeparenaModels, deeparenaParseCookies, deeparenaSendEmailCode
} from '../lib/scrapers/deeparena.js'
import {
   clearDeeparenaSession, deeparenaSessionStatus, getDeeparenaSession,
   setDeeparenaSession
} from '../lib/deeparena-session.js'
import { createDeeparenaPlugin, parseDeeparenaPrompt } from '../plugins/ai/deeparena.js'

const SECRET = 'test-secret-deeparena-0123456789abcdef'
const jsonResponse = (data, { status = 200, cookies = [] } = {}) => new Response(
   JSON.stringify(data),
   { status, headers: { 'content-type': 'application/json', ...(cookies.length ? { 'set-cookie': cookies } : {}) } }
)
const envelope = data => ({ success: true, code: 'OK', data })
const PNG = Buffer.concat([
   Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
   Buffer.alloc(64, 1)
])

test('deeparena models: bentuk asli arena/config + models', async () => {
   const fetchImpl = async url => {
      if (String(url).includes('/arena/config'))
         return jsonResponse(envelope({ id: 3, code: 'image-global', scene: 'CHAT_IMAGE' }))
      return jsonResponse(envelope([
         { modelId: 178, code: 'nano-banana-3', modelName: 'Nano Banana 3', vendor: 'Google', tier: 'T1', priceUnits: 7, locked: true, capabilities: { imageEdit: true, imageGeneration: true } },
         { modelId: 1, code: '', modelName: 'Rusak' }
      ]))
   }
   const models = await deeparenaModels({ fetchImpl })
   assert.equal(models.length, 1)
   assert.equal(models[0].name, 'Nano Banana 3')
   assert.equal(models[0].priceUnits, 7)
})

test('deeparena login email OTP + captcha jujur', async () => {
   let sentBody
   const fetchImpl = async (url, init) => {
      if (String(url).endsWith('/auth/email/code')) {
         sentBody = JSON.parse(init.body)
         return jsonResponse(envelope({}))
      }
      return jsonResponse(envelope({ userId: 'u1', nickname: 'Rocky', accountStatus: 'active' }),
         { cookies: ['arena_sid=abc123; Path=/; HttpOnly'] })
   }
   await deeparenaSendEmailCode('Temp@Example.com', { fetchImpl })
   assert.deepEqual(sentBody, { email: 'temp@example.com' })
   const login = await deeparenaEmailLogin('temp@example.com', '123456', { fetchImpl })
   assert.equal(login.cookies.arena_sid, 'abc123')
   assert.equal(login.nickname, 'Rocky')

   const captcha = async () => jsonResponse(
      { success: false, code: 'HUMAN_VERIFICATION_REQUIRED', message: 'verify' }, { status: 403 })
   await assert.rejects(deeparenaSendEmailCode('a@b.co', { fetchImpl: captcha }),
      /captcha/)
})

test('deeparena cookie parse + host allowlist gambar', () => {
   assert.equal(deeparenaParseCookies('foo=1; arena_sid=xyz').arena_sid, 'xyz')
   assert.throws(() => deeparenaParseCookies('foo=1'), /arena_sid/)
   assert.deepEqual(
      deeparenaExtractImages({ turns: [{ slots: [{ images: [{ assetCode: 'a', url: '/api/v1/x.png' }] }] }] }),
      ['https://deeparena.ai/api/v1/x.png'])
})

test('deeparena generate: session -> turn -> poll -> gambar', async () => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname
      calls.push(`${init.method || 'GET'} ${path}`)
      if (path.endsWith('/battle/sessions'))
         return jsonResponse(envelope({ sessionCode: 'sess1' }))
      if (path.endsWith('/turns'))
         return jsonResponse(envelope({ turnCode: 'turn1' }))
      if (path.endsWith('/status'))
         return jsonResponse(envelope({ slots: [{ answerStatus: 'SUCCESS', images: [{ assetCode: 'a1', url: 'https://deeparena.ai/api/v1/img/a1.png' }] }] }))
      if (path.endsWith('/a1.png'))
         return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
      throw new Error('unexpected ' + path)
   }
   const result = await deeparenaGenerateImage(
      { cookies: { arena_sid: 'x' } },
      { prompt: 'kucing lucu', fetchImpl, pollMs: 1 })
   assert.ok(result.buffer.equals(PNG))
   assert.ok(calls.some(c => c.includes('/battle/turns/turn1/status')))

   // Host gambar di luar allowlist disebut namanya, tidak diunduh.
   const evil = async (url, init = {}) => {
      const path = new URL(url).pathname
      if (path.endsWith('/battle/sessions')) return jsonResponse(envelope({ sessionCode: 's' }))
      if (path.endsWith('/turns'))
         return jsonResponse(envelope({ slots: [{ images: [{ assetCode: 'a', url: 'https://evil.example.com/x.png' }] }] }))
      throw new Error('should not fetch evil host')
   }
   await assert.rejects(
      deeparenaGenerateImage({ cookies: { arena_sid: 'x' } }, { prompt: 'x', fetchImpl: evil, pollMs: 1 }),
      /evil\.example\.com/)
})

test('deeparena session terenkripsi per user, fail-closed tanpa secret', () => {
   const user = {}
   setDeeparenaSession(user, '6281@s.whatsapp.net', {
      cookies: { arena_sid: 'rahasia' }, email: 'temp@example.com',
      method: 'temp-mail', fingerprint: 'fp1'
   }, SECRET)
   assert.equal(deeparenaSessionStatus(user).maskedEmail, 't***@example.com')
   assert.ok(!JSON.stringify(user).includes('rahasia'))
   assert.equal(getDeeparenaSession(user, '6281@s.whatsapp.net', SECRET).cookies.arena_sid, 'rahasia')
   assert.throws(() => getDeeparenaSession(user, '6282@s.whatsapp.net', SECRET), /tidak dapat dibaca/)
   assert.throws(() => setDeeparenaSession({}, '6281@s.whatsapp.net', {
      cookies: { arena_sid: 'x' }, method: 'cookie'
   }, 'pendek'), /sessionSecret/)
   clearDeeparenaSession(user)
   assert.equal(deeparenaSessionStatus(user).loggedIn, false)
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
         sendMedia: async (chat, buffer, caption) => { sent.push(caption); return {} },
         sendButton: async (chat, opts) => { sent.push(opts.text); return {} },
         sendList: async (chat, opts) => { sent.push(opts.fallbackText); return {} }
      },
      user: { limit: 10, limitResetDate: '2027-01-01' },
      db: { requestWrite() {} },
      isPrefix: '.', isPremium: true, text: '', ...overrides
   }
   return { m, ctx, sent }
}

test('plugin deeparena: free digerbang premium, premium generate limit+refund', async () => {
   globalThis.sessionSecret = SECRET
   const api = {
      deeparenaModels: async () => [{ modelId: 1, code: 'nano-banana-3', name: 'Nano Banana 3', vendor: 'Google', priceUnits: 7, locked: true }],
      deeparenaGenerateImage: async () => { throw new Error('kredit habis') }
   }
   const plugin = createDeeparenaPlugin({ api })

   const free = fakeCtx({ isPremium: false, text: 'gambar kucing' })
   await plugin.run(free.m, free.ctx)
   assert.match(free.sent.join('\n'), /khusus pengguna premium/)
   assert.equal(free.ctx.user.limit, 10)

   const premium = fakeCtx({ text: 'gambar kucing lucu' })
   setDeeparenaSession(premium.ctx.user, premium.m.sender, {
      cookies: { arena_sid: 'x' }, method: 'temp-mail', email: 't@example.com'
   }, SECRET)
   await plugin.run(premium.m, premium.ctx)
   assert.match(premium.sent.join('\n'), /kredit habis/)
   assert.equal(premium.ctx.user.limit, 10) // refund penuh

   assert.deepEqual(parseDeeparenaPrompt('kucing --model nano-banana-3'),
      { prompt: 'kucing', modelCode: 'nano-banana-3' })
})

test('plugin deeparena: login temp-mail OTP pola capcut', async () => {
   globalThis.sessionSecret = SECRET
   const api = {
      deeparenaSendEmailCode: async () => ({ sent: true, cookies: {} }),
      tempMailReceiveCode: async sendCode => {
         await sendCode('temp123@example.com')
         return { email: 'temp123@example.com', provider: 'temp-mail-id', code: '654321' }
      },
      deeparenaEmailLogin: async (email, code) => {
         assert.equal(code, '654321')
         return { cookies: { arena_sid: 'sesi-baru' }, nickname: 'Rocky' }
      }
   }
   const plugin = createDeeparenaPlugin({ api })
   const { m, ctx, sent } = fakeCtx({ text: 'login' })
   await plugin.run(m, ctx)
   assert.match(sent.join('\n'), /Login DeepArena berhasil/)
   assert.ok(!sent.join('\n').includes('654321'))
   assert.ok(!JSON.stringify(ctx.user).includes('sesi-baru'))
   assert.equal(deeparenaSessionStatus(ctx.user).maskedEmail, 't***@example.com')
})

test('plugin deeparena: gagal tidak membakar cooldown 1 jam, sukses kena, owner bebas', async () => {
   globalThis.sessionSecret = SECRET
   let clock = 1_700_000_000_000
   let fail = true
   let attempts = 0
   const api = {
      deeparenaSendEmailCode: async () => ({ sent: true, cookies: {} }),
      tempMailReceiveCode: async sendCode => {
         attempts++
         if (fail) throw new Error('domain temp-mail ditolak DeepArena')
         await sendCode('temp123@example.com')
         return { email: 'temp123@example.com', provider: 'temp-mail-id', code: '654321' }
      },
      deeparenaEmailLogin: async () => ({ cookies: { arena_sid: 'sesi-baru' }, nickname: 'Rocky' })
   }
   const plugin = createDeeparenaPlugin({ api, now: () => clock })
   const { m, ctx, sent } = fakeCtx({ text: 'login' })
   // Anchor lama dari percobaan gagal versi sebelumnya tidak mengunci.
   ctx.user.deeparena = { lastCreateAt: clock - 27 * 60 * 1000 }
   await plugin.run(m, ctx)
   assert.equal(attempts, 1, 'anchor lama diabaikan, percobaan jalan')
   assert.match(sent.join('\n'), /Cooldown 1 jam tidak berlaku untuk percobaan gagal/)
   assert.equal(ctx.user.deeparena.lastSuccessCreateAt, null)
   // Langsung coba lagi: hanya jeda anti-spam 1 menit, bukan 33 menit.
   fail = false
   ctx.text = 'login'
   await plugin.run(m, ctx)
   assert.equal(attempts, 1)
   assert.match(sent.join('\n'), /terlalu berdekatan.*60 detik/)
   clock += 61 * 1000
   await plugin.run(m, ctx)
   assert.equal(attempts, 2, 'setelah 1 menit boleh coba lagi')
   assert.match(sent.join('\n'), /Login DeepArena berhasil/)
   // Sukses: recreate langsung kena cooldown 1 jam + alternatif cookie.
   ctx.text = 'recreate'
   await plugin.run(m, ctx)
   assert.equal(attempts, 2)
   assert.match(sent.join('\n'), /berhasil dibuat; pembuatan berikutnya dibatasi 1x\/jam.*60 menit.*login cookie/)
   // Owner bebas cooldown pembuatan.
   ctx.isOwner = true
   await plugin.run(m, ctx)
   assert.equal(attempts, 3, 'owner recreate langsung jalan')
})
