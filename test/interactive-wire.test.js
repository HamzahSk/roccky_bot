import test from 'node:test'
import assert from 'node:assert/strict'
import '../config.js'
import loadFunc from '../lib/functions/index.js'
import { buildBizNode, buildNativeFlow, sendFormMessage, sendInteractiveMessage, sendList } from '../lib/functions/message.js'
import { buildRegistrationFormPayload, registrationFormMessage } from '../lib/form-app.js'

await loadFunc()

const JID = '6281211111111@s.whatsapp.net'

const fakeSock = () => {
   const calls = []
   return {
      calls,
      user: { id: '6281200000000@s.whatsapp.net' },
      relayMessage: async (jid, message, options) => { calls.push({ jid, message, options }) },
      sendText: async () => { throw new Error('fallback tidak boleh dipakai') }
   }
}

const bizOf = call => call.options.additionalNodes.find(node => node.tag === 'biz')
const flowOf = call => bizOf(call).content.find(node => node.tag === 'interactive')?.content?.[0]

const assertLegacyBiz = call => {
   const biz = bizOf(call)
   assert.ok(biz, 'biz node harus ikut additionalNodes')
   assert.equal(biz.attrs.actual_actors, '2')
   assert.equal(biz.attrs.host_storage, '2')
   assert.match(biz.attrs.privacy_mode_ts, /^\d+$/)
   const quality = biz.content.find(node => node.tag === 'quality_control')
   assert.ok(quality, 'quality_control harus ada (hilang di biz node elaina 1.5.1)')
   assert.match(quality.attrs.decision_id, /^[0-9a-f]{40}$/)
   assert.equal(quality.attrs.source_type, 'third_party')
   assert.deepEqual(quality.content, [{ tag: 'decision_source', attrs: { value: 'df' } }])
}

test('quick_reply: wire interactiveMessage + biz node gaya 1.4.7 (mixed v9)', async () => {
   const sock = fakeSock()
   await sendInteractiveMessage(sock, JID, {
      text: 'Pilih', footer: 'footer',
      buttons: [{ type: 'reply', displayText: 'Menu', id: '.menu' }, { type: 'reply', displayText: 'Profil', id: '.profile' }]
   })
   assert.equal(sock.calls.length, 1)
   const interactive = sock.calls[0].message.interactiveMessage
   assert.equal(interactive.body.text, 'Pilih')
   assert.deepEqual(interactive.nativeFlowMessage.buttons.map(b => b.name), ['quick_reply', 'quick_reply'])
   assert.equal(interactive.nativeFlowMessage.messageVersion, 1)
   assertLegacyBiz(sock.calls[0])
   assert.deepEqual(flowOf(sock.calls[0]).attrs, { v: '9', name: 'mixed' })
})

test('list single_select: biz node gaya 1.4.7 (mixed v9)', async () => {
   const sock = fakeSock()
   await sendList(sock, JID, {
      text: 'Pilih kategori', title: 'Kategori',
      sections: [{ title: 'Umum', rows: [{ title: 'Menu', description: 'semua', id: '.menu' }] }]
   })
   const interactive = sock.calls[0].message.interactiveMessage
   assert.equal(interactive.nativeFlowMessage.buttons[0].name, 'single_select')
   assertLegacyBiz(sock.calls[0])
   assert.deepEqual(flowOf(sock.calls[0]).attrs, { v: '9', name: 'mixed' })
})

test('cta_url: biz node gaya 1.4.7 (mixed v9, bukan v2 cta_url 1.5.1)', async () => {
   const sock = fakeSock()
   await sendInteractiveMessage(sock, JID, {
      text: 'Buka',
      buttons: [{ type: 'url', displayText: 'Situs', url: 'https://example.com' }]
   })
   const interactive = sock.calls[0].message.interactiveMessage
   assert.equal(interactive.nativeFlowMessage.buttons[0].name, 'cta_url')
   assertLegacyBiz(sock.calls[0])
   assert.deepEqual(flowOf(sock.calls[0]).attrs, { v: '9', name: 'mixed' })
})

test('buildBizNode: tombol named-flow lama tetap v2 bernama, carousel mixed', () => {
   const named = buildBizNode({ nativeFlowMessage: buildNativeFlow([{ name: 'send_location', buttonParamsJson: '{}' }]) })
   assert.deepEqual(named.content[0].content[0].attrs, { v: '2', name: 'send_location' })
   const carousel = buildBizNode({ carouselMessage: { cards: [{ nativeFlowMessage: buildNativeFlow([{ type: 'reply', displayText: 'A', id: '.a' }]) }] } })
   assert.deepEqual(carousel.content[0].content[0].attrs, { v: '9', name: 'mixed' })
})

test('additionalNodes biz dari pemanggil tidak diduplikasi', async () => {
   const sock = fakeSock()
   const custom = { tag: 'biz', attrs: { native_flow_name: 'form_message' }, content: [] }
   await sendInteractiveMessage(sock, JID, {
      text: 'x', buttons: [{ type: 'reply', displayText: 'A', id: '.a' }],
      relayOptions: { additionalNodes: [custom] }
   })
   assert.deepEqual(sock.calls[0].options.additionalNodes, [custom])
})

test('form_message .daftar: wire sendA2UIForm + biz node lengkap v2, tanpa biz ganda', async () => {
   const sock = fakeSock()
   const options = registrationFormMessage()
   await sendFormMessage(sock, JID, {
      body: options.body, footer: options.footer, button: options.button, payload: options.payload
   })
   assert.equal(sock.calls.length, 1)
   const call = sock.calls[0]
   const interactive = call.message.interactiveMessage
   assert.equal(interactive.body.text, options.body)
   assert.equal(interactive.footer.text, options.footer)
   assert.deepEqual(interactive.nativeFlowMessage.buttons, [
      { name: 'form_message', buttonParamsJson: JSON.stringify({ display_text: 'Isi Form' }) }
   ])
   assert.deepEqual(JSON.parse(interactive.nativeFlowMessage.messageParamsJson), buildRegistrationFormPayload())
   assert.equal(interactive.nativeFlowMessage.messageVersion, 1)
   // Satu biz node saja, lengkap gaya 1.4.7, native_flow v2 form_message.
   assert.equal(call.options.additionalNodes.filter(node => node.tag === 'biz').length, 1)
   assertLegacyBiz(call)
   assert.deepEqual(flowOf(call).attrs, { v: '2', name: 'form_message' })
})
