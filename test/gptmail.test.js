import assert from 'node:assert/strict'
import test from 'node:test'
import { gptmailCreateInbox, gptmailWaitForCode } from '../lib/scrapers/gptmail.js'
import { tempMailReceiveCode } from '../lib/temp-mail.js'

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })
const mock = routes => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const call = {
         url: String(url), method: init.method || 'GET',
         body: typeof init.body === 'string' ? init.body : '',
         headers: Object.fromEntries(new Headers(init.headers).entries())
      }
      calls.push(call)
      const route = routes.find(([needle]) => typeof needle === 'function' ? needle(call) : call.url.includes(needle))
      if (!route) return json({ error: 'no mock route' }, 404)
      return typeof route[1] === 'function' ? route[1](call) : route[1]
   }
   return { fetchImpl, calls }
}

const gptmailRoutes = (listHandler, detailHandler, overrides = {}) => [
   ['/api/public-key-status', overrides.key || (() => json({ success: true, data: { key: 'public-key-secret' } }))],
   ['/api/generate-email', overrides.generate || (() => json({ success: true, data: { email: 'tempabc@example-mail.com' } }))],
   ['/api/emails?', listHandler],
   ['/api/email/', detailHandler]
]

test('gptmail: buat inbox via API resmi + kunci publik harian', async () => {
   const api = mock(gptmailRoutes(
      () => json({ success: true, data: { emails: [] } }),
      () => json({ success: true, data: {} })
   ))
   const { email } = await gptmailCreateInbox(api)
   assert.equal(email, 'tempabc@example-mail.com')
   const keyCall = api.calls.find(call => call.url.includes('/api/public-key-status'))
   assert.equal(keyCall.headers['x-public-key-reveal'], 'click')
   const generateCall = api.calls.find(call => call.url.includes('/api/generate-email'))
   assert.equal(generateCall.method, 'GET')
   assert.equal(generateCall.headers['x-api-key'], 'public-key-secret')

   // Opsi name/domain memakai POST /api/generate-email {prefix, domain}.
   const custom = mock(gptmailRoutes(
      () => json({ success: true, data: { emails: [] } }),
      () => json({ success: true, data: {} }),
      { generate: () => json({ success: true, data: { email: 'budi@example-mail.com' } }) }
   ))
   assert.equal((await gptmailCreateInbox({ ...custom, name: 'budi', domain: 'example-mail.com' })).email,
      'budi@example-mail.com')
   const postCall = custom.calls.find(call => call.url.includes('/api/generate-email'))
   assert.equal(postCall.method, 'POST')
   assert.deepEqual(JSON.parse(postCall.body), { prefix: 'budi', domain: 'example-mail.com' })
})

test('gptmail: polling daftar + detail, ekstrak OTP CapCut 6 digit', async () => {
   let lists = 0
   const api = mock(gptmailRoutes(
      () => json({
         success: true,
         data: {
            emails: lists++ === 0 ? [] : [{
               id: 'mail1', subject: 'CapCut verification', from_address: 'noreply@capcut.com',
               timestamp: Math.floor(Date.now() / 1000)
            }]
         }
      }),
      () => json({ success: true, data: { subject: 'CapCut verification', text_content: 'Your CapCut verification code is 654321. It expires in 10 minutes.' } })
   ))
   const code = await gptmailWaitForCode('tempabc@example-mail.com', { ...api, timeoutMs: 5000, pollIntervalMs: 1, since: Date.now() - 60000 })
   assert.equal(code, '654321')
   const listCall = api.calls.find(call => call.url.includes('/api/emails?'))
   assert.equal(listCall.headers['x-api-key'], 'public-key-secret')
})

test('gptmail: kunci publik 401 di-refresh sekali, 428 jujur tanpa bocor kunci', async () => {
   let keys = 0
   let listCalls = 0
   const api = mock(gptmailRoutes(
      () => {
         listCalls++
         if (listCalls === 1) return json({ success: false, error: 'invalid key' }, 401)
         return json({ success: true, data: { emails: [] } })
      },
      () => json({ success: true, data: {} }),
      { key: () => json({ success: true, data: { key: `public-key-${++keys}` } }) }
   ))
   await assert.rejects(
      gptmailWaitForCode('tempabc@example-mail.com', { ...api, timeoutMs: 120, pollIntervalMs: 10 }),
      error => error.code === 'GPTMAIL_TIMEOUT')
   assert.equal(keys, 2, 'kunci publik diambil ulang setelah 401')
   const listCall = api.calls.filter(call => call.url.includes('/api/emails?'))[1]
   assert.equal(listCall.headers['x-api-key'], 'public-key-2')

   const blocked = mock([
      ['/api/public-key-status', () => json({
         success: false, data: { code: 'browser_verification_required' },
         error: 'Browser verification required'
      }, 428)]
   ])
   await assert.rejects(gptmailCreateInbox(blocked),
      error => error.code === 'GPTMAIL_VERIFICATION_REQUIRED' &&
         !error.message.includes('public-key') && /verifikasi browser/i.test(error.message))
})

test('gptmail: kode ambigu tanpa konteks tidak ditebak, timeout jujur', async () => {
   const api = mock(gptmailRoutes(
      () => json({ success: true, data: { emails: [{ id: 'mail1', subject: 'Receipt', timestamp: Math.floor(Date.now() / 1000) }] } }),
      () => json({ success: true, data: { subject: 'Receipt', text_content: 'Order 111111 and reference 222222 for your purchase.' } })
   ))
   await assert.rejects(
      gptmailWaitForCode('tempabc@example-mail.com', { ...api, timeoutMs: 250, pollIntervalMs: 10 }),
      error => error.code === 'GPTMAIL_TIMEOUT' && !error.message.includes('111111') && !error.message.includes('public-key-secret'))
})


test('gptmail: provider tempMailReceiveCode buat inbox -> kirim OTP -> polling', async () => {
   const api = mock(gptmailRoutes(
      () => json({
         success: true,
         data: {
            emails: [{
               id: 'mail1', subject: 'DeepArena verification',
               timestamp: Math.floor(Date.now() / 1000)
            }]
         }
      }),
      () => json({ success: true, data: { subject: 'DeepArena verification', content: 'Your verification code is 123456.' } })
   ))
   const sent = []
   const result = await tempMailReceiveCode(async email => { sent.push(email) }, {
      providers: ['gptmail'], ...api, timeoutMs: 2000, pollIntervalMs: 1,
      since: Date.now() - 60000
   })
   assert.deepEqual(sent, ['tempabc@example-mail.com'])
   assert.equal(result.email, 'tempabc@example-mail.com')
   assert.equal(result.provider, 'gptmail')
   assert.equal(result.code, '123456')
})
