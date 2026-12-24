import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import '../config.js'

const { default: loadFunc, Func } = await import('#func')
const { default: loadScrap, Scrap } = await import('#scrap')
await loadFunc()
await loadScrap()
const registry = await import('../lib/plugins.js')
const { default: Listener, permissionError, runPlugin } = await import('../lib/listener.js')
const { Database, Store } = await import('../lib/database.js')
const { SCHEMA } = await import('../lib/constants.js')
const { registerMessageEvent } = await import('../lib/event.js')
const { createTaskQueue } = await import('../lib/runtime.js')
const { Serialize, parseCommand, extractMessageBody } = await import('../lib/serialize.js')

const temporary = async t => {
   const path = await mkdtemp(join(tmpdir(), 'roccky-test-'))
   t.after(() => rm(path, { recursive: true, force: true }))
   return path
}

test('all production plugins load with intact aliases, events, and provider namespaces', async () => {
   const result = await registry.scanDirectory('plugins', { hotReload: false })
   assert.equal(result.failed, 0)
   assert.ok(result.loaded > 100)
   for (const [command, plugin] of registry.CommandIndex) {
      assert.equal(typeof plugin.run, 'function', command)
      assert.ok([...Func.toArray(plugin.command), ...Func.toArray(plugin.hidden)].includes(command))
   }
   assert.equal(registry.CommandIndex.get('gp'), registry.CommandIndex.get('getplugin'))
   assert.equal(registry.CommandIndex.get('gp').owner, true)
   assert.ok(registry.EventIndex.size > 0)
   for (const name of ['applySchema', 'createSticker', 'toAudio', 'formatTime', 'parseMentions', 'sendAI']) assert.equal(typeof Func[name], 'function', name)
   for (const name of ['getTikTokVideo', 'catbox', 'socialDl']) assert.equal(typeof Scrap[name], 'function', name)
   assert.equal(typeof Scrap.SfileMobi.upload, 'function')
})

test('plugin metadata rejects malformed commands and unsafe permission values', () => {
   for (const plugin of [null, { run() {}, command: '' }, { run() {}, command: ['ok', 4] }, { run() {}, hidden: 'alias' }, { run() {}, owner: 'false' }, { run() {}, limit: -1 }])
      assert.throws(() => registry.validatePlugin(plugin), TypeError)
   assert.deepEqual(registry.validatePlugin({ command: [' Ping ', 'PING'], hidden: 'P', owner: true, run() {} }).command, ['ping'])
})

test('reload failure retains working commands and array exports retain every handler', async t => {
   const directory = await temporary(t)
   const file = join(directory, 'commands.mjs')
   await writeFile(file, 'export default [{ command: "refactor-test", hidden: "refactor-alias", run() {} }, { run() {} }]')
   assert.equal(await registry.loadModule(file), true)
   const previous = registry.CommandIndex.get('refactor-test')
   assert.equal(registry.CommandIndex.get('refactor-alias'), previous)
   await writeFile(file, 'export default { command: 3, run() {} }')
   const original = console.error
   console.error = () => {}
   try { assert.equal(await registry.loadModule(file, true), false) }
   finally { console.error = original }
   assert.equal(registry.CommandIndex.get('refactor-test'), previous)
   registry.unindexModule(file)
   assert.equal(registry.CommandIndex.has('refactor-alias'), false)
})

test('command and event permissions use the same rules; handler errors persist changes', async () => {
   for (const [flag, key] of [['owner', 'isOwner'], ['partner', 'isPartner'], ['premium', 'isPremium'], ['admin', 'isAdmin'], ['botAdmin', 'isBotAdmin']]) {
      assert.ok(permissionError({ [flag]: true }, {}, { [key]: false }))
      assert.equal(permissionError({ [flag]: true }, {}, { [key]: true }), undefined)
   }
   assert.ok(permissionError({ group: true }, { isGroup: false }, {}))
   assert.ok(permissionError({ private: true }, { isPrivate: false }, {}))
   let writes = 0, replies = 0
   const original = console.error
   console.error = () => {}
   try {
      await runPlugin({ run() { throw new Error('failure') } }, { chat: 'test' }, { db: { requestWrite() { writes++ } }, sock: { async sendText() { replies++ } } })
   } finally { console.error = original }
   assert.equal(writes, 1)
   assert.equal(replies, 1)
})

test('database defaults and binary messages survive local persistence without shared record state', async t => {
   const directory = await temporary(t)
   const file = join(directory, 'database.json')
   await writeFile(file, JSON.stringify({ users: { a: { name: 'A' }, b: { name: 'B' } }, settings: { self: true } }))
   const db = Database(file)
   t.after(() => db.close())
   await db.readFromFile()
   db.getUser('a').historyChat.push('one')
   assert.deepEqual(db.getUser('b').historyChat, [])
   assert.equal(db.getSetting().self, true)
   assert.deepEqual(db.getSetting().prefixes, SCHEMA.Setting.prefixes)
   await db.flushNow()
   assert.equal(JSON.parse(await readFile(file, 'utf8')).users.a.name, 'A')
   const storeFile = join(directory, 'store.json')
   const store = Store(storeFile)
   await store.readFromFile()
   store.setMessage({ chat: 'test', id: 'one', message: { imageMessage: { mediaKey: Buffer.from('key'), jpegThumbnail: Buffer.alloc(8) } } })
   await store.close()
   const restored = Store(storeFile)
   t.after(() => restored.close())
   await restored.readFromFile()
   const message = restored.getMessage({ chat: 'test', id: 'one' })
   assert.deepEqual(message.message.imageMessage.mediaKey, Buffer.from('key'))
   assert.equal(message.message.imageMessage.jpegThumbnail, undefined)
})

test('notify events deduplicate messages and retain append messages for retry', async () => {
   const ev = new EventEmitter(), processed = new Map(), seen = [], stored = []
   const queue = createTaskQueue()
   const off = registerMessageEvent({ ev }, {
      db: {}, store: { setMessage: message => stored.push(message) },
      listener: { async message(message) { seen.push(message.key.id) } },
      processedMessages: processed, queue
   })
   const message = { key: { id: 'one', remoteJid: 'chat' }, message: { conversation: '.menu' } }
   ev.emit('messages.upsert', { messages: [message, message], type: 'notify' })
   ev.emit('messages.upsert', { messages: [{ ...message, key: { ...message.key, fromMe: true } }], type: 'append' })
   // onEvent starts handlers in a microtask before they enqueue their work.
   await new Promise(resolve => setImmediate(resolve))
   await queue.onIdle()
   assert.deepEqual(seen, ['one'])
   assert.equal(stored.length, 1)
   off()
   await queue.close()
   assert.equal(ev.listenerCount('messages.upsert'), 0)
})

test('interactive replies and command parsing preserve arguments and aliases', () => {
   assert.equal(extractMessageBody({ nativeFlowResponseMessage: { paramsJson: '{"id":".menu tools"}' } }), '.menu tools')
   const parsed = parseCommand('.GP menu.js', { prefixes: ['.'], noPrefix: false })
   assert.equal(parsed.command, 'gp')
   assert.equal(parsed.text, 'menu.js')
   assert.deepEqual(parsed.args, ['menu.js'])
   const defaults = { list: [], nested: { enabled: true } }
   const first = Func.applySchema({}, defaults), second = Func.applySchema({}, defaults)
   first.list.push(1)
   first.nested.enabled = false
   assert.deepEqual(second, defaults)
})

test('serialized quoted messages retain uncached sender identities', () => {
   const participant = '123456789@lid'
   const message = {
      key: { id: 'quote-test', remoteJid: '123456789@s.whatsapp.net' },
      message: { extendedTextMessage: { text: '.menu', contextInfo: {
         participant, stanzaId: 'quoted-id', quotedMessage: { conversation: 'quoted text' }
      } } }
   }
   const m = Serialize({ user: { decodedId: 'bot@s.whatsapp.net' } }, { contacts: new Map() }, SCHEMA.Setting, message)
   assert.equal(m.quoted.sender, participant)
   assert.equal(m.quoted.senderLid, participant)
   assert.equal(m.quoted.key.participant, participant)
   assert.equal(m.quoted.body, 'quoted text')
})

test('listener dispatches a serialized alias with the shared context and owner gate', async t => {
   const directory = await temporary(t)
   const db = Database(join(directory, 'database.json')), store = Store(join(directory, 'store.json'))
   await db.readFromFile()
   await store.readFromFile()
   Object.assign(db.getSetting(), { groupOnly: false, typingPresence: false, readMessage: false, commandSuggestions: false })
   const listener = Listener(db, store)
   const sent = []
   listener.bind({ user: { decodedId: 'bot@s.whatsapp.net', decodedLid: 'bot@lid' }, async sendMessage(...args) { sent.push(args); return {} } })
   t.after(async () => { await listener.unbind(); await db.close(); await store.close() })
   const calls = []
   const plugin = registry.validatePlugin({ command: 'context-test', hidden: 'context-alias', owner: true, run(m, ctx) { calls.push({ m, ctx }) } })
   registry.indexModule(plugin)
   t.after(() => { registry.CommandIndex.delete('context-test'); registry.CommandIndex.delete('context-alias') })
   const message = (id, fromMe) => ({
      key: { id, fromMe, remoteJid: '123456789@s.whatsapp.net' },
      messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: '.context-alias hello' }
   })
   const original = Func.messageLogger
   Func.messageLogger = () => {}
   try {
      await listener.message(message('denied', false))
      assert.equal(calls.length, 0)
      assert.ok(sent[0][1].text.includes('owner'))
      await listener.message(message('allowed', true))
   } finally { Func.messageLogger = original }
   assert.equal(calls.length, 1)
   assert.equal(calls[0].m.command, 'context-alias')
   assert.equal(calls[0].ctx.text, 'hello')
   assert.equal(calls[0].ctx.Func, calls[0].ctx.func)
   assert.equal(calls[0].ctx.Scrap, calls[0].ctx.scrap)
})

test('launcher and worker initialize and shut down with an offline Baileys transport', async t => {
   if (typeof Bun !== 'undefined') return t.skip('Node module loader hooks are unavailable under Bun')
   const directory = await temporary(t)
   await symlink(resolve('media'), join(directory, 'media'), 'dir')
   const wrapper = join(directory, 'baileys.mjs'), loader = join(directory, 'loader.mjs'), preload = join(directory, 'preload.mjs')
   const actualBaileys = import.meta.resolve('baileys')
   await writeFile(wrapper, `
      export * from ${JSON.stringify(actualBaileys)}
      import { EventEmitter } from 'node:events'
      export async function useMultiFileAuthState() {
         return { state: { creds: {}, keys: {} }, saveCreds: async () => {} }
      }
      export function makeWASocket() {
         console.log('OFFLINE_TRANSPORT_READY')
         setTimeout(() => process.kill(process.pid, 'SIGINT'), 100)
         return { ev: new EventEmitter(), user: { id: '0@s.whatsapp.net' },
            authState: { creds: {} }, sendMessage: async () => ({}), end() {} }
      }
   `)
   await writeFile(loader, `
      export async function resolve(specifier, context, next) {
         if (specifier === 'baileys') return { url: ${JSON.stringify(pathToFileURL(wrapper).href)}, shortCircuit: true }
         return next(specifier, context)
      }
   `)
   await writeFile(preload, `
      import ${JSON.stringify(pathToFileURL(resolve('config.js')).href)}
      import { register } from 'node:module'
      register(${JSON.stringify(pathToFileURL(loader).href)})
      // Override eksplisit khusus test offline ini: config salinan example
      // sengaja berisi placeholder owner dan worker menolak start dengannya,
      // jadi test startup memasang nomor uji berformat valid. Nomor ini hanya
      // hidup di proses test bertransport palsu, bukan owner sungguhan, dan
      // tidak ada bypass validasi di kode produksi.
      globalThis.ownerNumber = '628123456789'
      globalThis.pluginsFolder = ${JSON.stringify(resolve('plugins'))}
      globalThis.databaseUrl = undefined
      globalThis.databaseFilename = 'database.json'
      globalThis.storeFilename = 'store.json'
      globalThis.temporaryFolder = 'temp'
   `)
   const child = spawn(process.execPath, ['--import', preload, resolve('index.js')], {
      cwd: directory, env: { ...process.env, ROCCKY_DATABASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe']
   })
   const deadline = setTimeout(() => child.kill('SIGINT'), 10000)
   t.after(() => { clearTimeout(deadline); if (child.exitCode === null) child.kill('SIGKILL') })
   let stdout = '', stderr = ''
   child.stdout.on('data', chunk => { stdout += chunk })
   child.stderr.on('data', chunk => { stderr += chunk })
   const code = await new Promise((resolve, reject) => { child.on('exit', resolve); child.on('error', reject) })
   assert.equal(code, 0, stderr)
   assert.ok(stdout.includes('OFFLINE_TRANSPORT_READY'), stderr)
})
