import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchBuffer, fetchResource, publicUrl, MAX_URL_LENGTH } from '../lib/http.js'
import { request } from '../lib/request.js'

const ok = (body = 'ok', init = {}) => new Response(body, { status: 200, ...init })
const redirect = (location, status = 302) => new Response(null, { status, headers: { location } })

test('private, credentialed and non-http URLs are rejected before any fetch', async () => {
   let calls = 0
   const fetchImpl = async () => { calls++; return ok() }
   const rejected = [
      'http://127.0.0.1/admin', 'http://10.0.0.5/', 'http://172.16.0.1/', 'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
      'http://[fd00::1]/', 'http://localhost:3000/', 'http://metadata.google.internal/',
      'http://service.internal/', 'http://intranet/', 'https://user:pass@example.com/a',
      'file:///etc/passwd', 'ftp://example.com/a', 'bukan-url', '', 42, null
   ]
   for (const url of rejected) {
      await assert.rejects(fetchBuffer(url, { fetchImpl }), TypeError, String(url))
      await assert.rejects(request(url, { fetchImpl }), TypeError, String(url))
   }
   assert.equal(calls, 0)
})

test('signed public URLs up to the transport cap are accepted, longer ones rejected', async () => {
   const seen = []
   const fetchImpl = async url => { seen.push(url); return ok('{"ok":true}', { headers: { 'content-type': 'application/json' } }) }
   // Query-string credentials (signed CDN URLs) are fine; userinfo is not.
   const signed = `https://cdn.example.test/a.mp4?token=${'x'.repeat(3000)}&expires=9999999999`
   assert.ok(signed.length > 2048 && signed.length < MAX_URL_LENGTH)
   assert.deepEqual(await request(signed, { fetchImpl }), { ok: true })
   assert.equal(seen[0], signed)
   const tooLong = `https://cdn.example.test/a.mp4?token=${'x'.repeat(MAX_URL_LENGTH)}`
   await assert.rejects(fetchBuffer(tooLong, { fetchImpl }), TypeError)
   await assert.rejects(fetchBuffer('https://cdn.example.test/a.mp4', { fetchImpl, maxUrlLength: 10 }), TypeError)
   assert.equal(seen.length, 1)
})

test('public redirects are followed hop by hop with manual redirect mode', async () => {
   const calls = []
   const fetchImpl = async (url, init) => {
      calls.push({ url, init })
      if (url === 'https://example.test/start') return redirect('/next')
      if (url === 'https://example.test/next') return redirect('https://cdn.example.test/file.txt')
      return ok('isi')
   }
   const result = await fetchBuffer('https://example.test/start', { fetchImpl })
   assert.equal(result.buffer.toString(), 'isi')
   assert.equal(result.url, 'https://cdn.example.test/file.txt')
   assert.equal(calls.length, 3)
   assert.ok(calls.every(call => call.init.redirect === 'manual'))
})

test('redirect to a private or credentialed URL is rejected and never fetched', async () => {
   for (const location of ['http://127.0.0.1/admin', 'http://169.254.169.254/', 'https://user:pass@cdn.example.test/a', 'file:///etc/passwd']) {
      const calls = []
      const fetchImpl = async url => { calls.push(url); return redirect(location) }
      await assert.rejects(fetchBuffer('https://example.test/start', { fetchImpl }), TypeError, location)
      assert.deepEqual(calls, ['https://example.test/start'])
   }
})

test('redirect limit is enforced, including an explicit zero', async () => {
   let calls = 0
   const loop = async () => { calls++; return redirect('/loop') }
   await assert.rejects(fetchBuffer('https://example.test/loop', { fetchImpl: loop, maxRedirects: 2 }), { code: 'HTTP_REDIRECT' })
   assert.equal(calls, 3)
   calls = 0
   await assert.rejects(fetchBuffer('https://example.test/loop', { fetchImpl: loop, maxRedirects: 0 }), { code: 'HTTP_REDIRECT' })
   assert.equal(calls, 1)
})

test('validateRedirect stays an additional allowlist and its return value is revalidated', async () => {
   const fetchImpl = async url => url.endsWith('/start') ? redirect('https://other.example.test/a') : ok()
   await assert.rejects(
      fetchBuffer('https://example.test/start', { fetchImpl, validateRedirect: target => { if (target.hostname !== 'example.test') throw new Error('host ditolak') } }),
      /host ditolak/
   )
   // A validator must not be able to smuggle in a private target.
   await assert.rejects(
      fetchBuffer('https://example.test/start', { fetchImpl, validateRedirect: () => 'http://127.0.0.1/admin' }),
      TypeError
   )
})

test('redirect method/body transitions follow fetch semantics', async () => {
   const seen = []
   const fetchImpl = async (url, init) => {
      seen.push({ url, method: init.method, body: init.body, headers: new Headers(init.headers) })
      return url.endsWith('/start') ? redirect('/target', fetchImpl.status) : ok()
   }
   fetchImpl.status = 303
   await fetchBuffer('https://example.test/start', { fetchImpl, method: 'POST', body: 'payload', headers: { 'content-type': 'text/plain' } })
   assert.equal(seen[1].method, 'GET')
   assert.equal(seen[1].body, undefined)
   assert.equal(seen[1].headers.get('content-type'), null)

   seen.length = 0
   fetchImpl.status = 307
   await fetchBuffer('https://example.test/start', { fetchImpl, method: 'POST', body: 'payload' })
   assert.equal(seen[1].method, 'POST')
   assert.equal(seen[1].body, 'payload')
})

test('credential headers are stripped on cross-origin redirect, kept same-origin', async () => {
   const seen = []
   const fetchImpl = async (url, init) => {
      seen.push(new Headers(init.headers))
      if (url === 'https://example.test/start') return redirect('/same')
      if (url === 'https://example.test/same') return redirect('https://cdn.example.test/file')
      return ok()
   }
   await fetchBuffer('https://example.test/start', {
      fetchImpl, headers: { authorization: 'Bearer rahasia', cookie: 'sesi=1', 'x-keep': 'yes' }
   })
   assert.equal(seen[1].get('authorization'), 'Bearer rahasia')
   assert.equal(seen[1].get('cookie'), 'sesi=1')
   assert.equal(seen[2].get('authorization'), null)
   assert.equal(seen[2].get('cookie'), null)
   assert.equal(seen[2].get('x-keep'), 'yes')
})

test('content-length and streamed bytes are both capped', async () => {
   await assert.rejects(
      fetchBuffer('https://cdn.example.test/big', { maxBytes: 4, fetchImpl: async () => ok('12345', { headers: { 'content-length': '5' } }) }),
      { code: 'DOWNLOAD_LIMIT' }
   )
   // No (or lying) content-length: the streaming check still stops it.
   const chunks = new ReadableStream({
      start(controller) {
         controller.enqueue(new TextEncoder().encode('1234'))
         controller.enqueue(new TextEncoder().encode('5678'))
         controller.close()
      }
   })
   await assert.rejects(
      fetchBuffer('https://cdn.example.test/big', { maxBytes: 4, fetchImpl: async () => new Response(chunks) }),
      { code: 'DOWNLOAD_LIMIT' }
   )
   await assert.rejects(fetchBuffer('https://cdn.example.test/a', { maxBytes: Infinity, fetchImpl: async () => ok() }), TypeError)
   await assert.rejects(fetchBuffer('https://cdn.example.test/a', { maxBytes: NaN, fetchImpl: async () => ok() }), TypeError)
})

test('HTTP errors throw with status code unless readErrorBody is set', async () => {
   const fetchImpl = async () => new Response('tidak ada', { status: 404, headers: { 'content-type': 'text/plain' } })
   await assert.rejects(fetchBuffer('https://example.test/missing', { fetchImpl }), { code: 'HTTP_404' })
   const result = await fetchBuffer('https://example.test/missing', { fetchImpl, readErrorBody: true })
   assert.equal(result.status, 404)
   assert.equal(result.buffer.toString(), 'tidak ada')
})

test('timeout and caller abort stop a hanging fetch', async () => {
   const hanging = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
   })
   await assert.rejects(fetchBuffer('https://example.test/slow', { fetchImpl: hanging, timeoutMs: 20 }), { name: 'TimeoutError' })
   const controller = new AbortController()
   const pending = fetchBuffer('https://example.test/slow', { fetchImpl: hanging, signal: controller.signal, timeoutMs: 5000 })
   controller.abort()
   await assert.rejects(pending, { name: 'AbortError' })
})

test('header probe pattern: HEAD with maxBytes Infinity reports a large file without a body', async () => {
   const fetchImpl = async (url, init) => {
      assert.equal(init.method, 'HEAD')
      return new Response(null, { status: 200, headers: { 'content-length': String(500 * 1024 * 1024), 'content-type': 'video/mp4' } })
   }
   const { response, stream } = await fetchResource('https://cdn.example.test/movie.mp4', { method: 'HEAD', maxBytes: Infinity, fetchImpl })
   stream.destroy()
   assert.equal(response.headers.get('content-length'), String(500 * 1024 * 1024))
})

test('publicUrl keeps its stricter default for user-supplied URLs', () => {
   assert.equal(publicUrl('https://example.com/a?token=abc').hostname, 'example.com')
   assert.throws(() => publicUrl(`https://example.com/${'a'.repeat(3000)}`), TypeError)
   assert.throws(() => publicUrl('http://127.0.0.1/'), TypeError)
})
