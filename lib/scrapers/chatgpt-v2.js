// lib/scrapers/chatgpt-v2.js — Standalone ChatGPT scraper dari reverse engineering APK (v2).
// Tidak butuh Chromium/Playwright/Android Emulator. Menggunakan undici (native fetch).
//
// Endpoint yang ditemukan dari reverse engineering ChatGPT Android APK v1.2026.349:
//   - https://api.openai.com/v1          -> OpenAI REST API (models, completions)
//   - https://chatgpt.com/backend-api    -> ChatGPT web backend
//   - Header: Authorization: Bearer <token>
//
// Fitur: inspect endpoint, buat conversation, kirim pesan, upload file (foto/dll),
//        download file hasil, inspect response mentah untuk mencari endpoint baru.

import { fetch } from 'undici'

const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

const REQUEST_TIMEOUT_MS = 45000
const MAX_FILE_BYTES = 32 * 1024 * 1024
const BLOB_HOSTS = ['oaidalleapiprodscus.blob.core.windows.net', 'chatgpt.com']

class ChatgptV2Error extends Error {
   constructor(code, message, status = null) {
      super(message)
      this.name = 'ChatgptV2Error'
      this.code = code
      this.status = status
   }
}

const fail = (code, message, status = null) => {
   throw new ChatgptV2Error(code, message, status)
}

// ------------------------------------------------------------
// HTTP helper (undici fetch, tanpa chromium)
// ------------------------------------------------------------
const httpRequest = async (url, { method = 'GET', headers = {}, body = null, signal = null, timeoutMs = REQUEST_TIMEOUT_MS } = {}) => {
   const controller = new AbortController()
   const timeout = setTimeout(() => controller.abort(), timeoutMs)

   try {
      const res = await fetch(url, {
         method,
         headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            ...headers,
         },
         body,
         signal: signal || controller.signal,
      })

      const data = await res.text()
      return { status: res.status, headers: res.headers, data }
   } catch (err) {
      if (err.name === 'AbortError') fail('REQUEST_TIMEOUT', 'Request melebihi batas waktu', 504)
      fail('REQUEST_FAILED', err.message || 'Gagal melakukan request', null)
   } finally {
      clearTimeout(timeout)
   }
}

// ------------------------------------------------------------
// Helper: validasi host blob (Azure/CDN OpenAI)
// ------------------------------------------------------------
const isBlobHost = (hostname) => {
   if (!hostname) return false
   const h = hostname.toLowerCase()
   return BLOB_HOSTS.some(base => h === base || h.endsWith(`.${base}`))
}

// ------------------------------------------------------------
// Fungsi publik: inspect endpoint ChatGPT / OpenAI
// ------------------------------------------------------------

/**
 * Coba akses endpoint OpenAI API v1 (contoh: /v1/models).
 * Membutuhkan Bearer token yang valid.
 */
export const inspectOpenAIApi = async (bearerToken, path = '/v1/models') => {
   if (!bearerToken || typeof bearerToken !== 'string') {
      fail('MISSING_TOKEN', 'Bearer token diperlukan untuk OpenAI API')
   }

   const { status, headers, data } = await httpRequest(`https://api.openai.com${path}`, {
      headers: {
         Authorization: `Bearer ${bearerToken}`,
      },
   })

   if (status === 401) fail('UNAUTHORIZED', 'Token OpenAI tidak valid/kedaluwarsa', 401)
   if (status !== 200) fail('API_ERROR', `OpenAI API mengembalikan status ${status}`, status)

   try {
      return JSON.parse(data)
   } catch {
      return { raw: data }
   }
}

/**
 * Coba akses endpoint ChatGPT backend-api (contoh: /backend-api/conversation).
 * Membutuhkan cookie sesi atau bearer token.
 */
export const inspectChatgptBackend = async (bearerToken, path = '/backend-api/conversation', method = 'GET', body = null) => {
   if (!bearerToken || typeof bearerToken !== 'string') {
      fail('MISSING_TOKEN', 'Bearer token diperlukan untuk ChatGPT backend-api')
   }

   const headers = {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
   }

   const opts = { method, headers }
   if (body && method !== 'GET') {
      opts.body = JSON.stringify(body)
   }

   const { status, headers: resHeaders, data } = await httpRequest(
      `https://chatgpt.com${path}`,
      opts
   )

   if (status === 401) fail('UNAUTHORIZED', 'Token ChatGPT tidak valid/kedaluwarsa', 401)
   if (status !== 200 && status !== 201) {
      fail('API_ERROR', `ChatGPT backend mengembalikan status ${status}`, status)
   }

   try {
      return JSON.parse(data)
   } catch {
      return { raw: data, contentType: resHeaders.get('content-type') || '' }
   }
}

/**
 * Ambil info sesi ChatGPT (memerlukan cookie/access token).
 */
export const getSession = async (bearerToken) => {
   return await inspectChatgptBackend(bearerToken, '/api/auth/session', 'GET')
}

/**
 * Ambil profil pengguna ChatGPT.
 */
export const getMe = async (bearerToken) => {
   return await inspectChatgptBackend(bearerToken, '/backend-api/me', 'GET')
}

/**
 * Daftar model yang tersedia di ChatGPT.
 */
export const getModels = async (bearerToken) => {
   return await inspectChatgptBackend(bearerToken, '/backend-api/models?history_and_training_disabled=false', 'GET')
}

/**
 * Buat conversation baru di ChatGPT.
 */
export const createConversation = async (bearerToken, model = 'gpt-4o') => {
   if (!bearerToken) fail('MISSING_TOKEN', 'Bearer token diperlukan')

   const prepared = await inspectChatgptBackend(
      bearerToken,
      '/backend-api/f/conversation/prepare',
      'POST',
      { model }
   )

   const created = await inspectChatgptBackend(
      bearerToken,
      '/backend-api/f/conversation',
      'POST',
      { model, conversation_id: prepared?.conversation_id || null }
   )

   return { prepared, created }
}

/**
 * Kirim pesan ke conversation yang ada.
 */
export const sendMessage = async (bearerToken, conversationId, message, parentMessageId = null, fileId = null) => {
   if (!bearerToken) fail('MISSING_TOKEN', 'Bearer token diperlukan')
   if (!conversationId) fail('MISSING_CONVERSATION', 'conversationId diperlukan')
   if (!message && !fileId) fail('MISSING_CONTENT', 'Message atau fileId diperlukan')

   const body = {
      action: 'next',
      messages: [
         {
            id: parentMessageId || 'client-msg',
            author: { role: 'user' },
            content: {
               content_type: 'text',
               parts: [message || ''],
               ...(fileId ? { attachments: [{ file_id: fileId }] } : {})
            },
         },
      ],
      conversation_id: conversationId,
      model: 'gpt-4o',
      parent_message_id: parentMessageId,
   }

   return await inspectChatgptBackend(
      bearerToken,
      '/backend-api/conversation',
      'POST',
      body
   )
}

/**
 * Upload file (foto, dokumen, dll) ke ChatGPT.
 * 1. POST /backend-api/files -> dapatkan upload_url + file_id
 * 2. PUT ke upload_url (Azure blob) -> unggah file
 * 3. POST /backend-api/files/{id}/uploaded -> finalisasi
 */
export const uploadFile = async (bearerToken, { buffer, name = 'lampiran.bin', mimeType = 'application/octet-stream' } = {}) => {
   if (!bearerToken) fail('MISSING_TOKEN', 'Bearer token diperlukan')
   if (!buffer || !buffer.length) fail('BAD_INPUT', 'File kosong.')
   if (buffer.length > MAX_FILE_BYTES) fail('FILE_TOO_LARGE', `File terlalu besar (maks. ${MAX_FILE_BYTES / 1024 / 1024} MB).`)

   // 1. Request metadata upload
   const metadata = await inspectChatgptBackend(
      bearerToken,
      '/backend-api/files',
      'POST',
      {
         file_name: name,
         file_size: buffer.length,
         mime_type: mimeType,
         use_case: 'multimodal',
      }
   )

   const uploadUrl = metadata?.upload_url
   const fileId = metadata?.file_id
   if (!uploadUrl || !fileId) fail('UPLOAD_FAILED', 'Metadata unggah tidak lengkap.')

   let parsed
   try { parsed = new URL(uploadUrl) } catch { fail('UPLOAD_FAILED', 'URL unggah tidak valid.') }
   if (!isBlobHost(parsed.hostname)) fail('UPLOAD_FAILED', 'Host unggah tidak dikenal.')

   // 2. PUT file ke Azure blob
   const putRes = await httpRequest(parsed.href, {
      method: 'PUT',
      headers: {
         'content-type': mimeType,
         'x-ms-blob-type': 'BlockBlob',
         'x-ms-version': '2020-04-08',
         origin: 'https://chatgpt.com',
         referer: 'https://chatgpt.com/',
      },
      body: buffer,
      timeoutMs: 120000,
   })

   if (putRes.status < 200 || putRes.status >= 300) {
      fail('UPLOAD_FAILED', `Unggah gagal (HTTP ${putRes.status}).`, putRes.status)
   }

   // 3. Finalisasi upload
   const finalized = await inspectChatgptBackend(
      bearerToken,
      `/backend-api/files/${encodeURIComponent(fileId)}/uploaded`,
      'POST',
      {}
   )

   return {
      fileId,
      name: finalized?.file_name ?? name,
      mimeType: finalized?.mime_type ?? mimeType,
      sizeBytes: finalized?.size_bytes ?? finalized?.bytes ?? buffer.length,
      width: finalized?.width ?? null,
      height: finalized?.height ?? null,
   }
}

/**
 * Download file hasil ChatGPT (foto hasil generate, dll).
 * Mengembalikan buffer file.
 */
export const downloadFile = async (bearerToken, fileId) => {
   if (!bearerToken) fail('MISSING_TOKEN', 'Bearer token diperlukan')
   if (!fileId) fail('BAD_INPUT', 'fileId diperlukan')

   const id = String(fileId).replace(/^[a-z-]+:\/\//i, '')
   if (!id || /[^A-Za-z0-9._-]/.test(id)) fail('BAD_INPUT', 'fileId tidak valid.')

   const data = await inspectChatgptBackend(
      bearerToken,
      `/backend-api/files/${encodeURIComponent(id)}/download`,
      'GET'
   )

   if (!data?.download_url) fail('DOWNLOAD_FAILED', 'URL download tidak ditemukan.')

   let parsed
   try { parsed = new URL(data.download_url) } catch { fail('DOWNLOAD_FAILED', 'URL download tidak valid.') }
   if (!isBlobHost(parsed.hostname)) fail('DOWNLOAD_FAILED', 'Host download tidak dikenal.')

   const result = await httpRequest(parsed.href, {
      headers: { accept: '*/*' },
      timeoutMs: 120000,
   })

   if (result.status < 200 || result.status >= 300) {
      fail('DOWNLOAD_FAILED', `Download gagal (HTTP ${result.status}).`, result.status)
   }

   return {
      fileId: id,
      buffer: Buffer.from(result.data, 'binary'),
      contentType: result.headers.get('content-type') || '',
      size: Buffer.byteLength(result.data, 'binary'),
   }
}

/**
 * Coba endpoint yang diberikan dan tangkap response mentah (untuk inspect network).
 * Berguna untuk melihat header dan body response secara mentah.
 */
export const inspectEndpoint = async (url, { method = 'GET', headers = {}, body = null } = {}) => {
   if (!url || !url.startsWith('http')) {
      fail('INVALID_URL', 'URL harus diawali http:// atau https://')
   }

   const opts = { method, headers }
   if (body && method !== 'GET') {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body)
      if (!opts.headers['Content-Type']) {
         opts.headers['Content-Type'] = 'application/json'
      }
   }

   const { status, headers: resHeaders, data } = await httpRequest(url, opts)

   return {
      status,
      url,
      headers: Object.fromEntries(resHeaders.entries()),
      body: data,
      contentType: resHeaders.get('content-type') || '',
   }
}

// ------------------------------------------------------------
// Daftar endpoint yang ditemukan (untuk referensi)
// ------------------------------------------------------------
export const ENDPOINTS = {
   openai: 'https://api.openai.com/v1',
   chatgptBackend: 'https://chatgpt.com/backend-api',
   auth: {
      session: '/api/auth/session',
      me: '/backend-api/me',
      models: '/backend-api/models?history_and_training_disabled=false',
   },
   conversation: {
      prepare: '/backend-api/f/conversation/prepare',
      create: '/backend-api/f/conversation',
      stream: '/backend-api/conversation',
   },
   files: {
      upload: '/backend-api/files',
      finalize: (id) => `/backend-api/files/${id}/uploaded`,
      download: (id) => `/backend-api/files/${id}/download`,
   },
}

// ------------------------------------------------------------
// Contoh penggunaan (saat dijalankan langsung)
// ------------------------------------------------------------
if (import.meta.url === process.argv[1]) {
   const token = process.env.CHATGPT_TOKEN
   if (!token) {
      console.log('Contoh penggunaan:')
      console.log('  CHATGPT_TOKEN=your_bearer_token node lib/scrapers/chatgpt-v2.js models')
      console.log('  CHATGPT_TOKEN=your_bearer_token node lib/scrapers/chatgpt-v2.js me')
      console.log('  CHATGPT_TOKEN=your_bearer_token node lib/scrapers/chatgpt-v2.js conversation')
      console.log('')
      console.log('Endpoint yang ditemukan dari reverse engineering:')
      console.log(JSON.stringify(ENDPOINTS, null, 2))
      process.exit(0)
   }

   const cmd = process.argv[2] || 'models'

   try {
      if (cmd === 'models') {
         const result = await inspectOpenAIApi(token, '/v1/models')
         console.log(JSON.stringify(result, null, 2))
      } else if (cmd === 'me') {
         const result = await getMe(token)
         console.log(JSON.stringify(result, null, 2))
      } else if (cmd === 'session') {
         const result = await getSession(token)
         console.log(JSON.stringify(result, null, 2))
      } else if (cmd === 'conversation') {
         const result = await createConversation(token)
         console.log(JSON.stringify(result, null, 2))
      } else {
         console.log(`Perintah tidak dikenal: ${cmd}`)
         process.exit(1)
      }
   } catch (err) {
      process.stderr.write(`[${err.code || 'UNKNOWN'}] ${err.message}\n`)
      process.exit(1)
   }
}
