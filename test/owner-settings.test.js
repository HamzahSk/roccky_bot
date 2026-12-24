import test from 'node:test'
import assert from 'node:assert/strict'
import { aiGatewayStatus, askAiGateway, isAiGatewayConfigured, setAiGatewayOverrides } from '../lib/ai-gateway.js'
import {
   applyOwnerSettings, listConfigSettings, resetConfigOverride, setConfigOverride,
   validateConfigValue, _resetOwnerSettingsBaseline
} from '../lib/owner-settings.js'
import { buildSystemPrompt } from '../plugins/ai/_chatbot.js'

// Offline tests for owner chat settings: AI gateway overrides, the safe
// config whitelist, legacy botModel migration, and botInstruction wiring.
// No config.js import and no network: each test installs its own globals
// and a mock fetch where a gateway call is needed.

const SECRET = 'sk-owner-settings-secret-value'

const withGlobals = (t, values) => {
   const previous = {}
   for (const key of Object.keys(values)) previous[key] = globalThis[key]
   Object.assign(globalThis, values)
   t.after(() => {
      for (const [key, value] of Object.entries(previous)) globalThis[key] = value
      setAiGatewayOverrides({})
      _resetOwnerSettingsBaseline()
   })
}

const gateway = (overrides = {}) => ({
   apiKey: SECRET,
   model: 'config-model',
   endpoint: 'https://gateway.test/v1',
   apiType: 'chat-completions',
   ...overrides
})

const freshSetting = (overrides = {}) => ({
   chatBot: false,
   botInstruction: 'Instruksi awal.',
   aiGateway: {},
   configOverrides: {},
   prefixes: ['.'],
   disabledCommand: [],
   ...overrides
})

// manage-bot reads bare config globals at module scope; install them before
// the dynamic import, mirroring socket.js importing config.js first.
Object.assign(globalThis, {
   ownerName: 'Owner', ownerNumber: '6281200000000', botName: 'ROCKYY',
   footer: '✦ test', authFolder: 'session', databaseFilename: 'database.json',
   storeFilename: 'store.json', temporaryFolder: 'temp',
   botThumbnail: './media/Image/profile.jpg', botMenuMusic: './media/Audio/menu-music.mp3'
})
const manageBot = (await import('../plugins/owner/manage-bot.js')).default

const runOwner = async (command, text, setting) => {
   const replies = [], sections = []
   const m = {
      chat: 'owner@s.whatsapp.net',
      reply: async message => { replies.push(String(message)); return message },
      react: async () => {}
   }
   const sock = {
      sendSections: async (chat, options) => { sections.push(options); return options }
   }
   await manageBot.run(m, {
      sock, db: { getSetting: () => setting }, store: {}, setting,
      isPrefix: '.', command, args: text ? text.split(/\s+/) : [], text
   })
   return { replies, sections, output: [...replies, ...sections.map(section => section.text)].join('\n') }
}

test('chatbot gate memakai AI gateway, bukan googleApiKey/botModel', async t => {
   withGlobals(t, { aiGateway: gateway({ apiKey: '', model: '' }) })
   const setting = freshSetting()
   const blocked = await runOwner('chatbot', 'on', setting)
   assert.equal(setting.chatBot, false)
   assert.match(blocked.output, /apiKey \(isi di config\.js/)
   assert.match(blocked.output, /setmodel/)
   assert.ok(!blocked.output.includes(SECRET))

   // Mematikan selalu boleh walau gateway belum lengkap.
   setting.chatBot = true
   await runOwner('chatbot', 'off', setting)
   assert.equal(setting.chatBot, false)

   globalThis.aiGateway = gateway()
   const allowed = await runOwner('chatbot', 'on', setting)
   assert.equal(setting.chatBot, true)
   assert.match(allowed.output, /Successfully activating Chat Bot/)
})

test('setmodel/setendpoint/setapitype: override bebas, validasi, status tanpa apiKey, reset', async t => {
   withGlobals(t, { aiGateway: gateway() })
   const setting = freshSetting()

   let result = await runOwner('setmodel', 'model-bebas/baru:v2', setting)
   assert.equal(setting.aiGateway.model, 'model-bebas/baru:v2')
   assert.match(result.output, /model-bebas\/baru:v2 \(override command\)/)
   assert.ok(!result.output.includes(SECRET), 'apiKey tidak boleh muncul di status')

   result = await runOwner('setmodel', 'nama model berspasi', setting)
   assert.match(result.output, /❌ Nama model tidak valid/)
   assert.equal(setting.aiGateway.model, 'model-bebas/baru:v2')

   result = await runOwner('setendpoint', 'http://gateway.test/v1', setting)
   assert.match(result.output, /❌/)
   assert.equal(setting.aiGateway.endpoint, undefined)

   result = await runOwner('setendpoint', 'https://lain.test/api?token=x', setting)
   assert.match(result.output, /❌/)
   assert.equal(setting.aiGateway.endpoint, undefined)

   await runOwner('setendpoint', 'https://lain.test/api', setting)
   await runOwner('setapitype', 'responses', setting)
   assert.deepEqual(setting.aiGateway, {
      model: 'model-bebas/baru:v2', endpoint: 'https://lain.test/api', apiType: 'responses'
   })

   result = await runOwner('setapitype', 'gemini', setting)
   assert.match(result.output, /❌ apiType harus/)

   result = await runOwner('aisetting', '', setting)
   assert.match(result.output, /Endpoint: lain\.test\/api \(override command\)/)
   assert.match(result.output, /apiKey: ✅ terisi/)
   assert.ok(!result.output.includes(SECRET))
   assert.ok(result.sections.length >= 1, 'status memakai sendSections')

   await runOwner('setmodel', 'reset', setting)
   assert.equal(setting.aiGateway.model, undefined)
   assert.equal(aiGatewayStatus().model.value, 'config-model')
   assert.equal(aiGatewayStatus().model.source, 'config.js')

   await runOwner('aisetting', 'reset', setting)
   assert.deepEqual(setting.aiGateway, {})
   assert.equal(aiGatewayStatus().endpoint.display, 'gateway.test/v1')
})

test('override gateway benar-benar dipakai askAiGateway; config eksplisit melewatinya', async t => {
   withGlobals(t, { aiGateway: gateway() })
   const setting = freshSetting({ aiGateway: { model: 'override-model', endpoint: 'https://override.test/v9', apiType: 'responses' } })
   applyOwnerSettings(setting)
   assert.equal(isAiGatewayConfigured(), true)

   const calls = []
   const fetchImpl = async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(options.body) })
      return new Response(JSON.stringify({ output_text: 'halo' }), { headers: { 'content-type': 'application/json' } })
   }
   assert.equal(await askAiGateway('hai', { fetchImpl }), 'halo')
   assert.equal(calls[0].url, 'https://override.test/v9/responses')
   assert.equal(calls[0].body.model, 'override-model')

   // apiKey tidak bisa diselundupkan lewat override database.
   setAiGatewayOverrides({ apiKey: 'sk-injected', model: 'override-model' })
   assert.equal(aiGatewayStatus().apiKeyConfigured, true)
   await askAiGateway('hai', { fetchImpl: async (url, options) => {
      assert.equal(options.headers.Authorization, `Bearer ${SECRET}`)
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { headers: { 'content-type': 'application/json' } })
   } })
})

test('migrasi botModel lama menjadi override model, field lama dibuang', t => {
   withGlobals(t, { aiGateway: gateway({ model: '' }) })
   const setting = freshSetting({ botModel: 'gemini-2.5-flash' })
   delete setting.aiGateway
   const result = applyOwnerSettings(setting)
   assert.equal(result.migrated, true)
   assert.equal(setting.aiGateway.model, 'gemini-2.5-flash')
   assert.equal('botModel' in setting, false)
   assert.equal(isAiGatewayConfigured(), true)

   // Override yang sudah ada menang atas nilai legacy.
   const setting2 = freshSetting({ botModel: 'lama', aiGateway: { model: 'baru' } })
   applyOwnerSettings(setting2)
   assert.equal(setting2.aiGateway.model, 'baru')
   assert.equal('botModel' in setting2, false)
})

test('setconfig whitelist: terima yang aman, tolak secret/path/nomor, validasi, reset', async t => {
   withGlobals(t, { aiGateway: gateway(), botName: 'ROCKYY', defaultLimit: 25, localTimezone: 'Asia/Jakarta' })
   const setting = freshSetting()
   applyOwnerSettings(setting)

   let result = await runOwner('setconfig', 'botName Nama Baru', setting)
   assert.match(result.output, /✅ botName diatur/)
   assert.equal(globalThis.botName, 'Nama Baru')
   assert.equal(setting.configOverrides.botName, 'Nama Baru')

   for (const key of ['apiKey', 'googleApiKey', 'apiSecret', 'ownerNumber', 'botNumber', 'databaseUrl', 'authFolder', 'allowedFileRoots', 'aiGateway']) {
      result = await runOwner('setconfig', `${key} nilai-rahasia`, setting)
      assert.match(result.output, /tidak boleh diatur lewat chat/, key)
      assert.equal(setting.configOverrides[key], undefined, key)
   }

   result = await runOwner('setconfig', 'defaultLimit 0', setting)
   assert.match(result.output, /❌ defaultLimit harus/)
   result = await runOwner('setconfig', 'localTimezone Bukan/Zona', setting)
   assert.match(result.output, /❌ localTimezone harus/)
   result = await runOwner('setconfig', 'commandPrefix >', setting)
   assert.match(result.output, /❌ commandPrefix harus/)

   result = await runOwner('setconfig', 'defaultLimit 50', setting)
   assert.equal(globalThis.defaultLimit, 50)
   assert.equal(setting.configOverrides.defaultLimit, 50)

   result = await runOwner('setting', '', setting)
   assert.match(result.output, /botName: Nama Baru \(override command\)/)
   assert.match(result.output, /defaultLimit: 50 \(override command\)/)
   assert.ok(!result.output.includes(SECRET))

   result = await runOwner('resetconfig', 'botName', setting)
   assert.match(result.output, /direset ke nilai config\.js \(ROCKYY\)/)
   assert.equal(globalThis.botName, 'ROCKYY')
   assert.equal(setting.configOverrides.botName, undefined)

   // Nilai tersimpan yang rusak dilewati saat startup, bukan crash.
   const broken = freshSetting({ configOverrides: { defaultLimit: 'bukan-angka', databaseUrl: 'x' } })
   const applied = applyOwnerSettings(broken)
   assert.deepEqual(applied.skipped.sort(), ['databaseUrl', 'defaultLimit'])
   assert.equal(globalThis.defaultLimit, 50)
})

test('validateConfigValue dan listConfigSettings konsisten', t => {
   withGlobals(t, { botGroupUrl: '', maxNSFWScore: 0.75 })
   assert.equal(validateConfigValue('botGroupUrl', ''), '')
   assert.throws(() => validateConfigValue('botGroupUrl', 'http://chat.whatsapp.com/abc'), /https/)
   assert.equal(validateConfigValue('maxNSFWScore', '0.5'), 0.5)
   assert.throws(() => validateConfigValue('maxNSFWScore', '2'), /0-1/)
   const rows = listConfigSettings(freshSetting())
   assert.ok(rows.some(row => row.key === 'messageTaskTimeoutMs' && row.restart))
   assert.ok(!rows.some(row => ['apiKey', 'ownerNumber', 'databaseUrl'].includes(row.key)))
   assert.equal(resetConfigOverride(freshSetting(), 'botName').had, false)
   assert.equal(setConfigOverride(freshSetting(), 'footer', '✦ baru').value, '✦ baru')
})

test('botInstruction dipakai system prompt dengan guardrail teks-saja', async t => {
   withGlobals(t, { aiGateway: gateway(), localTimezone: 'Asia/Jakarta' })
   const prompt = buildSystemPrompt({ botInstruction: 'Kamu asisten puisi yang singkat.' })
   assert.match(prompt, /^Kamu asisten puisi yang singkat\./)
   assert.match(prompt, /Jawab hanya dengan teks/)
   assert.match(prompt, /tidak bisa menjalankan kode/)

   const setting = freshSetting()
   await runOwner('setinstruction', 'Persona baru owner.', setting)
   assert.equal(setting.botInstruction, 'Persona baru owner.')
   assert.match(buildSystemPrompt(setting), /^Persona baru owner\./)

   const tooLong = await runOwner('setinstruction', 'x'.repeat(2001), setting)
   assert.match(tooLong.output, /maksimal 2000/)
   assert.equal(setting.botInstruction, 'Persona baru owner.')

   await runOwner('setinstruction', 'reset', setting)
   assert.notEqual(setting.botInstruction, 'Persona baru owner.')
   assert.ok(setting.botInstruction.length > 0)
})
