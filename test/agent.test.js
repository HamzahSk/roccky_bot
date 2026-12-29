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
