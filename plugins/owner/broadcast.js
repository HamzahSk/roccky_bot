import { delay, isPnUser } from 'baileys'

import { FAKE_QUOTE } from '../../lib/constants.js'
import { fetchAsBuffer, frame } from '../../lib/functions/utilities.js'
import { greeting } from '../../lib/functions/date-time.js'
import { isMimeWebP, randomHex } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

const DEFAULT_BROADCAST_COOLDOWN = 10000

export default {
   command: ['broadcast', 'broadcastgc', 'broadcastgcsw'],
   hidden: ['bc', 'bcgc', 'bcgcsw', 'jpm'],
   category: 'owner',
   async run(m, {
      db,
      store,
      setting,
      sock,
      command,
      isPrefix,
      text
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         const body = text ?? q?.body
         if (!body)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} fresh updates!`)
         await m.react('🕒')
         const isPrivate = command === 'broadcast' ||
            command === 'bc' ||
            command === 'jpm'
         const isGroup = command === 'broadcastgc' || command === 'bcgc'
         const isGroupStatus = command === 'broadcastgcsw' || command === 'bcgcsw'
         const bufferMedia = await q.download?.()
         const printBody = isGroupStatus ? body : frame('BROADCAST', body.split(/\r?\n/), '📣')
         const ids = []
         if (isPrivate) {
            const alreadyInside = new Set()
            for (const userId of db.users.keys())
               if (isPnUser(userId))
                  ids.push(userId)
            for (const group of store.groupMetadata.values()) {
               const participants = group.participants
               for (let i = 0, length = participants.length; i < length; i++) {
                  const phoneNumber = participants[i].phoneNumber
                  if (phoneNumber && !alreadyInside.has(phoneNumber)) {
                     alreadyInside.add(phoneNumber)
                     ids.push(phoneNumber)
                  }
               }
            }
         }
         else if (isGroup || isGroupStatus)
            for (const id of store.groupMetadata.keys())
               ids.push(id)
         else
            ids.push(sock.user.decodedId)
         const broadcastCooldown =
            setting.broadcastCooldown >= 1000 ?
               setting.broadcastCooldown :
               DEFAULT_BROADCAST_COOLDOWN
         const recipients = [...new Set(ids)]
         // Fetch the thumbnail once, not once per recipient.
         const thumbnail = bufferMedia ? null :
            await fetchAsBuffer('./media/Image/broadcast.jpg').catch(() => null)
         let sent = 0, failed = 0
         for (let index = 0; index < recipients.length; index++) {
            const id = recipients[index]
            try {
               if (bufferMedia)
                  await sock.sendMedia(id, bufferMedia, printBody, FAKE_QUOTE, {
                     sticker: isMimeWebP(mimetype),
                     groupStatus: isGroupStatus,
                     mentionAll: true,
                     contextInfo: {
                        isForwarded: true,
                        forwardingScore: 999
                     }
                  })
               else
                  await sock.sendText(id, printBody, FAKE_QUOTE, {
                     groupStatus: isGroupStatus,
                     mentionAll: true,
                     contextInfo: {
                        isForwarded: true,
                        forwardingScore: 999
                     },
                     externalAdReply: {
                        title: botName,
                        body: greeting(),
                        thumbnail,
                        largeThumbnail: true
                     }
                  }, {
                     backgroundColor: randomHex()
                  })
               sent++
            } catch (error) {
               // One bad recipient must not stop the rest of the broadcast.
               failed++
               reportError('Plugin owner/broadcast recipient', error)
            }
            if (index < recipients.length - 1) await delay(broadcastCooldown)
         }
         await m.reply(failed ?
            `✅ Broadcast sent to ${sent} chats, failed for ${failed} chats.` :
            `✅ Successfully sent broadcast to ${sent} chats.`)
      }
      catch (error) {
         reportError('Plugin owner/broadcast', error)
         await m.reply('❌ Broadcast gagal diproses. Coba lagi nanti.')
      }
   },
   owner: true
}