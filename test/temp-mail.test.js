import assert from 'node:assert/strict'
import test from 'node:test'
import { tempmailEeCreateInbox, tempmailEeWaitForCode } from '../lib/scrapers/tempmail-ee.js'
import { tempMailReceiveCode } from '../lib/temp-mail.js'

// Bentuk respons dari /js/mailbox.js publik tempmail.ee:
// POST /api/mailbox/current -> { success, email, expiresAt }
// POST /api/mails {email}   -> { mails: [{id, subject, fromAddress, createdAt, isRead}] }
// GET  /api/mails/{id}      -> { subject, fromAddress, toAddress, createdAt, content }
const json = (data, status = 200, headers = {}) => new Response(
   JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })
const mock = routes => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const call = {
         url: String(url), method: init.method || 'GET',
         body: typeof init.body === 'string' ? init.body : '',
         headers: Object.fromEntries(new Headers(init.headers).entries())
      }
      calls.push(call)
      const route = routes.find(([needle]) => call.url.includes(needle))
      if (!route) return json({ error: 'no mock route' }, 404)
      return typeof route[1] === 'function' ? route[1](call) : route[1]
   }
   return { fetchImpl, calls }
}
const home = () => new Response('<html>mailbox</html>', {
   headers: { 'content-type': 'text/html', 'set-cookie': 'tm_session=sesi-rahasia; Path=/; HttpOnly' }
})

test('tempmail-ee: buat inbox cookie sesi + polling OTP detail', async () => {
   let lists = 0
   const api = mock([
      ['/api/mailbox/current', () => json({
         success: true, email: 'tempabc@tempmail.ee', expiresAt: '2027-01-01T01:00:00Z'
      })],
      ['/api/mails/', () => json({
         subject: 'DeepArena verification', fromAddress: 'noreply@deeparena.ai',
         toAddress: 'tempabc@tempmail.ee', createdAt: new Date().toISOString(),
         content: '<p>Your verification code is <b>654321</b>.</p>'
      })],
      ['/api/mails', () => json({
         mails: lists++ === 0 ? [] : [{
            id: 'mail1', subject: 'DeepArena verification',
            fromAddress: 'noreply@deeparena.ai',
            createdAt: new Date().toISOString(), isRead: false
         }]
      })],
      ['tempmail.ee/', home]
   ])
   const inbox = await tempmailEeCreateInbox(api)
   assert.equal(inbox.email, 'tempabc@tempmail.ee')
   assert.equal(inbox.provider, 'tempmail-ee')
   const current = api.calls.find(call => call.url.includes('/api/mailbox/current'))
   assert.equal(current.method, 'POST')
   assert.match(current.headers.cookie, /tm_session=sesi-rahasia/)
   const code = await tempmailEeWaitForCode(inbox,
      { ...api, timeoutMs: 5000, pollIntervalMs: 1, since: Date.now() - 60000 })
   assert.equal(code, '654321')
   const list = api.calls.find(call => call.url.endsWith('/api/mails'))
   assert.match(list.headers.cookie, /tm_session=sesi-rahasia/)
   assert.deepEqual(JSON.parse(list.body), { email: 'tempabc@tempmail.ee' })
})

test('tempmail-ee: Turnstile/kedaluwarsa jujur, host asing ditolak', async () => {
   const captcha = mock([
      ['/api/mailbox/current', () => json({ success: false, challengeRequired: true }, 403)],
      ['tempmail.ee/', home]
   ])
   await assert.rejects(tempmailEeCreateInbox(captcha),
      error => error.code === 'TEMPMAIL_EE_CAPTCHA' && !error.message.includes('sesi-rahasia'))

   const expired = mock([['/api/mails', () => json({ expired: true }, 410)]])
   await assert.rejects(
      tempmailEeWaitForCode({ email: 'a@tempmail.ee', state: { cookies: {} } },
         { ...expired, timeoutMs: 1000, pollIntervalMs: 1 }),
      error => error.code === 'TEMPMAIL_EE_EXPIRED')
})

test('temp-mail: fallback provider saat domain ditolak, captcha tidak diulang', async () => {
   const tried = []
   const impls = {
      'tempmail-ee': {
         label: 'TempMail.ee',
         createInbox: async () => ({ email: 'a@tempmail.ee', provider: 'tempmail-ee' }),
         waitForCode: async () => '111111'
      },
      gptmail: {
         label: 'GPTMail',
         createInbox: async () => ({ email: 'b@gptmail.example', provider: 'gptmail' }),
         waitForCode: async () => '222222'
      }
   }
   // Domain provider pertama ditolak layanan tujuan -> provider kedua.
   const result = await tempMailReceiveCode(async email => {
      tried.push(email)
      if (email.endsWith('@tempmail.ee')) {
         const error = new Error('domain diblokir'); error.code = 'DEEPARENA_HTTP'; throw error
      }
   }, { providerImpls: impls })
   assert.deepEqual(tried, ['a@tempmail.ee', 'b@gptmail.example'])
   assert.equal(result.provider, 'gptmail')
   assert.equal(result.code, '222222')

   // Captcha layanan tujuan: berhenti, tidak coba provider lain.
   let sends = 0
   await assert.rejects(tempMailReceiveCode(async () => {
      sends++
      const error = new Error('captcha'); error.code = 'DEEPARENA_CAPTCHA'; throw error
   }, { providerImpls: impls }), /captcha/)
   assert.equal(sends, 1)

   // Semua gagal: ringkasan provider tanpa email/OTP.
   await assert.rejects(tempMailReceiveCode(async () => {
      const error = new Error('ditolak'); error.code = 'DEEPARENA_HTTP'; throw error
   }, { providerImpls: impls }),
   error => error.code === 'TEMP_MAIL_ALL_FAILED' &&
      /TempMail\.ee/.test(error.message) && /GPTMail/.test(error.message) &&
      !error.message.includes('@'))
})
