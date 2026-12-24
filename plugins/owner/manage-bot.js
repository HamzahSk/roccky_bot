import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { isJidNewsletter } from 'baileys'
import { Zip, ZipDeflate } from 'fflate'
import { createWriteStream, createReadStream } from 'fs'
import { readdir, rename, unlink } from 'fs/promises'
import { basename, join, relative, resolve } from 'path'

import { SCHEMA } from '../../lib/constants.js'
import { aiGatewayStatus, validateAiApiType, validateAiEndpoint, validateAiModel } from '../../lib/ai-gateway.js'
import { applyOwnerSettings, listConfigSettings, resetAiGatewayOverrides, resetConfigOverride, setAiGatewayOverride, setConfigOverride } from '../../lib/owner-settings.js'
import { createFileName, toArray, isMimeAudio, isMimeImage } from '../../lib/functions/common.js'
import { persistToFile, resizeImage } from '../../lib/functions/utilities.js'
import { downloadScriptUpdate } from '../../lib/owner-updates.js'
import { CommandIndex, ModuleCache } from '../../lib/plugins.js'
import { resetUserLimit } from '../../lib/user-progression.js'
import { reportError } from '../../lib/runtime.js'

const TOP_PATH = 'roccky_bot-main/'

const MENU_STYLES = {
   1: '🌱 `Extended Text Message` with `externalAdReply`.',
   2: '👉🏻 `Interactive Message` with `single_select`.',
   3: '🏷️ Image card with quick replies.',
   4: '🛒 Image card with quick replies.',
   5: '🛒 Image card with quick replies.',
   6: '📄 PPTX document header with quick replies.',
   7: '👤 Profile image card with quick replies.',
   8: '📄 PPTX document header with native-flow quick replies.',
   9: '🖼️ `Interactive Message` with `Carousel Message`.'
}

const REPLY_STYLES = {
   1: '💭 Classic quote user message.',
   2: '💳 Quoted `requestPaymentMessage` with forward.',
   3: '👤 Quoted `contactMessage` with forward.'
}

const SETTING_MAPS = {
   gconly: 'groupOnly',
   afknotifier: 'afkNotifier',
   autodownload: 'autoDownload',
   chatbot: 'chatBot',
   commandsuggestion: 'commandSuggestions',
   menumusic: 'menuMusic',
   noprefix: 'noPrefix',
   notifier: 'notifier',
   reactstatus: 'reactStatus',
   readmessage: 'readMessage',
   rejectcall: 'rejectCall',
   securelabel: 'secureLabel',
   slowmode: 'slowMode',
   typingpresence: 'typingPresence'
}

const PRETTY_SETTING_MAPS = {
   gconly: 'Group Only',
   afknotifier: 'AFK Notifier',
   autodownload: 'Auto Download',
   chatbot: 'Chat Bot',
   commandsuggestion: 'Command Suggestions',
   menumusic: 'Menu Music',
   noprefix: 'No Prefix',
   notifier: 'Notifier',
   reactstatus: 'React Status',
   readmessage: 'Read Message',
   rejectcall: 'Reject Call',
   securelabel: 'Secure Label',
   slowmode: 'Slow Mode',
   typingpresence: 'Typing Presence'
}

const ExcludeForWrap = new Set(['auth', global.authFolder, 'storage', 'logs', 'config.js', '.git', '.github', '.gitignore', 'node_modules', 'package-lock.json', 'session', 'yarn.lock', databaseFilename, storeFilename, temporaryFolder])
const EvaluateCharacters = new Set(['=>', '~>', '>', '$', '%'])

const addDirectory = async (zip, directoryPath = process.cwd(), topPath = process.cwd()) => {
   const entries = await readdir(directoryPath, { withFileTypes: true })

   for (const entry of entries) {
      if (ExcludeForWrap.has(entry.name)) continue
      if (entry.name.startsWith('.')) continue
      if (entry.isSymbolicLink()) continue

      const fullPath = join(directoryPath, entry.name)
      const relPath = relative(topPath, fullPath)

      if (entry.isDirectory())
         await addDirectory(zip, fullPath, topPath)
      else if (entry.isFile())
         await addStream(zip, fullPath, relPath)
   }
}

const addStream = async (zip, fullPath, relPath) => {
   const deflate = new ZipDeflate(relPath, { level: 1 })
   zip.add(deflate)
   for await (const chunk of createReadStream(fullPath, { highWaterMark: 64 * 1024 })) {
      deflate.push(chunk)
      if (zip.output.writableNeedDrain) await once(zip.output, 'drain')
      await new Promise(resolve => { setImmediate(resolve) })
   }
   deflate.push(new Uint8Array(0), true)
}

const wrapScript = async () => {
   const filePath = join(temporaryFolder, `Starseed-${createFileName()}.zip`)
   const output = createWriteStream(filePath)
   const completion = finished(output)
   // Attach immediately; errors can occur while directory traversal is running.
   completion.catch(() => {})
   try {
      const zip = new Zip((error, chunk, final) => {
         if (error) { output.destroy(error); return }
         output.write(chunk)
         if (final) output.end()
      })
      zip.output = output
      await addDirectory(zip)
      zip.end()
      await completion
      return filePath
   } catch (error) {
      output.destroy()
      await completion.catch(() => {})
      await unlink(filePath).catch(() => {})
      throw error
   }
}

// Staged, verified update with backup + rollback (lib/owner-updates.js):
// config.js, session/auth, database/store, temp and user media are never
// overwritten, and a failed verification/apply leaves the tree untouched
// or rolled back instead of a half-updated mix.
const updateScript = () => downloadScriptUpdate({
   root: process.cwd(),
   url: 'https://github.com/HamzahSk/roccky_bot/archive/refs/heads/main.zip',
   topPath: TOP_PATH,
   protectedPaths: [global.authFolder, databaseFilename, storeFilename, temporaryFolder, botThumbnail, botMenuMusic]
})

const atomicWrite = (db, store) =>
   Promise.all([
      db.flushNow(),
      store.flushNow()
   ])


// AI gateway status for owner chats. The apiKey value is never shown (it
// only lives in local config.js and cannot be set from WhatsApp); model,
// endpoint, and apiType show their effective value and source.
const formatAiStatus = (setting, isPrefix) => {
   const status = aiGatewayStatus()
   const lines = [
      '🤖 *AI Gateway / Chatbot*',
      `• Chatbot: ${setting.chatBot ? 'on' : 'off'}`,
      `• Status gateway: ${status.configured ? '✅ terkonfigurasi' : '❌ belum lengkap'}`,
      `• apiKey: ${status.apiKeyConfigured ? '✅ terisi' : '❌ kosong'} (config.js lokal; tidak bisa diatur lewat chat)`,
      `• Model: ${status.model.value || '(belum diatur)'} (${status.model.source})`,
      `• Endpoint: ${status.endpoint.display} (${status.endpoint.source})`,
      `• apiType: ${status.apiType.value} (${status.apiType.source})`
   ]
   if (status.missing.length)
      lines.push('', 'Yang belum diatur:', ...status.missing.map(item => `- ${item}`))
   lines.push('',
      `Atur: ${isPrefix}setmodel <nama> · ${isPrefix}setendpoint <url> · ${isPrefix}setapitype <chat-completions|responses>`,
      `Reset override ke config.js: ${isPrefix}aisetting reset (atau per field: ${isPrefix}setmodel reset)`,
      `Instruksi/persona: ${isPrefix}setinstruction <teks>`)
   return lines.join('\n')
}

const sendAiStatus = async (sock, m, setting, isPrefix) => {
   const text = formatAiStatus(setting, isPrefix)
   try {
      return await sock.sendSections(m.chat, {
         text,
         footer,
         title: '🤖 AI Setting',
         buttonText: 'Aksi',
         sections: [{
            title: 'AI Gateway',
            rows: [
               { title: 'Lihat status AI', description: 'Model, endpoint, apiType, dan sumbernya', id: `${isPrefix}aisetting` },
               { title: 'Reset override AI', description: 'Kembali ke nilai config.js', id: `${isPrefix}aisetting reset` },
               { title: 'Chatbot on', description: 'Aktifkan chatbot pasif', id: `${isPrefix}chatbot on` },
               { title: 'Chatbot off', description: 'Matikan chatbot pasif', id: `${isPrefix}chatbot off` }
            ]
         }],
         quoted: m
      })
   } catch {
      return m.reply(text)
   }
}

export default {
   command: ['afknotifier', 'autodownload', 'backup', 'backupsc', 'chatbot', 'commandsuggestion', 'disable', 'enable', 'gconly', 'menumusic', 'noprefix', 'notifier', 'public', 'reactstatus', 'readmessage', 'rejectcall', 'resetlimit', 'restart', 'restore', 'securelabel', 'aisetting', 'resetconfig', 'setapitype', 'setbroadcastcd', 'setconfig', 'setendpoint', 'setinstruction', 'setmenu', 'setmenumusic', 'setmenumessage', 'setmodel', 'setname', 'setting', 'setbio', 'setpp', 'setcover', 'setchid', 'setreply', 'slowmode', 'self', 'typingpresence', 'updatesc', '+prefix', '-prefix'],
   category: 'owner',
   async run (m, {
      sock,
      db,
      store,
      setting,
      isPrefix,
      command,
      args,
      text
   }) {
      if (
         command === 'afknotifier' ||
         command === 'autodownload' ||
         command === 'chatbot' ||
         command === 'commandsuggestion' ||
         command === 'menumusic' ||
         command === 'gconly' ||
         command === 'noprefix' ||
         command === 'notifier' ||
         command === 'reactstatus' ||
         command === 'readmessage' ||
         command === 'rejectcall' ||
         command === 'securelabel' ||
         command === 'slowmode' ||
         command === 'typingpresence'
      ) {
         const [option] = args
         if (!option)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} on`)
         if (option !== 'on' && option !== 'off')
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} on`)
         const isActivating = option === 'on'
         if (command === 'chatbot' && isActivating) {
            const status = aiGatewayStatus()
            if (!status.configured)
               return m.reply(`❌ Chatbot belum bisa diaktifkan, AI gateway belum lengkap:\n${status.missing.map(item => `- ${item}`).join('\n')}\n\nCek detail: ${isPrefix}aisetting`)
         }
         const keySetting = SETTING_MAPS[command] || command
         const prettyKeyName = PRETTY_SETTING_MAPS[command]
         let print = isActivating ?
            `❌ ${prettyKeyName} already activated.` :
            `❌ ${prettyKeyName} already deactivated.`
         if (setting[keySetting] === isActivating)
            return m.reply(print)
         setting[keySetting] = isActivating
         print = isActivating ?
            `✅ Successfully activating ${prettyKeyName}.` :
            `✅ Successfully deactivating ${prettyKeyName}.`
         if (
            command === 'securelabel' ||
            command === 'slowmode' ||
            command === 'typingpresence'
         )
            print += '\n\n> ⚠️ Restart is required to apply the changes.'
         await m.reply(print)
      }
      else if (command === 'backup') {
         await m.react('🕒')
         await atomicWrite(db, store)
         await sock.sendMedia(m.chat, resolve(databaseFilename), '✅ Backup completed.', m, {
            fileName: databaseFilename
         })
      }
      else if (command === 'backupsc') {
         await m.react('🕒')
         const filePath = await wrapScript()
         await sock.sendMedia(m.chat, filePath, '✅ Backup completed.', m, {
            document: true,
            fileName: basename(filePath)
         })
      }
      else if (command === 'disable') {
         const [cmd] = args
         if (!cmd)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} claim`)
         // Disable is per handler: any visible name or hidden alias
         // disables the whole handler (listener checks all its names).
         const handler = CommandIndex.get(cmd.toLowerCase())
         if (!handler)
            return m.reply('❌ Command not found.')
         const names = [...toArray(handler.command), ...toArray(handler.hidden)]
         if (names.some(name => setting.disabledCommand.includes(name)))
            return m.reply('💭 Command already disabled.')
         setting.disabledCommand.push(cmd.toLowerCase())
         await m.reply(`✅ Successfully disabling *"${cmd}"*.`)
      }
      else if (command === 'enable') {
         const [cmd] = args
         if (!cmd)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} claim`)
         const handler = CommandIndex.get(cmd.toLowerCase())
         const names = handler ? [...toArray(handler.command), ...toArray(handler.hidden)] : [cmd.toLowerCase()]
         if (!names.some(name => setting.disabledCommand.includes(name)))
            return m.reply('💭 Command already enabled.')
         setting.disabledCommand = setting.disabledCommand.filter(name => !names.includes(name))
         await m.reply(`✅ Successfully enabling *"${cmd}"*.`)
      }
      else if (command === 'resetlimit') {
         for (const user of db.users.values())
            resetUserLimit(user)
         setting.lastReset = Date.now()
         await atomicWrite(db, store)
         await m.reply('✅ Limit semua pengguna direset sesuai level dan status premium.')
      }
      else if (command === 'restart') {
         await m.reply('🔃 Restarting...')
         await atomicWrite(db, store)
         if (process.send) process.send('reset'); else process.kill(process.pid, 'SIGTERM')
      }
      else if (command === 'restore') {
         const q = m.quoted ? m.quoted : m
         if (!q.type.startsWith('document') || !q.fileName.includes(databaseFilename))
            return m.reply('❌ Reply to the backup file first.')
         await m.react('🕒')
         const filePath = await persistToFile(await q.download())
         await db.readFromFile(filePath)
         applyOwnerSettings(db.getSetting())
         await atomicWrite(db, store)
         await m.reply('✅ Database was successfully restored.')
      }
      else if (command === 'setbroadcastcd') {
         const value = Number(args[0])
         if (!Number.isFinite(value))
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 10000`)
         if (value < 1000)
            return m.reply('❌ Cooldown is too short.')
         setting.broadcastCooldown = value
         await m.reply(`✅ Successfully set broadcast cooldown to *${value}* ms.`)
      }
      else if (command === 'setinstruction') {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} Kamu asisten yang santai dan singkat.\nReset: ${isPrefix + command} reset\n\nInstruksi saat ini:\n${String(setting.botInstruction || '').slice(0, 500)}`)
         if (text.trim().toLowerCase() === 'reset') {
            setting.botInstruction = SCHEMA.Setting.botInstruction
            return m.reply('✅ Instruksi chatbot direset ke default.')
         }
         if (text.length > 2000)
            return m.reply('❌ Instruksi maksimal 2000 karakter.')
         setting.botInstruction = text
         await m.reply('✅ Instruksi chatbot disimpan dan langsung dipakai system prompt chatbot & command AI teks.')
      }
      else if (command === 'setmenu') {
         if (!args.length)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 1`)
         const selected = MENU_STYLES[args[0]]
         if (!selected)
            return m.reply('❌ Style not available.')
         setting.menuStyle = args[0]
         await m.reply('✅ Successfully set menu style.' +
            '\n\n> ' + selected)
      }
      else if (command === 'setmenumusic') {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!isMimeAudio(mimetype))
            return m.reply(`❌ Invalid media type, audio only.`)
         await m.react('🕒')
         const buffer = await q.download()
         if (!Buffer.isBuffer(buffer))
            return m.reply('❌ Failed to download media.')
         const filePath = await persistToFile(buffer)
         await rename(filePath, botMenuMusic)
         await m.reply('✅ Successfully set music.')
      }
      else if (command === 'setmenumessage') {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} Hello +tag (+name) +greeting 👋🏻`)
         setting.menuMessage = text
         await m.reply('✅ Successfully set menu message.')
      }
      else if (command === 'aisetting' || command === 'setmodel' || command === 'setendpoint' || command === 'setapitype') {
         const field = { setmodel: 'model', setendpoint: 'endpoint', setapitype: 'apiType' }[command]
         const value = text.trim()
         if (command === 'aisetting' && value.toLowerCase() === 'reset') {
            const had = resetAiGatewayOverrides(setting)
            await m.reply(had ? '✅ Override AI gateway direset ke nilai config.js.' : '💭 Tidak ada override AI gateway; sudah memakai config.js.')
            return sendAiStatus(sock, m, setting, isPrefix)
         }
         if (!field || !value)
            return sendAiStatus(sock, m, setting, isPrefix)
         if (value.toLowerCase() === 'reset') {
            setAiGatewayOverride(setting, field, null)
            await m.reply(`✅ Override ${field} direset ke nilai config.js.`)
            return sendAiStatus(sock, m, setting, isPrefix)
         }
         try {
            const validated = field === 'model' ? validateAiModel(value)
               : field === 'endpoint' ? validateAiEndpoint(value)
               : validateAiApiType(value)
            setAiGatewayOverride(setting, field, validated)
         } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
         await m.reply(`✅ ${field} AI gateway diatur ke *${value}* (override command, persisten).`)
         return sendAiStatus(sock, m, setting, isPrefix)
      }
      else if (command === 'setting' || command === 'setconfig' || command === 'resetconfig') {
         if (command === 'setting') {
            const rows = listConfigSettings(setting)
            const lines = rows.map(row => `• ${row.key}: ${row.value === '' ? '(kosong)' : row.value} (${row.source})${row.restart ? ' ⚠️ restart' : ''}`)
            return m.reply([
               '⚙️ *Setting owner (override config.js)*',
               ...lines,
               '',
               `Atur: ${isPrefix}setconfig <key> <value>`,
               `Reset: ${isPrefix}resetconfig <key>`,
               'Secret (apiKey, dsb.), nomor owner/bot, path file, dan databaseUrl tidak bisa diatur lewat chat; hanya di config.js lokal.',
               `AI gateway: ${isPrefix}aisetting`
            ].join('\n'))
         }
         const [key, ...rest] = args
         if (!key)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} ${command === 'setconfig' ? 'botName ROCKYY' : 'botName'}`)
         try {
            if (command === 'resetconfig') {
               const result = resetConfigOverride(setting, key)
               return m.reply(result.had
                  ? `✅ Override ${key} direset ke nilai config.js (${result.value === '' || result.value == null ? 'kosong' : result.value}).`
                  : `💭 ${key} tidak punya override; sudah memakai config.js.`)
            }
            const result = setConfigOverride(setting, key, rest.join(' '))
            return m.reply(`✅ ${key} diatur ke *${result.value}* (override command, persisten).${result.restart ? `

> ⚠️ ${result.restart}.` : ''}`)
         } catch (error) {
            return m.reply(`❌ ${error.message}`)
         }
      }
      else if (command === 'setname') {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} Starseed`)
         if (text.length > 25)
            return m.reply('❌ Maximum 25 characters.')
         await sock.updateProfileName(text)
         await m.reply('✅ Successfully change the profile name.')
      }
      else if (command === 'setbio') {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} WhatsApp Automation`)
         if (text.length > 50)
            return m.reply('❌ Maximum 50 characters.')
         await sock.updateProfileStatus(text)
         await m.reply('✅ Successfully change the profile bio.')
      }
      else if (command === 'setpp') {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!isMimeImage(mimetype))
            return m.reply('💭 Provide an image to change profile picture.')
         await m.react('🕒')
         await sock.updateProfilePicture(sock.user.decodedId, await q.download())
         await m.reply('✅ Successfully changed.')
      }
      else if (command === 'setcover') {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!isMimeImage(mimetype))
            return m.reply(`❌ Invalid media type, image only.`)
         await m.react('🕒')
         const buffer = await q.download()
         if (!Buffer.isBuffer(buffer))
            return m.reply('❌ Failed to download media.')
         const filePath = await persistToFile(
            await resizeImage(buffer, 720)
         )
         await rename(filePath, botThumbnail)
         await m.reply('✅ Successfully set cover.')
      }
      else if (command === 'setchid') {
         if (!args.length)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 12111111111111@newsletter`)
         if (!isJidNewsletter(args[0]))
            return m.reply('❌ Invalid newsletter id, you can get it your newsletter id with \`${isPrefix}channelid\` command.')
         setting.newsletterId = args[0]
         await m.reply('✅ Successfully set newsletter id.')
      }
      else if (command === 'setreply') {
         if (!args.length)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} 1`)
         const selected = REPLY_STYLES[args[0]]
         if (!selected)
            return m.reply('❌ Style not available.')
         setting.replyStyle = args[0]
         await m.reply('✅ Successfully set reply style.' +
            '\n\n> ' + selected)
      }
      else if (command === 'public') {
         if (!setting.self)
            return m.reply('❌ Already in public mode.')
         setting.self = false
         await m.reply('✅ Successfully set to public mode.')
      }
      else if (command === 'self') {
         if (setting.self)
            return m.reply('❌ Already in self mode.')
         setting.self = true
         await m.reply('✅ Successfully set to self mode.')
      }
      else if (command === 'updatesc') {
         await m.react('🕒')
         await atomicWrite(db, store)
         await sock.sendMedia(m.chat, resolve(databaseFilename), '✅ *(1/3)* Backup database completed.', m, {
            fileName: databaseFilename
         })
         const filePath = await wrapScript()
         await sock.sendMedia(m.chat, filePath, '✅ *(2/3)* Backup script completed.', m, {
            document: true,
            fileName: basename(filePath)
         })
         try {
            const result = await updateScript()
            const summary = `${result.applied.length} file diterapkan, ${result.unchanged.length} tidak berubah, ${result.skipped.length} file terlindungi dilewati`
            // Restarting with stale node_modules after a dependency change
            // can crash-loop the bot; let the owner install first.
            if (result.applied.some(path => path === 'package.json' || path === 'bun.lock'))
               return m.reply(`✅ *(3/3)* Successfully updated (${summary}).\n\n> ⚠️ \`package.json\`/\`bun.lock\` berubah: jalankan \`bun install --frozen-lockfile\` di server, lalu restart bot manual.`)
            await m.reply(`✅ *(3/3)* Successfully updated (${summary}), restarting...`)
            if (process.send) process.send('reset'); else process.kill(process.pid, 'SIGTERM')
         }
         catch (error) {
            reportError('Plugin owner/manage-bot', error)
            await m.reply(`❌ Failed to update the script: ${error.message}`)
         }
      }
      else if (command === '+prefix') {
         const [symbol] = args
         if (!symbol)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} #`)
         if (Array.from(symbol).length !== 1)
            return m.reply('❌ Prefix must be a single character or single emoji.')
         if (symbol.includes('\u200D') || symbol.includes('\uFE0F'))
            return m.reply('❌ Invalid emoji to be used as prefix.')
         if (EvaluateCharacters.has(symbol))
            return m.reply(`❌ Cannot add prefix *"${symbol}"* because an error will occur.`)
         if (setting.prefixes.includes(symbol))
            return m.reply('💭 Symbol already used as prefix.')
         setting.prefixes.push(symbol)
         await m.reply(`✅ Successfully add *"${symbol}"* as prefix.`)
      }
      else if (command === '-prefix') {
         const [symbol] = args
         if (!symbol)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} #`)
         if (setting.prefixes.length < 2)
            return m.reply('❌ Can\'t remove more prefix.')
         if (!setting.prefixes.includes(symbol))
            return m.reply('💭 Symbol not exists in database.')
         setting.prefixes.forEach((data, index) => {
            if (data === symbol)
               setting.prefixes.splice(index, 1)
         })
         await m.reply(`✅ Successfully removed *"${symbol}"* from database.`)
      }
   },
   owner: true
}