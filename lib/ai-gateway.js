import { positiveInt } from './runtime.js'

// Minimal OpenAI-compatible AI gateway client.
//
// Configuration comes from `global.aiGateway` (see config.js.example):
//   { apiKey, model, endpoint, apiType, timeoutMs, maxResponseBytes }
// `endpoint` is a base URL; the client appends `/chat/completions` or
// `/responses` depending on `apiType`. If the endpoint already ends with one
// of those paths it is used as-is.
//
// Safety contract:
// - HTTPS only, except plain HTTP to localhost / 127.0.0.1 / [::1] for local
//   development gateways.
// - Empty or placeholder apiKey/model/endpoint, or an unknown apiType, means
//   the gateway is disabled: callers get a typed configuration error and no
//   network request is made. Passive callers (the chatbot) check
//   `isAiGatewayConfigured()` first and stay silent instead of spamming the
//   chat with configuration errors.
// - Requests are time-bounded and response bodies are size-bounded while
//   streaming, never buffered without a cap.
// - Error messages are built locally and never echo the apiKey, headers, the
//   configured endpoint, or provider response bodies.

export const AI_GATEWAY_NOT_CONFIGURED = 'AI_GATEWAY_NOT_CONFIGURED'
export const AI_GATEWAY_INVALID_CONFIG = 'AI_GATEWAY_INVALID_CONFIG'

export class AiGatewayError extends Error {
   constructor(message, code) {
      super(message)
      this.name = 'AiGatewayError'
      this.code = code
   }
}

const API_TYPES = new Set(['chat-completions', 'responses'])
const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const PLACEHOLDER_VALUE = /^(?:your[-_ ].*|insert[-_ ].*|replace[-_ ].*|change[-_ ]?me.*|placeholder.*|xxx+|example|todo\b.*|<[^>]*>|\.{3,}|sk-\.{3,})$/i
const MAX_TOTAL_MESSAGE_CHARS = 64 * 1024

const configError = (message, code = AI_GATEWAY_NOT_CONFIGURED) => new AiGatewayError(message, code)

const requiredValue = (value, field) => {
   if (typeof value !== 'string' || !value.trim() || PLACEHOLDER_VALUE.test(value.trim()))
      throw configError(`AI gateway is not configured: global.aiGateway.${field} is empty or a placeholder.`)
   return value.trim()
}

const resolveEndpoint = (endpoint, apiType) => {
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
   url.pathname = /\/(?:chat\/completions|responses)$/.test(path)
      ? path
      : `${path}/${apiType === 'responses' ? 'responses' : 'chat/completions'}`
   return url.toString()
}

// Returns the normalized configuration or throws AiGatewayError. The returned
// object contains the apiKey: never log it or send it to a chat.
export const resolveAiGatewayConfig = (raw = globalThis.aiGateway) => {
   if (!raw || typeof raw !== 'object')
      throw configError('AI gateway is not configured: global.aiGateway is missing.')
   const apiType = raw.apiType == null ? 'chat-completions' : String(raw.apiType).trim().toLowerCase()
   if (!API_TYPES.has(apiType))
      throw configError("AI gateway configuration is invalid: global.aiGateway.apiType must be 'chat-completions' or 'responses'.", AI_GATEWAY_INVALID_CONFIG)
   const apiKey = requiredValue(raw.apiKey, 'apiKey')
   const model = requiredValue(raw.model, 'model')
   const endpoint = requiredValue(raw.endpoint, 'endpoint')
   return {
      apiKey,
      model,
      apiType,
      url: resolveEndpoint(endpoint, apiType),
      timeoutMs: positiveInt(raw.timeoutMs, 60000, 300000),
      maxResponseBytes: positiveInt(raw.maxResponseBytes, 1048576, 16 * 1024 * 1024)
   }
}

export const isAiGatewayConfigured = (raw = globalThis.aiGateway) => {
   try {
      resolveAiGatewayConfig(raw)
      return true
   } catch {
      return false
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
      if (!['system', 'user', 'assistant'].includes(role) || typeof content !== 'string' || !content.trim())
         throw new TypeError('AI gateway messages need a system/user/assistant role and non-empty text content.')
      total += content.length
      if (total > MAX_TOTAL_MESSAGE_CHARS)
         throw new TypeError('AI gateway messages exceed the maximum total length.')
      return { role, content }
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

// Sends text messages to the configured gateway and returns the reply text.
// Throws AiGatewayError (or TypeError for malformed messages) on failure; no
// network request is made when the configuration is missing or invalid.
export const askAiGateway = async (messages, { config, fetchImpl = globalThis.fetch, signal } = {}) => {
   const { apiKey, model, apiType, url, timeoutMs, maxResponseBytes } = resolveAiGatewayConfig(config)
   const normalized = normalizeMessages(messages)
   const body = apiType === 'responses'
      ? { model, input: normalized }
      : { model, messages: normalized }
   const deadline = AbortSignal.timeout(timeoutMs)
   const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
   let response
   try {
      response = await fetchImpl(url, {
         method: 'POST',
         headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
         },
         body: JSON.stringify(body),
         signal: combined,
         // Never follow redirects with an Authorization header attached.
         redirect: 'manual'
      })
   } catch (error) {
      if (deadline.aborted || error?.name === 'TimeoutError')
         throw new AiGatewayError('AI gateway request timed out.', 'AI_GATEWAY_TIMEOUT')
      if (signal?.aborted || error?.name === 'AbortError')
         throw new AiGatewayError('AI gateway request was aborted.', 'AI_GATEWAY_ABORTED')
      // Discard the original message: transport errors can embed request data.
      throw new AiGatewayError('AI gateway request failed (network error).', 'AI_GATEWAY_NETWORK')
   }
   if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel?.().catch(() => {})
      throw new AiGatewayError(`AI gateway request failed (HTTP ${response.status} redirect not followed).`, `AI_GATEWAY_HTTP_${response.status}`)
   }
   if (!response.ok) {
      // The provider body is deliberately not read into the error: it can echo
      // request details back at us.
      await response.body?.cancel?.().catch(() => {})
      throw new AiGatewayError(`AI gateway request failed (HTTP ${response.status}).`, `AI_GATEWAY_HTTP_${response.status}`)
   }
   let text
   try {
      text = await readBoundedBody(response, maxResponseBytes)
   } catch (error) {
      if (error instanceof AiGatewayError) throw error
      if (deadline.aborted || error?.name === 'TimeoutError')
         throw new AiGatewayError('AI gateway request timed out.', 'AI_GATEWAY_TIMEOUT')
      throw new AiGatewayError('AI gateway response could not be read.', 'AI_GATEWAY_NETWORK')
   }
   let data
   try {
      data = JSON.parse(text)
   } catch {
      throw new AiGatewayError('AI gateway returned an invalid (non-JSON) response.', 'AI_GATEWAY_INVALID_RESPONSE')
   }
   const reply = extractText(data, apiType).trim()
   if (!reply)
      throw new AiGatewayError('AI gateway returned no text.', 'AI_GATEWAY_INVALID_RESPONSE')
   return reply
}
