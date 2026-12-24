import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises'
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
   await listener.message(message('denied', false))
   assert.equal(calls.length, 0)
   assert.ok(sent[0][1].text.includes('owner'))
   await listener.message(message('allowed', true))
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

test('production code reports errors via reportError and never logs message contents', async () => {
   // Isi pesan/nomor/pushName/JID tidak boleh masuk log default: helper
   // messageLogger sudah dihapus dari namespace Func dan jalur listener.
   assert.equal(Func.messageLogger, undefined)
   // console.error mentah mencetak objek error utuh (URL bertanda tangan,
   // header, dsb.); satu-satunya pemakai yang diizinkan adalah reportError
   // di lib/runtime.js, yang hanya mencetak scope + nama/kode error.
   // Komentar dan string/template dibuang dulu agar teks contoh di dalam
   // string (mis. contoh kode untuk pengguna) tidak jadi positif palsu,
   // sementara kode di dalam ${...} template tetap diperiksa. Referensi
   // telanjang seperti .catch(console.error) juga ditolak, bukan hanya
   // pemanggilan console.error(...).
   const stripNonCode = source => {
      let out = '', i = 0, last = '', word = ''
      const stack = [] // { template: true } | { expr: true, depth }
      const regexKeywords = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'instanceof'])
      const note = char => {
         if (/[\w$]/.test(char)) { word += char; last = word }
         else if (!/\s/.test(char)) { word = ''; last = char }
      }
      while (i < source.length) {
         const char = source[i], next = source[i + 1], top = stack[stack.length - 1]
         if (top?.template) {
            if (char === '\\') { out += '  '; i += 2 }
            else if (char === '`') { stack.pop(); out += ' '; i++; word = ''; last = 'x' }
            else if (char === '$' && next === '{') { stack.push({ expr: true, depth: 0 }); out += '  '; i += 2; word = ''; last = '{' }
            else { out += char === '\n' ? '\n' : ' '; i++ }
         } else if (char === '/' && next === '/') {
            while (i < source.length && source[i] !== '\n') { out += ' '; i++ }
         } else if (char === '/' && next === '*') {
            out += '  '; i += 2
            while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) { out += source[i] === '\n' ? '\n' : ' '; i++ }
            out += '  '; i += 2
         } else if (char === '/' && (last === '' || regexKeywords.has(last) || '(,=:[!&|?{};+-*%^~<>'.includes(last)) && !out.endsWith('++') && !out.endsWith('--')) {
            // Regex literal (bukan pembagian): kutip di dalamnya, mis.
            // /"([^"]+)"/, tidak boleh memulai string palsu.
            out += ' '; i++
            let inClass = false
            while (i < source.length && source[i] !== '\n') {
               const c = source[i]
               out += ' '; i++
               if (c === '\\') { out += ' '; i++ }
               else if (c === '[') inClass = true
               else if (c === ']') inClass = false
               else if (c === '/' && !inClass) break
            }
            while (i < source.length && /[a-z]/i.test(source[i])) { out += ' '; i++ }
            word = ''; last = 'x'
         } else if (char === "'" || char === '"') {
            out += ' '; i++
            while (i < source.length && source[i] !== char) {
               if (source[i] === '\\') { out += '  '; i += 2 }
               else { out += source[i] === '\n' ? '\n' : ' '; i++ }
            }
            out += ' '; i++; word = ''; last = 'x'
         } else if (char === '`') { stack.push({ template: true }); out += ' '; i++ }
         else if (top?.expr && char === '{') { top.depth++; out += char; i++; note(char) }
         else if (top?.expr && char === '}') {
            if (top.depth === 0) stack.pop(); else top.depth--
            out += char; i++; note(char)
         } else { out += char; i++; note(char) }
      }
      return out
   }
   const offenders = []
   for (const root of ['lib', 'plugins']) {
      for (const entry of await readdir(root, { recursive: true })) {
         const file = join(root, entry)
         if (!entry.endsWith('.js') || file === join('lib', 'runtime.js')) continue
         const code = stripNonCode(await readFile(file, 'utf8'))
         for (const match of code.matchAll(/\bconsole\s*\.\s*error\b/g))
            offenders.push(`${file}:${code.slice(0, match.index).split('\n').length}`)
      }
   }
   assert.deepEqual(offenders, [], `gunakan reportError(scope, error) dari lib/runtime.js, bukan console.error: ${offenders.join(', ')}`)
})
