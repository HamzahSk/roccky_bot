import assert from 'node:assert/strict'
import test from 'node:test'
import {
   busuuMe, busuuNextLesson, busuuSubmitExercise, busuuSubmitFinished,
   normalizeBusuuExercise, normalizeBusuuAnswer, busuuHtmlToWhatsApp, BusuuError
} from '../lib/scrapers/busuu.js'
import {
   setBusuuSession, getBusuuSession, clearBusuuSession, validateBusuuCookie
} from '../lib/busuu-session.js'
import { createBusuuPlugin, parseBusuuCookieInput } from '../plugins/explore/busuu.js'

const json = (body, status = 200) => new Response(
   body === null ? null : JSON.stringify(body),
   { status, headers: { 'content-type': 'application/json' } }
)

// MP4 minimal valid: ftyp + moov (codec) + mdat, ukuran box konsisten.
const mp4Buffer = (codec = 'avc1') => {
   const box = (type, payload) => {
      const header = Buffer.alloc(8)
      header.writeUInt32BE(8 + payload.length)
      header.write(type, 4, 'ascii')
      return Buffer.concat([header, payload])
   }
   return Buffer.concat([
      box('ftyp', Buffer.from('M4V \x00\x00\x00\x00M4V mp42')),
      box('moov', Buffer.from(`....${codec}....mp4a....`)),
      box('mdat', Buffer.alloc(64, 1))
   ])
}

test('sesi Busuu terenkripsi, terikat sender, cookie koma diterima', () => {
   const secret = 's'.repeat(40)
   const user = {}
   setBusuuSession(user, '6281@s.whatsapp.net', 'a=1; b=abc,def; c=x%3D%3D', secret)
   assert.equal(getBusuuSession(user, '6281@s.whatsapp.net', secret), 'a=1; b=abc,def; c=x%3D%3D')
   assert.throws(() => getBusuuSession(user, '6282@s.whatsapp.net', secret), /tidak dapat dibaca/)
   assert.ok(!JSON.stringify(user).includes('abc,def'))
   assert.equal(clearBusuuSession(user), true)
   assert.equal(getBusuuSession(user, '6281@s.whatsapp.net', secret), null)
   assert.throws(() => validateBusuuCookie('a=1\r\nInjected: x'), /tidak valid/)
})

test('parse cookie JSON Cookie-Editor hanya domain busuu', () => {
   const header = parseBusuuCookieInput(JSON.stringify([
      { name: 'a', value: '1', domain: '.busuu.com' },
      { name: 'b', value: '2', domain: '.example.com' }
   ]))
   assert.equal(header, 'a=1')
})

test('busuuMe menolak sesi kedaluwarsa tanpa membocorkan cookie', async () => {
   await assert.rejects(
      () => busuuMe('session=rahasia', { fetchImpl: async () => json({ error: 'x' }, 401) }),
      error => error instanceof BusuuError && error.code === 'SESSION_EXPIRED' && !error.message.includes('rahasia')
   )
})

const componentBody = {
   id: 'unit_1', type: 'grammar', points: 5,
   content: { title: 'str_unit' },
   translation_map: {
      str_unit: { id: { value: 'Unit Satu' } },
      str_phrase: { id: { value: "the [k]doctor's[/k]" } },
      str_a: { id: { value: "the doctor's" } },
      str_b: { id: { value: "the dentist's" } }
   },
   entity_map: {
      entity_a: { phrase: 'str_a' },
      entity_b: { phrase: 'str_b' }
   },
   structure: [{
      id: 'activity_1', type: 'mixed',
      structure: [
         { id: 'ex_1', type: 'tip', content: { tip: 'str_unit' } },
         {
            id: 'ex_2', type: '26a_img',
            content: { sentence: { phrase: 'str_phrase' }, options: ['entity_a', 'entity_b'], solution: 'entity_a' }
         },
         { id: 'ex_3', type: '23i', content: { sentence: { phrase: 'str_a' }, answer: false } },
         { id: 'ex_4', type: 'fill-gap-typing', content: { sentence: { phrase: "parents[k]'[/k] attic" } } },
         { id: 'ex_5', type: 'listenRepeat', content: {} }
      ]
   }]
}

test('normalisasi exercise: info, pilihan, benar/salah, typing, unsupported', () => {
   const exercises = componentBody.structure[0].structure
      .map(exercise => normalizeBusuuExercise(exercise, componentBody, 'id'))
   assert.equal(exercises[0].kind, 'info')
   assert.equal(exercises[1].kind, 'choice')
   assert.equal(exercises[1].correctIndex, 0)
   assert.equal(exercises[2].kind, 'choice')
   assert.equal(exercises[2].correctText, 'Salah')
   assert.equal(exercises[3].kind, 'typing')
   assert.equal(exercises[3].correctText, "'")
   assert.equal(exercises[4].kind, 'unsupported')
   assert.equal(normalizeBusuuAnswer("  The Doctor’s. "), "the doctor's")
})

test('lesson berikutnya melewati unit speaking di level aktif', async () => {
   const pack = {
      data: {
         course_pack: {
            id: 'course_pack_en_complete', title: 'str_unit',
            structure: [
               {
                  id: 'level_a1', level: 'a1',
                  structure: [{ id: 'objective_a1', content: { title: 'str_unit' }, structure: [{ id: 'unit_a1', type: 'grammar' }] }]
               },
               {
                  id: 'level_a2', level: 'a2',
                  structure: [
                     { id: 'objective_done', content: { title: 'str_unit' }, structure: [{ id: 'unit_done', type: 'grammar' }] },
                     { id: 'objective_speak', content: { title: 'str_unit' }, structure: [{ id: 'unit_speak', type: 'speaking' }] },
                     { id: 'objective_next', content: { title: 'str_unit' }, structure: [{ id: 'unit_1', type: 'grammar' }] }
                  ]
               }
            ]
         },
         translation_map: componentBody.translation_map
      }
   }
   const fetchImpl = async url => {
      const path = new URL(url).pathname
      if (path.startsWith('/api/course-pack/')) return json(pack)
      if (path.startsWith('/api/v2/progress/'))
         return json({ progress: { en: { objective_done: { status: 1 }, unit_done: { status: 1 } } } })
      if (path.startsWith('/api/v2/component/')) return json(componentBody)
      return json({}, 404)
   }
   const me = { uid: 1, interfaceLanguage: 'id' }
   const lesson = await busuuNextLesson('a=1', me, { language: 'en', fetchImpl })
   assert.equal(lesson.objectiveId, 'objective_next')
   assert.equal(lesson.packLevelId, 'level_a2')
   assert.equal(lesson.exerciseCount, 5)
})

test('submit exercise + finished sesuai payload probe', async () => {
   const calls = []
   const fetchImpl = async (url, options) => {
      calls.push({ path: new URL(url).pathname, body: JSON.parse(options.body) })
      return json(new URL(url).pathname === '/progress' ? null : { status: 'success' },
         new URL(url).pathname === '/progress' ? 204 : 200)
   }
   const me = { uid: 123, interfaceLanguage: 'id' }
   await busuuSubmitExercise('a=1', {
      me, userUuid: 'uuid-36', language: 'en', courseId: 'course_pack_en_complete',
      packLevelId: 'level_a2', objectiveId: 'objective_1', activityId: 'activity_1',
      exercise: { id: 'ex_2', type: '26a_img' }, order: 2, sessionId: 'session-uuid',
      passed: false, inputText: "the dentist's", fetchImpl
   })
   assert.deepEqual(calls.map(call => call.path), ['/progress', '/progress', '/v3/progress'])
   assert.equal(calls[0].body.events[0].verb, 'viewed')
   assert.equal(calls[1].body.events[0].score, -1)
   assert.equal(calls[1].body.events[0].params.input_text, "the dentist's")
   assert.equal(calls[2].body.events[0].learning_item_details.passed, false)
   assert.match(calls[2].body.events[0].transaction_id, /^[0-9a-f]{32}$/)

   calls.length = 0
   await busuuSubmitFinished('a=1', {
      me, language: 'en', objectiveId: 'objective_1', unitId: 'unit_1', unitType: 'grammar',
      activityId: 'activity_1', totalAttempts: 3, successfulAttempts: 2, fetchImpl
   })
   assert.deepEqual(calls.map(call => call.body.events[0].class), ['objective', 'unit', 'activity'])
   assert.ok(calls.every(call => call.body.events[0].verb === 'finished'))
})

test('alur learn plugin: login, jawab tombol + ketik, submit, selesai', async () => {
   globalThis.sessionSecret = 's'.repeat(40)
   const submitted = []
   let finished = null
   const lesson = {
      language: 'en', courseId: 'course_pack_en_complete', level: 'a2',
      packLevelId: 'level_a2', objectiveId: 'objective_1', objectiveTitle: 'Places',
      unitId: 'unit_1', unitType: 'grammar', points: 5, exerciseCount: 3,
      activities: [{
         id: 'activity_1', type: 'mixed',
         exercises: [
            { id: 'ex_1', type: 'tip', kind: 'info', prompt: 'Materi' },
            {
               id: 'ex_2', type: '26a_img', kind: 'choice', prompt: 'Pilih:',
               options: [{ text: "the doctor's" }, { text: "the dentist's" }],
               correctIndex: 0, correctText: "the doctor's"
            },
            { id: 'ex_3', type: '27a', kind: 'typing', prompt: 'Ketik:', correctText: "doctor's" }
         ]
      }]
   }
   const plugin = createBusuuPlugin({
      busuuMe: async () => ({ uid: 1, interfaceLanguage: 'id', learningDefault: 'en', exercisesDone: 24 }),
      busuuUserUuid: async () => 'uuid-36',
      busuuNextLesson: async () => lesson,
      busuuSubmitExercise: async (cookie, payload) => { submitted.push(payload); return { submitted: true } },
      busuuSubmitFinished: async (cookie, payload) => { finished = payload; return { submitted: true } },
      busuuProgress: async () => ({ completed: 750, entries: 750, completedLessons: { today: 1, totalUnique: 189 } }),
      busuuSessionId: () => 'session-uuid'
   })
   const user = {}
   const replies = []
   const buttons = []
   const makeMessage = () => ({
      chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', isGroup: false,
      reply: async text => { replies.push(text) },
      react: async () => {}
   })
   const sock = { sendButton: async (chat, payload) => { buttons.push(payload); replies.push(payload.text) } }
   const ctx = text => ({ sock, db: { requestWrite() {} }, user, isPrefix: '.', text })

   await plugin.commandHandler.run(makeMessage(), ctx('login a=1; b=2'))
   assert.ok(user.busuuSession)
   await plugin.commandHandler.run(makeMessage(), ctx('learn'))
   assert.ok(user.busuuLearn)
   assert.ok(buttons.at(-1).buttons.some(button => button.id === '.busuu jawab lanjut'))
   await plugin.commandHandler.run(makeMessage(), ctx('jawab lanjut'))
   await plugin.commandHandler.run(makeMessage(), ctx('jawab 2')) // salah, pilihan user
   assert.equal(submitted.at(-1).passed, false)
   assert.equal(submitted.at(-1).inputText, "the dentist's")
   // jawaban ketik lewat passive handler
   await plugin.passiveHandler.run(makeMessage(), { ...ctx(''), body: "doctor's" })
   assert.equal(submitted.at(-1).passed, true)
   assert.equal(finished.totalAttempts, 2)
   assert.equal(finished.successfulAttempts, 1)
   assert.equal(user.busuuLearn, undefined)
   assert.ok(replies.some(text => text.includes('Lesson selesai')))
   assert.ok(replies.some(text => text.includes('750/750')))
})


test('HTML materi Busuu jadi format WhatsApp', () => {
   assert.equal(
      busuuHtmlToWhatsApp('follow carefully!<br><br>To express <b>necessity</b>, use "<b>have to</b>" &amp; <i>must</i>.'),
      'follow carefully!\n\nTo express *necessity*, use "*have to*" & _must_.'
   )
   const tip = normalizeBusuuExercise(
      { id: 'ex_tip', type: 'tip', content: { text: 'str_html' } },
      { translation_map: { str_html: { id: { value: 'Satu<br><b>dua</b>' } } }, entity_map: {} },
      'id'
   )
   assert.equal(tip.prompt, 'Satu\n*dua*')
   assert.ok(!tip.prompt.includes('<'))
})

test('susun kata menampilkan token teracak, pilihan dari distractors, media entity', () => {
   const body = {
      translation_map: {
         str_sentence: { id: { value: 'Mix the ingredients carefully' }, en: { audio: 'https://cdn.busuu.com/audio/x.mp3' } },
         str_wrong: { id: { value: 'Mix the cake' } }
      },
      entity_map: {
         entity_sentence: {
            phrase: 'str_sentence',
            image_urls: { M: 'https://cdn.busuu.com/img/x.jpg' },
            video_urls: { mp4: { M: 'https://cdn.busuu.com/video/x.mp4' } }
         },
         entity_wrong: { phrase: 'str_wrong' }
      }
   }
   const arrange = normalizeBusuuExercise(
      { id: 'ex_24', type: '24', content: { sentence: 'entity_sentence' } }, body, 'id')
   assert.equal(arrange.kind, 'typing')
   assert.deepEqual([...arrange.tokens].sort(), ['Mix', 'carefully', 'ingredients', 'the'])
   assert.notEqual(arrange.tokens.join(' '), arrange.correctText)
   assert.ok(arrange.prompt.includes(arrange.tokens.join(' • ')))
   assert.deepEqual(arrange.media.map(item => item.type), ['video', 'audio'])

   const choice = normalizeBusuuExercise(
      { id: 'ex_26', type: '26a_img', content: { sentence: 'entity_sentence', distractors: ['entity_wrong'] } },
      body, 'id')
   assert.equal(choice.kind, 'choice')
   assert.equal(choice.options.length, 2)
   assert.equal(choice.options[choice.correctIndex].text, 'Mix the ingredients carefully')

   const incomplete = normalizeBusuuExercise(
      { id: 'ex_bad', type: '24', content: {} }, body, 'id')
   assert.equal(incomplete.kind, 'unsupported')
})

test('learn: penomoran tanpa lompat, audio jadi VN, video header tombol, media gagal tidak menggagalkan soal', async () => {
   globalThis.sessionSecret = 's'.repeat(40)
   const lesson = {
      language: 'en', courseId: 'course_pack_en_complete', level: 'a2',
      packLevelId: 'level_a2', objectiveId: 'objective_1', objectiveTitle: 'Baking a cake',
      unitId: 'unit_1', unitType: 'grammar', points: 5, exerciseCount: 4,
      activities: [{
         id: 'activity_1', type: 'mixed',
         exercises: [
            { id: 'ex_1', type: 'tip', kind: 'info', prompt: 'Materi', media: [{ type: 'audio', url: 'https://cdn.busuu.com/a.mp3' }] },
            { id: 'ex_2', type: 'matchUpEntity', kind: 'unsupported', prompt: '' },
            { id: 'ex_3', type: 'comprehension_video', kind: 'info', prompt: 'Tonton', media: [{ type: 'video', url: 'https://cdn.busuu.com/v.mp4' }, { type: 'image', url: 'https://cdn.busuu.com/i.jpg' }] },
            { id: 'ex_4', type: '24', kind: 'typing', prompt: 'Susun: the • Mix', correctText: 'Mix the' }
         ]
      }]
   }
   const plugin = createBusuuPlugin({
      busuuMe: async () => ({ uid: 1, interfaceLanguage: 'id', learningDefault: 'en' }),
      busuuUserUuid: async () => 'uuid-36',
      busuuNextLesson: async () => lesson,
      busuuSubmitExercise: async () => ({ submitted: true }),
      busuuSubmitFinished: async () => ({ submitted: true }),
      busuuProgress: async () => ({ completed: 1, entries: 2, completedLessons: null }),
      busuuSessionId: () => 'session-uuid',
      fetchMedia: async url => {
         if (url.endsWith('.jpg')) throw new Error('media down')
         if (url.endsWith('.mp4')) return mp4Buffer()
         return Buffer.from('media')
      }
   })
   const user = {}
   const replies = []
   const sentMedia = []
   const buttonPayloads = []
   const makeMessage = () => ({
      chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', isGroup: false,
      reply: async text => { replies.push(text) },
      react: async () => {}
   })
   const sock = {
      sendButton: async (chat, payload) => { buttonPayloads.push(payload); replies.push(payload.text) },
      sendMedia: async (chat, buffer, caption, quoted, content) => { sentMedia.push(content) }
   }
   const ctx = text => ({ sock, db: { requestWrite() {} }, user, isPrefix: '.', text })

   await plugin.commandHandler.run(makeMessage(), ctx('login a=1; b=2'))
   await plugin.commandHandler.run(makeMessage(), ctx('learn'))
   assert.ok(replies.some(text => text.includes('(1/3)')))
   assert.deepEqual(sentMedia, [{ ptt: true }])
   await plugin.commandHandler.run(makeMessage(), ctx('jawab lanjut'))
   // unsupported dilewati: nomor berikutnya 2/3, bukan 3/4; video menyatu
   // sebagai header pesan tombol (bukan pesan terpisah), gambar gagal tapi
   // soal tetap tampil.
   assert.ok(replies.some(text => text.includes('(2/3)')))
   assert.ok(!sentMedia.some(content => content.type === 'video'))
   const videoHeader = buttonPayloads.find(payload => payload.video)
   assert.ok(videoHeader)
   assert.equal(videoHeader.mimetype, 'video/mp4')
   assert.ok(videoHeader.buttons.some(button => button.id === '.busuu jawab lanjut'))
   await plugin.commandHandler.run(makeMessage(), ctx('jawab lanjut'))
   assert.ok(replies.some(text => text.includes('(3/3)')))
   await plugin.passiveHandler.run(makeMessage(), { ...ctx(''), body: 'Mix the' })
   assert.ok(replies.some(text => text.includes('Lesson selesai')))
   assert.ok(replies.some(text => text.includes('dilewati 1')))
})

test('jawaban ketik di grup direspons: prefix pesan non-command bukan huruf pertama body', async () => {
   globalThis.sessionSecret = 's'.repeat(40)
   const submitted = []
   const lesson = {
      language: 'en', courseId: 'course_pack_en_complete', level: 'a2',
      packLevelId: 'level_a2', objectiveId: 'objective_1', objectiveTitle: 'Baking a cake',
      unitId: 'unit_1', unitType: 'grammar', points: 5, exerciseCount: 3,
      activities: [{
         id: 'activity_1', type: 'mixed',
         exercises: [
            { id: 'ex_1', type: 'singleEntity', kind: 'info', prompt: 'Grate some cheese.' },
            {
               id: 'ex_2', type: 'fill-gap-typing', kind: 'typing',
               prompt: "Lengkapi kalimat berikut:\nLet's ________________ these onions.",
               correctText: 'grate'
            },
            {
               id: 'ex_3', type: 'fill-gap-typing', kind: 'typing',
               prompt: 'Lengkapi kalimat berikut:\nShe ____ the cheese.',
               correctText: 'grates'
            }
         ]
      }]
   }
   const plugin = createBusuuPlugin({
      busuuMe: async () => ({ uid: 1, interfaceLanguage: 'id', learningDefault: 'en' }),
      busuuUserUuid: async () => 'uuid-36',
      busuuNextLesson: async () => lesson,
      busuuSubmitExercise: async (cookie, payload) => { submitted.push(payload); return { submitted: true } },
      busuuSubmitFinished: async () => ({ submitted: true }),
      busuuProgress: async () => ({ completed: 1, entries: 2, completedLessons: null }),
      busuuSessionId: () => 'session-uuid'
   })
   const user = {}
   const replies = []
   const buttonPayloads = []
   const groupChat = '120363000000000000@g.us'
   const makeMessage = () => ({
      chat: groupChat, sender: '6281@s.whatsapp.net', isGroup: true, isHasPrefix: false,
      reply: async text => { replies.push(text) },
      react: async () => {}
   })
   const sock = { sendButton: async (chat, payload) => { buttonPayloads.push(payload); replies.push(payload.text) } }
   const setting = { prefixes: ['.', '/', '!', '#', '🌱'] }
   const ctx = text => ({ sock, db: { requestWrite() {} }, user, isPrefix: '.', setting, text })

   // Login tetap di chat pribadi, learn di grup seperti screenshot.
   await plugin.commandHandler.run(
      { ...makeMessage(), chat: '6281@s.whatsapp.net', isGroup: false }, ctx('login a=1; b=2'))
   await plugin.commandHandler.run(makeMessage(), ctx('learn'))
   await plugin.commandHandler.run(makeMessage(), ctx('jawab lanjut'))
   assert.ok(replies.some(text => text.includes("Let's ________________ these onions")))

   // Persis kondisi live: parseCommand memberi m.prefix = 'G' (huruf pertama
   // body) untuk pesan non-command "Grate on". Handler pasif tidak boleh
   // membuangnya; jawaban salah tetap dinilai + disubmit + lanjut.
   await plugin.passiveHandler.run(makeMessage(), { ...ctx(''), isPrefix: 'G', body: 'Grate on' })
   assert.equal(submitted.at(-1).passed, false)
   assert.equal(submitted.at(-1).inputText, 'Grate on')
   assert.ok(replies.some(text => text.includes('Kurang tepat')))
   assert.ok(replies.some(text => text.includes('She ____ the cheese')))
   // Tombol soal berikutnya memakai prefix bot yang benar, bukan 'G'.
   assert.ok(buttonPayloads.at(-1).buttons.every(button => button.id.startsWith('.busuu')))

   await plugin.passiveHandler.run(makeMessage(), { ...ctx(''), isPrefix: 'G', body: 'Grates' })
   assert.equal(submitted.at(-1).passed, true)
   assert.ok(replies.some(text => text.includes('✅ Benar!')))
   assert.ok(replies.some(text => text.includes('Lesson selesai')))
})

test('video tidak valid/HEVC tanpa ffmpeg dilewati dengan catatan, soal tetap tampil', async () => {
   globalThis.sessionSecret = 's'.repeat(40)
   const makePlugin = fetchMedia => createBusuuPlugin({
      busuuMe: async () => ({ uid: 1, interfaceLanguage: 'id', learningDefault: 'en' }),
      busuuUserUuid: async () => 'uuid-36',
      busuuNextLesson: async () => ({
         language: 'en', courseId: 'course_pack_en_complete', level: 'a2',
         packLevelId: 'level_a2', objectiveId: 'objective_1', objectiveTitle: 'Baking a cake',
         unitId: 'unit_1', unitType: 'grammar', points: 5, exerciseCount: 1,
         activities: [{
            id: 'activity_1', type: 'mixed',
            exercises: [{
               id: 'ex_1', type: 'comprehension_video', kind: 'info', prompt: 'Episode 7',
               media: [{ type: 'video', url: 'https://cdn.busuu.com/episode.mp4' }]
            }]
         }]
      }),
      busuuSubmitExercise: async () => ({ submitted: true }),
      busuuSubmitFinished: async () => ({ submitted: true }),
      busuuProgress: async () => ({ completed: 1, entries: 2, completedLessons: null }),
      busuuSessionId: () => 'session-uuid',
      fetchMedia
   })
   const runLearn = async plugin => {
      const user = {}
      const replies = []
      const buttonPayloads = []
      const sentMedia = []
      const makeMessage = () => ({
         chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', isGroup: false,
         reply: async text => { replies.push(text) },
         react: async () => {}
      })
      const sock = {
         sendButton: async (chat, payload) => { buttonPayloads.push(payload); replies.push(payload.text) },
         sendMedia: async (chat, buffer, caption, quoted, content) => { sentMedia.push(content) }
      }
      const ctx = text => ({ sock, db: { requestWrite() {} }, user, isPrefix: '.', text })
      await plugin.commandHandler.run(makeMessage(), ctx('login a=1; b=2'))
      await plugin.commandHandler.run(makeMessage(), ctx('learn'))
      return { replies, buttonPayloads, sentMedia }
   }

   // Buffer terpotong/bukan MP4: tidak dikirim sebagai video rusak.
   const truncated = await runLearn(makePlugin(async () => mp4Buffer().subarray(0, 40)))
   assert.ok(!truncated.buttonPayloads.some(payload => payload.video))
   assert.ok(!truncated.sentMedia.some(content => content.type === 'video'))
   assert.ok(truncated.replies.some(text => text.includes('Video soal tidak bisa dimuat')))
   assert.ok(truncated.replies.some(text => text.includes('Episode 7')))

   // HEVC tanpa ffmpeg di ctx: dilewati jujur, bukan dikirim mentah.
   const hevc = await runLearn(makePlugin(async () => mp4Buffer('hev1')))
   assert.ok(!hevc.buttonPayloads.some(payload => payload.video))
   assert.ok(hevc.replies.some(text => text.includes('Video soal tidak bisa dimuat')))
})

test('video HEVC ditranscode ffmpeg jadi header H.264 + thumbnail + durasi', async () => {
   globalThis.sessionSecret = 's'.repeat(40)
   const normalized = mp4Buffer('avc1')
   const ffmpegCalls = []
   const plugin = createBusuuPlugin({
      busuuMe: async () => ({ uid: 1, interfaceLanguage: 'id', learningDefault: 'en' }),
      busuuUserUuid: async () => 'uuid-36',
      busuuNextLesson: async () => ({
         language: 'en', courseId: 'course_pack_en_complete', level: 'a2',
         packLevelId: 'level_a2', objectiveId: 'objective_1', objectiveTitle: 'Baking a cake',
         unitId: 'unit_1', unitType: 'grammar', points: 5, exerciseCount: 1,
         activities: [{
            id: 'activity_1', type: 'mixed',
            exercises: [{
               id: 'ex_1', type: 'comprehension_video', kind: 'info', prompt: 'Episode 7',
               media: [
                  { type: 'audio', url: 'https://cdn.busuu.com/a.mp3' },
                  { type: 'video', url: 'https://cdn.busuu.com/episode.mp4' }
               ]
            }]
         }]
      }),
      busuuSubmitExercise: async () => ({ submitted: true }),
      busuuSubmitFinished: async () => ({ submitted: true }),
      busuuProgress: async () => ({ completed: 1, entries: 2, completedLessons: null }),
      busuuSessionId: () => 'session-uuid',
      fetchMedia: async url => url.endsWith('.mp4') ? mp4Buffer('hev1') : Buffer.from('audio')
   })
   const user = {}
   const replies = []
   const buttonPayloads = []
   const sentMedia = []
   const makeMessage = () => ({
      chat: '6281@s.whatsapp.net', sender: '6281@s.whatsapp.net', isGroup: false,
      reply: async text => { replies.push(text) },
      react: async () => {}
   })
   const sock = {
      sendButton: async (chat, payload) => { buttonPayloads.push(payload); replies.push(payload.text) },
      sendMedia: async (chat, buffer, caption, quoted, content) => { sentMedia.push(content) }
   }
   const Func = {
      persistToFile: async () => '/tmp/busuu-test-input.mp4',
      ffmpeg: async (input, inputArgs, outputArgs, extension) => {
         ffmpegCalls.push(outputArgs.join(' '))
         return `/tmp/busuu-test-output.${extension}`
      },
      fetchAsBuffer: async file => file.endsWith('.jpg') ? Buffer.from('jpeg-thumb') : normalized,
      probeMedia: async () => ({ format: { duration: '42.4' } })
   }
   const ctx = text => ({ sock, db: { requestWrite() {} }, user, isPrefix: '.', text, Func })

   await plugin.commandHandler.run(makeMessage(), ctx('login a=1; b=2'))
   await plugin.commandHandler.run(makeMessage(), ctx('learn'))
   // Audio tetap VN terpisah; video menyatu header tombol hasil transcode.
   assert.deepEqual(sentMedia, [{ ptt: true }])
   const header = buttonPayloads.find(payload => payload.video)
   assert.ok(header)
   assert.equal(header.video, normalized)
   assert.equal(header.seconds, 42)
   assert.equal(header.jpegThumbnail.toString(), 'jpeg-thumb')
   assert.ok(ffmpegCalls.some(args => args.includes('libx264') && args.includes('faststart')))
})
