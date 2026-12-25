import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createAmrenderPlugin, formatSessionCard, parseAmrenderArgs, parseResolutionChoice, resolutionOptions } from '../plugins/maker/amrender.js'
import { amrenderConfig } from '../lib/amrender.js'
import { createAlbumCache } from '../lib/album-cache.js'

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
   slots: [{ type: 'image', startMs: 0 }, { type: 'image', startMs: 10900 }, { type: 'video', startMs: 16400 }],
   xmlFileName: 'preset-jj.xml', ratios: ['9:16'],
   cc: { has: true, layers: 3, coloring: true }, hasAudio: true, creator: 'rnzdzy'
}

const harness = ({ inspectError, renderError, cached = false, cachedMetadata, fitPhoto, fetchMedia, progressEvents = [], editFails = false, progressEditIntervalMs, renderGate, recoveryQueueDelayMs, albumCache } = {}) => {
   let clock = 1_000_000
   const calls = { inspect: 0, render: [], upload: [], fit: [], fetch: [] }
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
            if (renderGate) await renderGate(options, calls.render.length)
            for (const event of progressEvents) {
               if (event.advanceMs) clock += event.advanceMs
               await options.onProgress?.(event)
            }
            if (renderError) throw renderError
            return { mp4: Buffer.from([1, 2, 3]), render: { width: 404, height: 720, durationSec: 26.4, slotsUsed: 3 } }
         }
      }),
      uploadMedia: async (buffer, kind) => {
         calls.upload.push(buffer)
         return `https://uguu.example/media-${calls.upload.length}.${kind === 'audio' ? 'mp3' : 'jpg'}`
      },
      fitPhoto: fitPhoto || (async (buffer, options) => {
         calls.fit.push({ buffer, options })
         return Buffer.from(`processed-${options.mode}`)
      }),
      fetchMedia: fetchMedia || (async url => {
         calls.fetch.push(url)
         return Buffer.from([0xff, 0xd8, 0xff, 0xe0])
      }),
      now: () => clock,
      progressEditIntervalMs,
      recoveryQueueDelayMs,
      setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer },
      clearTimer: () => {},
      albumCache: albumCache || createAlbumCache()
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
      sendList: async (chat, options) => { sent.push({ kind: 'list', chat, options }) },
      sendMedia: async (chat, source, caption) => { sent.push({ kind: 'media', chat, source, caption }) }
   }
   const user = { limit: 5, limitResetDate: '2026-12-25' }
   const setting = cached ? { amrenderPresets: { [PRESET]: { ...(cachedMetadata || metadata), cachedAt: 1 } } } : {}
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
         sock, db, user, setting, isPartner: false, isPremium: true, isOwner: false, isPrefix: '.', command: 'amrender', text, ...extra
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
   assert.deepEqual(parseAmrenderArgs(`${PRESET} --res 1080`, config), { res: 1080, resExplicit: true, rest: [PRESET] })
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
   assert.match(h.allText(), /0\/3 terpasang/)
   assert.match(h.allText(), /preset-jj\.xml/)
   assert.match(h.allText(), /3 layer CC \+ Efek Coloring/)
   assert.match(h.allText(), /tampil 10\.9s/)
   assert.equal(h.user.limit, 4)

   const first = await h.sendMedia()
   assert.match(first.replies.join('\n'), /1\/3/)
   const second = await h.sendMedia()
   assert.match(second.replies.join('\n'), /2\/3/)

   await h.run('render')
   assert.match(h.allText(), /pilih resolusi ekspor/)
   assert.ok(h.sent.some(item => item.kind === 'list'), 'list interaktif resolusi')
   await h.passive.run(h.message({ body: '2', text: '2' }), { sock: h.sock })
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
   await h.sendMedia()
   await h.run('render') // preselect --res sesuai tier: langsung render
   await h.plugin.whenIdle()
   assert.equal(h.calls.render[0].res, 1080)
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
   await renderFail.run('2')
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
   await h.run('2')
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
   await h.run('2')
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
   await h.run('2')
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
   await h.run('2')
   await h.plugin.whenIdle()
   const progressEdits = h.sent.filter(item => item.kind === 'edit' && /Tahap: Render video/.test(item.text))
   assert.equal(progressEdits.length, 1)
})

test('kartu metadata: baris opsional hilang bila data tidak ada', () => {
   const bare = { ...metadata, xmlFileName: null, ratios: [], cc: null, hasAudio: null, creator: null,
      slots: metadata.slots.map(({ type }) => ({ type })) }
   const card = formatSessionCard({
      metadata: bare, media: [], audio: null, prefix: '.', tier: 'premium',
      config: amrenderConfig(globalThis.amrender)
   })
   assert.match(card, /ᴘʀᴇsᴇᴛ : \*PRESET JJ\*/)
   assert.match(card, /1 rasio \(9:16\)/, 'rasio diturunkan dari dimensi')
   assert.doesNotMatch(card, /ᴄᴄ|Creator|preset-jj\.xml|\(tampil/)
})

test('resolutionOptions/parseResolutionChoice per tier', () => {
   const config = amrenderConfig(globalThis.amrender)
   assert.deepEqual(resolutionOptions('free', config), [{ res: 480, fps: 30 }])
   assert.deepEqual(resolutionOptions('premium', config).map(o => o.res), [480, 720, 1080])
   const owner = resolutionOptions('owner', config)
   assert.ok(owner.some(o => o.res === 1080 && o.fps === 60))
   assert.deepEqual(parseResolutionChoice('2', owner), { res: 720, fps: 30 })
   assert.deepEqual(parseResolutionChoice('1080@60', owner), { res: 1080, fps: 60 })
   assert.equal(parseResolutionChoice('1080@60', resolutionOptions('premium', config)), null)
   assert.equal(parseResolutionChoice('halo', owner), null)
})

test('free: --res 1080 diturunkan 480 + gas langsung render tanpa pilihan', async () => {
   const h = harness({ cached: true })
   const free = { isPremium: false }
   const start = await h.run(`${PRESET} --res 1080`, h.message(), free)
   assert.match(start.replies.join('\n'), /terkunci di \*480p\*/)
   await h.sendMedia()
   await h.passive.run(h.message({ body: 'gas', text: 'gas' }), { sock: h.sock })
   await h.plugin.whenIdle()
   assert.equal(h.calls.render.length, 1)
   assert.equal(h.calls.render[0].res, 480)
   assert.equal(h.calls.render[0].fps, 30)
   assert.match(h.allText(), /free terkunci/)
})

test('owner: pilihan fps 60 diteruskan ke render', async () => {
   const h = harness({ cached: true })
   await h.run(PRESET, h.message(), { isOwner: true, isPremium: true, isPartner: true })
   await h.sendMedia()
   await h.run('gas')
   assert.match(h.allText(), /1080p @60fps \(owner\)/)
   await h.passive.run(h.message({ body: '1080@60', text: '1080@60' }), { sock: h.sock })
   await h.plugin.whenIdle()
   assert.equal(h.calls.render[0].res, 1080)
   assert.equal(h.calls.render[0].fps, 60)
})

test('add via quote media lama + audio pengganti; tanpa sesi tidak mengganggu', async () => {
   const h = harness({ cached: true })
   // Tanpa sesi: add/gas pasif diam saja.
   const stray = h.message({ body: 'add', text: 'add' })
   await h.passive.run(stray, { sock: h.sock })
   assert.equal(stray.replies.length, 0)
   await h.run(PRESET)
   const quotedImage = {
      type: 'imageMessage', mimetype: 'image/jpeg',
      download: async () => Buffer.from([0xff, 0xd8, 0xff])
   }
   const addMsg = h.message({ body: 'add', text: 'add', quoted: quotedImage })
   await h.passive.run(addMsg, { sock: h.sock })
   assert.match(addMsg.replies.join('\n'), /1\/3 terpasang/)
   const quotedAudio = {
      type: 'audioMessage', mimetype: 'audio/mpeg',
      download: async () => Buffer.from([0x49, 0x44, 0x33])
   }
   const addAudio = h.message({ body: 'add', text: 'add', quoted: quotedAudio })
   await h.passive.run(addAudio, { sock: h.sock })
   assert.match(addAudio.replies.join('\n'), /Audio pengganti terpasang/)
   await h.run('render')
   await h.run('1')
   await h.plugin.whenIdle()
   assert.match(h.calls.render[0].audioUrl, /\.mp3$/)
   assert.equal(h.calls.render[0].mediaUrls.length, 1)
})

test('audio langsung saat sesi aktif jadi pengganti, bukan slot', async () => {
   const h = harness({ cached: true })
   await h.run(PRESET)
   const vn = h.message({
      type: 'audioMessage', msg: { mimetype: 'audio/ogg; codecs=opus' },
      download: async () => Buffer.from([1, 2, 3])
   })
   await h.passive.run(vn, { sock: h.sock })
   assert.match(vn.replies.join('\n'), /Audio pengganti/)
   assert.match(vn.replies.join('\n'), /0\/3 terpasang/)
})

// --- Antrean render global berprioritas ---
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
   let resolve
   const promise = new Promise(res => { resolve = res })
   return { promise, resolve }
}

// Mulai sesi sampai konfirmasi render untuk user tertentu (preset di-cache
// agar tidak inspect). tier: free langsung gas; premium/owner pakai
// preselect --res agar langsung antre/jalan.
const startConfirmed = async (h, { sender, tier = 'free', url = PRESET }) => {
   h.setting.amrenderPresets ||= {}
   h.setting.amrenderPresets[url] = { ...metadata, url, cachedAt: 1 }
   const user = { limit: 5, limitResetDate: '2026-12-25' }
   const extra = {
      user,
      isPremium: tier !== 'free',
      isPartner: tier === 'owner',
      isOwner: tier === 'owner'
   }
   const msg = () => h.message({ sender, chat: sender })
   await h.run(tier === 'free' ? url : `${url} --res 720`, msg(), extra)
   await h.passive.run(h.message({
      sender, chat: sender, type: 'imageMessage', msg: { mimetype: 'image/jpeg' },
      download: async () => Buffer.from([0xff, 0xd8, 0xff])
   }), { sock: h.sock })
   await h.run('gas', msg(), extra)
   await tick()
   return { user, msg, extra }
}

test('antrean global: slot penuh antre + posisi tampil, premium menyalip free, FIFO sesama tier', async () => {
   globalThis.amrender = { ...globalThis.amrender, maxConcurrentRenders: 1 }
   const gates = []
   const h = harness({
      cached: true, progressEditIntervalMs: 0,
      renderGate: () => { const gate = deferred(); gates.push(gate); return gate.promise }
   })
   const url = name => `https://alight.link/${name}`
   await startConfirmed(h, { sender: 'a@s.whatsapp.net', url: url('aaaa') }) // jalan
   assert.equal(h.calls.render.length, 1)
   await startConfirmed(h, { sender: 'b@s.whatsapp.net', url: url('bbbb') }) // antre free
   await startConfirmed(h, { sender: 'c@s.whatsapp.net', url: url('cccc') }) // antre free
   assert.match(h.allText(), /ke-1 dari 1/)
   assert.match(h.allText(), /ke-2 dari 2/)
   await startConfirmed(h, { sender: 'd@s.whatsapp.net', tier: 'premium', url: url('dddd') })
   await startConfirmed(h, { sender: 'e@s.whatsapp.net', tier: 'premium', url: url('eeee') })
   assert.equal(h.calls.render.length, 1, 'belum ada yang menyela render berjalan')
   assert.deepEqual(h.plugin.renderQueue.map(s => s.sender),
      ['d@s.whatsapp.net', 'e@s.whatsapp.net', 'b@s.whatsapp.net', 'c@s.whatsapp.net'],
      'premium di depan (FIFO), lalu free FIFO')
   assert.match(h.allText(), /ke-1 dari 3/, 'premium pertama tampil posisi 1')
   assert.match(h.allText(), /ke-3 dari 4/, 'free tersalip posisinya diperbarui jujur')
   // Lepas satu-satu: urutan render harus A, D, E, B, C.
   for (let i = 0; i < 5; i++) { gates[i].resolve(); await tick(); await tick() }
   await h.plugin.whenIdle()
   assert.deepEqual(h.calls.render.map(call => call.presetUrl),
      [url('aaaa'), url('dddd'), url('eeee'), url('bbbb'), url('cccc')])
   assert.equal(h.plugin.renderQueue.length, 0)
})

test('owner bebas tanpa antre dan tidak memakan slot global', async () => {
   globalThis.amrender = { ...globalThis.amrender, maxConcurrentRenders: 1 }
   const gates = []
   const h = harness({
      cached: true, progressEditIntervalMs: 0,
      renderGate: () => { const gate = deferred(); gates.push(gate); return gate.promise }
   })
   await startConfirmed(h, { sender: 'a@s.whatsapp.net', url: 'https://alight.link/aaaa' })
   await startConfirmed(h, { sender: 'b@s.whatsapp.net', url: 'https://alight.link/bbbb' })
   assert.equal(h.calls.render.length, 1)
   await startConfirmed(h, { sender: 'owner@s.whatsapp.net', tier: 'owner', url: 'https://alight.link/oooo' })
   assert.equal(h.calls.render.length, 2, 'owner langsung jalan meski slot penuh')
   assert.deepEqual(h.plugin.renderQueue.map(s => s.sender), ['b@s.whatsapp.net'],
      'antrean user lain tidak berubah oleh owner')
   gates[1].resolve() // owner selesai: slot global tetap dipakai A, B tetap antre
   await tick(); await tick()
   assert.equal(h.calls.render.length, 2)
   gates[0].resolve()
   await tick(); await tick()
   assert.equal(h.calls.render.length, 3, 'B jalan setelah A selesai')
   gates[2].resolve()
   await h.plugin.whenIdle()
})

test('batal saat antre: refund dan posisi di belakang naik ter-update', async () => {
   globalThis.amrender = { ...globalThis.amrender, maxConcurrentRenders: 1 }
   const gates = []
   const h = harness({
      cached: true, progressEditIntervalMs: 0,
      renderGate: () => { const gate = deferred(); gates.push(gate); return gate.promise }
   })
   await startConfirmed(h, { sender: 'a@s.whatsapp.net', url: 'https://alight.link/aaaa' })
   const b = await startConfirmed(h, { sender: 'b@s.whatsapp.net', url: 'https://alight.link/bbbb' })
   await startConfirmed(h, { sender: 'c@s.whatsapp.net', url: 'https://alight.link/cccc' })
   assert.equal(b.user.limit, 4)
   const cancel = await h.run('batal', b.msg(), b.extra)
   assert.match(cancel.replies.join('\n'), /dibatalkan/)
   assert.equal(b.user.limit, 5, 'limit antre yang batal direfund')
   assert.deepEqual(h.plugin.renderQueue.map(s => s.sender), ['c@s.whatsapp.net'])
   const cEdits = h.sent.filter(item => item.chat === 'c@s.whatsapp.net' &&
      /ke-1 dari 1/.test(item.text || ''))
   assert.ok(cEdits.length, 'posisi C naik ke 1 dan ditampilkan')
   gates[0].resolve()
   await tick(); await tick()
   gates[1].resolve()
   await h.plugin.whenIdle()
})

test('pemulihan antrean setelah restart: urut prioritas + waktu masuk, posisi tampil lagi', async () => {
   globalThis.amrender = { ...globalThis.amrender, maxConcurrentRenders: 1 }
   const gates = []
   const h = harness({
      cached: true, progressEditIntervalMs: 0, recoveryQueueDelayMs: 0,
      renderGate: () => { const gate = deferred(); gates.push(gate); return gate.promise }
   })
   const users = new Map()
   const db = {
      jobs: new Map(), requestWrite: () => {},
      getUser: sender => users.get(sender) || users.set(sender, { limit: 4, limitResetDate: '2026-12-25' }).get(sender),
      getSetting: () => ({})
   }
   const job = (sender, tier, queuedAt, name) => ({
      id: `job-${name}`, type: 'amrender', chatJid: sender, sender,
      limitReserved: 1, limitResetDate: '2026-12-25', createdAt: queuedAt,
      payload: {
         phase: 'queued', presetUrl: `https://alight.link/${name}`,
         res: tier === 'free' ? 480 : 720, fps: 30, tier, queuedAt, prefix: '.',
         metadata: { ...metadata, url: `https://alight.link/${name}` },
         mediaUrls: ['https://files.catbox.moe/a.jpg'], mediaLocal: 0
      }
   })
   // Dipulihkan paralel dengan urutan acak; antrean harus tetap terurut.
   await Promise.all([
      h.plugin.resumeJob(job('b@s.whatsapp.net', 'free', 2000, 'bbbb'), { db, sock: h.sock }),
      h.plugin.resumeJob(job('d@s.whatsapp.net', 'premium', 3000, 'dddd'), { db, sock: h.sock }),
      h.plugin.resumeJob(job('c@s.whatsapp.net', 'free', 1000, 'cccc'), { db, sock: h.sock })
   ])
   assert.deepEqual(h.plugin.renderQueue.map(s => s.sender),
      ['d@s.whatsapp.net', 'c@s.whatsapp.net', 'b@s.whatsapp.net'])
   assert.match(h.allText(), /masuk lagi ke antrean global/)
   assert.match(h.allText(), /ke-1 dari 3/, 'posisi hasil pemulihan ditampilkan')
   for (const timer of h.timers.filter(timer => timer.ms === 0)) timer.fn() // jeda pemulihan lewat
   await tick()
   assert.equal(h.calls.render.length, 1)
   assert.equal(h.calls.render[0].presetUrl, 'https://alight.link/dddd', 'premium jalan duluan')
   for (let i = 0; i < 3; i++) { gates[i].resolve(); await tick(); await tick() }
   await h.plugin.whenIdle()
   assert.deepEqual(h.calls.render.map(call => call.presetUrl),
      ['https://alight.link/dddd', 'https://alight.link/cccc', 'https://alight.link/bbbb'])
})

// --- Mode foto (crop/fit/blur/normal) ---
test('mode foto: default normal di kartu, passive mode blur mengubah sesi + list interaktif', async () => {
   const h = harness({ cached: true })
   // Tanpa sesi: passive mode diam saja, tidak mengganggu chat biasa.
   const stray = h.message({ body: 'mode blur', text: 'mode blur' })
   await h.passive.run(stray, { sock: h.sock })
   assert.equal(stray.replies.length, 0)

   await h.run(PRESET)
   assert.match(h.allText(), /ᴍᴏᴅᴇ ғᴏᴛᴏ : \*normal \(apa adanya\)\*/, 'default normal tampil di kartu')
   const session = h.plugin.sessions.get('62811@s.whatsapp.net')
   assert.equal(session.photoMode, 'normal')

   const modeMsg = h.message({ body: 'mode blur', text: 'mode blur' })
   await h.passive.run(modeMsg, { sock: h.sock })
   assert.equal(session.photoMode, 'blur')
   assert.match(h.allText(), /Mode foto: \*blur \(utuh \+ latar blur\)\*/)
   assert.match(h.allText(), /ᴍᴏᴅᴇ ғᴏᴛᴏ : \*blur/, 'mode aktif tampil di kartu sesi')

   await h.run('mode')
   const list = h.sent.find(item => item.kind === 'list' && /Mode foto/.test(JSON.stringify(item.options)))
   assert.ok(list, 'list interaktif mode foto')
   assert.match(JSON.stringify(list.options), /amrender mode crop/)

   const bad = await h.run('mode acak')
   assert.match(bad.replies.join('\n'), /tidak dikenal/)
   assert.equal(session.photoMode, 'blur', 'mode tidak dikenal tidak mengubah sesi')

   const status = await h.run('status')
   assert.match(status.replies.join('\n'), /Mode foto: \*blur/)
})

test('mode foto diterapkan saat render ke foto saja; video apa adanya', async () => {
   const h = harness({ cached: true })
   await h.run(`${PRESET} --res 720`)
   await h.sendMedia() // foto slot 1
   await h.sendMedia(h.message({
      type: 'videoMessage', msg: { mimetype: 'video/mp4' },
      download: async () => Buffer.from([0, 0, 0, 24])
   }))
   // Mode diganti SETELAH media terkirim: tetap berlaku.
   await h.run('mode crop')
   await h.run('render')
   await h.plugin.whenIdle()
   assert.equal(h.calls.fit.length, 1, 'hanya foto yang diproses')
   assert.equal(h.calls.fit[0].options.mode, 'crop')
   assert.equal(h.calls.fit[0].options.ratio.width, 1080)
   assert.equal(h.calls.fetch.length, 1, 'foto asli diunduh dari URL uploader untuk diproses')
   assert.equal(h.calls.render.length, 1)
   // URL render: hasil proses untuk foto, URL asli untuk video.
   assert.equal(h.calls.render[0].mediaUrls[0], 'https://uguu.example/media-3.jpg')
   assert.equal(h.calls.render[0].mediaUrls[1], 'https://uguu.example/media-2.jpg')
   assert.ok(h.calls.upload.some(buffer => buffer.toString() === 'processed-crop'))
})

test('mode foto gagal diproses: foto asli dipakai, render tetap jalan + catatan', async () => {
   const h = harness({
      cached: true,
      fitPhoto: async () => { throw new Error('sharp gagal') }
   })
   await h.run(`${PRESET} --res 720`)
   await h.sendMedia()
   await h.passive.run(h.message({ body: 'mode fit', text: 'mode fit' }), { sock: h.sock })
   await h.run('render')
   await h.plugin.whenIdle()
   assert.equal(h.calls.render.length, 1, 'render tidak digagalkan')
   assert.equal(h.calls.render[0].mediaUrls[0], 'https://uguu.example/media-1.jpg', 'URL foto asli')
   assert.match(h.allText(), /gagal disesuaikan modenya; foto asli dipakai/)
})

test('rasio preset tidak terbaca: mode crop/fit/blur ditolak jujur', async () => {
   const noRatio = { ...metadata, width: null, height: null, ratios: [] }
   const h = harness({ cached: true, cachedMetadata: noRatio })
   await h.run(PRESET)
   const session = h.plugin.sessions.get('62811@s.whatsapp.net')
   const msg = h.message({ body: 'mode blur', text: 'mode blur' })
   await h.passive.run(msg, { sock: h.sock })
   assert.match(msg.replies.join('\n'), /Rasio preset ini tidak terbaca/)
   assert.equal(session.photoMode, 'normal', 'mode lama dipertahankan')
})

test('mode foto ikut payload job dan dipulihkan setelah restart', async () => {
   const h = harness({ cached: true })
   const db = {
      jobs: new Map(),
      requestWrite: () => {},
      getUser: () => ({ limit: 5, limitResetDate: '2026-12-25' }),
      getSetting: () => ({})
   }
   const result = await h.plugin.resumeJob({
      id: 'job-mode', type: 'amrender', chatJid: '62811@s.whatsapp.net',
      sender: '62811@s.whatsapp.net', limitReserved: 1,
      limitResetDate: '2026-12-25', createdAt: 1000,
      payload: {
         phase: 'collecting', presetUrl: PRESET, res: 720, fps: 30,
         tier: 'premium', prefix: '.', photoMode: 'blur', metadata,
         mediaUrls: ['https://files.catbox.moe/a.jpg'], mediaKinds: ['image'], mediaLocal: 0
      }
   }, { db, sock: h.sock })
   assert.deepEqual(result, { keepJob: true })
   const session = h.plugin.sessions.get('62811@s.whatsapp.net')
   assert.equal(session.photoMode, 'blur')
   assert.equal(session.media[0].kind, 'image')
   assert.match(h.allText(), /ᴍᴏᴅᴇ ғᴏᴛᴏ : \*blur/, 'kartu pemulihan menampilkan mode')
})

test('quote album + add: anak foto/video masuk sampai slot; album tak dikenal jujur', async () => {
   const albums = createAlbumCache()
   const chat = '62811@s.whatsapp.net'
   const child = (id, type) => albums.record({
      chat, parentId: 'ALBUM-AM', childId: id,
      source: {
         type, mimetype: type === 'videoMessage' ? 'video/mp4' : 'image/jpeg',
         msg: { mimetype: type === 'videoMessage' ? 'video/mp4' : 'image/jpeg' },
         download: async () => Buffer.from([0xff, 0xd8, 0xff])
      }
   })
   child('a1', 'imageMessage')
   child('a2', 'videoMessage')
   child('a3', 'imageMessage')
   child('a4', 'imageMessage') // melebihi 3 slot
   const h = harness({ cached: true, albumCache: albums })
   await h.run(PRESET)
   const addMsg = h.message({
      body: 'add', text: 'add',
      quoted: {
         type: 'albumMessage', id: 'ALBUM-AM', chat,
         expectedImageCount: 3, expectedVideoCount: 1, download: null
      }
   })
   await h.passive.run(addMsg, { sock: h.sock })
   const replies = addMsg.replies.join('\n')
   assert.match(replies, /Album: \*3 media masuk\*/)
   assert.match(replies, /1 media dilewati karena slot sudah penuh/)
   assert.match(replies, /Slot sekarang 3\/3/)
   const session = h.plugin.sessions.get(chat)
   assert.deepEqual(session.media.map(entry => entry.kind), ['image', 'video', 'image'])
   assert.equal(h.calls.upload.length, 3)

   // Album tak dikenal lewat subcommand berprefix: pesan jujur.
   const unknown = h.message({
      quoted: { type: 'albumMessage', id: 'ALBUM-LAMA', chat, expectedImageCount: 2, download: null }
   })
   await h.run('add', unknown)
   assert.match(unknown.replies.join('\n'), /tidak ada di ingatan bot/)
   assert.match(unknown.replies.join('\n'), /sebelum bot online\/restart/)
   assert.equal(session.media.length, 3)
})
