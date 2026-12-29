import { installFatalHandlers } from './lib/components/error-handler.js'
import './lib/components/dispatcher.js'
import './config.js'
import loadFunc from '#func'
import loadScrap from '#scrap'
import { Database, Store, connectCloudDB, closeCloudDB } from './lib/database.js'
import { makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore } from 'baileys'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import pino from 'pino'
import NodeCache from 'node-cache'
import { BOT } from './lib/constants.js'
import { scanDirectory, closeWatchers, pluginLifecycle } from './lib/plugins.js'
import { closeUtilityWatchers } from './lib/directory-loader.js'
import Listener from './lib/listener.js'
import SholatReminder from './lib/components/sholat-reminder.js'
import { startMaintenance } from './lib/components/maintenance.js'
import { registerAllEvents } from './lib/event.js'
import { stopQuizzes } from './lib/components/quiz-factory.js'
import { ConnectionManager } from './lib/connection-manager.js'
import { positiveInt, reportError, withTimeout } from './lib/runtime.js'
import { acquireInstanceLock } from './lib/instance-lock.js'
import { assertValidOwnerNumber } from './lib/config-validation.js'
import { applyOwnerSettings } from './lib/owner-settings.js'
import { createMcpServer } from './lib/mcp-server.js'
import { setAgentListener } from './lib/agent.js'

let db, store, listener, reminder, manager, stopMaintenance, shuttingDown, instanceLock, mcp
let credentialWrites = Promise.resolve()
const groupCache = new NodeCache({ stdTTL: 300, checkperiod: 120, useClones: false, maxKeys: 2000 })
const processedMessages = new NodeCache({ stdTTL: 30, checkperiod: 15, useClones: false, maxKeys: 10000 })
const msgRetryCounterCache = new NodeCache({ stdTTL: 60, checkperiod: 30, useClones: false, maxKeys: 5000 })
const cleanup = new WeakMap()
const shutdown = code => shuttingDown ||= (async () => {
   // An unresponsive external operation must not prevent process termination.
   const deadline = setTimeout(() => process.exit(code), 12000)
   deadline.unref?.()
   // Every step is independent and time-bounded: a hung socket drain must
   // never skip the persistence flush, and flush must not wait behind it.
   const step = async (scope, work, timeoutMs) => {
      try { await withTimeout(work, timeoutMs, scope) }
      catch (error) { reportError(scope, error) }
   }
   for (const stop of [() => stopMaintenance?.(), closeWatchers, closeUtilityWatchers, () => reminder?.stop()])
      try { stop() } catch (error) { reportError('Shutdown service stop', error) }
   await step('Shutdown MCP', () => mcp?.stop(), 2500)
   await step('Shutdown socket', () => manager?.stop(), 3500)
   await step('Shutdown credentials', () => credentialWrites, 1500)
   const results = await Promise.allSettled([
      withTimeout(() => db?.close(), 4500, 'Shutdown database'),
      withTimeout(() => store?.close(), 4500, 'Shutdown store')
   ])
   for (const result of results) if (result.status === 'rejected') reportError('Shutdown persistence', result.reason)
   await step('Shutdown cloud database', () => closeCloudDB(), 1000)
   await step('Shutdown instance lock', () => instanceLock?.release(), 500)
   for (const cache of [groupCache, processedMessages, msgRetryCounterCache]) cache.close()
   process.exit(code)
})()
installFatalHandlers(shutdown)
process.once('SIGTERM', () => { void shutdown(75) })
process.once('SIGINT', () => { void shutdown(0) })

try {
   // Tolak start sebelum konek apa pun bila owner belum diatur (mis. config
   // masih salinan config.js.example). Import config sendiri tidak throw,
   // jadi check/test offline tetap jalan.
   assertValidOwnerNumber()
   // One worker per session/database: refuse to start beside a live twin.
   instanceLock = await acquireInstanceLock(join(process.cwd(), global.instanceLockFile || '.roccky.lock'))
   await loadFunc(); await loadScrap()
   const url = process.env.ROCCKY_DATABASE_URL ?? global.databaseUrl
   if (url) await connectCloudDB(url)
   db = Database(join(process.cwd(), global.databaseFilename || 'database.json'))
   store = Store(join(process.cwd(), global.storeFilename || 'store.json'))
   await Promise.all([db.readFromFile(), store.readFromFile()])
   // Owner overrides persisted in the setting (AI gateway model/endpoint/
   // apiType + whitelisted config globals) layer over config.js before the
   // listener/plugins read any of them. Secrets are never overridable.
   applyOwnerSettings(db.getSetting())
   global.db = db
   // In-process MCP endpoint (disabled unless global.mcp is enabled with a
   // long token). Created once per worker, so reconnects/hot-reload never
   // duplicate it; tools answer honestly while WhatsApp is disconnected.
   mcp = createMcpServer({ getSock: () => manager?.socket, getListener: () => listener, db, store })
   listener = Listener(db, store, { onMessage: m => mcp.recordMessage(m) })
   setAgentListener(listener)
   reminder = SholatReminder(db)
   const plugins = await scanDirectory(global.pluginsFolder || './plugins')
   if (plugins.failed) throw new Error('Plugin startup validation failed; run npm run check:plugins')
   const temporaryFolderPath = join(process.cwd(), global.temporaryFolder || 'temp')
   await mkdir(temporaryFolderPath, { recursive: true })
   // Read once per worker. Reconnects use the same live credentials and key store.
   const { state, saveCreds } = await useMultiFileAuthState(global.authFolder || 'auth')
   const logger = pino({ level: 'silent' })
   const keys = makeCacheableSignalKeyStore(state.keys, logger)
   manager = new ConnectionManager({
      create: async () => {
         const sock = listener.bind(makeWASocket({
            logger, auth: { creds: state.creds, keys }, msgRetryCounterCache,
            shouldIgnoreJid: jid => typeof jid === 'string' && jid.endsWith(BOT),
            syncFullHistory: false, shouldSyncHistoryMessage: () => false,
            generateHighQualityLinkPreview: false, connectTimeoutMs: 30000, defaultQueryTimeoutMs: 30000,
            cachedGroupMetadata: async jid => {
               const metadata = groupCache.get(jid) || store.getGroup(jid)
               return metadata?.participants ? metadata : undefined
            },
            getMessage: key => store.getMessage({ chat: key.remoteJid, id: key.id })?.message
         }))
         const save = () => {
            credentialWrites = credentialWrites.then(saveCreds).catch(error => {
               reportError('Credential persistence', error)
               void shutdown(1)
            })
         }
         sock.ev.on('creds.update', save)
         const disposeEvents = registerAllEvents(sock, { db, store, listener, sholatReminder: reminder, groupCache, processedMessages, connectionManager: manager })
         cleanup.set(sock, async () => {
            // Independent steps: a failure/hang in one must not skip the
            // rest (transport end, queue drain, cache flush).
            const step = async (scope, work, timeoutMs = 5000) => {
               try { await withTimeout(work, timeoutMs, scope) }
               catch (error) { reportError(scope, error) }
            }
            await step('Dispose credentials listener', () => sock.ev.off('creds.update', save))
            await step('Dispose reminder', () => reminder.stop())
            await step('Dispose quizzes', () => stopQuizzes())
            await step('Dispose plugin lifecycle', () => pluginLifecycle('onDisconnect', sock), positiveInt(global.lifecycleTimeoutMs, 10000, 60000) + 1000)
            // End the transport to settle pending sends, then drain command work.
            await step('Dispose transport', () => sock.end(new Error('Socket disposed')))
            await step('Dispose events', () => disposeEvents())
            await step('Dispose listener', () => listener.unbind())
            groupCache.flushAll()
         })
         return sock
      },
      dispose: async sock => { const dispose = cleanup.get(sock); cleanup.delete(sock); await dispose?.() },
      onTerminal: async code => { console.warn(`[Connection] Operator intervention required (${code}); session preserved`); void shutdown(78) }
   })
   await manager.start()
   // MCP start never throws and never blocks the bot: a taken panel port or
   // missing/short token just leaves the bot running without MCP.
   await mcp.start()
   stopMaintenance = startMaintenance({ db, store, temporaryFolderPath, requestRestart: () => shutdown(75) })
} catch (error) { reportError('Worker startup', error); await shutdown(['ERR_INVALID_OWNER_NUMBER', 'ERR_INSTANCE_LOCKED'].includes(error?.code) ? 78 : 1) }
