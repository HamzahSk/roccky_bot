// Mindgrasp public guest tools (summarizer, transcriber, notes, flashcards,
// quiz, and the learning-tools writers/checkers), adapted from the standalone
// Mindgrasp scraper gist by ayashiiiyo:
// https://gist.github.com/ayashiiiyo/8b8092081ab60602c85c8046fe69af3b
//
// Guest quota is 2 uses per tool per 24 hours per IP; the provider answers
// 429 once it is exhausted (QUOTA) or when requests come too fast
// (RATE_LIMIT). Only the 15 live public tools are exposed here; the logged-in
// study-session app and the PDF-reader chat are not.
//
// Flow per tool: POST a task to the public API, then poll
// GET /public/task/status/<task_id> until SUCCESS/FAILURE. File inputs are
// uploaded first (summarizer: single presigned PUT; other tools: multipart
// initiate/presign/PUT-parts/complete) and referenced by object key.
//
// Adaptations for this repo: every request goes through the bounded
// transport in lib/http.js (public-URL + redirect validation, byte caps,
// timeouts), provider-supplied upload URLs must be public HTTPS without
// userinfo before any PUT, raw provider source objects are not accepted as
// input, error bodies are read only to classify 429s and are never echoed,
// and one overall deadline (default/cap 90s, inside pluginTimeoutMs 120s)
// covers upload + task creation + polling.
import { fetchBuffer, publicUrl, downloadLimit } from '../http.js'
import { positiveInt } from '../runtime.js'

const API = 'https://api.mindgrasp.ai'
const NEWERA = 'https://api-backend-newera.mindgrasp.ai'
const ORIGIN = 'https://www.mindgrasp.ai'

// API answers are JSON metadata/results; 2 MiB is generous for a summary,
// transcript, or quiz while keeping a hostile/broken response bounded.
const JSON_LIMIT = 2 * 1024 * 1024
// Upload PUTs only need status + ETag; the response body is never used.
const UPLOAD_RESPONSE_LIMIT = 64 * 1024
const MAX_FILE_BYTES = 20 * 1024 * 1024
const PART_BYTES = 5 * 1024 * 1024
const MAX_TEXT_LENGTH = 200000
const DEFAULT_DEADLINE_MS = 90000
const MAX_DEADLINE_MS = 90000
const REQUEST_TIMEOUT_MS = 30000
const UPLOAD_TIMEOUT_MS = 60000
const DEFAULT_POLL_INTERVAL_MS = 2000

const MIME = {
   pdf: 'application/pdf',
   docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
   doc: 'application/msword',
   pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
   ppt: 'application/vnd.ms-powerpoint',
   txt: 'text/plain',
   epub: 'application/epub+zip',
   jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
   heic: 'image/heic', gif: 'image/gif',
   mp3: 'audio/mp3', m4a: 'audio/m4a', aac: 'audio/aac', wav: 'audio/wav',
   flac: 'audio/flac', ogg: 'audio/ogg',
   mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo',
   webm: 'video/webm', mkv: 'video/x-matroska'
}
const MEDIA_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'mp4', 'mov', 'avi', 'webm', 'mkv'])

const TOOL_CATALOG = [
   ['summarize', 'AI Summarizer (text, article URL, YouTube, file)', '/ai-summarizer/text'],
   ['transcribeYoutube', 'AI Transcriber (YouTube URL)', '/ai-transcriber'],
   ['notes', 'AI Notes', '/note-taking/smart-notes'],
   ['flashcards', 'AI Flashcard Maker', '/flashcard-maker'],
   ['quiz', 'AI Quiz Maker', '/quiz-maker'],
   ['paraphrase', 'Paraphraser', '/paraphraser'],
   ['grammarCheck', 'Grammar Checker', '/grammar-checker'],
   ['plagiarismReview', 'Plagiarism Checker (originality review)', '/plagiarism-checker'],
   ['homeworkHelper', 'Homework Helper', '/learning-tools/homework-helper'],
   ['mathSolver', 'Math Solver', '/learning-tools/math-solver'],
   ['questionGenerator', 'Question Generator', '/learning-tools/question-generator'],
   ['practiceTest', 'Practice Test', '/learning-tools/practice-test'],
   ['essayWriter', 'Essay Writer', '/learning-tools/essay-writer'],
   ['thesisGenerator', 'Thesis Generator', '/learning-tools/thesis-generator'],
   ['academicWriter', 'Academic Writer', '/learning-tools/academic-writer']
]

export class MindgraspError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'MindgraspError'
      this.code = code
   }
}
const fail = (code, message) => new MindgraspError(code, message)
const invalid = message => fail('INVALID_INPUT', message)

const str = value => typeof value === 'string' ? value : ''
const strOrNull = value => typeof value === 'string' && value ? value : null
const numOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null
const idOrNull = value => typeof value === 'string' || typeof value === 'number' ? value : null
const stringList = (value, max = 10) => Array.isArray(value)
   ? value.filter(item => typeof item === 'string').slice(0, max)
   : []

// Provider-supplied links that leave this module (thumbnails) or receive an
// upload PUT: public HTTPS only, no userinfo, signed query strings allowed.
const providerHttpsUrl = value => {
   if (typeof value !== 'string' || !value.trim()) return null
   try {
      const url = publicUrl(value.trim(), { maxLength: 8192 })
      return url.protocol === 'https:' ? url.href : null
   } catch { return null }
}

// --- options / deadline context -------------------------------------------

const makeContext = (options = {}) => {
   if (!options || typeof options !== 'object' || Array.isArray(options))
      throw invalid('Opsi Mindgrasp tidak valid.')
   const { language = 'id', timeoutMs, signal, fetchImpl, pollIntervalMs, onTaskCreated, resumeTaskId } = options
   if (typeof language !== 'string' || !/^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language.trim()))
      throw invalid('Kode bahasa tidak valid; gunakan misalnya "id" atau "en".')
   if (fetchImpl !== undefined && typeof fetchImpl !== 'function')
      throw invalid('fetchImpl harus berupa fungsi fetch.')
   if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean'))
      throw invalid('signal harus berupa AbortSignal.')
   if (signal?.aborted) throw fail('TIMEOUT', 'Permintaan Mindgrasp dibatalkan.')
   if (onTaskCreated !== undefined && typeof onTaskCreated !== 'function')
      throw invalid('onTaskCreated harus berupa fungsi.')
   if (resumeTaskId !== undefined && resumeTaskId !== null &&
      !/^[A-Za-z0-9._-]{1,128}$/.test(String(resumeTaskId)))
      throw invalid('resumeTaskId tidak valid.')
   // One overall deadline for upload + task creation + polling. timeoutMs
   // may shorten it, never extend it past the 90s cap.
   const budget = Math.min(positiveInt(timeoutMs, DEFAULT_DEADLINE_MS), MAX_DEADLINE_MS)
   return {
      language: language.trim(),
      signal,
      fetchImpl,
      pollIntervalMs: positiveInt(pollIntervalMs, DEFAULT_POLL_INTERVAL_MS, 10000),
      onTaskCreated,
      resumeTaskId: resumeTaskId ? String(resumeTaskId) : null,
      deadlineAt: Date.now() + budget
   }
}
const remainingMs = ctx => ctx.deadlineAt - Date.now()
const checkAlive = ctx => {
   if (ctx.signal?.aborted) throw fail('TIMEOUT', 'Permintaan Mindgrasp dibatalkan.')
   if (remainingMs(ctx) <= 0)
      throw fail('TIMEOUT', 'Task Mindgrasp belum selesai dalam batas waktu; coba lagi nanti.')
}
const requestTimeout = (ctx, cap) => Math.max(1, Math.min(cap, remainingMs(ctx)))

const optString = (options, key, fallback, maxLength = 100) => {
   const value = options?.[key]
   if (value === undefined || value === null || value === '') return fallback
   if (typeof value !== 'string' || value.trim().length > maxLength)
      throw invalid(`Opsi ${key} tidak valid.`)
   return value.trim()
}
const optText = (options, key, maxLength) => {
   const value = options?.[key]
   if (value === undefined || value === null) return ''
   if (typeof value !== 'string' || value.length > maxLength)
      throw invalid(`Opsi ${key} tidak valid atau terlalu panjang.`)
   return value.trim()
}
const optCount = (value, fallback) => positiveInt(value, fallback, 50)

// --- transport --------------------------------------------------------------

// Raw bounded request. Returns { status, buffer, headers } for any HTTP
// status (error bodies are read, capped, for 429 classification only) and
// throws MindgraspError TIMEOUT/NETWORK/NOT_LIVE for transport failures.
// Original error messages are never propagated: they can embed presigned
// upload URLs.
const rawRequest = async (ctx, url, { method = 'GET', headers, body, maxBytes = JSON_LIMIT, timeoutCap = REQUEST_TIMEOUT_MS } = {}) => {
   checkAlive(ctx)
   try {
      return await fetchBuffer(url, {
         method,
         headers,
         body,
         maxBytes,
         timeoutMs: requestTimeout(ctx, timeoutCap),
         signal: ctx.signal,
         fetchImpl: ctx.fetchImpl,
         readErrorBody: true,
         // Redirect hops are already public-URL validated by the transport;
         // additionally refuse an https downgrade.
         validateRedirect: target => {
            if (target.protocol !== 'https:')
               throw fail('NOT_LIVE', 'Mindgrasp mengalihkan permintaan ke URL yang tidak aman.')
            return target
         }
      })
   } catch (cause) {
      if (cause instanceof MindgraspError) throw cause
      if (ctx.signal?.aborted || remainingMs(ctx) <= 0)
         throw fail('TIMEOUT', 'Task Mindgrasp belum selesai dalam batas waktu; coba lagi nanti.')
      if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
         throw fail('TIMEOUT', 'Mindgrasp tidak merespons tepat waktu; coba lagi nanti.')
      if (cause?.code === 'DOWNLOAD_LIMIT')
         throw fail('NOT_LIVE', 'Respons Mindgrasp melebihi batas ukuran yang diizinkan.')
      if (cause?.code === 'HTTP_REDIRECT')
         throw fail('NOT_LIVE', 'Mindgrasp mengalihkan permintaan secara tidak valid.')
      throw fail('NETWORK', 'Mindgrasp tidak dapat dihubungi; periksa koneksi lalu coba lagi.')
   }
}

const quotaError = buffer => /limit for this tool/i.test(buffer.toString('utf8'))
   ? fail('QUOTA', 'Kuota guest Mindgrasp untuk tool ini habis (2x per 24 jam per IP); coba lagi nanti.')
   : fail('RATE_LIMIT', 'Terlalu banyak permintaan ke Mindgrasp; tunggu sebentar lalu coba lagi.')

// Classify a non-2xx API status without echoing the provider body.
const statusError = (status, buffer) => {
   if (status === 429) return quotaError(buffer)
   if (status === 404) return fail('NOT_FOUND', 'Tool atau task Mindgrasp tidak ditemukan.')
   if ([400, 413, 422].includes(status))
      return invalid('Input ditolak Mindgrasp; periksa teks, URL, atau file lalu coba lagi.')
   return fail('NOT_LIVE', 'Mindgrasp sedang tidak dapat memproses permintaan; coba lagi nanti.')
}

const parseJson = buffer => {
   const text = buffer.toString('utf8').trim()
   if (!text) return null
   try { return JSON.parse(text) } catch {
      throw fail('NOT_LIVE', 'Mindgrasp mengembalikan respons yang tidak valid.')
   }
}

const requestJson = async (ctx, base, path, body) => {
   const result = await rawRequest(ctx, base + path, {
      method: 'POST',
      headers: {
         accept: 'application/json',
         'content-type': 'application/json',
         origin: ORIGIN,
         referer: `${ORIGIN}/`
      },
      body: JSON.stringify(body)
   })
   if (result.status < 200 || result.status >= 300) throw statusError(result.status, result.buffer)
   return parseJson(result.buffer)
}

const sleep = (ctx, ms) => new Promise((resolve, reject) => {
   const timer = setTimeout(() => { cleanup(); resolve() }, ms)
   const onAbort = () => { cleanup(); reject(fail('TIMEOUT', 'Permintaan Mindgrasp dibatalkan.')) }
   const cleanup = () => {
      clearTimeout(timer)
      ctx.signal?.removeEventListener?.('abort', onAbort)
   }
   ctx.signal?.addEventListener?.('abort', onAbort, { once: true })
})

const pollTask = async (ctx, base, taskId) => {
   const url = `${base}/public/task/status/${encodeURIComponent(taskId)}`
   for (;;) {
      checkAlive(ctx)
      let result = null
      try {
         result = await rawRequest(ctx, url, {
            headers: { accept: 'application/json', origin: ORIGIN, referer: `${ORIGIN}/` }
         })
      } catch (cause) {
         // A single failed poll (network blip, per-request timeout) is not
         // fatal while the overall deadline remains; abort/deadline and
         // oversized/invalid responses are.
         if (!(cause instanceof MindgraspError) || cause.code === 'NOT_LIVE') throw cause
         if (ctx.signal?.aborted || remainingMs(ctx) <= 0) throw cause
      }
      if (result) {
         if (result.status === 429) throw quotaError(result.buffer)
         if (result.status === 404) throw fail('NOT_FOUND', 'Task Mindgrasp tidak ditemukan.')
         if ([400, 413, 422].includes(result.status)) throw statusError(result.status, result.buffer)
         if (result.status >= 200 && result.status < 300) {
            const data = parseJson(result.buffer)
            if (data?.status === 'SUCCESS') {
               if (!data.result || typeof data.result !== 'object')
                  throw fail('NOT_LIVE', 'Mindgrasp menyelesaikan task tanpa hasil yang valid.')
               return data.result
            }
            if (data?.status === 'FAILURE')
               throw fail('NOT_LIVE', 'Task Mindgrasp gagal diproses; coba input lain atau ulangi nanti.')
         }
         // Other statuses (5xx, unexpected) and pending states retry until
         // the overall deadline, then surface as TIMEOUT via checkAlive.
      }
      await sleep(ctx, Math.min(ctx.pollIntervalMs, Math.max(1, remainingMs(ctx))))
   }
}

const runTask = async (ctx, base, path, body) => {
   // Pemulihan setelah restart: task provider yang sudah dibuat cukup
   // di-poll ulang, tanpa membuat task baru / membakar kuota guest lagi.
   if (ctx.resumeTaskId) return pollTask(ctx, base, ctx.resumeTaskId)
   const created = await requestJson(ctx, base, path, body)
   const taskId = created?.task_id
   if ((typeof taskId !== 'string' && typeof taskId !== 'number') ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(String(taskId)))
      throw fail('NOT_LIVE', 'Mindgrasp tidak mengembalikan task yang valid.')
   try { await ctx.onTaskCreated?.(String(taskId)) } catch { /* pencatatan opsional */ }
   return pollTask(ctx, base, String(taskId))
}

// --- input validation -------------------------------------------------------

const YOUTUBE_HOSTS = new Set([
   'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
   'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be'
])
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/
// Strict host + path check (never substring): watch/shorts/live/embed/v on
// YouTube hosts, or youtu.be/<id>, always with a plausible video id.
const youtubeUrl = url => {
   const host = url.hostname.toLowerCase().replace(/\.$/, '')
   if (url.port || !YOUTUBE_HOSTS.has(host)) return null
   const segments = url.pathname.split('/').filter(Boolean)
   if (host === 'youtu.be')
      return segments.length === 1 && VIDEO_ID.test(segments[0]) ? url.href : null
   if (segments.length === 1 && segments[0] === 'watch')
      return VIDEO_ID.test(url.searchParams.get('v') || '') ? url.href : null
   if (segments.length === 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0]))
      return VIDEO_ID.test(segments[1]) ? url.href : null
   return null
}
const vimeoUrl = url => {
   const host = url.hostname.toLowerCase().replace(/\.$/, '')
   if (url.port || !['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(host)) return null
   return /^\/\d+\/?$/.test(url.pathname) || /^\/video\/\d+\/?$/.test(url.pathname) ? url.href : null
}

const parseInputUrl = text => {
   let url
   try { url = publicUrl(text, { maxLength: 2048 }) } catch {
      throw invalid('URL tidak valid; gunakan URL publik http/https tanpa kredensial.')
   }
   return url
}

const validateFile = input => {
   if (typeof input.name !== 'string' || !input.name.trim())
      throw invalid('File harus memiliki nama, misalnya "materi.pdf".')
   if (!(input.data instanceof Uint8Array))
      throw invalid('Data file harus berupa Buffer/Uint8Array.')
   if (input.contentType !== undefined && typeof input.contentType !== 'string')
      throw invalid('contentType file tidak valid.')
   // Basename only, no control characters, bounded length.
   const name = input.name.split(/[/\\]/).pop()
      .replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180)
   const extension = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
   const contentType = MIME[extension]
   if (!name || !contentType)
      throw invalid('Format file tidak didukung; gunakan PDF, DOCX, PPTX, TXT, EPUB, gambar, audio, atau video.')
   const limit = Math.min(MAX_FILE_BYTES, downloadLimit())
   if (!input.data.length) throw invalid('File kosong.')
   if (input.data.length > limit)
      throw invalid(`File melebihi batas ${Math.floor(limit / 1024 / 1024)} MB.`)
   return { name, data: input.data, contentType, media: MEDIA_EXTENSIONS.has(extension) }
}

// Only a string (text or URL) or a { name, data } file is accepted. Raw
// provider source objects are rejected: they could smuggle an object key or
// URL the caller never validated.
const resolveSource = async (ctx, input, uploader) => {
   if (typeof input === 'string') {
      const text = input.trim()
      if (!text) throw invalid('Input kosong; kirim teks, URL, atau file.')
      if (/^https?:\/\/\S+$/i.test(text)) {
         const url = parseInputUrl(text)
         const youtube = youtubeUrl(url)
         if (youtube) return { type: 'multimedia', source_type: 'video/youtube', url: youtube }
         const vimeo = vimeoUrl(url)
         if (vimeo) return { type: 'multimedia', source_type: 'video/vimeo', url: vimeo }
         return { type: 'url', url: url.href }
      }
      if (text.length > MAX_TEXT_LENGTH)
         throw invalid(`Teks terlalu panjang (maks. ${MAX_TEXT_LENGTH} karakter).`)
      return { type: 'text', content: text }
   }
   if (input && typeof input === 'object' && !Array.isArray(input) &&
      ('data' in input || 'name' in input))
      return uploader(ctx, validateFile(input))
   throw invalid('Input harus berupa teks, URL, atau file { name, data }.')
}

// --- uploads ------------------------------------------------------------------

const putUpload = async (ctx, url, { headers, body }) => {
   const target = providerHttpsUrl(url)
   if (!target)
      throw fail('NOT_LIVE', 'Mindgrasp mengembalikan URL unggah yang tidak aman; upload dibatalkan.')
   // One retry for a transient network failure, as the original module did;
   // aborts, timeouts, and HTTP failures are not retried.
   for (let attempt = 0; ; attempt++) {
      try {
         const result = await rawRequest(ctx, target, {
            method: 'PUT',
            headers,
            body,
            maxBytes: UPLOAD_RESPONSE_LIMIT,
            timeoutCap: UPLOAD_TIMEOUT_MS
         })
         if (result.status < 200 || result.status >= 300)
            throw fail('NOT_LIVE', 'Upload file ke Mindgrasp gagal; coba lagi nanti.')
         return result
      } catch (cause) {
         if (attempt === 0 && cause instanceof MindgraspError && cause.code === 'NETWORK' &&
            !ctx.signal?.aborted && remainingMs(ctx) > 0) continue
         throw cause
      }
   }
}

const uploadSummaryFile = async (ctx, file) => {
   const init = await requestJson(ctx, NEWERA, '/public/asset/upload-init', {
      file_name: file.name,
      content_type: file.contentType,
      file_size: file.data.length
   })
   if (typeof init?.path !== 'string' || !init.path || init.path.length > 1024 ||
      /[\u0000-\u001f\u007f]/.test(init.path))
      throw fail('NOT_LIVE', 'Upload Mindgrasp tidak mengembalikan kunci file yang valid.')
   await putUpload(ctx, init.url, {
      headers: { 'content-type': file.contentType },
      body: file.data
   })
   return { type: file.media ? 'multimedia' : 'file', source_type: file.contentType, key: init.path }
}

const uploadToolFile = async (ctx, file) => {
   const init = await requestJson(ctx, API, '/public/asset/multipart/initiate', {
      file_name: file.name,
      content_type: file.contentType,
      file_size: file.data.length
   })
   const objectKey = init?.object_key
   const uploadId = init?.upload_id
   if (typeof objectKey !== 'string' || !objectKey || objectKey.length > 1024 ||
      typeof uploadId !== 'string' || !uploadId || uploadId.length > 512)
      throw fail('NOT_LIVE', 'Upload Mindgrasp tidak mengembalikan sesi multipart yang valid.')
   const totalParts = Math.ceil(file.data.length / PART_BYTES)
   const presign = await requestJson(ctx, API, '/public/asset/multipart/presign', {
      object_key: objectKey,
      upload_id: uploadId,
      total_parts: totalParts,
      start_part: 1
   })
   const urls = Array.isArray(presign?.urls) ? presign.urls : []
   const byPart = new Map()
   for (const part of urls) {
      const number = part?.part_number
      if (!Number.isInteger(number) || number < 1 || number > totalParts || byPart.has(number))
         throw fail('NOT_LIVE', 'Mindgrasp mengembalikan daftar bagian upload yang tidak valid.')
      byPart.set(number, part.url)
   }
   if (byPart.size !== totalParts)
      throw fail('NOT_LIVE', 'Mindgrasp mengembalikan daftar bagian upload yang tidak lengkap.')
   const parts = []
   for (let number = 1; number <= totalParts; number++) {
      const start = (number - 1) * PART_BYTES
      const slice = file.data.subarray(start, Math.min(start + PART_BYTES, file.data.length))
      const result = await putUpload(ctx, byPart.get(number), { body: slice })
      const etag = result.headers.get('etag')?.trim()
      if (!etag || etag.length > 256)
         throw fail('NOT_LIVE', 'Upload bagian file ke Mindgrasp tidak mengembalikan ETag.')
      parts.push({ PartNumber: number, ETag: etag })
   }
   const done = await requestJson(ctx, API, '/public/asset/multipart/complete', {
      object_key: objectKey,
      upload_id: uploadId,
      parts
   })
   const key = typeof done?.object_key === 'string' && done.object_key ? done.object_key : objectKey
   if (key.length > 1024) throw fail('NOT_LIVE', 'Upload Mindgrasp mengembalikan kunci file yang tidak valid.')
   return {
      type: file.media ? 'multimedia' : 'file',
      source_type: file.contentType,
      key: key.includes('/') ? key.split('/').pop() : key
   }
}

// --- tools --------------------------------------------------------------------

export const tools = () => TOOL_CATALOG.map(([id, name, path]) => ({
   id,
   name,
   url: ORIGIN + path,
   live: true
}))

export const summarize = async (input, options = {}) => {
   const ctx = makeContext(options)
   const source = ctx.resumeTaskId ? null : await resolveSource(ctx, input, uploadSummaryFile)
   const result = await runTask(ctx, NEWERA, '/public/summary', { source, language: ctx.language })
   return {
      summary: str(result.summary),
      transcript: strOrNull(result.transcript),
      summaryGate: ['string', 'number', 'boolean'].includes(typeof result.summary_gate)
         ? result.summary_gate
         : null,
      thumbnailUrl: providerHttpsUrl(result.thumbnail_url),
      videoUrl: providerHttpsUrl(result.video_url),
      videoTitle: strOrNull(result.video_title),
      videoDuration: numOrNull(result.video_duration)
   }
}

export const transcribeYoutube = async (input, options = {}) => {
   const ctx = makeContext(options)
   if (typeof input !== 'string' || !input.trim())
      throw invalid('transcribeYoutube butuh URL YouTube yang valid.')
   const url = youtubeUrl(parseInputUrl(input.trim()))
   if (!url) throw invalid('transcribeYoutube butuh URL YouTube yang valid.')
   const source = { type: 'multimedia', source_type: 'video/youtube', url }
   const result = await runTask(ctx, NEWERA, '/public/summary', { source, language: ctx.language })
   return {
      transcript: str(result.transcript) || str(result.summary),
      segments: Array.isArray(result.transcription?.segments)
         ? result.transcription.segments
         : null,
      summary: str(result.summary),
      videoTitle: strOrNull(result.video_title),
      thumbnailUrl: providerHttpsUrl(result.thumbnail_url)
   }
}

export const notes = async (input, options = {}) => {
   const ctx = makeContext(options)
   const source = ctx.resumeTaskId ? null : await resolveSource(ctx, input, uploadToolFile)
   const result = await runTask(ctx, API, '/public/notes', { source, language: ctx.language })
   const raw = Array.isArray(result.content)
      ? result.content
      : typeof result.content === 'string' && result.content
         ? [{ content: result.content }]
         : []
   const sections = raw.slice(0, 200).map(item => ({
      id: idOrNull(item?.id),
      content: str(item?.content)
   }))
   return { sections, text: sections.map(section => section.content).join('\n\n') }
}

export const flashcards = async (input, options = {}) => {
   const ctx = makeContext(options)
   const source = ctx.resumeTaskId ? null : await resolveSource(ctx, input, uploadToolFile)
   const result = await runTask(ctx, API, '/public/flashcards', { source, language: ctx.language })
   const deck = Array.isArray(result.deck) ? result.deck : []
   return {
      cards: deck.slice(0, 500).map(card => ({
         question: str(card?.front),
         answer: str(card?.back),
         subjects: stringList(card?.subjects)
      }))
   }
}

export const quiz = async (input, options = {}) => {
   const ctx = makeContext(options)
   const quantity = optCount(options?.quantity, 15)
   let questionTypes = ['multiple_choice', 'true_false']
   if (options?.questionTypes !== undefined) {
      const value = options.questionTypes
      if (!Array.isArray(value) || !value.length || value.length > 5 ||
         value.some(type => typeof type !== 'string' || !/^[a-z_]{3,32}$/.test(type)))
         throw invalid('Opsi questionTypes tidak valid.')
      questionTypes = [...new Set(value)]
   }
   const source = ctx.resumeTaskId ? null : await resolveSource(ctx, input, uploadToolFile)
   const result = await runTask(ctx, API, '/public/quiz', {
      source,
      language: ctx.language,
      quantity,
      question_types: questionTypes
   })
   const questions = Array.isArray(result.questions) ? result.questions : []
   return {
      name: strOrNull(result.name),
      questions: questions.slice(0, 100).map(question => ({
         id: idOrNull(question?.id),
         type: strOrNull(question?.type),
         text: str(question?.text),
         options: Array.isArray(question?.options) ? question.options.slice(0, 10) : [],
         correctOptionId: idOrNull(question?.correct_option_id),
         correctAnswer: idOrNull(question?.correct_answer),
         correctAnswers: Array.isArray(question?.correct_answers)
            ? question.correct_answers.slice(0, 10)
            : idOrNull(question?.correct_answers),
         explanation: str(question?.explanation),
         subjects: stringList(question?.subjects)
      }))
   }
}

const contentTool = async (name, input, options, extra) => {
   const ctx = makeContext(options)
   // Extra options are validated before any upload/task so a bad option
   // never burns guest quota.
   const fields = extra(options || {})
   const source = ctx.resumeTaskId ? null : await resolveSource(ctx, input, uploadToolFile)
   const result = await runTask(ctx, API, `/public/tools/${name}`, {
      source,
      language: ctx.language,
      ...fields
   })
   return { content: str(result.content) }
}

export const paraphrase = (input, options = {}) => contentTool('paraphrase', input, options, opts => ({
   style: optString(opts, 'style', 'clear', 50),
   length: optString(opts, 'length', 'similar', 50),
   explain_changes: Boolean(opts.explainChanges)
}))

export const grammarCheck = (input, options = {}) => contentTool('grammar-check', input, options, opts => ({
   writing_type: optString(opts, 'writingType', 'general', 50),
   mode: optString(opts, 'mode', 'grammar-clarity', 50),
   show_explanations: opts.showExplanations !== false
}))

export const plagiarismReview = (input, options = {}) => contentTool('plagiarism-review', input, options, opts => {
   const sources = optText(opts, 'sources', 50000)
   const fields = { mode: optString(opts, 'mode', 'originality', 50), has_sources: Boolean(sources) }
   if (sources) fields.sources = sources
   return fields
})

export const homeworkHelper = (input, options = {}) => contentTool('homework-helper', input, options, opts => ({
   subject: optString(opts, 'subject', 'Any Subject')
}))

export const mathSolver = (input, options = {}) => contentTool('math-solver', input, options, opts => ({
   math_topic: optString(opts, 'mathTopic', 'Auto-Detect')
}))

export const questionGenerator = (input, options = {}) => contentTool('question-generator', input, options, opts => ({
   question_type: optString(opts, 'questionType', 'Mixed', 50),
   question_count: optCount(opts.questionCount, 5),
   difficulty: optString(opts, 'difficulty', 'Easy', 50)
}))

export const practiceTest = (input, options = {}) => contentTool('practice-test', input, options, opts => ({
   test_format: optString(opts, 'testFormat', 'mixed', 50),
   question_count: optCount(opts.questionCount, 5)
}))

export const essayWriter = (input, options = {}) => contentTool('essay-writer', input, options, opts => {
   const fields = {
      citation_format: optString(opts, 'citationFormat', 'APA', 50),
      search_citations: Boolean(opts.searchCitations)
   }
   const essayType = optString(opts, 'essayType', '', 50)
   if (essayType) fields.essay_type = essayType
   return fields
})

export const thesisGenerator = (input, options = {}) => contentTool('thesis-generator', input, options, opts => ({
   essay_type: optString(opts, 'essayType', 'Argumentative', 50)
}))

export const academicWriter = (input, options = {}) => contentTool('academic-writer', input, options, opts => {
   const fields = {
      paper_type: optString(opts, 'paperType', 'research-paper', 50),
      citation_format: optString(opts, 'citationFormat', 'APA', 50),
      page_length: optCount(opts.pageLength, 5)
   }
   const rubric = optText(opts, 'rubric', 20000)
   if (rubric) fields.rubric = rubric
   if (opts.sourceUrls !== undefined) {
      if (!Array.isArray(opts.sourceUrls) || opts.sourceUrls.length > 10)
         throw invalid('Opsi sourceUrls tidak valid (maks. 10 URL).')
      fields.source_urls = opts.sourceUrls.map(value => {
         if (typeof value !== 'string') throw invalid('Opsi sourceUrls harus berisi URL publik.')
         return parseInputUrl(value.trim()).href
      })
   }
   return fields
})

export default {
   tools,
   summarize,
   transcribeYoutube,
   notes,
   flashcards,
   quiz,
   paraphrase,
   grammarCheck,
   plagiarismReview,
   homeworkHelper,
   mathSolver,
   questionGenerator,
   practiceTest,
   essayWriter,
   thesisGenerator,
   academicWriter,
   MindgraspError
}
