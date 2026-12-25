import test from 'node:test'
import assert from 'node:assert/strict'
import {
   createAlbumCache, extractAlbumParentId, isAlbumQuoted
} from '../lib/album-cache.js'

const source = id => ({
   type: 'imageMessage', mimetype: 'image/jpeg',
   msg: { directPath: `/v/${id}`, mediaKey: Buffer.from(id) },
   download: async () => Buffer.from(id)
})

test('extractAlbumParentId: messageAssociation MEDIA_ALBUM di berbagai posisi', () => {
   const association = {
      associationType: 1,
      parentMessageKey: { remoteJid: '62811@s.whatsapp.net', fromMe: false, id: 'ALBUM1' }
   }
   // Di level Message (sibling content).
   assert.equal(extractAlbumParentId(
      { imageMessage: { directPath: '/v/1' }, messageContextInfo: { messageAssociation: association } },
      { directPath: '/v/1' }), 'ALBUM1')
   // Di dalam pembungkus associatedChildMessage.
   assert.equal(extractAlbumParentId(
      { associatedChildMessage: { message: {
         imageMessage: { directPath: '/v/1' },
         messageContextInfo: { messageAssociation: { ...association, associationType: 'MEDIA_ALBUM' } }
      } } }, { directPath: '/v/1' }), 'ALBUM1')
   // contextInfo di dalam content media.
   assert.equal(extractAlbumParentId(
      { imageMessage: { directPath: '/v/1' } },
      { directPath: '/v/1', contextInfo: { messageAssociation: association } }), 'ALBUM1')
   // Asosiasi bukan album (mis. MOTION_PHOTO) dan tanpa asosiasi: null.
   assert.equal(extractAlbumParentId(
      { messageContextInfo: { messageAssociation: { ...association, associationType: 2 } } }, {}), null)
   assert.equal(extractAlbumParentId({ imageMessage: {} }, {}), null)
   assert.equal(extractAlbumParentId(null, null), null)
})

test('isAlbumQuoted: container albumMessage dikenali, foto tunggal tidak', () => {
   assert.equal(isAlbumQuoted({ type: 'albumMessage', expectedImageCount: 3 }), true)
   assert.equal(isAlbumQuoted({ type: 'albumMessage' }), true)
   assert.equal(isAlbumQuoted({ expectedVideoCount: 1 }), true)
   assert.equal(isAlbumQuoted({ type: 'imageMessage', download: async () => Buffer.alloc(0) }), false)
   assert.equal(isAlbumQuoted(null), false)
})

test('cache album: urutan anak, dedupe, fallback parentId, TTL dan batas', async () => {
   let clock = 1_000_000
   const cache = createAlbumCache({ now: () => clock, maxAlbums: 2, maxChildren: 3, ttlMs: 60_000 })
   const chat = '62811@s.whatsapp.net'
   assert.equal(cache.record({ chat, parentId: 'A', childId: 'a1', source: source('a1') }), true)
   cache.record({ chat, parentId: 'A', childId: 'a2', source: source('a2') })
   cache.record({ chat, parentId: 'A', childId: 'a1', source: source('a1') }) // dedupe
   assert.equal(cache.get(chat, 'A').length, 2)
   assert.deepEqual(
      await Promise.all(cache.get(chat, 'A').map(child => child.download().then(b => b.toString()))),
      ['a1', 'a2'])
   // Chat quoted beda bentuk JID: tetap ketemu lewat parentId.
   assert.equal(cache.get('123@lid', 'A').length, 2)
   assert.equal(cache.get(chat, 'TIDAK-ADA'), null)
   // Batas anak per album.
   cache.record({ chat, parentId: 'A', childId: 'a3', source: source('a3') })
   assert.equal(cache.record({ chat, parentId: 'A', childId: 'a4', source: source('a4') }), false)
   assert.equal(cache.get(chat, 'A').length, 3)
   // Batas jumlah album (LRU): album tertua terbuang.
   cache.record({ chat, parentId: 'B', childId: 'b1', source: source('b1') })
   cache.record({ chat, parentId: 'C', childId: 'c1', source: source('c1') })
   assert.equal(cache.get(chat, 'A'), null)
   assert.equal(cache.size, 2)
   // TTL: lewat 1 menit (ttl test) album kedaluwarsa.
   clock += 60_001
   assert.equal(cache.get(chat, 'B'), null)
   assert.equal(cache.size, 0)
   // Input tidak valid ditolak tanpa menyimpan.
   assert.equal(cache.record({ chat, parentId: 'X', childId: 'x1', source: {} }), false)
   assert.equal(cache.record({}), false)
})
