import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import plugin, {
   parsePintarnyaArgs, parsePintarnyaSalary, formatPintarnyaSalary,
   clearPintarnyaReferenceCache
} from '../plugins/explore/pintarnya.js'
import { PintarnyaError } from '../lib/scrapers/pintarnya.js'

const FAKE_A = 'session=FAKE-TEST-COOKIE-AAAA'
const FAKE_B = 'session=FAKE-TEST-COOKIE-BBBB'
const SECRET = 'fake-test-session-secret-at-least-32-chars'
const savedSecret = globalThis.sessionSecret

beforeEach(() => { globalThis.sessionSecret = SECRET; clearPintarnyaReferenceCache() })
afterEach(() => {
   if (savedSecret === undefined) delete globalThis.sessionSecret
   else globalThis.sessionSecret = savedSecret
})

const job = (overrides = {}) => ({
   id: 123, title: 'Kasir Toko', category: { id: 7, name: 'Retail' },
   employments: [{ id: 1, name: 'Full-time' }], workType: { id: 2, name: 'Kerja dari Rumah' },
   minSalary: 5000000, maxSalary: 7000000, minEducation: { id: 3, name: 'SMA' },
   employer: { id: 9, name: 'PT Contoh' }, province: { id: 31, name: 'DKI Jakarta' },
   city: { id: 3171, name: 'Jakarta Pusat' }, skills: ['POS'],
   totalVacancies: 2, expiredAt: '2027-01-31T00:00:00Z', applyQuota: 10,
   ...overrides
})

const fakeScrap = (overrides = {}) => {
   const calls = []
   const scrap = {
      calls,
      pintarnyaSearchJobs: async options => {
         calls.push(['search', options])
         return { items: [job()], page: options.page || 1, pageSize: 10, totalPage: 3, totalData: 25 }
      },
      pintarnyaSimilarJobs: async (id, options) => { calls.push(['similar', id, options]); return [job({ id: 124, title: 'Kasir Lain' })] },
      pintarnyaCategories: async options => { calls.push(['categories', options]); return [{ id: 7, name: 'Retail' }, { id: 8, name: 'Administrasi' }] },
      pintarnyaLocations: async options => {
         calls.push(['locations', options])
         return {
            items: [
               { id: 3171, provinceId: 31, type: 'city', name: 'Jakarta Pusat' },
               { id: 3173, provinceId: 31, type: 'city', name: 'Jakarta Barat' },
               { id: 3273, provinceId: 32, type: 'city', name: 'Bandung' }
            ],
            page: 1, pageSize: 200, totalPage: 1, totalData: 3
         }
      },
      pintarnyaFilters: async options => {
         calls.push(['filters', options])
         return [{ slug: 'all', name: 'Filter', options: [
            { name: 'Kerja dari Rumah', field: 'type_of_work', value: 2 },
            { name: 'Paruh Waktu', field: 'type_of_employment', value: 5 },
            { name: 'Penuh Waktu', field: 'type_of_employment', value: 6 },
            { name: 'S1', field: 'education_level', value: 11 },
            { name: 'SMA', field: 'education_level', value: 3 }
         ] }]
      },
      ...overrides
   }
   return scrap
}

const runPlugin = async (text, { user = {}, sender = '62811@s.whatsapp.net', chat, isGroup = false, scrap = fakeScrap() } = {}) => {
   const replies = [], lists = [], reactions = []
   let writes = 0
   const m = {
      chat: chat || (isGroup ? '120363@g.us' : sender),
      sender, isGroup, isPrivate: !isGroup,
      reply: async value => { replies.push(String(value)) },
      react: async value => { reactions.push(value) }
   }
   const sock = { sendList: async (jid, options) => { lists.push({ jid, options }) } }
   const db = { requestWrite: () => { writes++ } }
   await plugin.run(m, { sock, db, user, isPrefix: '.', command: 'loker', text, Scrap: scrap })
   return { replies, lists, reactions, user, scrap, writes: () => writes, allText: [...replies, ...lists.map(l => JSON.stringify(l.options))].join('\n') }
}

test('plugin metadata: loker visible, pintarnya hidden, explore, limit 1', () => {
   assert.deepEqual(plugin.command, ['loker'])
   assert.deepEqual(plugin.hidden, ['pintarnya'])
   assert.equal(plugin.category, 'explore')
   assert.equal(plugin.limit, 1)
})

test('pure helpers parse salary/args and format salary', () => {
   assert.equal(parsePintarnyaSalary('5jt'), 5000000)
   assert.equal(parsePintarnyaSalary('5,5jt'), 5500000)
   assert.equal(parsePintarnyaSalary('5.000.000'), 5000000)
   assert.equal(parsePintarnyaSalary('500rb'), 500000)
   assert.throws(() => parsePintarnyaSalary('abc'), /--gaji/)
   const parsed = parsePintarnyaArgs('kasir toko --kota "jakarta pusat" --gaji 5jt --wfh --halaman 2')
   assert.equal(parsed.query, 'kasir toko')
   assert.equal(parsed.city, 'jakarta pusat')
   assert.equal(parsed.minSalary, 5000000)
   assert.equal(parsed.wfh, true)
   assert.equal(parsed.page, 2)
   assert.throws(() => parsePintarnyaArgs('kasir --aneh'), /tidak dikenal/)
   assert.equal(formatPintarnyaSalary(5000000, 7000000), 'Rp5.000.000–Rp7.000.000')
   assert.equal(formatPintarnyaSalary(5000000, null), 'mulai Rp5.000.000')
   assert.equal(formatPintarnyaSalary(null, null), 'Gaji tidak ditampilkan')
})

test('menu shows usage, session status, and honest detail/apply note', async () => {
   const { replies } = await runPlugin('')
   assert.match(replies[0], /belum login/)
   assert.match(replies[0], /--kota/)
   assert.match(replies[0], /melamar, dan bookmark belum tersedia/)
})

test('search sends interactive list with serupa rows plus full fallback text', async () => {
   const { lists, reactions, scrap } = await runPlugin('kasir')
   assert.equal(lists.length, 1)
   const row = lists[0].options.sections[0].rows[0]
   assert.equal(row.id, '.loker serupa 123')
   assert.match(row.description, /PT Contoh • Jakarta Pusat • Rp5\.000\.000/)
   assert.match(lists[0].options.fallbackText, /Kasir Toko/)
   assert.match(lists[0].options.fallbackText, /Halaman 1 dari 3/)
   assert.match(lists[0].options.fallbackText, /\.loker kasir --halaman 2/)
   assert.deepEqual(reactions, ['🕒', '✅'])
   assert.equal(scrap.calls.find(([name]) => name === 'search')[1].cookie, undefined)
})

test('filters resolve kota/kategori/gaji/wfh/parttime/pendidikan/tanpa-pengalaman', async () => {
   const { scrap, lists } = await runPlugin(
      'kasir --kota jakarta pusat --kategori retail --gaji 5jt --wfh --parttime --pendidikan S1 --tanpa-pengalaman')
   assert.equal(lists.length, 1)
   const options = scrap.calls.find(([name]) => name === 'search')[1]
   assert.equal(options.query, 'kasir')
   assert.equal(options.city_id, 3171)
   assert.equal(options.job_category, 7)
   assert.equal(options.min_salary, 5000000)
   assert.equal(options.type_of_work, 2)
   assert.equal(options.type_of_employment, 5)
   assert.equal(options.education_level, 11)
   assert.equal(options.filter_no_experience, true)
   // Reference data must be fetched without any user cookie.
   for (const [name, opts] of scrap.calls.filter(([name]) => name !== 'search'))
      assert.equal(opts?.cookie, undefined, name)
})

test('unknown flag and unresolved/ambiguous kota are honest usage errors', async () => {
   const unknown = await runPlugin('kasir --aneh')
   assert.match(unknown.replies[0], /tidak dikenal/)
   assert.equal(unknown.scrap.calls.filter(([n]) => n === 'search').length, 0)
   const ambiguous = await runPlugin('kasir --kota jakarta')
   assert.match(ambiguous.replies[0], /ambigu/)
   assert.match(ambiguous.replies[0], /Jakarta Pusat/)
   const missing = await runPlugin('kasir --kategori antariksa')
   assert.match(missing.replies[0], /tidak ditemukan/)
})

test('empty results are honest with suggestions', async () => {
   const scrap = fakeScrap({ pintarnyaSearchJobs: async () => ({ items: [], page: 1, pageSize: 10, totalPage: 0, totalData: 0 }) })
   const { replies, lists } = await runPlugin('zzz', { scrap })
   assert.equal(lists.length, 0)
   assert.match(replies[0], /Tidak ada lowongan/)
   assert.match(replies[0], /\.loker kategori/)
})

test('login in group is refused and cookie never processed/stored/echoed', async () => {
   const user = {}
   const { replies, allText } = await runPlugin(`login ${FAKE_A}`, { user, isGroup: true })
   assert.match(replies[0], /chat pribadi/)
   assert.equal(user.pintarnyaSession, undefined)
   assert.ok(!allText.includes('FAKE-TEST-COOKIE'))
   for (const sub of ['akun', 'status', 'logout']) {
      const result = await runPlugin(sub, { user, isGroup: true })
      assert.match(result.replies[0], /chat pribadi/, sub)
   }
})

test('login private stores encrypted, status/logout work, cookie never echoed', async () => {
   const user = {}
   const login = await runPlugin(`login ${FAKE_A}`, { user })
   assert.match(login.replies[0], /tersimpan terenkripsi/)
   assert.ok(login.writes() >= 1)
   assert.ok(!JSON.stringify(user).includes('FAKE-TEST-COOKIE'))
   assert.ok(!login.allText.includes('FAKE-TEST-COOKIE'))
   const status = await runPlugin('akun', { user })
   assert.match(status.replies[0], /login Pintarnya sejak/)
   assert.ok(!status.allText.includes('FAKE-TEST-COOKIE'))
   const logout = await runPlugin('logout', { user })
   assert.match(logout.replies[0], /sudah dihapus/)
   assert.equal(user.pintarnyaSession, undefined)
   const again = await runPlugin('logout', { user })
   assert.match(again.replies[0], /belum login/)
})

test('login without sessionSecret is refused honestly and stores nothing', async () => {
   delete globalThis.sessionSecret
   const user = {}
   const { replies, allText } = await runPlugin(`login ${FAKE_A}`, { user })
   assert.match(replies[0], /sessionSecret belum diatur/)
   assert.equal(user.pintarnyaSession, undefined)
   assert.ok(!allText.includes('FAKE-TEST-COOKIE'))
})

test('invalid cookie usage does not echo input', async () => {
   const { replies, allText } = await runPlugin('login bukan-cookie-valid!!', { user: {} })
   assert.match(replies[0], /Format cookie tidak valid/)
   assert.ok(!allText.includes('bukan-cookie-valid'))
})

test('per-user isolation: each search carries only that user cookie', async () => {
   const userA = {}, userB = {}
   await runPlugin(`login ${FAKE_A}`, { user: userA, sender: '62811@s.whatsapp.net' })
   await runPlugin(`login ${FAKE_B}`, { user: userB, sender: '62822@s.whatsapp.net' })
   const scrap = fakeScrap()
   await runPlugin('kasir', { user: userA, sender: '62811@s.whatsapp.net', scrap })
   await runPlugin('kasir', { user: userB, sender: '62822@s.whatsapp.net', scrap })
   await runPlugin('kasir', { user: {}, sender: '62833@s.whatsapp.net', scrap })
   const cookies = scrap.calls.filter(([n]) => n === 'search').map(([, o]) => o.cookie)
   assert.deepEqual(cookies, [FAKE_A, FAKE_B, undefined])
})

test('SESSION_EXPIRED clears session, asks re-login, cookie absent from reply', async () => {
   const user = {}
   await runPlugin(`login ${FAKE_A}`, { user })
   const scrap = fakeScrap({
      pintarnyaSearchJobs: async () => { throw new PintarnyaError('SESSION_EXPIRED', 'Sesi Pintarnya kamu sudah kedaluwarsa atau tidak valid. Silakan login ulang untuk memperbarui sesi.', { status: 401 }) }
   })
   const { replies, allText, writes } = await runPlugin('kasir', { user, scrap })
   assert.match(replies[0], /kedaluwarsa/)
   assert.match(replies[0], /login ulang di chat pribadi/)
   assert.equal(user.pintarnyaSession, undefined)
   assert.ok(writes() >= 1)
   assert.ok(!allText.includes('FAKE-TEST-COOKIE'))
})

test('corrupt stored session is cleared with honest re-login message, no guest search', async () => {
   const user = { pintarnyaSession: { v: 1, iv: 'AAAA', tag: 'AAAA', data: 'AAAA', createdAt: 1 } }
   const { replies, scrap } = await runPlugin('kasir', { user })
   assert.match(replies[0], /tidak dapat dibaca dan sudah dihapus/)
   assert.equal(user.pintarnyaSession, undefined)
   assert.equal(scrap.calls.filter(([n]) => n === 'search').length, 0)
})

test('kategori, kota search, and serupa subcommands', async () => {
   const kategori = await runPlugin('kategori')
   assert.match(kategori.lists[0].options.fallbackText, /Retail/)
   assert.equal(kategori.lists[0].options.sections[0].rows[0].id, '.loker --kategori "Retail"')
   const kota = await runPlugin('kota jakarta')
   assert.match(kota.lists[0].options.fallbackText, /Jakarta Pusat/)
   assert.ok(!kota.lists[0].options.fallbackText.includes('Bandung'))
   const serupa = await runPlugin('serupa 123')
   assert.match(serupa.lists[0].options.fallbackText, /Kasir Lain/)
   const bad = await runPlugin('serupa abc')
   assert.match(bad.replies[0], /harus berupa angka/)
})
