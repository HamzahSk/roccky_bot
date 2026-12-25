import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
   _resetJobRecoveryForTests, completeJob, createJob, getJob, listJobs,
   recoverJobs, registerJobHandler, releaseJob, updateJob, validateJobPayload
} from '../lib/job-recovery.js'
import { createAmrenderPlugin } from '../plugins/maker/amrender.js'
import { createChatgptPlugin } from '../plugins/ai/chatgpt.js'
import { setChatgptSession } from '../lib/chatgpt-session.js'
import { parseChatgptCookies } from '../lib/scrapers/chatgpt.js'
import { summarize } from '../lib/scrapers/mindgrasp.js'
import { resumeSocialDownloadJob } from '../plugins/download/social.js'

const makeDb = (user = { limit: 4, limitResetDate: '2026-12-25' }) => {
   const users = new Map([['62811@s.whatsapp.net', user]])
   return {
      jobs: new Map(), users,
      getUser: id => users.get(id),
      getSetting: () => ({}),
      requestWrite: () => {},
      flushNow: async () => {}
   }
}
const makeSock = () => {
   const sent = []
   return {
      sent,
      sendText: async (chat, text) => {
         sent.push({ chat, text })
         return { key: { id: `msg-${sent.length}`, remoteJid: chat, fromMe: true } }
      },
      sendMessage: async (chat, content) => { sent.push({ chat, text: content.text }); return { key: {} } },
      sendMedia: async (chat, source, caption) => { sent.push({ chat, media: source, caption }) }
   }
}
// Job seperti yang tertinggal setelah restart: tercatat, belum diklaim.
const seedJob = async (db, fields) => {
   const job = await createJob(db, {
      chatJid: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net',
      limitReserved: 1, limitResetDate: '2026-12-25', ...fields
   })
   releaseJob(job.id)
   return job
}

beforeEach(() => {
   _resetJobRecoveryForTests()
   globalThis.amrender = { githubToken: ['github','pat','FAKE','TEST','TOKEN','0123456789'].join('_'), repo: 'HamzahSk/render' }
})

test('payload job: secret, buffer, dan ukuran berlebih ditolak', () => {
   assert.throws(() => validateJobPayload({ cookie: 'x' }), /secret/)
   assert.throws(() => validateJobPayload({ nested: { apiKey: 'x' } }), /secret/)
   assert.throws(() => validateJobPayload({ media: Buffer.from([1]) }), /buffer/)
   assert.throws(() => validateJobPayload({ text: 'x'.repeat(70000) }), /terlalu besar/)
   assert.deepEqual(validateJobPayload({ url: 'https://example.com', n: 1 }), { url: 'https://example.com', n: 1 })
})

test('create/update/complete persisten di koleksi jobs database', async () => {
   const db = makeDb()
   const job = await createJob(db, {
      type: 'contoh', payload: { url: 'https://example.com/a' },
      chatJid: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net', limitReserved: 1
   })
   assert.equal(getJob(db, job.id).payload.url, 'https://example.com/a')
   await updateJob(db, job.id, { payload: { runId: 42 } })
   assert.equal(getJob(db, job.id).payload.runId, 42)
   assert.equal(listJobs(db).length, 1)
   await completeJob(db, job.id)
   assert.equal(listJobs(db).length, 0)
})

test('recover memanggil handler, job selesai tidak dipulihkan lagi', async () => {
   const db = makeDb(), sock = makeSock()
   const calls = []
   registerJobHandler('contoh', async job => { calls.push(job.id) }, { label: 'contoh' })
   const job = await seedJob(db, { type: 'contoh', payload: {} })
   const summary = await recoverJobs({ db, sock })
   assert.deepEqual(calls, [job.id])
   assert.equal(summary.recovered, 1)
   assert.equal(listJobs(db).length, 0)
   const again = await recoverJobs({ db, sock })
   assert.equal(again.recovered, 0)
   assert.equal(calls.length, 1)
})

test('job yang diklaim proses ini dilewati (reconnect tidak memulihkan ulang)', async () => {
   const db = makeDb(), sock = makeSock()
   let calls = 0
   registerJobHandler('contoh', async () => { calls++ })
   await createJob(db, {
      type: 'contoh', payload: {},
      chatJid: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net'
   }) // tanpa releaseJob = sedang berjalan di proses ini
   const summary = await recoverJobs({ db, sock })
   assert.equal(calls, 0)
   assert.equal(summary.recovered, 0)
   assert.equal(listJobs(db).length, 1)
})

test('kedaluwarsa, attempts habis, handler tidak dikenal: notifikasi + refund', async () => {
   const db = makeDb(), sock = makeSock()
   registerJobHandler('contoh', async () => { throw new Error('tidak boleh dipanggil') }, { maxAttempts: 3 })
   const expired = await seedJob(db, { type: 'contoh', payload: {}, ttlMs: 1000, now: Date.now() - 10000 })
   const exhausted = await seedJob(db, { type: 'contoh', payload: {} })
   exhausted.attempts = 3
   await seedJob(db, { type: 'tidak-ada-handlernya', payload: {} })
   const summary = await recoverJobs({ db, sock })
   assert.equal(summary.failed, 3)
   assert.equal(listJobs(db).length, 0)
   assert.equal(db.getUser('62811@s.whatsapp.net').limit, 7, 'tiga refund masuk')
   assert.ok(sock.sent.some(item => /kedaluwarsa|batas waktu/.test(item.text)))
   assert.ok(sock.sent.every(item => /Limit dikembalikan/.test(item.text)))
   assert.ok(expired.id !== exhausted.id)
})

test('handler gagal: refund + notifikasi, error silent tanpa notifikasi ganda', async () => {
   const db = makeDb(), sock = makeSock()
   registerJobHandler('gagal', async () => { throw new Error('provider mati') }, { label: 'download' })
   registerJobHandler('senyap', async () => {
      throw Object.assign(new Error('sudah diberi tahu'), { silent: true })
   }, { label: 'senyap' })
   await seedJob(db, { type: 'gagal', payload: {} })
   await seedJob(db, { type: 'senyap', payload: {} })
   const summary = await recoverJobs({ db, sock })
   assert.equal(summary.failed, 2)
   assert.equal(db.getUser('62811@s.whatsapp.net').limit, 6)
   assert.equal(sock.sent.length, 1)
   assert.match(sock.sent[0].text, /provider mati/)
})

test('amrender resume: polling run yang sama tanpa dispatch ulang, MP4 terkirim', async () => {
   const db = makeDb(), sock = makeSock()
   const renderCalls = []
   const plugin = createAmrenderPlugin({
      makeClient: () => ({
         inspectPreset: async () => { throw new Error('inspect tidak boleh jalan') },
         renderPreset: async options => {
            renderCalls.push(options)
            return { mp4: Buffer.from([1, 2, 3]), render: { width: 404, height: 720, durationSec: 26 } }
         }
      }),
      uploadMedia: async () => { throw new Error('upload tidak boleh jalan, media sudah ter-upload') }
   })
   registerJobHandler('amrender', plugin.resumeJob, { label: 'render' })
   await seedJob(db, {
      type: 'amrender',
      payload: {
         phase: 'rendering', presetUrl: 'https://alight.link/abc123', res: 720, prefix: '.',
         metadata: {
            url: 'https://alight.link/abc123', title: 'PRESET JJ', width: 1080, height: 1920,
            durationMs: 26400, fps: 60, slotCount: 2, slots: [{ type: 'image' }, { type: 'image' }]
         },
         mediaUrls: ['https://files.catbox.moe/a.jpg', 'https://files.catbox.moe/b.jpg'],
         mediaLocal: 0,
         renderRequestId: 'req-123', renderRunId: 987, renderDispatchedAt: Date.now() - 60000
      }
   })
   const summary = await recoverJobs({ db, sock })
   await plugin.whenIdle()
   assert.equal(summary.recovered, 1)
   assert.equal(renderCalls.length, 1)
   assert.equal(renderCalls[0].runId, 987, 'run lama dilanjutkan')
   assert.equal(renderCalls[0].requestId, 'req-123')
   assert.deepEqual(renderCalls[0].mediaUrls, ['https://files.catbox.moe/a.jpg', 'https://files.catbox.moe/b.jpg'])
   assert.ok(sock.sent.some(item => item.media), 'MP4 terkirim ke chat asal')
   assert.equal(listJobs(db).length, 0, 'job dihapus sesi setelah selesai')
   assert.equal(db.getUser('62811@s.whatsapp.net').limit, 4, 'sukses tidak refund')
})

test('amrender resume sesi kumpul media: media lokal hilang = batal + refund', async () => {
   const db = makeDb(), sock = makeSock()
   const plugin = createAmrenderPlugin({ makeClient: () => ({}), uploadMedia: async () => '' })
   registerJobHandler('amrender', plugin.resumeJob, { label: 'render' })
   await seedJob(db, {
      type: 'amrender',
      payload: {
         phase: 'collecting', presetUrl: 'https://alight.link/abc123', res: 720,
         metadata: { title: 'X', slotCount: 3, durationMs: 1000, slots: [] },
         mediaUrls: [null], mediaLocal: 1
      }
   })
   const summary = await recoverJobs({ db, sock })
   assert.equal(summary.failed, 1)
   assert.equal(db.getUser('62811@s.whatsapp.net').limit, 5)
   assert.ok(sock.sent.some(item => /belum sempat ter-upload/.test(item.text)))
})

test('download sosial resume: resolve ulang dari URL, media terkirim', async () => {
   const db = makeDb(), sock = makeSock()
   registerJobHandler('download-social', resumeSocialDownloadJob, { label: 'download sosial' })
   await seedJob(db, {
      type: 'download-social',
      payload: { url: 'https://www.instagram.com/reel/abc/', options: { type: 'video', format: 'mp4' } }
   })
   const summary = await recoverJobs({
      db, sock,
      Scrap: {
         resolveSocialDownload: async url => ({
            title: 'Reel', media: [{ type: 'video', url: 'https://cdn.example/v.mp4' }]
         })
      },
      Func: {
         sendDownloaderMedia: async (m, s, Func, data) => {
            await s.sendMedia(m.chat, data.media[0].url, data.title, m)
         }
      }
   })
   assert.equal(summary.recovered, 1)
   assert.ok(sock.sent.some(item => item.media === 'https://cdn.example/v.mp4'))
   assert.equal(listJobs(db).length, 0)
})

test('chatgpt resume: prompt dijalankan ulang tanpa potong limit lagi', async () => {
   const savedSecret = globalThis.sessionSecret
   globalThis.sessionSecret = 'fake-test-session-secret-at-least-32-chars'
   try {
      const user = { limit: 4, limitResetDate: '2026-12-25' }
      setChatgptSession(user, '62811@s.whatsapp.net',
         parseChatgptCookies('__Secure-next-auth.session-token=<redacted>; oai-did=fake'))
      const db = makeDb(user), sock = makeSock()
      let chats = 0
      const plugin = createChatgptPlugin({
         createSession: () => ({
            cookies: { toArray: () => [] },
            conversationId: 'conv-1', parentMessageId: 'msg-1',
            chat: async prompt => { chats++; return { text: `Jawaban: ${prompt}`, images: [] } }
         })
      })
      registerJobHandler('chatgpt', plugin.resumeJob, { label: 'ChatGPT' })
      await seedJob(db, {
         type: 'chatgpt',
         payload: { prompt: 'halo', mode: 'chat', prefix: '.', hasAttachment: false }
      })
      const summary = await recoverJobs({ db, sock })
      assert.equal(summary.recovered, 1)
      assert.equal(chats, 1)
      assert.ok(sock.sent.some(item => /Jawaban: halo/.test(item.text)))
      assert.equal(user.limit, 4, 'limit tidak dipotong dua kali')
      assert.equal(listJobs(db).length, 0)
   } finally {
      if (savedSecret === undefined) delete globalThis.sessionSecret
      else globalThis.sessionSecret = savedSecret
   }
})

test('mindgrasp resumeTaskId: hanya polling, tidak membuat task baru', async () => {
   const calls = []
   const fetchImpl = async url => {
      calls.push(String(url))
      return Response.json({ status: 'SUCCESS', result: { summary: 'Ringkasan hasil' } })
   }
   const result = await summarize('', { fetchImpl, resumeTaskId: 'task-abc', pollIntervalMs: 1 })
   assert.equal(result.summary, 'Ringkasan hasil')
   assert.equal(calls.length, 1)
   assert.match(calls[0], /\/public\/task\/status\/task-abc$/)
})

test('mindgrasp onTaskCreated menerima task id provider', async () => {
   const seen = []
   const fetchImpl = async url => {
      if (String(url).includes('/public/task/status/'))
         return Response.json({ status: 'SUCCESS', result: { summary: 'OK' } })
      return Response.json({ task_id: 'task-baru' })
   }
   const result = await summarize('teks materi belajar yang cukup panjang untuk diringkas', {
      fetchImpl, pollIntervalMs: 1, onTaskCreated: async id => { seen.push(id) }
   })
   assert.equal(result.summary, 'OK')
   assert.deepEqual(seen, ['task-baru'])
})
