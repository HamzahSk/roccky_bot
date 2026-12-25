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

const cleanPhrase = value => String(value ?? '')
   .replace(/\[k\]|\[\/k\]/g, '')
   .replace(/\s+/g, ' ')
   .trim()

const keySegments = value => [...String(value ?? '').matchAll(/\[k\]([^[]+)\[\/k\]/g)].map(match => match[1])

export const normalizeBusuuAnswer = value => String(value ?? '')
   .trim()
   .toLowerCase()
   .replace(/[’‘]/g, "'")
   .replace(/\s+/g, ' ')
   .replace(/[.!?]+$/g, '')
   .trim()

const resolveValue = (value, body, interfaceLanguage) => {
   if (typeof value === 'string') {
      if (value.startsWith('entity_')) {
         const entity = body.entity_map?.[value]
         if (!entity) return { id: value }
         return {
            id: value,
            phrase: busuuTranslate(body.translation_map, entity.phrase, interfaceLanguage),
            keyphrase: busuuTranslate(body.translation_map, entity.keyphrase, interfaceLanguage)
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

// Ubah satu exercise mentah jadi model kuis WhatsApp:
// { id, type, kind: 'choice'|'typing'|'info'|'unsupported', prompt,
//   options: [{text, entityId}], correctIndex, correctText, explanation,
//   grammarTopicId }
export const normalizeBusuuExercise = (exercise, body, interfaceLanguage = 'id') => {
   const content = resolveValue(exercise.content ?? {}, body, interfaceLanguage)
   const base = {
      id: exercise.id,
      type: exercise.type ?? null,
      grammarTopicId: content.grammar_topic_id ?? content.grammarTopicId ?? null,
      explanation: textOf(content.correctAnswer) || null
   }
   const phrase = textOf(content.sentence?.phrase ?? content.phrase ?? content.sentence)
   const question = textOf(content.question ?? content.prompt ?? content.instruction)
   const segments = keySegments(content.sentence?.phrase ?? content.phrase ?? '')

   if (['singleEntity', 'tip', 'tip_table'].includes(base.type)) {
      const entityText = textOf(content.entity ?? content.vocabulary ?? content.word)
      const tipText = textOf(content.tip ?? content.text ?? content.body ?? content.title)
      return { ...base, kind: 'info', prompt: [entityText, phrase, tipText].filter(Boolean).join('\n') || 'Materi baru dari Busuu.' }
   }
   if (base.type === '23i') {
      const statement = phrase || question
      return {
         ...base, kind: 'choice',
         prompt: `Benar atau salah?\n${statement}`,
         options: [{ text: 'Benar' }, { text: 'Salah' }],
         correctIndex: content.answer === true ? 0 : content.answer === false ? 1 : null,
         correctText: content.answer === true ? 'Benar' : 'Salah'
      }
   }
   if (base.type === 'fill-gap-typing') {
      const correct = segments.join('')
      return {
         ...base, kind: correct ? 'typing' : 'unsupported',
         prompt: `Lengkapi kalimat berikut:\n${cleanPhrase((content.sentence?.phrase ?? '').replace(/\[k\][^[]+\[\/k\]/g, '____'))}`,
         correctText: correct || null,
         hint: textOf(content.sentence?.translation ?? content.translation) || null
      }
   }
   if (base.type === '24') {
      const correct = phrase
      const tokens = Array.isArray(content.tokens) ? content.tokens.map(textOf).filter(Boolean) : []
      return {
         ...base, kind: correct ? 'typing' : 'unsupported',
         prompt: `Susun kata-kata ini jadi kalimat yang benar${tokens.length ? `:\n${tokens.join(' • ')}` : ''}\nKetik kalimat lengkapnya.`,
         correctText: correct || null
      }
   }
   if (base.type === '27a') {
      const correct = segments.join(' ') || textOf(content.solution)
      return {
         ...base, kind: correct ? 'typing' : 'unsupported',
         prompt: question || `Ketik jawaban yang benar:\n${cleanPhrase((content.sentence?.phrase ?? '').replace(/\[k\][^[]+\[\/k\]/g, '____'))}`,
         correctText: correct || null
      }
   }
   if (['26a_img', 'multipleChoiceQuestion'].includes(base.type)) {
      const rawOptions = content.options ?? content.choices ?? content.entities ?? content.answers ?? []
      const options = (Array.isArray(rawOptions) ? rawOptions : [])
         .map(option => ({ text: textOf(option), entityId: option?.id ?? null }))
         .filter(option => option.text)
      const solutionText = textOf(content.solution) || segments.join(' ')
      const solutionId = typeof content.solution === 'object' ? content.solution?.id : null
      let correctIndex = options.findIndex(option =>
         (solutionId && option.entityId === solutionId) ||
         (solutionText && normalizeBusuuAnswer(option.text) === normalizeBusuuAnswer(solutionText)))
      if (correctIndex < 0 && Number.isInteger(content.correctIndex)) correctIndex = content.correctIndex
      return {
         ...base,
         kind: options.length >= 2 && correctIndex >= 0 ? 'choice' : 'unsupported',
         prompt: question || phrase || 'Pilih jawaban yang benar:',
         options,
         correctIndex: correctIndex >= 0 ? correctIndex : null,
         correctText: correctIndex >= 0 ? options[correctIndex].text : solutionText || null
      }
   }
   return { ...base, kind: 'unsupported', prompt: question || phrase || '' }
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
