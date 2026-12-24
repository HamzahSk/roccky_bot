import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import '../config.js'
import { ConnectionManager } from '../lib/connection-manager.js'
import { createTaskQueue, errorCode, withTimeout } from '../lib/runtime.js'
import { ModuleCache, pluginLifecycle } from '../lib/plugins.js'
import { findMetadataParticipant, isHandlerDisabled, isMetadataStale, runPlugin } from '../lib/listener.js'
import { atomicWrite, decode, encode } from '../lib/persistence.js'
import { LocalDatabase } from '../lib/snapshot-file.js'
import { acquireInstanceLock } from '../lib/instance-lock.js'
import { assertAllowedFilePath } from '../lib/file-guard.js'
import { applySchema } from '../lib/functions/common.js'
import { parseCommand, StickerCommand } from '../lib/serialize.js'
import { registerConnectionEvent, registerGroupEvent } from '../lib/event.js'
import autoDownload, { detectAutoDownloadPlatform } from '../plugins/download/_auto-download.js'
import antiLink, { handleWarning } from '../plugins/group/_anti-link.js'
import manageGroup from '../plugins/partner/manage-group.js'
import broadcast from '../plugins/owner/broadcast.js'
import testPlugin from '../plugins/other/test.js'

const { default: loadFunc } = await import('#func')
await loadFunc()

const temporary = async t => {
   const directory = await mkdtemp(join(tmpdir(), 'roccky-resilience-'))
   t.after(() => rm(directory, { recursive: true, force: true }))
   return directory
}
const silence = async run => {
   const previous = console.error
   console.error = () => {}
   try { return await run() } finally { console.error = previous }
}

test('dispose failure or hang still reaches reconnect and terminal handling', async () => {
   for (const dispose of [
      async () => { throw new Error('dispose failed') },
      () => new Promise(() => {})
   ]) {
      const scheduled = []
      const manager = new ConnectionManager({
         create: async () => ({ id: 'sock' }),
         dispose,
         disposeTimeoutMs: 20,
         setTimer: (fn, ms) => { scheduled.push(ms); return { unref() {} } },
         clearTimer: () => {}
      })
      const sock = await manager.start()
      await silence(() => manager.disconnected(sock, 515))
      assert.equal(scheduled.length, 1)
   }
   let terminal = 0
   const manager = new ConnectionManager({
      create: async () => ({ id: 'sock' }),
      dispose: async () => { throw new Error('dispose failed') },
      onTerminal: async () => { terminal++ },
      setTimer: () => ({ unref() {} }),
      clearTimer: () => {}
   })
   const sock = await manager.start()
   await silence(() => manager.disconnected(sock, 401))
   assert.equal(terminal, 1)
})

test('queue close rejects dropped tasks and hung tasks time out', async () => {
   const queue = createTaskQueue({ concurrency: 1, taskTimeoutMs: 20 })
   await assert.rejects(queue.add('a', () => new Promise(() => {})), { code: 'OPERATION_TIMEOUT' })
   const blocking = queue.add('b', () => new Promise(resolve => setTimeout(resolve, 10)))
   const dropped = queue.add('c', async () => 'never')
   const closing = queue.close()
   await assert.rejects(dropped, { code: 'QUEUE_CLOSED' })
   await blocking
   await closing
   await assert.rejects(withTimeout(() => new Promise(() => {}), 10, 'X'), { code: 'OPERATION_TIMEOUT' })
})

test('plugin lifecycle hooks are isolated and time-bounded', async t => {
   const previous = global.lifecycleTimeoutMs
   global.lifecycleTimeoutMs = 20
   t.after(() => { global.lifecycleTimeoutMs = previous })
   let ran = 0
   ModuleCache.set('__resilience-test__', [
      { async run() {}, onDisconnect: () => new Promise(() => {}) },
      { async run() {}, async onDisconnect() { ran++ } },
      { async run() {}, async onDisconnect() { throw new Error('hook failed') } }
   ])
   t.after(() => ModuleCache.delete('__resilience-test__'))
   const results = await silence(() => pluginLifecycle('onDisconnect', {}))
   assert.equal(ran, 1)
   assert.equal(results.filter(result => result.status === 'rejected').length, 2)
})

test('runPlugin reports failure on timeout so callers can refund', async t => {
   const previous = global.pluginTimeoutMs
   global.pluginTimeoutMs = 20
   t.after(() => { global.pluginTimeoutMs = previous })
   const sent = []
   const ok = await silence(() => runPlugin(
      { run: () => new Promise(() => {}) },
      { chat: 'chat' },
      { command: 'hang', sock: { async sendText(chat, text) { sent.push(text) } }, db: { requestWrite() {} } }
   ))
   assert.equal(ok, false)
   assert.equal(sent.length, 1)
})

test('metadata staleness, handler disable, and participant identity matching', () => {
   assert.equal(isMetadataStale(0, 1000, 500), true)
   assert.equal(isMetadataStale(900, 1000, 500), false)
   assert.equal(isMetadataStale(400, 1000, 500), true)
   const plugin = { command: ['menu'], hidden: ['help'] }
   assert.equal(isHandlerDisabled({ disabledCommand: ['menu'] }, plugin, 'help'), true)
   assert.equal(isHandlerDisabled({ disabledCommand: ['help'] }, plugin, 'menu'), true)
   assert.equal(isHandlerDisabled({ disabledCommand: ['other'] }, plugin, 'menu'), false)
   assert.equal(isHandlerDisabled({ disabledCommand: 'menu' }, plugin, 'menu'), false)
   const metadata = { participants: [{ id: '111@lid', phoneNumber: '628111@s.whatsapp.net', admin: 'admin' }] }
   assert.equal(findMetadataParticipant(metadata, ['628111@s.whatsapp.net'])?.admin, 'admin')
   assert.equal(findMetadataParticipant(metadata, ['111@lid'])?.admin, 'admin')
   assert.equal(findMetadataParticipant(metadata, ['999@lid']), undefined)
})

test('auto-download detects platform by hostname and refunds failures', async () => {
   assert.equal(detectAutoDownloadPlatform('https://www.tiktok.com/@a/video/1'), 'social')
   assert.equal(detectAutoDownloadPlatform('https://evil.example/?next=tiktok.com'), null)
   assert.equal(detectAutoDownloadPlatform('https://tiktok.com.evil.example/1'), null)
   assert.equal(detectAutoDownloadPlatform('https://drive.google.com/file/d/1'), 'google-drive')
   assert.equal(detectAutoDownloadPlatform('https://example.com/capcut.com'), null)

   const makeMessage = () => ({
      chat: 'chat', replies: [],
      async react() {},
      async reply(text) { this.replies.push(text) }
   })
   // Unknown platform: no charge, no reply.
   const user = { limit: 3 }
   const unknown = makeMessage()
   await autoDownload.run(unknown, {
      sock: {}, user, setting: { autoDownload: true, prefixes: ['.'] },
      isPartner: false, isPremium: true, body: 'https://example.com/video', Func: {}, Scrap: {}
   })
   assert.equal(user.limit, 3)
   assert.equal(unknown.replies.length, 0)
   // Supported platform but provider failure: charged then refunded.
   const failed = makeMessage()
   await silence(() => autoDownload.run(failed, {
      sock: {}, user, setting: { autoDownload: true, prefixes: ['.'] },
      isPartner: false, isPremium: true, body: 'https://www.tiktok.com/@a/video/1',
      Func: {}, Scrap: { resolveSocialDownload: async () => { throw new Error('provider down') } }
   }))
   assert.equal(user.limit, 3)
   assert.match(failed.replies[0], /provider down/)
})

test('passive moderation warns once per message, per kind, with reset', async () => {
   const group = { antiLink: true, antiWALink: true, participants: {} }
   const deleted = [], removed = []
   const sock = {
      async sendMessage(chat, content) { deleted.push(content) },
      async groupParticipantsUpdate(chat, jids, action) { removed.push([jids, action]) }
   }
   const makeMessage = () => ({
      chat: 'group@g.us', sender: '628111@s.whatsapp.net', id: 'm1', replies: [],
      async reply(text) { this.replies.push(text) }
   })
   const m = makeMessage()
   await antiLink.run(m, { sock, group, isPartner: false, isAdmin: false, body: 'join https://chat.whatsapp.com/abc' })
   assert.equal(deleted.length, 1)
   assert.equal(group.participants[m.sender].warnings.link, 1)
   assert.equal(group.participants[m.sender].warningPoint, 1)
   // Same message through another passive plugin: no second warning.
   assert.equal(await handleWarning(m, { sock, group, kind: 'spam', max: 3, note: 'spam' }), false)
   assert.equal(deleted.length, 1)
   // Missing participant record is created instead of crashing; reaching
   // the kind max kicks and resets that kind.
   const other = { ...makeMessage(), sender: '628222@s.whatsapp.net' }
   for (let i = 0; i < 3; i++) {
      const message = { ...other, replies: [] }
      await handleWarning(message, { sock, group, kind: 'spam', max: 3, note: 'spam' })
   }
   assert.equal(group.participants[other.sender].warnings.spam, 0)
   assert.equal(group.participants[other.sender].warningPoint, 0)
   assert.deepEqual(removed, [[[other.sender], 'remove']])
})

test('file guard confines local paths to media/temp and resolves symlinks', async t => {
   await mkdir(join(process.cwd(), global.temporaryFolder || 'temp'), { recursive: true })
   const directory = await mkdtemp(join(process.cwd(), global.temporaryFolder || 'temp', 'roccky-guard-'))
   t.after(() => rm(directory, { recursive: true, force: true }))
   const inside = join(directory, 'image.jpg')
   await writeFile(inside, 'x')
   assert.equal(await assertAllowedFilePath(inside), inside)
   await assert.rejects(assertAllowedFilePath(join(process.cwd(), 'package.json')), { code: 'FILE_PATH_NOT_ALLOWED' })
   const link = join(directory, 'link.json')
   await symlink(join(process.cwd(), 'package.json'), link)
   await assert.rejects(assertAllowedFilePath(link), { code: 'FILE_PATH_NOT_ALLOWED' })
})

test('atomicWrite is concurrency-safe and encoding escapes lookalike data', async t => {
   const directory = await temporary(t)
   const file = join(directory, 'data.json')
   await Promise.all(Array.from({ length: 8 }, (_, index) => atomicWrite(file, JSON.stringify({ index }))))
   const value = JSON.parse(await readFile(file, 'utf8'))
   assert.ok(Number.isInteger(value.index))
   assert.deepEqual(await readdir(directory), ['data.json'])
   const lookalike = { __type: 'Buffer', data: 'aGVsbG8=' }
   assert.deepEqual(decode(encode(lookalike)), lookalike)
   assert.deepEqual(decode(encode({ buffer: Buffer.from('hi') })), { buffer: Buffer.from('hi') })
})

test('snapshot quarantine, cloud adoption, and revision conflict', async t => {
   const directory = await temporary(t)
   const file = join(directory, 'database.json')
   await writeFile(file, '{corrupt')
   const cloud = {
      configured: true, connected: true,
      async readMeta() { return { json: encode({ fromCloud: true }), revision: 5, updatedAt: 1 } },
      async write() { return true }
   }
   const local = LocalDatabase(file, { cloud })
   assert.deepEqual(await silence(() => local.read()), { fromCloud: true })
   const names = await readdir(directory)
   assert.ok(names.some(name => name.startsWith('database.json.corrupt-')))
   await local.close()

   // Corrupt cloud copy must not destroy a valid local snapshot.
   const file2 = join(directory, 'store.json')
   await writeFile(file2, encode({ local: true }))
   const cloud2 = {
      configured: true, connected: true,
      async readMeta() { return { json: '{corrupt', revision: 9, updatedAt: 1 } },
      async write() { return true }
   }
   const local2 = LocalDatabase(file2, { cloud: cloud2 })
   assert.deepEqual(await silence(() => local2.read()), { local: true })
   await local2.close()

   // A newer cloud revision blocks sync overwrite.
   const file3 = join(directory, 'conflict.json')
   const cloud3 = {
      configured: true, connected: false,
      async readMeta() { return { json: encode({ newer: true }), revision: 99, updatedAt: 1 } },
      async write() { throw new Error('must not overwrite') }
   }
   const local3 = LocalDatabase(file3, { cloud: cloud3 })
   await local3.write({ older: true })
   cloud3.connected = true
   assert.equal(await silence(() => local3.sync()), false)
   await local3.close()
})

test('instance lock refuses a live twin and reclaims a stale lock', async t => {
   const directory = await temporary(t)
   const file = join(directory, '.roccky.lock')
   const lock = await acquireInstanceLock(file)
   await assert.rejects(acquireInstanceLock(file, { pid: process.pid + 1, isAlive: () => true }), { code: 'ERR_INSTANCE_LOCKED' })
   await lock.release()
   await writeFile(file, '999999\n')
   const reclaimed = await acquireInstanceLock(file, { isAlive: () => false })
   await reclaimed.release()
   assert.deepEqual(await readdir(directory), [])
})

test('sticker command sets prefix flag and parseCommand tolerates missing setting', () => {
   const hash = Buffer.from('hash')
   const m = { type: 'stickerMessage', msg: { fileSha256: hash } }
   StickerCommand(m, { [hash.toString('base64')]: { body: '.menu', prefix: '.', command: 'menu', text: '', args: [] } })
   assert.equal(m.command, 'menu')
   assert.equal(m.isHasPrefix, true)
   assert.equal(parseCommand('.menu').command, 'menu')
})

test('schema normalization rejects mistyped membership lists', () => {
   const setting = applySchema({ partner: '628111', disabledCommand: 'menu', prefixes: ['.'] },
      { partner: [], disabledCommand: [], prefixes: ['.'] })
   assert.deepEqual(setting.partner, [])
   assert.deepEqual(setting.disabledCommand, [])
   assert.deepEqual(setting.prefixes, ['.'])
})

test('partner manage-group opens the target group and validates rent days', async () => {
   const group = { id: '120363000000000000@g.us', name: 'Grup', rentExpiry: Date.now() - 1000 }
   const calls = []
   const sock = {
      user: { decodedLid: 'bot@lid' },
      async groupSettingUpdate(id, setting) { calls.push([id, setting]) },
      async sendText() {}
   }
   const makeContext = args => ({
      sock,
      db: { getGroup: () => group },
      store: { getGroup: () => ({ participants: [{ id: 'bot@lid', admin: 'admin' }] }) },
      isPrefix: '.', command: 'groups', args
   })
   const makeMessage = () => ({
      chat: '628111@s.whatsapp.net', replies: [],
      quoted: { text: "You can choose group to manage the group's settings\n*ID*: 120363000000000000@g.us" },
      async reply(text) { this.replies.push(text) }
   })
   await manageGroup.run(makeMessage(), makeContext(['1', 'open']))
   assert.deepEqual(calls, [[group.id, 'not_announcement']])
   const invalid = makeMessage()
   await manageGroup.run(invalid, makeContext(['1', '-5d']))
   assert.match(invalid.replies[0], /Rent duration/)
   const before = Date.now()
   await manageGroup.run(makeMessage(), makeContext(['1', '30d']))
   assert.ok(group.rentExpiry >= before + 29 * 86400000)
})

test('broadcast continues past a failing recipient', async () => {
   const sent = []
   const sock = {
      user: { decodedId: 'bot@s.whatsapp.net' },
      async sendText(id) {
         if (id === 'bad@s.whatsapp.net') throw new Error('blocked')
         sent.push(id)
      }
   }
   const m = {
      chat: 'owner@s.whatsapp.net', replies: [],
      async react() {},
      async reply(text) { this.replies.push(text) }
   }
   await silence(() => broadcast.run(m, {
      db: { users: new Map([['bad@s.whatsapp.net', {}], ['good@s.whatsapp.net', {}]]) },
      store: { groupMetadata: new Map() },
      setting: { broadcastCooldown: 1000 },
      sock, command: 'broadcast', isPrefix: '.', text: 'halo'
   }))
   assert.deepEqual(sent, ['good@s.whatsapp.net'])
   assert.match(m.replies[0], /sent to 1 chats, failed for 1/)
})

test('host info commands are owner-only while ping stays public', () => {
   const byCommand = new Map(testPlugin.flatMap(handler => handler.command.map(command => [command, handler])))
   for (const command of ['disk', 'ram', 'server', 'statistic']) assert.equal(byCommand.get(command).owner, true)
   for (const command of ['ping', 'run']) assert.notEqual(byCommand.get(command).owner, true)
})

test('pairing failure resets for a later retry after cooldown', async t => {
   const previous = { pairingCode: global.pairingCode, botNumber: global.botNumber, isTTY: process.stdout.isTTY }
   global.pairingCode = true
   global.botNumber = '628123456789'
   process.stdout.isTTY = true
   t.after(() => {
      global.pairingCode = previous.pairingCode
      global.botNumber = previous.botNumber
      process.stdout.isTTY = previous.isTTY
   })
   let attempts = 0, now = Date.now()
   t.mock.method(Date, 'now', () => now)
   const ev = new EventEmitter()
   const sock = {
      ev, authState: { creds: { registered: false } }, user: { id: 'bot@s.whatsapp.net' },
      async requestPairingCode() { attempts++; throw new Error('pairing failed') }
   }
   const off = registerConnectionEvent(sock, { connectionManager: { opened() {}, async disconnected() {} }, sholatReminder: { start() {} } })
   t.after(off)
   await silence(async () => {
      ev.emit('connection.update', { qr: 'one' })
      await new Promise(resolve => setImmediate(resolve))
      ev.emit('connection.update', { qr: 'two' })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(attempts, 1)
      now += 31000
      ev.emit('connection.update', { qr: 'three' })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(attempts, 2)
   })
})

test('participant events inside the stabilization window are delayed, not dropped', async t => {
   const previous = global._connectedAt
   global._connectedAt = Date.now() - 14900
   t.after(() => { global._connectedAt = previous })
   const ev = new EventEmitter()
   const seen = []
   const queue = createTaskQueue()
   const off = registerGroupEvent(
      { ev, user: { id: 'bot@s.whatsapp.net', lid: 'bot@lid' } },
      {
         db: { getSetting: () => ({}), getGroup: () => null },
         store: { hasGroup: () => false, getGroup: () => null, setGroup() {} },
         listener: { async participant(event) { seen.push(event.action) } },
         groupCache: { del() {} },
         queue
      }
   )
   t.after(async () => { off(); await queue.close() })
   ev.emit('group-participants.update', { id: 'group@g.us', participants: [{ id: '628111@s.whatsapp.net' }], action: 'promote' })
   await new Promise(resolve => setTimeout(resolve, 300))
   await queue.onIdle()
   assert.deepEqual(seen, ['promote'])
})

test('errorCode menyertakan lokasi file:baris tanpa membocorkan pesan error', () => {
   // Bentuk error transpiler Bun (BuildMessage) yang muncul di panel.
   const build = new Error('Cannot assign to const https://example.com/?token=rahasia')
   build.name = 'BuildMessage'
   build.position = { file: `${process.cwd()}/lib/scrapers/iloveimg.js`, line: 467, column: 4, lineText: 'text = ...' }
   assert.equal(errorCode(build), 'BuildMessage at lib/scrapers/iloveimg.js:467:4')

   // Error runtime biasa: lokasi dari frame stack pertama.
   const runtime = new TypeError('payload rahasia')
   runtime.stack = `TypeError: payload rahasia\n    at run (${process.cwd()}/plugins/tools/x.js:12:9)`
   assert.equal(errorCode(runtime), 'TypeError at plugins/tools/x.js:12:9')

   // Path di luar cwd tidak membocorkan struktur direktori host.
   const outside = new Error('x')
   outside.position = { file: '/home/paneluser/secret-dir/lib/a.js', line: 3, column: 1 }
   assert.equal(errorCode(outside), 'Error at lib/a.js:3:1')

   // Tanpa lokasi yang valid, format lama dipertahankan.
   const plain = new Error('x'); plain.code = 'ECONNRESET'; plain.stack = 'Error: x'
   assert.equal(errorCode(plain), 'Error (ECONNRESET)')
})
