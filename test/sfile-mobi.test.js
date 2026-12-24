import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { SfileMobi } from '../lib/scrapers/sfile-mobi.js'

// Offline mock: sesi Sfile hanya boleh memakai cookie segar dari respons
// sfile.co. Tidak ada cookie hardcoded/fallback; kegagalan sesi harus
// jujur (throw / status error), bukan sukses karangan.

const responseWithCookies = (cookies, body = '<html></html>') => {
   const headers = new Headers({ 'content-type': 'text/html' })
   for (const cookie of cookies) headers.append('set-cookie', cookie)
   return new Response(body, { status: 200, headers })
}

const withFetch = async (t, fetchImpl) => {
   const original = SfileMobi.fetchImpl
   SfileMobi.fetchImpl = fetchImpl
   t.after(() => { SfileMobi.fetchImpl = original })
}

test('session cookies come only from fresh sfile responses', async t => {
   const seen = []
   await withFetch(t, async (url, init) => {
      seen.push({ url, cookie: init.headers.get?.('cookie') ?? init.headers.Cookie ?? init.headers.cookie })
      if (seen.length === 1)
         return responseWithCookies(['PHPSESSID=fresh-satu; Path=/; HttpOnly', 'tema=terang; Path=/'])
      return responseWithCookies(['PHPSESSID=fresh-dua; Path=/; HttpOnly'])
   })
   const header = await SfileMobi._getSessionCookies()
   assert.equal(seen.length, 2)
   // Request kedua hanya membawa cookie segar dari respons pertama.
   assert.match(seen[1].cookie, /PHPSESSID=fresh-satu/)
   assert.match(seen[1].cookie, /tema=terang/)
   // Rotasi sesi dari respons kedua menimpa yang lama; tidak ada nama lain.
   assert.match(header, /PHPSESSID=fresh-dua/)
   assert.doesNotMatch(header, /fresh-satu/)
   assert.deepEqual(
      header.split('; ').map(pair => pair.split('=')[0]).sort(),
      ['PHPSESSID', 'tema']
   )
})

test('missing fresh PHPSESSID fails honestly instead of inventing a cookie', async t => {
   let calls = 0
   await withFetch(t, async () => {
      calls++
      return responseWithCookies(['tema=terang; Path=/'])
   })
   await assert.rejects(SfileMobi._getSessionCookies(), /Sesi Sfile tidak didapat/)
   assert.equal(calls, 1)
})

test('session request failure propagates, no static fallback cookie', async t => {
   await withFetch(t, async () => { throw new Error('jaringan putus') })
   await assert.rejects(SfileMobi._getSessionCookies(), /jaringan putus/)
})

test('upload reports error (never success) when the session cannot be obtained', async t => {
   await withFetch(t, async () => responseWithCookies([]))
   const result = await SfileMobi.upload('contoh.txt', Buffer.from('isi'))
   assert.equal(result.status, 'error')
   assert.match(result.message, /Sesi Sfile tidak didapat/)
})

test('source contains no hardcoded session cookie values', async () => {
   const source = await readFile(new URL('../lib/scrapers/sfile-mobi.js', import.meta.url), 'utf8')
   assert.doesNotMatch(source, /requiredCookies/)
   assert.doesNotMatch(source, /PHPSESSID=[A-Za-z0-9]/)
   assert.doesNotMatch(source, /['"]_u=[A-Za-z0-9]/)
})
