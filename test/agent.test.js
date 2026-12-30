import test from 'node:test'
import assert from 'node:assert/strict'
import { calculate, createAgentTools, parseJsonToolCall, parseSuggestions, runAgentLoop, buildAgentSystemPrompt, AGENT_BLOCKED_COMMANDS } from '../lib/agent.js'
import { askAiGatewayAgent } from '../lib/ai-gateway.js'

const ctx = (overrides = {}) => ({
   m: { chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net', pushName: 'Uji' },
   user: { agentMemory: [], agentReminders: [] },
   db: { requestWrite() {} },
   sock: {}, prefix: '.',
   confirm: async () => true,
   ...overrides
})

test('agent loop: native tool call -> hasil -> jawaban + suggestions', async () => {
   const tools = createAgentTools(ctx())
   let turn = 0
   const result = await runAgentLoop({
      ask: async messages => {
         turn++
         if (turn === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'calculator', arguments: '{"expression":"12*8+4"}' }] }
         assert.match(messages.at(-1).content, /100/)
         return { text: 'Hasilnya 100.\nSUGGESTIONS: Hitung 100/4 | Ingatkan aku besok', toolCalls: [] }
      },
      system: 'sys', userText: '12*8+4 berapa?', tools
   })
   assert.equal(result.answer, 'Hasilnya 100.')
   assert.deepEqual(result.suggestions, ['Hitung 100/4', 'Ingatkan aku besok'])
})

test('agent loop: fallback JSON ketat untuk model tanpa tool-calling', async () => {
   const tools = createAgentTools(ctx())
   let turn = 0
   const result = await runAgentLoop({
      ask: async () => ++turn === 1
         ? { text: '{"tool":"memory_save","arguments":{"text":"suka kopi"}}', toolCalls: [] }
         : { text: 'Sudah kuingat.', toolCalls: [] },
      system: 'sys', userText: 'ingat aku suka kopi', tools
   })
   assert.equal(result.answer, 'Sudah kuingat.')
   assert.equal(parseJsonToolCall('halo {"tool":"x"}'), null)
   assert.deepEqual(parseSuggestions('Jawaban.'), { answer: 'Jawaban.', suggestions: [] })
})

test('tool terlarang + command berbahaya ditolak, kalkulator aman', async () => {
   const tools = createAgentTools(ctx())
   assert.match(await tools.execute('shell', { cmd: 'ls' }), /tidak dikenal/)
   assert.match(await tools.execute('run_command', { command: 'restart' }), /diblokir/)
   assert.match(await tools.execute('run_command', { command: 'saveplugin x' }), /diblokir/)
   assert.ok(AGENT_BLOCKED_COMMANDS.has('eval'))
   assert.equal(calculate('(2+3)^2 % 7'), 4)
   assert.throws(() => calculate('process.exit()'))
})

test('konfirmasi destructive: memory_delete menunggu Ya', async () => {
   const user = { agentMemory: [{ text: 'rahasia uji', at: 1 }] }
   const denied = createAgentTools(ctx({ user, confirm: async () => false }))
   assert.match(await denied.execute('memory_delete', { index: 1 }), /membatalkan/)
   assert.equal(user.agentMemory.length, 1)
   const allowed = createAgentTools(ctx({ user, confirm: async () => true }))
   assert.match(await allowed.execute('memory_delete', { index: 1 }), /Terhapus/)
   assert.equal(user.agentMemory.length, 0)
})

test('maks langkah agent berhenti dan menjawab', async () => {
   const tools = createAgentTools(ctx())
   const result = await runAgentLoop({
      ask: async () => ({ text: 'lanjut', toolCalls: [{ id: 'x', name: 'get_time', arguments: '{}' }] }),
      system: 'sys', userText: 'loop', tools, maxSteps: 2
   })
   assert.equal(result.steps, 2)
   assert.equal(result.answer, 'lanjut')
})

test('gateway agent: tool_calls native terparse, AGENT.md termuat', async () => {
   const fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body)
      assert.ok(Array.isArray(body.tools) && body.tools.length)
      return new Response(JSON.stringify({
         choices: [{ message: { content: '', tool_calls: [{ id: 'c9', function: { name: 'get_time', arguments: '{}' } }] } }]
      }), { headers: { 'content-type': 'application/json' } })
   }
   const reply = await askAiGatewayAgent([{ role: 'user', content: 'jam?' }], {
      config: { apiKey: 'sk-test-123456', model: 'm', endpoint: 'https://gateway.test/v1', apiType: 'chat-completions' },
      fetchImpl,
      tools: createAgentTools(ctx()).definitions
   })
   assert.deepEqual(reply.toolCalls, [{ id: 'c9', name: 'get_time', arguments: '{}' }])
   const prompt = await buildAgentSystemPrompt({})
   assert.match(prompt, /Aturan Agent ROCCKY/)
   assert.match(prompt, /function calling/)
})

import { agentSessionHistory, appendAgentSession, getAgentSession, resetAgentSession, AGENT_SESSION_IDLE_MS } from '../lib/agent.js'

test('sesi agent per chat terpisah, riwayat terbawa, reset + idle', async () => {
   const setting = {}
   const a = getAgentSession(setting, 'chat-a', 1000)
   appendAgentSession(a, '[Budi] halo', 'Halo Budi', ['get_time'], 2000)
   const b = getAgentSession(setting, 'chat-b', 3000)
   assert.equal(b.messages.length, 0)
   assert.equal(getAgentSession(setting, 'chat-a', 4000).messages.length, 2)
   // riwayat masuk ke gateway pada giliran berikutnya
   const tools = createAgentTools(ctx())
   let seen = null
   await runAgentLoop({
      ask: async messages => { seen = messages; return { text: 'lanjut', toolCalls: [] } },
      system: 'sys', history: agentSessionHistory(a), userText: 'terus?', tools
   })
   assert.ok(seen.some(item => item.content.includes('[Budi] halo')))
   assert.ok(seen.some(item => item.content.includes('tool dipakai: get_time')))
   resetAgentSession(setting, 'chat-a', 5000)
   assert.equal(getAgentSession(setting, 'chat-a', 6000).messages.length, 0)
   const c = getAgentSession(setting, 'chat-c', 10000)
   appendAgentSession(c, 'x', 'y', [], 10000)
   assert.equal(getAgentSession(setting, 'chat-c', 10000 + AGENT_SESSION_IDLE_MS + 1).messages.length, 0)
})

test('batas riwayat sesi: 40 pesan, sisanya diringkas', () => {
   const setting = {}
   const session = getAgentSession(setting, 'chat-x', 0)
   for (let i = 0; i < 30; i++) appendAgentSession(session, `pesan ${i}`, `jawab ${i}`, [], i)
   assert.equal(session.messages.length, 40)
   assert.match(session.summary, /pesan 0/)
   const history = agentSessionHistory(session)
   assert.match(history[0].content, /Ringkasan sesi/)
   assert.equal(history.length, 41)
})

import { createThrottledEditor } from '../lib/agent.js'

test('editor thinking: throttle + coalesce, show langsung, stop membuang pending', async () => {
   const edits = []
   let clock = 10000
   const editor = createThrottledEditor(async text => edits.push(text), 1200, () => clock)
   await editor.push('thinking 1')
   await editor.push('thinking 2')
   await editor.push('thinking 3')
   assert.deepEqual(edits, ['thinking 1']) // sisanya coalesce, belum diedit
   clock += 1300
   await editor.push('thinking 4')
   assert.deepEqual(edits, ['thinking 1', 'thinking 4'])
   await editor.show('🛠️ tool…')
   assert.deepEqual(edits, ['thinking 1', 'thinking 4', '🛠️ tool…'])
   await editor.push('thinking 5')
   editor.stop()
   assert.equal(edits.length, 3)
})

import { setAgentListener, resolveCodePath } from '../lib/agent.js'
import { CommandIndex, unindexModule } from '../lib/plugins.js'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'

test('editor: thinking pertama immediate walau baru saja show status', async () => {
   const edits = []
   let clock = 50000
   const editor = createThrottledEditor(async t => edits.push(t), 1200, () => clock)
   await editor.show('🤖 berpikir…')
   clock += 100
   await editor.push('💭 thinking pertama', { immediate: true })
   assert.deepEqual(edits, ['🤖 berpikir…', '💭 thinking pertama'])
})

test('run_command: dispatch langsung tanpa queue chat sendiri, limit + media dilaporkan', async () => {
   CommandIndex.set('ujivideo', { command: ['ujivideo'], category: 'download', limit: 2, run() {} })
   const user = { limit: 10, agentMemory: [], agentReminders: [] }
   const sock = { async sendMessage(jid, content) { return { key: { id: 'x' } } } }
   let queued = false
   setAgentListener({
      queue: { add: async () => { queued = true; throw new Error('queue tidak boleh dipakai agent') } },
      message: async msg => {
         assert.match(msg.message.conversation, /^\.ujivideo/)
         user.limit -= 2 // listener asli memotong limit sebelum handler
         await sock.sendMessage('62811@s.whatsapp.net', { video: Buffer.alloc(3), caption: 'video uji' })
      }
   })
   try {
      const tools = createAgentTools(ctx({ user, sock }))
      const result = await tools.execute('run_command', { command: 'ujivideo https://vt.tiktok.com/x/' })
      assert.equal(queued, false)
      assert.match(result, /Limit pengguna: 10 -> 8 \(terpotong 2\)/)
      assert.match(result, /video: video uji/)
      assert.match(result, /jangan bilang fitur belum tersedia/)
   } finally { setAgentListener(null); CommandIndex.delete('ujivideo') }
})

test('cek kode fitur: list/search/read + traversal & rahasia ditolak', async () => {
   const tools = createAgentTools(ctx())
   assert.match(await tools.execute('search_code', { query: 'createAgentTools' }), /lib\/agent\.js/)
   assert.match(await tools.execute('read_feature_code', { target: 'plugins/ai/agent.js' }), /File: plugins\/ai\/agent\.js/)
   assert.match(await tools.execute('read_feature_code', { target: '../config.js' }), /gagal/)
   assert.match(await tools.execute('read_feature_code', { target: 'config.js' }), /gagal/)
   assert.throws(() => resolveCodePath('.env'), /rahasia|hanya/)
   assert.throws(() => resolveCodePath('../../etc/passwd'), /di luar repo|hanya/)
})

test('create_feature: non-owner ditolak, owner konfirmasi -> file + hot-reload, lalu dibersihkan', async () => {
   const code = `export default {\n   command: ['ujifituragent'],\n   category: 'tools',\n   async run(m) { return m.reply('halo') }\n}\n`
   const denied = createAgentTools(ctx({ isOwner: false }))
   assert.match(await denied.execute('create_feature', { category: 'tools', filename: 'uji-fitur-agent.js', code }), /khusus owner/)
   let confirmLabel = ''
   const owner = createAgentTools(ctx({ isOwner: true, confirm: async label => { confirmLabel = label; return true } }))
   const file = join(process.cwd(), 'plugins/tools/uji-fitur-agent.js')
   try {
      const result = await owner.execute('create_feature', { category: 'tools', filename: 'uji-fitur-agent.js', code, summary: 'fitur uji' })
      assert.match(confirmLabel, /plugins\/tools\/uji-fitur-agent\.js/)
      assert.match(result, /hot-reload aktif/)
      assert.ok(CommandIndex.has('ujifituragent'))
      // tidak menimpa tanpa overwrite eksplisit
      assert.match(await owner.execute('create_feature', { category: 'tools', filename: 'uji-fitur-agent.js', code }), /sudah ada; tidak ditimpa/)
   } finally {
      unindexModule(file)
      await unlink(file).catch(() => {})
   }
})

import { agentUserContent, buildAgentMediaContext, describeAgentMedia, prepareAgentVision } from '../lib/agent.js'

const stickerQuoted = () => ({
   chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net', pushName: 'Uji',
   type: 'extendedTextMessage', body: 'Coba ubah ke image',
   quoted: {
      type: 'stickerMessage', mimetype: 'image/webp', width: 512, height: 512,
      directPath: '/v/sticker.enc', mediaKey: Buffer.alloc(32), id: 'STK1',
      sender: '62811@s.whatsapp.net', chat: '62811@s.whatsapp.net', fromMe: false,
      download: async () => Buffer.from('fake-webp-bytes')
   }
})

test('quoted stiker: konteks + vision payload webp->png, sesi tanpa base64', async () => {
   const m = stickerQuoted()
   const media = buildAgentMediaContext(m)
   assert.match(media.summary, /Pesan dikutip: stiker · image\/webp · 512x512/)
   assert.match(media.summary, /bisa diunduh/)
   const vision = await prepareAgentVision(m, {
      convert: async (buffer, { sticker }) => {
         assert.equal(sticker, true)
         assert.equal(buffer.toString(), 'fake-webp-bytes')
         return { buffer: Buffer.from('png-bytes'), mime: 'image/png' }
      }
   })
   assert.equal(vision.images.length, 1)
   assert.match(vision.images[0].dataUri, /^data:image\/png;base64,/)
   const content = agentUserContent(media.summary, vision.images)
   assert.equal(content[1].type, 'image_url')
   // ringkasan sesi hanya teks
   const setting = {}
   const session = getAgentSession(setting, 'chat-vision', 1000)
   appendAgentSession(session, media.summary, 'oke', ['run_command'], 2000)
   assert.ok(!JSON.stringify(session).includes('base64'))
})

test('quoted teks + media langsung: konteks lengkap', async () => {
   const quotedText = describeAgentMedia(
      { type: 'extendedTextMessage', body: 'halo dunia', sender: '628123456789@s.whatsapp.net', fromMe: false },
      { quoted: true })
   assert.match(quotedText.summary, /Pesan dikutip: teks/)
   assert.match(quotedText.summary, /halo dunia/)
   assert.ok(!quotedText.summary.includes('628123456789')) // nomor tidak bocor utuh
   const m = {
      chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net', type: 'imageMessage',
      msg: { mimetype: 'image/jpeg', caption: 'ini apa?', width: 800, height: 600, directPath: '/v/img.enc' },
      body: 'ini apa?', download: async () => Buffer.from('jpeg-bytes')
   }
   const media = buildAgentMediaContext(m)
   assert.match(media.summary, /Media dikirim langsung: gambar/)
   assert.match(media.summary, /caption: "ini apa\?"/)
   const vision = await prepareAgentVision(m, {
      convert: async () => ({ buffer: Buffer.from('jpg'), mime: 'image/jpeg' })
   })
   assert.equal(vision.images[0].label, 'dikirim langsung')
   // vision gagal -> catatan jujur, tetap jalan teks
   // konversi gagal tapi jpeg asli kecil -> dipakai apa adanya
   const fallback = await prepareAgentVision(m, { convert: async () => { throw new Error('sharp rusak') } })
   assert.equal(fallback.images[0].mime, 'image/jpeg')
   const failed = await prepareAgentVision({ ...m, download: async () => { throw new Error('unduh gagal') } })
   assert.equal(failed.images.length, 0)
   assert.match(failed.notes[0], /Vision gambar dikirim langsung gagal \(unduh gagal\)/)
   assert.match(failed.notes[0], /jangan mengarang/)
})

test('gateway vision: chat image_url + responses input_image, ditolak -> retry teks sekali', async () => {
   const content = agentUserContent('ubah ke image', [{ dataUri: 'data:image/png;base64,aGk=' }])
   const bodies = []
   const okFetch = async (url, options) => {
      bodies.push(JSON.parse(options.body))
      return new Response(JSON.stringify({ choices: [{ message: { content: 'stiker kucing' } }] }),
         { headers: { 'content-type': 'application/json' } })
   }
   const cfg = { apiKey: 'sk-test-123456', model: 'vl', endpoint: 'https://gateway.test/v1' }
   const chat = await askAiGatewayAgent([{ role: 'user', content }], { config: { ...cfg, apiType: 'chat-completions' }, fetchImpl: okFetch })
   assert.equal(chat.text, 'stiker kucing')
   assert.equal(bodies[0].messages[0].content[1].image_url.url, 'data:image/png;base64,aGk=')
   const respFetch = async (url, options) => {
      bodies.push(JSON.parse(options.body))
      return new Response(JSON.stringify({ output_text: 'stiker kucing' }), { headers: { 'content-type': 'application/json' } })
   }
   await askAiGatewayAgent([{ role: 'user', content }], { config: { ...cfg, apiType: 'responses' }, fetchImpl: respFetch })
   assert.deepEqual(bodies[1].input[0].content[1], { type: 'input_image', image_url: 'data:image/png;base64,aGk=' })
   // model non-vision menolak 400 -> retry teks sekali + visionRejected
   let calls = 0
   const rejectFetch = async (url, options) => {
      calls++
      const body = JSON.parse(options.body)
      if (JSON.stringify(body).includes('image_url'))
         return new Response(JSON.stringify({ error: 'image input not supported by this model' }),
            { status: 400, headers: { 'content-type': 'application/json' } })
      assert.match(JSON.stringify(body), /tidak bisa dibaca model/)
      return new Response(JSON.stringify({ choices: [{ message: { content: 'jawab teks saja' } }] }),
         { headers: { 'content-type': 'application/json' } })
   }
   const retried = await askAiGatewayAgent([{ role: 'user', content }],
      { config: { ...cfg, apiType: 'chat-completions' }, fetchImpl: rejectFetch })
   assert.equal(calls, 2)
   assert.equal(retried.text, 'jawab teks saja')
   assert.equal(retried.visionRejected, true)
})

test('run_command mewarisi quoted stiker asli (toimage) + limit user', async () => {
   CommandIndex.set('toimage', { command: ['toimage'], hidden: ['toimg'], category: 'tools', limit: 1, run() {} })
   const user = { limit: 5, agentMemory: [], agentReminders: [] }
   const sock = { async sendMessage() { return { key: { id: 'y' } } } }
   let seen = null
   setAgentListener({
      message: async msg => {
         seen = msg
         user.limit -= 1
         await sock.sendMessage('62811@s.whatsapp.net', { image: Buffer.alloc(3), caption: '' })
      }
   })
   try {
      const tools = createAgentTools(ctx({ m: stickerQuoted(), user, sock }))
      const result = await tools.execute('run_command', { command: 'toimage' })
      const ctxInfo = seen.message.extendedTextMessage.contextInfo
      assert.equal(seen.message.extendedTextMessage.text, '.toimage')
      assert.equal(ctxInfo.stanzaId, 'STK1')
      assert.equal(ctxInfo.quotedMessage.stickerMessage.directPath, '/v/sticker.enc')
      assert.equal(ctxInfo.quotedMessage.stickerMessage.mimetype, 'image/webp')
      assert.match(result, /Media warisan: Pesan dikutip: stiker/)
      assert.match(result, /Limit pengguna: 5 -> 4 \(terpotong 1\)/)
      assert.match(result, /image/)
   } finally { setAgentListener(null); CommandIndex.delete('toimage') }
})

test('model non-vision: vision 400 retry teks, quote stiker tetap convert via tools toimage', async () => {
   const m = stickerQuoted()
   const media = buildAgentMediaContext(m)
   // hint aksi deterministik muncul di konteks, tanpa perlu vision
   assert.match(media.summary, /Petunjuk aksi tools \(tanpa vision\): stiker->gambar run_command "toimage"/)
   assert.match(media.summary, /vision hanya untuk melihat isi, bukan syarat convert/)
   assert.match(describeAgentMedia({ type: 'imageMessage', download: async () => Buffer.alloc(1) }).summary, /gambar->stiker run_command "sticker"/)
   assert.match(describeAgentMedia({ type: 'videoMessage', download: async () => Buffer.alloc(1) }).summary, /video->audio run_command "toaudio"/)
   assert.match(describeAgentMedia({ type: 'audioMessage', download: async () => Buffer.alloc(1) }).summary, /audio->voice note run_command "tovn"/)
   const userText = `[Konteks media]\n${media.summary}\n\nCoba ubah ke image`
   const content = agentUserContent(userText, [{ dataUri: 'data:image/png;base64,aGk=' }])

   CommandIndex.set('toimage', { command: ['toimage'], hidden: ['toimg'], category: 'tools', limit: 1, run() {} })
   const user = { limit: 5, agentMemory: [], agentReminders: [] }
   const sock = { async sendMessage() { return { key: { id: 'z' } } } }
   let dispatched = null
   setAgentListener({
      message: async msg => {
         dispatched = msg
         user.limit -= 1
         await sock.sendMessage(m.chat, { image: Buffer.alloc(3), caption: '' })
      }
   })
   let gatewayCalls = 0
   const fetchImpl = async (url, options) => {
      gatewayCalls++
      const body = JSON.parse(options.body)
      const serialized = JSON.stringify(body)
      if (serialized.includes('image_url')) // model non-vision menolak vision
         return new Response(JSON.stringify({ error: 'image input not supported by this model' }),
            { status: 400, headers: { 'content-type': 'application/json' } })
      if (gatewayCalls === 2) { // retry teks: hint + catatan non-vision harus ada
         assert.match(serialized, /Petunjuk aksi tools/)
         assert.match(serialized, /tidak bisa melihat isi media ini, tapi media tetap bisa diproses tools\/run_command/)
         assert.match(serialized, /jangan bilang tidak bisa convert/)
         return new Response(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [
            { id: 'c1', function: { name: 'run_command', arguments: '{"command":"toimage"}' } }] } }] }),
            { headers: { 'content-type': 'application/json' } })
      }
      assert.match(serialized, /Limit pengguna: 5 -> 4/)
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Sudah kuubah stikernya jadi gambar.' } }] }),
         { headers: { 'content-type': 'application/json' } })
   }
   try {
      const tools = createAgentTools(ctx({ m, user, sock }))
      const result = await runAgentLoop({
         ask: (messages, definitions, opts) => askAiGatewayAgent(messages, {
            config: { apiKey: 'sk-test-123456', model: 'non-vision', endpoint: 'https://gateway.test/v1', apiType: 'chat-completions' },
            fetchImpl, tools: definitions, ...opts
         }),
         system: 'sys', userText, userContent: content, tools
      })
      assert.equal(gatewayCalls, 3) // vision 400 -> retry teks tool call -> jawaban
      assert.equal(dispatched.message.extendedTextMessage.text, '.toimage')
      assert.equal(dispatched.message.extendedTextMessage.contextInfo.quotedMessage.stickerMessage.directPath, '/v/sticker.enc')
      assert.equal(user.limit, 4)
      assert.match(result.answer, /Sudah kuubah stikernya jadi gambar/)
   } finally { setAgentListener(null); CommandIndex.delete('toimage') }
})

import { AGENT_INTERNAL_COMMAND, summarizeSentMessage } from '../lib/agent.js'
import agentPlugins from '../plugins/ai/agent.js'

test('reproduksi: agent run_command capcut cari -> internal, list sampai ke model, tanpa pesan sibuk', async () => {
   CommandIndex.set('capcut', { command: ['capcut', 'ccrender'], hidden: ['cc'], category: 'maker', limit: false, run() {} })
   const user = { limit: 10, agentMemory: [], agentReminders: [] }
   const chatSent = []
   const sock = {
      async sendList(jid, content) { chatSent.push(content); return { key: { id: 'list1' } } },
      async sendMessage(jid, content) { chatSent.push(content); return { key: { id: 'm1' } } }
   }
   let dispatched = null
   setAgentListener({
      message: async msg => {
         dispatched = msg
         // Listener asli: flag internal -> force-dispatch, passive dilewati.
         assert.equal(msg[AGENT_INTERNAL_COMMAND], true)
         assert.equal(Object.prototype.propertyIsEnumerable.call(msg, AGENT_INTERNAL_COMMAND), false)
         user.limit -= 1 // biaya cari manual
         await sock.sendList('62811@s.whatsapp.net', {
            title: '🎬 Template CapCut',
            text: 'Hasil untuk "jedag jedug smooth" — ketuk untuk detail:',
            buttonText: 'Pilih template',
            sections: [{ title: 'jedag jedug smooth', rows: [
               { title: 'JJ Smooth 1 Foto', description: 'Gratis • 0:12 • 1 foto', id: '.capcut detail 111' },
               { title: 'Jedag Jedug Halus', description: 'Gratis • 0:15 • 1 foto', id: '.capcut detail 222' }
            ] }],
            fallbackText: 'daftar fallback yang tidak boleh menggeser baris list'
         })
      }
   })
   try {
      const tools = createAgentTools(ctx({ user, sock }))
      let turn = 0
      const result = await runAgentLoop({
         ask: async messages => {
            turn++
            if (turn === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'run_command', arguments: '{"command":"capcut cari jedag jedug smooth"}' }] }
            const toolResult = messages.at(-1).content
            assert.match(toolResult, /JJ Smooth 1 Foto/)
            assert.match(toolResult, /\.capcut detail 111/)
            assert.match(toolResult, /Jedag Jedug Halus/)
            assert.match(toolResult, /sajikan pilihan itu/)
            assert.doesNotMatch(toolResult, /masih mengerjakan|fallback yang tidak boleh/)
            return { text: 'Ketemu 2 template 1 gambar: JJ Smooth 1 Foto dan Jedag Jedug Halus. Mau yang mana?', toolCalls: [] }
         },
         system: 'sys', userText: 'Coba cari template yang jedag jedug smooth tapi cuma 1 gambar', tools
      })
      assert.equal(dispatched.message.conversation, '.capcut cari jedag jedug smooth')
      assert.equal(user.limit, 9)
      assert.ok(!JSON.stringify(chatSent).includes('masih mengerjakan'))
      assert.match(result.answer, /JJ Smooth 1 Foto/)
   } finally { setAgentListener(null); CommandIndex.delete('capcut') }
   // ringkasan tombol/teks string juga tertangkap
   assert.match(summarizeSentMessage('sendButton', { text: 'Pilih:', buttons: [{ text: 'Ya', id: '.x ya' }] }), /tombol: Ya \[id: \.x ya\]/)
   assert.match(summarizeSentMessage('sendText', 'halo dunia'), /text: halo dunia/)
})

test('passive agent: pesan internal dilewati total, sibuk hanya sekali per tugas', async () => {
   const passive = agentPlugins[1]
   const replies = []
   const baseM = () => ({
      chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net', pushName: 'Uji',
      fromMe: false, isGroup: false, type: 'conversation',
      reply: async text => { replies.push(text); return { key: { id: 'r' } } }
   })
   const setting = { agentMode: true, agentStreamThinking: false, prefixes: ['.'] }
   const context = body => ({
      sock: { user: {}, sendMessage: async () => ({ key: { id: 'p1' } }) },
      body, setting, user: { limit: 10 }, db: { requestWrite() {} },
      // Owner mode auto belum login ChatGPT -> backend gateway (mock).
      isPremium: true, isPartner: true, isOwner: true, isPrefix: '.'
   })
   // internal synthetic: no reply at all, even with a command body
   const internalM = baseM()
   Object.defineProperty(internalM, AGENT_INTERNAL_COMMAND, { value: true })
   assert.equal(await passive.run(internalM, { ...context('.capcut cari jedag'), internalAgentCommand: true }), undefined)
   assert.equal(replies.length, 0)

   // busy notice: once per running task, then silent
   const prevGateway = globalThis.aiGateway
   const prevFetch = globalThis.fetch
   globalThis.aiGateway = { apiKey: 'sk-test-123456', model: 'm', endpoint: 'https://gateway.test/v1', apiType: 'chat-completions' }
   let release
   globalThis.fetch = () => new Promise(resolve => {
      release = () => resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'siap' } }] }),
         { headers: { 'content-type': 'application/json' } }))
   })
   try {
      const first = passive.run(baseM(), context('cari template jedag jedug'))
      // wait until the gateway call is in flight
      for (let i = 0; i < 100 && !release; i++) await new Promise(r => setTimeout(r, 10))
      assert.ok(release, 'gateway terpanggil')
      await passive.run(baseM(), context('pesan kedua'))
      await passive.run(baseM(), context('pesan ketiga'))
      assert.equal(replies.filter(t => t.includes('masih mengerjakan')).length, 1)
      release()
      await first
      assert.ok(replies.includes('siap'))
      // busy notice never entered the session as an agent answer
      assert.ok(!JSON.stringify(setting.agentSessions).includes('masih mengerjakan'))
   } finally {
      globalThis.aiGateway = prevGateway
      globalThis.fetch = prevFetch
   }
})

import { createCapcutPlugin } from '../plugins/maker/capcut.js'
import { createAmrenderPlugin } from '../plugins/maker/amrender.js'
import {
   formatFeatureSessionsContext, getActiveFeatureSessions,
   guardDuplicateFeatureCommand, registerFeatureSessionProvider
} from '../lib/feature-sessions.js'

test('reproduksi: sesi capcut rendering + "Render sekarang" -> status, bukan render kedua/batal', async () => {
   const chat = '62811@s.whatsapp.net'
   const capcut = createCapcutPlugin()
   capcut.sessions.set(chat, {
      sender: chat, chat, state: 'rendering', templateId: '7603763810632994101',
      detail: { title: '2 KLIP KECE', photoSlots: 2 }, photos: [{}, {}],
      photoMode: 'normal', prefix: 'R', lastProgress: '🎬 2 KLIP KECE\nTahap: Render di CapCut'
   })
   registerFeatureSessionProvider('capcut-render', capcut.featureSessionInfo)
   const m = { chat, sender: chat, pushName: 'Uji', fromMe: false, isGroup: false, type: 'conversation', body: 'Render sekarang' }
   const setting = { agentMode: true, prefixes: ['R'] }
   const user = { limit: 10, agentMemory: [], agentReminders: [] }

   // Konteks agent tahu sesi + prefix asli R.
   const infos = getActiveFeatureSessions({ m, user, setting, prefix: 'R', body: 'Render sekarang' })
   assert.equal(infos.length, 1)
   assert.equal(infos[0].state, 'rendering')
   assert.equal(infos[0].consumes, true) // milik passive capcut, agent diam
   const context = formatFeatureSessionsContext(infos, 'R')
   assert.match(context, /2 KLIP KECE/)
   assert.match(context, /SEDANG RENDER/)
   assert.match(context, /foto 2\/2/)
   assert.match(context, /Rcapcut status/)
   assert.match(context, /JANGAN menyuruh batal/)

   // Passive capcut menjawab status nyata; passive agent melewatinya total.
   const replies = []
   const replyM = { ...m, reply: async text => { replies.push(text); return { key: { id: 'x' } } } }
   await capcut.handlers[1].run(replyM, {})
   assert.match(replies[0], /sudah berjalan di CapCut/)
   const passive = agentPlugins[1]
   const agentReplies = []
   const agentM = { ...m, reply: async text => { agentReplies.push(text); return { key: { id: 'y' } } } }
   assert.equal(await passive.run(agentM, {
      sock: { user: {}, sendMessage: async () => ({ key: { id: 'p' } }) },
      body: 'Render sekarang', setting, user, db: { requestWrite() {} },
      isPremium: true, isPartner: true, isPrefix: 'R'
   }), undefined)
   assert.equal(agentReplies.length, 0)

   // run_command render/search duplikat TIDAK didispatch; model dapat status.
   CommandIndex.set('capcut', { command: ['capcut', 'ccrender'], hidden: ['cc'], category: 'maker', limit: false, run() {} })
   let dispatched = 0
   setAgentListener({ message: async () => { dispatched++ } })
   try {
      const tools = createAgentTools(ctx({
         m, user, prefix: 'R', prefixes: ['R'],
         featureSessions: () => getActiveFeatureSessions({ m, user, setting, prefix: 'R' })
      }))
      let turn = 0
      const result = await runAgentLoop({
         ask: async messages => {
            turn++
            if (turn === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'run_command', arguments: '{"command":"capcut render 7603763810632994101"}' }] }
            const toolResult = messages.at(-1).content
            assert.match(toolResult, /TIDAK dijalankan/)
            assert.match(toolResult, /SUDAH berjalan/)
            assert.match(toolResult, /JANGAN menyuruh batal/)
            return { text: 'Render *2 KLIP KECE* sudah berjalan di CapCut, hasilnya tetap dikirim ke chat ini.\nSUGGESTIONS: Rcapcut batal | .capcut status', toolCalls: [] }
         },
         system: 'sys', userText: 'Render sekarang', tools
      })
      assert.equal(dispatched, 0)
      assert.match(result.answer, /sudah berjalan/)
      // Saran batal render berjalan diganti status; prefix titik dinormalisasi ke R.
      assert.deepEqual(result.suggestions, ['Rcapcut status'])
      // Guard juga menahan search baru; status/gas/batal tetap boleh lewat.
      assert.match(guardDuplicateFeatureCommand(infos, 'capcut cari jedag', 'R'), /TIDAK dijalankan/)
      assert.equal(guardDuplicateFeatureCommand(infos, 'capcut status', 'R'), null)
      assert.equal(guardDuplicateFeatureCommand(infos, 'capcut batal', 'R'), null)
   } finally { setAgentListener(null); CommandIndex.delete('capcut') }
})

test('sinkron sesi: gas collecting milik fitur saja; ringkasan amrender + busuu masuk konteks', async () => {
   const chat = '62811@s.whatsapp.net'
   const capcut = createCapcutPlugin()
   let confirmed = false
   capcut.sessions.set(chat, {
      sender: chat, chat, state: 'collecting', templateId: '111',
      detail: { title: 'JJ Smooth', photoSlots: 1 }, photos: [{}],
      photoMode: 'normal', prefix: 'R',
      m: { chat, reply: async () => {} }, sock: {}, user: {}, db: null,
      config: { maxConcurrentRenders: 2, sessionTimeoutMs: 60000 },
      tier: 'premium', charged: 0, reservation: { charged: 0, refund() {} }
   })
   registerFeatureSessionProvider('capcut-render', capcut.featureSessionInfo)
   const setting = { agentMode: true, prefixes: ['R'] }
   const user = { limit: 10 }
   const gasM = { chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation', body: 'gas',
      reply: async () => ({ key: { id: 'g' } }) }
   const infos = getActiveFeatureSessions({ m: gasM, user, setting, prefix: 'R', body: 'gas' })
   assert.equal(infos[0].consumes, true)
   // Agent diam untuk gas; fitur asli yang memproses (queueRender gagal
   // akun di mock ini tidak penting — yang dibuktikan: agent tidak dobel).
   const passive = agentPlugins[1]
   assert.equal(await passive.run(gasM, {
      sock: { user: {}, sendMessage: async () => ({ key: { id: 'p' } }) },
      body: 'gas', setting, user, db: { requestWrite() {} },
      isPremium: true, isPartner: true, isPrefix: 'R'
   }), undefined)

   // Amrender collecting + busuu learn: ringkasan konteks lengkap.
   const amrender = createAmrenderPlugin()
   amrender.sessions.set(chat, {
      sender: chat, chat, state: 'collecting', presetUrl: 'https://alight.link/x',
      metadata: { title: 'Preset JJ', slotCount: 3 }, media: [{}], photoMode: 'blur',
      tier: 'premium', config: { maxRes: 1080 }
   })
   registerFeatureSessionProvider('amrender', amrender.featureSessionInfo)
   capcut.sessions.delete(chat)
   const learnUser = { limit: 10, busuuLearn: {
      chatJid: chat, index: 2, expiresAt: Date.now() + 60000,
      lesson: { objectiveTitle: 'Using the present tense', exerciseCount: 16 }
   } }
   const m = { chat, sender: chat, fromMe: false, type: 'conversation', body: 'halo' }
   const all = getActiveFeatureSessions({ m, user: learnUser, setting, prefix: 'R', body: 'halo' })
   const text = formatFeatureSessionsContext(all, 'R')
   assert.match(text, /Render Alight Motion: "Preset JJ".*media 1\/3, mode blur/)
   assert.match(text, /Ramrender status/)
   assert.match(text, /Busuu learn: "Using the present tense".*soal 3\/16/)
   assert.match(text, /Rbusuu batal/)
   // Jawaban learn dikonsumsi busuu; agent tidak dobel.
   assert.equal(all.find(info => info.id === 'busuu-learn').consumes, true)
   assert.match(guardDuplicateFeatureCommand(all, 'busuu learn', 'R'), /TIDAK dijalankan/)
   assert.match(guardDuplicateFeatureCommand(all, 'amrender https://alight.link/y', 'R'), /TIDAK dijalankan/)
   amrender.sessions.delete(chat)
})

import {
   clearButtonEvents, extractButtonEvent, recordButtonEvent
} from '../lib/feature-sessions.js'

test('sinkron SEMUA fitur: provider generik, job DB, chatgpt auto, tombol gas', async () => {
   clearButtonEvents()
   const chat = '62822@s.whatsapp.net'
   const setting = { agentMode: true, prefixes: ['R'], autoDownload: true }
   const m = { chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation', body: 'halo' }
   // Fitur baru apa pun cukup mendaftar provider + startCommands.
   registerFeatureSessionProvider('fitur-baru-uji', ({ prefix = '.' }) => ({
      id: 'fitur-baru-uji', feature: 'Fitur Baru Uji', state: 'job',
      title: 'Task uji berjalan', detail: 'jangan dobel', chat, sameChat: true,
      startCommands: [{ names: ['fiturbaru'], isStart: rest => !/^status\b/i.test(rest) }],
      commands: { status: `${prefix}fiturbaru status` }
   }))
   const user = {
      limit: 10,
      chatgptSession: { v: 1 },
      chatgpt: { autoReply: { chatJid: chat } },
      agentReminders: [{ text: 'minum obat', at: Date.now() + 60000, chat }]
   }
   const db = { jobs: new Map([
      ['j1', { id: 'j1', type: 'mindgrasp', status: 'running', sender: chat, chatJid: chat,
         createdAt: Date.now(), expiresAt: Date.now() + 60000, payload: { tool: 'summarize', input: 'RAHASIA-INPUT' } }],
      ['j2', { id: 'j2', type: 'fitur-masa-depan', status: 'running', sender: chat, chatJid: chat,
         createdAt: Date.now(), expiresAt: Date.now() + 60000, payload: { command: 'masadepan', title: 'Task masa depan' } }],
      ['j3', { id: 'j3', type: 'chatgpt', status: 'running', sender: 'lain@s.whatsapp.net',
         chatJid: 'lain@s.whatsapp.net', createdAt: Date.now(), expiresAt: Date.now() + 60000, payload: { prompt: 'RAHASIA' } }]
   ]) }
   const infos = getActiveFeatureSessions({ m, user, setting, db, prefix: 'R', body: 'halo' })
   const ids = infos.map(info => info.id)
   assert.ok(ids.includes('fitur-baru-uji'))
   assert.ok(ids.includes('mindgrasp'))
   assert.ok(ids.includes('job-fitur-masa-depan')) // tipe job baru otomatis tercakup
   assert.ok(ids.includes('chatgpt-auto'))
   assert.ok(ids.includes('agent-reminders'))
   assert.ok(!ids.includes('chatgpt')) // job orang lain tidak bocor
   const context = formatFeatureSessionsContext(infos, 'R')
   assert.doesNotMatch(context, /RAHASIA/)
   assert.match(context, /ChatGPT auto/)
   // Anti-dobel generik: provider, job dikenal, job masa depan, chatgpt auto.
   assert.match(guardDuplicateFeatureCommand(infos, 'fiturbaru mulai', 'R'), /TIDAK dijalankan/)
   assert.equal(guardDuplicateFeatureCommand(infos, 'fiturbaru status', 'R'), null)
   assert.match(guardDuplicateFeatureCommand(infos, 'ringkas teks ini', 'R'), /Mindgrasp/)
   assert.match(guardDuplicateFeatureCommand(infos, 'masadepan jalan', 'R'), /Task masa depan/)
   assert.match(guardDuplicateFeatureCommand(infos, 'chatgpt halo', 'R'), /ChatGPT auto/)
   assert.equal(guardDuplicateFeatureCommand(infos, 'chatgpt akun', 'R'), null)
   // ChatGPT auto mengonsumsi pesan natural di chatnya.
   assert.equal(infos.find(info => info.id === 'chatgpt-auto').consumes, true)

   // Tombol gas render ditekan selagi sesi rendering aktif -> tercatat,
   // konteks tahu, run_command render/gas yang sama ditahan (tidak
   // eksekusi dobel). Event tombol tanpa sesi aktif tidak memblokir
   // (lihat test/feature-sessions-audit.test.js).
   const capcutTap = createCapcutPlugin()
   capcutTap.sessions.set(chat, {
      sender: chat, chat, state: 'rendering', templateId: '7603763810632994101',
      detail: { title: '2 KLIP KECE', photoSlots: 2 }, photos: [{}, {}],
      photoMode: 'normal', prefix: 'R'
   })
   registerFeatureSessionProvider('capcut-render', capcutTap.featureSessionInfo)
   const tapM = {
      chat, sender: chat, fromMe: false, type: 'interactiveResponseMessage',
      msg: { nativeFlowResponseMessage: { name: 'quick_reply',
         paramsJson: JSON.stringify({ id: 'Rcapcut gas' }) } }
   }
   assert.equal(extractButtonEvent(tapM).id, 'Rcapcut gas')
   const event = recordButtonEvent(tapM, { setting })
   assert.equal(event.featureId, 'capcut-render')
   assert.equal(event.startsTask, true)
   const afterTap = getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'render sekarang' })
   assert.match(formatFeatureSessionsContext(afterTap, 'R'), /task SUDAH dimulai dari tombol/)
   assert.match(guardDuplicateFeatureCommand(afterTap, 'capcut gas', 'R'), /TIDAK dijalankan/)
   assert.match(guardDuplicateFeatureCommand(afterTap, 'capcut render 123456', 'R'), /TIDAK dijalankan/)
   assert.equal(guardDuplicateFeatureCommand(afterTap, 'capcut status', 'R'), null)
   // List + form + saran agent juga tercatat.
   recordButtonEvent({ chat, sender: chat, fromMe: false, type: 'listResponseMessage',
      msg: { singleSelectReply: { selectedRowId: 'Rmenu tools' } } }, { setting })
   recordButtonEvent({ chat, sender: chat, fromMe: false, type: 'interactiveResponseMessage',
      msg: { nativeFlowResponseMessage: { name: 'form_message',
         paramsJson: JSON.stringify({ response: '{"nama":"RAHASIA-FORM"}' }) } } }, { setting })
   recordButtonEvent({ chat, sender: chat, fromMe: false, type: 'interactiveResponseMessage',
      msg: { nativeFlowResponseMessage: { name: 'quick_reply',
         paramsJson: JSON.stringify({ id: 'Cari template 1 foto' }) } } }, { setting })
   const withButtons = formatFeatureSessionsContext(
      getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'lanjut' }), 'R')
   assert.match(withButtons, /Rmenu tools/)
   assert.match(withButtons, /form dikirim pengguna/)
   assert.match(withButtons, /Saran agent/)
   assert.doesNotMatch(withButtons, /RAHASIA-FORM/)
   clearButtonEvents()
})

test('satu pesan satu penangan generik: handled menghentikan passive berikutnya, agent terakhir', async () => {
   await import('../config.js') // globals config (salinan example di verifikasi)
   const { runPlugin, sortPassiveEvents } = await import('../lib/listener.js')
   const order = []
   const feature = { async run() { order.push('fitur'); return true } }
   const observer = { async run() { order.push('observer') } }
   const agent = { agentPassive: true, async run() { order.push('agent'); return true } }
   assert.deepEqual(sortPassiveEvents([agent, feature, observer]), [feature, observer, agent])
   const context = { db: { requestWrite() {} }, sock: { sendText: async () => {} }, handled: false }
   for (const event of sortPassiveEvents([agent, feature, observer])) {
      if (context.handled) break
      await runPlugin(event, { chat: 'x' }, context)
   }
   assert.deepEqual(order, ['fitur'])
   assert.equal(context.handled, true)
})
