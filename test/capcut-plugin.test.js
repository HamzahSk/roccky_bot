import test from 'node:test'
import assert from 'node:assert/strict'
import {
   createCapcutPlugin, parseCapcutCommand, capcutTierOf, canUseCapcutRender,
   capcutStatusLabel, isCapcutPro, CAPCUT_RENDER_LIMIT_COST
} from '../plugins/maker/capcut.js'
import {
   setCapcutSession, getCapcutSession, maskEmail, CapcutSessionError
} from '../lib/capcut-session.js'
import { createAlbumCache } from '../lib/album-cache.js'
import { tempMailReceiveCode } from '../lib/temp-mail.js'

// Offline DI tests for .capcut/.ccrender: no CapCut/temp-mail network, no WA.
// API mocks are injected via createCapcutPlugin({ api }); the session secret
// is a fixed test value so encryption assertions are deterministic.
const SECRET = 'test-session-secret-minimal-32-karakter!!'
const TID = '7123456789012345678'
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
const MP4 = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])
const COOKIE = 'sessionid=COOKIE-RAHASIA-123; sid_tt=abc'

const freeDetail = (id = TID, extra = {}) => ({
   id, title: 'Template JJ', creator: { name: 'Kreator', id: '99887766' },
   cover: 'https://p16.capcutcdn-us.com/cover.jpg', durationMs: 15000,
   width: 1080, height: 1920, photoSlots: 2, videoSlots: 0, textSlots: 1,
   uses: 1234, likes: 56, free: true, premium: false, ...extra
})

const harness = (overrides = {}) => {
   let clock = 1_700_000_000_000
   const calls = {
      search: [], detail: [], download: [], stalk: [], legacy: [],
      inbox: 0, waitCode: [], sendCode: [], verify: [], parseCookies: [],
      account: [], workspace: [], render: [], upload: [], fetchPhoto: [], fit: []
   }
   const api = {
      capcutSearch: async query => {
         calls.search.push(query)
         if (overrides.searchError) throw overrides.searchError
         return { results: overrides.searchResults || [
            { id: TID, title: 'JJ Gratis', creator: 'A', durationMs: 10000, uses: 10, free: true, premium: false },
            { id: '7123456789012345679', title: 'JJ Pro', creator: 'B', durationMs: 9000, free: false, premium: true },
            { id: '7123456789012345680', title: 'JJ Misteri', creator: 'C', durationMs: 8000, free: null, premium: null }
         ] }
      },
      capcutDetail: async input => {
         calls.detail.push(input)
         if (overrides.detailError) throw overrides.detailError
         return overrides.detail ? overrides.detail(input) : freeDetail(String(input).match(/\d{10,25}/)?.[0] || TID)
      },
      capcutDownloadNoWatermark: async input => {
         calls.download.push(input)
         if (overrides.downloadError) throw overrides.downloadError
         return { downloadUrl: 'https://v16-capcut.capcutcdn-us.com/origin.mp4', title: 'Template JJ', duration: 15 }
      },
      capcutStalkCreator: async input => {
         calls.stalk.push(input)
         return { creator: { name: 'Kreator', username: 'kreator', followers: 100, id: input }, templates: [] }
      },
      capcut: async url => {
         calls.legacy.push(url)
         if (overrides.legacyError) throw overrides.legacyError
         return { title: 'Legacy', downloadUrl: 'https://v16-capcut.capcutcdn-us.com/preview.mp4' }
      },
      tempMailReceiveCode: async (sendCode, options = {}) => {
         calls.inbox++
         const email = `rahasia${calls.inbox}@tempmail.example`
         options.onProgress?.('TempMail.id', 'inbox')
         options.onProgress?.('TempMail.id', 'send')
         await sendCode(email)
         options.onProgress?.('TempMail.id', 'wait')
         calls.waitCode.push(email)
         return { email, provider: 'temp-mail-id', code: '654321' }
      },
      capcutRegisterSendCode: async (email, password) => {
         calls.sendCode.push({ email, password }); return { cookies: 'pre=1' }
      },
      capcutRegisterVerify: async (email, password, code, birthday, cookies) => {
         calls.verify.push({ email, password, code, birthday, cookies })
         return { cookies: COOKIE, email, userId: 'u-1', name: 'Temp User' }
      },
      capcutParseCookies: async text => { calls.parseCookies.push(text); return COOKIE },
      capcutAccount: async cookies => {
         calls.account.push(cookies)
         if (overrides.accountError) throw overrides.accountError
         return { email: 'pemilik@example.com', userId: 'u-9', name: 'Pemilik' }
      },
      capcutWorkspace: async cookies => {
         calls.workspace.push(cookies); return { workspaceId: 'ws-1', spaceId: 'sp-1' }
      },
      capcutRender: async (cookies, options) => {
         calls.render.push({ cookies, ...options })
         if (overrides.renderGate) await overrides.renderGate(options, calls.render.length)
         await options.onTaskCreated?.(options.resumeTaskId || 'task-123')
         options.onProgress?.({ phase: 'render' })
         if (overrides.renderError) throw overrides.renderError
         return { videoBuffer: MP4, taskId: options.resumeTaskId || 'task-123' }
      },
      ...(overrides.api || {})
   }
   const timers = []
   const plugin = createCapcutPlugin({
      api,
      uploadMedia: async buffer => {
         calls.upload.push(buffer)
         return `https://uguu.example/foto-${calls.upload.length}.jpg`
      },
      fetchPhoto: async url => { calls.fetchPhoto.push(url); return JPEG },
      fitPhoto: overrides.fitPhoto || (async (buffer, options) => {
         calls.fit.push({ buffer, options })
         return Buffer.from(`processed-${options.mode}`)
      }),
      compressPhoto: overrides.compressPhoto || (async () => JPEG),
      now: () => clock,
      setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
      clearTimer: timer => { if (timer) timer.cleared = true },
      progressEditIntervalMs: 0,
      recoveryQueueDelayMs: 0,
      sessionSecret: SECRET,
      albumCache: overrides.albumCache || createAlbumCache(),
      config: { maxConcurrentRenders: 1, sessionTimeoutMs: 5 * 60 * 1000, ...(overrides.config || {}) }
   })
   const [command, passive] = plugin.handlers
   const sent = []
   let seq = 0
   const sock = {
      sendText: async (chat, text) => {
         sent.push({ kind: 'text', chat, text: String(text) })
         return { key: { id: `msg-${++seq}`, remoteJid: chat, fromMe: true } }
      },
      sendMessage: async (chat, content) => {
         sent.push({ kind: 'edit', chat, text: String(content.text || ''), edit: content.edit })
         return { key: content.edit }
      },
      sendButton: async (chat, options) => { sent.push({ kind: 'button', chat, options }); return { key: { id: `btn-${++seq}` } } },
      sendList: async (chat, options) => { sent.push({ kind: 'list', chat, options }); return { key: { id: `list-${++seq}` } } },
      sendMedia: async (chat, source, caption, quoted, options) => {
         sent.push({ kind: 'media', chat, source, caption, options })
      }
   }
   const users = new Map()
   const userOf = sender => {
      if (!users.has(sender)) users.set(sender, { limit: 10, limitResetDate: '2026-12-25' })
      return users.get(sender)
   }
   const db = {
      jobs: new Map(),
      requestWrite: () => {},
      getUser: sender => userOf(sender)
   }
   const message = (overridesMsg = {}) => {
      const replies = []
      return {
         chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net',
         isGroup: false, body: '', text: '', fromMe: false,
         reply: async text => { replies.push(String(text)) },
         react: async () => {},
         replies, ...overridesMsg
      }
   }
   const run = async (text, { m = message(), tier = 'premium', command: cmd = 'capcut' } = {}) => {
      await command.run(m, {
         sock, db, user: userOf(m.sender), isPrefix: '.', command: cmd, text,
         isOwner: tier === 'owner', isPartner: tier === 'partner' || tier === 'owner',
         isPremium: tier !== 'free'
      })
      return m
   }
   const login = (sender = '62811@s.whatsapp.net') => {
      const user = userOf(sender)
      setCapcutSession(user, sender, {
         cookies: COOKIE, email: 'rahasia1@tempmail.example', password: 'PasswordRahasia1',
         method: 'temp-mail', workspaceId: 'ws-1', spaceId: 'sp-1', createdAt: clock
      }, SECRET)
      return user
   }
   const photo = (sender = '62811@s.whatsapp.net', buffer = JPEG) => message({
      chat: sender, sender, type: 'imageMessage', msg: { mimetype: 'image/jpeg' },
      download: async () => buffer
   })
   const allText = () => JSON.stringify(sent)
   const fireTimers = ms => {
      for (const timer of timers.splice(0)) if (!timer.cleared && timer.ms === ms) timer.fn()
   }
   return {
      plugin, command, passive, calls, sent, sock, db, users, userOf, message,
      run, login, photo, allText, timers, fireTimers,
      advance: ms => { clock += ms }, now: () => clock
   }
}

test('parse, tier, dan label status free/premium/null', () => {
   assert.deepEqual(parseCapcutCommand('cari jj'), { sub: 'cari', rest: 'jj' })
   assert.deepEqual(parseCapcutCommand(TID, 'ccrender'), { sub: 'render', rest: TID })
   assert.deepEqual(parseCapcutCommand('gas', 'ccrender'), { sub: 'gas', rest: '' })
   assert.deepEqual(parseCapcutCommand('https://www.capcut.com/t/abc/', 'cc'),
      { sub: '', rest: 'https://www.capcut.com/t/abc/' })
   assert.equal(capcutTierOf({ isOwner: true, isPartner: true, isPremium: true }), 'owner')
   assert.equal(capcutTierOf({ isPartner: true, isPremium: true }), 'partner')
   assert.equal(capcutTierOf({ isPremium: true }), 'premium')
   assert.equal(capcutTierOf({}), 'free')
   assert.equal(canUseCapcutRender('free'), false)
   assert.equal(canUseCapcutRender('premium'), true)
   assert.match(capcutStatusLabel({ free: true, premium: false }), /Gratis/)
   assert.match(capcutStatusLabel({ free: false, premium: true }), /Pro/)
   assert.match(capcutStatusLabel({ free: null, premium: null }), /belum diketahui/)
   assert.equal(isCapcutPro({ free: null, premium: null }), false)
})

test('search semua user: label gratis/Pro/null, limit 1; gagal refund', async () => {
   const h = harness()
   const m = await h.run('cari jj foto', { tier: 'free' })
   assert.equal(h.userOf(m.sender).limit, 9)
   const list = h.sent.find(item => item.kind === 'list')
   assert.ok(list, 'hasil search memakai list interaktif')
   assert.match(list.options.fallbackText, /JJ Gratis.*Gratis/)
   assert.match(list.options.fallbackText, /JJ Pro.*Pro/)
   assert.match(list.options.fallbackText, /JJ Misteri.*belum diketahui/)
   assert.equal(list.options.sections[0].rows[0].id, `.capcut detail ${TID}`)

   const failing = harness({ searchError: new Error('KEP down') })
   const m2 = await failing.run('cari jj', { tier: 'free' })
   assert.equal(failing.userOf(m2.sender).limit, 10, 'limit refund saat search gagal')
   assert.match(m2.replies.join('\n'), /Limit tidak terpotong/)
})

test('detail gratis: kartu + tombol, tanpa limit; Pro tanpa tombol render/download', async () => {
   const h = harness()
   await h.run(`detail ${TID}`, { tier: 'free' })
   assert.equal(h.userOf('62811@s.whatsapp.net').limit, 10, 'detail gratis')
   let button = h.sent.find(item => item.kind === 'button')
   assert.match(button.options.text, /Slot foto: \*2\*/)
   assert.deepEqual(button.options.buttons.map(b => b.id),
      [`.capcut render ${TID}`, `.capcut download ${TID}`, '.capcut stalk 99887766'])

   const pro = harness({ detail: id => freeDetail(id, { free: false, premium: true }) })
   await pro.run(`detail ${TID}`, { tier: 'free' })
   button = pro.sent.find(item => item.kind === 'button')
   assert.match(button.options.text, /Template Pro/)
   assert.deepEqual(button.options.buttons.map(b => b.id), ['.capcut stalk 99887766'])

   const unknown = harness({ detail: id => freeDetail(id, { free: null, premium: null }) })
   await unknown.run(`detail ${TID}`, { tier: 'free' })
   assert.match(unknown.allText(), /belum diketahui/)
   assert.match(unknown.allText(), /dicek ulang sebelum render\/download/)
})

test('download template gratis kena limit 1; Pro dan gagal lain refund', async () => {
   const h = harness()
   await h.run(`download ${TID}`, { tier: 'free' })
   assert.equal(h.userOf('62811@s.whatsapp.net').limit, 9)
   const media = h.sent.find(item => item.kind === 'media')
   assert.equal(media.source, 'https://v16-capcut.capcutcdn-us.com/origin.mp4')

   const proError = Object.assign(new Error('pro'), { code: 'CAPCUT_PREMIUM_TEMPLATE' })
   const pro = harness({ downloadError: proError })
   const m = await pro.run(`download ${TID}`, { tier: 'free' })
   assert.equal(pro.userOf(m.sender).limit, 10, 'refund template Pro')
   assert.match(m.replies.join('\n'), /Template itu \*Pro\*/)
   assert.equal(pro.sent.some(item => item.kind === 'media'), false)

   const failing = harness({ downloadError: new Error('origin down') })
   const m2 = await failing.run(`download ${TID}`, { tier: 'free' })
   assert.equal(failing.userOf(m2.sender).limit, 10)
   assert.match(m2.replies.join('\n'), /Limit tidak terpotong/)
})

test('legacy .capcut <url> dan alias .cc tetap jalan, limit 1 refund bila gagal', async () => {
   const h = harness()
   await h.run('https://www.capcut.com/t/abc/', { tier: 'free' })
   assert.deepEqual(h.calls.legacy, ['https://www.capcut.com/t/abc/'])
   assert.equal(h.userOf('62811@s.whatsapp.net').limit, 9)
   await h.run('https://www.capcut.com/t/abc/', { tier: 'free', command: 'cc' })
   assert.equal(h.calls.legacy.length, 2)

   const failing = harness({ legacyError: Object.assign(new Error('tidak ditemukan'), { code: 'DOWNLOADER_UNAVAILABLE' }) })
   const m = await failing.run('https://www.capcut.com/t/abc/', { tier: 'free' })
   assert.equal(failing.userOf(m.sender).limit, 10)
   assert.match(m.replies.join('\n'), /tidak ditemukan/)
})

test('free ditolak render/login/recreate/cookie dan diarahkan .buyprem', async () => {
   const h = harness()
   for (const text of [`render ${TID}`, 'login', 'recreate', `login cookie ${COOKIE}`]) {
      const m = await h.run(text, { tier: 'free' })
      assert.match(m.replies.join('\n'), /khusus pengguna premium/, text)
      assert.match(m.replies.join('\n'), /\.buyprem/, text)
   }
   const m = await h.run(TID, { tier: 'free', command: 'ccrender' })
   assert.match(m.replies.join('\n'), /\.buyprem/)
   assert.equal(h.calls.inbox, 0)
   assert.equal(h.calls.detail.length, 0)
   assert.equal(h.calls.parseCookies.length, 0)
   assert.equal(h.userOf('62811@s.whatsapp.net').limit, 10)
   assert.equal(h.plugin.sessions.size, 0)
})

test('register OTP temp-mail: kode/password/email utuh tidak bocor, cooldown + recreate', async () => {
   const h = harness()
   const m = await h.run('login')
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 1)
   assert.equal(h.calls.verify.length, 1)
   assert.equal(h.calls.verify[0].code, '654321')
   const { password } = h.calls.verify[0]
   const visible = m.replies.join('\n') + h.allText()
   assert.match(visible, /berhasil dibuat/)
   assert.match(visible, /r\*\*\*@tempmail\.example/, 'email hanya tersamar')
   for (const secret of ['654321', password, 'rahasia1@tempmail.example', COOKIE])
      assert.ok(!visible.includes(secret), `tidak bocor ke chat: ${secret.slice(0, 4)}…`)
   const user = h.userOf(m.sender)
   const record = JSON.stringify(user)
   for (const secret of ['654321', password, 'rahasia1@tempmail.example', 'COOKIE-RAHASIA-123'])
      assert.ok(!record.includes(secret), 'record plaintext bersih')
   const stored = getCapcutSession(user, m.sender, SECRET)
   assert.equal(stored.cookies, COOKIE)
   assert.equal(stored.password, password)
   assert.equal(stored.method, 'temp-mail')

   // Sudah login: .capcut login tidak membuat akun kedua.
   const again = await h.run('login')
   assert.match(again.replies.join('\n'), /sudah login/)
   // Recreate langsung kena cooldown 1x/jam.
   const blocked = await h.run('recreate')
   await h.plugin.whenIdle()
   assert.match(blocked.replies.join('\n'), /berhasil dibuat; pembuatan berikutnya dibatasi 1x\/jam/)
   assert.equal(h.calls.inbox, 1)
   // Lewat cooldown, recreate membuat akun baru.
   h.advance(61 * 60 * 1000)
   const recreated = await h.run('recreate')
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 2)
   assert.match(recreated.replies.join('\n'), /baru berhasil dibuat/)
   assert.equal(getCapcutSession(user, m.sender, SECRET).email, 'rahasia2@tempmail.example')
})

test('login cookie: grup ditolak, chat pribadi diterima dan terenkripsi', async () => {
   const h = harness()
   const group = h.message({ chat: '120363@g.us', isGroup: true })
   const mGroup = await h.run(`login cookie ${COOKIE}`, { m: group })
   assert.match(mGroup.replies.join('\n'), /hanya bisa di chat pribadi/)
   assert.equal(h.calls.parseCookies.length, 0, 'cookie grup tidak disentuh')

   const m = await h.run(`login cookie ${COOKIE}`)
   assert.match(m.replies.join('\n'), /Login CapCut berhasil/)
   assert.match(m.replies.join('\n'), /p\*\*\*@example\.com/)
   assert.ok(!m.replies.join('\n').includes('COOKIE-RAHASIA-123'))
   const user = h.userOf(m.sender)
   assert.ok(!JSON.stringify(user).includes('COOKIE-RAHASIA-123'))
   assert.ok(!JSON.stringify(user).includes('pemilik@example.com'))
   const stored = getCapcutSession(user, m.sender, SECRET)
   assert.equal(stored.method, 'cookie')
   assert.equal(stored.password, undefined, 'akun cookie tidak menyimpan password')
})

test('sesi render: kumpul foto direct + quote add -> gas -> MP4, limit 3, job bersih', async () => {
   const h = harness()
   const user = h.login()
   const m = await h.run(`render ${TID}`)
   assert.equal(user.limit, 10 - CAPCUT_RENDER_LIMIT_COST)
   assert.match(h.allText(), /0\/2 terpasang/)
   assert.equal(h.db.jobs.size, 1)
   const job = [...h.db.jobs.values()][0]
   assert.equal(job.type, 'capcut-render')
   const payload = JSON.stringify(job.payload)
   for (const secret of ['COOKIE-RAHASIA-123', 'PasswordRahasia1', 'rahasia1@tempmail.example'])
      assert.ok(!payload.includes(secret), 'payload job tanpa secret')

   const direct = h.photo()
   await h.passive.run(direct, { sock: h.sock })
   assert.match(direct.replies.join('\n'), /1\/2 terpasang/)
   const quoted = h.message({
      body: 'add',
      quoted: { type: 'imageMessage', msg: { mimetype: 'image/png' }, download: async () => PNG }
   })
   await h.passive.run(quoted, { sock: h.sock })
   assert.match(quoted.replies.join('\n'), /Foto lengkap/)

   await h.passive.run(h.message({ body: 'gas' }), { sock: h.sock })
   await h.plugin.whenIdle()
   assert.equal(h.calls.render.length, 1)
   assert.equal(h.calls.render[0].cookies, COOKIE)
   assert.equal(h.calls.render[0].images.length, 2)
   const media = h.sent.find(item => item.kind === 'media')
   assert.ok(Buffer.isBuffer(media.source) && media.source.equals(MP4))
   assert.equal(media.options.mimetype, 'video/mp4')
   assert.equal(user.limit, 7, 'render sukses limit tetap terpotong')
   assert.equal(h.db.jobs.size, 0, 'job selesai dihapus')
   assert.equal(h.plugin.sessions.size, 0)
})

test('render gagal refund penuh; template Pro ditolak sebelum kumpul foto', async () => {
   const failing = harness({ renderError: new Error('render task gagal') })
   const user = failing.login()
   await failing.run(`render ${TID}`)
   await failing.passive.run(failing.photo(), { sock: failing.sock })
   await failing.passive.run(failing.message({ body: 'gas' }), { sock: failing.sock })
   await failing.plugin.whenIdle()
   assert.equal(user.limit, 10, 'refund render gagal')
   assert.match(failing.allText(), /Render CapCut gagal.*Limit dikembalikan/)
   assert.equal(failing.db.jobs.size, 0)

   const pro = harness({ detail: id => freeDetail(id, { free: false, premium: true }) })
   const proUser = pro.login()
   const m = await pro.run(`render ${TID}`)
   assert.match(m.replies.join('\n'), /template \*Pro\*.*ditolak sebelum kumpul foto/)
   assert.equal(proUser.limit, 10, 'refund penolakan Pro')
   assert.equal(pro.plugin.sessions.size, 0)
   assert.equal(pro.db.jobs.size, 0)
})

test('foto tidak valid ditolak; foto >2MiB dikompres; batal refund', async () => {
   const h = harness()
   const user = h.login()
   await h.run(`render ${TID}`)
   const bad = h.photo('62811@s.whatsapp.net', Buffer.from('bukan gambar'))
   await h.passive.run(bad, { sock: h.sock })
   assert.match(bad.replies.join('\n'), /bukan JPEG\/PNG yang valid/)
   const big = Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)])
   const bigMsg = h.photo('62811@s.whatsapp.net', big)
   await h.passive.run(bigMsg, { sock: h.sock })
   assert.match(bigMsg.replies.join('\n'), /1\/2 terpasang/, 'hasil kompres diterima')
   const status = await h.run('status')
   assert.match(status.replies.join('\n'), /menunggu foto \(1\/2\)/)
   const cancel = await h.run('batal')
   assert.match(cancel.replies.join('\n'), /dibatalkan\. Limit dikembalikan/)
   assert.equal(user.limit, 10)
   assert.equal(h.db.jobs.size, 0)
})

test('antrean: partner mendahului premium, owner bypass, posisi ditampilkan', async () => {
   const gates = new Map()
   const started = []
   const h = harness({
      detail: id => freeDetail(id, { photoSlots: 1 }),
      renderGate: options => {
         started.push(options.templateId)
         if (options.templateId.endsWith('1') || options.templateId.endsWith('3'))
            return new Promise(resolve => gates.set(options.templateId, resolve))
         return undefined
      }
   })
   const ids = {
      a: '7123456789012345601', b: '7123456789012345602',
      c: '7123456789012345603', d: '7123456789012345604'
   }
   const start = async (name, tier) => {
      const sender = `628${name}@s.whatsapp.net`
      h.login(sender)
      await h.run(`render ${ids[name]}`, { m: h.message({ chat: sender, sender }), tier })
      await h.passive.run(h.photo(sender), { sock: h.sock })
      await h.run('gas', { m: h.message({ chat: sender, sender }), tier })
   }
   const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
   await start('a', 'premium') // slot 1/1 terpakai, render tertahan gate
   await settle()
   assert.deepEqual(started, [ids.a])
   await start('b', 'premium') // antre posisi 1
   assert.match(h.allText(), /ke-1 dari 1/)
   await start('c', 'partner') // prioritas: mendahului b
   assert.deepEqual(h.plugin.renderQueue.map(s => s.templateId), [ids.c, ids.b])
   assert.match(h.allText(), /ke-2 dari 2/, 'posisi b diperbarui')
   await start('d', 'owner') // bypass tanpa slot, selesai duluan
   await settle() // bukan whenIdle: render a/c masih tertahan gate
   assert.deepEqual(started, [ids.a, ids.d], 'owner jalan saat slot penuh')
   gates.get(ids.a)()
   await settle()
   assert.deepEqual(started, [ids.a, ids.d, ids.c], 'partner jalan sebelum premium antre')
   gates.get(ids.c)()
   await h.plugin.whenIdle()
   assert.deepEqual(started, [ids.a, ids.d, ids.c, ids.b])
   assert.equal(h.userOf('628a@s.whatsapp.net').limit, 7)
   assert.equal(h.userOf('628c@s.whatsapp.net').limit, 10, 'partner bebas limit')
   assert.equal(h.userOf('628d@s.whatsapp.net').limit, 10, 'owner bebas limit')
})

test('job recovery: resume taskId polling tanpa upload ulang', async () => {
   const h = harness()
   h.login()
   const job = {
      id: 'job-1', type: 'capcut-render', chatJid: '62811@s.whatsapp.net',
      sender: '62811@s.whatsapp.net', limitReserved: 3, limitResetDate: '2026-12-25',
      createdAt: h.now(), progressMessageKey: null,
      payload: {
         phase: 'rendering', templateId: TID,
         detail: { id: TID, title: 'Template JJ', creator: 'Kreator', photoSlots: 2, free: true, premium: false },
         photoUrls: ['https://uguu.example/foto-1.jpg'], photoLocal: 0,
         taskId: 'task-999', tier: 'premium', queuedAt: h.now(), prefix: '.'
      }
   }
   h.db.jobs.set(job.id, job)
   const result = await h.plugin.resumeJob(job, { sock: h.sock, db: h.db })
   assert.deepEqual(result, { keepJob: true })
   await h.plugin.whenIdle()
   assert.equal(h.calls.render.length, 1)
   assert.equal(h.calls.render[0].resumeTaskId, 'task-999')
   assert.deepEqual(h.calls.render[0].images, [], 'resume tidak upload foto ulang')
   assert.equal(h.calls.fetchPhoto.length, 0)
   assert.ok(h.sent.some(item => item.kind === 'media'))
   assert.match(h.allText(), /dilanjutkan dari task yang sama/)
})

test('job recovery antre: foto dari URL uploader, masuk antrean lagi', async () => {
   const h = harness()
   h.login()
   const job = {
      id: 'job-2', type: 'capcut-render', chatJid: '62811@s.whatsapp.net',
      sender: '62811@s.whatsapp.net', limitReserved: 3, limitResetDate: '2026-12-25',
      createdAt: h.now() - 60000, progressMessageKey: null,
      payload: {
         phase: 'queued', templateId: TID,
         detail: { id: TID, title: 'Template JJ', creator: 'Kreator', photoSlots: 1, free: true, premium: false },
         photoUrls: ['https://uguu.example/foto-1.jpg'], photoLocal: 0,
         taskId: null, tier: 'premium', queuedAt: h.now() - 60000, prefix: '.'
      }
   }
   h.db.jobs.set(job.id, job)
   await h.plugin.resumeJob(job, { sock: h.sock, db: h.db })
   assert.equal(h.plugin.renderQueue.length, 1)
   assert.match(h.allText(), /ke-1 dari 1/)
   h.fireTimers(0) // recovery pump
   await h.plugin.whenIdle()
   assert.deepEqual(h.calls.fetchPhoto, ['https://uguu.example/foto-1.jpg'])
   assert.equal(h.calls.render[0].images.length, 1)
   assert.ok(h.sent.some(item => item.kind === 'media'))

   // Foto yang belum ter-upload sebelum restart: recovery menolak jujur.
   const lost = harness()
   lost.login()
   await assert.rejects(lost.plugin.resumeJob({
      ...job, id: 'job-3',
      payload: { ...job.payload, phase: 'collecting', photoUrls: [null], photoLocal: 1 }
   }, { sock: lost.sock, db: lost.db }), /belum sempat ter-upload/)
})

test('enkripsi sesi: roundtrip, sender lain ditolak, secret hilang fail-closed', () => {
   const user = { limit: 10 }
   setCapcutSession(user, '62811@s.whatsapp.net', {
      cookies: COOKIE, email: 'rahasia1@tempmail.example', password: 'PasswordRahasia1',
      method: 'temp-mail', workspaceId: 'ws-1', spaceId: 'sp-1'
   }, SECRET)
   const record = JSON.stringify(user)
   for (const secret of ['COOKIE-RAHASIA-123', 'PasswordRahasia1', 'rahasia1@tempmail.example'])
      assert.ok(!record.includes(secret))
   assert.equal(user.capcut.maskedEmail, 'r***@tempmail.example')
   assert.equal(getCapcutSession(user, '62811@s.whatsapp.net', SECRET).cookies, COOKIE)
   assert.throws(() => getCapcutSession(user, '62899@s.whatsapp.net', SECRET),
      error => error instanceof CapcutSessionError && error.code === 'SESSION_CORRUPT')
   const untouched = { limit: 1 }
   assert.throws(() => setCapcutSession(untouched, '62811@s.whatsapp.net',
      { cookies: COOKIE, method: 'cookie' }, 'pendek'),
      error => error.code === 'SESSION_SECRET_MISSING')
   assert.equal(untouched.capcutSession, undefined, 'tidak ada fallback plaintext')
   assert.equal(maskEmail('ab@x.co'), 'a***@x.co')
   assert.equal(maskEmail('bukan-email'), null)
})

// --- Mode foto (crop/fit/blur/normal) ---
test('mode foto: default normal di kartu, .capcut mode blur + passive, list interaktif', async () => {
   const h = harness()
   h.login()
   // Tanpa sesi: passive mode diam saja.
   const stray = h.message({ body: 'mode blur' })
   await h.passive.run(stray, { sock: h.sock })
   assert.equal(stray.replies.length, 0)
   const noSession = await h.run('mode blur')
   assert.match(noSession.replies.join('\n'), /Tidak ada sesi render CapCut aktif/)

   await h.run(`render ${TID}`)
   assert.match(h.allText(), /ᴍᴏᴅᴇ ғᴏᴛᴏ : \*normal \(apa adanya\)\*/, 'default normal di kartu')
   const session = h.plugin.sessions.get('62811@s.whatsapp.net')
   assert.equal(session.photoMode, 'normal')
   assert.equal([...h.db.jobs.values()][0].payload.photoMode, 'normal')

   const set = await h.run('mode blur')
   assert.match(set.replies.join('\n'), /Mode foto: \*blur/)
   assert.equal(session.photoMode, 'blur')
   assert.equal([...h.db.jobs.values()][0].payload.photoMode, 'blur', 'mode ikut payload job')
   assert.match(h.allText(), /ᴍᴏᴅᴇ ғᴏᴛᴏ : \*blur/, 'kartu sesi menampilkan mode aktif')

   await h.run('mode')
   const list = h.sent.find(item => item.kind === 'list')
   assert.ok(list, 'list interaktif mode foto')
   assert.match(JSON.stringify(list.options), /capcut mode crop/)

   const bad = h.message({ body: 'mode acak' })
   await h.passive.run(bad, { sock: h.sock })
   assert.match(bad.replies.join('\n'), /tidak dikenal/)
   assert.equal(session.photoMode, 'blur')

   const status = await h.run('status')
   assert.match(status.replies.join('\n'), /Mode foto: \*blur/)
   assert.deepEqual(parseCapcutCommand('mode blur'), { sub: 'mode', rest: 'blur' })
   assert.deepEqual(parseCapcutCommand('mode fit', 'ccrender'), { sub: 'mode', rest: 'fit' })
})

test('mode foto diterapkan saat render (maks 2 MiB), foto asli tidak ditimpa', async () => {
   const h = harness()
   h.login()
   await h.run(`render ${TID}`)
   await h.passive.run(h.photo(), { sock: h.sock })
   await h.passive.run(h.photo(), { sock: h.sock })
   // Mode diganti setelah foto terkirim: tetap berlaku.
   await h.passive.run(h.message({ body: 'mode crop' }), { sock: h.sock })
   await h.passive.run(h.message({ body: 'gas' }), { sock: h.sock })
   await h.plugin.whenIdle()
   assert.equal(h.calls.fit.length, 2)
   assert.equal(h.calls.fit[0].options.mode, 'crop')
   assert.equal(h.calls.fit[0].options.maxBytes, 2 * 1024 * 1024)
   assert.equal(h.calls.fit[0].options.ratio.width, 1080)
   assert.equal(h.calls.render.length, 1)
   assert.ok(h.calls.render[0].images.every(image => image.buffer.toString() === 'processed-crop'))
   assert.ok(h.calls.render[0].images.every(image => image.filename.endsWith('.jpg')))
})

test('mode foto gagal diproses: foto asli dipakai, render tetap jalan + catatan', async () => {
   const h = harness({ fitPhoto: async () => { throw new Error('sharp gagal') } })
   h.login()
   await h.run(`render ${TID}`)
   await h.passive.run(h.photo(), { sock: h.sock })
   await h.run('mode fit')
   await h.passive.run(h.message({ body: 'gas' }), { sock: h.sock })
   await h.plugin.whenIdle()
   assert.equal(h.calls.render.length, 1, 'render tidak digagalkan')
   assert.ok(h.calls.render[0].images[0].buffer.equals(JPEG), 'buffer foto asli')
   assert.match(h.allText(), /gagal disesuaikan modenya; foto asli dipakai/)
})

test('rasio template tidak terbaca: mode blur ditolak jujur, normal tetap', async () => {
   const h = harness({ detail: id => freeDetail(id, { width: null, height: null, ratio: null }) })
   h.login()
   await h.run(`render ${TID}`)
   const session = h.plugin.sessions.get('62811@s.whatsapp.net')
   const msg = await h.run('mode blur')
   assert.match(msg.replies.join('\n'), /Rasio template ini tidak terbaca/)
   assert.equal(session.photoMode, 'normal')
})

test('mode foto dipulihkan dari payload job setelah restart', async () => {
   const h = harness()
   h.login()
   const result = await h.plugin.resumeJob({
      id: 'job-mode', type: 'capcut-render', chatJid: '62811@s.whatsapp.net',
      sender: '62811@s.whatsapp.net', limitReserved: 3,
      limitResetDate: '2026-12-25', createdAt: 1000,
      payload: {
         phase: 'collecting', templateId: TID, photoMode: 'fit',
         detail: {
            id: TID, title: 'Template JJ', creator: 'Kreator', creatorId: '99887766',
            cover: null, durationMs: 15000, width: 1080, height: 1920,
            ratio: '9:16', photoSlots: 2, free: true, premium: false
         },
         photoUrls: ['https://uguu.example/foto-1.jpg'], photoLocal: 0,
         taskId: null, tier: 'premium', prefix: '.'
      }
   }, { sock: h.sock, db: h.db })
   assert.deepEqual(result, { keepJob: true })
   const session = h.plugin.sessions.get('62811@s.whatsapp.net')
   assert.equal(session.photoMode, 'fit')
   assert.match(h.allText(), /ᴍᴏᴅᴇ ғᴏᴛᴏ : \*fit/, 'kartu pemulihan menampilkan mode')
})

test('quote album + add: foto anak masuk sampai slot, video dilewati; album tak dikenal jujur', async () => {
   const albums = createAlbumCache()
   const chat = '62811@s.whatsapp.net'
   const child = (id, type, buffer) => albums.record({
      chat, parentId: 'ALBUM-CC', childId: id,
      source: {
         type, mimetype: type === 'videoMessage' ? 'video/mp4' : 'image/jpeg',
         msg: { mimetype: type === 'videoMessage' ? 'video/mp4' : 'image/jpeg' },
         download: async () => buffer
      }
   })
   child('c1', 'imageMessage', JPEG)
   child('c2', 'videoMessage', MP4)
   child('c3', 'imageMessage', PNG)
   child('c4', 'imageMessage', JPEG) // melebihi 2 slot
   const h = harness({ albumCache: albums })
   h.login()
   await h.run(`render ${TID}`)
   const addMsg = h.message({
      body: 'add',
      quoted: {
         type: 'albumMessage', id: 'ALBUM-CC', chat,
         expectedImageCount: 3, expectedVideoCount: 1, download: null
      }
   })
   await h.passive.run(addMsg, { sock: h.sock })
   const replies = addMsg.replies.join('\n')
   assert.match(replies, /Album: \*2 foto masuk\*/)
   assert.match(replies, /1 video dilewati/)
   assert.match(replies, /1 foto dilewati karena slot sudah penuh/)
   assert.match(replies, /Slot sekarang 2\/2/)
   const session = h.plugin.sessions.get(chat)
   assert.equal(session.photos.length, 2)
   assert.ok(session.photos[0].buffer.equals(JPEG))
   assert.ok(session.photos[1].buffer.equals(PNG), 'urutan anak album dipertahankan')

   // Album yang tidak ada di cache (sebelum bot online): pesan jujur,
   // bukan generik "Quote foto lama".
   const unknown = h.message({
      quoted: { type: 'albumMessage', id: 'ALBUM-LAMA', chat, expectedImageCount: 2, download: null }
   })
   await h.run('add', { m: unknown })
   assert.match(unknown.replies.join('\n'), /tidak ada di ingatan bot/)
   assert.match(unknown.replies.join('\n'), /sebelum bot online\/restart/)
   assert.equal(session.photos.length, 2, 'album tak dikenal tidak mengubah sesi')
})

test('cooldown akun capcut: gagal tidak membakar 1 jam, owner bebas', async () => {
   let fail = true
   const h = harness({
      api: {
         capcutRegisterSendCode: async () => {
            if (fail) throw new Error('domain temp-mail ditolak CapCut')
            return { cookies: 'pre=1' }
         }
      }
   })
   const m = await h.run('login')
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 1)
   assert.match(m.replies.join('\n'), /Cooldown 1 jam tidak berlaku untuk percobaan gagal/)
   // Langsung coba lagi hanya kena jeda anti-spam 1 menit.
   fail = false
   const tooSoon = await h.run('login')
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 1)
   assert.match(tooSoon.replies.join('\n'), /terlalu berdekatan/)
   h.advance(61 * 1000)
   const ok = await h.run('login')
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 2, 'setelah 1 menit boleh coba lagi')
   assert.match(ok.replies.join('\n'), /berhasil dibuat/)
   // Sukses: recreate premium kena 1 jam, owner bebas.
   const blocked = await h.run('recreate')
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 2)
   assert.match(blocked.replies.join('\n'), /berhasil dibuat; pembuatan berikutnya dibatasi 1x\/jam/)
   const owner = await h.run('recreate', { tier: 'owner' })
   await h.plugin.whenIdle()
   assert.equal(h.calls.inbox, 3, 'owner recreate langsung jalan')
   assert.match(owner.replies.join('\n'), /baru berhasil dibuat/)
})

test('register OTP capcut: fallback TempMail.id ke generator.email, captcha tidak diulang', async () => {
   const impls = {
      'temp-mail-id': {
         label: 'TempMail.id',
         createInbox: async () => ({ email: 'satu@nuvox.email', provider: 'temp-mail-id' }),
         waitForCode: async () => '111111'
      },
      'generator-email': {
         label: 'Generator.email',
         createInbox: async () => ({ email: 'dua@casaderta.com', provider: 'generator-email' }),
         waitForCode: async () => '222222'
      }
   }
   const h = harness({
      api: {
         tempMailReceiveCode: (sendCode, options) =>
            tempMailReceiveCode(sendCode, { ...options, providerImpls: impls }),
         capcutRegisterSendCode: async email => {
            h.calls.sendCode.push({ email })
            if (email.endsWith('@nuvox.email')) {
               const error = new Error('CapCut menolak domain email sementara ini.')
               error.code = 'CAPCUT_API_ERROR'
               throw error
            }
            return { cookies: 'pre=2' }
         }
      }
   })
   const m = await h.run('login')
   await h.plugin.whenIdle()
   assert.deepEqual(h.calls.sendCode.map(call => call.email),
      ['satu@nuvox.email', 'dua@casaderta.com'], 'domain ditolak -> provider berikutnya')
   assert.equal(h.calls.verify.length, 1)
   assert.equal(h.calls.verify[0].email, 'dua@casaderta.com')
   assert.equal(h.calls.verify[0].code, '222222')
   assert.equal(h.calls.verify[0].cookies, 'pre=2', 'cookie kirim-kode percobaan yang berhasil')
   const visible = m.replies.join('\n') + h.allText()
   assert.match(visible, /TempMail\.id/, 'progres menyebut provider pertama')
   assert.match(visible, /Generator\.email/, 'progres menyebut provider fallback')
   assert.match(m.replies.join('\n'), /inbox generator\.email bersifat publik/i)
   assert.ok(!visible.includes('222222'), 'OTP tidak ditampilkan')
   assert.ok(!visible.includes('dua@casaderta.com'), 'email utuh tidak ditampilkan')
   assert.equal(getCapcutSession(h.userOf(m.sender), m.sender, SECRET).email, 'dua@casaderta.com')

   // Captcha CapCut: berhenti di provider pertama, tidak diulang.
   const challenged = harness({
      api: {
         tempMailReceiveCode: (sendCode, options) =>
            tempMailReceiveCode(sendCode, { ...options, providerImpls: impls }),
         capcutRegisterSendCode: async email => {
            challenged.calls.sendCode.push({ email })
            const error = new Error('CapCut meminta verifikasi captcha untuk langkah ini.')
            error.code = 'CAPCUT_CAPTCHA_REQUIRED'
            throw error
         }
      }
   })
   const cm = await challenged.run('login')
   await challenged.plugin.whenIdle()
   assert.deepEqual(challenged.calls.sendCode.map(call => call.email), ['satu@nuvox.email'])
   assert.equal(challenged.calls.verify.length, 0)
   assert.match(cm.replies.join('\n'), /captcha/)
   assert.match(cm.replies.join('\n'), /Cooldown 1 jam tidak berlaku untuk percobaan gagal/)
})
