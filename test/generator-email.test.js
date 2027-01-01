import assert from 'node:assert/strict'
import test from 'node:test'
import {
   generatorEmailCreateInbox, generatorEmailDomains,
   generatorEmailExtractCode, generatorEmailInbox,
   generatorEmailReadMessage, generatorEmailWaitForCode
} from '../lib/scrapers/generator-email.js'
import { TEMP_MAIL_DEFAULT_ORDER, TEMP_MAIL_PROVIDERS } from '../lib/temp-mail.js'
import { createTempmailPlugin, parseTempmailCommand } from '../plugins/tools/tempmail.js'

// Bentuk generator.email terverifikasi live 2027-01-01:
// GET / -> meta api-token; GET /api/domains.php -> [{ascii,display,idn,wc}]
// GET /inbox1/ (cookie inbox_ctx/surl/embx) -> #email-table .list-group-item
//   onclick loadInboxClientSide('<link>'), window.SITE_DATA num_mess
// GET /<domain>/<user>/<link> -> #mail-summary-head + div.mess_bodiyy
const homeHtml = '<!doctype html><html><head><meta name="api-token" content="token-halaman"></head><body>generator</body></html>'
const domainsJson = [
   { ascii: 'casaderta.com', display: 'casaderta.com', idn: false, wc: '' },
   { ascii: 'mailpts.com', display: 'mailpts.com', idn: false, wc: '' }
]
const inboxHtml = `<!doctype html><html><body>
<script>window.SITE_DATA={num_mess:1}</script>
<div id="email-table">
 <div class="list-group-item" onclick="loadInboxClientSide('msg-1')">
  <div class="from_div">DeepArena</div>
  <div class="subj_div">Kode verifikasi kamu</div>
  <div class="time_div">1 min ago</div>
 </div>
</div></body></html>`
const messageHtml = `<!doctype html><html><body>
<div id="mail-summary-head">From: DeepArena &lt;noreply@deeparena.ai&gt;
Subject: Kode verifikasi kamu
Date: Fri, 1 Jan 2027 22:00:00 +0700</div>
<div class="mess_bodiyy"><p>Kode verifikasi kamu adalah <b>483920</b>.</p>
<p><a href="https://deeparena.ai/verify?token=abc">Verifikasi</a></p>
<script>jahat()</script></div>
</body></html>`
const html = (text, status = 200, headers = {}) => new Response(
   text, { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
const mockGeneratorEmail = ({ challenge = false, redirect = null } = {}) => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const call = {
         url: String(url),
         headers: Object.fromEntries(new Headers(init.headers).entries())
      }
      calls.push(call)
      if (challenge) return html('<title>Just a moment...</title>', 403, { 'cf-mitigated': 'challenge' })
      if (redirect && call.url === 'https://generator.email/')
         return html('', 302, { location: redirect })
      if (call.url === 'https://generator.email/') return html(homeHtml)
      if (call.url === 'https://generator.email/api/domains.php')
         return new Response(JSON.stringify(domainsJson), { headers: { 'content-type': 'application/json' } })
      if (call.url === 'https://generator.email/inbox1/') return html(inboxHtml)
      if (call.url === 'https://generator.email/casaderta.com/rocky/msg-1') return html(messageHtml)
      return html('tidak ditemukan', 404)
   }
   return { calls, fetchImpl }
}

test('generator-email: domain, buat inbox, inbox, baca pesan + OTP', async () => {
   const { calls, fetchImpl } = mockGeneratorEmail()
   assert.deepEqual(await generatorEmailDomains({ fetchImpl }), ['casaderta.com', 'mailpts.com'])
   assert.equal(calls[1].headers['x-api-token'], 'token-halaman')

   const inbox = await generatorEmailCreateInbox({ fetchImpl, name: 'Rocky', domain: '@casaderta.com' })
   assert.equal(inbox.email, 'rocky@casaderta.com')
   assert.equal(inbox.provider, 'generator-email')
   await assert.rejects(
      generatorEmailCreateInbox({ fetchImpl, domain: 'tidak-ada.example' }),
      error => error.code === 'GENERATOR_EMAIL_INVALID_INPUT')

   const list = await generatorEmailInbox(inbox.email, { fetchImpl })
   assert.equal(list.total, 1)
   assert.equal(list.messages[0].from, 'DeepArena')
   assert.equal(list.messages[0].link, 'msg-1')
   const inboxCall = calls.find(call => call.url.endsWith('/inbox1/'))
   assert.match(inboxCall.headers.cookie, /inbox_ctx=casaderta\.com%2Frocky%2F/)
   assert.match(inboxCall.headers.cookie, /surl=casaderta\.com\/rocky/)

   const detail = await generatorEmailReadMessage(inbox.email, 'msg-1', { fetchImpl })
   assert.equal(detail.otp, '483920')
   assert.equal(detail.verificationLink, 'https://deeparena.ai/verify?token=abc')
   assert.doesNotMatch(detail.bodyText, /jahat/)

   assert.equal(await generatorEmailWaitForCode(inbox, { fetchImpl, pollIntervalMs: 1 }), '483920')
   assert.equal(generatorEmailExtractCode('angka 111111 dan 222222'), null)
})

test('generator-email: challenge jujur, redirect host asing ditolak namanya', async () => {
   const challenged = mockGeneratorEmail({ challenge: true })
   await assert.rejects(generatorEmailDomains({ fetchImpl: challenged.fetchImpl }),
      error => error.code === 'GENERATOR_EMAIL_CHALLENGE')
   const redirected = mockGeneratorEmail({ redirect: 'https://jahat.example/' })
   await assert.rejects(generatorEmailDomains({ fetchImpl: redirected.fetchImpl }),
      error => error.code === 'GENERATOR_EMAIL_API_ERROR' && /jahat\.example/.test(error.message))
})

test('temp-mail: urutan fallback TempMail.id, generator.email, GPTMail', () => {
   assert.deepEqual(TEMP_MAIL_DEFAULT_ORDER, ['temp-mail-id', 'generator-email', 'gptmail'])
   assert.equal(TEMP_MAIL_PROVIDERS['generator-email'].label, 'Generator.email')
})

test('tempmail plugin: buat, inbox, baca, otp, limit refund gagal', async () => {
   assert.deepEqual(parseTempmailCommand('buat rocky @casaderta.com'),
      { sub: 'buat', rest: 'rocky @casaderta.com' })
   assert.equal(parseTempmailCommand('a@casaderta.com').sub, 'inbox')
   const api = {
      generatorEmailCreateInbox: async ({ name, domain }) => ({
         email: `${name || 'acak'}@${domain || 'casaderta.com'}`, provider: 'generator-email'
      }),
      generatorEmailDomains: async () => ['casaderta.com'],
      generatorEmailInbox: async email => ({
         email, total: 1,
         messages: [{ from: 'DeepArena', subject: 'Kode verifikasi', date: '1 min ago', link: 'msg-1' }]
      }),
      generatorEmailReadMessage: async () => ({
         from: 'DeepArena', subject: 'Kode verifikasi', date: '',
         bodyText: 'Kode verifikasi kamu adalah 483920.', otp: '483920', verificationLink: null
      }),
      generatorEmailWaitForCode: async () => '483920'
   }
   const sent = []
   const sock = {
      sendButton: async (chat, payload) => { sent.push(payload.text); return { key: {} } },
      sendList: async (chat, payload) => { sent.push(payload.fallbackText); return { key: {} } },
      sendText: async (chat, text) => { sent.push(text); return { key: {} } }
   }
   const user = { limit: 10, tempMail: null }
   const ctx = {
      sock, user, db: { requestWrite() {} }, isPrefix: '.',
      isOwner: false, isPartner: false, isPremium: false
   }
   const m = {
      chat: '1@s.whatsapp.net', sender: '1@s.whatsapp.net', isPrivate: true,
      reply: async text => { sent.push(text); return { key: {} } },
      react: async () => {}
   }
   const plugin = createTempmailPlugin({ api })
   await plugin.run(m, { ...ctx, text: 'buat rocky @casaderta.com' })
   assert.equal(user.tempMail.email, 'rocky@casaderta.com')
   assert.equal(user.limit, 9)
   await plugin.run(m, { ...ctx, text: 'inbox' })
   assert.match(sent.at(-1), /Kode verifikasi/)
   await plugin.run(m, { ...ctx, text: 'baca 1' })
   assert.match(sent.at(-1), /483920/)
   await plugin.run(m, { ...ctx, text: 'otp' })
   assert.match(sent.at(-1), /\*483920\*/)
   assert.equal(user.limit, 6)

   // Gagal eksternal: limit refund.
   const failing = createTempmailPlugin({
      api: { ...api, generatorEmailInbox: async () => { throw new Error('Generator.email tidak dapat dihubungi') } }
   })
   await failing.run(m, { ...ctx, text: 'inbox' })
   assert.equal(user.limit, 6)
   assert.match(sent.at(-1), /tidak dapat dihubungi/)
})
