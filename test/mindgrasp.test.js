import test from 'node:test'
import assert from 'node:assert/strict'
import mindgrasp, {
   tools, summarize, transcribeYoutube, notes, flashcards, quiz, paraphrase,
   MindgraspError
} from '../lib/scrapers/mindgrasp.js'

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
   status,
   headers: { 'content-type': 'application/json', ...headers }
})

// Mock fetchImpl: real Response objects (status/ok/headers/body stream) so
// requests travel through the bounded transport in lib/http.js exactly as in
// production. `handler(call)` returns a Response or throws.
const makeFetch = handler => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const call = {
         url: String(url),
         method: init.method || 'GET',
         headers: init.headers,
         body: init.body,
         json: typeof init.body === 'string' ? JSON.parse(init.body) : null
      }
      calls.push(call)
      return handler(call, calls)
   }
   return { calls, fetchImpl }
}

// Standard async flow: task creation POST, then status polls answering from
// `statuses` in order (last one repeats).
const taskFetch = (result, statuses) => makeFetch(call => {
   const { pathname } = new URL(call.url)
   if (pathname.startsWith('/public/task/status/')) {
      const status = statuses?.length > 1 ? statuses.shift() : statuses?.[0]
      if (status instanceof Error) throw status
      if (status instanceof Response) return status
      return json(status || { status: 'SUCCESS', result })
   }
   return json({ task_id: 'task-1' })
})

const rejectsCode = async (promise, code) => {
   await assert.rejects(promise, error => {
      assert.ok(error instanceof MindgraspError, `expected MindgraspError, got ${error}`)
      assert.equal(error.code, code)
      return true
   })
}

test('tools lists exactly the 15 live guest tools', () => {
   const catalog = tools()
   assert.equal(catalog.length, 15)
   assert.deepEqual(catalog.map(tool => tool.id), [
      'summarize', 'transcribeYoutube', 'notes', 'flashcards', 'quiz',
      'paraphrase', 'grammarCheck', 'plagiarismReview', 'homeworkHelper',
      'mathSolver', 'questionGenerator', 'practiceTest', 'essayWriter',
      'thesisGenerator', 'academicWriter'
   ])
   assert.ok(catalog.every(tool => tool.live === true && tool.url.startsWith('https://www.mindgrasp.ai/')))
   assert.equal(typeof mindgrasp.summarize, 'function')
   assert.equal(mindgrasp.MindgraspError, MindgraspError)
})

test('summarize sends text source with default language id and parses result', async () => {
   const { calls, fetchImpl } = taskFetch({
      summary: 'Ringkasan fotosintesis.',
      transcript: null,
      summary_gate: null,
      thumbnail_url: 'https://cdn.example.test/thumb.jpg',
      video_url: 'http://insecure.example.test/video',
      video_title: 'Judul',
      video_duration: 42
   }, [{ status: 'PENDING' }, {
      status: 'SUCCESS',
      result: {
         summary: 'Ringkasan fotosintesis.',
         thumbnail_url: 'https://cdn.example.test/thumb.jpg',
         video_url: 'http://insecure.example.test/video',
         video_title: 'Judul',
         video_duration: 42
      }
   }])
   const result = await summarize('Fotosintesis adalah proses tumbuhan.', { fetchImpl, pollIntervalMs: 1 })
   assert.equal(result.summary, 'Ringkasan fotosintesis.')
   assert.equal(result.transcript, null)
   assert.equal(result.thumbnailUrl, 'https://cdn.example.test/thumb.jpg')
   assert.equal(result.videoUrl, null)
   assert.equal(result.videoTitle, 'Judul')
   assert.equal(result.videoDuration, 42)
   const create = calls.find(call => call.method === 'POST')
   assert.equal(new URL(create.url).pathname, '/public/summary')
   assert.deepEqual(create.json, {
      source: { type: 'text', content: 'Fotosintesis adalah proses tumbuhan.' },
      language: 'id'
   })
})

test('summarize classifies article and YouTube URLs, rejects private URLs', async () => {
   const { calls, fetchImpl } = taskFetch({ summary: 'ok' })
   await summarize('https://example.com/artikel', { fetchImpl, language: 'en' })
   await summarize('https://www.youtube.com/watch?v=jNQXAC9IVRw', { fetchImpl })
   const sources = calls.filter(call => call.method === 'POST').map(call => call.json.source)
   assert.deepEqual(sources[0], { type: 'url', url: 'https://example.com/artikel' })
   assert.deepEqual(sources[1], {
      type: 'multimedia',
      source_type: 'video/youtube',
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw'
   })
   const before = calls.length
   await rejectsCode(summarize('http://127.0.0.1/admin', { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(summarize('https://user:pass@example.com/x', { fetchImpl }), 'INVALID_INPUT')
   assert.equal(calls.length, before)
})

test('transcribeYoutube accepts strict YouTube URLs only', async () => {
   const { calls, fetchImpl } = taskFetch({
      transcript: 'halo dunia',
      summary: 'ringkas',
      transcription: { segments: [{ start: 0, end: 1, text: 'halo' }] },
      video_title: 'Me at the zoo'
   })
   const result = await transcribeYoutube('https://youtu.be/jNQXAC9IVRw', { fetchImpl })
   assert.equal(result.transcript, 'halo dunia')
   assert.equal(result.segments.length, 1)
   assert.equal(result.videoTitle, 'Me at the zoo')
   assert.equal(calls[0].json.source.source_type, 'video/youtube')

   const before = calls.length
   for (const bad of [
      'https://example.com/watch?v=jNQXAC9IVRw',
      'https://youtube.com.evil.example/watch?v=jNQXAC9IVRw',
      'https://www.youtube.com/watch',
      'https://www.youtube.com/feed/subscriptions',
      'bukan url',
      ''
   ]) await rejectsCode(transcribeYoutube(bad, { fetchImpl }), 'INVALID_INPUT')
   assert.equal(calls.length, before)
})

test('notes multipart upload: sanitized name, ETag parts, sections+text', async () => {
   const data = Buffer.from('isi materi pelajaran')
   const { calls, fetchImpl } = makeFetch(call => {
      const { pathname } = new URL(call.url)
      if (pathname === '/public/asset/multipart/initiate')
         return json({ object_key: 'uploads/abc123.pdf', upload_id: 'upload-1' })
      if (pathname === '/public/asset/multipart/presign')
         return json({ urls: [{ part_number: 1, url: 'https://storage.example.test/part?sig=secret' }] })
      if (call.method === 'PUT')
         return new Response('', { status: 200, headers: { etag: '"etag-1"' } })
      if (pathname === '/public/asset/multipart/complete') return json({ object_key: 'uploads/abc123.pdf' })
      if (pathname === '/public/notes') return json({ task_id: 'task-9' })
      if (pathname.startsWith('/public/task/status/'))
         return json({ status: 'SUCCESS', result: { content: [
            { id: 's1', content: '# Bab 1' },
            { id: 's2', content: 'Isi bab.' }
         ] } })
      throw new Error(`unexpected ${call.method} ${call.url}`)
   })
   const result = await notes({ name: '../materi.pdf', data }, { fetchImpl, pollIntervalMs: 1 })
   assert.deepEqual(result.sections, [
      { id: 's1', content: '# Bab 1' },
      { id: 's2', content: 'Isi bab.' }
   ])
   assert.equal(result.text, '# Bab 1\n\nIsi bab.')

   const initiate = calls.find(call => call.url.includes('multipart/initiate'))
   assert.equal(initiate.json.file_name, 'materi.pdf')
   assert.equal(initiate.json.content_type, 'application/pdf')
   const put = calls.find(call => call.method === 'PUT')
   assert.deepEqual(Buffer.from(put.body), data)
   const complete = calls.find(call => call.url.includes('multipart/complete'))
   assert.deepEqual(complete.json.parts, [{ PartNumber: 1, ETag: '"etag-1"' }])
   const create = calls.find(call => new URL(call.url).pathname === '/public/notes')
   assert.deepEqual(create.json.source, {
      type: 'file',
      source_type: 'application/pdf',
      key: 'abc123.pdf'
   })
})

test('flashcards and quiz parse decks/questions and clamp quantity', async () => {
   const cards = taskFetch({ deck: [
      { front: 'Apa itu fotosintesis?', back: 'Proses tumbuhan.', subjects: ['Biologi'] }
   ] })
   const deck = await flashcards('Materi biologi.', { fetchImpl: cards.fetchImpl })
   assert.deepEqual(deck.cards, [
      { question: 'Apa itu fotosintesis?', answer: 'Proses tumbuhan.', subjects: ['Biologi'] }
   ])

   const quizMock = taskFetch({ name: 'Kuis Biologi', questions: [{
      id: 'q1',
      type: 'multiple_choice',
      text: 'Hasil fotosintesis?',
      options: [{ id: 'a', text: 'Oksigen' }, { id: 'b', text: 'CO2' }],
      correct_option_id: 'a',
      explanation: 'Oksigen dilepas.',
      subjects: ['Biologi']
   }] })
   const result = await quiz('Materi biologi.', { fetchImpl: quizMock.fetchImpl, quantity: 999 })
   assert.equal(result.name, 'Kuis Biologi')
   assert.equal(result.questions[0].correctOptionId, 'a')
   assert.equal(result.questions[0].options.length, 2)
   assert.equal(quizMock.calls[0].json.quantity, 50)
   assert.deepEqual(quizMock.calls[0].json.question_types, ['multiple_choice', 'true_false'])
})

test('content tools return content with validated extra options', async () => {
   const { calls, fetchImpl } = taskFetch({ content: 'Parafrase hasil.' })
   const result = await paraphrase('Kalimat asli.', { fetchImpl })
   assert.deepEqual(result, { content: 'Parafrase hasil.' })
   assert.equal(new URL(calls[0].url).pathname, '/public/tools/paraphrase')
   assert.equal(calls[0].json.style, 'clear')
   assert.equal(calls[0].json.language, 'id')
})

test('429 distinguishes QUOTA from RATE_LIMIT without leaking the body', async () => {
   const quota = makeFetch(() => json({ detail: 'You have reached the limit for this tool. secret-marker' }, 429))
   await assert.rejects(summarize('teks', { fetchImpl: quota.fetchImpl }), error => {
      assert.equal(error.code, 'QUOTA')
      assert.ok(!error.message.includes('secret-marker'))
      return true
   })
   const limited = makeFetch(() => json({ detail: 'Too many requests. secret-marker' }, 429))
   await assert.rejects(summarize('teks', { fetchImpl: limited.fetchImpl }), error => {
      assert.equal(error.code, 'RATE_LIMIT')
      assert.ok(!error.message.includes('secret-marker'))
      return true
   })
})

test('400 maps to INVALID_INPUT and 500 to NOT_LIVE, bodies never echoed', async () => {
   const bad = makeFetch(() => json({ detail: 'secret-marker' }, 400))
   await assert.rejects(notes('teks', { fetchImpl: bad.fetchImpl }), error =>
      error.code === 'INVALID_INPUT' && !error.message.includes('secret-marker'))
   const broken = makeFetch(() => json({ detail: 'secret-marker' }, 500))
   await assert.rejects(notes('teks', { fetchImpl: broken.fetchImpl }), error =>
      error.code === 'NOT_LIVE' && !error.message.includes('secret-marker'))
})

test('poll FAILURE is NOT_LIVE and poll 404 is NOT_FOUND', async () => {
   const failure = taskFetch(null, [{ status: 'FAILURE' }])
   await rejectsCode(notes('teks', { fetchImpl: failure.fetchImpl, pollIntervalMs: 1 }), 'NOT_LIVE')
   const missing = taskFetch(null, [json({ detail: 'gone' }, 404)])
   await rejectsCode(notes('teks', { fetchImpl: missing.fetchImpl, pollIntervalMs: 1 }), 'NOT_FOUND')
})

test('poll retries transient network errors and surfaces 429 during poll', async () => {
   const flaky = taskFetch({ content: 'selesai' }, [
      new TypeError('fetch failed https://storage.example.test/?sig=secret'),
      { status: 'SUCCESS', result: { content: 'selesai' } }
   ])
   const result = await paraphrase('teks', { fetchImpl: flaky.fetchImpl, pollIntervalMs: 1 })
   assert.equal(result.content, 'selesai')

   const quota = taskFetch(null, [json({ detail: 'limit for this tool' }, 429)])
   await rejectsCode(
      paraphrase('teks', { fetchImpl: quota.fetchImpl, pollIntervalMs: 1 }), 'QUOTA')
})

test('poll deadline expiry is TIMEOUT', async () => {
   const pending = taskFetch(null, [{ status: 'PENDING' }])
   await rejectsCode(
      notes('teks', { fetchImpl: pending.fetchImpl, pollIntervalMs: 5, timeoutMs: 80 }),
      'TIMEOUT')
})

test('summarize file upload uses presigned PUT and file source key', async () => {
   const { calls, fetchImpl } = makeFetch(call => {
      const { pathname } = new URL(call.url)
      if (pathname === '/public/asset/upload-init')
         return json({ path: 'uploads/materi.txt', url: 'https://storage.example.test/put?sig=secret' })
      if (call.method === 'PUT') return new Response('', { status: 200 })
      if (pathname === '/public/summary') return json({ task_id: 'task-2' })
      if (pathname.startsWith('/public/task/status/'))
         return json({ status: 'SUCCESS', result: { summary: 'ringkasan file' } })
      throw new Error(`unexpected ${call.method} ${call.url}`)
   })
   const result = await summarize(
      { name: 'materi.txt', data: Buffer.from('isi file') },
      { fetchImpl, pollIntervalMs: 1 })
   assert.equal(result.summary, 'ringkasan file')
   const create = calls.find(call => new URL(call.url).pathname === '/public/summary')
   assert.deepEqual(create.json.source, {
      type: 'file',
      source_type: 'text/plain',
      key: 'uploads/materi.txt'
   })
})

test('presigned upload URL must be public HTTPS before any PUT', async () => {
   for (const url of [
      'http://storage.example.test/put?sig=secret',
      'https://127.0.0.1/put?sig=secret',
      'https://user:pass@storage.example.test/put'
   ]) {
      const { calls, fetchImpl } = makeFetch(call => {
         if (new URL(call.url).pathname === '/public/asset/upload-init')
            return json({ path: 'uploads/materi.txt', url })
         throw new Error(`PUT must not happen: ${call.url}`)
      })
      await assert.rejects(
         summarize({ name: 'materi.txt', data: Buffer.from('isi') }, { fetchImpl }),
         error => error.code === 'NOT_LIVE' && !error.message.includes('secret'))
      assert.ok(!calls.some(call => call.method === 'PUT'))
   }
})

test('file validation rejects empty, unsupported, and oversized files pre-network', async () => {
   const { calls, fetchImpl } = makeFetch(() => { throw new Error('network must not happen') })
   await rejectsCode(notes({ name: 'materi.pdf', data: Buffer.alloc(0) }, { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(notes({ name: 'program.exe', data: Buffer.from('x') }, { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(
      notes({ name: 'besar.pdf', data: Buffer.alloc(20 * 1024 * 1024 + 1) }, { fetchImpl }),
      'INVALID_INPUT')
   await rejectsCode(notes({ data: Buffer.from('x') }, { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(notes({ name: 'materi.pdf', data: 'bukan buffer' }, { fetchImpl }), 'INVALID_INPUT')
   assert.equal(calls.length, 0)
})

test('empty input, raw source objects, and bad language are INVALID_INPUT pre-network', async () => {
   const { calls, fetchImpl } = makeFetch(() => { throw new Error('network must not happen') })
   await rejectsCode(summarize('   ', { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(notes(null, { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(paraphrase('', { fetchImpl }), 'INVALID_INPUT')
   // Raw provider source objects could smuggle a key/url; never accepted.
   await rejectsCode(notes({ type: 'file', key: 'uploads/secret.pdf' }, { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(notes({ type: 'text', content: 'halo' }, { fetchImpl }), 'INVALID_INPUT')
   await rejectsCode(summarize('teks', { fetchImpl, language: 'id;drop' }), 'INVALID_INPUT')
   const aborted = new AbortController()
   aborted.abort()
   await rejectsCode(summarize('teks', { fetchImpl, signal: aborted.signal }), 'TIMEOUT')
   assert.equal(calls.length, 0)
})
