// Regresi audit preflight 6cdcece: event tombol basi, job orang lain di
// grup, pola tombol amrender render, dan urutan passive (chatgpt-auto /
// auto-download / auto-sticker tidak boleh memakan pesan milik sesi
// render/learn yang aktif; dua sesi render sekaligus tidak ditebak).
import '../config.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
   classifyButtonCommand, clearButtonEvents, formatFeatureSessionsContext,
   getActiveFeatureSessions, guardDuplicateFeatureCommand,
   recordButtonEvent, registerFeatureSessionProvider
} from '../lib/feature-sessions.js'
import { createCapcutPlugin } from '../plugins/maker/capcut.js'
import { createAmrenderPlugin } from '../plugins/maker/amrender.js'
import { createChatgptPlugin } from '../plugins/ai/chatgpt.js'
import autoDownload from '../plugins/download/_auto-download.js'
import autoSticker from '../plugins/group/_auto-sticker.js'

const setting = { prefixes: ['R'], autoDownload: true }
const tap = (chat, sender, id) => recordButtonEvent({
   chat, sender, fromMe: false, type: 'interactiveResponseMessage',
   msg: { nativeFlowResponseMessage: { name: 'quick_reply', paramsJson: JSON.stringify({ id }) } }
}, { setting })

const freshRenderProviders = () => {
   const capcut = createCapcutPlugin()
   const amrender = createAmrenderPlugin()
   registerFeatureSessionProvider('capcut-render', capcut.featureSessionInfo)
   registerFeatureSessionProvider('amrender', amrender.featureSessionInfo)
   return { capcut, amrender }
}
const capcutSession = (chat, state, photos = []) => ({
   sender: chat, chat, state, templateId: '7603763810632994101',
   detail: { title: '2 KLIP KECE', photoSlots: 2 }, photos,
   photoMode: 'normal', prefix: 'R'
})
const amrenderSession = (chat, state, media = []) => ({
   sender: chat, chat, state, presetUrl: 'https://alight.link/x',
   metadata: { title: 'Preset JJ', slotCount: 3 }, media,
   photoMode: 'normal', tier: 'premium', config: { maxRes: 1080 }
})

test('klasifikasi tombol: cari/search/jawab bukan task, amrender render/gas task', () => {
   assert.equal(classifyButtonCommand('Rcapcut cari jedag', setting).startsTask, false)
   assert.equal(classifyButtonCommand('Rcapcut search jedag', setting).startsTask, false)
   assert.equal(classifyButtonCommand('Rbusuu jawab halo', setting).startsTask, false)
   assert.equal(classifyButtonCommand('Rduolingo jawab halo', setting).startsTask, false)
   assert.equal(classifyButtonCommand('Ramrender render', setting).startsTask, true)
   assert.equal(classifyButtonCommand('Ramrender gas', setting).startsTask, true)
   assert.equal(classifyButtonCommand('Rcapcut gas', setting).startsTask, true)
   assert.equal(classifyButtonCommand('Rcapcut render 7603763810632994101', setting).startsTask, true)
   assert.equal(classifyButtonCommand('Rbusuu learn', setting).startsTask, true)
})

test('event tombol basi tanpa sesi aktif tidak memblokir render berikutnya', () => {
   clearButtonEvents()
   freshRenderProviders()
   const chat = '62831@s.whatsapp.net'
   tap(chat, chat, 'Rcapcut gas')
   tap(chat, chat, 'Rcapcut cari jedag')
   const m = { chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation', body: 'render lagi' }
   const infos = getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'render lagi' })
   assert.equal(guardDuplicateFeatureCommand(infos, 'capcut gas', 'R'), null)
   assert.equal(guardDuplicateFeatureCommand(infos, 'capcut render 7603763810632994101', 'R'), null)
   assert.equal(guardDuplicateFeatureCommand(infos, 'capcut cari jedag', 'R'), null)
   assert.doesNotMatch(formatFeatureSessionsContext(infos, 'R'), /SUDAH dimulai/)
   clearButtonEvents()
})

test('skenario utama: tap Gas selagi rendering -> agent render dijawab status, bukan render kedua', () => {
   clearButtonEvents()
   const { capcut } = freshRenderProviders()
   const chat = '62832@s.whatsapp.net'
   capcut.sessions.set(chat, capcutSession(chat, 'rendering', [{}, {}]))
   tap(chat, chat, 'Rcapcut gas')
   const m = { chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation', body: 'render sekarang' }
   const infos = getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'render sekarang' })
   assert.match(guardDuplicateFeatureCommand(infos, 'capcut gas', 'R'), /TIDAK dijalankan/)
   assert.match(guardDuplicateFeatureCommand(infos, 'capcut render 7603763810632994101', 'R'), /TIDAK dijalankan/)
   assert.equal(guardDuplicateFeatureCommand(infos, 'capcut status', 'R'), null)
   assert.match(formatFeatureSessionsContext(infos, 'R'), /SUDAH dimulai/)
   clearButtonEvents()
})

test('tap Gas saat foto 0 (collecting) tidak memblokir gas berikutnya', () => {
   clearButtonEvents()
   const { capcut } = freshRenderProviders()
   const chat = '62833@s.whatsapp.net'
   capcut.sessions.set(chat, capcutSession(chat, 'collecting', []))
   tap(chat, chat, 'Rcapcut gas')
   const m = { chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation', body: 'gas' }
   const infos = getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'gas' })
   assert.equal(guardDuplicateFeatureCommand(infos, 'capcut gas', 'R'), null)
   // Mulai sesi baru tetap ditahan selama sesi collecting aktif.
   assert.match(guardDuplicateFeatureCommand(infos, 'capcut render 7603763810632994101', 'R'), /TIDAK dijalankan/)
   clearButtonEvents()
})

test('tombol amrender render: collecting foto 0 boleh gas lagi, rendering ditahan', () => {
   clearButtonEvents()
   const { amrender } = freshRenderProviders()
   const chat = '62834@s.whatsapp.net'
   amrender.sessions.set(chat, amrenderSession(chat, 'collecting', []))
   tap(chat, chat, 'Ramrender render')
   const m = { chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation', body: 'gas' }
   let infos = getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'gas' })
   assert.equal(guardDuplicateFeatureCommand(infos, 'amrender gas', 'R'), null)
   assert.equal(guardDuplicateFeatureCommand(infos, 'amrender render', 'R'), null)
   assert.match(guardDuplicateFeatureCommand(infos, 'amrender https://alight.link/y', 'R'), /TIDAK dijalankan/)

   amrender.sessions.set(chat, amrenderSession(chat, 'rendering', [{}]))
   infos = getActiveFeatureSessions({ m, user: { limit: 10 }, setting, prefix: 'R', body: 'gas' })
   assert.match(guardDuplicateFeatureCommand(infos, 'amrender gas', 'R'), /TIDAK dijalankan/)
   assert.match(guardDuplicateFeatureCommand(infos, 'amrender render', 'R'), /TIDAK dijalankan/)
   assert.equal(guardDuplicateFeatureCommand(infos, 'amrender status', 'R'), null)
   clearButtonEvents()
})

test('job orang lain di grup sama tidak bocor ke konteks/guard user ini; job sendiri tetap', () => {
   clearButtonEvents()
   freshRenderProviders()
   const chat = '120363@g.us'
   const me = '62835@s.whatsapp.net'
   const other = '62836@s.whatsapp.net'
   const m = { chat, sender: me, fromMe: false, isGroup: true, type: 'conversation', body: 'render punyaku' }
   const jobOf = sender => ({
      id: `job-${sender}`, type: 'capcut-render', status: 'running', sender, chatJid: chat,
      createdAt: Date.now(), expiresAt: Date.now() + 60000,
      payload: { detail: { title: 'Template Orang Lain' } }
   })
   const foreign = getActiveFeatureSessions({
      m, user: { limit: 10 }, setting, prefix: 'R', body: 'render punyaku',
      db: { jobs: new Map([['j1', jobOf(other)]]) }
   })
   assert.ok(!foreign.some(info => info.id === 'capcut-render'))
   assert.doesNotMatch(formatFeatureSessionsContext(foreign, 'R'), /Template Orang Lain/)
   assert.equal(guardDuplicateFeatureCommand(foreign, 'capcut render 7603763810632994101', 'R'), null)

   const own = getActiveFeatureSessions({
      m, user: { limit: 10 }, setting, prefix: 'R', body: 'render punyaku',
      db: { jobs: new Map([['j2', jobOf(me)]]) }
   })
   assert.ok(own.some(info => info.id === 'capcut-render' && info.state === 'job'))
   assert.match(guardDuplicateFeatureCommand(own, 'capcut render 7603763810632994101', 'R'), /TIDAK dijalankan/)
})

test('passive: chatgpt-auto mengalah ke jawaban/gas sesi learn aktif', async () => {
   const savedSecret = globalThis.sessionSecret
   globalThis.sessionSecret = 'fake-test-session-secret-at-least-32-chars'
   try {
      const calls = []
      const plugin = createChatgptPlugin({
         createSession: options => ({
            cookies: { toArray: () => options.cookies },
            conversationId: null, parentMessageId: null,
            ensureAuth: async () => 'token',
            listModels: async () => ({ defaultModel: 'auto', models: [{ slug: 'gpt-test', title: 'GPT Test' }] }),
            chat: async prompt => {
               calls.push(prompt)
               return { text: `balas: ${prompt}`, conversationId: 'c1', parentMessageId: 'p1', images: [] }
            }
         })
      })
      const chat = '62837@s.whatsapp.net'
      const user = {
         limit: 5, limitResetDate: '2026-12-25',
         busuuLearn: {
            chatJid: chat, index: 0, expiresAt: Date.now() + 60000,
            lesson: { objectiveTitle: 'Lesson', exerciseCount: 5 }
         }
      }
      const replies = []
      const m = {
         chat, sender: chat, isGroup: false, isPrivate: true, fromMe: false,
         isStatus: false, isHasPrefix: false, mentionedJid: [], quoted: null, msg: {},
         body: 'gas', reply: async text => { replies.push(String(text)) },
         react: async () => {}
      }
      const context = {
         sock: { user: { decodedId: '62899@s.whatsapp.net' }, sendMessage: async () => ({ key: { id: 'x' } }) },
         db: { requestWrite() {} }, user, isPartner: false, isPremium: true,
         isPrefix: 'R', text: '', body: 'gas', setting
      }
      await plugin.commandHandler.run(m, {
         ...context,
         text: 'login __Secure-next-auth.session-token=FAKE-TEST-TOKEN-AAAA; oai-did=fake-device'
      })
      await plugin.commandHandler.run(m, { ...context, text: 'auto on' })
      assert.equal(user.chatgpt.autoReply.chatJid, chat)
      const result = await plugin.passiveHandler.run(m, context)
      await plugin.whenIdle()
      assert.equal(result, undefined)
      assert.deepEqual(calls, [])
   } finally {
      if (savedSecret === undefined) delete globalThis.sessionSecret
      else globalThis.sessionSecret = savedSecret
   }
})

test('passive: auto-download mengalah ke sesi learn aktif', async () => {
   const chat = '62838@s.whatsapp.net'
   const url = 'https://www.tiktok.com/@user/video/1234567890'
   let resolved = 0
   const m = {
      chat, sender: chat, fromMe: false, isGroup: false, body: url,
      reply: async () => {}, react: async () => {}
   }
   const user = {
      limit: 5,
      busuuLearn: {
         chatJid: chat, index: 0, expiresAt: Date.now() + 60000,
         lesson: { objectiveTitle: 'Lesson', exerciseCount: 5 }
      }
   }
   const result = await autoDownload.run(m, {
      sock: {}, db: { requestWrite() {} }, user, setting,
      isPartner: true, isPremium: true, body: url,
      Func: { sendDownloaderMedia: async () => {} },
      Scrap: { resolveSocialDownload: async () => { resolved++; return {} } }
   })
   assert.equal(result, undefined)
   assert.equal(resolved, 0)
})

test('passive: auto-sticker grup mengalah ke foto sesi render collecting', async () => {
   const { capcut } = freshRenderProviders()
   const chat = '120364@g.us'
   const sender = '62839@s.whatsapp.net'
   capcut.sessions.set(sender, { ...capcutSession(chat, 'collecting', []), sender })
   let downloads = 0, stickers = 0
   const user = { limit: 5 }
   const m = {
      chat, sender, fromMe: false, isGroup: true, type: 'imageMessage', body: '',
      msg: { mimetype: 'image/jpeg' },
      download: async () => { downloads++; return Buffer.from([1]) }
   }
   const context = {
      sock: { sendMedia: async () => { stickers++ } },
      user, group: { autoSticker: true }, isPartner: false,
      db: { requestWrite() {} }, setting, body: ''
   }
   assert.equal(await autoSticker.run(m, context), undefined)
   assert.equal(downloads, 0)
   assert.equal(stickers, 0)
   assert.equal(user.limit, 5)

   // Tanpa sesi aktif, auto-sticker tetap jalan seperti biasa.
   capcut.sessions.delete(sender)
   assert.equal(await autoSticker.run(m, context), true)
   assert.equal(stickers, 1)
})

test('passive: dua sesi render aktif sekaligus -> minta klarifikasi, tidak menebak', async () => {
   const { capcut, amrender } = freshRenderProviders()
   const chat = '62840@s.whatsapp.net'
   capcut.sessions.set(chat, capcutSession(chat, 'collecting', [{}]))
   amrender.sessions.set(chat, amrenderSession(chat, 'collecting', [{}]))
   const replies = []
   const m = {
      chat, sender: chat, fromMe: false, isGroup: false, type: 'conversation',
      body: 'gas', reply: async text => { replies.push(String(text)) }
   }
   const context = {
      handled: false, user: { limit: 10 }, setting, group: null,
      db: { requestWrite() {} }, body: 'gas', isPrefix: 'R'
   }
   await amrender.handlers[1].run(m, context)
   assert.equal(context.handled, true)
   assert.match(replies.join('\n'), /Rcapcut gas/)
   assert.match(replies.join('\n'), /Ramrender gas/)
   assert.equal(capcut.sessions.get(chat).state, 'collecting')
   assert.equal(amrender.sessions.get(chat).state, 'collecting')
})
