import test from 'node:test'
import assert from 'node:assert/strict'
import {
   pintarnyaSearchJobs, pintarnyaSimilarJobs, pintarnyaFilters,
   pintarnyaCategories, pintarnyaLocations, PintarnyaError
} from '../lib/scrapers/pintarnya.js'
import {
   validatePintarnyaCookie, setPintarnyaSession, getPintarnyaSession,
   clearPintarnyaSession, pintarnyaSessionStatus, PintarnyaSessionError
} from '../lib/pintarnya-session.js'

delete globalThis.sessionSecret // secretOverride tests must not see ambient config
const FAKE_COOKIE = 'session=FAKE-TEST-COOKIE-AAAA'
const SECRET = 'fake-test-session-secret-at-least-32-chars'

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
   status, headers: { 'content-type': 'application/json' }
})
const jobPayload = {
   id: 123, slug: 'kasir', title: 'Kasir',
   job_category: { id: 7, name: 'Retail' },
   type_of_employments: [{ id: 1, name: 'Full-time' }],
   type_of_shift: { id: 2, name: 'Shift' },
   type_of_work: { id: 2, name: 'Kerja dari Rumah' },
   min_salary: 5000000, max_salary: 7000000,
   min_education_level: { id: 3, name: 'SMA' },
   total_vacancies: 4, published_at: '2026-12-20T00:00:00Z',
   expired_at: '2027-01-31T00:00:00Z',
   employer: { id: 9, name: 'PT Contoh', email: 'secret@example.test', phone: '0800' },
   province: { id: 31, name: 'DKI Jakarta' },
   city: { id: 3171, name: 'Jakarta Pusat' },
   skills: [{ name: 'Kasir' }, 'POS'],
   documents: [{ id: 1, name: 'KTP' }],
   apply_quota: 50,
   is_bookmarked: true, application_status: 'applied'
}

test('pintarnya search parses jobs, sends cookie only as header, allowlists fields', async () => {
   const calls = []
   const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), headers: new Headers(options.headers) })
      return jsonResponse({ data: { list: [jobPayload], pagination: { page: 2, page_size: 10, total_page: 5, total_data: 42 } } })
   }
   const result = await pintarnyaSearchJobs({
      query: 'kasir', page: 2, city_id: 3171, min_salary: 5000000,
      filter_no_experience: true, cookie: FAKE_COOKIE, fetchImpl,
      jobseeker_id: 999 // not in allowlist: must not be forwarded
   })
   assert.equal(result.totalData, 42)
   assert.equal(result.items[0].title, 'Kasir')
   assert.equal(result.items[0].employer.name, 'PT Contoh')
   assert.equal(result.items[0].employer.email, undefined)
   assert.equal(result.items[0].is_bookmarked, undefined)
   assert.deepEqual(result.items[0].skills, ['Kasir', 'POS'])
   const url = new URL(calls[0].url)
   assert.equal(url.hostname, 'api.pintarnya.com')
   assert.equal(url.searchParams.get('search'), 'kasir')
   assert.equal(url.searchParams.get('city_id'), '3171')
   assert.equal(url.searchParams.get('jobseeker_id'), null)
   assert.equal(calls[0].headers.get('cookie'), FAKE_COOKIE)
})

test('pintarnya 401 with cookie is SESSION_EXPIRED and never echoes cookie/body', async () => {
   const fetchImpl = async () => jsonResponse({ error: 'provider-body-secret' }, 401)
   await assert.rejects(
      pintarnyaSearchJobs({ cookie: FAKE_COOKIE, fetchImpl }),
      error => error instanceof PintarnyaError && error.code === 'SESSION_EXPIRED' &&
         !error.message.includes('FAKE-TEST-COOKIE') && !error.message.includes('provider-body-secret'))
   await assert.rejects(
      pintarnyaSearchJobs({ fetchImpl }),
      error => error.code === 'API_ERROR')
})

test('pintarnya similar/categories/locations/filters parse reference shapes', async () => {
   const fetchImpl = async url => {
      const path = new URL(String(url)).pathname
      if (path.includes('similar-job')) return jsonResponse({ data: { list: [jobPayload] } })
      if (path.includes('job-category')) return jsonResponse({ data: { list: [{ id: 7, name: 'Retail', url: 'https://example.test/x.png' }] } })
      if (path.includes('location')) return jsonResponse({ data: { list: [{ id: 3171, province_id: 31, type: 'city', name: 'Jakarta Pusat' }], pagination: { page: 1, page_size: 200, total_page: 1, total_data: 1 } } })
      if (path.includes('job-filters')) return jsonResponse({ data: { list: [{ slug: 'work', name: 'Tipe Kerja', options: [{ name: ' Kerja dari Rumah ', field: { name: 'type_of_work', value: 2 } }] }] } })
      throw new Error('unexpected ' + path)
   }
   assert.equal((await pintarnyaSimilarJobs(123, { fetchImpl }))[0].id, 123)
   await assert.rejects(pintarnyaSimilarJobs('abc', { fetchImpl }), { code: 'INVALID_INPUT' })
   assert.deepEqual(await pintarnyaCategories({ fetchImpl }), [{ id: 7, name: 'Retail', imageUrl: 'https://example.test/x.png' }])
   assert.equal((await pintarnyaLocations({ fetchImpl })).items[0].name, 'Jakarta Pusat')
   const filters = await pintarnyaFilters({ fetchImpl })
   assert.deepEqual(filters[0].options[0], { name: 'Kerja dari Rumah', field: 'type_of_work', value: 2 })
})

test('session cookie validation accepts header/token and rejects injection', () => {
   assert.equal(validatePintarnyaCookie('Cookie: a=1; b=2'), 'a=1; b=2')
   assert.equal(validatePintarnyaCookie(FAKE_COOKIE), FAKE_COOKIE)
   for (const bad of ['', 'a=', 'a=1\r\nX-Evil: 1', 'short', 'a=has space'])
      assert.throws(() => validatePintarnyaCookie(bad),
         error => error instanceof PintarnyaSessionError && error.code === 'INVALID_COOKIE' &&
            !error.message.includes('FAKE'))
})

test('session storage is encrypted, sender-bound, and status hides cookie', () => {
   const user = {}
   const status = setPintarnyaSession(user, '62811@s.whatsapp.net', FAKE_COOKIE, SECRET)
   assert.equal(status.loggedIn, true)
   assert.ok(!JSON.stringify(user).includes('FAKE-TEST-COOKIE'))
   assert.equal(getPintarnyaSession(user, '62811@s.whatsapp.net', SECRET), FAKE_COOKIE)
   // Copied to another user / wrong secret: unreadable, not plaintext.
   assert.throws(() => getPintarnyaSession(user, '62822@s.whatsapp.net', SECRET), { code: 'SESSION_CORRUPT' })
   assert.throws(() => getPintarnyaSession(user, '62811@s.whatsapp.net', 'another-fake-secret-at-least-32-chars-long'), { code: 'SESSION_CORRUPT' })
   assert.deepEqual(Object.keys(pintarnyaSessionStatus(user)).sort(), ['loggedIn', 'since'])
   assert.equal(clearPintarnyaSession(user), true)
   assert.equal(getPintarnyaSession(user, '62811@s.whatsapp.net', SECRET), null)
   assert.equal(clearPintarnyaSession(user), false)
})

test('session refuses missing/short/placeholder secret without storing', () => {
   for (const secret of [undefined, '', 'short', 'ganti-dengan-string-acak-panjang-minimal-32-karakter']) {
      const user = {}
      assert.throws(() => setPintarnyaSession(user, '62811@s.whatsapp.net', FAKE_COOKIE, secret),
         { code: 'SESSION_SECRET_MISSING' })
      assert.equal(user.pintarnyaSession, undefined)
   }
})
