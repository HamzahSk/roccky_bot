import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { askAiGateway, askAiGatewayAgent, isAiGatewayConfigured, AiGatewayError, resetAiGatewayEndpointCache, validateAiApiType } from '../lib/ai-gateway.js'
import { AIFreeSession } from '../lib/scrapers/freeai.js'
import { socialDl, resolveSaveNow } from '../lib/scrapers/aio.js'

// Offline regression tests for the AI gateway + agent. No config.js is
// imported: each test installs its own global.aiGateway and a mock fetch.

const SECRET = 'sk-test-secret-value'
const baseConfig = (overrides = {}) => ({
   apiKey: SECRET,
   model: 'test-model',
   endpoint: 'https://ai-gateway.test/v1',
   apiType: 'chat-completions',
   timeoutMs: 60000,
   maxResponseBytes: 1048576,
   ...overrides
})

const jsonResponse = (data, init = {}) => new Response(JSON.stringify(data), {
   status: 200,
   headers: { 'content-type': 'application/json' },
   ...init
})

const chatReply = content => jsonResponse({ choices: [{ message: { role: 'assistant', content } }] })

const recordingFetch = (handler) => {
   const calls = []
   const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), options })
      return handler(url, options, calls.length)
   }
   return { calls, fetchImpl }
}

const withGatewayConfig = (t, config) => {
   const previous = globalThis.aiGateway
   globalThis.aiGateway = config
   t.after(() => { globalThis.aiGateway = previous })
}

test('chat-completions: request shape, auth header, string and array replies', async () => {
   const { calls, fetchImpl } = recordingFetch(() => chatReply('halo juga'))
   const answer = await askAiGateway(
      [{ role: 'system', content: 'sistem' }, { role: 'user', content: 'halo' }],
      { config: baseConfig(), fetchImpl }
   )
   assert.equal(answer, 'halo juga')
   assert.equal(calls.length, 1)
   assert.equal(calls[0].url, 'https://ai-gateway.test/v1/chat/completions')
   assert.equal(calls[0].options.method, 'POST')
   assert.equal(calls[0].options.headers.Authorization, `Bearer ${SECRET}`)
   assert.equal(calls[0].options.redirect, 'manual')
   assert.ok(calls[0].options.signal instanceof AbortSignal)
   assert.deepEqual(JSON.parse(calls[0].options.body), {
      model: 'test-model',
      messages: [{ role: 'system', content: 'sistem' }, { role: 'user', content: 'halo' }]
   })

   const arrayReply = recordingFetch(() => chatReply([{ type: 'text', text: 'bagian ' }, { type: 'text', text: 'kedua' }]))
   assert.equal(await askAiGateway('halo', { config: baseConfig(), fetchImpl: arrayReply.fetchImpl }), 'bagian kedua')
})

test('responses: request shape, output_text and output content parsing', async () => {
   const config = baseConfig({ apiType: 'responses' })
   const first = recordingFetch(() => jsonResponse({ output_text: 'jawaban responses' }))
   assert.equal(await askAiGateway([{ role: 'user', content: 'halo' }], { config, fetchImpl: first.fetchImpl }), 'jawaban responses')
   assert.equal(first.calls[0].url, 'https://ai-gateway.test/v1/responses')
   assert.deepEqual(JSON.parse(first.calls[0].options.body), {
      model: 'test-model',
      input: [{ role: 'user', content: 'halo' }]
   })

   const second = recordingFetch(() => jsonResponse({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'dari ' }, { type: 'output_text', text: 'output' }] }]
   }))
   assert.equal(await askAiGateway('halo', { config, fetchImpl: second.fetchImpl }), 'dari output')
})

test('endpoint that already ends with the API path is used as-is', async () => {
   const chat = recordingFetch(() => chatReply('ok'))
   await askAiGateway('halo', {
      config: baseConfig({ endpoint: 'https://ai-gateway.test/custom/chat/completions/' }),
      fetchImpl: chat.fetchImpl
   })
   assert.equal(chat.calls[0].url, 'https://ai-gateway.test/custom/chat/completions')

   const responses = recordingFetch(() => jsonResponse({ output_text: 'ok' }))
   await askAiGateway('halo', {
      config: baseConfig({ apiType: 'responses', endpoint: 'https://ai-gateway.test/v1/responses' }),
      fetchImpl: responses.fetchImpl
   })
   assert.equal(responses.calls[0].url, 'https://ai-gateway.test/v1/responses')
})

test('plain HTTP is rejected except on localhost', async () => {
   const { calls, fetchImpl } = recordingFetch(() => chatReply('ok'))
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig({ endpoint: 'http://ai-gateway.test/v1' }), fetchImpl }),
      error => error instanceof AiGatewayError && error.code === 'AI_GATEWAY_INVALID_CONFIG'
   )
   assert.equal(calls.length, 0)
   assert.equal(isAiGatewayConfigured(baseConfig({ endpoint: 'http://203.0.113.10:8080/v1' })), false)

   for (const endpoint of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1']) {
      const local = recordingFetch(() => chatReply('lokal'))
      assert.equal(await askAiGateway('halo', { config: baseConfig({ endpoint }), fetchImpl: local.fetchImpl }), 'lokal')
      assert.equal(local.calls.length, 1)
   }
})

test('empty or placeholder config disables the gateway without fetching', async () => {
   const { calls, fetchImpl } = recordingFetch(() => chatReply('ok'))
   const disabled = [
      undefined,
      null,
      {},
      baseConfig({ apiKey: '' }),
      baseConfig({ apiKey: 'your-api-key' }),
      baseConfig({ model: '' }),
      baseConfig({ model: 'your-model' }),
      baseConfig({ endpoint: '' }),
      baseConfig({ endpoint: 'https://example.com/v1' })
   ]
   for (const config of disabled) {
      assert.equal(isAiGatewayConfigured(config), false, JSON.stringify(config))
      await assert.rejects(
         askAiGateway('halo', { config, fetchImpl }),
         error => error instanceof AiGatewayError && error.code === 'AI_GATEWAY_NOT_CONFIGURED'
      )
   }
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig({ apiType: 'grpc' }), fetchImpl }),
      error => error instanceof AiGatewayError && error.code === 'AI_GATEWAY_INVALID_CONFIG'
   )
   assert.equal(calls.length, 0)
})

test('timeout and oversized responses fail without leaking the apiKey', async () => {
   const hanging = (url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
   })
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig({ timeoutMs: 20 }), fetchImpl: hanging }),
      error => error.code === 'AI_GATEWAY_TIMEOUT' && !error.message.includes(SECRET)
   )

   const oversized = recordingFetch(() => jsonResponse({ choices: [{ message: { content: 'x'.repeat(500) } }] }))
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig({ maxResponseBytes: 64 }), fetchImpl: oversized.fetchImpl }),
      error => error.code === 'AI_GATEWAY_RESPONSE_TOO_LARGE' && !error.message.includes(SECRET)
   )
})

test('provider and network errors never echo the apiKey', async () => {
   const unauthorized = recordingFetch(() => new Response(`bad key ${SECRET}`, { status: 401 }))
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig(), fetchImpl: unauthorized.fetchImpl }),
      error => error.code === 'AI_GATEWAY_HTTP_401' && !error.message.includes(SECRET)
   )

   const redirect = recordingFetch(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } }))
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig(), fetchImpl: redirect.fetchImpl }),
      error => error.code === 'AI_GATEWAY_HTTP_302'
   )

   const network = async () => { throw new Error(`connect failed with ${SECRET}`) }
   await assert.rejects(
      askAiGateway('halo', { config: baseConfig(), fetchImpl: network }),
      error => error.code === 'AI_GATEWAY_NETWORK' && !error.message.includes(SECRET)
   )
})

test('custom endpoint: full path inferred in auto, explicit type swaps suffix without duplicating', async () => {
   resetAiGatewayEndpointCache()
   // Full Responses path + no apiType -> Responses body to that exact path.
   const inferred = recordingFetch(() => jsonResponse({ output_text: 'ok' }))
   await askAiGateway('halo', {
      config: baseConfig({ apiType: undefined, endpoint: 'https://custom.test/api/v9/responses/' }),
      fetchImpl: inferred.fetchImpl
   })
   assert.equal(inferred.calls[0].url, 'https://custom.test/api/v9/responses')
   assert.deepEqual(JSON.parse(inferred.calls[0].options.body).input, [{ role: 'user', content: 'halo' }])

   // Explicit chat against a full Responses endpoint: suffix swapped, body
   // is Chat Completions, and the segment is never doubled. This mismatch
   // (full path used as-is with the other body shape) was the live 404.
   const swapped = recordingFetch(() => chatReply('ok'))
   await askAiGateway('halo', {
      config: baseConfig({ apiType: 'chat', endpoint: 'https://swap.test/v1/responses' }),
      fetchImpl: swapped.fetchImpl
   })
   assert.equal(swapped.calls[0].url, 'https://swap.test/v1/chat/completions')
   assert.ok(Array.isArray(JSON.parse(swapped.calls[0].options.body).messages))

   const swappedBack = recordingFetch(() => jsonResponse({ output_text: 'ok' }))
   await askAiGateway('halo', {
      config: baseConfig({ apiType: 'responses', endpoint: 'https://swap2.test/v1/chat/completions' }),
      fetchImpl: swappedBack.fetchImpl
   })
   assert.equal(swappedBack.calls[0].url, 'https://swap2.test/v1/responses')

   assert.equal(validateAiApiType('auto'), 'auto')
   assert.equal(validateAiApiType('chat'), 'chat-completions')
   assert.equal(validateAiApiType('responses'), 'responses')
})

test('auto: HTTP 404 tries the other shape once and remembers the winner', async () => {
   resetAiGatewayEndpointCache()
   const config = baseConfig({ apiType: 'auto', endpoint: 'https://auto.test/v1' })
   const first = recordingFetch(url => String(url).endsWith('/responses')
      ? jsonResponse({ output_text: 'dari responses' })
      : new Response('{"error":"not found"}', { status: 404 }))
   assert.equal(await askAiGateway('halo', { config, fetchImpl: first.fetchImpl }), 'dari responses')
   assert.deepEqual(first.calls.map(call => call.url), [
      'https://auto.test/v1/chat/completions',
      'https://auto.test/v1/responses'
   ])
   // Remembered for this process: the next call goes straight to Responses.
   const second = recordingFetch(() => jsonResponse({ output_text: 'lagi' }))
   assert.equal(await askAiGateway('halo', { config, fetchImpl: second.fetchImpl }), 'lagi')
   assert.deepEqual(second.calls.map(call => call.url), ['https://auto.test/v1/responses'])
   resetAiGatewayEndpointCache()
})

test('explicit apiType is never switched on 404; error names path/status/snippet without the key', async () => {
   const { calls, fetchImpl } = recordingFetch(() =>
      new Response(`{"error":{"message":"model missing for ${SECRET}"}}`, { status: 404 }))
   await assert.rejects(
      askAiGateway('halo', {
         config: baseConfig({ apiType: 'chat-completions', endpoint: 'https://explicit.test/v1' }),
         fetchImpl
      }),
      error => error.code === 'AI_GATEWAY_HTTP_404'
         && error.status === 404
         && error.url === 'explicit.test/v1/chat/completions'
         && /explicit\.test\/v1\/chat\/completions HTTP 404/.test(error.message)
         && /model missing/.test(error.message)
         && /apiType ke auto/.test(error.message)
         && !error.message.includes(SECRET)
   )
   assert.equal(calls.length, 1)
})

test('auto: both shapes 404 reports both attempts', async () => {
   resetAiGatewayEndpointCache()
   const { calls, fetchImpl } = recordingFetch(() => new Response('nope', { status: 404 }))
   await assert.rejects(
      askAiGateway('halo', {
         config: baseConfig({ apiType: 'auto', endpoint: 'https://both404.test/v2' }),
         fetchImpl
      }),
      error => error.code === 'AI_GATEWAY_HTTP_404'
         && error.attempts.length === 2
         && /chat-completions both404\.test\/v2\/chat\/completions HTTP 404/.test(error.message)
         && /responses both404\.test\/v2\/responses HTTP 404/.test(error.message)
   )
   assert.equal(calls.length, 2)
   resetAiGatewayEndpointCache()
})

test('agent tool-calling: chat tool_calls and responses function_call + tool input conversion', async () => {
   const tools = [{
      type: 'function',
      function: { name: 'get_time', description: 'waktu', parameters: { type: 'object', properties: {} } }
   }]
   const chat = recordingFetch(() => jsonResponse({
      choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_time', arguments: '{}' } }] } }]
   }))
   const chatTurn = await askAiGatewayAgent('jam berapa', {
      config: baseConfig({ endpoint: 'https://tools-chat.test/v1' }), fetchImpl: chat.fetchImpl, tools
   })
   assert.deepEqual(chatTurn.toolCalls, [{ id: 'c1', name: 'get_time', arguments: '{}' }])
   assert.equal(JSON.parse(chat.calls[0].options.body).tool_choice, 'auto')

   // Second Responses turn: prior assistant tool_calls + tool result must be
   // converted to function_call / function_call_output input items.
   const responses = recordingFetch(() => jsonResponse({
      output: [{ type: 'function_call', call_id: 'c2', name: 'get_time', arguments: '{}' }]
   }))
   const responsesTurn = await askAiGatewayAgent([
      { role: 'user', content: 'jam berapa' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_time', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '10:00' }
   ], {
      config: baseConfig({ apiType: 'responses', endpoint: 'https://tools-resp.test/v1' }),
      fetchImpl: responses.fetchImpl, tools
   })
   assert.deepEqual(responsesTurn.toolCalls, [{ id: 'c2', name: 'get_time', arguments: '{}' }])
   const body = JSON.parse(responses.calls[0].options.body)
   assert.deepEqual(body.input, [
      { role: 'user', content: 'jam berapa' },
      { type: 'function_call', call_id: 'c1', name: 'get_time', arguments: '{}' },
      { type: 'function_call_output', call_id: 'c1', output: '10:00' }
   ])
   assert.deepEqual(body.tools, [{ type: 'function', name: 'get_time', description: 'waktu', parameters: { type: 'object', properties: {} } }])
})

test('AIFreeSession keeps history, stays silent unconfigured, refuses media', async t => {
   const session = AIFreeSession.getSession('gateway-session-test')
   t.after(() => session.clearSession())
   const { calls, fetchImpl } = recordingFetch((url, options) => {
      const body = JSON.parse(options.body)
      return chatReply(`balas:${body.messages.at(-1).content}`)
   })
   const config = baseConfig()
   assert.equal(await session.ask('satu', { system: 'sistem', config, fetchImpl }), 'balas:satu')
   assert.equal(await session.ask('dua', { system: 'sistem', config, fetchImpl }), 'balas:dua')
   assert.deepEqual(session.conversationHistory, [
      { role: 'user', content: 'satu' },
      { role: 'assistant', content: 'balas:satu' },
      { role: 'user', content: 'dua' },
      { role: 'assistant', content: 'balas:dua' }
   ])
   // The system prompt is sent per request but never stored in history.
   assert.equal(JSON.parse(calls[1].options.body).messages[0].role, 'system')

   const unconfigured = AIFreeSession.getSession('gateway-unconfigured-test')
   t.after(() => unconfigured.clearSession())
   assert.equal(await unconfigured.ask('halo', { config: baseConfig({ apiKey: '' }), fetchImpl }), null)
   assert.equal(calls.length, 2)

   await assert.rejects(
      session.ask('halo', { buffer: Buffer.from('x'), name: 'x.png', mime: 'image/png' }),
      TypeError
   )
   assert.equal(calls.length, 2)
})

test('aio downloader uses HTTPS only and falls back without the plaintext proxy', async t => {
   const urls = []
   t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
      urls.push(String(url))
      if (String(url).includes('anydownloader.com'))
         throw new Error('blocked')
      if (options.method !== 'POST')
         return new Response('<script>window.app_data = {"ajax_url":"https://thevidsave.com/wp-admin/admin-ajax.php","nonce":"n1"};</script>', {
            headers: { 'content-type': 'text/html' }
         })
      return jsonResponse({
         success: true,
         data: {
            title: 'Video Uji',
            download_links: [{ url: 'https://cdn.test/video.mp4', quality: '720p', ext: 'mp4', type: 'video' }]
         }
      })
   })
   const result = await socialDl('https://social.test/watch/1')
   assert.equal(result.success, true)
   assert.equal(result.result.source, 'thevidsave-fallback')
   assert.ok(urls.length >= 2)
   for (const url of urls) assert.ok(url.startsWith('https://'), url)

   assert.deepEqual(await resolveSaveNow('https://social.test/watch/1', 'https://cdn.test/video.mp4'), {
      status: 200, success: true, downloadUrl: 'https://cdn.test/video.mp4'
   })
})

test('agent and gateway sources contain no code execution or plaintext proxy', async () => {
   const files = [
      'plugins/ai/agent.js',
      'lib/agent.js',
      'plugins/ai/text-generation.js',
      'lib/ai-gateway.js',
      'lib/scrapers/freeai.js',
      'lib/scrapers/aio.js'
   ]
   for (const file of files) {
      const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8')
      assert.doesNotMatch(source, /EXECUTE_CODE|executeCode|new Function|\beval\s*\(/, file)
      assert.doesNotMatch(source, /212\.132\.|93\.115\.|11584|\/proxy\?url=/, file)
      assert.doesNotMatch(source, /http:\/\/(?!localhost|127\.0\.0\.1|\[::1\])/, file)
   }
})

const sseResponse = events => new Response(
   events.map(event => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''),
   { headers: { 'content-type': 'text/event-stream' } })

test('streaming chat: reasoning_content realtime + content + tool_calls incremental', async () => {
   const thinkingSeen = []
   const { calls, fetchImpl } = recordingFetch(() => sseResponse([
      { choices: [{ delta: { reasoning_content: 'Pikirkan ' } }] },
      { choices: [{ delta: { reasoning_content: 'dulu…' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'calc', arguments: '{"ex' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'pression":"1+1"}' } }] } }] },
      '[DONE]'
   ]))
   const turn = await askAiGatewayAgent('hitung', {
      config: baseConfig({ endpoint: 'https://stream-chat.test/v1' }),
      fetchImpl,
      tools: [{ type: 'function', function: { name: 'calc', description: 'x', parameters: { type: 'object', properties: {} } } }],
      onThinking: thinking => thinkingSeen.push(thinking)
   })
   assert.equal(JSON.parse(calls[0].options.body).stream, true)
   assert.deepEqual(thinkingSeen, ['Pikirkan ', 'Pikirkan dulu…'])
   assert.equal(turn.thinking, 'Pikirkan dulu…')
   assert.deepEqual(turn.toolCalls, [{ id: 'c1', name: 'calc', arguments: '{"expression":"1+1"}' }])
})

test('streaming responses: reasoning summary delta + output text + function call', async () => {
   const thinkingSeen = []
   const { calls, fetchImpl } = recordingFetch(() => sseResponse([
      { type: 'response.reasoning_summary_text.delta', delta: 'Rencana: ' },
      { type: 'response.reasoning_summary_text.delta', delta: 'jawab singkat.' },
      { type: 'response.output_text.delta', delta: 'Halo ' },
      { type: 'response.output_text.delta', delta: 'dunia' },
      { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Halo dunia' }] }] } }
   ]))
   const turn = await askAiGatewayAgent('halo', {
      config: baseConfig({ apiType: 'responses', endpoint: 'https://stream-resp.test/v1' }),
      fetchImpl,
      onThinking: thinking => thinkingSeen.push(thinking)
   })
   const body = JSON.parse(calls[0].options.body)
   assert.equal(body.stream, true)
   assert.deepEqual(body.reasoning, { summary: 'auto' })
   assert.deepEqual(thinkingSeen, ['Rencana: ', 'Rencana: jawab singkat.'])
   assert.equal(turn.text, 'Halo dunia')
})

test('streaming tanpa reasoning: thinking kosong, tidak dikarang', async () => {
   const thinkingSeen = []
   const { fetchImpl } = recordingFetch(() => sseResponse([
      { choices: [{ delta: { content: 'langsung jawab' } }] },
      '[DONE]'
   ]))
   const turn = await askAiGatewayAgent('halo', {
      config: baseConfig({ endpoint: 'https://stream-plain.test/v1' }),
      fetchImpl,
      onThinking: thinking => thinkingSeen.push(thinking)
   })
   assert.equal(turn.text, 'langsung jawab')
   assert.equal(turn.thinking, '')
   assert.deepEqual(thinkingSeen, [])
})

test('stream ditolak 400: fallback non-streaming sekali', async () => {
   const { calls, fetchImpl } = recordingFetch((url, options, count) => count === 1
      ? new Response('{"error":"stream unsupported"}', { status: 400 })
      : chatReply('dari fallback'))
   const turn = await askAiGatewayAgent('halo', {
      config: baseConfig({ endpoint: 'https://stream-reject.test/v1' }),
      fetchImpl,
      onThinking: () => {}
   })
   assert.equal(turn.text, 'dari fallback')
   assert.equal(calls.length, 2)
   assert.equal(JSON.parse(calls[0].options.body).stream, true)
   assert.equal(JSON.parse(calls[1].options.body).stream, undefined)
})

test('streamThinking false: tidak stream sama sekali', async () => {
   const { calls, fetchImpl } = recordingFetch(() => chatReply('biasa'))
   const turn = await askAiGatewayAgent('halo', {
      config: baseConfig({ endpoint: 'https://no-stream.test/v1', streamThinking: false }),
      fetchImpl,
      onThinking: () => assert.fail('onThinking tidak boleh dipanggil')
   })
   assert.equal(turn.text, 'biasa')
   assert.equal(JSON.parse(calls[0].options.body).stream, undefined)
})

test('batal menghentikan stream (abort)', async () => {
   const controller = new AbortController()
   const fetchImpl = async (url, options) => new Response(new ReadableStream({
      start(stream) {
         stream.enqueue(new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'mulai…' } }] })}\n\n`))
         options.signal.addEventListener('abort', () => stream.error(new DOMException('aborted', 'AbortError')))
      }
   }), { headers: { 'content-type': 'text/event-stream' } })
   const seen = []
   await assert.rejects(
      askAiGatewayAgent('halo', {
         config: baseConfig({ endpoint: 'https://stream-abort.test/v1' }),
         fetchImpl,
         signal: controller.signal,
         onThinking: thinking => { seen.push(thinking); controller.abort() }
      }),
      error => error.code === 'AI_GATEWAY_ABORTED'
   )
   assert.deepEqual(seen, ['mulai…'])
})
