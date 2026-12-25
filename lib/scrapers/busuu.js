// Busuu client (api.busuu.com) memakai cookie sesi pengguna sendiri
// (lihat lib/busuu-session.js). Diadaptasi dari scrape-agent
// src/sites/busuu.js; endpoint baca + submit terverifikasi via probe
// Chromium GitHub 2026-12-25 (satu lesson selesai: progress 745 -> 750).
//
// Submit mengirim event yang sama dengan web Busuu: POST /progress
// (viewed/graded/finished) dan POST /v3/progress (exercise selesai),
// dengan jawaban yang dipilih pengguna di WhatsApp — bukan auto-answer.
// Cookie hanya dikirim ke https://api.busuu.com, redirect keluar origin
// ditolak, dan nilai cookie/token tidak pernah muncul di error/output.
import { fetchBuffer } from '../http.js'
import { randomBytes, randomUUID } from 'node:crypto'

const BASE = 'https://api.busuu.com'
const CLIENT_VERSION = '40.96.0'
const RESPONSE_LIMIT = 4 * 1024 * 1024
const TIMEOUT_MS = 25000
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const SKIP_UNIT_TYPES = new Set(['speaking', 'conversation', 'checkpoint', 'roleplay'])

export class BusuuError extends Error {
   constructor(code, message, { status } = {}) {
      super(message)
      this.name = 'BusuuError'
      this.code = code
      if (status !== undefined) this.status = status
   }
}
const fail = (code, message, options) => { throw new BusuuError(code, message, options) }

const statusError = status => [401, 403].includes(status)
   ? new BusuuError('SESSION_EXPIRED', 'Sesi Busuu kamu sudah kedaluwarsa atau tidak valid. Silakan login ulang untuk memperbarui sesi.', { status })
   : new BusuuError('API_ERROR', `Busuu menolak permintaan (HTTP ${status}). Coba lagi nanti.`, { status })

// Bounded transport wrapper: host terkunci api.busuu.com, respons JSON
// dibatasi ukuran, error jujur tanpa body provider/cookie.
const request = async (cookie, pathname, { method = 'GET', payload, fetchImpl } = {}) => {
   if (!cookie || typeof cookie !== 'string')
      fail('NO_SESSION', 'Kamu belum login Busuu. Login dulu di chat pribadi.')
   let result
   try {
      result = await fetchBuffer(`${BASE}${pathname}`, {
         method,
         headers: {
            accept: 'application/json',
            ...(payload ? { 'content-type': 'application/json' } : {}),
            cookie,
            origin: 'https://www.busuu.com',
            referer: 'https://www.busuu.com/dashboard',
            'user-agent': USER_AGENT
         },
         body: payload ? JSON.stringify(payload) : undefined,
         maxBytes: RESPONSE_LIMIT,
         timeoutMs: TIMEOUT_MS,
         maxRedirects: 0,
         ...(fetchImpl ? { fetchImpl } : {})
      })
   } catch (error) {
      const match = /^HTTP_(\d+)$/.exec(error?.code || '')
      if (match) throw statusError(Number(match[1]))
      if (error instanceof BusuuError) throw error
      fail('NETWORK_ERROR', 'Gagal menghubungi Busuu. Coba lagi nanti.')
   }
   if (!result.buffer.length) return null
   try { return JSON.parse(result.buffer.toString('utf8')) }
   catch { fail('API_ERROR', 'Respons Busuu tidak dapat dibaca. Coba lagi nanti.') }
}

export const busuuTranslate = (map, key, interfaceLanguage = 'id') => {
   if (typeof key !== 'string') return key ?? null
   const entry = map?.[key]
   if (!entry) return key
   return entry[interfaceLanguage]?.value || entry.id?.value || entry.en?.value || key
}

// Profil akun. uid/uuid internal untuk endpoint progress, tidak untuk output.
export const busuuMe = async (cookie, options = {}) => {
   const body = await request(cookie, '/users/me', options)
   const data = body?.data ?? {}
   if (!data.uid) fail('SESSION_EXPIRED', 'Sesi Busuu kamu sudah kedaluwarsa atau tidak valid. Silakan login ulang untuk memperbarui sesi.')
   return {
      uid: data.uid,
      isPremium: data.is_premium ?? null,
      exercisesDone: data.exercises_done ?? null,
      interfaceLanguage: data.languages?.interface ?? 'id',
      learningDefault: data.languages?.learning_default ?? null,
      learning: data.languages?.learning ?? {},
      spoken: data.languages?.spoken ?? {}
   }
}

export const busuuUserUuid = async (cookie, options = {}) => {
   const body = await request(cookie, '/graphql', { ...options, method: 'POST', payload: { query: 'query { me { id } }' } })
   return body?.data?.me?.id ?? null
}

export const busuuCourses = async (cookie, me, options = {}) => {
   const body = await request(cookie, '/api/courses-overview', options)
   const map = body?.data?.translation_map ?? {}
   const learning = new Set(Object.keys(me.learning ?? {}))
   return (body?.data?.overviews ?? []).map(overview => ({
      language: overview.language,
      owned: learning.has(overview.language),
      fluency: me.learning?.[overview.language] ?? null,
      packs: (overview.structure ?? []).map(pack => ({
         id: pack.id,
         title: busuuTranslate(map, pack.title, me.interfaceLanguage),
         premium: pack.premium ?? null,
         default: pack.default ?? false
      }))
   }))
}

const progressMap = async (cookie, language, options) => {
   const body = await request(cookie, `/api/v2/progress/${encodeURIComponent(language)}`, options)
   return body?.progress?.[language] ?? {}
}

export const busuuProgress = async (cookie, me, language, options = {}) => {
   const [map, streak, completedLessons] = await Promise.all([
      progressMap(cookie, language, options),
      request(cookie, '/api/users/progress/streak', options).catch(() => null),
      me.uid ? request(cookie, `/progress/users/${me.uid}/completed-lessons`, options).catch(() => null) : null
   ])
   const entries = Object.values(map)
   return {
      language,
      entries: entries.length,
      completed: entries.filter(item => item?.status === 1).length,
      streak: streak?.data ? {
         streak: streak.data.streak ?? null,
         latestStreak: streak.data.latest_streak ?? null,
         availableShields: streak.data.available_shields ?? null
      } : null,
      completedLessons: completedLessons ? {
         today: completedLessons.lessons_completed_today ?? null,
         totalUnique: completedLessons.total_unique_lessons_completed ?? null
      } : null
   }
}

export const busuuCurriculum = async (cookie, me, { language, course, ...options } = {}) => {
   const packId = course || `course_pack_${language}_complete`
   const [body, map] = await Promise.all([
      request(cookie, `/api/course-pack/${encodeURIComponent(packId)}`, options),
      progressMap(cookie, language, options).catch(() => ({}))
   ])
   const pack = body?.data?.course_pack ?? {}
   const translations = body?.data?.translation_map ?? {}
   const levels = (pack.structure ?? []).map(item => {
      const objectives = (item.structure ?? []).map(objective => {
         const unit = objective.structure?.[0] ?? null
         return {
            id: objective.id,
            type: objective.type ?? null,
            title: busuuTranslate(translations, objective.content?.title, me.interfaceLanguage),
            premium: objective.premium ?? null,
            completed: map[objective.id]?.status === 1,
            unit: unit ? {
               id: unit.id,
               type: unit.type ?? null,
               title: busuuTranslate(translations, unit.content?.title, me.interfaceLanguage),
               completed: map[unit.id]?.status === 1
            } : null
         }
      })
      return {
         id: item.id ?? null,
         level: item.level,
         totalObjectives: objectives.length,
         completedObjectives: objectives.filter(objective => objective.completed).length,
         objectives
      }
   })
   return {
      course: { id: pack.id ?? packId, title: busuuTranslate(translations, pack.title, me.interfaceLanguage) },
      language,
      levels
   }
}

// --- normalisasi exercise -------------------------------------------------

// HTML materi Busuu -> format WhatsApp: <br> newline, <b> *bold*,
// <i> _italic_, tag lain dibuang, entity didecode.
export const busuuHtmlToWhatsApp = value => String(value ?? '')
   .replace(/<br\s*\/?>/gi, '\n')
   .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
   .replace(/<li[^>]*>/gi, '• ')
   .replace(/<(b|strong)[^>]*>(.*?)<\/\1>/gis, '*$2*')
   .replace(/<(i|em)[^>]*>(.*?)<\/\1>/gis, '_$2_')
   .replace(/<[^>]+>/g, '')
   .replace(/&nbsp;/gi, ' ')
   .replace(/&amp;/gi, '&')
   .replace(/&lt;/gi, '<')
   .replace(/&gt;/gi, '>')
   .replace(/&quot;/gi, '"')
   .replace(/&#0?39;|&apos;/gi, "'")
   .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
   .replace(/[ \t]+\n/g, '\n')
   .replace(/\n{3,}/g, '\n\n')
   .trim()

const cleanPhrase = value => busuuHtmlToWhatsApp(value)
   .replace(/\[k\]|\[\/k\]/g, '')
   .replace(/[ \t]+/g, ' ')
   .trim()

const keySegments = value => [...String(value ?? '').matchAll(/\[k\]([^[]+)\[\/k\]/g)].map(match => match[1])

export const normalizeBusuuAnswer = value => busuuHtmlToWhatsApp(value)
   .replace(/[*_~]/g, '')
   .replace(/\[k\]|\[\/k\]/g, '')
   .trim()
   .toLowerCase()
   .replace(/[’‘]/g, "'")
   .replace(/\s+/g, ' ')
   .replace(/[.!?]+$/g, '')
   .trim()

// Media hanya dari host Busuu sendiri (cdn.busuu.com dll), https saja.
const mediaUrl = value => {
   if (typeof value !== 'string') return null
   try {
      const url = new URL(value)
      return url.protocol === 'https:' && /(^|\.)busuu\.com$/i.test(url.hostname) ? url.href : null
   } catch { return null }
}

const pickUrl = (...values) => {
   for (const value of values) {
      const url = mediaUrl(value)
      if (url) return url
   }
   return null
}

// Media satu entity: gambar (image_urls), video (video_urls.mp4), dan audio
// pelafalan frasa (translation_map[phrase].en.audio). Field terverifikasi
// probe read-only 2026-12-25 di 14 component.
const entityMedia = (entity, body) => {
   if (!entity || typeof entity !== 'object') return []
   const media = []
   const video = pickUrl(entity.video_urls?.mp4?.M, entity.video_urls?.mp4?.S, entity.video_urls?.mp4?.L)
   const image = pickUrl(entity.image_urls?.M, entity.image_urls?.L, entity.image_urls?.S, entity.image)
   const audio = pickUrl(body.translation_map?.[entity.phrase]?.en?.audio)
   if (video) media.push({ type: 'video', url: video })
   if (audio) media.push({ type: 'audio', url: audio })
   if (image && !video) media.push({ type: 'image', url: image })
   return media
}

const resolveValue = (value, body, interfaceLanguage) => {
   if (typeof value === 'string') {
      if (value.startsWith('entity_')) {
         const entity = body.entity_map?.[value]
         if (!entity) return { id: value }
         return {
            id: value,
            phrase: busuuTranslate(body.translation_map, entity.phrase, interfaceLanguage),
            keyphrase: busuuTranslate(body.translation_map, entity.keyphrase, interfaceLanguage),
            media: entityMedia(entity, body)
         }
      }
      return busuuTranslate(body.translation_map, value, interfaceLanguage)
   }
   if (Array.isArray(value)) return value.map(item => resolveValue(item, body, interfaceLanguage))
   if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValue(item, body, interfaceLanguage)]))
   return value
}

const textOf = value => {
   if (typeof value === 'string') return cleanPhrase(value)
   if (value && typeof value === 'object')
      return cleanPhrase(value.phrase ?? value.keyphrase ?? value.text ?? value.value ?? '')
   return ''
}

const shuffle = items => {
   const copy = [...items]
   for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[copy[i], copy[j]] = [copy[j], copy[i]]
   }
   return copy
}

// Kumpulkan media exercise dari entity utama (entity/sentence/solution/
// phrase), bukan dari distractor (itu membocorkan jawaban). Audio kalimat
// dari translation_map bila frasa berupa key str_.
const exerciseMedia = (exercise, content, body) => {
   const media = []
   const seen = new Set()
   const add = item => {
      if (item?.url && !seen.has(item.url)) { seen.add(item.url); media.push(item) }
   }
   for (const field of ['entity', 'sentence', 'solution', 'phrase']) {
      const value = content[field]
      if (value && typeof value === 'object')
         for (const item of value.media ?? []) add(item)
   }
   // Gambar/video langsung di content (mis. writing/comprehension).
   const image = pickUrl(content.images?.tile_1024, content.images?.fullscreen_2048, content.image_urls?.M, content.image)
   if (image) add({ type: 'image', url: image })
   // Untuk soal dengar, audio adalah soalnya: prioritaskan audio.
   if (/aud|listen/i.test(exercise.type ?? ''))
      media.sort((a, b) => (a.type === 'audio' ? -1 : 0) - (b.type === 'audio' ? -1 : 0))
   return media.slice(0, 3)
}

// Ubah satu exercise mentah jadi model kuis WhatsApp:
// { id, type, kind: 'choice'|'typing'|'info'|'unsupported', prompt,
//   options: [{text, entityId}], correctIndex, correctText, explanation,
//   media: [{type, url}], grammarTopicId }
// Soal yang datanya tidak lengkap jadi 'unsupported' (dilewati), bukan
// ditampilkan kosong.
export const normalizeBusuuExercise = (exercise, body, interfaceLanguage = 'id') => {
   const content = resolveValue(exercise.content ?? {}, body, interfaceLanguage)
   const base = {
      id: exercise.id,
      type: exercise.type ?? null,
      grammarTopicId: content.grammar_topic_id ?? content.grammarTopicId ?? null,
      explanation: textOf(content.correctAnswer) || null,
      media: exerciseMedia(exercise, content, body)
   }
   const sentenceEntity = content.sentence && typeof content.sentence === 'object' ? content.sentence : null
   const phrase = textOf(sentenceEntity?.phrase ?? content.phrase ?? content.sentence)
   const rawPhrase = sentenceEntity?.phrase ?? (typeof content.sentence === 'string' ? content.sentence : '')
   const question = textOf(content.question ?? content.prompt ?? content.instruction ?? content.instructions)
   const segments = keySegments(rawPhrase)
   const gapPhrase = cleanPhrase(String(rawPhrase).replace(/\[k\][^[]+\[\/k\]/g, '____'))
   const unsupported = { ...base, kind: 'unsupported', prompt: question || phrase || '' }

   if (['singleEntity', 'tip', 'tip_table', 'comprehension_video', 'comprehension_text', 'listenRepeat'].includes(base.type)) {
      const entityText = textOf(content.entity ?? content.vocabulary ?? content.word)
      const tipText = textOf(content.tip ?? content.text ?? content.body ?? content.title)
      const rows = content.examples && typeof content.examples === 'object'
         ? Object.values(content.examples).map(row =>
            (Array.isArray(row) ? row : Object.values(row ?? {})).map(textOf).filter(Boolean).join(' — '))
            .filter(Boolean)
         : []
      const prompt = [entityText, phrase, tipText, ...rows].filter(Boolean).join('\n')
      if (!prompt && !base.media.length) return unsupported
      return { ...base, kind: 'info', prompt: prompt || 'Perhatikan media berikut.' }
   }
   if (['23i', '23'].includes(base.type)) {
      const statement = phrase || question
      if (!statement || typeof content.answer !== 'boolean') return unsupported
      return {
         ...base, kind: 'choice',
         prompt: `Benar atau salah?\n${statement}`,
         options: [{ text: 'Benar' }, { text: 'Salah' }],
         correctIndex: content.answer ? 0 : 1,
         correctText: content.answer ? 'Benar' : 'Salah'
      }
   }
   if (base.type === 'fill-gap-typing') {
      const correct = segments.join('') || keySegments(content.entity?.phrase ?? '').join('')
      const shown = gapPhrase || cleanPhrase(String(content.entity?.phrase ?? '').replace(/\[k\][^[]+\[\/k\]/g, '____'))
      if (!correct || !shown) return unsupported
      return {
         ...base, kind: 'typing',
         prompt: `Lengkapi kalimat berikut:\n${shown}`,
         correctText: correct,
         hint: textOf(content.hint ?? sentenceEntity?.keyphrase) || null
      }
   }
   if (base.type === '24') {
      // Tidak ada field token: kata disusun berasal dari kalimat jawaban,
      // ditampilkan teracak supaya urutan benar tidak bocor.
      const correct = phrase
      const words = correct.split(/\s+/).filter(Boolean)
      if (words.length < 2) return unsupported
      let tokens = shuffle(words)
      if (tokens.join(' ') === correct) tokens = [...tokens.slice(1), tokens[0]]
      return {
         ...base, kind: 'typing',
         prompt: `Susun kata-kata ini jadi kalimat yang benar:\n${tokens.join(' • ')}\nKetik kalimat lengkapnya.`,
         tokens,
         correctText: correct
      }
   }
   if (['27a', '27a_aud', '27a_img'].includes(base.type)) {
      const correct = segments.join(' ') || textOf(content.solution)
      if (!correct) return unsupported
      return {
         ...base, kind: 'typing',
         prompt: gapPhrase && gapPhrase !== correct
            ? `Lengkapi kalimat berikut:\n${gapPhrase}`
            : question || 'Ketik jawaban yang benar:',
         correctText: correct,
         hint: textOf(content.hint) || null
      }
   }
   if (['26a', '26a_img', '26b', 'multipleChoiceQuestion'].includes(base.type)) {
      // Jawaban benar = entity sentence/solution; pilihan lain = distractors.
      const solution = content.solution && typeof content.solution === 'object' ? content.solution : sentenceEntity
      const solutionText = textOf(solution) || segments.join(' ')
      const distractors = (Array.isArray(content.distractors) ? content.distractors : [])
         .map(option => ({ text: textOf(option), entityId: option?.id ?? null }))
         .filter(option => option.text && normalizeBusuuAnswer(option.text) !== normalizeBusuuAnswer(solutionText))
      const legacyOptions = (Array.isArray(content.options) ? content.options : [])
         .map(option => ({ text: textOf(option), entityId: option?.id ?? null }))
         .filter(option => option.text)
      let options
      if (solutionText && distractors.length) {
         options = shuffle([{ text: solutionText, entityId: solution?.id ?? null }, ...distractors])
      } else options = legacyOptions
      const correctIndex = options.findIndex(option =>
         normalizeBusuuAnswer(option.text) === normalizeBusuuAnswer(solutionText))
      if (options.length < 2 || correctIndex < 0) return unsupported
      const mainTitle = textOf(content.mainTitle)
      return {
         ...base, kind: 'choice',
         prompt: [mainTitle, question, gapPhrase.includes('____') ? gapPhrase : ''].filter(Boolean).join('\n') || 'Pilih jawaban yang benar:',
         options,
         correctIndex,
         correctText: options[correctIndex].text
      }
   }
   return unsupported
}

// Lesson berikutnya: objective belum selesai di level aktif (level tertinggi
// yang sudah ada progressnya), melewati unit speaking/roleplay/checkpoint
// yang tidak bisa dikerjakan lewat chat teks.
export const busuuNextLesson = async (cookie, me, { language, course, ...options } = {}) => {
   const curriculum = await busuuCurriculum(cookie, me, { language, course, ...options })
   const activeLevels = curriculum.levels.filter(level => level.completedObjectives > 0)
   const orderedLevels = [...activeLevels.slice(-1), ...curriculum.levels]
   let picked = null
   for (const level of orderedLevels) {
      const objective = level.objectives.find(item =>
         !item.completed && item.unit?.id && !SKIP_UNIT_TYPES.has(item.unit.type))
      if (objective) { picked = { level, objective }; break }
   }
   if (!picked) fail('NO_NEXT_LESSON', 'Tidak ada lesson berikutnya yang bisa dikerjakan lewat chat saat ini.')
   const body = await request(cookie, `/api/v2/component/${encodeURIComponent(picked.objective.unit.id)}`, options)
   const activities = (body.structure ?? []).map(activity => ({
      id: activity.id,
      type: activity.type ?? 'mixed',
      exercises: (activity.structure ?? []).map(exercise =>
         normalizeBusuuExercise(exercise, body, me.interfaceLanguage))
   }))
   return {
      language,
      courseId: curriculum.course.id,
      courseTitle: curriculum.course.title,
      level: picked.level.level,
      packLevelId: picked.level.id,
      objectiveId: picked.objective.id,
      objectiveTitle: picked.objective.title,
      unitId: body.id ?? picked.objective.unit.id,
      unitType: body.type ?? picked.objective.unit.type,
      unitTitle: busuuTranslate(body.translation_map, body.content?.title, me.interfaceLanguage),
      points: body.points ?? null,
      activities,
      exerciseCount: activities.reduce((sum, activity) => sum + activity.exercises.length, 0)
   }
}

// --- submit ---------------------------------------------------------------

const hex32 = () => randomBytes(16).toString('hex')

export const busuuSessionId = () => randomUUID()

// Submit satu exercise yang dijawab pengguna (viewed + graded bila dinilai
// ke /progress, lalu event selesai ke /v3/progress).
export const busuuSubmitExercise = async (cookie, {
   me, userUuid, language, courseId, packLevelId, objectiveId,
   activityId, activityType = 'mixed', exercise, order, sessionId,
   passed, inputText = null, entityId = null, startedAt, ...options
}) => {
   const now = Date.now()
   const gradable = passed !== null && passed !== undefined
   const base = {
      platform: 'web',
      uid: String(me.uid),
      language,
      interface_language: me.interfaceLanguage ?? 'id',
      client_version: CLIENT_VERSION,
      session_id: sessionId,
      activity_id: activityId,
      exercise_id: exercise.id,
      exercise_type: exercise.type,
      grammar: Boolean(exercise.grammarTopicId),
      vocab: Boolean(entityId),
      session_order: order
   }
   const params = {
      source: 'course',
      activity_type: activityType,
      input_text: inputText,
      entity_id: entityId,
      skipped: false,
      grammar_topic_id: exercise.grammarTopicId ?? null
   }
   await request(cookie, '/progress', {
      ...options, method: 'POST',
      payload: { events: [{ ...base, verb: 'viewed', ts: startedAt ?? now, score: 0, graded: false, params: { ...params, input_text: null } }], uid: me.uid }
   })
   if (gradable)
      await request(cookie, '/progress', {
         ...options, method: 'POST',
         payload: { events: [{ ...base, verb: 'graded', ts: now, score: passed ? 1 : -1, graded: true, params }], uid: me.uid }
      })
   await request(cookie, '/v3/progress', {
      ...options, method: 'POST',
      payload: {
         events: [{
            transaction_id: hex32(),
            user_id: userUuid,
            start_time: Math.floor((startedAt ?? now) / 1000),
            end_time: Math.floor(now / 1000),
            timestamp: Math.floor(now / 1000),
            platform: 'web',
            client_version: CLIENT_VERSION,
            learning_item_type: 'exercise',
            learning_item_id: exercise.id,
            learning_item_details: {
               interface_language: me.interfaceLanguage ?? 'id',
               course_language: language,
               exercise_type: exercise.type,
               gradable,
               ...(gradable ? { passed: Boolean(passed) } : {}),
               activity_id: activityId,
               objective_id: objectiveId,
               source: 'timeline',
               pack_level_id: packLevelId,
               learning_scope_type: 'course',
               learning_scope_id: courseId
            }
         }]
      }
   })
   return { submitted: true, gradable, passed: gradable ? Boolean(passed) : null }
}

// Event finished objective/unit/activity saat lesson tuntas.
export const busuuSubmitFinished = async (cookie, {
   me, language, objectiveId, unitId, unitType, activityId,
   activityType = 'mixed', startedAt, totalAttempts, successfulAttempts, ...options
}) => {
   const now = Date.now()
   const common = {
      passed: true, verb: 'finished', end_time: now,
      language, interface_language: me.interfaceLanguage ?? 'id'
   }
   const events = [
      { id: objectiveId, class: 'objective', type: 'objective', ...common },
      { id: unitId, class: 'unit', type: unitType, ...common },
      {
         id: activityId, class: 'activity', type: activityType, ...common,
         start_time: startedAt ?? now, objective_id: objectiveId,
         total_attempts: totalAttempts, successful_attempts: successfulAttempts
      }
   ]
   for (const event of events)
      await request(cookie, '/progress', { ...options, method: 'POST', payload: { events: [event], uid: me.uid } })
   return { submitted: true }
}
