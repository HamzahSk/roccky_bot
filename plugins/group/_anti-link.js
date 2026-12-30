import { frame } from '../../lib/functions/utilities.js'
import { isURL, isWhatsAppURL } from '../../lib/functions/common.js'
import { SCHEMA } from '../../lib/constants.js'

// One warning per message across all passive moderation plugins, counted
// per violation kind (link/spam/porn/manual) so thresholds do not leak
// into each other. warningPoint stays as the displayed total. Reaching a
// kind's max kicks and resets that kind, so a returning member does not
// start one violation away from another kick.
export const handleWarning = async (m, {
   sock,
   participant,
   group,
   kind = 'manual',
   note,
   max = 5
} = {}) => {
   if (m.__moderationWarned) return false
   if (!participant && group) {
      group.participants ||= {}
      participant = group.participants[m.sender] ||= { ...SCHEMA.Participant }
   }
   if (!participant) return false
   Object.defineProperty(m, '__moderationWarned', { value: true, configurable: true })
   participant.warnings = participant.warnings && typeof participant.warnings === 'object' ? participant.warnings : {}
   const count = (Number(participant.warnings[kind]) || 0) + 1
   participant.warnings[kind] = count
   participant.warningPoint = (Number(participant.warningPoint) || 0) + 1
   const kicked = count >= max
   const print = frame('WARNING', kicked ? [
      `👋🏻 Good bye!`,
      `*Warning*: ${max} / ${max}`
   ] : [
      note,
      `*Warning*: ${count} / ${max}`
   ], '⚠️')
   await sock.sendMessage(m.chat, {
      delete: {
         remoteJid: m.chat,
         fromMe: false,
         id: m.id,
         participant: m.sender
      }
   })
   await m.reply(print)
   if (kicked) {
      participant.warnings[kind] = 0
      participant.warningPoint = Math.max(0, participant.warningPoint - count)
      await sock.groupParticipantsUpdate(m.chat, [m.sender], 'remove')
   }
   return true
}

export default {
   async run(m, {
      sock,
      group,
      isPartner,
      isAdmin,
      body
   }) {
      if (isPartner || isAdmin) return
      // Exactly one warning per message, even if both rules match.
      if (group.antiWALink && isWhatsAppURL(body)) {
         return await handleWarning(m, {
            sock,
            group,
            participant: group.participants?.[m.sender],
            kind: 'link',
            note: `5 warnings and you’ll be removed. No sending group or channel links.`
         })
      }
      else if (group.antiLink && isURL(body)) {
         return await handleWarning(m, {
            sock,
            group,
            participant: group.participants?.[m.sender],
            kind: 'link',
            note: `5 warnings and you’ll be removed. No more sending any type of link.`
         })
      }
   },
   group: true,
   botAdmin: true
}