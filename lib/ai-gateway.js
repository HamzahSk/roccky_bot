import { positiveInt } from './runtime.js'

// Minimal OpenAI-compatible AI gateway client.
//
// Configuration comes from `global.aiGateway` (see config.js.example):
//   { apiKey, model, endpoint, apiType, timeoutMs, maxResponseBytes,
//     streamThinking }
// The owner may override model/endpoint/apiType at runtime via chat commands
// (setAiGatewayOverrides, persisted in the database setting by
// lib/owner-settings.js). The apiKey is never overridable: it only ever
// comes from the local config.js and is never stored in the database.
// `endpoint` may be a base URL or a full Chat Completions / Responses URL.
// `apiType` is `auto` (default), `chat`/`chat-completions`, or `responses`.
// Auto infers a full endpoint path and, only on HTTP 404, tries the other
// API shape once; the successful shape is remembered for this process.
// An explicit apiType is honored exactly (a mismatched standard suffix is
// swapped to that type) and is never silently switched on failure.
//
// Safety contract:
// - HTTPS only, except plain HTTP to localhost / 127.0.0.1 / [::1] for local
//   development gateways.
// - Empty or placeholder apiKey/model/endpoint, or an unknown apiType, means
//   the gateway is disabled: callers get a typed configuration error and no
//   network request is made. Passive callers (the agent) check
//   `isAiGatewayConfigured()` first and stay silent instead of spamming the
//   chat with configuration errors.
// - Requests are time-bounded and response bodies are size-bounded while
//   streaming, never buffered without a cap.
// - HTTP errors name the host+path, status, and a short sanitized provider
//   body snippet; they never echo the apiKey or request headers.

export const AI_GATEWAY_NOT_CONFIGURED = 'AI_GATEWAY_NOT_CONFIGURED'
export const AI_GATEWAY_INVALID_CONFIG = 'AI_GATEWAY_INVALID_CONFIG'

export class AiGatewayError extends Error {
   constructor(message, code, details = {}) {
      super(message)
      this.name = 'AiGatewayError'
      this.code = code
      Object.assign(this, details)
   }
}

const API_TYPE_ALIASES = new Map([
   ['auto', 'auto'],
   ['chat', 'chat-completions'],
   ['chat-completions', 'chat-completions'],
   ['chat_completions', 'chat-completions'],
   ['chatcompletions', 'chat-completions'],
   ['completions', 'chat-completions'],
   ['response', 'responses'],
   ['responses', 'responses']
])
const normalizeApiType = value => API_TYPE_ALIASES.get(String(value ?? '').trim().toLowerCase()) || null
const apiPath = apiType => apiType === 'responses' ? 'responses' : 'chat/completions'
// Successful auto-detected shape per endpoint+model, for this process only.
// Explicit configuration changes produce a different key (or clear it via
// setAiGatewayOverrides), so a remembered shape cannot override the owner.
const autoShapeCache = new Map()
export const resetAiGatewayEndpointCache = () => autoShapeCache.clear()
const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const PLACEHOLDER_VALUE = /^(?:your[-_ ].*|insert[-_ ].*|replace[-_ ].*|change[-_ ]?me.*|placeholder.*|xxx+|example|todo\b.*|<[^>]*>|\.{3,}|sk-\.{3,})$/i
const MAX_TOTAL_MESSAGE_CHARS = 64 * 1024

const configError = (message, code = AI_GATEWAY_NOT_CONFIGURED) => new AiGatewayError(message, code)

// Runtime overrides registered by lib/owner-settings.js (owner commands).
// Only model/endpoint/apiType may be overridden; anything else (above all
// apiKey) is dropped here so a database value can never inject a credential.
let gatewayOverrides = {}
export const setAiGatewayOverrides = (overrides = {}) => {
   resetAiGatewayEndpointCache()
   gatewayOverrides = {}
   for (const field of ['model', 'endpoint', 'apiType'])
      if (typeof overrides?.[field] === 'string' && overrides[field].trim())
         gatewayOverrides[field] = overrides[field].trim()
   return { ...gatewayOverrides }
}
export const getAiGatewayOverrides = () => ({ ...gatewayOverrides })

// Effective raw config: config.js values with owner overrides on top.
// An explicitly passed config object bypasses overrides (used by tests).
const effectiveRawConfig = raw => raw !== undefined
   ? raw
   : { ...(globalThis.aiGateway || {}), ...gatewayOverrides }

const requiredValue = (value, field) => {
   if (typeof value !== 'string' || !value.trim() || PLACEHOLDER_VALUE.test(value.trim()))
      throw configError(`AI gateway is not configured: global.aiGateway.${field} is empty or a placeholder.`)
   return value.trim()
}

const parseEndpoint = endpoint => {
   let url
   try {
      url = new URL(endpoint)
   } catch {
      throw configError('AI gateway configuration is invalid: global.aiGateway.endpoint is not a valid URL.', AI_GATEWAY_INVALID_CONFIG)
   }
   if (url.username || url.password || url.search || url.hash)
      throw configError('AI gateway configuration is invalid: the endpoint must not contain credentials, a query string, or a fragment.', AI_GATEWAY_INVALID_CONFIG)
   const host = url.hostname.toLowerCase()
   if (host === 'example.com' || host === 'example.org' || host === 'example.net' || host.endsWith('.example'))
      throw configError('AI gateway is not configured: global.aiGateway.endpoint is still a placeholder.')
   if (url.protocol === 'http:') {
      if (!LOCAL_HTTP_HOSTS.has(host))
         throw configError('AI gateway configuration is invalid: plain HTTP endpoints are only allowed for localhost; use HTTPS.', AI_GATEWAY_INVALID_CONFIG)
   } else if (url.protocol !== 'https:') {
      throw configError('AI gateway configuration is invalid: the endpoint must use HTTPS (or HTTP on localhost).', AI_GATEWAY_INVALID_CONFIG)
   }
   const path = url.pathname.replace(/\/+$/, '')
   const suffix = path.match(/\/(chat\/completions|responses)$/)
   return {
      url,
      basePath: suffix ? path.slice(0, -suffix[0].length) : path,
      inferredApiType: suffix ? (suffix[1] === 'responses' ? 'responses' : 'chat-completions') : null
   }
}

const endpointForType = (parsed, apiType) => {
   const url = new URL(parsed.url)
   url.pathname = `${parsed.basePath}/${apiPath(apiType)}`
   return url.toString()
}

const resolveEndpoint = (endpoint, apiType) => endpointForType(parseEndpoint(endpoint), apiType)

// Returns the normalized configuration or throws AiGatewayError. The returned
// object contains the apiKey: never log it or send it to a chat. `candidates`
// is the ordered attempt list: one entry for an explicit apiType, or the
// inferred/default shape plus the other shape for `auto` (404 fallback).
export const resolveAiGatewayConfig = raw => {
   raw = effectiveRawConfig(raw)
   if (!raw || typeof raw !== 'object')
      throw configError('AI gateway is not configured: global.aiGateway is missing.')
   const requestedApiType = raw.apiType == null || String(raw.apiType).trim() === ''
      ? 'auto'
      : normalizeApiType(raw.apiType)
   if (!requestedApiType)
      throw configError("AI gateway configuration is invalid: global.aiGateway.apiType must be 'auto', 'chat'/'chat-completions', or 'responses'.", AI_GATEWAY_INVALID_CONFIG)
   const apiKey = requiredValue(raw.apiKey, 'apiKey')
   const model = requiredValue(raw.model, 'model')
   const endpoint = requiredValue(raw.endpoint, 'endpoint')
   const parsed = parseEndpoint(endpoint)
   const explicitApiType = requestedApiType !== 'auto'
   const cacheKey = `${parsed.url.origin}${parsed.basePath}\n${model}`
   const firstApiType = explicitApiType
      ? requestedApiType
      : autoShapeCache.get(cacheKey) || parsed.inferredApiType || 'chat-completions'
   const candidateTypes = explicitApiType
      ? [firstApiType]
      : [firstApiType, firstApiType === 'responses' ? 'chat-completions' : 'responses']
   const candidates = candidateTypes.map(apiType => ({ apiType, url: endpointForType(parsed, apiType) }))
   return {
      apiKey,
      model,
      apiType: firstApiType,
      requestedApiType,
      explicitApiType,
      endpoint,
      url: candidates[0].url,
      candidates,
      cacheKey,
      timeoutMs: positiveInt(raw.timeoutMs, 60000, 300000),
      maxResponseBytes: positiveInt(raw.maxResponseBytes, 1048576, 16 * 1024 * 1024),
      // Realtime provider thinking (SSE reasoning deltas) for the agent.
      // Default on; owner may turn it off in config or via .agent thinking.
      streamThinking: raw.streamThinking !== false
   }
}

export const isAiGatewayConfigured = raw => {
   try {
      resolveAiGatewayConfig(raw)
      return true
   } catch {
      return false
   }
}

// --- Owner-command validators (same rules as resolveAiGatewayConfig) ---
export const validateAiModel = value => {
   const model = typeof value === 'string' ? value.trim() : ''
   if (!model || model.length > 128 || /[\s\u0000-\u001f\u007f]/.test(model) || PLACEHOLDER_VALUE.test(model))
      throw configError('Nama model tidak valid: 1-128 karakter, tanpa spasi/karakter kontrol, dan bukan placeholder.', AI_GATEWAY_INVALID_CONFIG)
   return model
}

export const validateAiApiType = value => {
   const apiType = typeof value === 'string' ? normalizeApiType(value) : null
   if (!apiType)
      throw configError("apiType harus 'auto', 'chat'/'chat-completions', atau 'responses'.", AI_GATEWAY_INVALID_CONFIG)
   return apiType
}

export const validateAiEndpoint = value => {
   const endpoint = typeof value === 'string' ? value.trim() : ''
   if (!endpoint || endpoint.length > 512 || /[\s\u0000-\u001f\u007f]/.test(endpoint))
      throw configError('Endpoint tidak valid: URL HTTPS (http hanya localhost), tanpa kredensial/query/fragment.', AI_GATEWAY_INVALID_CONFIG)
   resolveEndpoint(endpoint, 'chat-completions') // throws on any rule violation
   return endpoint
}

const fieldStatus = (field, overrides) => {
   const overridden = field in overrides
   const value = overridden ? overrides[field] : globalThis.aiGateway?.[field]
   return { value: typeof value === 'string' ? value.trim() : '', source: overridden ? 'override command' : 'config.js' }
}

const endpointDisplay = endpoint => {
   try {
      const url = new URL(endpoint)
      return `${url.host}${url.pathname.replace(/\/+$/, '')}`
   } catch { return endpoint ? '(endpoint tidak valid)' : '(belum diatur)' }
}

// Safe status for owner chats: never includes the apiKey value, and the
// endpoint is reduced to host+path.
export const aiGatewayStatus = () => {
   const overrides = getAiGatewayOverrides()
   const apiKey = globalThis.aiGateway?.apiKey
   const apiKeyConfigured = typeof apiKey === 'string' && !!apiKey.trim() && !PLACEHOLDER_VALUE.test(apiKey.trim())
   const model = fieldStatus('model', overrides)
   const endpoint = fieldStatus('endpoint', overrides)
   const apiTypeField = fieldStatus('apiType', overrides)
   const apiType = { value: normalizeApiType(apiTypeField.value) || apiTypeField.value || 'auto', source: apiTypeField.value ? apiTypeField.source : 'default' }
   const missing = []
   if (!apiKeyConfigured) missing.push('apiKey (isi di config.js lokal; tidak bisa diatur lewat chat)')
   if (!model.value || PLACEHOLDER_VALUE.test(model.value)) missing.push('model (config.js atau command setmodel)')
   let endpointOk = true
   try { validateAiEndpoint(endpoint.value) } catch { endpointOk = false }
   if (!endpointOk) missing.push('endpoint (config.js atau command setendpoint)')
   if (!normalizeApiType(apiType.value)) missing.push('apiType (config.js atau command setapitype)')
   return {
      configured: isAiGatewayConfigured(),
      apiKeyConfigured,
      model,
      endpoint: { display: endpointDisplay(endpoint.value), source: endpoint.source },
      apiType,
      streamThinking: globalThis.aiGateway?.streamThinking !== false,
      overrides,
      missing
   }
}

const normalizeMessages = messages => {
   const list = typeof messages === 'string' ? [{ role: 'user', content: messages }] : messages
   if (!Array.isArray(list) || !list.length)
      throw new TypeError('AI gateway messages must be a non-empty array.')
   let total = 0
   return list.map(message => {
      const role = message?.role
      const content = message?.content
      if (role === 'tool') {
         if (typeof content !== 'string' || typeof message.tool_call_id !== 'string')
            throw new TypeError('AI gateway tool messages need tool_call_id and text content.')
         total += content.length
         if (total > MAX_TOTAL_MESSAGE_CHARS) throw new TypeError('AI gateway messages exceed the maximum total length.')
         return { role, tool_call_id: message.tool_call_id, content }
      }
      // Multimodal user content: [{type:'text',text},{type:'image_url',
      // image_url:{url}}] — vision models (e.g. Nemotron VL) read the
      // quoted/sent image or sticker. Data URIs are size-capped and do
      // not count toward the text budget.
      if (Array.isArray(content)) {
         if (role !== 'user') throw new TypeError('AI gateway multimodal content is user-only.')
         let images = 0
         const parts = content.map(part => {
            if (part?.type === 'text' && typeof part.text === 'string') {
               total += part.text.length
               return { type: 'text', text: part.text }
            }
            const url = part?.type === 'image_url' ? part.image_url?.url : ''
            if (typeof url === 'string' && /^(data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+|https:\/\/[^\s]+)$/.test(url)
                && url.length <= 6_000_000 && ++images <= 4)
               return { type: 'image_url', image_url: { url } }
            throw new TypeError('AI gateway image parts need a capped data:image or https URL (max 4).')
         })
         if (total > MAX_TOTAL_MESSAGE_CHARS) throw new TypeError('AI gateway messages exceed the maximum total length.')
         return { role, content: parts }
      }
      if (!['system', 'user', 'assistant'].includes(role) || (typeof content !== 'string' && !Array.isArray(message?.tool_calls)))
         throw new TypeError('AI gateway messages need a system/user/assistant role and text content.')
      total += (content || '').length
      if (total > MAX_TOTAL_MESSAGE_CHARS)
         throw new TypeError('AI gateway messages exceed the maximum total length.')
      const out = { role, content: content || '' }
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) out.tool_calls = message.tool_calls
      return out
   })
}

const textFromParts = parts => {
   if (typeof parts === 'string') return parts
   if (!Array.isArray(parts)) return ''
   return parts
      .map(part => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
}

const extractText = (data, apiType) => {
   if (apiType === 'responses') {
      if (typeof data?.output_text === 'string' && data.output_text.trim()) return data.output_text
      const fromOutput = (Array.isArray(data?.output) ? data.output : [])
         .map(item => textFromParts(item?.content))
         .join('')
      return fromOutput
   }
   const choice = Array.isArray(data?.choices) ? data.choices[0] : null
   return textFromParts(choice?.message?.content) || (typeof choice?.text === 'string' ? choice.text : '')
}

const readBoundedBody = async (response, maxResponseBytes) => {
   const declared = Number(response.headers?.get?.('content-length'))
   if (Number.isFinite(declared) && declared > maxResponseBytes) {
      await response.body?.cancel?.().catch(() => {})
      throw new AiGatewayError('AI gateway response exceeds the configured size limit.', 'AI_GATEWAY_RESPONSE_TOO_LARGE')
   }
   if (!response.body?.getReader) {
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > maxResponseBytes)
         throw new AiGatewayError('AI gateway response exceeds the configured size limit.', 'AI_GATEWAY_RESPONSE_TOO_LARGE')
      return buffer.toString('utf8')
   }
   const reader = response.body.getReader()
   const chunks = []
   let size = 0
   try {
      for (;;) {
         const { done, value } = await reader.read()
         if (done) break
         size += value.length
         if (size > maxResponseBytes) {
            await reader.cancel().catch(() => {})
            throw new AiGatewayError('AI gateway response exceeds the configured size limit.', 'AI_GATEWAY_RESPONSE_TOO_LARGE')
         }
         chunks.push(Buffer.from(value))
      }
   } finally {
      reader.releaseLock?.()
   }
   return Buffer.concat(chunks, size).toString('utf8')
}

const displayUrl = url => {
   try {
      const parsed = new URL(url)
      return `${parsed.host}${parsed.pathname}`
   } catch { return '(endpoint tidak valid)' }
}

const sanitizeSnippet = (text, apiKey) => {
   let out = String(text || '')
   if (apiKey) out = out.split(apiKey).join('[redacted]')
   out = out
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
      .replace(/\bsk-[A-Za-z0-9._-]{8,}\b/g, '[redacted]')
      .replace(/("(?:api[_-]?key|authorization|token)"\s*:\s*")[^"]*(")/gi, '$1[redacted]$2')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
   return out.slice(0, 300)
}

// Read only a small prefix of an error body for diagnostics, then cancel the
// rest: provider errors can be arbitrarily large and may echo request data.
const readErrorSnippet = async (response, apiKey) => {
   try {
      if (!response.body?.getReader) {
         const buffer = Buffer.from(await response.arrayBuffer())
         return sanitizeSnippet(buffer.subarray(0, 4096).toString('utf8'), apiKey)
      }
      const reader = response.body.getReader()
      const chunks = []
      let size = 0
      try {
         while (size < 4096) {
            const { done, value } = await reader.read()
            if (done) break
            chunks.push(Buffer.from(value).subarray(0, 4096 - size))
            size += Math.min(value.length, 4096 - size)
         }
      } finally {
         await reader.cancel().catch(() => {})
         reader.releaseLock?.()
      }
      return sanitizeSnippet(Buffer.concat(chunks).toString('utf8'), apiKey)
   } catch {
      return ''
   }
}

// Responses API input items differ from Chat Completions messages for tool
// turns: assistant tool_calls become function_call items and tool results
// become function_call_output items. Sending chat-shaped tool messages to
// /responses is rejected by strict providers.
const responsesInput = messages => {
   const input = []
   for (const message of messages) {
      if (message.role === 'tool') {
         input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content })
         continue
      }
      if (Array.isArray(message.content)) {
         input.push({ role: message.role, content: message.content.map(part => part.type === 'image_url'
            ? { type: 'input_image', image_url: part.image_url.url }
            : { type: 'input_text', text: part.text }) })
      } else if (message.content) input.push({ role: message.role, content: message.content })
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : [])
         if (call?.function?.name)
            input.push({
               type: 'function_call',
               call_id: call.id || `call_${input.length}`,
               name: call.function.name,
               arguments: typeof call.function.arguments === 'string'
                  ? call.function.arguments
                  : JSON.stringify(call.function.arguments || {})
            })
   }
   return input
}

const gatewayBody = (apiType, model, normalized, toolDefs, stream = false) => apiType === 'responses'
   ? {
      model,
      input: responsesInput(normalized),
      ...(stream ? { stream: true, reasoning: { summary: 'auto' } } : {}),
      ...(toolDefs ? {
         tools: toolDefs.map(t => ({
            type: 'function',
            name: t.function.name,
            description: t.function.description,
            parameters: t.function.parameters
         })),
         tool_choice: 'auto'
      } : {})
   }
   : {
      model,
      messages: normalized,
      ...(stream ? { stream: true } : {}),
      ...(toolDefs ? { tools: toolDefs, tool_choice: 'auto' } : {})
   }

// --- SSE streaming (realtime provider thinking) ---
// The thinking shown to the user is ONLY what the provider streams back:
// Chat Completions delta.reasoning_content / reasoning / thinking (NVIDIA
// Nemotron and friends) and Responses reasoning summary/text deltas. When
// a provider sends no reasoning, thinking stays empty and the caller shows
// an honest "berpikir…" status instead of inventing one.
const MAX_THINKING_CHARS = 20000
const MAX_STREAM_CONTENT_CHARS = 20000
const STREAM_IDLE_MS = 30000

const deltaText = value => typeof value === 'string' ? value : textFromParts(value)

const readSseStream = async (response, { apiType, maxResponseBytes, onThinking, onContent, signal, deadline, idleMs }) => {
   if (!response.body?.getReader)
      throw new AiGatewayError('AI gateway stream has no readable body.', 'AI_GATEWAY_INVALID_RESPONSE')
   const reader = response.body.getReader()
   const decoder = new TextDecoder()
   let buffer = ''
   let bytes = 0
   let thinking = ''
   let content = ''
   let receivedDelta = false
   const chatCalls = new Map() // index -> {id,name,arguments}
   const respCalls = new Map() // item id/call_id -> {id,name,arguments}
   let completedOutput = null

   const emitThinking = delta => {
      if (!delta) return
      receivedDelta = true
      thinking = (thinking + delta).slice(-MAX_THINKING_CHARS)
      try { onThinking?.(thinking, delta) } catch { /* display is best-effort */ }
   }
   const emitContent = delta => {
      if (!delta) return
      receivedDelta = true
      content = (content + delta).slice(0, MAX_STREAM_CONTENT_CHARS)
      try { onContent?.(content, delta) } catch { /* display is best-effort */ }
   }

   const handleChat = data => {
      const delta = data?.choices?.[0]?.delta || data?.choices?.[0]?.message || {}
      emitThinking(deltaText(delta.reasoning_content) || deltaText(delta.reasoning) || deltaText(delta.thinking))
      emitContent(deltaText(delta.content))
      for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
         const index = Number.isInteger(call?.index) ? call.index : chatCalls.size
         const entry = chatCalls.get(index) || { id: '', name: '', arguments: '' }
         if (call.id) entry.id = call.id
         if (call.function?.name) entry.name += call.function.name
         if (typeof call.function?.arguments === 'string') entry.arguments += call.function.arguments
         chatCalls.set(index, entry)
         receivedDelta = true
      }
   }
   const handleResponses = data => {
      const type = String(data?.type || '')
      if (type.includes('reasoning') && typeof data.delta === 'string') emitThinking(data.delta)
      else if (type === 'response.output_text.delta') emitContent(data.delta)
      else if (type === 'response.output_item.added' || type === 'response.output_item.done') {
         const item = data.item || {}
         if (item.type === 'function_call') {
            const key = item.id || item.call_id || `call_${respCalls.size}`
            const entry = respCalls.get(key) || { id: item.call_id || key, name: '', arguments: '' }
            if (item.call_id) entry.id = item.call_id
            if (item.name) entry.name = item.name
            if (type.endsWith('.done') && typeof item.arguments === 'string' && item.arguments)
               entry.arguments = item.arguments
            respCalls.set(key, entry)
            receivedDelta = true
         } else if (item.type === 'reasoning' && !thinking) {
            const summary = (Array.isArray(item.summary) ? item.summary : [])
               .map(part => part?.text || '').join('')
            emitThinking(summary)
         }
      } else if (type === 'response.function_call_arguments.delta') {
         const key = data.item_id || data.call_id || [...respCalls.keys()].at(-1)
         if (key) {
            const entry = respCalls.get(key) || { id: data.call_id || key, name: data.name || '', arguments: '' }
            entry.arguments += String(data.delta || '')
            respCalls.set(key, entry)
            receivedDelta = true
         }
      } else if (type === 'response.completed' && Array.isArray(data.response?.output)) {
         completedOutput = data.response.output
         if (!content) emitContent(extractText(data.response, 'responses'))
      } else if (type === 'error' || type === 'response.failed') {
         throw new AiGatewayError('AI gateway stream reported an error.', 'AI_GATEWAY_STREAM_ERROR')
      }
   }
   const handleEvent = raw => {
      const dataLines = raw.split('\n').filter(line => line.startsWith('data:'))
         .map(line => line.slice(5).trim())
      for (const line of dataLines) {
         if (!line || line === '[DONE]') continue
         let data
         try { data = JSON.parse(line) } catch { continue }
         if (apiType === 'responses') handleResponses(data)
         else handleChat(data)
      }
   }

   try {
      for (;;) {
         let timer
         const idle = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new AiGatewayError(
               'AI gateway stream idle timeout.', 'AI_GATEWAY_TIMEOUT')), idleMs)
            timer.unref?.()
         })
         let chunk
         try {
            chunk = await Promise.race([reader.read(), idle])
         } finally {
            clearTimeout(timer)
         }
         const { done, value } = chunk
         if (done) break
         bytes += value.length
         if (bytes > maxResponseBytes) {
            await reader.cancel().catch(() => {})
            throw new AiGatewayError('AI gateway response exceeds the configured size limit.', 'AI_GATEWAY_RESPONSE_TOO_LARGE')
         }
         buffer += decoder.decode(value, { stream: true })
         let split
         while ((split = buffer.search(/\r?\n\r?\n/)) >= 0) {
            const raw = buffer.slice(0, split)
            buffer = buffer.slice(split).replace(/^\r?\n\r?\n/, '')
            handleEvent(raw)
         }
         if (signal?.aborted)
            throw new AiGatewayError('AI gateway request was aborted.', 'AI_GATEWAY_ABORTED')
         if (deadline?.aborted)
            throw new AiGatewayError('AI gateway request timed out.', 'AI_GATEWAY_TIMEOUT')
      }
      buffer += decoder.decode()
      if (buffer.trim()) handleEvent(buffer)
   } catch (error) {
      await reader.cancel().catch(() => {})
      if (error instanceof AiGatewayError) { error.receivedDelta = receivedDelta; throw error }
      if (signal?.aborted)
         throw Object.assign(new AiGatewayError('AI gateway request was aborted.', 'AI_GATEWAY_ABORTED'), { receivedDelta })
      if (deadline?.aborted || error?.name === 'TimeoutError')
         throw Object.assign(new AiGatewayError('AI gateway request timed out.', 'AI_GATEWAY_TIMEOUT'), { receivedDelta })
      throw Object.assign(new AiGatewayError('AI gateway stream could not be read.', 'AI_GATEWAY_NETWORK'), { receivedDelta })
   } finally {
      reader.releaseLock?.()
   }

   const toolCalls = [...(apiType === 'responses' ? respCalls : chatCalls).values()]
      .filter(call => call.name)
      .map((call, i) => ({ id: call.id || `call_${i}`, name: call.name, arguments: call.arguments || '{}' }))
   // Synthetic non-streaming shape so extract/tool parsing is shared.
   const data = apiType === 'responses'
      ? { output: completedOutput || [
         ...(content ? [{ type: 'message', content: [{ type: 'output_text', text: content }] }] : []),
         ...toolCalls.map(call => ({ type: 'function_call', call_id: call.id, name: call.name, arguments: call.arguments }))
      ] }
      : { choices: [{ message: {
         role: 'assistant', content,
         ...(thinking ? { reasoning_content: thinking } : {}),
         ...(toolCalls.length ? { tool_calls: toolCalls.map(call => ({
            id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments }
         })) } : {})
      } }] }
   return { data, thinking, receivedDelta }
}

// Sends text messages to the configured gateway and returns the reply text.
// Throws AiGatewayError (or TypeError for malformed messages) on failure; no
// network request is made when the configuration is missing or invalid.
const requestGateway = async (messages, { config, fetchImpl = globalThis.fetch, signal, tools, onThinking, onContent, streamThinking } = {}) => {
   const resolved = resolveAiGatewayConfig(config)
   const { apiKey, model, timeoutMs, maxResponseBytes, candidates, explicitApiType, cacheKey } = resolved
   const normalized = normalizeMessages(messages)
   const toolDefs = Array.isArray(tools) && tools.length ? tools : null
   const wantStream = (streamThinking ?? resolved.streamThinking) && typeof onThinking === 'function'
   const deadline = AbortSignal.timeout(timeoutMs)
   const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
   const failures = []
   let streamFallbackUsed = false

   for (const candidate of candidates) {
      const { apiType, url } = candidate
      // Streaming first (realtime provider thinking); a stream rejected
      // with 400/404 before any delta falls back to plain JSON once.
      const modes = wantStream ? ['stream', 'plain'] : ['plain']
      let streamRejectedHere = false
      for (const mode of modes) {
         // Plain runs only as the one fallback for a stream rejected on
         // this candidate; later candidates stream again.
         if (mode === 'plain' && wantStream && !streamRejectedHere) continue
         let response
         try {
            response = await fetchImpl(url, {
               method: 'POST',
               headers: {
                  Authorization: `Bearer ${apiKey}`,
                  'Content-Type': 'application/json',
                  Accept: mode === 'stream' ? 'text/event-stream' : 'application/json'
               },
               body: JSON.stringify(gatewayBody(apiType, model, normalized, toolDefs, mode === 'stream')),
               signal: combined,
               redirect: 'manual'
            })
         } catch (error) {
            if (deadline.aborted || error?.name === 'TimeoutError')
               throw new AiGatewayError(`AI gateway request timed out (${apiType} ${displayUrl(url)}).`, 'AI_GATEWAY_TIMEOUT', { status: null, apiType, url: displayUrl(url) })
            if (signal?.aborted || error?.name === 'AbortError')
               throw new AiGatewayError('AI gateway request was aborted.', 'AI_GATEWAY_ABORTED', { status: null, apiType, url: displayUrl(url) })
            throw new AiGatewayError(`AI gateway request failed (network error, ${apiType} ${displayUrl(url)}).`, 'AI_GATEWAY_NETWORK', { status: null, apiType, url: displayUrl(url) })
         }
         if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel?.().catch(() => {})
            throw new AiGatewayError(
               `AI gateway request failed (HTTP ${response.status} redirect not followed, ${apiType} ${displayUrl(url)}).`,
               `AI_GATEWAY_HTTP_${response.status}`,
               { status: response.status, apiType, url: displayUrl(url) })
         }
         if (!response.ok) {
            const snippet = await readErrorSnippet(response, apiKey)
            // Stream rejected before any delta: provider may not support
            // stream:true / reasoning params — retry plain JSON once.
            if (mode === 'stream' && (response.status === 400 || response.status === 404) && !streamFallbackUsed) {
               streamFallbackUsed = true
               streamRejectedHere = true
               continue
            }
            const failure = { status: response.status, apiType, url: displayUrl(url), snippet }
            failures.push(failure)
            if (response.status === 404 && !explicitApiType && candidate !== candidates.at(-1)) break
            const detail = failures
               .map(item => `${item.apiType} ${item.url} HTTP ${item.status}${item.snippet ? ` — ${item.snippet}` : ''}`)
               .join(' | ')
            const hint = explicitApiType && response.status === 404
               ? ' Periksa endpoint/model, atau set apiType ke auto/responses/chat bila provider memakai bentuk lain.'
               : ''
            throw new AiGatewayError(
               `AI gateway request failed (${detail}).${hint}`,
               `AI_GATEWAY_HTTP_${response.status}`,
               { status: response.status, apiType, url: displayUrl(url), snippet, attempts: failures })
         }
         const contentType = response.headers?.get?.('content-type') || ''
         if (mode === 'stream' && contentType.includes('text/event-stream')) {
            try {
               const streamed = await readSseStream(response, {
                  apiType, maxResponseBytes, onThinking, onContent,
                  signal, deadline,
                  idleMs: Math.min(STREAM_IDLE_MS, timeoutMs)
               })
               if (!explicitApiType) autoShapeCache.set(cacheKey, apiType)
               return { data: streamed.data, thinking: streamed.thinking, apiType, url: displayUrl(url), streamed: true }
            } catch (error) {
               // Mid-stream failure after deltas must not retry (the user
               // already saw thinking; a retry could double-execute tools).
               if (error instanceof AiGatewayError) {
                  if (!error.apiType) { error.apiType = apiType; error.url = displayUrl(url) }
                  throw error
               }
               throw error
            }
         }
         // Plain JSON (non-stream mode, or provider ignored stream:true).
         let text
         try {
            text = await readBoundedBody(response, maxResponseBytes)
         } catch (error) {
            if (error instanceof AiGatewayError) throw error
            if (signal?.aborted || error?.name === 'AbortError')
               throw new AiGatewayError('AI gateway request was aborted.', 'AI_GATEWAY_ABORTED', { status: null, apiType, url: displayUrl(url) })
            if (deadline.aborted || error?.name === 'TimeoutError')
               throw new AiGatewayError(`AI gateway request timed out (${apiType} ${displayUrl(url)}).`, 'AI_GATEWAY_TIMEOUT', { status: null, apiType, url: displayUrl(url) })
            throw new AiGatewayError(`AI gateway response could not be read (${apiType} ${displayUrl(url)}).`, 'AI_GATEWAY_NETWORK', { status: null, apiType, url: displayUrl(url) })
         }
         let data
         try {
            data = JSON.parse(text)
         } catch {
            throw new AiGatewayError(`AI gateway returned an invalid (non-JSON) response (${apiType} ${displayUrl(url)}).`, 'AI_GATEWAY_INVALID_RESPONSE', { status: response.status, apiType, url: displayUrl(url) })
         }
         if (!explicitApiType) autoShapeCache.set(cacheKey, apiType)
         const thinking = deltaText(data?.choices?.[0]?.message?.reasoning_content)
            || deltaText(data?.choices?.[0]?.message?.reasoning)
            || deltaText(data?.choices?.[0]?.message?.thinking)
         if (thinking && mode === 'stream') { try { onThinking(thinking, thinking) } catch { /* best-effort */ } }
         return { data, thinking, apiType, url: displayUrl(url), streamed: false }
      }
   }
   throw new AiGatewayError('AI gateway request failed.', 'AI_GATEWAY_NETWORK')
}


// Vision fallback: a non-vision model/provider rejects image parts
// (400/415/422, or an image/vision/multimodal complaint). Retry ONCE
// text-only with an honest note, flag visionRejected so the agent loop
// strips images from later turns instead of failing every step.
const hasVision = messages => Array.isArray(messages) && messages.some(item =>
   Array.isArray(item?.content) && item.content.some(part => part?.type === 'image_url'))
const stripVision = messages => messages.map(item => Array.isArray(item?.content)
   ? { ...item, content: item.content.filter(part => part?.type === 'text').map(part => part.text).join('\n')
        + '\n[Gambar tidak bisa dibaca model/provider ini; jangan mengarang isi gambar, tapi kamu tidak bisa melihat isi media ini, tapi media tetap bisa diproses tools/run_command berdasarkan tipe media + permintaan pengguna (vision hanya untuk melihat isi, bukan untuk convert); jangan bilang tidak bisa convert/proses — jalankan command bot yang sesuai petunjuk aksi di konteks.]' }
   : item)
const withVisionFallback = async (messages, run) => {
   try { return await run(messages) }
   catch (error) {
      const status = error?.status
      const visionComplaint = /image|vision|multimodal|content.?type|media/i.test(error?.snippet || '')
      if (!hasVision(messages) || error?.code === 'AI_GATEWAY_ABORTED'
          || !([400, 415, 422].includes(status) || visionComplaint)) throw error
      const reply = await run(stripVision(messages))
      return typeof reply === 'object' && reply !== null ? { ...reply, visionRejected: true } : reply
   }
}

export const askAiGateway = async (messages, options = {}) => {
   const { data, apiType } = await withVisionFallback(messages, msgs => requestGateway(msgs, options))
   const reply = extractText(data, apiType).trim()
   if (!reply)
      throw new AiGatewayError('AI gateway returned no text.', 'AI_GATEWAY_INVALID_RESPONSE')
   return reply
}

// Agent turn: returns { text, thinking, toolCalls: [{id, name, arguments}] }
// using native function calling when the model emits it. With onThinking
// (and streamThinking not disabled) the request streams SSE and provider
// reasoning deltas are reported realtime via onThinking(cumulative, delta);
// thinking is exactly what the provider sent, never fabricated. Models
// without tool support simply return text; the agent loop then tries its
// strict JSON fallback protocol on that text.
export const askAiGatewayAgent = async (messages, options = {}) => {
   const { data, apiType, thinking, visionRejected } =
      await withVisionFallback(messages, msgs => requestGateway(msgs, options))
   const toolCalls = []
   if (apiType === 'responses') {
      for (const item of Array.isArray(data?.output) ? data.output : [])
         if (item?.type === 'function_call' && item.name)
            toolCalls.push({ id: item.call_id || item.id || `call_${toolCalls.length}`, name: item.name, arguments: item.arguments || '{}' })
   } else {
      const calls = data?.choices?.[0]?.message?.tool_calls
      for (const call of Array.isArray(calls) ? calls : [])
         if (call?.function?.name)
            toolCalls.push({ id: call.id || `call_${toolCalls.length}`, name: call.function.name, arguments: call.function.arguments || '{}' })
   }
   return { text: extractText(data, apiType).trim(), thinking: thinking || '', toolCalls, ...(visionRejected ? { visionRejected: true } : {}) }
}
