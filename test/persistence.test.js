import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import '../config.js'
import { Store } from '../lib/database.js'
import { createFlushController, encode, decode } from '../lib/persistence.js'
import { LocalDatabase } from '../lib/snapshot-file.js'
import { createTaskQueue } from '../lib/runtime.js'
import { registerPresenceEvent } from '../lib/event.js'
import AntiSpam from '../lib/components/anti-spam.js'

const temporary = async t => {
   const directory = await mkdtemp(join(tmpdir(), 'roccky-persistence-'))
   t.after(() => rm(directory, { recursive: true, force: true }))
   return directory
}
const configure = (t, values) => {
   const previous = Object.fromEntries(Object.keys(values).map(key => [key, global[key]]))
   Object.assign(global, values)
   t.after(() => Object.assign(global, previous))
}
const countMessages = store => Object.values(store.messages).reduce((total, chat) => total + chat.size, 0)

test('store enforces global/per-chat/contact caps during insertion, replacement and reload', async t => {
   configure(t, { storeMaxTotalMessages: 3, storeMaxMessagesPerChat: 2, storeMaxContacts: 2 })
   const directory = await temporary(t), file = join(directory, 'store.json')
   const store = Store(file)
   t.after(() => store.close())
   for (const [chat, id] of [['a', '1'], ['a', '2'], ['b', '3'], ['b', '4']])
      store.setMessage({ chat, id, message: { conversation: id } })
   assert.equal(countMessages(store), 3)
   assert.equal(store.hasMessage({ chat: 'a', id: '1' }), false)
   assert.equal(store.hasMessage({ chat: 'a', id: '2' }), true)
   store.setMessage({ chat: 'a', id: '2', message: { conversation: 'updated' } })
   store.setMessage({ chat: 'c', id: '5' })
   assert.equal(countMessages(store), 3)
   assert.equal(store.hasMessage({ chat: 'b', id: '3' }), false)
   assert.equal(store.getMessage({ chat: 'a', id: '2' }).message.conversation, 'updated')
   store.deleteMessage({ chat: 'c', id: '5' })
   assert.equal(Object.hasOwn(store.messages, 'c'), false)
   store.setMessage({ chat: 'a', id: '6' })
   store.setMessage({ chat: 'a', id: '7' })
   assert.equal(store.messages.a.size, 2)
   assert.equal(store.hasMessage({ chat: 'a', id: '2' }), false)
   assert.equal(store.contacts.set('one', {}).set('two', {}).set('three', {}), store.contacts)
   assert.deepEqual([...store.contacts.keys()], ['two', 'three'])
   await store.flush()
   const restored = Store(file)
   t.after(() => restored.close())
   const messages = restored.messages, contacts = restored.contacts
   await restored.readFromFile()
   assert.equal(restored.messages, messages)
   assert.equal(restored.contacts, contacts)
   assert.equal(countMessages(restored), 3)
   // Imported snapshots also obey caps without waiting for maintenance.
   Object.assign(global, { storeMaxTotalMessages: 1, storeMaxContacts: 1 })
   await restored.readFromFile()
   assert.equal(countMessages(restored), 1)
   assert.equal(restored.contacts.size, 1)
   restored.setMessage({ chat: 'new', id: 'last' })
   assert.equal(countMessages(restored), 1)
})

test('store pruning/deletion releases eviction references and retains full live media', async t => {
   configure(t, { storeMaxTotalMessages: 2, storeMessageRetention: 1000 })
   const store = Store(join(await temporary(t), 'store.json'))
   t.after(() => store.close())
   const media = { imageMessage: { mediaKey: Buffer.from('secret'), jpegThumbnail: Buffer.alloc(64) } }
   store.setMessage({ chat: 'a', id: 'old', _ts: Date.now() - 2000, message: media })
   store.setMessage({ chat: 'b', id: 'live', message: media })
   assert.equal(store.prune(), true)
   assert.equal(countMessages(store), 1)
   assert.equal(store.getMessage({ chat: 'b', id: 'live' }).message, media)
   store.deleteMessage({ chat: 'b', id: 'live' })
   store.setMessage({ chat: 'c', id: 'next' })
   store.setMessage({ chat: 'd', id: 'next' })
   assert.equal(countMessages(store), 2)
   // Invalid imports must not clear a working live store.
   const bad = join(await temporary(t), 'bad.json')
   await writeFile(bad, '{"messages":{"bad":null}}')
   await assert.rejects(store.readFromFile(bad), TypeError)
   assert.equal(countMessages(store), 2)
})

test('flush coalesces concurrent writes and defers active-write mutations until the next batch', async () => {
   let calls = 0, release
   const controller = createFlushController(async () => {
      calls++
      if (calls === 1) await new Promise(resolve => { release = resolve })
   })
   await controller.flush()
   assert.equal(calls, 0)
   for (let i = 0; i < 1000; i++) controller.requestWrite()
   const active = controller.flush()
   assert.equal(controller.flush(), active)
   controller.requestWrite()
   release()
   await active
   assert.equal(calls, 1)
   assert.equal(controller.isDirty(), true)
   await controller.close()
   assert.equal(calls, 2)
   assert.equal(controller.isDirty(), false)
})

test('close drains active-write mutations and failed snapshots remain dirty for retry', async () => {
   let calls = 0, release
   const controller = createFlushController(async () => {
      if (++calls === 1) await new Promise(resolve => { release = resolve })
   })
   controller.requestWrite()
   const active = controller.flush()
   const closing = controller.close()
   controller.requestWrite()
   release()
   await Promise.all([active, closing])
   assert.equal(calls, 2)
   assert.equal(controller.isDirty(), false)
   let fail = true
   const retry = createFlushController(async () => { if (fail) throw new Error('disk unavailable') })
   retry.requestWrite()
   await assert.rejects(retry.flush(), /disk unavailable/)
   assert.equal(retry.isDirty(), true)
   fail = false
   await retry.close()
   assert.equal(retry.isDirty(), false)
})

test('forced flush during an active snapshot persists the requested revision before returning', async () => {
   let value = 1, stored, release
   const controller = createFlushController(async () => {
      const snapshot = value
      if (snapshot === 1) await new Promise(resolve => { release = resolve })
      stored = snapshot
   })
   controller.requestWrite()
   const active = controller.flush()
   value = 2
   const forced = controller.flushNowGuarded()
   release()
   await Promise.all([active, forced])
   assert.equal(stored, 2)
   assert.equal(controller.isDirty(), false)
   await controller.close()
})

test('binary snapshot decoding preserves types, offsets, repeated references and cycle rejection', () => {
   const buffer = Buffer.from([1, 2, 3, 4, 5, 6])
   const source = { buffer, bigint: 123n, arrayBuffer: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + 6),
      view: new DataView(Uint8Array.from([9, 8, 7, 6]).buffer, 1, 2),
      typed: new Uint16Array([2, 500, 1000]).subarray(1), shared: { value: 1 } }
   source.sharedAgain = source.shared
   assert.deepEqual(decode(encode(source)), source)
   for (const Type of [Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]) {
      const value = new Type([Type.name.startsWith('Big') ? 7n : 7])
      assert.deepEqual(decode(encode(value)), value)
   }
   const cyclic = {}; cyclic.self = cyclic
   assert.throws(() => encode(cyclic), /Circular/)
   assert.deepEqual(decode('{"__type":"PluginValue","data":"untouched"}'), { __type: 'PluginValue', data: 'untouched' })
})

test('pending cloud markers preserve newest local data until confirmed upload', async t => {
   const directory = await temporary(t), file = join(directory, 'database.json')
   let uploads = [], fail = true
   const cloud = { configured: true, connected: false,
      async readMeta() { return null },
      async write(key, content) { if (fail) throw new Error('offline'); uploads.push([key, decode(content)]); return true } }
   const local = LocalDatabase(file, { cloud })
   await local.write({ value: 1 })
   assert.equal(await readFile(`${file}.pending`, 'utf8'), 'pending\n')
   assert.deepEqual(await local.read(), { value: 1 })
   cloud.connected = true
   const previous = console.error; console.error = () => {}
   try { assert.equal(await local.sync(), false) } finally { console.error = previous }
   assert.ok((await readdir(directory)).includes('database.json.pending'))
   fail = false
   assert.equal(await local.sync(), true)
   assert.deepEqual(uploads, [['database', { value: 1 }]])
   assert.deepEqual((await readdir(directory)).sort(), ['database.json', 'database.json.rev'])
   await local.close()
})

test('presence batches only AFK-relevant updates into one queued task', async () => {
   const ev = new EventEmitter(), queue = createTaskQueue(), seen = []
   let queued = 0
   const off = registerPresenceEvent({ ev }, {
      queue: { add(...args) { queued++; return queue.add(...args) } },
      listener: { async presence({ presence, presences }) { seen.push([presence, presences[presence].lastKnownPresence]) } }
   })
   ev.emit('presence.update', { id: 'group', presences: { a: { lastKnownPresence: 'available' },
      b: { lastKnownPresence: 'composing' }, c: { lastKnownPresence: 'recording' } } })
   await new Promise(resolve => setImmediate(resolve))
   await queue.onIdle()
   assert.equal(queued, 1)
   assert.deepEqual(seen, [['b', 'composing'], ['c', 'recording']])
   off(); await queue.close()
})

test('anti-spam preserves its four-message window and expires inactive users', t => {
   let now = 10000
   t.mock.method(Date, 'now', () => now)
   const detect = AntiSpam()
   for (let i = 0; i < 4; i++) assert.equal(detect('one'), false)
   assert.equal(detect('one'), true)
   assert.equal(detect('two'), false)
   now += 3000
   assert.equal(detect('one'), false)
})
