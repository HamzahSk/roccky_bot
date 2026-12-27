import test from 'node:test'
import assert from 'node:assert/strict'
import {
   parseDuolingoCookie, duolingoUserId, normalizeDuolingoProfile,
   verifyDuolingoCookie, loginDuolingoWithPassword, getDuolingoProfile,
   getDuolingoLeaderboard, getDuolingoStories, DuolingoError
} from '../lib/scrapers/duolingo-v2.js'
import {
   setDuolingoSession, getDuolingoSession, clearDuolingoSession,
   duolingoSessionStatus, validateDuolingoCookie
} from '../lib/duolingo-session.js'
import {
   createDuolingoPlugin, formatDuolingoProfile, formatDuolingoCourses,
   formatDuolingoAchievements
} from '../plugins/tools/duolingo.js'

// Offline fixture tests: fetchImpl palsu, tanpa jaringan/cookie asli.
const SECRET = 'test-secret-duolingo-minimal-32-karakter!!'
const jwt = sub => [
   Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url'),
   Buffer.from(JSON.stringify({ sub })).toString('base64url'),
   'signature'
].join('.')
const COOKIE = `jwt_token=${jwt(123456)}; logged_in=1`

const profileFixture = {
   username: 'rocky', name: 'Rocky', xp: 0, totalXp: 1500, streak: 0,
   streakData: { currentStreak: { length: 7 } }, level: 12,
   learningLanguage: 'en', fromLanguage: 'id', crown: 3, lingot: 40, gem: 5,
   courses: [
      { title: 'Inggris', learningLanguage: 'en', fromLanguage: 'id', xp: 1500, crowns: 3 },
      'rusak',
      { learningLanguage: 'es', xp: '200' }
   ],
   achievements: {
      a: { name: 'Wildfire', status: 'selesai', count: 7, goal: 7 },
      b: { title: 'Sage', completed: false }
   }
}

// Bentuk persis pemetaan live 2026-12-27 (nilai contoh netral):
// 15 field, 8 courses, achievements [], streakData lengkap.
const liveFixture = {
   id: 123456, username: 'contoh', name: 'Contoh', streak: 58,
   totalXp: 113675, learningLanguage: 'en', fromLanguage: 'tl',
   courses: Array.from({ length: 8 }, (_, i) => ({
      authorId: 'duo', fromLanguage: i ? 'id' : 'tl', healthEnabled: true,
      id: `DUOLINGO_EN_TL_${i}`, learningLanguage: i ? 'es' : 'en',
      placementTestAvailable: false, preload: false,
      title: i ? `Kursus ${i}` : 'Inggris', xp: 1000 * (8 - i), crowns: 20 - i
   })),
   achievements: [],
   streakData: {
      currentStreak: { length: 58, startDate: '2026-10-31', endDate: '2026-12-27' },
      previousStreak: { length: 12 }, length: 58, xpGoal: 30,
      longestStreak: { length: 90 }, churnedStreakTimestamp: 0,
      updatedTimeZone: 'Asia/Pontianak', updatedTimestamp: 1798300000,
      startTimestamp: 1793300000
   },
   currentCourseId: 'DUOLINGO_EN_TL_0', creationDate: 1600000000,
   hasPlus: false, lingots: 138, gems: 8707
}

const fetchJson = (body, { status = 200, capture } = {}) => async (url, init) => {
   capture?.push({ url: String(url), init })
   return new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json' }
   })
}

test('parse cookie + user id dari JWT base64url', () => {
   assert.equal(parseDuolingoCookie(COOKIE).get('logged_in'), '1')
   assert.equal(duolingoUserId(COOKIE), '123456')
   assert.equal(duolingoUserId(`Bearer ${jwt(42)}`), '42')
   assert.equal(duolingoUserId('jwt_token=bukan-jwt'), null)
   assert.equal(duolingoUserId(''), null)
})

test('normalisasi profil defensif: 0 tidak jadi kosong, array rusak disaring', () => {
   const profile = normalizeDuolingoProfile(profileFixture)
   assert.equal(profile.xp, 1500)
   assert.equal(profile.streak, 0) // streak eksplisit 0 menang atas streakData
   assert.equal(profile.crowns, 3)
   assert.equal(profile.courses.length, 2)
   assert.equal(profile.courses[1].xp, 200)
   assert.equal(profile.achievements.length, 2)
   assert.equal(profile.achievements[1].status, 'belum')
   assert.deepEqual(normalizeDuolingoProfile(null).courses, [])
   assert.deepEqual(normalizeDuolingoProfile({ courses: 'x', achievements: 5 }).achievements, [])
   const rendered = formatDuolingoProfile(profile, '.')
   assert.match(rendered, /\*Streak\*: 0 hari/)
   assert.match(rendered, /\.duolingo progress/)
   assert.doesNotMatch(rendered, /123456/)
})

test('getDuolingoProfile: host terkunci, cookie terkirim, field extended', async () => {
   const capture = []
   const profile = await getDuolingoProfile(COOKIE, { fetchImpl: fetchJson(profileFixture, { capture }) })
   assert.equal(profile.username, 'rocky')
   assert.equal(capture.length, 1)
   // Field extended persis 15 field terbukti live 2026-12-27.
   assert.equal(capture[0].url,
      'https://www.duolingo.com/2017-06-30/users/123456?fields=id,username,name,streak,totalXp,learningLanguage,fromLanguage,courses,achievements,streakData,currentCourseId,creationDate,hasPlus,lingots,gems')
   assert.match(capture[0].init.headers.get('cookie'), /jwt_token=/)
})

test('fixture bentuk live: dashboard/progress/courses render, achievements kosong jujur', () => {
   const profile = normalizeDuolingoProfile(liveFixture)
   assert.equal(profile.xp, 113675)
   assert.equal(profile.streak, 58)
   assert.equal(profile.longestStreak, 90)
   assert.equal(profile.gems, 8707)
   assert.equal(profile.lingots, 138)
   assert.equal(profile.hasPlus, false)
   assert.equal(profile.courses.length, 8)
   assert.deepEqual(profile.achievements, [])
   // currentCourseId memilih kursus aktif untuk crowns dashboard.
   assert.equal(profile.crowns, 20)
   const dashboard = formatDuolingoProfile(profile, '.')
   assert.match(dashboard, /\*XP\*: 113675/)
   assert.match(dashboard, /\*Streak\*: 58 hari \(terpanjang 90 hari\)/)
   assert.match(dashboard, /\*Duolingo Plus\*: Tidak/)
   assert.match(dashboard, /\*Courses\*: 8 aktif/)
   assert.doesNotMatch(dashboard, /123456|DUOLINGO_EN_TL/)
   const courses = formatDuolingoCourses(profile)
   assert.match(courses, /1\. Inggris \(dari TL\) — XP 8000, crowns 20/)
   assert.match(courses, /8\. Kursus 7/)
   assert.match(formatDuolingoAchievements(profile.achievements), /daftar achievements kosong/)
   // Streak utama kosong -> currentStreak.length.
   assert.equal(normalizeDuolingoProfile({ ...liveFixture, streak: null }).streak, 58)
})

test('field extended ditolak 400 -> ulangi field inti terverifikasi', async () => {
   const urls = []
   const fetchImpl = async url => {
      urls.push(String(url))
      return urls.length === 1
         ? new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } })
         : new Response(JSON.stringify({ username: 'rocky', xp: 10, streak: 2 }),
            { status: 200, headers: { 'content-type': 'application/json' } })
   }
   const profile = await getDuolingoProfile(COOKIE, { fetchImpl })
   assert.equal(profile.xp, 10)
   assert.equal(urls.length, 2)
   assert.equal(urls[1],
      'https://www.duolingo.com/2017-06-30/users/123456?fields=id,username,name,streak,totalXp,learningLanguage,fromLanguage,lingots,gems')
})

test('error mapping jujur tanpa cookie: 401 sesi, 429 rate limit', async () => {
   await assert.rejects(
      getDuolingoProfile(COOKIE, { fetchImpl: fetchJson({}, { status: 401 }) }),
      error => error instanceof DuolingoError && error.code === 'SESSION_EXPIRED' &&
         error.status === 401 && !error.message.includes('jwt_token='))
   await assert.rejects(
      getDuolingoProfile(COOKIE, { fetchImpl: fetchJson({}, { status: 429 }) }),
      error => error.code === 'RATE_LIMITED' && /429/.test(error.message))
   const verified = await verifyDuolingoCookie(COOKIE, { fetchImpl: fetchJson({}, { status: 403 }) })
   assert.equal(verified.valid, false)
   assert.match(verified.reason, /403/)
})

test('redirect keluar host ditolak, cookie tidak menyeberang', async () => {
   const fetchImpl = async () => new Response(null, {
      status: 302, headers: { location: 'https://evil.example.com/steal' }
   })
   await assert.rejects(getDuolingoProfile(COOKIE, { fetchImpl }),
      error => error instanceof DuolingoError && /evil\.example\.com/.test(error.message))
})

test('leaderboard tanpa data profil = tidak tersedia jujur, bukan 404', async () => {
   const board = await getDuolingoLeaderboard(COOKIE, { fetchImpl: fetchJson(liveFixture) })
   assert.equal(board.available, false)
   assert.match(board.message, /Data liga tidak tersedia lewat API profil/)
   assert.match(board.message, /gabung minggu berjalan/)
   const withBoard = await getDuolingoLeaderboard(COOKIE, {
      fetchImpl: fetchJson({ ...profileFixture, leaderboard: { users: [{ username: 'a', xp: 9 }, 'x'] } })
   })
   assert.deepEqual(withBoard, { available: true, entries: [{ name: 'a', xp: 9 }] })
   const stories = await getDuolingoStories(COOKIE, { fetchImpl: fetchJson(liveFixture) })
   assert.equal(stories.available, false)
   assert.match(stories.message, /tidak ada di navigasi web/)
})

test('sesi terenkripsi: roundtrip, sender lain gagal, secret wajib', () => {
   const user = {}
   setDuolingoSession(user, '6281@s.whatsapp.net', COOKIE, SECRET)
   assert.equal(user.duolingoSession.data.includes('jwt_token'), false)
   assert.equal(getDuolingoSession(user, '6281@s.whatsapp.net', SECRET), COOKIE)
   assert.throws(() => getDuolingoSession(user, '6282@s.whatsapp.net', SECRET),
      error => error.code === 'SESSION_CORRUPT')
   assert.throws(() => setDuolingoSession({}, '6281@s.whatsapp.net', COOKIE, 'pendek'),
      error => error.code === 'SESSION_SECRET_MISSING')
   assert.equal(duolingoSessionStatus(user).loggedIn, true)
   assert.equal(clearDuolingoSession(user), true)
   assert.equal(getDuolingoSession(user, '6281@s.whatsapp.net', SECRET), null)
   assert.throws(() => validateDuolingoCookie('logged_in=1'),
      error => error.code === 'INVALID_COOKIE')
   assert.equal(validateDuolingoCookie(jwt(7)), `jwt_token=${jwt(7)}`)
})

// ---- Plugin (DI, socket palsu) ----
const harness = (overrides = {}) => {
   const sent = []
   const user = overrides.user ?? { limit: 5, limitResetDate: '2026-12-27' }
   const api = {
      verifyDuolingoCookie: async () => overrides.verified ??
         { valid: true, username: 'rocky', profile: normalizeDuolingoProfile(profileFixture) },
      loginDuolingoWithPassword: async (identifier, password) => {
         overrides.loginCapture?.push({ identifier, password })
         if (overrides.loginError) throw overrides.loginError
         return { cookie: COOKIE, username: 'rocky', profile: normalizeDuolingoProfile(profileFixture) }
      },
      validateDuolingoCookie,
      getDuolingoProfile: async () => {
         if (overrides.profileError) throw overrides.profileError
         return normalizeDuolingoProfile(profileFixture)
      },
      getDuolingoLeaderboard: async () => ({ available: false, message: 'Leaderboard tidak tersedia.' }),
      getDuolingoStories: async () => ({ available: false, message: 'Stories tidak tersedia.' }),
      getDuolingoAchievements: async () => normalizeDuolingoProfile(profileFixture).achievements,
      setDuolingoSession: (record, sender, cookie) => setDuolingoSession(record, sender, cookie, SECRET),
      getDuolingoSession: (record, sender) => getDuolingoSession(record, sender, SECRET),
      clearDuolingoSession,
      duolingoSessionStatus,
      assertDuolingoSessionSecret: () => {},
      ...(overrides.api || {})
   }
   const plugin = createDuolingoPlugin(api)
   const sock = {
      sendText: async (chat, text) => { sent.push({ kind: 'text', text: String(text) }) },
      ...(overrides.noButtons ? {} : {
         sendButton: async (chat, options) => { sent.push({ kind: 'button', options }) }
      })
   }
   const run = (text, { group = false } = {}) => plugin.run({
      chat: group ? '123@g.us' : '6281@s.whatsapp.net',
      sender: '6281@s.whatsapp.net',
      isGroup: group,
      // Body penuh seperti serializer asli; plugin harus memakai ctx.text.
      text: `.duolingo ${text}`, body: `.duolingo ${text}`,
      reply: async body => { sent.push({ kind: 'reply', text: String(body) }) },
      react: async () => {}
   }, {
      sock, db: { requestWrite: () => {} }, user,
      isPrefix: '.', text, setting: { prefixes: ['.'] },
      isOwner: false, isPartner: false
   })
   return { sent, user, run, plugin }
}
const allText = sent => sent.map(item => item.text || item.options?.text || '').join('\n')

test('plugin: login di grup ditolak tanpa memproses cookie', async () => {
   const { sent, run, user } = harness()
   await run(`login ${COOKIE}`, { group: true })
   assert.match(allText(sent), /chat pribadi/)
   assert.equal(user.duolingoSession, undefined)
})

test('plugin: login pribadi menyimpan terenkripsi, dashboard tombol + limit', async () => {
   const { sent, run, user } = harness()
   await run(`login ${COOKIE}`)
   assert.ok(user.duolingoSession?.data)
   assert.equal(user.duolingoAuth, undefined)
   assert.match(allText(sent), /Login Duolingo berhasil/)
   assert.doesNotMatch(allText(sent), /jwt_token=/)
   await run('progress')
   assert.equal(user.limit, 4)
   assert.match(allText(sent), /Progress Duolingo/)
   const button = sent.find(item => item.kind === 'button')
   assert.ok(button.options.buttons.some(item => item.id === '.duolingo courses'))
   assert.equal(button.options.fallbackText, button.options.text)
})

test('plugin: subcommand dari ctx.text, bukan body penuh', async () => {
   const { sent, run, user } = harness()
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('achievements')
   assert.match(allText(sent), /Wildfire/)
   assert.equal(user.limit, 4)
})

test('plugin: gagal ambil data refund limit, leaderboard tidak tersedia refund', async () => {
   const failing = harness({ profileError: new DuolingoError('SESSION_EXPIRED', 'Sesi ditolak (HTTP 401).', { status: 401 }) })
   await failing.run(`login ${COOKIE}`)
   await failing.run('progress')
   assert.equal(failing.user.limit, 5)
   assert.match(allText(failing.sent), /Limit tidak terpotong/)

   const board = harness()
   await board.run(`login ${COOKIE}`)
   await board.run('leaderboard')
   assert.equal(board.user.limit, 5)
   assert.match(allText(board.sent), /tidak tersedia/)
})

test('plugin: sesi plaintext lama dimigrasi terenkripsi lalu dihapus', async () => {
   const user = { limit: 5, limitResetDate: '2026-12-27', duolingoAuth: COOKIE }
   const { run } = harness({ user })
   await run('progress')
   assert.equal(user.duolingoAuth, undefined)
   assert.ok(user.duolingoSession?.data)
   assert.equal(getDuolingoSession(user, '6281@s.whatsapp.net', SECRET), COOKIE)
})

test('plugin: belum login dashboard = menu gratis, fallback teks tanpa tombol', async () => {
   const { sent, run, user } = harness({ noButtons: true })
   await run('')
   assert.equal(user.limit, 5)
   assert.match(allText(sent), /\.duolingo login <cookie>/)
   assert.doesNotMatch(allText(sent), /duolingoduolingo/)
})

// Cookie browser realistis: pasangan ekstra ber-spasi (g_state JSON)
// yang lolos verify longgar tapi dulu ditolak validate ketat.
const MESSY_COOKIE = `${COOKIE}; g_state={"i_l": 0}; segmen-rusak; __cf_bm=abc.def`

test('reproduksi bug live: cookie berantakan login -> status -> dashboard sukses', async () => {
   assert.equal(validateDuolingoCookie(MESSY_COOKIE), `${COOKIE}; __cf_bm=abc.def`)
   assert.equal(validateDuolingoCookie(`Bearer ${jwt(7)}`), `jwt_token=${jwt(7)}`)
   const { sent, run, user } = harness()
   await run(`login ${MESSY_COOKIE}`)
   assert.match(allText(sent), /Login Duolingo berhasil/)
   await run('status')
   assert.match(allText(sent), /Sudah login ke Duolingo/)
   sent.length = 0
   await run('progress')
   assert.match(allText(sent), /Progress Duolingo/)
   assert.doesNotMatch(allText(sent), /Format cookie/)
   assert.equal(getDuolingoSession(user, '6281@s.whatsapp.net', SECRET),
      `${COOKIE}; __cf_bm=abc.def`)
})

test('reproduksi bug live: sesi plaintext lama berantakan dimigrasi, dashboard sukses', async () => {
   const user = {
      limit: 5, limitResetDate: '2026-12-27',
      duolingoAuth: MESSY_COOKIE, duolingoUsername: 'rocky_ajah'
   }
   const { sent, run } = harness({ user })
   await run('status')
   assert.match(allText(sent), /Sudah login ke Duolingo/)
   sent.length = 0
   await run('progress')
   assert.match(allText(sent), /Progress Duolingo/)
   assert.doesNotMatch(allText(sent), /Format cookie/)
   assert.equal(user.duolingoAuth, undefined)
   assert.ok(user.duolingoSession?.data)
})

test('login password: identifier + password ber-spasi, password tidak tersimpan', async () => {
   const loginCapture = []
   const { sent, run, user } = harness({ loginCapture })
   await run('login rocky@example.com kata sandi rahasia')
   assert.deepEqual(loginCapture, [{ identifier: 'rocky@example.com', password: 'kata sandi rahasia' }])
   assert.match(allText(sent), /Login Duolingo berhasil/)
   assert.doesNotMatch(allText(sent), /kata sandi/)
   assert.equal(JSON.stringify(user).includes('kata sandi'), false)
   assert.equal(getDuolingoSession(user, '6281@s.whatsapp.net', SECRET), COOKIE)
   sent.length = 0
   await run('progress')
   assert.match(allText(sent), /Progress Duolingo/)

   const usernameLogin = harness({ loginCapture: [] })
   await usernameLogin.run('login rocky_ajah sandi123')
   assert.match(allText(usernameLogin.sent), /Login Duolingo berhasil/)
})

test('login password salah + login grup kedua cara ditolak', async () => {
   const failing = harness({
      loginError: new DuolingoError('INVALID_CREDENTIALS',
         'Login Duolingo gagal: email/username atau password salah.')
   })
   await failing.run('login rocky@example.com salahpassword')
   assert.match(allText(failing.sent), /password salah/)
   assert.doesNotMatch(allText(failing.sent), /salahpassword/)
   assert.equal(failing.user.duolingoSession, undefined)

   const group = harness({ loginCapture: [] })
   await group.run('login rocky@example.com sandi123', { group: true })
   assert.match(allText(group.sent), /chat pribadi/)
   assert.equal(group.user.duolingoSession, undefined)
})

test('scraper login password: JWT dari header jwt, profil terverifikasi', async () => {
   const capture = []
   const fetchImpl = async (url, init) => {
      capture.push({ url: String(url), init })
      if (String(url).endsWith('/2023-05-23/login'))
         return new Response(JSON.stringify({ user_id: 123456 }), {
            status: 200,
            headers: { 'content-type': 'application/json', jwt: jwt(123456) }
         })
      return new Response(JSON.stringify(profileFixture), {
         status: 200, headers: { 'content-type': 'application/json' }
      })
   }
   const result = await loginDuolingoWithPassword('rocky@example.com', 'sandi rahasia',
      { fetchImpl, distinctId: 'test-distinct' })
   assert.equal(result.username, 'rocky')
   assert.equal(result.cookie, `jwt_token=${jwt(123456)}`)
   assert.equal(capture[0].url, 'https://www.duolingo.com/2023-05-23/login')
   assert.deepEqual(JSON.parse(capture[0].init.body),
      { identifier: 'rocky@example.com', password: 'sandi rahasia', distinctId: 'test-distinct' })
   assert.equal(JSON.stringify(result).includes('sandi'), false)
})

test('scraper login password: failure 200 = kredensial salah, captcha jujur, fallback 404', async () => {
   const wrong = async () => new Response(JSON.stringify({ failure: 'invalid_credentials' }), {
      status: 200, headers: { 'content-type': 'application/json' }
   })
   await assert.rejects(loginDuolingoWithPassword('rocky', 'sandi-salah-xyz', { fetchImpl: wrong }),
      error => error.code === 'INVALID_CREDENTIALS' && !error.message.includes('sandi-salah-xyz'))

   const captcha = async () => new Response(JSON.stringify({ failure: 'captcha_required' }), {
      status: 403, headers: { 'content-type': 'application/json' }
   })
   await assert.rejects(loginDuolingoWithPassword('rocky', 'sandi', { fetchImpl: captcha }),
      error => error.code === 'LOGIN_BLOCKED' && /cookie/.test(error.message))

   const urls = []
   const fallback = async url => {
      urls.push(String(url))
      if (urls.length === 1) return new Response('{}', { status: 404 })
      if (String(url).endsWith('/login'))
         return new Response(JSON.stringify({ user_id: 123456 }), {
            status: 200,
            headers: {
               'content-type': 'application/json',
               'set-cookie': `jwt_token=${jwt(123456)}; Path=/; HttpOnly`
            }
         })
      return new Response(JSON.stringify(profileFixture), {
         status: 200, headers: { 'content-type': 'application/json' }
      })
   }
   const result = await loginDuolingoWithPassword('rocky', 'sandi', { fetchImpl: fallback })
   assert.equal(result.username, 'rocky')
   assert.equal(urls[1], 'https://www.duolingo.com/login')
})
