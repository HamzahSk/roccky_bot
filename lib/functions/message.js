// Native-flow payloads follow DOCS_BAILEYS.md. The biz node is built here:
// elaina 1.5.1's relayMessage emits a stripped biz node (native_flow_name
// only) and buttons stopped rendering live, while 1.4.7 sent biz attrs
// (actual_actors/host_storage/privacy_mode_ts) + a quality_control decision
// node. Passing our biz node via additionalNodes makes relayMessage keep it
// instead of generating its own. form_message (.daftar) goes through
// sendFormMessage below for the same reason: MB.sendA2UIForm always
// prepends the fork's stripped biz node (additionalNodes cannot replace
// it, only duplicate it) and the form did not render live either, while
// buttons came back once the legacy biz node returned.
import { randomBytes } from 'node:crypto'
import { generateWAMessageFromContent, prepareWAMessageMedia } from 'baileys'
import { Func } from '#func'
import { reportError, positiveInt } from '../runtime.js'
import { fetchBuffer } from '../http.js'

export const stripNullish = value => {
   if (value == null) return undefined
   // Media keys/hashes are protobuf bytes, not dictionaries of numeric keys.
   if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value
   if (Array.isArray(value)) return value.map(stripNullish).filter(value => value !== undefined)
   if (typeof value !== 'object') return value
   return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, stripNullish(value)]).filter(([, value]) => value !== undefined))
}
export const buttonToNativeFlow = button => {
   const btn = typeof button === 'string' ? { type: 'reply', displayText: button, id: button } : button
   if (!btn || typeof btn !== 'object') throw new TypeError('Invalid interactive button')
   // Preserve raw native-flow parameters before considering friendly aliases.
   if (btn.name && btn.buttonParamsJson !== undefined) {
      const params = typeof btn.buttonParamsJson === 'string' ? JSON.parse(btn.buttonParamsJson) : btn.buttonParamsJson
      return { name: btn.name, buttonParamsJson: JSON.stringify(params) }
   }
   const label = String(btn.displayText || btn.text || btn.title || '')
   const type = (btn.type || btn.name || '').toLowerCase()
   let name, params
   if (['reply', 'quick_reply'].includes(type)) { name = 'quick_reply'; params = { display_text: label, id: String(btn.id ?? btn.value ?? '') } }
   else if (['url', 'cta_url'].includes(type)) { name = 'cta_url'; params = { display_text: label, url: btn.url, merchant_url: btn.url } }
   else if (['call', 'cta_call'].includes(type)) { name = 'cta_call'; params = { display_text: label, phone_number: btn.phoneNumber ?? btn.id } }
   else if (['list', 'single_select', 'sections'].includes(type)) {
      name = 'single_select'
      params = { title: btn.title || label, sections: (btn.sections || []).map(section => ({ title: section.title || '', rows: (section.rows || []).map(row => ({ title: row.title || '', description: row.description || '', id: String(row.id ?? row.title ?? '') })) })) }
   } else throw new TypeError('Unsupported interactive button')
   return { name, buttonParamsJson: JSON.stringify(params) }
}
export const buildNativeFlow = (buttons = [], messageParams = {}) => {
   const native = buttons.map(buttonToNativeFlow)
   const replies = native.filter(btn => btn.name === 'quick_reply').length
   if (replies && replies !== native.length) throw new TypeError('Quick replies must not mix with CTA/list buttons')
   if (native.length > (replies ? 10 : 3)) throw new RangeError('Too many interactive buttons')
   for (const btn of native) {
      const params = JSON.parse(btn.buttonParamsJson)
      if (btn.name === 'quick_reply' && (!params.id || !params.display_text)) throw new TypeError('Quick reply requires a label and command')
      if (btn.name === 'cta_url' && !/^https?:\/\//i.test(params.url)) throw new TypeError('CTA requires an absolute URL')
   }
   return { buttons: native, messageParamsJson: JSON.stringify(messageParams), messageVersion: 1 }
}
export const toFallbackText = ({ text = '', header = '', footer = '', buttons = [], cards = [] }) => {
   const lines = [header, text, footer]
   for (const button of buttons) {
      try {
         const btn = buttonToNativeFlow(button), p = JSON.parse(btn.buttonParamsJson)
         if (btn.name === 'single_select') for (const section of p.sections || []) {
            if (section.title) lines.push(section.title)
            for (const row of section.rows || []) lines.push(`${row.title || ''}: ${row.id || ''}`)
         }
         else lines.push(`${p.display_text || ''}: ${p.id || p.url || p.phone_number || p.copy_code || ''}`)
      } catch { if (typeof button === 'object') lines.push(`${button.displayText || button.title || ''}: ${button.id || button.url || ''}`) }
   }
   for (const card of cards) lines.push(toFallbackText({ ...card, header: card.title }))
   return lines.filter(Boolean).join('\n\n')
}
const normalizeQuoted = quoted => quoted?.key && quoted?.msg && !quoted.message ? { key: quoted.key, message: { [quoted.type || 'extendedTextMessage']: quoted.msg } } : quoted || undefined
// Biz node shape that rendered live on elaina 1.4.7 (see header comment).
const NAMED_FLOW_BUTTONS = new Set(['mpm', 'cta_catalog', 'send_location', 'call_permission_request', 'wa_payment_transaction_details', 'automated_greeting_message_view_catalog', 'form_message'])
export const buildBizNode = interactiveMessage => {
   const firstButtonName = interactiveMessage?.nativeFlowMessage?.buttons?.[0]?.name
   const qualityContent = {
      tag: 'quality_control',
      attrs: { decision_id: randomBytes(20).toString('hex'), source_type: 'third_party' },
      content: [{ tag: 'decision_source', attrs: { value: 'df' } }]
   }
   const attrs = {
      actual_actors: '2',
      host_storage: '2',
      privacy_mode_ts: `${Math.floor(Date.now() / 1000)}`
   }
   if (firstButtonName === 'review_and_pay' || firstButtonName === 'payment_info') {
      attrs.native_flow_name = firstButtonName === 'review_and_pay' ? 'order_details' : firstButtonName
      return { tag: 'biz', attrs, content: [qualityContent] }
   }
   const flowName = NAMED_FLOW_BUTTONS.has(firstButtonName) ? firstButtonName : 'mixed'
   return {
      tag: 'biz',
      attrs,
      content: [
         {
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: flowName === 'mixed' ? '9' : '2', name: flowName } }]
         },
         qualityContent
      ]
   }
}
const relay = async (sock, jid, interactiveMessage, options) => {
   const message = generateWAMessageFromContent(jid, { interactiveMessage: stripNullish(interactiveMessage) }, { quoted: normalizeQuoted(options.quoted), userJid: sock.user?.id })
   const relayOptions = { ...options.relayOptions }
   const additionalNodes = [...(relayOptions.additionalNodes || [])]
   if (!additionalNodes.some(node => node?.tag === 'biz')) additionalNodes.push(buildBizNode(interactiveMessage))
   await sock.relayMessage(jid, message.message, { ...relayOptions, additionalNodes, messageId: message.key.id })
   return message
}
const prepareHeader = async (sock, options, carousel = false) => {
   const kind = options.document ? 'document' : options.image ? 'image' : options.video ? 'video' : null
   if (carousel && !['image', 'video'].includes(kind)) throw new TypeError('Carousel cards require image or video')
   let media = {}
   if (kind) {
      let source = options[kind]
      if (typeof source === 'string' && /^https?:\/\//i.test(source)) source = (await fetchBuffer(source, { maxBytes: positiveInt(global.interactiveMediaMaxBytes, 8 * 1024 * 1024) })).buffer
      media = await prepareWAMessageMedia({ [kind]: typeof source === 'string' ? { url: source } : source,
         fileName: options.fileName, mimetype: options.mimetype,
         jpegThumbnail: options.jpegThumbnail, seconds: options.seconds },
      { upload: sock.waUploadToServer, mediaUploadTimeoutMs: positiveInt(global.requestTimeout, 30000) })
      if (!media[`${kind}Message`]) throw new Error('Interactive header preparation failed')
   }
   return { title: String(options.header || options.title || ''), hasMediaAttachment: !!kind, ...media }
}
const sendWithFallback = async (sock, jid, options, build) => {
   const fallbackText = options.fallbackText || toFallbackText(options)
   if (options.textOnly || global.interactiveMenuMode === 'text') return sock.sendText(jid, fallbackText, options.quoted)
   try { return await relay(sock, jid, await build(), options) }
   catch (error) {
      reportError('Interactive delivery', error)
      if (options.fallback === false) throw error
   }
   // Outside the catch: a failed fallback is propagated once, never retried here.
   return sock.sendText(jid, fallbackText, options.quoted)
}
export const sendInteractiveMessage = (sock, jid, options = {}) => sendWithFallback(sock, jid, options, async () => ({
   body: { text: String(options.text || '') }, footer: options.footer ? { text: String(options.footer) } : undefined,
   header: await prepareHeader(sock, options), contextInfo: options.contextInfo || {},
   nativeFlowMessage: buildNativeFlow(options.buttons, options.messageParams)
}))
export const sendButton = (sock, jid, options = {}, buttons, quoted) => Func.sendInteractiveMessage(sock, jid, typeof options === 'string' ? { text: options, buttons, quoted } : options)
export const sendList = (sock, jid, options = {}, sections, quoted) => {
   if (typeof options === 'string') options = { text: options, sections, quoted }
   return Func.sendInteractiveMessage(sock, jid, { ...options, buttons: [{ type: 'list', title: options.title || options.buttonText || 'Pilih', sections: options.sections || [] }] })
}
export const sendSections = (...args) => Func.sendList(...args)
export const sendCard = (...args) => Func.sendInteractiveMessage(...args)
export const sendCarousel = (sock, jid, options = {}) => sendWithFallback(sock, jid, options, async () => {
   if (!options.cards?.length || options.cards.length > 10) throw new RangeError('Carousel requires 1–10 cards')
   const cards = []
   for (const card of options.cards) cards.push({
      body: { text: String(card.text || '') }, footer: card.footer ? { text: String(card.footer) } : undefined,
      header: await prepareHeader(sock, card, true), nativeFlowMessage: buildNativeFlow(card.buttons, card.messageParams)
   })
   return { body: { text: String(options.text || '') }, footer: options.footer ? { text: String(options.footer) } : undefined,
      contextInfo: options.contextInfo || {}, carouselMessage: { cards, messageVersion: 1 } }
})

// a2ui_form form_message, mirroring MB.sendA2UIForm's wire exactly
// (interactiveMessage body/footer, nativeFlowMessage form_message button +
// messageParamsJson payload, messageVersion 1) except the biz node: ours
// carries the legacy attrs + quality_control with native_flow v2
// name=form_message, instead of the fork's stripped node.
export const sendFormMessage = (sock, jid, { body, footer, button = 'Open form', payload, quoted } = {}) => {
   if (!payload || typeof payload !== 'object') throw new TypeError('sendFormMessage requires a form payload object')
   return relay(sock, jid, {
      body: body ? { text: String(body) } : undefined,
      footer: footer ? { text: String(footer) } : undefined,
      nativeFlowMessage: {
         buttons: [{ name: 'form_message', buttonParamsJson: JSON.stringify({ display_text: String(button) }) }],
         messageParamsJson: JSON.stringify(payload),
         messageVersion: 1
      }
   }, { quoted })
}
