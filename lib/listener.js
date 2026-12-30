import { FAKE_QUOTE, G_US, LID, SECOND, SCHEMA, STATUS_REACTIONS } from './constants.js'
import { Serialize, shouldUpdatePresence, StickerCommand } from './serialize.js'

import { Func } from '#func'
import { Scrap } from '#scrap'
import { CommandIndex, EventIndex } from './plugins.js'
import Client from './socket-client.js'
import { recordButtonEvent } from './feature-sessions.js'

import Scheduler from './components/scheduler.js'
import { prepareUser, featureLimitCost, gainExp, createMainGroupResolver, announceLevelUp } from './user-progression.js'
import { positiveInt, reportError, withTimeout } from './runtime.js'

// Returns true on success, false on failure/timeout so callers can refund
// reserved limit/energy. A hung plugin releases the dispatch after
// pluginTimeoutMs instead of stalling its chat queue forever.
export const runPlugin = async (plugin, m, context) => {
   try {
      const result = await withTimeout(() => plugin.run(m, context),
         positiveInt(global.pluginTimeoutMs, 120000, 900000), 'Plugin ' + (context.command || 'event'))
      // Passive contract: returning true/'handled' (or setting
      // context.handled) consumes the message — later passive handlers,
      // including the agent, must not answer it again.
      if (result === true || result === 'handled') context.handled = true
      return true
   } catch (error) {
      reportError('Plugin ' + (context.command || 'event'), error)
      try { await context.sock.sendText(m.chat, '❌ Fitur gagal diproses. Coba lagi nanti.', m) }
      catch (sendError) { reportError('Plugin error response', sendError) }
      return false
   } finally { context.db.requestWrite() }
}

// Disable applies to the whole handler: disabling a visible command also
// disables its hidden aliases (and vice versa), not just the typed name.
export const isHandlerDisabled = (setting, plugin, command) => {
   const disabled = Array.isArray(setting?.disabledCommand) ? setting.disabledCommand : []
   if (!disabled.length) return false
   const names = [command, ...[].concat(plugin?.command || []), ...[].concat(plugin?.hidden || [])]
   return names.some(name => name && disabled.includes(name))
}

export const isMetadataStale = (fetchedAt, now = Date.now(), ttlMs = positiveInt(global.groupMetadataTtlMs, 300000, 3600000)) =>
   !fetchedAt || now - fetchedAt >= ttlMs

// Participants may be keyed by phone JID, LID, or both depending on the
// event source; match on any known identity, never just participant.id.
export const findMetadataParticipant = (metadata, identities) => {
   const wanted = new Set([].concat(identities || []).filter(Boolean))
   return metadata?.participants?.find(participant =>
      [participant.id, participant.phoneNumber, participant.lid].some(id => id && wanted.has(id)))
}

const permissionRules = [
   ['owner', 'isOwner', '⚠️ Perintah ini hanya untuk owner.'],
   ['partner', 'isPartner', '⚠️ Perintah ini hanya untuk partner.'],
   ['premium', 'isPremium', '⚠️ Perintah ini hanya untuk pengguna premium.'],
   ['group', 'isGroup', '⚠️ Perintah ini hanya dapat digunakan di dalam grup.'],
   ['private', 'isPrivate', '⚠️ Perintah ini hanya dapat digunakan di chat pribadi.'],
   ['admin', 'isAdmin', '⚠️ Perintah ini hanya untuk admin grup.'],
   ['botAdmin', 'isBotAdmin', '⚠️ Perintah ini akan berfungsi jika bot menjadi admin.']
]
export const permissionError = (plugin, m, context) => {
   for (const [flag, key, message] of permissionRules)
      if (plugin[flag] && !(key === 'isGroup' || key === 'isPrivate' ? m[key] : context[key])) return message
}

const IgnoreProtocolTypes = new Set([5, 6, 9, 17])

// Passive features first, agent last; stable for equal priority.
export const sortPassiveEvents = events => [...events].sort((a, b) =>
   Number(Boolean(a?.agentPassive)) - Number(Boolean(b?.agentPassive)))

// Agent run_command synthetic messages (see lib/agent.js): internal
// dispatch, not a new user message. Force-dispatch the command and never
// fall through to suggestions/passive handlers (the passive agent used
// to answer its own synthetic command with "agent masih mengerjakan
// pesan sebelumnya"). Symbol.for avoids an import cycle with lib/agent.js.
const AGENT_INTERNAL_COMMAND = Symbol.for('roccky.agent.internalCommand')

export default (db, store, { onMessage } = {}) => {
   let resolveMainGroup = createMainGroupResolver()
   let sock = null,
      scheduler = null,
      setting = db.getSetting()
   const metadataFetchedAt = new Map(), metadataInFlight = new Map()
   // Group metadata drives admin permission, so it must not be trusted
   // forever: refresh after a TTL, after reconnect (bind clears stamps),
   // and fall back to the stale copy only if a refresh fails.
   const fetchGroupMetadata = async chat => {
      const cached = store.getGroup(chat)
      if (cached?.participants && !isMetadataStale(metadataFetchedAt.get(chat))) return cached
      if (metadataInFlight.has(chat)) return metadataInFlight.get(chat)
      const request = (async () => {
         try {
            const metadata = await sock.groupMetadata(chat)
            metadataFetchedAt.set(chat, Date.now())
            store.setGroup(chat, metadata)
            return metadata
         } catch (error) {
            if (cached?.participants) { reportError('Group metadata refresh; using stale copy', error); return cached }
            throw error
         } finally { metadataInFlight.delete(chat) }
      })()
      metadataInFlight.set(chat, request)
      return request
   }

   return {
      bind: (socket) => {
         if (!socket) return

         scheduler?.stop()
         metadataFetchedAt.clear()
         sock = socket
         resolveMainGroup = createMainGroupResolver()

         scheduler = Scheduler({
            db,
            notify: async (type, data, remaining) => {
               if (
                  !sock?.sendText ||
                  !setting.notifier
               ) return

               if (type === 'user')
                  await sock.sendText(data.jid, `📣 Akses premium kamu akan berakhir dalam *${Func.toTime(remaining)}*`, FAKE_QUOTE)
               else if (type === 'group')
                  await sock.sendText(data.id, `📣 Masa aktif bot untuk grup ini akan berakhir dalam ${Func.toTime(remaining)}`, FAKE_QUOTE, { mentionAll: true })

               // Tidak blokir jalur pesan: cukup tandai dirty, flush digabung & dijadwalkan
               store.requestWrite()
               db.requestWrite()
            },
            expire: async (type, data) => {
               if (
                  !sock?.sendText ||
                  !setting.notifier
               ) return

               if (type === 'user')
                  await sock.sendText(data.jid, '📣 Akses premium kamu telah berakhir.', FAKE_QUOTE)
               else if (type === 'group') {
                  await sock.sendText(data.id, '📣 Masa aktif bot untuk grup ini telah berakhir.', FAKE_QUOTE, { mentionAll: true })
                  await sock.groupLeave(data.id)
                  store.deleteGroup(data.id)
                  db.deleteGroup(data.id)
               }

               store.requestWrite()
               db.requestWrite()
            }
         })

         return Client(sock, {
            db,
            updatePresence: setting.typingPresence,
            delayWithPresence: setting.slowMode,
            secureMetaServiceLabel: setting.secureLabel
         })
      },
      call: async ({ callerPn, from, id, status }) => {
         setting = db.getSetting()

         if (!setting.rejectCall) return

         if (status === 'offer') {
            let callFrom = callerPn || from
            if (callFrom?.endsWith(LID)) {
               const result = await sock.findUserId(callFrom)
               if (result.phoneNumber && !result.phoneNumber.startsWith('id'))
                  callFrom = result.phoneNumber
            }

            const userData = db.getUser(callFrom)

            await sock.rejectCall(id, from)

            if (
               !userData ||
               callFrom === `${ownerNumber}@s.whatsapp.net`
            ) return

            if (userData.callAttempt >= 3) {
               await sock.sendText(callFrom, '⚠️ Kamu telah menelepon berkali-kali. Akun kamu akan otomatis diblokir.')
               return sock.updateBlockStatus(callFrom, 'block')
            }

            ++userData.callAttempt
            db.requestWrite()

            await sock.sendText(callFrom, '⚠️ Jangan menelepon lagi, atau kamu akan diblokir.')
         }
      },
      message: async (message, { receivedAt } = {}) => {
         setting = db.getSetting()

         const timestampMs = Date.now()

         // Age is judged at receipt, not after queueing: a command that
         // waited behind slow plugins must not expire silently.
         const ageSec = ((receivedAt || timestampMs) / SECOND) - Number(message.messageTimestamp)
         if (!message.message || ageSec > (global.ignoreOldMessageTS ?? 30)) return

         const internalAgentCommand = message[AGENT_INTERNAL_COMMAND] === true
         const m = Serialize(sock, store, setting, message)
         if (internalAgentCommand)
            Object.defineProperty(m, AGENT_INTERNAL_COMMAND, { value: true })

         const msg = m.msg || {}

         const protocolType = msg.type
         if (
            !m.type ||
            IgnoreProtocolTypes.has(protocolType) ||
            store.hasMessage(m)
         ) return

         store.setMessage(m)

         // Optional observer (MCP recent_messages ring buffer). Isolated:
         // a failing observer must never break message dispatch. Internal
         // agent commands are not user messages; keep them out.
         if (onMessage && !internalAgentCommand) {
            try { onMessage(m) } catch (error) { reportError('Message observer', error) }
         }

         StickerCommand(m, setting.stickerCommand)

         // Button/list/form taps are shared session events: the agent
         // learns what the user just pressed (and which task it started)
         // instead of re-executing it. Internal synthetic commands are
         // not user taps.
         if (!internalAgentCommand) {
            try { recordButtonEvent(m, { setting }) } catch { /* best-effort */ }
         }

         const body = m.body,
            isPrefix = m.prefix,
            command = m.command,
            text = m.text,
            args = m.args,
            isHasPrefix = m.isHasPrefix

         let groupMetadata = store.getGroup(m.chat)

         let user = db.getUser(m.sender)
         let group = db.getGroup(m.chat)

         if (!user) {
            user = {
               ...SCHEMA.User,
               jid: m.sender,
               lid: m.senderLid,
               name: m.pushName,
               createdAt: timestampMs,
               lastActiveAt: timestampMs
            }

            db.updateUser(m.sender, user)
            user = db.getUser(m.sender)
         }

         if (!user.jid)
            user.jid = m.sender

         if (!user.lid)
            user.lid = m.senderLid

         user.name = m.pushName
         user.lastSeen = timestampMs
         user.lastActiveAt = timestampMs

         const isOwner = m.fromMe || m.sender === `${ownerNumber}@s.whatsapp.net`
         const isPartner = isOwner || (Array.isArray(setting.partner) && setting.partner.includes(m.sender))
         const isPremium = isPartner || user.premiumExpiry > timestampMs
         prepareUser(user, timestampMs)
         const isBanned = user.banned

         const isSelf = setting.self
         const isGroupOnly = setting.groupOnly
         const isNoPrefix = setting.noPrefix

         const shouldFindTopSuggestions = setting.commandSuggestions
         const shouldReadMessage = setting.readMessage
         const shouldReactStatus = setting.reactStatus

         let isAdmin = false,
            isBotAdmin = false

         if (m.isGroup) {
            groupMetadata = await fetchGroupMetadata(m.chat)

            if (!group) {
               group = {
                  ...SCHEMA.Group,
                  id: m.chat,
                  name: groupMetadata.subject
               }

               db.updateGroup(m.chat, group)
               group = db.getGroup(m.chat)
            }

            group.name = groupMetadata.subject
            group.lastActivity = timestampMs

            let memberData = group.participants[m.sender]
            let botMemberData = group.participants[sock.user.decodedId]

            if (botMemberData) {
               botMemberData.messages++
               botMemberData.lastSeen = timestampMs

               isBotAdmin = botMemberData.isAdmin
            }
            else {
               const participants = groupMetadata.participants

               for (let i = 0, participantsLength = participants.length; i < participantsLength; i++) {
                  const participant = participants[i]

                  if (participant.admin) {
                     if (!isBotAdmin && participant.id === sock.user.decodedLid)
                        isBotAdmin = true

                     if (isBotAdmin) break
                  }
               }

               group.participants[sock.user.decodedId] = {
                  ...SCHEMA.Participant,
                  isAdmin: isBotAdmin,
                  messages: 1,
                  lastSeen: timestampMs
               }
            }

            if (memberData) {
               memberData.messages++
               memberData.lastSeen = timestampMs

               isAdmin = memberData.isAdmin
            }
            else {
               const participants = groupMetadata.participants

               for (let i = 0, participantsLength = participants.length; i < participantsLength; i++) {
                  const participant = participants[i]

                  if (participant.admin) {
                     if (
                        !isAdmin &&
                        (
                           participant.phoneNumber === m.sender ||
                           participant.id === m.senderLid
                        )
                     )
                        isAdmin = true

                     if (isAdmin) break
                  }
               }

               memberData = group.participants[m.sender] = {
                  ...SCHEMA.Participant,
                  isAdmin,
                  messages: 1,
                  lastSeen: timestampMs
               }
            }

            const adminIds = new Set(groupMetadata.participants.filter(p => p.admin).flatMap(p => [p.id, p.phoneNumber, p.lid]).filter(Boolean))
            isAdmin = adminIds.has(m.sender) || adminIds.has(m.senderLid)
            isBotAdmin = adminIds.has(sock.user.decodedId) || adminIds.has(sock.user.decodedLid)
            memberData.isAdmin = isAdmin
            group.participants[sock.user.decodedId].isAdmin = isBotAdmin

            if (!Func.isEmptyObject(user.afkContext)) {
               const print = Func.frame('HALO', [
                  `💭 Sistem mendeteksi aktivitas dari @${user.jid.split('@')[0]} setelah offline selama: ${Func.toTime(timestampMs - user.afkTimestamp)}`,
                  `🏷️ *Alasan*: ${user.afkReason || '-'}`
               ], '👀')
               await sock.sendText(m.chat, print, user.afkContext)
               user.afkReason = ''
               user.afkContext = {}
               user.afkTimestamp = -1
            }

            if (protocolType == 3)
               groupMetadata.ephemeralDuration = msg.ephemeralExpiration
         }

let fileSize = 0

      const fileLength = msg.fileLength
      if (fileLength && fileLength.low)
         fileSize = fileLength.low

      // Tandai data berubah (coalesced async flush) - jangan blokir jalur pesan
      db.requestWrite()

      if (m.isMe) {
            setting.messageEgress++
            setting.byteEgress += fileSize
            return
         }

         setting.messageIngress++
         setting.byteIngress += fileSize

         if (!isOwner && isSelf) return

         if (m.isPrivate && !isPartner && isGroupOnly) return

         if (
            !m.fromMe &&
            shouldReadMessage &&
            shouldUpdatePresence(m.message)
         )
            await sock.readMessages([m.key])

         if (
            m.isStatus &&
            m.type !== 'protocolMessage' &&
            !m.fromMe &&
            shouldReactStatus
         )
            return m.react(Func.randomValue(STATUS_REACTIONS), {
               statusJidList: [m.sender]
            })

         if (m.isGroup && !isAdmin && group.adminOnly) return

         if (m.isGroup && group.mute && command !== 'unmute') return

         const context = {
            sock,
            db,
            store,
            user,
            group,
            setting,
            body,
            groupMetadata,
            isOwner,
            isPartner,
            isPremium,
            isBanned,
            isAdmin,
            isBotAdmin,
            isPrefix,
            internalAgentCommand,
            command,
            text,
            args,
            Func,
            Scrap,
            func: Func,
            scrap: Scrap,
            sendInteractiveMessage: (jid, options = {}) => sock.sendInteractiveMessage(jid, options),
            sendButton: (jid, options = {}) => sock.sendButton(jid, options),
            sendList: (jid, options = {}) => sock.sendList(jid, options),
            sendSections: (jid, options = {}) => sock.sendSections(jid, options),
            sendCard: (jid, options = {}) => sock.sendCard(jid, options),
            sendCarousel: (jid, options = {}) => sock.sendCarousel(jid, options)
         }

         if (!internalAgentCommand && !isBanned && !m.fromMe && !m.isStatus && (m.isPrivate || m.isGroup) && shouldUpdatePresence(m.message)) {
            const mainGroupJid = m.isGroup ? await resolveMainGroup(sock, timestampMs) : null
            const reward = gainExp(user, { now: Date.now(), mainGroup: !!mainGroupJid && m.chat === mainGroupJid })
            db.requestWrite()
            if (reward) await announceLevelUp(m, context, reward)
         }

         let plugin = null
         // Internal agent commands dispatch even when the synthetic prefix
         // is not in the configured prefix list; the agent already chose
         // a real registry command.
         if (isHasPrefix || isNoPrefix || internalAgentCommand)
            plugin = CommandIndex.get(command)

         if (plugin) {
            if (isBanned && command !== 'profile')
               return m.reply('🚫 Kamu telah dibanned oleh staf BOT.')

            if (isHandlerDisabled(setting, plugin, command))
               return m.reply('❌ Fitur ini sedang dinonaktifkan.')

            const denied = permissionError(plugin, m, context)
            if (denied) return m.reply(denied)

            // Refund policy (explicit): limit/energy are reserved before
            // the handler runs and refunded in full if it throws or times
            // out. Users pay only for a handler that completes; a reply
            // of "wrong format" from a completed handler still costs.
            prepareUser(user)
            const limitCost = isPartner ? 0 : featureLimitCost(plugin)
            const energyCost = isPartner || !plugin.energy ? 0 :
               plugin.energy === true ? 1 :
               typeof plugin.energy === 'number' ? plugin.energy : 0
            if (limitCost > 0 && user.limit < limitCost)
               return m.reply(`⚠️ Limit tidak cukup (perlu ${limitCost}). Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${isPrefix}claim\`.`)
            if (energyCost > 0 && user.energy < energyCost)
               return m.reply(`⚠️ Energi kamu tidak cukup (perlu ${energyCost}). Energi terisi kembali pukul 00.00 atau gunakan perintah \`${isPrefix}chargeenergy\`.`)
            if (limitCost > 0) user.limit -= limitCost
            if (energyCost > 0) user.energy -= energyCost
            if (limitCost > 0 || energyCost > 0) db.requestWrite()

            user.commandUsage++

            const succeeded = await runPlugin(plugin, m, context)
            if (!succeeded && (limitCost > 0 || energyCost > 0)) {
               user.limit += limitCost
               user.energy += energyCost
               db.requestWrite()
            }
         }
         else {
            // Internal agent dispatch that matched no command must not
            // fall into suggestions/passive handlers (busy-message loop).
            if (internalAgentCommand) return
            let suggestions = null
            if (shouldFindTopSuggestions && isHasPrefix)
               suggestions = Func.findTopSuggestions(command)

            if (suggestions && suggestions.length) {
               const printSuggestions = Func.frame('APAKAH MAKSUD ANDA', suggestions.map(suggestion =>
                  `${isPrefix + suggestion.command} (${suggestion.similarity.toFixed(0)}%)`
               ), '🔍')
               return m.reply(printSuggestions)
            }

            // One message, one handler: passive features run first, the
            // agent (agentPassive) always last; a handler that returns
            // true/'handled' consumes the message for everyone after it.
            context.handled = false
            const events = sortPassiveEvents(EventIndex)
            for (const event of events) {
               if (!event?.run) continue
               if (context.handled) break

               if (isBanned) continue

               if (permissionError(event, m, context)) continue

               await runPlugin(event, m, context)
            }
         }
      },
      participant: async ({ id, author, participant, action }) => {
         const timestampMs = Date.now()
         participant = typeof participant === 'string' ? { id: participant } : participant
         if (!participant?.id) return

         let group = db.getGroup(id)
         let groupMetadata = await fetchGroupMetadata(id)

         if (!group) {
            group = {
               ...SCHEMA.Group,
               id,
               name: groupMetadata.subject
            }

            db.updateGroup(id, group)
            group = db.getGroup(id)
         }

         group.name = groupMetadata.subject
         group.lastActivity = timestampMs

         if (author?.endsWith(LID)) {
            const result = await sock.findUserId(author)
            if (result?.phoneNumber && !result.phoneNumber.startsWith('id')) {
               author = result.phoneNumber
            }
         }

         let userId = participant.phoneNumber
         if (!userId) {
            const result = await sock.findUserId(participant.id)
            userId = result.phoneNumber || participant.id
         }

         let memberData = group.participants[userId]
         if (!memberData)
            memberData = group.participants[userId] = {
               ...SCHEMA.Participant
            }

         const isMuted = group.mute
         const isBotAdmin = groupMetadata.participants.some(p => p.admin && [p.id, p.phoneNumber, p.lid].some(id => id && [sock.user.decodedId, sock.user.decodedLid].includes(id)))

         if (action === 'add') {
            if (!findMetadataParticipant(groupMetadata, [participant.id, participant.phoneNumber, participant.lid, userId])) groupMetadata.participants.push(participant)

            if (
               group.antiRejoin &&
               memberData.leftGroup &&
               isBotAdmin
            ) {
               await sock.sendText(id, `❌ Kamu @${userId.split('@')[0]} sudah keluar dari grup ini sebelumnya. Tidak diperbolehkan bergabung kembali.`)
               return sock.groupParticipantsUpdate(id, [userId], 'remove')
            }

            if (group.welcome && !isMuted) {
               const profilePicture = await sock.profilePicture(userId)

               const printWelcome = (group.welcomeMessage || `👋🏻 Selamat datang +tag`)
                  .replace('+group', groupMetadata.subject)
                  .replace('+tag', '@' + userId.split('@')[0])
                  .replace('+date', Func.formatTime(undefined, timestampMs))

               await sock.sendText(id, printWelcome, null, {
                  externalAdReply: {
                     title: botName,
                     body: Func.greeting(),
                     thumbnail: await Func.fetchAsBuffer(profilePicture),
                     largeThumbnail: true
                  }
               })
            }
         }
         else if (action === 'promote') {
            Object.assign(findMetadataParticipant(groupMetadata, [participant.id, participant.phoneNumber, participant.lid, userId]) || {}, { admin: 'admin' })
            memberData.isAdmin = true

            if (!isMuted)
               await sock.sendText(id, `🎉 @${userId.split('@')[0]} dipromosikan menjadi admin oleh @${(author || '').split('@')[0]}.`)
         }
         else if (action === 'demote') {
            Object.assign(findMetadataParticipant(groupMetadata, [participant.id, participant.phoneNumber, participant.lid, userId]) || {}, { admin: null })
            memberData.isAdmin = false

            if (!isMuted)
               await sock.sendText(id, `⬇️ @${userId.split('@')[0]} diturunkan dari admin oleh @${(author || '').split('@')[0]}.`)
         }
         else if (action === 'remove') {
            if (sock.user.decodedId === userId) {
               store.deleteGroup(id)
               db.deleteGroup(id)
            }
            else {
               groupMetadata.participants = groupMetadata.participants.filter(x => x !== findMetadataParticipant(groupMetadata, [participant.id, participant.phoneNumber, participant.lid, userId]))
               memberData.leftGroup = author === userId
            }

            if (group.left && !isMuted) {
               const profilePicture = await sock.profilePicture(userId)

               const printLeft = (group.leftMessage || `👋🏻 Selamat tinggal! +tag`)
                  .replace('+group', groupMetadata.subject)
                  .replace('+tag', '@' + userId.split('@')[0])
                  .replace('+date', Func.formatTime(undefined, timestampMs))

               await sock.sendText(id, printLeft, null, {
                  externalAdReply: {
                     title: botName,
                     body: Func.greeting(),
                     thumbnail: await Func.fetchAsBuffer(profilePicture),
                     largeThumbnail: true
                  }
               })
            }
         }

         db.requestWrite()
         store.requestWrite()
      },
      presence: async ({ id, presence, presences }) => {
         if (presence.endsWith(G_US)) return

         const userId = await sock.findUserId(presence)
         if (
            !userId.phoneNumber ||
            sock.user.decodedId === userId.phoneNumber
         ) return

         const userData = db.getUser(userId.phoneNumber)
         if (!userData) return

         const condition = presences[presence]
         if (
            (
               condition.lastKnownPresence === 'composing' ||
               condition.lastKnownPresence === 'recording'
            ) &&
            !Func.isEmptyObject(userData.afkContext)
         ) {
            const print = Func.frame('HALO', [
               `💭 Sistem mendeteksi aktivitas dari @${userData.jid.split('@')[0]} setelah offline selama: ${Func.toTime(Date.now() - userData.afkTimestamp)}`,
               `🏷️ *Alasan*: ${userData.afkReason || '-'}`
            ], '👀')
            await sock.sendText(id, print, userData.afkContext)
            userData.afkReason = ''
            userData.afkContext = {}
            userData.afkTimestamp = -1
            db.requestWrite()
         }
      },
      unbind: async () => {
         try { await withTimeout(() => scheduler?.stop(), 5000, 'Scheduler stop') }
         catch (error) { reportError('Scheduler stop', error) }
         scheduler = null
         sock = null
      }
   }
}
