import assert from 'node:assert/strict'
import test from 'node:test'

import {
   cleanMlbbProfile, mlbbGuestQueueState, mlbbRankOf, mlbbStalk,
   parseMlbbServerAddress, parseMlbbTarget, MlbbError
} from '../lib/scrapers/mlbb.js'
import mlStalkPlugin, {
   createMlStalkPlugin, formatMlbbHeroes, formatMlbbMatches,
   formatMlbbProfile, formatMlbbStats, parseMlStalkArgs
} from '../plugins/tools/mlstalk.js'

// Contoh respons persis dari user (ditambah raw/tags untuk bukti dibuang).
const exampleProfile = {
   roleId: 8961254,
   zoneId: 2201,
   name: 'Jaii x 4Huruf',
   level: 168,
   gender: 1,
   status: 251,
   certified: true,
   signature: 'Nothingg',
   creditScore: 107,
   lastLoginAt: '2026-06-01T08:00:00.000Z',
   rank: { level: 153, name: 'Mythic', division: null, fullName: 'Mythic' },
   rankPoints: 153,
   highestRankPoints: 381,
   nameDisplay: { title: 'CREATOR  MLBB', tag: 'KOL' },
   totalMatches: 18800,
   likes: 13472,
   battleLikes: 9042,
   followers: 9042,
   following: 69,
   watcherNum: 25,
   heroCount: 133,
   skinCount: 495,
   location: ['Malaysia', 'Sarawak'],
   countryCode: 'my',
   mcl: { weekly: ['133', '132'], season: ['2096', '103810'] },
   collection: {
      level: 30,
      points: 151040,
      nextLevelPoints: 177960,
      qualities: { common: 224, exceptional: 130, deluxe: 70, exquisite: 19, grand: 9, legend: 2 }
   },
   visitors: [
      { roleId: '170734898', zoneId: 2874, level: 109, faceId: 169 },
      { roleId: '332108113', zoneId: 9218, level: 101, faceId: 127 }
   ],
   affinity: [
      { roleId: '805794014', zoneId: 12211, name: '— Missty.', relation: 'partner' },
      { roleId: '85964261', zoneId: 2168, name: 'Keyzz.', relation: 'sibling' }
   ],
   tags: { 99: 'rahasia' },
   raw: [{ tag: 1 }]
}
const exampleStats = {
   roleId: 8961254, zoneId: 2201, name: 'Jaii x 4Huruf',
   totalMatches: 18800, wins: 10000, losses: 8800, winRate: 53.19,
   mvp: 2000, loseMvp: 500, reputation: 107,
   kills: { double: 100, triple: 20, quadra: 3, penta: 1, overFive: 0 },
   avg: { kda: 3.25, join: 65.5, money: 12000, damage: 80000, taken: 60000, tower: 3000 },
   heroes: [
      { heroId: 1, matches: 100, wins: 60 },
      { heroId: 2, matches: 300, wins: 150 }
   ],
   matches: [{
      duration: 754, time: 1780000000, winCamp: 1, pvpType: 2, valid: true,
      detail: { camp: 1, heroId: 2, kills: 10, deaths: 2, assists: 8, money: 13000, heroDamage: 90000, towerDamage: 4000 }
   }],
   byType: { 2: { matches: 1000, wins: 550, mvp: 100, avg: { kda: 3.1, join: 60, money: 11000, damage: 70000, taken: 50000, tower: 2000 } } },
   raw: 'rahasia'
}
const exampleResult = () => ({
   roleId: 8961254, zoneId: 2201,
   profile: cleanMlbbProfile(exampleProfile, 8961254, 2201),
   stats: structuredClone(exampleStats),
   errors: {}
})

test('parse target MLBB: kurung, dua angka, objek, format salah', () => {
   assert.deepEqual(parseMlbbTarget('8961254 (2201)'), { roleId: 8961254, zoneId: 2201 })
   assert.deepEqual(parseMlbbTarget('8961254 2201'), { roleId: 8961254, zoneId: 2201 })
   assert.deepEqual(parseMlbbTarget(8961254, 2201), { roleId: 8961254, zoneId: 2201 })
   assert.deepEqual(parseMlbbTarget({ roleId: '8961254', zoneId: '2201' }), { roleId: 8961254, zoneId: 2201 })
   assert.throws(() => parseMlbbTarget('8961254'), { code: 'MLBB_BAD_TARGET' })
   assert.deepEqual(parseMlStalkArgs('stats 8961254 2201'), { sub: 'stats', target: '8961254 2201' })
   assert.deepEqual(parseMlStalkArgs('8961254 (2201)'), { sub: 'profile', target: '8961254 (2201)' })
})

test('decode contoh user: rank Mythic, collection, visitors, affinity; raw/tags dibuang', () => {
   const profile = cleanMlbbProfile(exampleProfile, 8961254, 2201)
   assert.equal(profile.rank.fullName, 'Mythic')
   assert.equal(profile.collection.qualities.legend, 2)
   assert.equal(profile.visitors.length, 2)
   assert.equal(profile.affinity[0].relation, 'partner')
   assert.equal('tags' in profile, false)
   assert.equal('raw' in profile, false)
   assert.equal(mlbbRankOf(153).fullName, 'Mythic')
   const card = formatMlbbProfile(exampleResult(), '.')
   assert.match(card, /Jaii x 4Huruf/)
   assert.match(card, /Mythic/)
   assert.match(card, /Legend 2/)
   assert.match(card, /Pasangan/)
   assert.doesNotMatch(card, /rahasia/)
})

test('format stats/hero/match dari data contoh', () => {
   const result = exampleResult()
   assert.match(formatMlbbStats(result), /53,19%/)
   assert.match(formatMlbbStats(result), /MODE 2|ᴍᴏᴅᴇ 2/)
   assert.match(formatMlbbHeroes(result), /1\. Hero #2/)
   assert.match(formatMlbbMatches(result), /Menang.*KDA 10\/2\/8/)
})

test('alamat zone: host publik diterima, privat/metadata ditolak', () => {
   assert.deepEqual(parseMlbbServerAddress('zone.example.com:30103'), { host: 'zone.example.com', port: 30103 })
   assert.deepEqual(parseMlbbServerAddress('8.8.8.8:30103'), { host: '8.8.8.8', port: 30103 })
   for (const bad of ['127.0.0.1:30103', '10.0.0.5:30103', '169.254.169.254:80', 'localhost:30103', 'zone.example.com:99999', 'tanpa-port'])
      assert.throws(() => parseMlbbServerAddress(bad), { code: 'MLBB_PROTOCOL' }, bad)
})

test('mutex guest: sesi tidak paralel dan antrean timeout ditolak jujur', async () => {
   let active = 0
   let maxActive = 0
   const sessionImpl = async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 30))
      return {
         profile: async () => cleanMlbbProfile(exampleProfile, 8961254, 2201),
         stats: async () => structuredClone(exampleStats),
         close: () => { active-- }
      }
   }
   const [a, b] = await Promise.all([
      mlbbStalk('8961254 (2201)', { sessionImpl }),
      mlbbStalk('8961254 (2201)', { sessionImpl })
   ])
   assert.equal(a.profile.name, 'Jaii x 4Huruf')
   assert.equal(b.profile.name, 'Jaii x 4Huruf')
   assert.equal(maxActive, 1)
   assert.deepEqual(mlbbGuestQueueState(), { active: false, queued: 0 })

   const slow = async () => {
      await new Promise(resolve => setTimeout(resolve, 60))
      return {
         profile: async () => cleanMlbbProfile(exampleProfile, 8961254, 2201),
         stats: async () => structuredClone(exampleStats),
         close: () => {}
      }
   }
   const first = mlbbStalk('8961254 (2201)', { sessionImpl: slow })
   await assert.rejects(
      mlbbStalk('8961254 (2201)', { sessionImpl: slow, queueTimeoutMs: 5 }),
      { code: 'MLBB_BUSY' })
   await first
})

const mockRun = async (plugin, text, user = { limit: 5, limitResetDate: '2026-12-25' }) => {
   const replies = []
   const buttons = []
   const m = {
      chat: '123@s.whatsapp.net',
      react: async () => {},
      reply: async value => { replies.push(String(value)); return value }
   }
   const sock = {
      sendButton: async (chat, payload) => { buttons.push(payload); return payload }
   }
   await plugin.run(m, { sock, Scrap: {}, isPrefix: '.', text, user, db: { requestWrite() {} }, isPartner: false })
   return { replies, buttons, user }
}

test('plugin: profil + tombol, subcommand dari cache tanpa limit/guest berulang', async () => {
   let calls = 0
   const plugin = createMlStalkPlugin({
      stalkImpl: async () => { calls++; return exampleResult() }
   })
   const user = { limit: 5, limitResetDate: '2026-12-25' }
   const first = await mockRun(plugin, '8961254 (2201)', user)
   assert.equal(calls, 1)
   assert.equal(user.limit, 4)
   assert.equal(first.buttons.length, 1)
   assert.match(first.buttons[0].text, /ᴍʟʙʙ sᴛᴀʟᴋᴇʀ/)
   assert.equal(first.buttons[0].buttons[0].id, '.mlstalk stats 8961254 2201')
   for (const sub of ['stats', 'hero', 'match']) {
      const view = await mockRun(plugin, `${sub} 8961254 2201`, user)
      assert.equal(view.buttons.length, 1)
   }
   assert.equal(calls, 1)
   assert.equal(user.limit, 4)
   assert.equal(mlStalkPlugin.command, 'mlstalk')
   assert.equal(mlStalkPlugin.category, 'tools')
})

test('plugin: gagal total refund + pesan jujur; parsial tetap tampil', async () => {
   const failing = createMlStalkPlugin({
      stalkImpl: async () => { throw new MlbbError('Server MLBB tidak merespons tepat waktu.', { code: 'MLBB_TIMEOUT' }) }
   })
   const user = { limit: 3, limitResetDate: '2026-12-25' }
   const failed = await mockRun(failing, '8961254 2201', user)
   assert.equal(user.limit, 3)
   assert.match(failed.replies[0], /tidak merespons tepat waktu/)

   const partial = createMlStalkPlugin({
      stalkImpl: async () => ({
         ...exampleResult(),
         stats: null,
         errors: { stats: new MlbbError('Statistik ditolak server.', { code: 'MLBB_UNAVAILABLE' }) }
      })
   })
   const user2 = { limit: 3, limitResetDate: '2026-12-25' }
   const shown = await mockRun(partial, '8961254 (2201)', user2)
   assert.equal(user2.limit, 2)
   assert.match(shown.buttons[0].text, /Statistik tidak dapat diambil/)
})

test('rank: Mythic bintang 24 untuk level 160, Epic I untuk 101, Glorious Mythic di 236', () => {
   assert.deepEqual(mlbbRankOf(160), { level: 160, name: 'Mythic', division: null, fullName: 'Mythic', stars: 24 })
   assert.equal(mlbbRankOf(101).fullName, 'Epic I')
   assert.equal(mlbbRankOf(153).fullName, 'Mythic')
   assert.deepEqual(mlbbRankOf(236), { level: 236, name: 'Glorious Mythic', division: null, fullName: 'Glorious Mythic', stars: 100 })
   assert.deepEqual(mlbbRankOf(186), { level: 186, name: 'Mythical Glory', division: null, fullName: 'Mythical Glory', stars: 50 })
})

test('collection: level 21 = Renowned Collector V, all-type points 48655/50000', () => {
   const profile = cleanMlbbProfile({
      ...exampleProfile,
      collection: { allTypeLevel: 21, allTypePoints: 48655, nextLevelPoints: 50000, qualities: { common: 102, exceptional: 55, deluxe: 33, exquisite: 2, grand: 1 } }
   }, 8961254, 2201)
   assert.equal(profile.collection.level, 21)
   assert.equal(profile.collection.points, 48655)
   assert.equal(profile.collection.tier, 'Renowned Collector V')
   assert.equal(profile.collection.qualities.common, 102)
})

test('affinity: besties/confidant dari relationType 3/4, partner hanya untuk 1', () => {
   const profile = cleanMlbbProfile({
      ...exampleProfile,
      affinity: [
         { roleId: '1', zoneId: 1, name: 'A', faceId: 1, relationType: 3 },
         { roleId: '2', zoneId: 1, name: 'B', faceId: 2, relationType: 4 },
         { roleId: '3', zoneId: 1, name: 'C', faceId: 3, relationType: 1 }
      ]
   }, 8961254, 2201)
   assert.equal(profile.affinity[0].relation, 'besties')
   assert.equal(profile.affinity[1].relation, 'confidant')
   assert.equal(profile.affinity[2].relation, 'partner')
   assert.equal(profile.affinity[0].faceId, 1)
})

test('sanitasi: tags/raw dibuang dari hasil clean', () => {
   const profile = cleanMlbbProfile({ ...exampleProfile, tags: { 99: 'rahasia' }, raw: [{ tag: 1 }] }, 8961254, 2201)
   assert.equal('tags' in profile, false)
   assert.equal('raw' in profile, false)
})
