import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createAmrenderPlugin, parseAmrenderArgs } from '../plugins/maker/amrender.js'
import { amrenderConfig } from '../lib/amrender.js'

const PRESET = 'https://alight.link/abc123'
const savedConfig = globalThis.amrender
beforeEach(() => {
   globalThis.amrender = { githubToken: 'github_pat_FAKE-TEST-TOKEN-0123456789', repo: 'HamzahSk/render' }
})
afterEach(() => {
   if (savedConfig === undefined) delete globalThis.amrender
   else globalThis.amrender = savedConfig
})

const metadata = {
   url: PRESET, title: 'PRESET JJ', width: 1080, height: 1920,
   durationMs: 26400, fps: 60, slotCount: 3,
   slots: [{ type: 'image' }, { type: 'image' }, { type: 'video' }]
}

const harness = ({ inspectError, renderError, cached = false, progressEvents = [], editFails = false, progressEditIntervalMs } = {}) => {
   let clock = 1_000_000
   const calls = { inspect: 0, render: [], upload: [] }
   const timers = []
   const plugin = createAmrenderPlugin({
      makeClient: () => ({
         inspectPreset: async () => {
            calls.inspect++
            if (inspectError) throw inspectError
            return metadata
         },
         renderPreset: async options => {
            calls.render.push(options)
            for (const event of progressEvents) {
               if (event.advanceMs) clock += event.advanceMs
               await options.onProgress?.(event)
            }
            if (renderError) throw renderError
            return { mp4: Buffer.from([1, 2, 3]), render: { width: 404, height: 720, durationSec: 26.4, slotsUsed: 3 } }
         }
      }),
      uploadMedia: async buffer => {
         calls.upload.push(buffer)
         return `https://uguu.example/media-${calls.upload.length}.jpg`
      },
      now: () => clock,
      progressEditIntervalMs,
      setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer },
      clearTimer: () => {}
   })
   const [command, passive] = plugin.handlers
   const sent = []
   let messageSeq = 0
   const sock = {
      sendText: async (chat, text) => {
         sent.push({ kind: 'text', chat, text })
         return { key: { id: `progress-${++messageSeq}`, remoteJid: chat, fromMe: true } }
      },
      sendMessage: async (chat, content) => {
         if (editFails) throw new Error('edit ditolak client')
         sent.push({ kind: 'edit', chat, text: content.text, edit: content.edit })
         return { key: content.edit }
      },
      sendButton: async (chat, options) => { sent.push({ kind: 'button', chat, options }) },
      sendMedia: async (chat, source, caption) => { sent.push({ kind: 'media', chat, source, caption }) }
   }
   const user = { limit: 5, limitResetDate: '2026-12-25' }
   const setting = cached ? { amrenderPresets: { [PRESET]: { ...metadata, cachedAt: 1 } } } : {}
   const db = { requestWrite: () => {} }
   const message = (overrides = {}) => {
      const replies = []
      return {
         chat: '62811@s.whatsapp.net', sender: '62811@s.whatsapp.net',
         reply: async text => { replies.push(String(text)) },
         react: async () => {},
         replies,
         ...overrides
      }
   }
   const run = async (text, m = message(), extra = {}) => {
      await command.run(m, {
         sock, db, user, setting, isPartner: false, isPrefix: '.', command: 'amrender', text, ...extra
      })
      return m
   }
   const sendMedia = async (m = message({
      type: 'imageMessage', msg: { mimetype: 'image/jpeg' },
      download: async () => Buffer.from([0xff, 0xd8, 0xff])
   })) => {
      await passive.run(m, { sock })
      return m
   }
   const allText = () => JSON.stringify(sent)
   return { plugin, command, passive, calls, timers, sent, sock, user, setting, message, run, sendMedia, allText, advance: ms => { clock += ms } }
}

test('parseAmrenderArgs: --res dan penolakan opsi asing', () => {
   const config = amrenderConfig(globalThis.amrender)
   assert.deepEqual(parseAmrenderArgs(`${PRESET} --res 1080`, config), { res: 1080, rest: [PRESET] })
   assert.equal(parseAmrenderArgs(PRESET, config).res, 720)
   assert.throws(() => parseAmrenderArgs(`${PRESET} --res 4000`, config), /320–1080/)
   assert.throws(() => parseAmrenderArgs(`${PRESET} --cepat`, config), /tidak dikenal/)
})

test('belum dikonfigurasi: jawaban jujur, limit tidak dipotong', async () => {
   globalThis.amrender = {}
   const h = harness()
   const m = await h.run(PRESET)
   assert.match(m.replies.join('\n'), /belum diatur owner/)
   assert.equal(h.user.limit, 5)
})

test('URL bukan Alight ditolak tanpa potong limit', async () => {
   const h = harness()
   const m = await h.run('https://evil.example/preset')
   assert.match(m.replies.join('\n'), /alight\.link/)
   assert.equal(h.user.limit, 5)
})

test('alur penuh: inspect, cache, kumpul media, progres, konfirmasi kurang, MP4 terkirim', async () => {
   const h = harness()
   const m = await h.run(PRESET)
   assert.match(h.allText(), /Mengecek preset/)
   await h.plugin.whenIdle()
   assert.equal(h.calls.inspect, 1)
   assert.ok(h.setting.amrenderPresets[PRESET], 'metadata masuk cache database')
   assert.match(h.allText(), /butuh \*3 media\*/)
   assert.equal(h.user.limit, 4)

   const first = await h.sendMedia()
   assert.match(first.replies.join('\n'), /1\/3/)
   const second = await h.sendMedia()
   assert.match(second.replies.join('\n'), /2\/3/)

   await h.run('render')
   await h.plugin.whenIdle()
   assert.equal(h.calls.upload.length, 2)
   assert.equal(h.calls.render.length, 1)
   assert.equal(h.calls.render[0].mediaUrls.length, 2)
   assert.equal(h.calls.render[0].res, 720)
   assert.ok(h.sent.some(item => item.kind === 'media'), 'MP4 dikirim sebagai video')
   assert.equal(h.user.limit, 4, 'render sukses tetap 1 limit')
   assert.equal(h.plugin.sessions.size, 0)
})

test('preset dari cache: tanpa inspect, langsung minta media', async () => {
   const h = harness({ cached: true })
   await h.run(`${PRESET} --res 1080`)
   assert.equal(h.calls.inspect, 0)
   assert.match(h.allText(), /PRESET JJ/)
   assert.match(h.allText(), /tinggi 1080px/)
})

test('batal dan kedaluwarsa mengembalikan limit', async () => {
   const h = harness({ cached: true })
   await h.run(PRESET)
   assert.equal(h.user.limit, 4)
   const m = await h.run('batal')
   assert.match(m.replies.join('\n'), /dibatalkan/)
   assert.equal(h.user.limit, 5)

   await h.run(PRESET)
   assert.equal(h.user.limit, 4)
   await h.timers.at(-1).fn() // picu timer kedaluwarsa
   await h.plugin.whenIdle()
   assert.match(h.allText(), /kedaluwarsa/)
   assert.equal(h.user.limit, 5)
   assert.equal(h.plugin.sessions.size, 0)
})

test('inspect gagal dan render gagal: limit direfund, pesan jujur', async () => {
   const inspectFail = harness({ inspectError: new Error('preset tidak ditemukan') })
   await inspectFail.run(PRESET)
   await inspectFail.plugin.whenIdle()
   assert.match(inspectFail.allText(), /Gagal mengecek preset/)
   assert.equal(inspectFail.user.limit, 5)

   const renderFail = harness({ cached: true, renderError: new Error('workflow gagal') })
   await renderFail.run(PRESET)
   await renderFail.sendMedia()
   await renderFail.run('render')
   await renderFail.plugin.whenIdle()
   assert.match(renderFail.allText(), /Render gagal/)
   assert.equal(renderFail.user.limit, 5)
})

test('satu sesi per user dan konfirmasi tanpa media ditolak', async () => {
   const h = harness({ cached: true })
   await h.run(PRESET)
   const again = await h.run(PRESET)
   assert.match(again.replies.join('\n'), /sesi render aktif/)
   const confirm = await h.run('render')
   assert.match(confirm.replies.join('\n'), /minimal 1 foto\/video/)
   const status = await h.run('status')
   assert.match(status.replies.join('\n'), /menunggu media \(0\/3\)/)
})

test('partner bebas limit; limit habis ditolak', async () => {
   const partner = harness({ cached: true })
   await partner.run(PRESET, partner.message(), { isPartner: true })
   assert.equal(partner.user.limit, 5)

   const broke = harness({ cached: true })
   broke.user.limit = 0
   const m = await broke.run(PRESET)
   assert.match(m.replies.join('\n'), /Limit tidak cukup/)
   assert.equal(broke.plugin.sessions.size, 0)
})

test('progres render: satu pesan di-edit, ter-throttle, hanya saat berubah', async () => {
   const running = (step, elapsedMs, extra = {}) => ({
      phase: 'running', runStatus: 'in_progress', conclusion: null,
      currentStep: step, completedSteps: 5, totalSteps: 12, elapsedMs, ...extra
   })
   const h = harness({
      cached: true,
      progressEvents: [
         running('Install ffmpeg + library EGL/GLES + xvfb (render headless)', 5000),
         // Masih dalam jendela throttle 12 detik dari pesan awal: dilewati.
         running('Render MP4', 8000, { advanceMs: 8000 }),
         // Lewat throttle: di-edit.
         running('Render MP4', 21000, { advanceMs: 13000 }),
         // Lewat throttle lagi: update berikutnya di-edit.
         running('Upload hasil', 34000, { advanceMs: 13000 })
      ]
   })
   await h.run(PRESET)
   await h.sendMedia()
   await h.run('render')
   await h.plugin.whenIdle()
   const edits = h.sent.filter(item => item.kind === 'edit')
   assert.equal(edits.length, 3, 'dua edit progres ter-throttle + satu edit akhir')
   assert.match(edits[0].text, /Tahap: Render video/)
   assert.match(edits[0].text, /▰/)
   assert.match(edits[1].text, /Tahap: Upload hasil/)
   assert.match(edits[2].text, /selesai dalam/)
   assert.ok(edits.every(edit => edit.edit.id === edits[0].edit.id), 'pesan yang sama di-edit')
   assert.ok(h.sent.some(item => item.kind === 'media'), 'video tetap dikirim setelah edit akhir')
   assert.equal(h.user.limit, 4)
})

test('edit pesan gagal: render tetap jalan, pesan akhir jadi pesan baru', async () => {
   const h = harness({
      cached: true, editFails: true,
      progressEvents: [{
         phase: 'running', runStatus: 'in_progress', conclusion: null,
         currentStep: 'Render MP4', completedSteps: 9, totalSteps: 12,
         elapsedMs: 60000, advanceMs: 60000
      }]
   })
   await h.run(PRESET)
   await h.sendMedia()
   await h.run('render')
   await h.plugin.whenIdle()
   assert.ok(h.sent.some(item => item.kind === 'media'), 'MP4 tetap terkirim')
   assert.ok(h.sent.some(item => item.kind === 'text' && /selesai dalam/.test(item.text)),
      'ringkasan akhir jatuh ke pesan baru')
   assert.equal(h.user.limit, 4)
})

test('render gagal: pesan progres di-edit jadi gagal, limit direfund', async () => {
   const h = harness({ cached: true, renderError: new Error('workflow gagal') })
   await h.run(PRESET)
   await h.sendMedia()
   await h.run('render')
   await h.plugin.whenIdle()
   const edits = h.sent.filter(item => item.kind === 'edit')
   assert.match(edits.at(-1).text, /Render gagal/)
   assert.equal(h.user.limit, 5)
})

test('progres sama persis tidak di-edit ulang (interval 0)', async () => {
   const event = {
      phase: 'running', runStatus: 'in_progress', conclusion: null,
      currentStep: 'Render MP4', completedSteps: 9, totalSteps: 12, elapsedMs: 0
   }
   const h = harness({ cached: true, progressEditIntervalMs: 0, progressEvents: [event, event, event] })
   await h.run(PRESET)
   await h.sendMedia()
   await h.run('render')
   await h.plugin.whenIdle()
   const progressEdits = h.sent.filter(item => item.kind === 'edit' && /Tahap: Render video/.test(item.text))
   assert.equal(progressEdits.length, 1)
})
