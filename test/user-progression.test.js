import test from 'node:test'
import assert from 'node:assert/strict'
import '../config.js'
import { localDateKey, getNextMidnight } from '../lib/functions/date-time.js'
import { prepareUser, dailyLimit, gainExp, levelFromExp, createMainGroupResolver, announceLevelUp, featureLimitCost, isUnlimitedUser } from '../lib/user-progression.js'
import claim from '../plugins/user-info/claim.js'
import transfer from '../plugins/user-info/transfer-limit.js'
import profile from '../plugins/user-info/profile.js'
import ownerLimit from '../plugins/owner/manage-limit.js'
import partnerLimit from '../plugins/partner/manage-limit.js'
import premium from '../plugins/partner/manage-premium.js'
import Scheduler from '../lib/components/scheduler.js'

const { default: loadFunc } = await import('#func')
await loadFunc()

const now = Date.parse('2026-11-30T16:59:59.000Z')
const makeUser = (extra = {}) => ({ jid: '100@s.whatsapp.net', limit: 25, exp: 0, premiumExpiry: 0, energy: 100, ...extra })
const makeDb = users => ({ users: new Map(users.map(user => [user.jid, user])), getUser(id) { return this.users.get(id) }, writes: 0, requestWrite() { this.writes++ } })
const message = (extra = {}) => ({ args: [], mentionedJid: [], sender: '100@s.whatsapp.net', async reply(text) { this.replies ??= []; this.replies.push(text) }, ...extra })

test('reset tepat tengah malam Jakarta, mengejar hari terlewat, dan hanya sekali sehari', () => {
   global.localTimezone = 'Asia/Jakarta'
   const user = makeUser({ limit: 7 })
   prepareUser(user, now)
   assert.equal(user.limit, 7)
   assert.equal(getNextMidnight(now), 1000)
   prepareUser(user, now + 1000)
   assert.equal(user.limit, 25)
   user.limit = 9
   prepareUser(user, now + 2000)
   assert.equal(user.limit, 9)
   prepareUser(user, now + 4 * 86400000)
   assert.equal(user.limit, 25)
   assert.equal(localDateKey(now), '2026-11-30')
   assert.equal(localDateKey(now + 1000), '2026-12-01')
})

test('perhitungan tengah malam aman terhadap DST dan zona waktu host', () => {
   try {
      global.localTimezone = 'America/New_York'
      assert.equal(getNextMidnight(Date.parse('2026-03-08T05:00:00Z')), 23 * 3600000)
      assert.equal(getNextMidnight(Date.parse('2026-11-01T04:00:00Z')), 25 * 3600000)
   } finally { global.localTimezone = 'Asia/Jakarta' }
})

test('premium mendapat persis 4x jatah level yang sama; level tumbuh linear 15% dasar', () => {
   const user = makeUser()
   assert.equal(dailyLimit(user, now), 25)
   user.exp = 100
   assert.equal(levelFromExp(user.exp), 2)
   assert.equal(dailyLimit(user, now), 28)
   user.premiumExpiry = now + 1
   assert.equal(dailyLimit(user, now), 112)
   assert.equal(dailyLimit(user, now + 1), 28)
   user.exp = 400
   assert.equal(dailyLimit(user, now + 1), 32)
})

test('EXP di balik layar membatasi spam lintas chat dan memberi bonus grup utama serta naik level', () => {
   const normal = makeUser(), main = makeUser()
   assert.equal(gainExp(normal, { now }), null)
   gainExp(normal, { now: now + 30000 })
   assert.equal(normal.exp, 10)
   gainExp(normal, { now: now + 60000 })
   assert.equal(normal.exp, 20)
   gainExp(main, { now, mainGroup: true })
   gainExp(main, { now: now + 30000, mainGroup: true })
   assert.equal(main.exp, 30)
   const user = makeUser({ exp: 90, limit: 0 })
   const reward = gainExp(user, { now })
   assert.deepEqual(reward, { previousLevel: 1, level: 2, bonus: 5, daily: 28 })
   assert.equal(user.limit, 8)
})

test('undangan dibaca sekali, berbagi request bersamaan, retry berbatas, dan tidak autojoin', async () => {
   const previous = global.botGroupUrl
   try {
      global.botGroupUrl = 'https://chat.whatsapp.com/Abc123?mode=gi_t'
      let calls = 0
      const sock = { async groupGetInviteInfo(code) { calls++; assert.equal(code, 'Abc123'); return { id: '123@g.us' } } }
      const resolve = createMainGroupResolver()
      assert.deepEqual(await Promise.all([resolve(sock, now), resolve(sock, now)]), ['123@g.us', '123@g.us'])
      assert.equal(await resolve(sock, now + 1), '123@g.us')
      assert.equal(calls, 1)
      global.botGroupUrl = ''
      assert.equal(await resolve(sock, now + 2), null)
      global.botGroupUrl = 'https://chat.whatsapp.com/Abc123'
      const retry = createMainGroupResolver()
      const original = console.error
      console.error = () => {}
      try {
         assert.equal(await retry({ async groupGetInviteInfo() { calls++; throw new Error('offline') } }, now), null)
         assert.equal(await retry(sock, now + 1), null)
         assert.equal(calls, 2)
         assert.equal(await retry(sock, now + 300000), '123@g.us')
      } finally { console.error = original }
   } finally { global.botGroupUrl = previous }
})

test('ucapan level memakai tombol interaktif dan fallback teks jika gagal', async () => {
   const m = message({ chat: 'chat' }), reward = { level: 2, bonus: 5, daily: 28 }
   let options
   await announceLevelUp(m, { sock: { async sendButton(chat, value) { options = value } }, isPrefix: '.' }, reward)
   assert.equal(options.buttons[0].id, '.profile')
   assert.equal(options.buttons[1].id, '.claim')
   await announceLevelUp(m, { sock: { async sendButton() { throw new Error('unsupported') } } }, reward)
   assert.match(m.replies[0], /level 2/)
})

test('claim sesuai premium dan level, cooldown tidak bergantung lastSeen', async () => {
   const user = makeUser({ limit: 0, premiumExpiry: Date.now() + 86400000 }), db = makeDb([user]), m = message()
   await claim.run(m, { user, db })
   assert.equal(user.limit, 20)
   await claim.run(m, { user, db })
   assert.equal(user.limit, 20)
   assert.match(m.replies.at(-1), /klaim lagi/)
   await claim.run(m, { user, db, isPartner: true })
   assert.match(m.replies.at(-1), /tidak terbatas/)
})

test('profile mengirim langsung via sendMessage dan mendukung target LID di grup', async () => {
   const user = makeUser({ lid: '777@lid', name: 'Pengguna', commandUsage: 12 })
   const db = makeDb([user])
   db.getGroup = () => ({ participants: { [user.jid]: { warningPoint: 2 } } })
   const m = message({
      isGroup: true,
      chat: 'group@g.us',
      mentionedJid: ['777@lid']
   })
   let sent
   await profile.run(m, {
      sock: {
         user: {},
         async sendMessage(chat, content, options) { sent = { chat, content, options } }
      },
      db,
      setting: { partner: [] }
   })
   assert.equal(sent.chat, m.chat)
   assert.equal(sent.options.quoted, m)
   const normalized = sent.content.text.normalize('NFKC')
   assert.match(normalized, /INFO PENGGUNA/)
   assert.match(normalized, /STATISTIK PENGGUNA/)
   assert.match(sent.content.text, /Peringatan.*2 poin/)
})

test('transfer menolak input buruk, diri sendiri lewat LID, saldo kurang dan tidak menggandakan saldo', async () => {
   const user = makeUser({ limit: 10, lid: '777@lid' }), target = makeUser({ jid: '200@s.whatsapp.net', limit: 0 })
   const db = makeDb([user, target])
   const ctx = args => ({ db, user, args, isPrefix: '.' })
   const m = message({ args: ['200', '7'] })
   await Promise.all([transfer.run(m, ctx(m.args)), transfer.run(m, ctx(m.args))])
   assert.equal(user.limit, 3)
   assert.equal(target.limit, 7)
   for (const amount of ['-1', '0', 'NaN', '1.5', '999999999999999999999']) {
      const bad = message({ args: ['200', amount] })
      await transfer.run(bad, ctx(bad.args))
   }
   const self = message({ quoted: { sender: '777@lid' }, args: ['1'] })
   await transfer.run(self, ctx(self.args))
   assert.equal(user.limit, 3)
   assert.equal(target.limit, 7)
   assert.match(self.replies[0], /diri sendiri/)
})

test('command owner mengatur saldo, alias partner tetap ada dan batas angka divalidasi', async () => {
   const user = makeUser(), db = makeDb([user]), m = message({ quoted: { sender: user.jid }, args: ['12345'] })
   assert.equal(ownerLimit.owner, true)
   assert.deepEqual(partnerLimit.command, ['+limit', '-limit'])
   assert.equal(partnerLimit.partner, true)
   await ownerLimit.run(m, { db, args: m.args, command: 'setlimit', isPrefix: '.' })
   assert.equal(user.limit, 12345)
   await ownerLimit.run(m, { db, args: ['5'], command: 'addlimit' })
   assert.equal(user.limit, 12350)
   await ownerLimit.run(m, { db, args: ['20000'], command: 'dellimit' })
   assert.equal(user.limit, 0)
   await partnerLimit.run(m, { db, args: ['2'], command: '+limit' })
   assert.equal(user.limit, 2)
})

test('biaya kategori mempertahankan metadata eksplisit dan owner hanya cocok identitas persis', () => {
   for (const category of ['download', 'maker', 'explore', 'ai']) assert.equal(featureLimitCost({ category }), 1)
   assert.equal(featureLimitCost({ category: 'maker', limit: false }), 0)
   assert.equal(featureLimitCost({ limit: 3 }), 3)
   const sock = { user: { decodedId: 'bot@s.whatsapp.net' } }, setting = { partner: [] }
   assert.equal(isUnlimitedUser(makeUser({ jid: `${global.ownerNumber}@s.whatsapp.net` }), sock, setting), true)
   assert.equal(isUnlimitedUser(makeUser({ jid: `${global.ownerNumber}123@s.whatsapp.net` }), sock, setting), false)
})

test('aktivasi premium memberi selisih jatah 4x sekali, expiry tidak mengisi ulang saldo habis', async () => {
   const user = makeUser({ limit: 10 }), db = makeDb([user]), m = message({ quoted: { sender: user.jid }, args: ['1'] })
   const ctx = { db, sock: { user: { decodedId: 'bot@s.whatsapp.net' } }, setting: { partner: [] }, command: '+premium' }
   await premium.run(m, ctx)
   assert.equal(user.limit, 85)
   await premium.run(m, ctx)
   assert.equal(user.limit, 85)
   user.premiumExpiry = Date.now() - 1
   user.limit = 0
   db.groups = new Map()
   const scheduler = Scheduler({ db, notify: async () => {}, expire: async () => {} })
   try { await scheduler.tick(); assert.equal(user.limit, 0); assert.equal(user.premiumExpiry, 0) }
   finally { await scheduler.stop() }
})

test('listener menerapkan reset, biaya kategori, izin owner, bonus grup dan persistensi EXP', async t => {
   const { mkdtemp, rm } = await import('node:fs/promises')
   const { tmpdir } = await import('node:os')
   const { join } = await import('node:path')
   const { Database, Store } = await import('../lib/database.js')
   const { default: Listener } = await import('../lib/listener.js')
   const { CommandIndex } = await import('../lib/plugins.js')
   const { Func } = await import('#func')
   const directory = await mkdtemp(join(tmpdir(), 'roccky-progression-'))
   const db = Database(join(directory, 'db.json')), store = Store(join(directory, 'store.json'))
   await db.readFromFile()
   await store.readFromFile()
   Object.assign(db.getSetting(), { groupOnly: false, readMessage: false, typingPresence: false, commandSuggestions: false })
   const sender = '628111111111@s.whatsapp.net', groupSender = '628222222222@s.whatsapp.net'
   const sent = [], executed = []
   let inviteCalls = 0
   const listener = Listener(db, store)
   listener.bind({
      user: { decodedId: '628000000000@s.whatsapp.net', decodedLid: '999@lid' },
      async sendMessage(...args) { sent.push(args); return {} },
      async groupMetadata(id) { return { id, subject: 'Utama', participants: [] } },
      async groupGetInviteInfo() { inviteCalls++; return { id: '123@g.us' } }
   })
   CommandIndex.set('progression-maker-test', { category: 'maker', run(m) { executed.push(m.sender) } })
   CommandIndex.set('progression-owner-test', { owner: true, run(m) { executed.push(m.sender) } })
   const oldUrl = global.botGroupUrl, logger = Func.messageLogger
   global.botGroupUrl = 'https://chat.whatsapp.com/Abc123'
   Func.messageLogger = () => {}
   t.after(async () => {
      global.botGroupUrl = oldUrl
      Func.messageLogger = logger
      CommandIndex.delete('progression-maker-test')
      CommandIndex.delete('progression-owner-test')
      await listener.unbind()
      await db.close()
      await store.close()
      await rm(directory, { recursive: true, force: true })
   })
   const send = (id, chat, text, participant) => listener.message({
      key: { id, fromMe: false, remoteJid: chat, ...(participant ? { participant } : {}) },
      messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text }
   })
   db.updateUser(sender, makeUser({ jid: sender, limit: 0, limitResetDate: localDateKey(Date.now() - 86400000), historyChat: [], afkContext: {}, commandUsage: 0 }))
   await send('charged', sender, '.progression-maker-test')
   assert.equal(db.getUser(sender).limit, 24)
   assert.equal(db.getUser(sender).exp, 10)
   await send('denied', sender, '.progression-owner-test')
   assert.equal(executed.length, 1)
   assert.match(sent.at(-1)[1].text, /owner/)
   await send('owner-free', `${global.ownerNumber}@s.whatsapp.net`, '.progression-maker-test')
   assert.equal(db.getUser(`${global.ownerNumber}@s.whatsapp.net`).limit, 25)
   await send('group-exp', '123@g.us', 'Halo teman-teman', groupSender)
   assert.equal(db.getUser(groupSender).exp, 15)
   await send('group-spam', '123@g.us', 'Halo lagi', groupSender)
   assert.equal(db.getUser(groupSender).exp, 15)
   assert.equal(inviteCalls, 1)
   // Reaksi tidak menjadi sumber EXP meskipun cooldown telah berlalu.
   db.getUser(groupSender).lastExpAt = 0
   await listener.message({ key: { id: 'reaction', fromMe: false, remoteJid: '123@g.us', participant: groupSender }, messageTimestamp: Math.floor(Date.now() / 1000), message: { reactionMessage: { text: '👍', key: { id: 'group-exp' } } } })
   assert.equal(db.getUser(groupSender).exp, 15)
   await db.flushNow()
   const restored = Database(join(directory, 'db.json'))
   try {
      await restored.readFromFile()
      assert.equal(restored.getUser(groupSender).exp, 15)
      assert.equal(restored.getUser(sender).limitResetDate, localDateKey())
   } finally { await restored.close() }
})
