import test from 'node:test'
import assert from 'node:assert/strict'
import {
   A2UI_FORM_LIMITS, buildRegistrationFormPayload, buildRegistrationHtml,
   createFormToken, formAppConfig, formAppOrigin, parseA2UIFormAnswers,
   parseBirthDateLoose, registrationFormMessage, registrationHtmlPrimitive,
   validateNativeRegistration, validateRegistration, verifyFormToken
} from '../lib/form-app.js'
import { createFormRelayClient } from '../lib/form-relay-client.js'
import { buildRegistrationScreen, buildRegistrationSection, createDaftarPlugin, sendRegistrationForm }
   from '../plugins/user-info/daftar.js'
import { isValidSubmitData, parseRelayMessage, verifyFormToken as verifyWorkerToken }
   from '../workers/form-relay/src/relay-core.js'

const SECRET = 'test-secret-form-relay-0123456789'
const CONFIG = { wsUrl: 'wss://relay.example.workers.dev', secret: SECRET }
const SENDER = '6281211111111@s.whatsapp.net'
const CHAT = SENDER
const DATA = { name: 'Rocky', birthDate: '2000-01-15', city: 'Pontianak', interest: 'Game', note: 'halo' }

test('formAppConfig: kosong/placeholder nonaktif, wss+secret panjang aktif', () => {
   assert.equal(formAppConfig({}).configured, false)
   assert.equal(formAppConfig({ wsUrl: 'https://x.dev', secret: SECRET }).configured, false)
   assert.equal(formAppConfig({ wsUrl: CONFIG.wsUrl, secret: 'pendek' }).configured, false)
   assert.equal(formAppConfig(CONFIG).configured, true)
})

test('token HMAC valid, kedaluwarsa dan utak-atik ditolak, tanpa nomor mentah', async () => {
   const now = 1_700_000_000_000
   const { token } = createFormToken({ secret: SECRET, sender: SENDER, chat: CHAT, now })
   assert.ok(!token.includes('6281211111111'))
   assert.equal(verifyFormToken(token, { secret: SECRET, now: now + 1000 }).ok, true)
   assert.equal(verifyFormToken(token, { secret: SECRET, now: now + 16 * 60 * 1000 }).ok, false)
   assert.equal(verifyFormToken(`${token}x`, { secret: SECRET, now }).ok, false)
   assert.equal(verifyFormToken(token, { secret: 'secret-lain-yang-panjang-sekali', now }).ok, false)
   // Verifikasi Worker (WebCrypto) menerima token yang sama.
   assert.equal((await verifyWorkerToken(token, SECRET, now + 1000)).ok, true)
   assert.equal((await verifyWorkerToken(token, SECRET, now + 16 * 60 * 1000)).ok, false)
})

test('validateRegistration membatasi dan menolak data buruk', () => {
   assert.equal(validateRegistration(DATA).ok, true)
   assert.equal(validateRegistration({ ...DATA, name: 'x' }).ok, false)
   assert.equal(validateRegistration({ ...DATA, birthDate: '2999-01-01' }).ok, false)
   assert.equal(validateRegistration({ ...DATA, interest: 'Ngawur' }).ok, false)
   assert.equal(validateRegistration(null).ok, false)
   const long = validateRegistration({ ...DATA, note: 'a'.repeat(1000) })
   assert.equal(long.value.note.length, 300)
})

test('HTML form memuat wsUrl+token, tanpa secret dan tanpa resource eksternal', () => {
   const { token } = createFormToken({ secret: SECRET, sender: SENDER, chat: CHAT })
   const html = buildRegistrationHtml({ wsUrl: CONFIG.wsUrl, token })
   assert.ok(html.includes(CONFIG.wsUrl))
   assert.ok(html.includes(token))
   assert.ok(!html.includes(SECRET))
   assert.ok(!/src=|href=|@import|url\(http/.test(html))
   assert.ok(html.includes('new WebSocket'))
   // Diagnostik tahap + kode close: laporan membedakan handshake/
   // auth/ack hang.
   assert.ok(html.includes('ws.onclose'))
   assert.ok(html.includes('ev.code'))
   assert.ok(html.includes('Membuka koneksi'))
   assert.ok(html.includes('Terhubung, autentikasi'))
   assert.ok(html.includes('Koneksi timeout di tahap: '))
})

test('trusted origin: primitive membawa url https + trusted_sources dari wsUrl', () => {
   assert.deepEqual(formAppOrigin('wss://relay.example.workers.dev/path?x=1'),
      { url: 'https://relay.example.workers.dev', host: 'relay.example.workers.dev' })
   assert.equal(formAppOrigin('https://relay.example.workers.dev'), null)
   assert.equal(formAppOrigin('bukan url'), null)
   const primitive = registrationHtmlPrimitive({ html: '<p>form</p>', wsUrl: CONFIG.wsUrl })
   assert.equal(primitive.url, 'https://relay.example.workers.dev')
   assert.deepEqual(primitive.trusted_sources, ['relay.example.workers.dev'])
   assert.equal(primitive.__typename, 'GenAIaeacdsnwHtmlPrimitive')
   assert.ok(!JSON.stringify(primitive).includes(SECRET))
   // Section wire: view_model.primitive membawa field yang sama + payload terkunci 560.
   const section = buildRegistrationSection('<p>form</p>', { wsUrl: CONFIG.wsUrl, height: 560 })
   const wire = section.view_model.primitive
   assert.equal(wire.url, 'https://relay.example.workers.dev')
   assert.deepEqual(wire.trusted_sources, ['relay.example.workers.dev'])
   assert.equal(wire.__typename, 'GenAIaeacdsnwHtmlPrimitive')
   assert.ok(wire.payload.includes('560px'))
   assert.ok(wire.payload.endsWith('<p>form</p>'))
   assert.ok(!JSON.stringify(section).includes(SECRET))
})

test('embedded screen: wire persis bentuk terbukti Yudzxml (objek mentah, step_entries)', () => {
   const screen = buildRegistrationScreen('<p>form</p>', { wsUrl: CONFIG.wsUrl, height: 560 })
   // Screen mentah: tanpa typename FOAUnifiedResponse* dan tanpa id.
   assert.equal(screen.__typename, undefined)
   assert.equal(screen.id, undefined)
   assert.equal(screen.title, 'Form Pendaftaran')
   const container = screen.content[0]
   assert.equal(container.__typename, 'FOAIDNixelButtonSheets')
   assert.deepEqual(container.step_entries, [])
   assert.equal(container.tabs.length, 1)
   const tab = container.tabs[0]
   assert.equal(tab.__typename, undefined)
   assert.equal(tab.id, 'tab_0')
   assert.equal(tab.tab_header, 'Form Pendaftaran')
   assert.deepEqual(tab.step_entries, [])
   // Section ber-wrapper GenAIUnifiedResponseSection.
   assert.equal(tab.sections[0].__typename, 'GenAIUnifiedResponseSection')
   const wire = tab.sections[0].view_model.primitive
   assert.equal(wire.url, 'https://relay.example.workers.dev')
   assert.deepEqual(wire.trusted_sources, ['relay.example.workers.dev'])
   assert.equal(wire.__typename, 'GenAIaeacdsnwHtmlPrimitive')
   assert.ok(wire.payload.includes('560px'))
   assert.ok(wire.payload.endsWith('<p>form</p>'))
   assert.ok(!JSON.stringify(screen).includes(SECRET))
})

test('sendRegistrationForm: body addText(label) + embedded screen di unified wire', async () => {
   let captured = null
   const sock = { relayMessage: async (jid, message) => { captured = message } }
   await sendRegistrationForm(sock, CHAT, '<p>form</p>', {
      wsUrl: CONFIG.wsUrl, title: 'Form Pendaftaran', label: 'LABEL FALLBACK', height: 560
   })
   const rich = captured.botForwardedMessage.message.richResponseMessage
   assert.deepEqual(rich.submessages, [{ messageType: 2, messageText: 'LABEL FALLBACK' }])
   const unified = JSON.parse(Buffer.from(String(rich.unifiedResponse.data), 'base64').toString('utf8'))
   // Body = section teks markdown (addText), bukan bubble HTML.
   assert.equal(unified.sections.length, 1)
   // Fork 1.5.1 newLayout tidak lagi menambah wrapper section.
   assert.equal(unified.sections[0].__typename, undefined)
   const body = unified.sections[0].view_model.primitive
   assert.equal(body.__typename, 'GenAIMarkdownTextUXPrimitive')
   assert.equal(body.text, 'LABEL FALLBACK')
   const screen = unified.embedded_screens[0]
   assert.equal(screen.__typename, undefined)
   assert.equal(screen.content[0].__typename, 'FOAIDNixelButtonSheets')
   assert.deepEqual(screen.content[0].step_entries, [])
   assert.equal(screen.content[0].tabs[0].id, 'tab_0')
   assert.deepEqual(screen.content[0].tabs[0].step_entries, [])
   assert.ok(!JSON.stringify(unified).includes(SECRET))
})

const fakeContext = () => {
   const sent = []
   const setting = { registrations: [] }
   return {
      sent, setting,
      sock: { sendMessage: async (jid, content) => { sent.push({ jid, content }); return {} } },
      db: { getSetting: () => setting, requestWrite: () => {} }
   }
}

class FakeWebSocket {
   constructor() { this.readyState = 1; this.sent = [] }
   on() {}
   send(payload) { this.sent.push(payload) }
   close() { this.readyState = 3 }
}

test('relay client: submit valid tersimpan + ack + konfirmasi, replay ditolak', async () => {
   const relay = createFormRelayClient({ config: CONFIG, WebSocketImpl: FakeWebSocket })
   const context = fakeContext()
   relay.start(context)
   relay.stop() // jangan connect live di test; handleSubmit tetap bisa diuji
   const issued = relay.issueToken({ sender: SENDER, chat: CHAT })
   assert.ok(issued.token)
   await relay.handleSubmit({ id: '1', token: issued.token, data: DATA })
   assert.equal(context.setting.registrations.length, 1)
   assert.equal(context.setting.registrations[0].name, 'Rocky')
   assert.equal(context.sent.length, 1)
   assert.match(context.sent[0].content.text, /Pendaftaran diterima/)
   await relay.handleSubmit({ id: '2', token: issued.token, data: DATA })
   assert.equal(context.setting.registrations.length, 1, 'replay tidak boleh tersimpan dua kali')
   await relay.handleSubmit({ id: '3', token: 'v1.ngawur.ngawur', data: DATA })
   assert.equal(context.setting.registrations.length, 1)
})

test('payload a2ui_form: bentuk persis wire form_message', () => {
   const payload = buildRegistrationFormPayload()
   assert.equal(payload.version, '2')
   assert.equal(payload.payload.type, 'a2ui_form')
   assert.equal(payload.payload.data.root, 'form')
   const components = payload.payload.data.components
   const root = components.find(item => item.component === 'form')
   assert.deepEqual(root.children, ['identitas', 'interest', 'catatan_step'])
   assert.ok(root.children.length <= A2UI_FORM_LIMITS.formChildren)
   const identitas = components.find(item => item.id === 'identitas')
   assert.equal(identitas.component, 'InputFields')
   assert.ok(identitas.fields.length <= A2UI_FORM_LIMITS.inputFields)
   assert.deepEqual(identitas.fields.map(field => field.id), ['name', 'city', 'birthDate'])
   assert.ok(identitas.fields.every(field => field.type === 'text'))
   const interest = components.find(item => item.id === 'interest')
   assert.equal(interest.component, 'ChoicePicker')
   assert.equal(interest.variant, 'mutuallyExclusive')
   assert.equal(interest.allow_custom_answer, false)
   assert.ok(interest.options.length <= A2UI_FORM_LIMITS.choiceOptions)
   assert.ok(interest.options.some(option => option.id === 'Game' && option.title === 'Game'))
   const catatan = components.find(item => item.id === 'catatan_step')
   assert.deepEqual(catatan.fields, [{ id: 'note', label: 'Catatan (opsional)', type: 'text', required: false }])
   // Opsi kirim form native: payload + komponen + body/button/footer.
   const message = registrationFormMessage()
   assert.equal(message.button, 'Isi Form')
   assert.deepEqual(message.payload, payload)
   assert.deepEqual(message.components, payload.payload.data.components)
   assert.match(message.fallbackText, /\.daftar Nama\|/)
})

test('parse jawaban a2ui_form termasuk bungkus {response} Android', () => {
   const answers = { name: 'Rocky', city: 'Pontianak', birthDate: '15/01/2000', interest: 'Game', note: 'halo' }
   assert.deepEqual(parseA2UIFormAnswers(JSON.stringify(answers)), answers)
   assert.deepEqual(parseA2UIFormAnswers(JSON.stringify({ response: JSON.stringify(answers) })), answers)
   assert.deepEqual(parseA2UIFormAnswers({ ...answers, interest: ['Game'] }).interest, ['Game'])
   assert.equal(parseA2UIFormAnswers('bukan json'), undefined)
   assert.equal(parseA2UIFormAnswers(JSON.stringify({ name: 123 })), undefined)
   assert.equal(parseA2UIFormAnswers(null), undefined)
})

test('validateNativeRegistration: tanggal lahir longgar, batas field', () => {
   assert.equal(parseBirthDateLoose('2000-01-15'), '2000-01-15')
   assert.equal(parseBirthDateLoose('15/1/2000'), '2000-01-15')
   assert.equal(parseBirthDateLoose('15 Januari 2000'), '2000-01-15')
   assert.equal(parseBirthDateLoose('31/02/2000'), null)
   assert.equal(parseBirthDateLoose('kemarin'), null)
   const valid = validateNativeRegistration(
      { name: 'Rocky', city: 'Pontianak', birthDate: '15/01/2000', interest: 'Game', note: 'x'.repeat(500) })
   assert.equal(valid.ok, true)
   assert.equal(valid.value.birthDate, '2000-01-15')
   assert.equal(valid.value.note.length, A2UI_FORM_LIMITS.inputFieldLength)
   assert.equal(validateNativeRegistration({ name: 'R', city: 'X', birthDate: '2000-01-15', interest: 'Game' }).ok, false)
   assert.equal(validateNativeRegistration({ name: 'Rocky', city: 'X', birthDate: 'ngawur', interest: 'Game' }).ok, false)
   assert.equal(validateNativeRegistration({ name: 'Rocky', city: 'X', birthDate: '2000-01-15', interest: 'Ngawur' }).ok, false)
})

const answerMessage = (answers, replies) => ({
   sender: SENDER, chat: CHAT, fromMe: false, type: 'interactiveResponseMessage',
   msg: { nativeFlowResponseMessage: { name: 'form_message', paramsJson: JSON.stringify({ response: JSON.stringify(answers) }) } },
   reply: async text => { replies.push(text) }
})

test('plugin .daftar native: kirim tanpa config formApp, jawaban tersimpan, replay + kedaluwarsa ditolak', async () => {
   let clock = 1_700_000_000_000
   const replies = []
   const setting = { registrations: [] }
   const ctx = {
      sock: {}, db: { getSetting: () => setting, requestWrite: () => {} },
      setting, text: '', isPrefix: '.'
   }
   let sentForm = null
   const [command, passive] = createDaftarPlugin({
      now: () => clock,
      sendForm: async (sock, chat, options) => { sentForm = { chat, options } }
   })
   const m = { sender: SENDER, chat: CHAT, reply: async text => { replies.push(text) } }
   await command.run(m, ctx)
   assert.equal(sentForm.chat, CHAT)
   assert.equal(sentForm.options.button, 'Isi Form')
   assert.equal(sentForm.options.components[0].component, 'form')
   // Cooldown: permintaan kedua dalam semenit ditolak.
   await command.run(m, ctx)
   assert.match(replies.at(-1), /Tunggu sebentar/)
   // Jawaban valid tersimpan + konfirmasi ringkasan.
   const answers = { name: 'Rocky', city: 'Pontianak', birthDate: '15/01/2000', interest: 'Game', note: 'halo' }
   await passive.run(answerMessage(answers, replies), ctx)
   assert.equal(setting.registrations.length, 1)
   assert.equal(setting.registrations[0].birthDate, '2000-01-15')
   assert.match(replies.at(-1), /Pendaftaran diterima/)
   // Replay jawaban yang sama ditolak.
   await passive.run(answerMessage(answers, replies), ctx)
   assert.equal(setting.registrations.length, 1)
   assert.match(replies.at(-1), /sudah pernah dipakai/)
   // Form baru setelah cooldown, dijawab setelah kedaluwarsa: ditolak jujur.
   clock += 61 * 1000
   await command.run(m, ctx)
   clock += 16 * 60 * 1000
   await passive.run(answerMessage(answers, replies), ctx)
   assert.equal(setting.registrations.length, 1)
   assert.match(replies.at(-1), /kedaluwarsa/)
   // Jawaban tanpa sesi (mis. bot restart) ditolak jujur.
   const [, freshPassive] = createDaftarPlugin({ now: () => clock })
   await freshPassive.run(answerMessage(answers, replies), ctx)
   assert.match(replies.at(-1), /tidak dikenal/)
   // Jawaban native-flow lain tidak disentuh.
   const before = replies.length
   await passive.run({
      sender: SENDER, chat: CHAT, fromMe: false, type: 'interactiveResponseMessage',
      msg: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: '.menu' }) } },
      reply: async text => { replies.push(text) }
   }, ctx)
   assert.equal(replies.length, before)
})

test('plugin .daftar manual fallback dan list hanya owner tanpa secret', async () => {
   const replies = []
   const setting = { registrations: [] }
   const [command] = createDaftarPlugin({})
   const m = { sender: SENDER, chat: CHAT, reply: async text => { replies.push(text) } }
   const ctx = { sock: {}, db: { getSetting: () => setting, requestWrite: () => {} }, setting, isPrefix: '.' }
   await command.run(m, { ...ctx, text: 'Rocky|Pontianak|15/01/2000|Game|halo' })
   assert.equal(setting.registrations.length, 1)
   assert.match(replies.at(-1), /Pendaftaran diterima/)
   await command.run(m, { ...ctx, text: 'list', isOwner: false })
   assert.match(replies.at(-1), /hanya untuk owner/)
   await command.run(m, { ...ctx, text: 'list', isOwner: true })
   assert.match(replies.at(-1), /Rocky/)
   assert.ok(!replies.at(-1).includes(SECRET))
})

test('worker core: parse pesan dan validasi submit', () => {
   assert.deepEqual(parseRelayMessage('{"type":"auth"}'), { type: 'auth' })
   assert.equal(parseRelayMessage('bukan json'), null)
   assert.equal(parseRelayMessage('x'.repeat(20000)), null)
   assert.equal(isValidSubmitData(DATA), true)
   assert.equal(isValidSubmitData({ name: 123 }), false)
   assert.equal(isValidSubmitData(null), false)
})
