import test from 'node:test'
import assert from 'node:assert/strict'
import {
   TemplateViralError, clearTemplateViralCache, normalizeTemplateViralTitle,
   parseTemplateViralDetail, parseTemplateViralId, parseTemplateViralListing,
   pickTemplateViralCapcutMatch, scoreTemplateViralCapcutMatch,
   scoreTemplateViralTitle, templateViralDetail, templateViralListing,
   templateViralSearch
} from '../lib/scrapers/templateviral.js'

// Offline: fixture HTML realistis bentuk SSR templateviral.web.id,
// tanpa jaringan live (fetchImpl palsu untuk jalur fetch/cache).

const listingHtml = `
<html><head><title>Preset Alight Motion</title></head><body>
<div class="tv-entry"><h1>Preset Alight Motion Viral</h1>
<a href="/id/alight-motion/3-foto">3 foto</a>
<a href="/id/alight-motion/9-16">9:16</a>
<a href="/id/t/532">JJ Foto Jedag &amp; Jedug</a>
<a href="/id/t/533">Preset Sad Girl Aesthetic</a>
<a href="/id/t/532">JJ Foto Jedag &amp; Jedug</a>
<a href="https://templateviral.web.id/id/t/534"><img alt="Cover 534">JJ Beat Sync</a>
<a href="/id/capcut">Template CapCut</a>
</div></body></html>`

const detailHtml = `
<html><head><title>JJ Foto Jedag</title></head><body>
<div class="tv-entry"><h1>JJ Foto Jedag &amp; Jedug</h1>
<p>Pakai preset Alight Motion ini (3 foto, 12 detik, 9:16) untuk edit JJ.</p>
<p>Teks di template: Halo · Dunia</p>
<p>Lagu: DJ Jedag · Remix</p>
<p>Kreator: Dhika</p>
<a href="/id/t/600">Terkait SSR</a>
</div>
<script>window.__TV_INITIAL__ = {"id":532,"title":"JJ Foto Jedag & Jedug","app":"alight-motion","ratio":"9:16","duration_s":12,"slots":3,"author":"Dhika","songs":["DJ Jedag"],"related":[{"id":601,"title":"JJ Foto Lain","app":"alight-motion","slots":4,"duration_s":10},{"id":532,"title":"Diri sendiri","app":"alight-motion","slots":3,"duration_s":12},{"id":602,"title":"Template CapCut JJ","app":"capcut","slots":2,"duration_s":9}]};</script>
</body></html>`

test('parse listing: item dedup, judul entity, facet, app konteks', () => {
   const listing = parseTemplateViralListing(listingHtml, { app: 'alight-motion' })
   assert.equal(listing.title, 'Preset Alight Motion Viral')
   assert.deepEqual(listing.items.map(item => item.id), ['532', '533', '534'])
   assert.equal(listing.items[0].title, 'JJ Foto Jedag & Jedug')
   assert.equal(listing.items[0].app, 'alight-motion')
   assert.equal(listing.items[0].cover, 'https://templateviral.web.id/api/t/532/cover')
   assert.equal(listing.items[0].previewUrl, 'https://templateviral.web.id/api/t/532/preview.mp4')
   assert.deepEqual(listing.facets.map(facet => facet.slug), ['3-foto', '9-16'])
})

test('parse detail: __TV_INITIAL__ + paragraf SSR + related tanpa diri sendiri', () => {
   const detail = parseTemplateViralDetail(detailHtml, '532')
   assert.equal(detail.id, '532')
   assert.equal(detail.app, 'alight-motion')
   assert.equal(detail.slots, 3)
   assert.equal(detail.durationS, 12)
   assert.equal(detail.ratio, '9:16')
   assert.equal(detail.author, 'Dhika')
   assert.deepEqual(detail.songs, ['DJ Jedag'])
   assert.deepEqual(detail.texts, ['Halo', 'Dunia'])
   assert.deepEqual(detail.related.map(item => item.id), ['601', '602'])
   assert.equal(detail.related[1].app, 'capcut')
   assert.equal(detail.editorUrl, 'https://templateviral.web.id/id/t/532')
})

test('parse detail tanpa __TV_INITIAL__: metadata dari paragraf Pakai', () => {
   const html = `<div class="tv-entry"><h1>Template CapCut JJ</h1>
      <p>Pakai template CapCut ini (2 foto, 9.5 detik, 9:16).</p>
      <p>Lagu: Lagu A · Lagu B</p><p>Kreator: Seseorang</p>
      <a href="/id/t/700">Terkait</a></div>`
   const detail = parseTemplateViralDetail(html, 'https://templateviral.web.id/id/t/699')
   assert.equal(detail.app, 'capcut')
   assert.equal(detail.slots, 2)
   assert.equal(detail.durationS, 9.5)
   assert.deepEqual(detail.songs, ['Lagu A', 'Lagu B'])
   assert.equal(detail.author, 'Seseorang')
   assert.deepEqual(detail.related.map(item => item.id), ['700'])
})

test('detail shell SPA tanpa metadata ditolak jujur; id invalid ditolak', () => {
   assert.throws(
      () => parseTemplateViralDetail('<html><body><div id="app"></div></body></html>', '999999'),
      error => error instanceof TemplateViralError && error.code === 'TVIRAL_NOT_FOUND')
   for (const bad of ['', 'abc', 'https://example.com/t/532', 'https://templateviral.web.id/id/alight-motion', '-1'])
      assert.throws(() => parseTemplateViralId(bad),
         error => error.code === 'TVIRAL_INVALID_INPUT', bad)
   assert.equal(parseTemplateViralId('532'), '532')
   assert.equal(parseTemplateViralId('https://templateviral.web.id/t/532'), '532')
   assert.equal(parseTemplateViralId('https://templateviral.web.id/id/t/532/'), '532')
})

test('normalisasi + skor judul untuk search', () => {
   assert.equal(normalizeTemplateViralTitle('JJ Foto!! Jedag—Jedug 🔥'), 'jj foto jedag jedug')
   assert.equal(scoreTemplateViralTitle('JJ Foto', 'jj foto'), 100)
   assert.ok(scoreTemplateViralTitle('jj foto', 'JJ Foto Jedag Jedug') >= 75)
   assert.ok(scoreTemplateViralTitle('jedag sad', 'JJ Jedag Viral') > 0)
   assert.equal(scoreTemplateViralTitle('jedag', 'Template Lain Sekali'), 0)
   assert.equal(scoreTemplateViralTitle('', 'JJ'), 0)
})

test('skor/pick padanan CapCut: kuat hanya judul persis/memuat, bonus durasi/rasio', () => {
   const detail = { title: 'JJ Foto Jedag', durationS: 12, slots: 3, ratio: '9:16' }
   const exact = { id: '1', title: 'JJ Foto Jedag', durationMs: 12000, width: 1080, height: 1920, free: true }
   const contains = { id: '2', title: 'JJ Foto Jedag Jedug Viral', durationMs: 20000, free: true }
   const tokenOnly = { id: '3', title: 'Jedag Foto Aesthetic', durationMs: 12000, free: true }
   assert.ok(scoreTemplateViralCapcutMatch(detail, exact) > scoreTemplateViralCapcutMatch(detail, contains))
   const pick = pickTemplateViralCapcutMatch(detail, [tokenOnly, contains, exact])
   assert.equal(pick.candidate.id, '1')
   assert.equal(pick.strong, true)
   const weak = pickTemplateViralCapcutMatch(detail, [tokenOnly])
   assert.equal(weak.strong, false)
   assert.equal(pickTemplateViralCapcutMatch(detail, []), null)
})

const fakeFetch = pages => {
   const calls = []
   const fetchImpl = async url => {
      calls.push(String(url))
      const page = pages[String(url)]
      if (!page) return new Response('tidak ada', { status: 404 })
      return new Response(page.body, { status: page.status || 200, headers: { 'content-type': 'text/html' } })
   }
   return { calls, fetchImpl }
}

test('listing/detail lewat fetch palsu + cache per URL', async () => {
   clearTemplateViralCache()
   const { calls, fetchImpl } = fakeFetch({
      'https://templateviral.web.id/id/alight-motion/3-foto': { body: listingHtml },
      'https://templateviral.web.id/id/t/532': { body: detailHtml }
   })
   const listing = await templateViralListing('am', '3-foto', { fetchImpl })
   assert.equal(listing.items.length, 3)
   assert.equal(listing.facet, '3-foto')
   await templateViralListing('alight-motion', '3-foto', { fetchImpl })
   assert.equal(calls.length, 1, 'kedua kali dari cache')
   const detail = await templateViralDetail('532', { fetchImpl })
   assert.equal(detail.title, 'JJ Foto Jedag & Jedug')
   await assert.rejects(templateViralListing('am', 'facet jelek!', { fetchImpl }),
      error => error.code === 'TVIRAL_INVALID_INPUT')
   await assert.rejects(templateViralDetail('404404', { fetchImpl }),
      error => error.code === 'TVIRAL_NOT_FOUND')
})

test('search menggabung listing, dedup id, app diketahui menang, urut skor', async () => {
   clearTemplateViralCache()
   const home = `<div class="tv-entry"><a href="/id/t/532">JJ Foto Jedag</a><a href="/id/t/900">Lain</a></div>`
   const am = `<div class="tv-entry"><a href="/id/t/532">JJ Foto Jedag</a><a href="/id/t/533">JJ Foto Sad</a></div>`
   const cc = `<div class="tv-entry"><a href="/id/t/800">JJ Foto CapCut</a></div>`
   const { fetchImpl } = fakeFetch({
      'https://templateviral.web.id/id': { body: home },
      'https://templateviral.web.id/id/alight-motion': { body: am },
      'https://templateviral.web.id/id/capcut': { body: cc }
   })
   const results = await templateViralSearch('jj foto jedag', { fetchImpl })
   assert.equal(results[0].id, '532')
   assert.equal(results[0].app, 'alight-motion')
   assert.equal(results.filter(item => item.id === '532').length, 1)
   assert.ok(results.every(item => item.score > 0))
   await assert.rejects(templateViralSearch('   ', { fetchImpl }),
      error => error.code === 'TVIRAL_INVALID_INPUT')
})
