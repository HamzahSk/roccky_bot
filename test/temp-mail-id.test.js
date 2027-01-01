import assert from 'node:assert/strict'
import test from 'node:test'
import {
   tempMailIdCreateInbox,
   tempMailIdExtractCode,
   tempMailIdWaitForCode
} from '../lib/scrapers/temp-mail-id.js'
import { TEMP_MAIL_DEFAULT_ORDER, TEMP_MAIL_PROVIDERS } from '../lib/temp-mail.js'

// Bentuk halaman temp-mail.id (Laravel + Livewire v3) yang dipakai scraper:
// POST / { _method=GET } -> meta csrf-token + wire:snapshot frontend.actions/app
// POST /livewire/update  -> { components: [{ snapshot, effects }] }
const escapeAttr = value => value
   .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
   .replace(/</g, '&lt;').replace(/>/g, '&gt;')
const snapshot = (name, data) => ({
   data,
   memo: { id: `${name}-id`, name, path: '/', method: 'GET', children: [], scripts: [], assets: [], errors: [], locale: 'en' },
   checksum: `checksum-${name}`
})
const pageHtml = ({ csrf, appEmail = 'initial@xelvo.me', domains = ['nuvox.email'] }) => {
   const actions = snapshot('frontend.actions', {
      in_app: false, user: null, domain: null,
      domains: [domains, { s: 'arr' }],
      email: null, emails: [[], { s: 'arr' }], captcha: null,
      memberDomains: [[], { s: 'arr' }]
   })
   const app = snapshot('frontend.app', {
      messages: [[], { s: 'arr' }], deleted: [[], { s: 'arr' }],
      error: '', email: appEmail, initial: true, overflow: false
   })
   return `<!doctype html><html><head><meta name="csrf-token" content="${escapeAttr(csrf)}"></head><body>
      <nav wire:id="${actions.memo.id}" wire:snapshot="${escapeAttr(JSON.stringify(actions))}"></nav>
      <main wire:id="${app.memo.id}" wire:snapshot="${escapeAttr(JSON.stringify(app))}"></main>
   </body></html>`
}
const json = (data, status = 200, headers = {}) => new Response(
   JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })
const html = (text, status = 200, headers = {}) => new Response(
   text, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
const livewireJson = (snapshotObject, effects = {}) => json({
   components: [{ snapshot: JSON.stringify(snapshotObject), effects }],
   assets: []
})
const createdAddress = body => {
   const payload = JSON.parse(body)
   const updates = payload.components[0].updates
   return { payload, email: `${updates.user}@${updates.domain}`.toLowerCase() }
}
const mockTempMailId = ({ csrfSequence = ['csrf-1'], messages = [], challengeHome = false, redirectHome = null, failFirstCreate = false } = {}) => {
   const calls = []
   let homeCount = 0, pollCount = 0, createCount = 0
   let created = null
   const fetchImpl = async (url, init = {}) => {
      const call = {
         url: String(url), method: init.method || 'GET',
         body: typeof init.body === 'string' ? init.body : '',
         headers: Object.fromEntries(new Headers(init.headers).entries())
      }
      calls.push(call)
      if (call.url === 'https://temp-mail.id/') {
         homeCount++
         if (challengeHome) return html('<!doctype html><title>Just a moment...</title>', 403, { 'cf-mitigated': 'challenge' })
         if (redirectHome) return html('', 302, { location: redirectHome })
         const csrf = csrfSequence[Math.min(homeCount - 1, csrfSequence.length - 1)]
         return html(pageHtml({ csrf, appEmail: created || 'initial@xelvo.me' }), 200, {
            'set-cookie': 'tmail_session=sesi-rahasia; Path=/; HttpOnly'
         })
      }
      if (call.url === 'https://temp-mail.id/livewire/update') {
         const body = JSON.parse(call.body)
         const component = JSON.parse(body.components[0].snapshot)
         const name = component.memo.name
         if (name === 'frontend.actions') {
            createCount++
            if (failFirstCreate && createCount === 1) return html('419 Page Expired', 419)
            const address = createdAddress(call.body)
            created = address.email
            const next = snapshot('frontend.actions', {
               ...component.data,
               ...body.components[0].updates,
               email: created
            })
            return livewireJson(next, { redirect: 'https://temp-mail.id/mailbox' })
         }
         if (name === 'frontend.app') {
            const current = messages[pollCount++] || []
            const next = snapshot('frontend.app', {
               ...component.data,
               messages: current.length
                  ? [current.map(message => [message, { s: 'arr' }]), { s: 'arr' }]
                  : [[], { s: 'arr' }]
            })
            return livewireJson(next, { html: '<div>inbox</div>' })
         }
      }
      return json({ error: 'no mock route' }, 404)
   }
   return { fetchImpl, calls, getCreated: () => created }
}

test('temp-mail-id: buat inbox Livewire HTTP-only lalu polling OTP', async () => {
   const message = {
      id: 476074, subject: 'DeepArena verification', sender_name: '', sender_email: 'noreply@deeparena.ai',
      timestamp: ['2027-01-01T01:37:07+00:00', { type: 'nativeImmutable', s: 'cbn' }],
      date: '01 Jan 2027 01:37 AM', datediff: '4 seconds ago',
      content: '<p>Your verification code is <b>654321</b>.</p>', attachments: [[], { s: 'arr' }]
   }
   const api = mockTempMailId({ messages: [[], [message]] })
   const inbox = await tempMailIdCreateInbox({ fetchImpl: api.fetchImpl })
   assert.match(inbox.email, /^temp[0-9a-f]{10}@nuvox\.email$/)
   assert.equal(inbox.provider, 'temp-mail-id')
   assert.equal(inbox.expiresAt, null)
   assert.equal(inbox.state.cookies.tmail_session, 'sesi-rahasia')
   assert.equal(api.getCreated(), inbox.email)

   const code = await tempMailIdWaitForCode(inbox, {
      fetchImpl: api.fetchImpl, timeoutMs: 2000, pollIntervalMs: 1,
      since: Date.parse('2027-01-01T00:00:00Z')
   })
   assert.equal(code, '654321')

   // Halaman dibuka lewat POST method override, bukan GET yang kena Cloudflare.
   const homes = api.calls.filter(call => call.url === 'https://temp-mail.id/')
   assert.equal(homes.length, 2)
   assert.ok(homes.every(call => call.method === 'POST' && call.body === '_method=GET'
      && call.headers['content-type'] === 'application/x-www-form-urlencoded'))

   // Semua panggilan Livewire membawa cookie sesi, token CSRF, dan header X-Livewire.
   const updates = api.calls.filter(call => call.url.endsWith('/livewire/update'))
   assert.equal(updates.length, 3)
   for (const call of updates) {
      assert.match(call.headers.cookie, /tmail_session=sesi-rahasia/)
      assert.equal(call.headers['x-livewire'], '')
      assert.equal(call.headers['x-csrf-token'], 'csrf-1')
      assert.equal(JSON.parse(call.body)._token, 'csrf-1')
      assert.equal(JSON.parse(JSON.parse(call.body).components[0].snapshot).memo.name.length > 0, true)
   }
   const createCall = updates[0]
   const createPayload = JSON.parse(createCall.body)
   const createSnapshot = JSON.parse(createPayload.components[0].snapshot)
   assert.equal(createSnapshot.memo.name, 'frontend.actions')
   assert.equal(createPayload.components[0].calls[0].method, 'create')
   assert.deepEqual(createPayload.components[0].updates, {
      in_app: true, user: inbox.email.split('@')[0], domain: 'nuvox.email'
   })
   const pollPayload = JSON.parse(updates[1].body)
   assert.equal(JSON.parse(pollPayload.components[0].snapshot).memo.name, 'frontend.app')
   assert.deepEqual(pollPayload.components[0].calls[0], {
      path: '', method: '__dispatch', params: ['fetchMessages', {}]
   })
})

test('temp-mail-id: Cloudflare, CSRF refresh, redirect host asing, state wajib', async () => {
   const blocked = mockTempMailId({ challengeHome: true })
   await assert.rejects(tempMailIdCreateInbox({ fetchImpl: blocked.fetchImpl }),
      error => error.code === 'TEMP_MAIL_ID_CLOUDFLARE' && !error.message.includes('sesi-rahasia'))

   const redirect = mockTempMailId({ redirectHome: 'https://evil.example/mailbox' })
   await assert.rejects(tempMailIdCreateInbox({ fetchImpl: redirect.fetchImpl }),
      error => error.code === 'TEMP_MAIL_ID_API_ERROR')
   assert.equal(redirect.calls.length, 1)

   const refreshed = mockTempMailId({ csrfSequence: ['csrf-1', 'csrf-2', 'csrf-3'], failFirstCreate: true })
   const inbox = await tempMailIdCreateInbox({ fetchImpl: refreshed.fetchImpl })
   assert.equal(inbox.state.csrf, 'csrf-3')
   const updates = refreshed.calls.filter(call => call.url.endsWith('/livewire/update'))
   assert.equal(updates.length, 2)
   assert.equal(updates[0].headers['x-csrf-token'], 'csrf-1')
   assert.equal(updates[1].headers['x-csrf-token'], 'csrf-2')
   assert.equal(JSON.parse(updates[1].body)._token, 'csrf-2')

   await assert.rejects(tempMailIdWaitForCode('tempabc@nuvox.email'),
      error => error.code === 'TEMP_MAIL_ID_SESSION_MISSING')
})

test('temp-mail-id: ekstraksi OTP konservatif dan registrasi provider', () => {
   assert.equal(tempMailIdExtractCode('Kode verifikasi Anda: 654321'), '654321')
   assert.equal(tempMailIdExtractCode('111111 atau 222222 tanpa konteks'), null)
   assert.equal(tempMailIdExtractCode('Tidak ada kode di sini'), null)
   assert.deepEqual(TEMP_MAIL_DEFAULT_ORDER, ['temp-mail-id', 'generator-email', 'gptmail'])
   assert.equal(TEMP_MAIL_PROVIDERS['temp-mail-id'].label, 'TempMail.id')
   assert.equal(typeof TEMP_MAIL_PROVIDERS['temp-mail-id'].createInbox, 'function')
   assert.equal(typeof TEMP_MAIL_PROVIDERS['temp-mail-id'].waitForCode, 'function')
})
