import test from 'node:test'
import assert from 'node:assert/strict'
import {
   parseDuolingoCookie, duolingoUserId, normalizeDuolingoProfile,
   verifyDuolingoCookie, loginDuolingoWithPassword, getDuolingoProfile,
   getDuolingoLeaderboard, getDuolingoStories, DuolingoError,
   startDuolingoSession, startDuolingoPathSession, submitDuolingoSession,
   getDuolingoActivePathNode, normalizeDuolingoActivePathNode,
   buildDuolingoPathSessionRequest, formatDuolingoPathNodeLabel,
   duolingoPathNodeSupported,
   normalizeDuolingoChallenge, gradeDuolingoAnswer, isDuolingoMediaUrl,
   solveDuolingoChallengePayload, buildDuolingoAiPrompt,
   parseDuolingoAiAnswer, DUOLINGO_PRACTICE_LABEL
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
   assert.match(courses, /1\. Inggris \(dari Tagalog\) — XP 8000, crowns 20/)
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
      sendText: async (chat, text) => {
         sent.push({ kind: 'text', text: String(text) })
         return { key: { id: 'progress-1', remoteJid: chat } }
      },
      sendMessage: async (chat, content) => {
         sent.push({ kind: 'edit', text: String(content?.text ?? ''), edit: content?.edit })
         return { key: content?.edit }
      },
      sendMedia: async (chat, buffer, caption, quoted, options) => {
         sent.push({ kind: 'media', caption: String(caption ?? ''), options })
      },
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
   assert.ok(button.options.buttons.some(item => item.id === '.duolingo kursus'))
   assert.ok(button.options.buttons.some(item => item.id === '.duolingo learn'))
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

// ---- Learn: fixture bentuk challenges komunitas ----
const sessionFixture = () => ({
   id: 'sesi-123',
   challenges: [
      { // select bergambar seperti inspect live 2026-12-27
         type: 'select', prompt: "Alin dito ang 'the weather'?",
         choices: [
            { text: 'the weather', image: 'https://d35aaqx5ub95lt.cloudfront.net/weather.png' },
            { text: 'the city', image: 'https://d35aaqx5ub95lt.cloudfront.net/city.png' },
            { text: 'the park', image: 'https://evil.example.com/park.png' }
         ],
         correctIndex: 0
      },
      {
         type: 'translate', prompt: 'Ang panahon ay maganda.',
         correctSolutions: ['The weather is nice.'],
         choices: [{ text: 'The' }, { text: 'weather' }, { text: 'is' }, { text: 'nice' }]
      },
      { type: 'speak', prompt: 'Ulitin: maganda', correctSolutions: ['maganda'] },
      {
         type: 'listenTap', prompt: 'Pakinggan at ayusin',
         tts: 'https://d1vq87e9lcf771.cloudfront.net/audio.mp3',
         correctTokens: ['the', 'city'],
         choices: [{ text: 'the' }, { text: 'city' }, { text: 'park' }]
      },
      {
         type: 'completeReverseTranslation',
         displayTokens: [
            { text: 'The' }, { text: 'weather', isBlank: true }, { text: 'is nice.' }
         ],
         correctSolutions: ['weather']
      }
   ]
})

test('learn scraper: normalisasi challenge + grading longgar', () => {
   const challenges = sessionFixture().challenges
      .map((raw, i) => normalizeDuolingoChallenge(raw, i))
   assert.equal(challenges[0].kind, 'choice')
   assert.equal(challenges[0].correctText, 'the weather')
   assert.equal(challenges[0].options[2].image, null) // host asing dibuang
   assert.equal(challenges[1].kind, 'typing')
   assert.deepEqual(challenges[1].bank, ['The', 'weather', 'is', 'nice'])
   assert.equal(challenges[2].kind, 'unsupported') // speak dilewati
   assert.equal(challenges[3].kind, 'typing')
   assert.equal(challenges[3].correctText, 'the city')
   assert.ok(challenges[3].audioUrl.includes('cloudfront.net'))
   assert.equal(challenges[4].prompt, 'The _____ is nice.')
   assert.equal(gradeDuolingoAnswer(challenges[0], '1').correct, true)
   assert.equal(gradeDuolingoAnswer(challenges[0], 'the city').correct, false)
   assert.equal(gradeDuolingoAnswer(challenges[0], 'ngawur').recognized, false)
   assert.equal(gradeDuolingoAnswer(challenges[1], 'the weather is nice').correct, true)
   assert.equal(gradeDuolingoAnswer(challenges[1], 'The city is nice').correct, false)
   assert.equal(isDuolingoMediaUrl('https://www.duolingo.com/x.mp3'), true)
   assert.equal(isDuolingoMediaUrl('http://d1.cloudfront.net/x.mp3'), false)
   assert.equal(isDuolingoMediaUrl('https://cloudfront.net.evil.com/x.mp3'), false)
})

test('learn scraper: POST sessions + PUT submit bentuk komunitas', async () => {
   const capture = []
   const fetchImpl = async (url, init) => {
      capture.push({ url: String(url), init })
      if (init.method === 'POST')
         return new Response(JSON.stringify(sessionFixture()),
            { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({ xpGain: 25, heartsLeft: 4 }),
         { status: 200, headers: { 'content-type': 'application/json' } })
   }
   const session = await startDuolingoSession(COOKIE,
      { fromLanguage: 'tl', learningLanguage: 'en' }, { fetchImpl })
   assert.equal(capture[0].url, 'https://www.duolingo.com/2017-06-30/sessions')
   const postBody = JSON.parse(capture[0].init.body)
   assert.equal(postBody.type, 'GLOBAL_PRACTICE')
   assert.equal(postBody.fromLanguage, 'tl')
   assert.equal(postBody.learningLanguage, 'en')
   assert.ok(postBody.challengeTypes.includes('select'))
   assert.ok(postBody.challengeTypes.includes('match'))
   assert.ok(postBody.challengeTypes.includes('extendedMatch'))
   assert.ok(!postBody.challengeTypes.includes('speak'))
   assert.equal(postBody.enableBonusPoints, true)

   const result = await submitDuolingoSession(COOKIE, session, {
      answers: [{ correct: true, answerText: 'the weather' }, { correct: false, answerText: 'salah' }],
      startedAt: 1700000000000, endedAt: 1700000060000
   }, { fetchImpl })
   assert.equal(result.xpGained, 25) // respons server: xpGain
   assert.equal(result.heartsLeft, 4)
   assert.equal(capture[1].url, 'https://www.duolingo.com/2017-06-30/sessions/sesi-123')
   assert.equal(capture[1].init.method, 'PUT')
   const putBody = JSON.parse(capture[1].init.body)
   assert.equal(putBody.startTime, 1700000000)
   assert.equal(putBody.endTime, 1700000060)
   assert.equal(putBody.failed, false)
   assert.equal(putBody.heartsLeft, 0)
   assert.equal(putBody.enableBonusPoints, true)
   assert.equal(putBody.shouldLearnThings, true)
   assert.ok(putBody.maxInLessonStreak >= 1)
   // Challenges dikembalikan utuh persis respons POST, tanpa mutasi
   // correct/userAnswer/skipped (bentuk terverifikasi komunitas).
   assert.deepEqual(putBody.challenges, session.challenges)

   const rejected = async () => new Response('{}', { status: 400 })
   await assert.rejects(
      submitDuolingoSession(COOKIE, session, { answers: [] }, { fetchImpl: rejected }),
      error => error instanceof DuolingoError && error.status === 400)
})

test('match: normalisasi pairs, grading pasangan, solver payload', () => {
   // Bentuk screenshot user 2026-12-28: Pindutin ang magkapares.
   const raw = {
      type: 'match', prompt: 'Pindutin ang magkapares',
      pairs: [
         { learningToken: 'baso ng tubig', fromToken: 'glass of water' },
         { learningToken: 'maliit', fromToken: 'small' },
         { learningToken: 'Ako', fromToken: 'I' },
         { learningToken: 'bill', fromToken: 'check' },
         { learningToken: 'mahal', fromToken: 'expensive' }
      ]
   }
   const challenge = normalizeDuolingoChallenge(raw, 0)
   assert.equal(challenge.kind, 'match')
   assert.equal(challenge.pairs.length, 5)
   assert.match(challenge.correctText, /mahal = expensive/)
   assert.equal(gradeDuolingoAnswer(challenge,
      'mahal = expensive, Ako = I, bill = check, maliit = small, baso ng tubig = glass of water').correct, true)
   // Kolom kanan ditampilkan terotasi: 1=b? kanan tampil [small,I,check,expensive,glass of water]
   assert.equal(gradeDuolingoAnswer(challenge, '1=e, 2=a, 3=b, 4=c, 5=d').correct, true)
   assert.equal(gradeDuolingoAnswer(challenge, 'mahal = small').correct, false)
   assert.equal(gradeDuolingoAnswer(challenge, 'ngawur').recognized, false)
   const solved = solveDuolingoChallengePayload(challenge)
   assert.equal(solved.correct, true)
   assert.match(solved.answerText, /baso ng tubig = glass of water/)
   const ext = normalizeDuolingoChallenge(
      { type: 'extendedMatch', pairs: raw.pairs }, 1)
   assert.equal(ext.kind, 'match')
   assert.equal(normalizeDuolingoChallenge({ type: 'match', pairs: [] }, 2).kind,
      'unsupported')
})

const activeNodeFixture = (overrides = {}) => ({
   id: 'level-aktif-1', state: 'active', type: 'skill', subtype: 'regular',
   debugName: 'Languages, Level 0', finishedSessions: 3, totalSessions: 5,
   hasLevelReview: true, sectionIndex: 0, unitIndex: 7,
   teachingObjective: 'Paggamit ng panahong pangkasalukuyan',
   levelIndex: 0, skillId: 'skill-1', skillIds: ['skill-1'],
   anchorSkillId: 'skill-1',
   pathLevelMetadata: {
      skillId: 'skill-1',
      pathLevelClientData: { skillIds: ['skill-1'] }
   },
   ...overrides
})

const learnHarness = (overrides = {}) => {
   const capture = { start: [], submit: [], pathStart: [], nodeCalls: 0 }
   const startImpl = overrides.api?.startDuolingoSession || (async () => {
      if (overrides.startError) throw overrides.startError
      return sessionFixture()
   })
   const harnessResult = harness({
      ...overrides,
      api: {
         getDuolingoProfile: async () => normalizeDuolingoProfile(liveFixture),
         // Node aktif default: sesi 4/5; panggilan verifikasi sesudah
         // submit melihat sesi naik + total XP naik.
         getDuolingoActivePathNode: async () => {
            capture.nodeCalls += 1
            return capture.nodeCalls === 1
               ? { totalXp: 113822, node: activeNodeFixture() }
               : { totalXp: 113832, node: activeNodeFixture({ finishedSessions: 4 }) }
         },
         startDuolingoSession: async (cookie, course) => {
            capture.start.push(course)
            return startImpl(cookie, course)
         },
         startDuolingoPathSession: async (cookie, node, course) => {
            capture.pathStart.push({ node, course })
            capture.start.push(course)
            return { session: await startImpl(cookie, course), host: 'www', requestType: 'LESSON' }
         },
         submitDuolingoSession: async (cookie, session, options) => {
            capture.submit.push(options)
            if (overrides.submitError) throw overrides.submitError
            return { xpGained: 10, heartsLeft: 5, streak: null }
         },
         fetchMedia: async () => Buffer.concat([
            Buffer.from('ID3'), Buffer.alloc(32)]),
         ...(overrides.api || {})
      }
   })
   return { ...harnessResult, capture }
}

test('plugin learn: mulai default kursus aktif, jawab, ulangan, submit XP', async () => {
   const { sent, run, user, capture, plugin } = learnHarness()
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('learn')
   // Default = lesson path terbaru node aktif kursus aktif (en dari tl).
   assert.deepEqual(capture.start, [{ fromLanguage: 'tl', learningLanguage: 'en' }])
   assert.equal(capture.pathStart.length, 1)
   assert.equal(capture.pathStart[0].node.finishedSessions, 3)
   assert.match(allText(sent), /Lesson path terbaru: \*Languages, Level 0 • sesi 4\/5 • Unit 8\*/)
   assert.match(allText(sent), /the weather/)
   assert.equal(user.limit, 4)

   await run('jawab 2') // salah -> diulang di akhir
   assert.match(allText(sent), /Kurang tepat/)
   await run('jawab the weather is nice') // translate benar; speak dilewati
   assert.match(allText(sent), /dilewati \(tidak didukung/)
   // Jawaban ketik tanpa prefix lewat passive handler (listenTap).
   await plugin.passiveHandler.run(
      { chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', body: 'the city', text: 'the city', reply: async () => {}, react: async () => {} },
      { sock: { sendText: async () => {}, sendButton: async (chat, options) => sent.push({ kind: 'button', options }), sendMedia: async () => {} },
        db: { requestWrite: () => {} }, user, isPrefix: '.', text: '', body: 'the city',
        setting: { prefixes: ['.'] }, isOwner: false, isPartner: false })
   await run('jawab weather') // completeReverseTranslation benar
   await run('jawab 1') // ulangan select benar -> selesai + submit
   assert.match(allText(sent), /Lesson selesai/)
   assert.match(allText(sent), /XP naik \+10/)
   // Verifikasi sesudah submit: node + total XP diambil ulang.
   assert.match(allText(sent), /Verifikasi server: total XP akun naik \+10 \(sekarang 113832\); node aktif maju/)
   assert.equal(capture.submit[0].pathNode.id, 'level-aktif-1')
   assert.equal(capture.submit.length, 1)
   assert.equal(capture.submit[0].answers[0].correct, false)
   assert.equal(user.duolingoLearn, undefined)
   assert.equal(user.limit, 4) // submit sukses: limit tetap terpakai
})

test('plugin learn: ganti kursus tersimpan, default kembali aktif', async () => {
   const { sent, run, user, capture } = learnHarness()
   await run(`login ${COOKIE}`)
   await run('kursus')
   assert.match(allText(sent), /aktif di akun/)
   await run('kursus 2') // kursus fixture ke-2: es dari id
   assert.match(allText(sent), /Kursus learn dipilih/)
   assert.match(allText(sent), /tidak diubah/)
   assert.equal(user.duolingoCourse.learningLanguage, 'es')
   await run('learn')
   assert.deepEqual(capture.start.at(-1), { fromLanguage: 'id', learningLanguage: 'es' })
   await run('batal')
   await run('kursus default')
   assert.equal(user.duolingoCourse, undefined)
   await run('learn')
   assert.deepEqual(capture.start.at(-1), { fromLanguage: 'tl', learningLanguage: 'en' })
})

test('plugin learn: batal refund sebelum jawab, gagal mulai refund', async () => {
   const { sent, run, user } = learnHarness()
   await run(`login ${COOKIE}`)
   await run('learn')
   assert.equal(user.limit, 4)
   await run('batal')
   assert.match(allText(sent), /Limit dikembalikan/)
   assert.equal(user.limit, 5)
   assert.equal(user.duolingoLearn, undefined)

   const failing = learnHarness({
      startError: new DuolingoError('API_ERROR', 'Duolingo menolak permintaan (HTTP 400).', { status: 400 })
   })
   await failing.run(`login ${COOKIE}`)
   await failing.run('learn')
   assert.match(allText(failing.sent), /Limit tidak terpotong/)
   assert.equal(failing.user.limit, 5)
})

test('plugin learn: submit gagal jujur + refund + bisa submit lagi', async () => {
   const { sent, run, user, capture } = learnHarness({
      submitError: new DuolingoError('API_ERROR', 'Duolingo menolak permintaan (HTTP 400).', { status: 400 })
   })
   await run(`login ${COOKIE}`)
   await run('learn')
   await run('jawab 1')
   await run('jawab the weather is nice')
   await run('jawab the city')
   await run('jawab weather')
   assert.match(allText(sent), /XP belum naik/)
   assert.match(allText(sent), /Limit dikembalikan/)
   assert.equal(user.limit, 5)
   assert.ok(user.duolingoLearn?.finished)
   await run('submit') // masih gagal, tetap jujur
   assert.equal(capture.submit.length, 2)
   await run('batal')
   assert.equal(user.duolingoLearn, undefined)
})

// ---- Auto learn: solver payload -> AI gateway ----
const waitFor = async (fn, label) => {
   for (let i = 0; i < 200; i++) {
      if (fn()) return
      await new Promise(resolve => setTimeout(resolve, 5))
   }
   throw new Error(`timeout menunggu ${label}`)
}

test('auto solver: payload pasti, prompt AI, parse ketat', () => {
   const challenges = sessionFixture().challenges
      .map((raw, i) => normalizeDuolingoChallenge(raw, i, { allowUnknownAnswer: true }))
   assert.equal(solveDuolingoChallengePayload(challenges[0]).answerText, 'the weather')
   assert.equal(solveDuolingoChallengePayload(challenges[1]).answerText, 'The weather is nice.')
   assert.equal(solveDuolingoChallengePayload(challenges[2]), null) // speak unsupported

   const unknown = normalizeDuolingoChallenge({
      type: 'select', prompt: "Alin dito ang 'the city'?",
      choices: [{ text: 'the weather' }, { text: 'the city' }, { text: 'the park' }]
   }, 0, { allowUnknownAnswer: true })
   assert.equal(unknown.kind, 'choice')
   assert.equal(unknown.correctIndex, null)
   assert.equal(solveDuolingoChallengePayload(unknown), null)
   const prompt = buildDuolingoAiPrompt(unknown, { learningLanguage: 'en', fromLanguage: 'tl' })
   assert.match(prompt[1].content, /1\. the weather/)
   assert.match(prompt[1].content, /HANYA nomor/)
   assert.deepEqual(parseDuolingoAiAnswer(unknown, '2'), { pickedIndex: 1, answerText: 'the city' })
   assert.deepEqual(parseDuolingoAiAnswer(unknown, 'Jawaban: 2'), { pickedIndex: 1, answerText: 'the city' })
   assert.deepEqual(parseDuolingoAiAnswer(unknown, 'the city'), { pickedIndex: 1, answerText: 'the city' })
   assert.equal(parseDuolingoAiAnswer(unknown, '2 atau 3'), null) // ambigu ditolak
   assert.equal(parseDuolingoAiAnswer(unknown, '9'), null) // di luar pilihan
   assert.equal(parseDuolingoAiAnswer(unknown, 'mungkin the city'), null)

   const typing = normalizeDuolingoChallenge({
      type: 'translate', prompt: 'Ang panahon ay maganda.',
      choices: [{ text: 'The' }, { text: 'weather' }, { text: 'is' }, { text: 'nice' }]
   }, 0, { allowUnknownAnswer: true })
   assert.equal(typing.kind, 'typing')
   assert.deepEqual(parseDuolingoAiAnswer(typing, 'The weather is nice'),
      { pickedIndex: null, answerText: 'The weather is nice' })
   assert.equal(parseDuolingoAiAnswer(typing, 'The banana is nice'), null) // di luar bank kata
   assert.match(DUOLINGO_PRACTICE_LABEL, /bukan lesson path terbaru/)
})

const autoHarness = (overrides = {}) => {
   const aiCalls = []
   const delays = []
   const result = learnHarness({
      ...overrides,
      api: {
         ...(overrides.api || {}),
         askAiGateway: async messages => {
            aiCalls.push(messages)
            if (overrides.aiReply) return overrides.aiReply(messages, aiCalls.length)
            throw new Error('AI tidak boleh dipanggil untuk payload pasti')
         },
         isAiGatewayConfigured: () => overrides.aiConfigured !== false,
         // Delay manusiawi diinjeksi 0 di test agar suite cepat;
         // overrides.sleep bisa menahan delay (test batal saat delay).
         autoAnswerDelayMs: () => 0,
         sleep: async ms => {
            delays.push(ms)
            if (overrides.sleep) return overrides.sleep(ms, delays.length)
         }
      }
   })
   return { ...result, aiCalls, delays }
}

test('plugin auto: payload pasti tanpa AI, submit XP, label jujur', async () => {
   const { sent, run, user, capture, aiCalls } = autoHarness()
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('auto')
   await waitFor(() => /Auto learn selesai/.test(allText(sent)), 'auto selesai')
   assert.equal(aiCalls.length, 0)
   assert.equal(capture.submit.length, 1)
   assert.equal(capture.submit[0].answers[0].answerText, 'the weather')
   assert.equal(capture.submit[0].answers[2].skipped, true) // speak
   assert.match(allText(sent), /Total XP dari server: \+10/)
   assert.match(allText(sent), /lesson path terbaru/)
   assert.match(allText(sent), /Verifikasi server: total XP akun naik/)
   assert.ok(sent.some(item => item.kind === 'edit')) // progres satu pesan diedit
   assert.equal(user.limit, 4)
   assert.equal(user.duolingoAuto, undefined)
})

test('plugin auto: AI mock menjawab soal tanpa payload, format salah berhenti', async () => {
   const unknownSession = () => ({
      id: 'sesi-ai',
      challenges: [
         {
            type: 'select', prompt: "Alin dito ang 'the city'?",
            choices: [{ text: 'the weather' }, { text: 'the city' }]
         },
         {
            type: 'translate', prompt: 'Ang panahon ay maganda.',
            choices: [{ text: 'The' }, { text: 'weather' }, { text: 'is' }, { text: 'nice' }]
         }
      ]
   })
   const replies = ['2', 'The weather is nice']
   const ok = autoHarness({
      aiReply: () => replies.shift(),
      api: { startDuolingoSession: async () => unknownSession() }
   })
   // learnHarness menimpa start/submit; pakai capture dari sana tidak
   // tersedia untuk sesi kustom, jadi verifikasi lewat teks + limit.
   await ok.run(`login ${COOKIE}`)
   await ok.run('auto')
   await waitFor(() => /Auto learn selesai/.test(allText(ok.sent)), 'auto AI selesai')
   assert.equal(ok.aiCalls.length, 2)
   assert.match(allText(ok.sent), /the city \(AI, belum terverifikasi\)/)
   assert.match(allText(ok.sent), /Total XP dari server: \+10/)

   const bad = autoHarness({
      aiReply: () => 'entahlah, mungkin nomor dua atau tiga',
      api: { startDuolingoSession: async () => unknownSession() }
   })
   await bad.run(`login ${COOKIE}`)
   await bad.run('auto')
   await waitFor(() => /Auto learn berhenti/.test(allText(bad.sent)), 'auto format salah berhenti')
   assert.match(allText(bad.sent), /Jawaban AI tidak valid/)
   assert.match(allText(bad.sent), /duolingo learn/)
   assert.equal(bad.user.limit, 5) // refund penuh
})

test('plugin auto: gateway mati jujur + refund, arahkan learn manual', async () => {
   const unknownSession = () => ({
      id: 'sesi-ai',
      challenges: [{
         type: 'select', prompt: "Alin dito ang 'the city'?",
         choices: [{ text: 'the weather' }, { text: 'the city' }]
      }]
   })
   const { sent, run, user, aiCalls } = autoHarness({
      aiConfigured: false,
      api: { startDuolingoSession: async () => unknownSession() }
   })
   await run(`login ${COOKIE}`)
   await run('auto 2')
   await waitFor(() => /Auto learn berhenti/.test(allText(sent)), 'auto gateway mati berhenti')
   assert.equal(aiCalls.length, 0)
   assert.match(allText(sent), /AI gateway bot belum dikonfigurasi/)
   assert.match(allText(sent), /duolingo learn/)
   assert.equal(user.limit, 5) // 2 sesi direservasi, semua kembali
})

test('plugin auto: 2 sesi submit dua kali, XP dijumlah dari respons', async () => {
   const { sent, run, user, capture } = autoHarness()
   await run(`login ${COOKIE}`)
   await run('auto 2')
   await waitFor(() => /Auto learn selesai/.test(allText(sent)), 'auto 2 sesi selesai')
   assert.equal(capture.start.length, 2)
   assert.equal(capture.submit.length, 2)
   assert.match(allText(sent), /Sesi selesai disubmit: 2\/2/)
   assert.match(allText(sent), /Total XP dari server: \+20/)
   assert.equal(user.limit, 3) // 1 limit per sesi
})

test('plugin auto: batal di tengah menghentikan sebelum submit + refund', async () => {
   let releaseAi
   const gate = new Promise(resolve => { releaseAi = resolve })
   const unknownSession = () => ({
      id: 'sesi-ai',
      challenges: [{
         type: 'select', prompt: "Alin dito ang 'the city'?",
         choices: [{ text: 'the weather' }, { text: 'the city' }]
      }]
   })
   let submits = 0
   const { sent, run, user } = autoHarness({
      aiReply: async () => { await gate; return '2' },
      api: {
         startDuolingoSession: async () => unknownSession(),
         submitDuolingoSession: async () => { submits += 1; return { xpGained: 10 } }
      }
   })
   await run(`login ${COOKIE}`)
   await run('auto')
   await waitFor(() => user.duolingoAuto?.active, 'auto aktif')
   await run('batal')
   assert.match(allText(sent), /Membatalkan auto learn/)
   releaseAi()
   await waitFor(() => /Auto learn dibatalkan/.test(allText(sent)), 'auto dibatalkan')
   assert.equal(submits, 0)
   assert.equal(user.limit, 5)
   assert.equal(user.duolingoAuto, undefined)
})

test('plugin learn/auto: default lesson terbaru, practice eksplisit berlabel pengulangan', async () => {
   const { sent, run, capture } = learnHarness()
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('learn')
   assert.match(allText(sent), /Lesson path terbaru/)
   assert.doesNotMatch(allText(sent), /latihan pengulangan/)
   await run('batal')
   sent.length = 0
   await run('learn practice')
   assert.match(allText(sent), /latihan pengulangan dari server/)
   assert.match(allText(sent), /bukan lesson path terbaru/)
   assert.equal(capture.pathStart.length, 1) // practice tidak mengambil node
   await run('batal')
   sent.length = 0
   await run('help')
   assert.match(allText(sent), /duolingo auto \[1-3\]/)
   assert.match(allText(sent), /learn practice/)
   assert.match(allText(sent), /node aktif path/)
})

test('plugin auto: delay antar soal + listening dilewati, sesi tetap submit', async () => {
   const session = () => ({
      id: 'sesi-listen',
      challenges: [
         {
            type: 'select', prompt: "Alin dito ang 'the weather'?",
            choices: [{ text: 'the weather' }, { text: 'the city' }],
            correctIndex: 0
         },
         { // dengarkan tanpa transkrip/jawaban payload: skip, jangan berhenti
            type: 'listen', prompt: 'Pakinggan',
            tts: 'https://d1vq87e9lcf771.cloudfront.net/audio.mp3'
         },
         {
            type: 'translate', prompt: 'Ang panahon ay maganda.',
            correctSolutions: ['The weather is nice.'],
            choices: [{ text: 'The' }, { text: 'weather' }, { text: 'is' }, { text: 'nice' }]
         }
      ]
   })
   const submits = []
   const { sent, run, user, delays, aiCalls } = autoHarness({
      api: {
         startDuolingoSession: async () => session(),
         submitDuolingoSession: async (cookie, raw, { answers }) => {
            submits.push(answers)
            return { xpGained: 7 }
         }
      }
   })
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('auto')
   await waitFor(() => /Auto learn selesai/.test(allText(sent)), 'auto listening selesai')
   assert.equal(delays.length, 3) // delay sebelum tiap soal dijawab/dilewati
   assert.match(allText(sent), /Sedang berpikir/)
   assert.equal(aiCalls.length, 0) // listening tidak ditanyakan ke AI teks
   assert.equal(submits.length, 1)
   assert.equal(submits[0][1].skipped, true)
   assert.equal(submits[0][1].listeningSkipped, true)
   assert.equal(submits[0][1].answerText, '')
   assert.equal(submits[0][2].answerText, 'The weather is nice.')
   assert.match(allText(sent), /dilewati \(tidak bisa mendengar sekarang\)/)
   assert.match(allText(sent), /Soal dengarkan dilewati \(tidak bisa mendengar sekarang\): 1/)
   assert.match(allText(sent), /Total XP dari server: \+7/)
   assert.equal(user.limit, 4)
})

test('plugin auto: semua soal listening tetap submit + laporan jujur', async () => {
   const submits = []
   const { sent, run } = autoHarness({
      api: {
         startDuolingoSession: async () => ({
            id: 'sesi-listen-semua',
            challenges: [
               { type: 'listen', tts: 'https://d1vq87e9lcf771.cloudfront.net/a.mp3' },
               {
                  type: 'selectTranscription',
                  tts: 'https://d1vq87e9lcf771.cloudfront.net/b.mp3',
                  choices: [{ text: 'the weather' }, { text: 'the city' }]
               }
            ]
         }),
         submitDuolingoSession: async (cookie, raw, { answers }) => {
            submits.push(answers)
            return { xpGained: 0 }
         }
      },
      aiReply: () => '1', // selectTranscription tidak bisa skip: jawab asalan
   })
   await run(`login ${COOKIE}`)
   await run('auto')
   await waitFor(() => /Auto learn selesai/.test(allText(sent)), 'auto semua listening selesai')
   assert.equal(submits.length, 1)
   // listen (tanpa payload) di-skip; selectTranscription (pilihan ada) jawab asalan via AI
   assert.equal(submits[0][0].skipped, true)
   assert.equal(submits[0][0].listeningSkipped, true)
   assert.equal(submits[0][0].answerText, '')
   assert.equal(submits[0][1].skipped, false)
   assert.equal(submits[0][1].answerText, 'the weather')
   assert.match(allText(sent), /Sesi selesai disubmit: 1\/1/)
   assert.match(allText(sent), /Soal dengarkan dilewati \(tidak bisa mendengar sekarang\): 1/)
})

test('plugin auto: batal saat delay tidak submit + refund', async () => {
   let releaseDelay
   const gate = new Promise(resolve => { releaseDelay = resolve })
   let submits = 0
   const { sent, run, user } = autoHarness({
      sleep: async () => { await gate },
      api: {
         submitDuolingoSession: async () => { submits += 1; return { xpGained: 10 } }
      }
   })
   await run(`login ${COOKIE}`)
   await run('auto')
   await waitFor(() => /Sedang berpikir/.test(allText(sent)), 'auto sedang delay')
   await run('batal')
   assert.match(allText(sent), /Membatalkan auto learn/)
   releaseDelay()
   await waitFor(() => /Auto learn dibatalkan/.test(allText(sent)), 'auto batal saat delay')
   assert.equal(submits, 0)
   assert.equal(user.limit, 5)
   assert.equal(user.duolingoAuto, undefined)
})

// ---- Lesson path terbaru: node aktif pathSectioned ----
const pathFixture = (levelOverrides = {}) => ({
   totalXp: 113822,
   currentCourse: {
      pathSectioned: Array.from({ length: 9 }, (_, section) => ({
         index: section,
         units: [{
            teachingObjective: 'Paggamit ng panahong pangkasalukuyan',
            levels: section === 0 ? [
               { id: 'selesai-1', state: 'completed', type: 'skill' },
               {
                  id: 'level-aktif-1', state: 'active', type: 'skill',
                  subtype: 'regular', debugName: 'Languages, Level 0',
                  finishedSessions: 3, totalSessions: 5,
                  hasLevelReview: true,
                  pathLevelMetadata: {
                     skillId: 'skill-1',
                     pathLevelClientData: { skillIds: ['skill-1'] }
                  },
                  ...levelOverrides
               },
               { id: 'terkunci-1', state: 'locked', type: 'story' }
            ] : []
         }]
      }))
   }
})

test('path node: parse pathSectioned, satu node aktif, label sesi/unit', async () => {
   const { totalXp, node } = normalizeDuolingoActivePathNode(pathFixture())
   assert.equal(totalXp, 113822)
   assert.equal(node.id, 'level-aktif-1')
   assert.equal(node.type, 'skill')
   assert.equal(node.finishedSessions, 3)
   assert.equal(node.skillId, 'skill-1')
   // levelIndex = indeks level aktif dalam unit (duobot enumerate),
   // bukan 'Level 0' dari debugName: node aktif fixture indeks 1.
   assert.equal(node.levelIndex, 1)
   assert.equal(node.levelPosition, 1)
   assert.equal(formatDuolingoPathNodeLabel(node),
      'Languages, Level 0 • sesi 4/5 • Unit 1')
   assert.equal(duolingoPathNodeSupported(node), true)
   assert.equal(normalizeDuolingoActivePathNode({}).node, null)

   const capture = []
   const fetchImpl = async (url, init) => {
      capture.push({ url: String(url), init })
      return new Response(JSON.stringify(pathFixture()),
         { status: 200, headers: { 'content-type': 'application/json' } })
   }
   const active = await getDuolingoActivePathNode(COOKIE, { fetchImpl })
   assert.equal(active.node.id, 'level-aktif-1')
   assert.match(capture[0].url, /fields=totalXp,currentCourse\{id,learningLanguage,fromLanguage,title,pathSectioned/)
   assert.match(capture[0].init.headers.get('cookie'), /jwt_token=/)
})

test('path node: respons >2MiB terparse (cap khusus 16MiB), request lain tetap 2MiB', async () => {
   // Kursus besar: ribuan level terkunci membuat pathSectioned
   // melewati cap umum 2 MiB (error live 2026-12-28).
   const bigPath = paddingBytes => {
      const fixture = pathFixture()
      fixture.currentCourse.pathSectioned[8].units[0].levels =
         Array.from({ length: Math.ceil(paddingBytes / 1024) }, (_, i) => ({
            id: `terkunci-besar-${i}`, state: 'locked', type: 'skill',
            debugName: 'x'.repeat(1024)
         }))
      return JSON.stringify(fixture)
   }
   const body = bigPath(3 * 1024 * 1024)
   assert.ok(Buffer.byteLength(body) > 2 * 1024 * 1024)
   assert.ok(Buffer.byteLength(body) < 16 * 1024 * 1024)
   const capture = []
   const active = await getDuolingoActivePathNode(COOKIE, {
      fetchImpl: async (url, init) => {
         capture.push(String(url))
         return new Response(body,
            { status: 200, headers: { 'content-type': 'application/json' } })
      }
   })
   assert.equal(active.node.id, 'level-aktif-1')
   // Fields seminimal mungkin: tanpa index/teachingObjective,
   // pathLevelMetadata tetap utuh untuk pathLevelSpecifics submit.
   assert.match(capture[0],
      /fields=totalXp,currentCourse\{id,learningLanguage,fromLanguage,title,pathSectioned\{units\{levels\{id,state,finishedSessions,totalSessions,absoluteNodeIndex,debugName,type,subtype,hasLevelReview,pathLevelMetadata,pathLevelClientData\}\}\}\}/)
   assert.doesNotMatch(capture[0], /teachingObjective|pathSectioned\{index/)
   // Hanya node aktif yang disimpan, bukan seluruh path.
   assert.ok(JSON.stringify(active.node).length < 2048)
   assert.doesNotMatch(JSON.stringify(active.node), /terkunci-besar/)

   // Di atas cap khusus pun tetap gagal tertutup + menyebut ukuran.
   await assert.rejects(
      getDuolingoActivePathNode(COOKIE, {
         fetchImpl: async () => new Response(bigPath(17 * 1024 * 1024),
            { status: 200, headers: { 'content-type': 'application/json' } })
      }),
      /terlalu besar.*melebihi batas 16 MiB/)

   // Request lain (profil) tidak ikut naik: tetap cap 2 MiB.
   const verified = await verifyDuolingoCookie(COOKIE, {
      fetchImpl: async () => new Response(
         JSON.stringify({ username: 'x'.repeat(3 * 1024 * 1024) }),
         { status: 200, headers: { 'content-type': 'application/json' } })
   })
   assert.equal(verified.valid, false)
   assert.match(verified.reason, /terlalu besar.*melebihi batas 2 MiB/)
})

test('path session: body LESSON/LEVEL_REVIEW/LEXEME/UNIT_REVIEW, node lain null', () => {
   const course = { fromLanguage: 'tl', learningLanguage: 'en' }
   const { node } = normalizeDuolingoActivePathNode(pathFixture())
   const lesson = buildDuolingoPathSessionRequest(node, course)
   assert.equal(lesson.type, 'LESSON')
   assert.equal(lesson.skillId, 'skill-1')
   assert.equal(lesson.levelIndex, 1)
   assert.equal(lesson.levelSessionIndex, 3)
   assert.equal(lesson.forceChallengeTypes, false)
   assert.equal(lesson.isHarderPractice, false)
   assert.equal(lesson.isFirstLesson, false)
   assert.equal(lesson.isV2, true)
   assert.equal(lesson.smartTipsVersion, 2)
   assert.ok(lesson.challengeTypes.includes('match'))
   // Payload persis duobot: tanpa pathLevel* di POST, flag lengkap.
   assert.equal(lesson.pathLevelId, undefined)
   assert.equal(lesson.pathLevelSpecifics, undefined)
   assert.equal(lesson.zhTw, false)
   assert.equal(lesson.isResurrectedShorterLesson, false)
   assert.equal(lesson.challengeTypes.length, 50)
   assert.ok(!lesson.challengeTypes.includes('typeComplete'))
   assert.ok(lesson.challengeTypes.includes('speak'))
   // Node lama tersimpan: levelPosition menang atas levelIndex lama.
   assert.equal(buildDuolingoPathSessionRequest(
      { ...node, levelIndex: 0 }, course).levelIndex, 1)

   const last = { ...node, finishedSessions: 4 }
   const review = buildDuolingoPathSessionRequest(last, course)
   assert.equal(review.type, 'LEVEL_REVIEW')
   assert.deepEqual(review.generatorIdentifiersOfRecentMistakes, [])

   const practice = buildDuolingoPathSessionRequest(
      { ...node, type: 'practice' }, course)
   assert.equal(practice.type, 'LEXEME_PRACTICE')
   assert.deepEqual(practice.skillIds, ['skill-1'])
   assert.equal(practice.lexemePracticeType, 'practice_level')

   const unitReview = buildDuolingoPathSessionRequest(
      { ...node, type: 'unit_review' }, course)
   assert.equal(unitReview.type, 'UNIT_REVIEW')
   assert.deepEqual(unitReview.skillIds, ['skill-1'])

   for (const type of ['story', 'chest', 'duo_radio', 'checkpoint'])
      assert.equal(buildDuolingoPathSessionRequest({ ...node, type }, course), null)
})

test('path session: android persis duobot dulu, varian 400, error body tampil', async () => {
   const { node } = normalizeDuolingoActivePathNode(pathFixture())
   const capture = []
   const fetchImpl = async (url, init) => {
      capture.push({ url: String(url), init })
      if (capture.length === 1)
         return new Response(JSON.stringify({ error: 'bad skillId' }),
            { status: 400, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify(sessionFixture()),
         { status: 200, headers: { 'content-type': 'application/json' } })
   }
   const started = await startDuolingoPathSession(COOKIE, node,
      { fromLanguage: 'tl', learningLanguage: 'en' }, { fetchImpl })
   assert.equal(started.host, 'www')
   assert.equal(started.requestType, 'LESSON')
   // Percobaan 1: android + fields duobot + header Duodroid/trace/Bearer, tanpa cookie.
   assert.match(capture[0].url,
      /^https:\/\/android-api-cf\.duolingo\.com\/2017-06-30\/sessions\?fields=askPriorProficiency,beginner,/)
   assert.match(capture[0].url, /adaptiveInterleavedChallenges\{challenges,speakOrListenReplacementIndices\}/)
   assert.match(capture[0].init.headers.get('user-agent'), /^Duodroid\/5\.84\.3/)
   assert.equal(capture[0].init.headers.get('x-amzn-trace-id'), 'User=123456')
   assert.match(capture[0].init.headers.get('authorization'), /^Bearer /)
   assert.equal(capture[0].init.headers.get('cookie'), null)
   const body = JSON.parse(capture[0].init.body)
   assert.equal(body.type, 'LESSON')
   assert.equal(body.levelIndex, 1)
   assert.equal(body.pathLevelId, undefined)
   // Percobaan 2: www cookie, payload sama.
   assert.match(capture[1].url, /^https:\/\/www\.duolingo\.com\/2017-06-30\/sessions\?fields=/)
   assert.match(capture[1].init.headers.get('cookie'), /jwt_token=/)

   // Semua varian 400: 8 percobaan (duobot, minimal, web,
   // pathLevel, practice polos), snippet tampil.
   let calls = 0
   const allBad = async () => {
      calls += 1
      return new Response(JSON.stringify({
         error: 'invalid levelIndex jwt_token=rahasia123'
      }), { status: 400, headers: { 'content-type': 'application/json' } })
   }
   await assert.rejects(
      startDuolingoPathSession(COOKIE, node,
         { fromLanguage: 'tl', learningLanguage: 'en' }, { fetchImpl: allBad }),
      error => /android-api-cf\.duolingo\.com HTTP 400/.test(error.message) &&
         /www\.duolingo\.com HTTP 400/.test(error.message) &&
         /invalid levelIndex/.test(error.message) &&
         !/rahasia123/.test(error.message))
   assert.equal(calls, 8)

   // Bukan 400 (mis. 403 sesi): langsung berhenti, tidak coba varian.
   let forbidden = 0
   await assert.rejects(
      startDuolingoPathSession(COOKIE, node,
         { fromLanguage: 'tl', learningLanguage: 'en' },
         { fetchImpl: async () => { forbidden += 1; return new Response('{}', { status: 403 }) } }),
      /HTTP 403/)
   assert.equal(forbidden, 1)
})

test('path node practice live: anchorSkillId + skillIds clientData, varian 400', async () => {
   // Bentuk live 2026-12-29: Personalised Practice 'Course
   // Practice 43', metadata tanpa skillId, practiceType null.
   const skillIds = Array.from({ length: 7 }, (_, i) => `skill-practice-${i + 1}`)
   const fixture = pathFixture({
      type: 'practice', subtype: 'practice',
      debugName: 'Course Practice 43',
      finishedSessions: 1, totalSessions: 3,
      pathLevelMetadata: {
         anchorSkillId: 'skill-anchor', indexSinceAnchorSkill: 0,
         treeId: 'tree-1', nodeState: 'active', anchorLessonNumber: null
      },
      pathLevelClientData: {
         skillIds, spacedRepetitionSkillIds: skillIds,
         numPriorSRSInUnit: 2, practiceType: null
      }
   })
   const { node } = normalizeDuolingoActivePathNode(fixture)
   assert.equal(node.anchorSkillId, 'skill-anchor')
   assert.deepEqual(node.skillIds, skillIds)
   assert.equal(node.practiceType, null)
   const course = { fromLanguage: 'tl', learningLanguage: 'en' }
   const body = buildDuolingoPathSessionRequest(node, course)
   assert.equal(body.type, 'LEXEME_PRACTICE')
   assert.deepEqual(body.skillIds, skillIds)
   assert.equal(body.levelSessionIndex, 1)
   assert.equal(body.lexemePracticeType, 'practice_level')
   assert.equal(body.pathLevelId, undefined)
   const globalBody = buildDuolingoPathSessionRequest(node, course,
      { variant: 'global-practice' })
   assert.equal(globalBody.type, 'GLOBAL_PRACTICE')
   assert.deepEqual(globalBody.skillIds, skillIds)
   const anchorBody = buildDuolingoPathSessionRequest(node, course,
      { variant: 'anchor-lesson' })
   assert.equal(anchorBody.type, 'LESSON')
   assert.equal(anchorBody.skillId, 'skill-anchor')
   assert.equal(anchorBody.levelIndex, node.levelPosition)

   // LEXEME 400 di semua varian awal -> GLOBAL_PRACTICE skillIds
   // diterima; urutan tipe percobaan tercatat.
   const types = []
   const started = await startDuolingoPathSession(COOKIE, node, course, {
      fetchImpl: async (url, init) => {
         const sent = JSON.parse(init.body)
         types.push(sent.type)
         if (sent.type !== 'GLOBAL_PRACTICE')
            return new Response(JSON.stringify({ error: 'bad practice' }),
               { status: 400, headers: { 'content-type': 'application/json' } })
         return new Response(JSON.stringify(sessionFixture()),
            { status: 200, headers: { 'content-type': 'application/json' } })
      }
   })
   assert.equal(started.requestType, 'GLOBAL_PRACTICE')
   assert.deepEqual(types, ['LEXEME_PRACTICE', 'LEXEME_PRACTICE',
      'LEXEME_PRACTICE', 'LEXEME_PRACTICE', 'GLOBAL_PRACTICE'])

   // Semua 400: 9 percobaan (termasuk GLOBAL_PRACTICE polos terakhir).
   let calls = 0
   await assert.rejects(
      startDuolingoPathSession(COOKIE, node, course, {
         fetchImpl: async () => {
            calls += 1
            return new Response(JSON.stringify({ error: 'practice ditolak' }),
               { status: 400, headers: { 'content-type': 'application/json' } })
         }
      }),
      error => /LEXEME_PRACTICE android-api-cf/.test(error.message) &&
         /GLOBAL_PRACTICE www/.test(error.message) &&
         /LESSON android-api-cf/.test(error.message) &&
         /practice ditolak/.test(error.message))
   assert.equal(calls, 9)
})

test('path course pair dari currentCourse (en/id) + fallback practice polos', async () => {
   const fixture = pathFixture({ type: 'practice', subtype: 'practice',
      debugName: 'Course Practice 43', finishedSessions: 2, totalSessions: 3,
      pathLevelMetadata: { anchorSkillId: 'skill-anchor' },
      pathLevelClientData: { skillIds: ['s1'], practiceType: null } })
   fixture.currentCourse.learningLanguage = 'en'
   fixture.currentCourse.fromLanguage = 'id'
   const { node, course } = normalizeDuolingoActivePathNode(fixture)
   assert.deepEqual(course, { learningLanguage: 'en', fromLanguage: 'id', title: null })
   const bodies = []
   const started = await startDuolingoPathSession(COOKIE, node, course, {
      fetchImpl: async (url, init) => {
         const sent = JSON.parse(init.body); bodies.push({ url: String(url), sent })
         // Semua varian path 400; hanya practice polos (tanpa
         // skillIds, tanpa fields query) diterima.
         if (sent.skillIds || String(url).includes('fields='))
            return new Response('', { status: 400 })
         return new Response(JSON.stringify(sessionFixture()),
            { status: 200, headers: { 'content-type': 'application/json' } })
      }
   })
   assert.equal(started.fallbackPractice, true)
   assert.equal(started.requestType, 'GLOBAL_PRACTICE')
   const last = bodies.at(-1)
   assert.equal(last.sent.fromLanguage, 'id')
   assert.equal(last.sent.learningLanguage, 'en')
   assert.equal(last.sent.skillIds, undefined)
   assert.doesNotMatch(last.url, /fields=/)
   assert.ok(bodies.slice(0, -1).every(b => b.sent.fromLanguage === 'id'))
})

test('path skill Level 1: crownLevelIndex + skillId clientData diterima, ID angka utuh', async () => {
   // Live 2026-12-30: 'Languages, Level 1' sesi 4/5 Unit 8 semua
   // varian lama 400 -> jatuh latihan pengulangan. Posisi level
   // dalam unit (6) != crownLevelIndex (1); skillId metadata
   // angka, skillId clientData string.
   const fixture = pathFixture({
      debugName: 'Languages, Level 1', absoluteNodeIndex: 42,
      pathLevelMetadata: { skillId: 123, crownLevelIndex: 1,
         nodeState: 'active', lessonNumber: 4 },
      pathLevelClientData: { skillId: 'skill-client-1', crownLevelIndex: 1 }
   })
   fixture.currentCourse.pathSectioned[0].units[0].levels.unshift(
      ...Array.from({ length: 5 }, (_, i) =>
         ({ id: `selesai-x${i}`, state: 'completed', type: 'skill' })))
   const { node } = normalizeDuolingoActivePathNode(fixture)
   assert.equal(node.levelPosition, 6)
   assert.equal(node.crownLevelIndex, 1)
   assert.equal(node.skillId, 123)
   assert.equal(node.clientSkillId, 'skill-client-1')
   assert.equal(node.absoluteNodeIndex, 42)
   const bodies = []
   const started = await startDuolingoPathSession(COOKIE, node,
      { fromLanguage: 'id', learningLanguage: 'en' }, {
         fetchImpl: async (url, init) => {
            const sent = JSON.parse(init.body); bodies.push(sent)
            // Server hanya menerima bentuk crown/clientData.
            if (!(sent.levelIndex === 1 && sent.skillId === 'skill-client-1'))
               return new Response(JSON.stringify({ error: 'invalid level' }),
                  { status: 400, headers: { 'content-type': 'application/json' } })
            return new Response(JSON.stringify(sessionFixture()),
               { status: 200, headers: { 'content-type': 'application/json' } })
         }
      })
   assert.equal(started.fallbackPractice, false)
   assert.equal(started.requestType, 'LESSON')
   assert.deepEqual(bodies.map(b => [b.levelIndex, b.skillId]),
      [[6, 123], [6, 123], [1, 'skill-client-1']])
   assert.equal(bodies.at(-1).levelSessionIndex, 3)
   assert.equal(started.attempts.length, 2)
   assert.match(started.attempts[0], /LESSON android-api-cf.*HTTP 400.*invalid level/)

   // ID angka node practice tidak di-string-kan / hilang.
   const practice = normalizeDuolingoActivePathNode(pathFixture({
      type: 'practice',
      pathLevelMetadata: { anchorSkillId: 7 },
      pathLevelClientData: { skillIds: [7, 8], practiceType: null }
   })).node
   assert.equal(practice.anchorSkillId, 7)
   assert.deepEqual(practice.skillIds, [7, 8])

   // Fallback practice polos membawa diagnostik percobaan.
   let plainBody = null
   const fell = await startDuolingoPathSession(COOKIE, node,
      { fromLanguage: 'id', learningLanguage: 'en' }, {
         fetchImpl: async (url, init) => {
            const sent = JSON.parse(init.body); plainBody = sent
            if (sent.type !== 'GLOBAL_PRACTICE' || sent.skillIds)
               return new Response(JSON.stringify({ error: 'nope jwt_token=rahasia' }),
                  { status: 400, headers: { 'content-type': 'application/json' } })
            return new Response(JSON.stringify(sessionFixture()),
               { status: 200, headers: { 'content-type': 'application/json' } })
         }
      })
   assert.equal(fell.fallbackPractice, true)
   assert.ok(fell.attempts.length >= 7)
   assert.match(fell.attempts.join(';'), /LESSON www\.duolingo\.com HTTP 400/)
   assert.doesNotMatch(fell.attempts.join(';'), /rahasia/)
   assert.equal(plainBody.enableBonusPoints, true)
})

test('submit lesson: marking duobot + pathLevel, fallback batch android', async () => {
   const { node } = normalizeDuolingoActivePathNode(pathFixture())
   const session = { ...sessionFixture(), progressUpdates: [{ x: 1 }] }
   const capture = []
   const fetchImpl = async (url, init) => {
      capture.push({ url: String(url), init })
      if (String(url).startsWith('https://www.duolingo.com'))
         return new Response('{}', { status: 400 })
      return new Response(JSON.stringify({
         responses: [{ body: JSON.stringify({ xpGain: 15, heartsLeft: 5 }) }]
      }), { status: 200, headers: { 'content-type': 'application/json' } })
   }
   const result = await submitDuolingoSession(COOKIE, session, {
      answers: [
         { correct: true, answerText: 'the weather' },
         { correct: false, answerText: 'salah' }
      ],
      startedAt: 1700000000000, endedAt: 1700000120000,
      pathNode: node, random: () => 0.5
   }, { fetchImpl })
   assert.equal(result.xpGained, 15)
   assert.equal(result.host, 'android')
   assert.equal(capture[0].init.method, 'PUT')
   const putBody = JSON.parse(capture[0].init.body)
   assert.equal(putBody.progressUpdates, undefined)
   assert.equal(putBody.pathLevelId, 'level-aktif-1')
   assert.deepEqual(putBody.pathLevelSpecifics, node.pathLevelMetadata)
   assert.equal(putBody.enableBonusPoints, true)
   assert.equal(putBody.failed, false)
   assert.equal(putBody.shouldLearnThings, true)
   assert.equal(putBody.startTime, 1700000000)
   assert.equal(putBody.endTime, 1700000120)
   assert.equal(putBody.challenges[0].correct, true)
   assert.equal(putBody.challenges[0].guess, 'the weather')
   assert.equal(putBody.challenges[1].correct, false) // salah tetap salah
   assert.equal(putBody.challenges[1].guess, 'salah')
   for (const challenge of putBody.challenges) {
      assert.ok(challenge.timeTaken >= 800 && challenge.timeTaken <= 1500)
      assert.equal(challenge.numHintsTapped, 0)
      assert.deepEqual(challenge.highlights, [])
   }
   assert.equal(capture[1].url,
      'https://android-api-cf.duolingo.com/2017-06-30/batch')
   assert.match(capture[1].init.headers.get('authorization'), /^Bearer /)
   assert.equal(capture[1].init.headers.get('cookie'), null)
   const batchBody = JSON.parse(capture[1].init.body)
   assert.equal(batchBody.requests[0].method, 'PUT')
   assert.equal(batchBody.requests[0].url,
      '/2017-06-30/sessions/sesi-123?fields=trackingProperties')
   assert.equal(batchBody.requests[0].body.pathLevelId, 'level-aktif-1')
})

test('plugin learn: node story diarahkan ke aplikasi + tawaran practice, refund', async () => {
   const { sent, run, user, capture } = learnHarness({
      api: {
         getDuolingoActivePathNode: async () => ({
            totalXp: 113822,
            node: activeNodeFixture({ type: 'story', debugName: 'Cerita' })
         })
      }
   })
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('learn')
   assert.match(allText(sent), /tidak bisa dikerjakan lewat bot/)
   assert.match(allText(sent), /aplikasi Duolingo/)
   assert.match(allText(sent), /learn practice/)
   assert.equal(capture.pathStart.length, 0) // tidak menembak LESSON
   assert.equal(user.limit, 5) // refund
   await run('learn practice')
   assert.match(allText(sent), /latihan pengulangan/)
})

test('plugin auto practice: eksplisit pengulangan, tanpa node path', async () => {
   const { sent, run, capture } = autoHarness()
   await run(`login ${COOKIE}`)
   sent.length = 0
   await run('auto practice')
   await waitFor(() => /Auto learn selesai/.test(allText(sent)), 'auto practice selesai')
   assert.equal(capture.pathStart.length, 0)
   assert.equal(capture.nodeCalls, 0)
   assert.match(allText(sent), /latihan pengulangan/)
   assert.equal(capture.submit[0].pathNode, null)
})
