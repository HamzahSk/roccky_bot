import test from 'node:test'
import assert from 'node:assert/strict'
import {
   createTemplateViralPlugin, formatTemplateViralDetail,
   parseTemplateViralBrowse, parseTemplateViralCommand
} from '../plugins/maker/templateviral.js'

// Offline DI tests untuk .tviral: api mock, socket palsu, tanpa jaringan.
const amDetail = {
   id: '532', title: 'JJ Foto Jedag', app: 'alight-motion', ratio: '9:16',
   durationS: 12, slots: 3, author: 'Dhika', songs: ['DJ Jedag'], texts: ['Halo'],
   cover: 'https://templateviral.web.id/api/t/532/cover',
   previewUrl: 'https://templateviral.web.id/api/t/532/preview.mp4',
   editorUrl: 'https://templateviral.web.id/id/t/532',
   related: [{ id: '601', title: 'JJ Lain', app: 'alight-motion', slots: 4, durationS: 10 }]
}
const ccDetail = { ...amDetail, id: '800', title: 'JJ CapCut Viral', app: 'capcut' }

const harness = (overrides = {}) => {
   const calls = { listing: [], detail: [], search: [], capcutSearch: [] }
   const api = {
      templateViralListing: async (app, facet) => {
         calls.listing.push({ app, facet })
         if (overrides.listingError) throw overrides.listingError
         const items = overrides.items || Array.from({ length: 12 }, (_, index) => ({
            id: String(100 + index), title: `Template ${index + 1}`,
            app: app || 'alight-motion', slots: 3, durationS: 10
         }))
         return { app, facet, items, facets: [] }
      },
      templateViralDetail: async input => {
         calls.detail.push(input)
         if (overrides.detailError) throw overrides.detailError
         return String(input) === '800' ? ccDetail : amDetail
      },
      templateViralSearch: async query => {
         calls.search.push(query)
         if (overrides.searchError) throw overrides.searchError
         return overrides.searchResults ?? [
            { id: '532', title: 'JJ Foto Jedag', app: 'alight-motion', slots: 3, durationS: 12, score: 100 }
         ]
      },
      capcutSearch: async query => {
         calls.capcutSearch.push(query)
         if (overrides.capcutSearchError) throw overrides.capcutSearchError
         return { results: overrides.capcutResults ?? [] }
      },
      ...(overrides.api || {})
   }
   const plugin = createTemplateViralPlugin({ api, random: () => 0 })
   const [handler] = plugin.handlers
   const sent = []
   const sock = {
      sendText: async (chat, text) => { sent.push({ kind: 'text', chat, text: String(text) }); return { key: { id: 't' } } },
      sendButton: async (chat, options) => { sent.push({ kind: 'button', chat, options }); return { key: { id: 'b' } } },
      sendList: async (chat, options) => { sent.push({ kind: 'list', chat, options }); return { key: { id: 'l' } } },
      sendMedia: async (chat, source, caption, quoted, content) => {
         sent.push({ kind: 'media', chat, source, caption, content })
         if (overrides.mediaError) throw overrides.mediaError
      }
   }
   const user = { limit: 10, limitResetDate: '2026-12-26' }
   const run = async (text, ctxExtra = {}) => {
      const m = {
         chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net',
         react: async () => {},
         reply: async text2 => { sent.push({ kind: 'reply', text: String(text2) }) }
      }
      await handler.run(m, {
         sock, text, isPrefix: '.', command: 'tviral',
         user, db: { requestWrite() {} }, isOwner: false, isPartner: false,
         ...ctxExtra
      })
      return m
   }
   return { handler, calls, sent, user, run }
}
const buttonsOf = sent => sent.filter(entry => entry.kind === 'button').at(-1)?.options
const listOf = sent => sent.filter(entry => entry.kind === 'list').at(-1)?.options

test('parse subcommand: menu, id langsung, URL, kata kunci, alias sub', () => {
   assert.deepEqual(parseTemplateViralCommand(''), { sub: 'menu', rest: '' })
   assert.deepEqual(parseTemplateViralCommand('532'), { sub: 'detail', rest: '532' })
   assert.equal(parseTemplateViralCommand('https://templateviral.web.id/id/t/532').sub, 'detail')
   assert.deepEqual(parseTemplateViralCommand('jj foto'), { sub: 'cari', rest: 'jj foto' })
   assert.deepEqual(parseTemplateViralCommand('cc 3-foto 2'), { sub: 'cc', rest: '3-foto 2' })
   assert.deepEqual(parseTemplateViralBrowse('3 foto'), { facet: '3-foto', page: 1 })
   assert.deepEqual(parseTemplateViralBrowse('9:16 2'), { facet: '9-16', page: 2 })
   assert.deepEqual(parseTemplateViralBrowse('2'), { facet: null, page: 2 })
})

test('menu interaktif + fallback memuat integrasi render dan batas jujur', async () => {
   const h = harness()
   await h.run('')
   const options = buttonsOf(h.sent)
   assert.deepEqual(options.buttons.map(button => button.id),
      ['.tviral am', '.tviral capcut', '.tviral acak', '.tviral cara'])
   assert.match(options.fallbackText, /\.jjam <link preset>/)
   assert.match(options.fallbackText, /tidak membuka link preset/)
   assert.equal(h.user.limit, 10, 'menu gratis')
})

test('browse AM: list maks 10 row termasuk halaman berikutnya, limit 1', async () => {
   const h = harness()
   await h.run('am 3-foto')
   const options = listOf(h.sent)
   const rows = options.sections[0].rows
   assert.equal(rows.length, 10)
   assert.equal(rows[0].id, '.tviral detail 100')
   assert.equal(rows.at(-1).id, '.tviral am 3-foto 2')
   assert.match(options.fallbackText, /\.tviral detail 100/)
   assert.match(options.fallbackText, /Halaman berikutnya: \.tviral am 3-foto 2/)
   assert.equal(h.user.limit, 9)
   await h.run('am 3-foto 2')
   assert.equal(listOf(h.sent).sections[0].rows.length, 3)
})

test('browse gagal: refund limit; partner bebas', async () => {
   const failing = harness({ listingError: new Error('Template Viral menolak permintaan dari server ini (403).') })
   await failing.run('capcut')
   assert.equal(failing.user.limit, 10)
   assert.match(failing.sent.at(-1).text, /Limit tidak terpotong/)
   const partner = harness()
   await partner.run('am', { isPartner: true })
   assert.equal(partner.user.limit, 10)
})

test('cari: list hasil; kosong jujur tetap kena limit (kerja berhasil)', async () => {
   const h = harness()
   await h.run('cari jj foto')
   assert.equal(listOf(h.sent).sections[0].rows[0].id, '.tviral detail 532')
   assert.equal(h.user.limit, 9)
   const empty = harness({ searchResults: [] })
   await empty.run('cari zzz')
   assert.match(empty.sent.at(-1).text, /Tidak ada template/)
})

test('detail gratis: kartu metadata + cover + tombol preview/render/terkait + link editor', async () => {
   const h = harness()
   await h.run('detail 532')
   const options = buttonsOf(h.sent)
   assert.equal(options.image, amDetail.cover)
   assert.deepEqual(options.buttons.map(button => button.id),
      ['.tviral preview 532', '.tviral render 532', '.tviral terkait 532'])
   assert.match(options.fallbackText, /Slot foto: \*3\*/)
   assert.match(options.fallbackText, /Kreator: Dhika/)
   assert.match(options.fallbackText, /Buka editor Template Viral: https:\/\/templateviral\.web\.id\/id\/t\/532/)
   assert.equal(h.user.limit, 10)
   assert.match(formatTemplateViralDetail(ccDetail, '.'), /Render CapCut/)
})

test('terkait gratis: list related', async () => {
   const h = harness()
   await h.run('terkait 532')
   assert.equal(listOf(h.sent).sections[0].rows[0].id, '.tviral detail 601')
   assert.equal(h.user.limit, 10)
})

test('preview: video mp4 + caption + tombol render/terkait, limit 1; gagal kirim refund', async () => {
   const h = harness()
   await h.run('preview 532')
   const media = h.sent.find(entry => entry.kind === 'media')
   assert.equal(media.source, amDetail.previewUrl)
   assert.equal(media.content.type, 'video')
   assert.match(media.caption, /JJ Foto Jedag/)
   assert.deepEqual(buttonsOf(h.sent).buttons.map(button => button.id),
      ['.tviral render 532', '.tviral terkait 532', '.tviral detail 532'])
   assert.equal(h.user.limit, 9)
   const failing = harness({ mediaError: new Error('gagal kirim') })
   await failing.run('preview 532')
   assert.equal(failing.user.limit, 10)
})

test('render AM: panduan .jjam + batas jujur, tanpa mengarang link preset', async () => {
   const h = harness()
   await h.run('render 532')
   const options = buttonsOf(h.sent)
   assert.match(options.fallbackText, /\.jjam <link preset>/)
   assert.match(options.fallbackText, /tidak membuka link preset alight\.link/)
   assert.doesNotMatch(options.fallbackText, /alight\.link\//)
   assert.deepEqual(options.buttons.map(button => button.id),
      ['.tviral preview 532', '.tviral terkait 532', '.tviral am'])
   assert.equal(h.user.limit, 10)
})

test('render CapCut padanan kuat bukan Pro: tombol masuk handler .capcut render asli', async () => {
   const h = harness({
      capcutResults: [
         { id: '111', title: 'JJ CapCut Viral', free: false, premium: true, durationMs: 12000 },
         { id: '222', title: 'JJ CapCut Viral', free: true, premium: false, durationMs: 12000 }
      ]
   })
   await h.run('render 800')
   const options = buttonsOf(h.sent)
   assert.equal(options.buttons[0].id, '.capcut render 222')
   assert.match(options.fallbackText, /Dipadankan dari judul/)
   assert.match(options.fallbackText, /premium, limit 3, antrean/)
})

test('render CapCut tanpa padanan kuat: tombol cari + penjelasan template_id', async () => {
   const h = harness({
      capcutResults: [{ id: '333', title: 'Template Lain', free: true, premium: false }]
   })
   await h.run('render 800')
   const options = buttonsOf(h.sent)
   assert.equal(options.buttons[0].id, '.capcut cari JJ CapCut Viral')
   assert.match(options.fallbackText, /tidak membuka template_id CapCut/)
   const failing = harness({ capcutSearchError: new Error('CapCut menolak') })
   await failing.run('render 800')
   assert.equal(buttonsOf(failing.sent).buttons[0].id, '.capcut cari JJ CapCut Viral')
})

test('acak: detail dari listing, limit 1', async () => {
   const h = harness()
   await h.run('acak am')
   assert.equal(h.calls.listing[0].app, 'alight-motion')
   assert.ok(buttonsOf(h.sent))
   assert.equal(h.user.limit, 9)
})
