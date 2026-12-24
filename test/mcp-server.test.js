import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { createMcpServer, mcpConfig, normalizeJid, MCP_BLOCKED_COMMANDS } from '../lib/mcp-server.js'

const TOKEN = 'test-token-mcp-0123456789abcdef'
globalThis.ownerNumber = '6281200000000'
globalThis.ownerName = 'Owner'
globalThis.commandPrefix = '.'

const fakeSock = () => {
   const sent = []
   return {
      sent,
      user: { id: '6281299999999:1@s.whatsapp.net', decodedId: '6281299999999@s.whatsapp.net' },
      sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: 'MSG1' } } },
      sendText: async function (jid, text) { return this.sendMessage(jid, { text }) },
      sendMedia: async (jid, buffer, caption, _quoted, content) => {
         sent.push({ jid, media: { bytes: buffer.length, caption, content } })
         return { key: { id: 'MSG2' } }
      },
      groupMetadata: async jid => ({
         id: jid, subject: 'Grup Tes', desc: 'deskripsi', owner: '6281200000000@s.whatsapp.net',
         creation: 1700000000, announce: false, restrict: true, ephemeralDuration: 0,
         participants: [
            { id: '6281200000000@s.whatsapp.net', admin: 'superadmin' },
            { id: '12345@lid', phoneNumber: '6281211111111@s.whatsapp.net', lid: '12345@lid', admin: null }
         ]
      })
   }
}

const setup = async (overrides = {}) => {
   const sock = overrides.sock || fakeSock()
   const setting = { prefixes: ['.'] }
   const db = { getSetting: () => setting, requestWrite: () => {} }
   const groups = new Map()
   const store = {
      getGroup: jid => groups.get(jid),
      setGroup: (jid, metadata) => groups.set(jid, metadata),
      requestWrite: () => {}
   }
   const plugin = { command: ['menu'], hidden: ['help'], category: 'other', run: async () => {} }
   const blocked = { command: ['getplugin'], category: 'owner', run: async () => {} }
   const commandIndex = new Map([['menu', plugin], ['help', plugin], ['getplugin', blocked]])
   const moduleCache = new Map([['menu.js', [plugin]], ['getplugin.js', [blocked]]])
   const listener = overrides.listener || {
      queue: { add: (_chat, fn) => fn() },
      message: async message => {
         await sock.sendText(message.key.remoteJid, 'halo dari plugin')
         await sock.sendMessage(message.key.remoteJid, { image: Buffer.alloc(10), caption: 'gambar' })
      }
   }
   const mcp = createMcpServer({
      getSock: () => sock, listener, db, store, commandIndex, moduleCache,
      config: mcpConfig({ enabled: true, host: '127.0.0.1', port: 0, token: TOKEN }),
      fetchBufferImpl: async () => ({ buffer: Buffer.from('fake-media'), contentType: 'image/jpeg' }),
      ...overrides.serverOptions
   })
   const started = await mcp.start()
   assert.equal(started.started, true)
   const base = `http://127.0.0.1:${started.port}/mcp`
   const rpc = async (payload, { token = TOKEN, path = '/mcp', method = 'POST', headers = {} } = {}) => {
      const response = await fetch(base.replace('/mcp', path), {
         method,
         headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...headers
         },
         body: method === 'POST' ? (typeof payload === 'string' ? payload : JSON.stringify(payload)) : undefined
      })
      const text = await response.text()
      return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null, raw: text }
   }
   const call = async (name, args = {}) => {
      const { status, body } = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
      assert.equal(status, 200)
      return body.result
   }
   return { mcp, sock, setting, rpc, call, base }
}

test('mcpConfig: mati default, token pendek/placeholder ditolak, nilai dinormalisasi', async () => {
   assert.equal(mcpConfig(undefined).configured, false)
   assert.equal(mcpConfig({ enabled: true, token: 'pendek' }).configured, false)
   assert.match(mcpConfig({ enabled: true, token: 'pendek' }).reason, /terlalu pendek/)
   assert.equal(mcpConfig({ enabled: true, token: 'ganti-dengan-token-acak-panjang-anda' }).configured, false)
   assert.equal(mcpConfig({ enabled: false, token: TOKEN }).configured, false)
   const cfg = mcpConfig({ enabled: true, host: '0.0.0.0', port: 25565, token: TOKEN, path: '/mcp' })
   assert.equal(cfg.configured, true)
   assert.equal(cfg.host, '0.0.0.0')
   assert.equal(cfg.port, 25565)
   assert.equal(mcpConfig({ enabled: true, token: TOKEN, port: 99999, path: 'jahat' }).port, 3737)
   assert.equal(mcpConfig({ enabled: true, token: TOKEN, path: 'jahat' }).path, '/mcp')
   // Server dengan token pendek tidak start (dan tidak throw).
   const mcp = createMcpServer({ config: mcpConfig({ enabled: true, token: 'pendek' }) })
   assert.equal((await mcp.start()).started, false)
   assert.equal(mcp.listening, false)
})

test('normalizeJid menerima nomor/JID/grup, menolak sisanya', () => {
   assert.equal(normalizeJid('+62 812-0000-0000'), '6281200000000@s.whatsapp.net')
   assert.equal(normalizeJid('6281200000000@s.whatsapp.net'), '6281200000000@s.whatsapp.net')
   assert.equal(normalizeJid('120207000000000000@g.us'), '120207000000000000@g.us')
   for (const bad of ['', 'abc', '123', 'status@broadcast', '62812@evil.example', '6281200000000@s.whatsapp.net.evil.example'])
      assert.throws(() => normalizeJid(bad), /tidak valid|wajib/, bad)
})

test('initialize, ping, tools/list, notifikasi, method tak dikenal', async t => {
   const { mcp, rpc } = await setup()
   t.after(() => mcp.stop())
   const init = await rpc({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }
   })
   assert.equal(init.status, 200)
   assert.equal(init.body.result.protocolVersion, '2025-03-26')
   assert.equal(init.body.result.serverInfo.name, 'roccky-bot')
   assert.ok(init.headers.get('mcp-session-id'))
   const fallback = await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
   assert.equal(fallback.body.result.protocolVersion, '2025-03-26')
   const ping = await rpc({ jsonrpc: '2.0', id: 3, method: 'ping' })
   assert.deepEqual(ping.body.result, {})
   const list = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' })
   const names = list.body.result.tools.map(tool => tool.name)
   assert.deepEqual(names, ['bot_status', 'list_commands', 'run_command', 'send_message', 'send_media',
      'group_info', 'group_members', 'recent_messages', 'get_settings', 'set_setting'])
   for (const tool of list.body.result.tools) assert.equal(tool.inputSchema.type, 'object')
   const notification = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
   assert.equal(notification.status, 202)
   const unknown = await rpc({ jsonrpc: '2.0', id: 5, method: 'resources/list' })
   assert.equal(unknown.body.error.code, -32601)
   const badTool = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'eval', arguments: {} } })
   assert.equal(badTool.body.error.code, -32602)
})

test('auth wajib: tanpa token / token salah 401, token tidak bocor; path & method & body dijaga', async t => {
   const { mcp, rpc } = await setup({ serverOptions: { bodyLimitBytes: 64 } })
   t.after(() => mcp.stop())
   const noToken = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null })
   assert.equal(noToken.status, 401)
   const wrong = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'token-salah-yang-panjang-sekali' })
   assert.equal(wrong.status, 401)
   assert.ok(!wrong.raw.includes(TOKEN))
   const wrongPath = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { path: '/admin' })
   assert.equal(wrongPath.status, 404)
   const get = await rpc(null, { method: 'GET' })
   assert.equal(get.status, 405)
   const tooBig = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { jid: '6281200000000', text: 'x'.repeat(200) } } })
   assert.equal(tooBig.status, 413)
   const badJson = await rpc('{bukan json')
   assert.equal(badJson.status, 400)
   assert.equal(badJson.body.error.code, -32700)
})

test('rate limit per IP menjawab 429', async t => {
   const { mcp, rpc } = await setup({ serverOptions: { rateLimit: { max: 3, windowMs: 60000 } } })
   t.after(() => mcp.stop())
   for (let i = 0; i < 3; i++)
      assert.equal((await rpc({ jsonrpc: '2.0', id: i, method: 'ping' })).status, 200)
   assert.equal((await rpc({ jsonrpc: '2.0', id: 9, method: 'ping' })).status, 429)
})

test('tools: status, list_commands, send_message, send_media, grup', async t => {
   const { mcp, sock, call } = await setup()
   t.after(() => mcp.stop())
   const status = await call('bot_status')
   assert.equal(status.isError, false)
   assert.equal(status.structuredContent.connected, true)
   assert.equal(status.structuredContent.commands, 3)
   const list = await call('list_commands', { search: 'men' })
   assert.equal(list.structuredContent.total, 1)
   assert.deepEqual(list.structuredContent.categories.other, [{ command: 'menu', aliases: ['help'] }])
   const sent = await call('send_message', { jid: '6281211111111', text: 'hai @6281211111111', mentions: ['6281211111111'] })
   assert.equal(sent.structuredContent.sent, true)
   assert.deepEqual(sock.sent.at(-1).content.mentions, ['6281211111111@s.whatsapp.net'])
   const media = await call('send_media', { jid: '6281211111111', url: 'https://example.com/foto.jpg', type: 'image', caption: 'tes' })
   assert.equal(media.structuredContent.sent, true)
   assert.equal(media.structuredContent.bytes, 10)
   const privateUrl = await call('send_media', { jid: '6281211111111', url: 'https://127.0.0.1/foto.jpg', type: 'image' })
   assert.equal(privateUrl.isError, true)
   const httpUrl = await call('send_media', { jid: '6281211111111', url: 'http://example.com/foto.jpg', type: 'image' })
   assert.equal(httpUrl.isError, true)
   const info = await call('group_info', { jid: '120207000000000000@g.us' })
   assert.equal(info.structuredContent.subject, 'Grup Tes')
   assert.equal(info.structuredContent.participants, 2)
   assert.equal(info.structuredContent.admins, 1)
   const members = await call('group_members', { jid: '120207000000000000@g.us', limit: 1, offset: 1 })
   assert.equal(members.structuredContent.members[0].jid, '6281211111111@s.whatsapp.net')
})

test('run_command menangkap balasan teks+media, command tak dikenal & terblokir ditolak', async t => {
   const { mcp, sock, call } = await setup()
   t.after(() => mcp.stop())
   const result = await call('run_command', { command: 'menu', jid: '6281211111111' })
   assert.equal(result.isError, false)
   assert.equal(result.structuredContent.command, 'menu')
   assert.deepEqual(result.structuredContent.replies.map(reply => reply.type), ['text', 'image'])
   assert.equal(result.structuredContent.replies[0].text, 'halo dari plugin')
   assert.equal(result.structuredContent.replies[1].caption, 'gambar')
   assert.equal(sock.sent.length, 2)
   const unknown = await call('run_command', { command: '.tidakada', jid: '6281211111111' })
   assert.equal(unknown.isError, true)
   assert.match(unknown.content[0].text, /tidak dikenal/)
   assert.ok(MCP_BLOCKED_COMMANDS.has('getplugin'))
   const blocked = await call('run_command', { command: '.getplugin menu', jid: '6281211111111' })
   assert.equal(blocked.isError, true)
   assert.match(blocked.content[0].text, /diblokir lewat MCP/)
})

test('run_command timeout dilaporkan jujur dengan balasan parsial', async t => {
   globalThis.pluginTimeoutMs = 50
   t.after(() => { delete globalThis.pluginTimeoutMs })
   const sock = fakeSock()
   const listener = {
      queue: { add: (_chat, fn) => fn() },
      message: async message => {
         await sock.sendText(message.key.remoteJid, 'mulai')
         await new Promise(resolve => setTimeout(resolve, 200))
      }
   }
   const { mcp, call } = await setup({ sock, listener, serverOptions: { runCommandTimeoutMs: 80 } })
   t.after(() => mcp.stop())
   const result = await call('run_command', { command: '.menu', jid: '6281211111111' })
   assert.equal(result.structuredContent.timedOut, true)
   assert.equal(result.structuredContent.replies[0].text, 'mulai')
})

test('recent_messages ring buffer + filter chat; pesan sendiri/status tidak dicatat', async t => {
   const { mcp, call } = await setup()
   t.after(() => mcp.stop())
   mcp.recordMessage({ chat: '6281211111111@s.whatsapp.net', sender: '6281211111111@s.whatsapp.net', pushName: 'A', type: 'conversation', body: 'halo', isPrivate: true })
   mcp.recordMessage({ chat: '120207000000000000@g.us', sender: '6281211111111@s.whatsapp.net', pushName: 'A', type: 'conversation', body: 'di grup', isGroup: true })
   mcp.recordMessage({ chat: '6281211111111@s.whatsapp.net', sender: 'x', body: 'sendiri', isPrivate: true, fromMe: true })
   const all = await call('recent_messages', {})
   assert.equal(all.structuredContent.count, 2)
   const filtered = await call('recent_messages', { jid: '6281211111111' })
   assert.equal(filtered.structuredContent.count, 1)
   assert.equal(filtered.structuredContent.messages[0].text, 'halo')
})

test('get_settings/set_setting memakai whitelist owner; secret & token MCP ditolak', async t => {
   const previous = globalThis.botName
   t.after(() => { globalThis.botName = previous })
   const { mcp, call } = await setup()
   t.after(() => mcp.stop())
   const before = await call('get_settings')
   assert.ok(before.structuredContent.settings.some(row => row.key === 'botName'))
   assert.ok(!JSON.stringify(before).includes(TOKEN))
   const set = await call('set_setting', { key: 'botName', value: 'ROCKYY MCP' })
   assert.equal(set.isError, false)
   assert.equal(globalThis.botName, 'ROCKYY MCP')
   for (const key of ['mcp', 'aiGateway', 'ownerNumber', 'databaseUrl', 'sessionSecret']) {
      const rejected = await call('set_setting', { key, value: 'x' })
      assert.equal(rejected.isError, true, key)
   }
   const reset = await call('set_setting', { key: 'botName', reset: true })
   assert.equal(reset.isError, false)
})

test('bind gagal (port dipakai) tidak crash dan melaporkan alasan', async t => {
   const blocker = createServer()
   await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve))
   t.after(() => blocker.close())
   const port = blocker.address().port
   const mcp = createMcpServer({
      getSock: () => null, db: { getSetting: () => ({}) }, store: {},
      config: mcpConfig({ enabled: true, host: '127.0.0.1', port, token: TOKEN })
   })
   const result = await mcp.start()
   assert.equal(result.started, false)
   assert.equal(result.reason, 'EADDRINUSE')
   assert.equal(mcp.listening, false)
   await mcp.stop()
})

test('host IP publik yang tidak bisa di-bind jatuh ke 0.0.0.0', async t => {
   const mcp = createMcpServer({
      getSock: () => null, db: { getSetting: () => ({}) }, store: {},
      // 192.0.2.1 = TEST-NET-1, tidak pernah jadi alamat lokal container.
      config: mcpConfig({ enabled: true, host: '192.0.2.1', port: 0, token: TOKEN })
   })
   t.after(() => mcp.stop())
   const result = await mcp.start()
   assert.equal(result.started, true)
   assert.equal(result.host, '0.0.0.0')
   assert.equal(mcp.listening, true)
})

test('bot belum terhubung: bot_status jujur, tool kirim menolak', async t => {
   const { mcp, call } = await setup({ sock: { user: null } })
   t.after(() => mcp.stop())
   const status = await call('bot_status')
   assert.equal(status.structuredContent.connected, false)
   const sent = await call('send_message', { jid: '6281211111111', text: 'hai' })
   assert.equal(sent.isError, true)
   assert.match(sent.content[0].text, /belum terhubung/)
})
