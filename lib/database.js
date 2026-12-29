import { DAY, MAX_MESSAGES, SCHEMA } from './constants.js'
import { Func } from '#func'
import { positiveInt } from './runtime.js'
import { createFlushController } from './persistence.js'
import { LocalDatabase } from './snapshot-file.js'
import { cloudDatabase } from './cloud-database.js'
export { LocalDatabase } from './snapshot-file.js'
export let isCloudConnected = false
export const connectCloudDB = async url => (isCloudConnected = await cloudDatabase.connect(url))
export const closeCloudDB = () => cloudDatabase.close()

export const Database = (databasePath = global.databaseFilename) => {
   const db = LocalDatabase(databasePath)
   let users = new Map(), groups = new Map(), settings = {}
   const jobs = new Map() // task persisten lintas restart (lib/job-recovery.js)

   const build = () => {
      const out = { users: {}, groups: {}, settings: {}, jobs: {} }
      for (const [id, data] of users) out.users[id] = data
      for (const [id, data] of groups) out.groups[id] = data
      out.settings = settings
      for (const [id, data] of jobs) out.jobs[id] = data
      return out
   }

   const flushNow = async () => {
      await db.write(build())
   }

   const controller = createFlushController(flushNow)

   return {
      users, groups, settings, jobs,
      updateUser(id, value) { users.set(id, { ...users.get(id) || {}, ...value }); controller.requestWrite() },
      getUser(id) { return users.get(id) },
      hasUser(id) { return users.has(id) },
      deleteUser(id) { if (users.delete(id)) controller.requestWrite() },
      updateGroup(id, value) { groups.set(id, { ...groups.get(id) || {}, ...value }); controller.requestWrite() },
      getGroup(id) { return groups.get(id) },
      hasGroup(id) { return groups.has(id) },
      deleteGroup(id) { if (groups.delete(id)) controller.requestWrite() },
      getSetting() { return settings },
      // API persistensi: requestWrite (coalesced), flush (hanya bila dirty), flushNow (paksa).
      requestWrite: controller.requestWrite,
      flush: controller.flush,
      flushNow: controller.flushNowGuarded,
      sync: db.sync,
      async close() { await controller.close(); await db.close() },
      async readFromFile(file) {
         const raw = await db.read(file)
         const validObject = value => value && typeof value === 'object' && !Array.isArray(value)
         for (const name of ['users', 'groups', 'jobs']) {
            if (raw[name] !== undefined && !validObject(raw[name])) throw new TypeError('Invalid database collection')
            for (const value of Object.values(raw[name] || {})) if (!validObject(value)) throw new TypeError('Invalid database record')
         }
         if (raw.settings !== undefined && !validObject(raw.settings)) throw new TypeError('Invalid database settings')
         controller.suppressDirty(() => {
            users.clear()
            for (const [id, data] of Object.entries(raw.users || {})) {
               Func.applySchema(data, SCHEMA.User)
               users.set(id, data)
            }
            groups.clear()
            for (const [id, data] of Object.entries(raw.groups || {})) {
               Func.applySchema(data, SCHEMA.Group)
               groups.set(id, data)
            }
            jobs.clear()
            for (const [id, data] of Object.entries(raw.jobs || {}))
               jobs.set(id, data)
            let setting = Object.assign({}, raw.settings || {})
            // Migrasi mode lama -> agent: chat yang dulu on menjadi agent on,
            // instruksi lama menjadi instruksi tambahan agent.
            if (setting.agentMode === undefined && setting.chatBot !== undefined) setting.agentMode = !!setting.chatBot
            if (!setting.agentInstruction && setting.botInstruction) setting.agentInstruction = setting.botInstruction
            delete setting.chatBot
            delete setting.botInstruction
            Func.applySchema(setting, SCHEMA.Setting)
            // Membership lists must be arrays of strings, never substrings.
            for (const field of ['partner', 'disabledCommand', 'prefixes'])
               setting[field] = setting[field].filter(value => typeof value === 'string' && value)
            if (!setting.prefixes.length) setting.prefixes = SCHEMA.Setting.prefixes
            for (const key of Object.keys(settings)) delete settings[key]
            Object.assign(settings, setting)
         })
      },
      // Backward-compat alias (paksa persist segera)
      async writeToFile() { await controller.flushNowGuarded() }
   }
}

export const Store = (storePath = global.storeFilename) => {
   const db = LocalDatabase(storePath)
   // objek/Map DI-MUTASI in-place (tidak pernah di-reassign) agar properti
   // `messages`/`contacts` yang diekspos selalu merujuk data terkini.
   const messages = Object.create(null)
   // Insertion order gives constant-time eviction across chats without sorting
   // or rescanning every cached message on the incoming-message path.
   const messageOrder = new Map()
   const groupMetadata = new Map()

   const retentionMs = () => positiveInt(global.storeMessageRetention, 3 * DAY)
   const maxPerChat = () => positiveInt(global.storeMaxMessagesPerChat, MAX_MESSAGES)
   const maxTotalMessages = () => positiveInt(global.storeMaxTotalMessages, 8000)
   const maxContacts = () => positiveInt(global.storeMaxContacts, 4000)

   // Stempel waktu sebuah pesan (dipakai untuk pruning berbasis umur).
   const deriveTimestamp = (message) => {
      if (message?._ts) return message._ts
      const raw = message?.messageTimestamp
      if (raw) {
         const seconds = typeof raw === 'number' ? raw : (raw.toNumber ? raw.toNumber() : raw.low)
         if (seconds) return seconds * 1000
      }
      return 0
   }

   // Buang bagian paling besar dari pesan saat PERSISTENSI (thumbnail dll).
   // Memori tetap menyimpan objek asli agar getMessage / anti-delete tetap utuh.
   const stripThumbnails = (message) => {
      if (!message || typeof message !== 'object') return message
      const copy = { ...message }
      if (copy.message && typeof copy.message === 'object') {
         const inner = { ...copy.message }
         for (const key of Object.keys(inner)) {
            const sub = inner[key]
            if (sub && typeof sub === 'object') {
               inner[key] = { ...sub }
               delete inner[key].jpegThumbnail
               delete inner[key].thumbnail
               delete inner[key].thumbnailUrl
            }
         }
         copy.message = inner
      }
      delete copy.thumbnail
      delete copy.jpegThumbnail
      return copy
   }

   const build = () => {
      const out = { messages: {}, contacts: {}, groupMetadata: {} }
      for (const [chatId, map] of Object.entries(messages)) {
         if (!map.size) continue
         const slimMap = {}
         for (const [id, msg] of map)
            slimMap[id] = stripThumbnails(msg)
         out.messages[chatId] = slimMap
      }
      for (const [id, data] of contacts) out.contacts[id] = data
      for (const [id, metadata] of groupMetadata) out.groupMetadata[id] = metadata
      return out
   }

   const flushNow = async () => {
      await db.write(build())
   }

   const controller = createFlushController(flushNow)

   // Proxy agar mutasi langsung pada Map (mis. store.contacts.set di Serialize)
   // ikut menandai dirty -> tetap tersinkron ke penyimpanan.
   const makeDirtyMap = (map) => {
      let proxy
      const methods = new Map([
         ['set', (id, data) => {
            map.set(id, data)
            while (map.size > maxContacts()) map.delete(map.keys().next().value)
            controller.requestWrite()
            return proxy
         }],
         ['delete', id => {
            const changed = map.delete(id)
            if (changed) controller.requestWrite()
            return changed
         }],
         ['clear', () => {
            if (map.size) { map.clear(); controller.requestWrite() }
         }]
      ])
      proxy = new Proxy(map, {
         get(target, prop) {
            const value = Reflect.get(target, prop, target)
            if (typeof value !== 'function') return value
            if (!methods.has(prop)) methods.set(prop, value.bind(target))
            return methods.get(prop)
         }
      })
      return proxy
   }

   const contacts = makeDirtyMap(new Map())

   const removeMessage = (chatId, id) => {
      const chat = messages[chatId]
      if (!chat?.has(id)) return false
      messageOrder.delete(chat.get(id))
      chat.delete(id)
      if (!chat.size) delete messages[chatId]
      return true
   }

   const trimMessages = () => {
      let changed = false
      const cap = maxTotalMessages()
      while (messageOrder.size > cap) {
         const oldest = messageOrder.keys().next().value
         removeMessage(oldest.chat, oldest.id)
         changed = true
      }
      return changed
   }

   const cacheMessage = (chatId, id, message) => {
      removeMessage(chatId, id)
      const chat = messages[chatId] ||= new Map()
      // Legacy snapshots may not carry these normalized fields.
      message.chat = chatId
      message.id = id
      chat.set(id, message)
      messageOrder.set(message, true)
      while (chat.size > maxPerChat()) removeMessage(chatId, chat.keys().next().value)
      trimMessages()
   }

   // Pembersihan otomatis: buang pesan kadaluarsa, batasi ukuran per-chat & total,
   // dan batasi jumlah kontak agar store tidak membengkak tak terkendali.
   const prune = (mark = true) => {
      let changed = false
      while (groupMetadata.size > positiveInt(global.storeMaxGroups, 1000)) { groupMetadata.delete(groupMetadata.keys().next().value); changed = true }
      const now = Date.now()
      const retention = retentionMs()
      const capPerChat = maxPerChat()
      const capContacts = maxContacts()

      for (const chatId of Object.keys(messages)) {
         const map = messages[chatId]
         if (!map.size) {
            delete messages[chatId]
            changed = true
            continue
         }
         for (const [id, msg] of map) {
            const ts = deriveTimestamp(msg)
            if (ts && now - ts > retention) {
               removeMessage(chatId, id)
               changed = true
               continue
            }
         }
         while (map.size > capPerChat) {
            removeMessage(chatId, map.keys().next().value)
            changed = true
         }
         if (!map.size) {
            delete messages[chatId]
            changed = true
         }
      }

      if (trimMessages()) changed = true

      if (contacts.size > capContacts) {
         const excess = contacts.size - capContacts
         const iterator = contacts.keys()
         for (let i = 0; i < excess; i++)
            contacts.delete(iterator.next().value)
         changed = true
      }

      if (changed && mark) controller.requestWrite()
      return changed
   }

   return {
      messages, contacts, groupMetadata,
      setMessage(message) {
         const ts = deriveTimestamp(message) || Date.now()
         const stored = { _ts: ts }
         for (const key of ['key', 'message', 'messageTimestamp', 'pushName', 'id', 'chat', 'sender', 'type', 'body', 'text', 'isGroup', 'fromMe'])
            if (message[key] !== undefined) stored[key] = message[key]
         cacheMessage(message.chat, message.id, stored)
         controller.requestWrite()
      },
      getMessage(message) { return messages[message.chat]?.get(message.id) },
      hasMessage(message) { return messages[message.chat]?.has(message.id) },
      deleteMessage(message) { if (removeMessage(message.chat, message.id)) controller.requestWrite() },
      setGroup(id, metadata) { groupMetadata.delete(id); groupMetadata.set(id, metadata); while (groupMetadata.size > positiveInt(global.storeMaxGroups, 1000)) groupMetadata.delete(groupMetadata.keys().next().value); controller.requestWrite() },
      getGroup(id) { return groupMetadata.get(id) },
      hasGroup(id) { return groupMetadata.has(id) },
      deleteGroup(id) { if (groupMetadata.delete(id)) controller.requestWrite() },
      prune,
      requestWrite: controller.requestWrite,
      flush: controller.flush,
      flushNow: controller.flushNowGuarded,
      sync: db.sync,
      async close() { await controller.close(); await db.close() },
      async readFromFile(file) {
         const raw = await db.read(file)
         const validObject = value => value && typeof value === 'object' && !Array.isArray(value)
         for (const name of ['messages', 'contacts', 'groupMetadata'])
            if (raw[name] !== undefined && !validObject(raw[name])) throw new TypeError('Invalid store collection')
         for (const chat of Object.values(raw.messages || {})) {
            if (!validObject(chat)) throw new TypeError('Invalid message collection')
            for (const message of Object.values(chat))
               if (!validObject(message)) throw new TypeError('Invalid stored message')
         }
         const now = Date.now()
         const retention = retentionMs()
         controller.suppressDirty(() => {
            // Mutasi in-place agar referensi `messages` yang diekspos tetap valid.
            for (const key of Object.keys(messages)) delete messages[key]
            messageOrder.clear()
            for (const [chatId, chatMessages] of Object.entries(raw.messages || {})) {
               for (const [id, msg] of Object.entries(chatMessages)) {
                  const ts = deriveTimestamp(msg)
                  // Lewati pesan yang sudah kadaluarsa sejak awal (bukan dibangun di memori).
                  if (ts && now - ts > retention) continue
                  cacheMessage(chatId, id, msg)
               }
            }
            contacts.clear()
            for (const [id, data] of Object.entries(raw.contacts || {}))
               contacts.set(id, data)
            groupMetadata.clear()
            for (const [id, metadata] of Object.entries(raw.groupMetadata || {}))
               groupMetadata.set(id, metadata)
         })
         prune(false)
      },
      // Backward-compat alias (paksa persist segera)
      async writeToFile() { await controller.flushNowGuarded() }
   }
}
