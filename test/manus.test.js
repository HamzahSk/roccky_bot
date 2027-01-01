import assert from 'node:assert/strict'
import test from 'node:test'
import {
   manusAccount, manusAssertHost, manusParseCookies, manusSessions, manusTask
} from '../lib/scrapers/manus.js'
import {
   clearManusSession, getManusSession, manusSessionStatus, setManusSession
} from '../lib/manus-session.js'
import { createManusPlugin, parseManusCommand } from '../plugins/ai/manus.js'

const SECRET = 'test-secret-manus-0123456789abcdef0123'
const jwt = payload => [
   Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
   Buffer.from(JSON.stringify(payload)).toString('base64url'),
   'sig'
].join('.')
const TOKEN = jwt({ name: 'Rocky', email: 'rocky@example.com', type: 'free', exp: 1893456000 })
const jsonResponse = (data, status = 200) => new Response(
   JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

test('manus cookie parse: header lengkap, JWT polos, tanpa session_id ditolak', () => {
   assert.equal(manusParseCookies(`foo=1; session_id=${TOKEN}; manus-theme=dark`).session_id, TOKEN)
   assert.equal(manusParseCookies(TOKEN).session_id, TOKEN)
   assert.throws(() => manusParseCookies('foo=1'), /session_id/)
   assert.throws(() => manusAssertHost('https://api.manus.im.evil.com/x'), /allowlist/)
})

test('manus akun: kredit Connect RPC + kandidat model gist, Bearer session_id', async () => {
   const seen = []
   const fetchImpl = async (url, init = {}) => {
      const headers = new Headers(init.headers)
      seen.push({ url: String(url), auth: headers.get('authorization'), cookie: headers.get('cookie') })
      if (String(url).includes('GetAvailableCredits'))
         return jsonResponse({ totalCredits: 1200, freeCredits: 300, periodicCredits: 900, nextRefreshTime: '2027-01-02T00:00:00Z' })
      return jsonResponse({ success: true, data: { candidates: [{ id: 'manus-1', name: 'Manus 1' }] } })
   }
   const account = await manusAccount({ cookies: { session_id: TOKEN } }, { fetchImpl })
   assert.equal(account.totalCredits, 1200)
   assert.equal(account.name, 'Rocky')
   assert.equal(account.models[0].name, 'Manus 1')
   assert.equal(seen[0].auth, `Bearer ${TOKEN}`)
   assert.match(seen[0].cookie, /session_id=/)
})

test('manus sesi mati 401 jujur + daftar sesi + ringkasan task', async () => {
   const dead = async () => jsonResponse(
      { code: 'unauthenticated', message: 'missing authorization header' }, 401)
   await assert.rejects(manusAccount({ cookies: { session_id: TOKEN } }, { fetchImpl: dead }),
      /kedaluwarsa/)

   const fetchImpl = async url => {
      const path = new URL(url).pathname
      if (path.includes('ListSessions'))
         return jsonResponse({ sessions: [{ sessionId: 'abc123XYZ_-' , title: 'Riset pasar', status: 'completed' }] })
      if (path.includes('getSessionV2'))
         return jsonResponse({ success: true, data: { title: 'Riset pasar', status: 'completed', messages: [{ content: 'Hasil riset pasar selesai dibuat dengan ringkasan lengkap.' }] } })
      if (path.includes('getSessionFilesV2'))
         return jsonResponse({ success: true, data: { files: [{ name: 'laporan.pdf' }] } })
      return jsonResponse({ success: true, data: {} })
   }
   const sessions = await manusSessions({ cookies: { session_id: TOKEN } }, { fetchImpl })
   assert.equal(sessions[0].title, 'Riset pasar')
   const task = await manusTask({ cookies: { session_id: TOKEN } }, 'abc123XYZ_-', { fetchImpl })
   assert.equal(task.status, 'completed')
   assert.match(task.texts.join(' '), /Hasil riset/)
   assert.deepEqual(task.files, ['laporan.pdf'])
   await assert.rejects(manusTask({ cookies: {} }, 'bad id!', { fetchImpl }), /tidak valid/)
})

test('manus sesi terenkripsi per user, metadata tersamar', () => {
   const user = {}
   setManusSession(user, '6281@s.whatsapp.net',
      { cookies: { session_id: TOKEN }, email: 'rocky@example.com', method: 'cookie' }, SECRET)
   assert.equal(manusSessionStatus(user).maskedEmail, 'r***@example.com')
   assert.equal(getManusSession(user, '6281@s.whatsapp.net', SECRET).cookies.session_id, TOKEN)
   assert.throws(() => getManusSession(user, 'lain@s.whatsapp.net', SECRET))
   assert.equal(JSON.stringify(user).includes(TOKEN), false)
   clearManusSession(user)
   assert.equal(manusSessionStatus(user).loggedIn, false)
})

const fakeCtx = (over = {}) => {
   const sent = []
   const m = {
      chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', isPrivate: true,
      reply: async text => { sent.push(text); return { key: {} } },
      react: async () => {}
   }
   const ctx = {
      sock: {
         sendText: async (chat, text) => { sent.push(text); return { key: {} } },
         sendButton: async (chat, payload) => { sent.push(payload.text); return { key: {} } },
         sendList: async (chat, payload) => { sent.push(payload.fallbackText); return { key: {} } }
      },
      user: { limit: 10 }, db: { requestWrite() {} },
      isPrefix: '.', isPremium: true, text: '', ...over
   }
   return { m, ctx, sent }
}

test('manus plugin: login temp-mail jujur captcha+HP, cookie privat, gate premium, refund', async () => {
   const api = {
      manusParseCookies,
      manusAccount: async () => ({ name: 'Rocky', email: 'rocky@example.com', totalCredits: 1200 }),
      manusSessions: async () => { throw new Error('server sibuk') }
   }
   const plugin = createManusPlugin({ api })

   // Login tanpa cookie = penjelasan temp-mail tidak bisa, bukan sukses palsu.
   let { m, ctx, sent } = fakeCtx({ text: 'login' })
   await plugin.run(m, ctx)
   assert.match(sent.join('\n'), /temp-mail.*tidak bisa otomatis/i)
   assert.match(sent.join('\n'), /verifikasi nomor HP/)

   // Free user kena gate premium.
   ;({ m, ctx, sent } = fakeCtx({ text: 'akun', isPremium: false }))
   await plugin.run(m, ctx)
   assert.match(sent.join('\n'), /premium/)

   // Cookie di grup ditolak.
   ;({ m, ctx, sent } = fakeCtx({ text: `login cookie session_id=${TOKEN}` }))
   m.isPrivate = false; ctx.isPrivate = false
   await plugin.run(m, ctx)
   assert.match(sent.join('\n'), /chat pribadi/)

   // Sesi gagal = limit refund.
   process.env.__manusTest = '1'
   ;({ m, ctx, sent } = fakeCtx({ text: 'sesi' }))
   globalThis.sessionSecret = SECRET
   setManusSession(ctx.user, m.sender, { cookies: { session_id: TOKEN }, method: 'cookie' })
   await plugin.run(m, ctx)
   assert.match(sent.join('\n'), /server sibuk/)
   assert.equal(ctx.user.limit, 10)
   delete globalThis.sessionSecret
})

test('manus parse command', () => {
   assert.deepEqual(parseManusCommand(''), { sub: 'menu', rest: '' })
   assert.deepEqual(parseManusCommand('task abc123'), { sub: 'task', rest: 'abc123' })
   assert.deepEqual(parseManusCommand('abc123XYZ'), { sub: 'task', rest: 'abc123XYZ' })
})
