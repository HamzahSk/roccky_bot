import { askAiGatewayAgent, isAiGatewayConfigured, aiGatewayStatus } from '../../lib/ai-gateway.js'
import { AGENT_INTERNAL_COMMAND, agentSessionHistory, agentUserContent, appendAgentSession, buildAgentMediaContext, buildAgentSystemPrompt, classifyToolJsonPrefix, createAgentTools, createThrottledEditor, getAgentSession, prepareAgentVision, reloadAgentRules, resetAgentSession, runAgentLoop } from '../../lib/agent.js'
import { reportError } from '../../lib/runtime.js'
import { AGENT_BACKEND_MODES, agentChatgptLoginGuidance, clearAgentChatgptConversation, createChatgptAgentAsk, resolveAgentBackend } from '../../lib/agent-chatgpt.js'
import { featureSessionConsumesMessage, formatFeatureSessionsContext, getActiveFeatureSessions, registerFeatureSessionProvider } from '../../lib/feature-sessions.js'

// Prefix asli pengguna: untuk pesan natural m.prefix adalah huruf pertama
// pesan itu sendiri (parseCommand), BUKAN prefix bot — ambil dari setting
// kecuali pesan memang berprefix. (Live: prefix "R", saran harus Rcapcut.)
const resolvePrefix = (m, setting, isPrefix) =>
   (m?.isHasPrefix && isPrefix) || setting?.prefixes?.[0] || '.'

// Agent mode (replaces the old passive text-only mode): premium users chat
// naturally and the AI executes allowlisted tools (bot commands as the
// requesting user, bounded web fetch/search, calculator, per-user memory,
// reminders) under the rules in AGENT.md. Suggestions return as quick-reply
// buttons with a numbered text fallback; destructive actions need an
// explicit Ya/Batal confirmation button first.

const LIMIT_COST = 1
const COOLDOWN_MS = 5000
const inFlight = new Map() // chat:sender -> { cancelled, abort }
const cooldownUntil = new Map()
const pendingConfirms = new Map() // id -> { resolve, chat, sender, timer }
const reminderTimers = new Set()
let reminderSock = null

const scheduleReminder = ({ text, at, chat }) => {
   const delay = at - Date.now()
   if (delay <= 0 || delay > 7 * 24 * 3600 * 1000) return
   const timer = setTimeout(() => {
      reminderTimers.delete(timer)
      reminderSock?.sendMessage(chat, { text: `⏰ *Pengingat*\n${text}` }).catch(() => {})
   }, delay)
   timer.unref?.()
   reminderTimers.add(timer)
}

const askConfirm = (sock, m, prefix) => label => new Promise(resolve => {
   const id = Math.random().toString(36).slice(2, 10)
   const timer = setTimeout(() => { pendingConfirms.delete(id); resolve(false) }, 120000)
   timer.unref?.()
   pendingConfirms.set(id, { resolve, chat: m.chat, sender: m.sender, timer })
   const text = `⚠️ *Konfirmasi aksi*\n${label}`
   const fallbackText = `${text}\n\nBalas: ${prefix}agent confirm ${id} (ya) / ${prefix}agent cancel ${id} (batal)`
   const send = sock.sendButton
      ? sock.sendButton(m.chat, { text, footer: 'Agent ROCCKY', fallbackText, quoted: m, buttons: [
         { text: '✅ Ya, jalankan', id: `${prefix}agent confirm ${id}` },
         { text: '❌ Batal', id: `${prefix}agent cancel ${id}` }
      ] })
      : m.reply(fallbackText)
   Promise.resolve(send).catch(() => m.reply(fallbackText).catch(() => {}))
})

const sendAnswer = async (sock, m, answer, suggestions, prefix, images = []) => {
   // Gambar hasil provider (mis. generate ChatGPT) diteruskan sebagai
   // media, jawaban jadi caption gambar pertama.
   const media = (images || []).filter(image => Buffer.isBuffer(image?.data) && image.data.length)
   if (media.length && sock.sendMedia) {
      for (const [index, image] of media.entries())
         await sock.sendMedia(m.chat, image.data,
            index === 0 ? answer.slice(0, 1000) : '', m,
            { mimetype: image.mimeType || 'image/png' })
      if (!suggestions.length) return
      answer = 'Saran lanjutan:'
   }
   if (!suggestions.length || !sock.sendButton) return m.reply(answer)
   const fallbackText = `${answer}\n\nSaran:\n${suggestions.map((s, i) => `${i + 1}. ${s}`).join('\n')}`
   try {
      return await sock.sendButton(m.chat, {
         text: answer, footer: 'Agent ROCCKY • ketuk saran untuk lanjut', fallbackText, quoted: m,
         buttons: suggestions.map(s => ({ text: s.slice(0, 60), id: s }))
      })
   } catch {
      return m.reply(fallbackText)
   }
}

const THINKING_EDIT_MS = 1200
const THINKING_TAIL_CHARS = 1500

const runAgent = async (m, context, userText, userContent, visionImages = []) => {
   const { sock, setting, user, db, isPartner, isOwner, isPrefix } = context
   const prefix = resolvePrefix(m, setting, isPrefix)
   // Backend: pengguna biasa otomatis ChatGPT akunnya sendiri; owner
   // memilih chatgpt/gateway/auto untuk dirinya (.agent backend).
   const backend = resolveAgentBackend({ setting, user, isOwner: Boolean(isOwner), gatewayConfigured: isAiGatewayConfigured() })
   const backendLabel = backend.backend === 'chatgpt' ? 'ChatGPT' : 'provider'
   const flightKey = `${m.chat}:${m.sender || ''}`
   const flight = { cancelled: false, abort: new AbortController(), busyNotified: false }
   inFlight.set(flightKey, flight)
   let progress = null
   const editor = createThrottledEditor(async text => {
      try {
         if (!progress?.key) progress = await sock.sendMessage(m.chat, { text }, { quoted: m })
         else await sock.sendMessage(m.chat, { text, edit: progress.key })
      } catch { /* progress is best-effort */ }
   }, THINKING_EDIT_MS)
   const editProgress = text => editor.push(text)
   const stopEdits = () => editor.stop()
   // Thinking shown here is the provider's own streamed reasoning, verbatim
   // (tail only). No reasoning from the provider = honest status, no fake
   // thinking text.
   const startedAt = Date.now()
   let firstDeltaAt = 0, firstEditAt = 0
   const onThinking = thinking => {
      const tail = String(thinking || '').slice(-THINKING_TAIL_CHARS).trim()
      if (!tail) return
      if (!firstDeltaAt) {
         firstDeltaAt = Date.now()
         // First thinking edit goes out IMMEDIATELY (no throttle wait);
         // later deltas coalesce at THINKING_EDIT_MS.
         Promise.resolve(editor.push(`💭 *Thinking (dari ${backendLabel})*\n${tail}`, { immediate: true }))
            .then(() => { firstEditAt = Date.now(); console.info(`[agent] thinking first-delta +${firstDeltaAt - startedAt}ms first-edit +${firstEditAt - startedAt}ms`) })
            .catch(() => {})
         return
      }
      editProgress(`💭 *Thinking (dari ${backendLabel})*\n${tail}`)
   }
   // ChatGPT tanpa reasoning stream: tampilkan teks jawaban yang sedang
   // di-stream apa adanya (bukan thinking karangan). JSON tool tidak
   // ditampilkan — itu protokol internal, bukan jawaban.
   let sawThinking = false
   const onThinkingTracked = thinking => { sawThinking = true; onThinking(thinking) }
   const onAnswerText = text => {
      if (sawThinking) return
      const trimmed = String(text || '').trim()
      // JSON tool (persis/fenced/tertanam/terpotong) tidak pernah tampil.
      if (!trimmed || classifyToolJsonPrefix(trimmed) !== 'text') return
      editProgress(`✍️ *${backendLabel} menjawab…*\n${trimmed.slice(-THINKING_TAIL_CHARS)}`)
   }
   try {
      const streamThinking = setting.agentStreamThinking ?? undefined
      await editor.show(streamThinking === false
         ? '🤖 Agent berpikir…'
         : `🤖 Agent berpikir… (menunggu thinking dari ${backendLabel})`)
      const tools = createAgentTools({
         m, user, db, sock, prefix, prefixes: setting?.prefixes,
         // Sesi fitur aktif dibaca segar tiap tool call: tahap bisa
         // berubah selama loop (collecting -> rendering, dst).
         featureSessions: () => getActiveFeatureSessions({ m, user, group: context.group, setting, db, prefix }),
         isOwner: Boolean(isOwner),
         confirm: askConfirm(sock, m, prefix),
         scheduleReminder
      })
      const session = getAgentSession(setting, m.chat)
      const history = agentSessionHistory(session)
      const chatgptAsk = backend.backend === 'chatgpt'
         ? createChatgptAgentAsk({ user, sender: m.sender, chat: m.chat, prefix, images: visionImages, db })
         : null
      const result = await runAgentLoop({
         ask: chatgptAsk || ((messages, definitions, { onThinking: report, signal } = {}) =>
            askAiGatewayAgent(messages, { tools: definitions, onThinking: report, signal, streamThinking })),
         system: await buildAgentSystemPrompt(setting),
         history,
         userText,
         userContent,
         tools,
         onProgress: text => editor.show(text),
         onThinking: streamThinking === false ? undefined : onThinkingTracked,
         onText: streamThinking === false ? undefined : onAnswerText,
         // JSON tool terdeteksi di stream: sembunyikan, tampilkan status.
         onToolPending: () => editor.show('🛠️ Agent menyiapkan tool…'),
         signal: flight.abort.signal,
         isCancelled: () => flight.cancelled
      })
      stopEdits()
      if (progress?.key) await sock.sendMessage(m.chat, { delete: progress.key }).catch(() => {})
      if (result.cancelled) return m.reply('🛑 Agent dibatalkan.')
      appendAgentSession(session, userText, result.answer, tools.audit.map(item => item.tool))
      db?.requestWrite?.()
      return sendAnswer(sock, m, result.answer, result.suggestions, prefix, result.images)
   } catch (error) {
      stopEdits()
      if (progress?.key) await sock.sendMessage(m.chat, { delete: progress.key }).catch(() => {})
      if (flight.cancelled || error?.code === 'AI_GATEWAY_ABORTED' || error?.code === 'CHATGPT_ABORTED')
         return m.reply('🛑 Agent dibatalkan.')
      throw error
   } finally {
      stopEdits()
      inFlight.delete(flightKey)
      if (!isPartner) cooldownUntil.set(m.sender || m.chat, Date.now() + COOLDOWN_MS)
   }
}

const commandPlugin = {
   command: ['agent'],
   category: 'ai',
   limit: false,
   async run(m, context) {
      const { sock, setting, isOwner, isPrefix, args, text } = context
      const prefix = resolvePrefix(m, setting, isPrefix)
      const sub = (args[0] || 'status').toLowerCase()
      if (sub === 'confirm' || sub === 'cancel') {
         const pending = pendingConfirms.get(args[1])
         if (!pending || pending.chat !== m.chat || pending.sender !== m.sender)
            return m.reply('Konfirmasi tidak ditemukan/kedaluwarsa.')
         pendingConfirms.delete(args[1])
         clearTimeout(pending.timer)
         pending.resolve(sub === 'confirm')
         return m.reply(sub === 'confirm' ? '✅ Dikonfirmasi, agent melanjutkan…' : '❌ Dibatalkan.')
      }
      if (sub === 'on' || sub === 'off') {
         if (!isOwner) return m.reply('Hanya owner yang bisa mengubah mode agent global.')
         setting.agentMode = sub === 'on'
         return m.reply(sub === 'on'
            ? `✅ Mode agent aktif. Pengguna premium chat natural memakai ChatGPT akunnya sendiri (login: ${prefix}chatgpt login); owner bisa memilih backend: ${prefix}agent backend chatgpt/gateway/auto.`
            : '✅ Mode agent dimatikan.')
      }
      if (sub === 'backend') {
         const value = (args[1] || '').toLowerCase()
         if (value === 'fallback') {
            if (!isOwner) return m.reply('Hanya owner yang bisa mengatur fallback gateway agent.')
            const toggle = (args[2] || '').toLowerCase()
            if (toggle === 'on' || toggle === 'off') {
               setting.agentGatewayFallback = toggle === 'on'
               return m.reply(toggle === 'on'
                  ? '✅ Fallback gateway aktif: pengguna belum login ChatGPT memakai AI gateway owner.'
                  : '✅ Fallback gateway mati: pengguna belum login ChatGPT diarahkan login, kunci gateway owner tidak dipakai orang lain.')
            }
            return m.reply(`Fallback gateway untuk pengguna belum login ChatGPT: *${setting.agentGatewayFallback ? 'on' : 'off'}*\nAtur: ${prefix}agent backend fallback on/off`)
         }
         if (AGENT_BACKEND_MODES.includes(value)) {
            if (!isOwner)
               return m.reply(`Backend agent pengguna biasa otomatis ChatGPT akunmu sendiri. Login: ${prefix}chatgpt login <cookie> (chat pribadi). Hanya owner yang bisa mengganti backend untuk dirinya.`)
            context.user.agentBackend = value
            context.db?.requestWrite?.()
            return m.reply(value === 'chatgpt'
               ? '✅ Backend agent owner: *ChatGPT* akunmu sendiri (thinking + tools + vision lewat sesi .chatgpt kamu).'
               : value === 'gateway'
                  ? '✅ Backend agent owner: *AI gateway* (config aiGateway).'
                  : '✅ Backend agent owner: *auto* — ChatGPT bila kamu login, selain itu AI gateway.')
         }
         const resolved = resolveAgentBackend({ setting, user: context.user, isOwner: Boolean(isOwner), gatewayConfigured: isAiGatewayConfigured() })
         return m.reply([
            '🧠 *Backend Agent*',
            `• Kamu: mode *${resolved.mode}* -> backend *${resolved.backend}*${resolved.fallback ? ' (fallback)' : ''}`,
            `• Login ChatGPT kamu: ${resolved.loggedIn ? '✅' : `❌ belum (${prefix}chatgpt login di chat pribadi)`}`,
            '• Pengguna biasa: otomatis ChatGPT akunnya sendiri',
            `• Owner ganti mode dirinya: ${prefix}agent backend chatgpt/gateway/auto`,
            `• Fallback gateway user belum login: ${setting.agentGatewayFallback ? 'on' : 'off'} (owner: ${prefix}agent backend fallback on/off)`
         ].join('\n'))
      }
      if (sub === 'thinking') {
         if (!isOwner) return m.reply('Hanya owner yang bisa mengatur thinking agent.')
         const value = (args[1] || '').toLowerCase()
         if (value === 'on' || value === 'off') {
            setting.agentStreamThinking = value === 'on'
            return m.reply(value === 'on'
               ? '✅ Thinking realtime dari provider ditampilkan (diedit langsung di pesan progres).'
               : '✅ Thinking realtime dimatikan; agent hanya menampilkan status berpikir.')
         }
         if (value === 'reset') {
            delete setting.agentStreamThinking
            return m.reply('✅ Thinking agent kembali ke config aiGateway.streamThinking (default on).')
         }
         const current = setting.agentStreamThinking ?? aiGatewayStatus().streamThinking
         return m.reply(`💭 Thinking realtime provider: *${current ? 'on' : 'off'}*\nAtur: ${prefix}agent thinking on/off/reset`)
      }
      if (sub === 'new' || sub === 'reset') {
         resetAgentSession(setting, m.chat)
         clearAgentChatgptConversation(context.user, m.chat)
         context.db?.requestWrite?.()
         return m.reply('🆕 Sesi agent chat ini dimulai baru (termasuk percakapan ChatGPT agent chat ini). Riwayat sebelumnya dibuang.')
      }
      if (sub === 'session') {
         const session = getAgentSession(setting, m.chat)
         const ageMin = Math.max(0, Math.round((Date.now() - (session.createdAt || Date.now())) / 60000))
         return m.reply([
            '🧵 *Sesi Agent Chat Ini*',
            `• Pesan tersimpan: ${session.messages.length} (maks 40, lebih lama diringkas)`,
            `• Umur sesi: ${ageMin} menit · reset otomatis setelah 6 jam idle`,
            `• Sesi baru: ${prefix}agent new`,
            'Tiap chat punya sesi sendiri seperti side chat; chat lain tidak tercampur.'
         ].join('\n'))
      }
      if (sub === 'rules') {
         const { loadAgentRules } = await import('../../lib/agent.js')
         return m.reply((await loadAgentRules()).slice(0, 3500))
      }
      if (sub === 'reload') {
         if (!isOwner) return m.reply('Hanya owner yang bisa reload aturan agent.')
         await reloadAgentRules()
         return m.reply('✅ AGENT.md dimuat ulang.')
      }
      if (sub === 'instruction') {
         if (!isOwner) return m.reply('Hanya owner yang bisa mengatur instruksi tambahan agent.')
         const value = text.replace(/^\S+\s*/, '').trim()
         if (!value) return m.reply(`Contoh: ${prefix}agent instruction Jawab super singkat.\nReset: ${prefix}agent instruction reset\nAturan utama ada di file AGENT.md.`)
         setting.agentInstruction = value.toLowerCase() === 'reset' ? '' : value.slice(0, 2000)
         return m.reply(value.toLowerCase() === 'reset' ? '✅ Instruksi tambahan agent direset.' : '✅ Instruksi tambahan agent disimpan.')
      }
      if (sub === 'batal' || sub === 'cancel-task') {
         const flight = inFlight.get(`${m.chat}:${m.sender || ''}`)
         if (flight) { flight.cancelled = true; flight.abort?.abort() }
         return m.reply(flight ? '🛑 Membatalkan agent…' : 'Tidak ada tugas agent berjalan.')
      }
      const status = aiGatewayStatus()
      return m.reply([
         '🤖 *Mode Agent ROCCKY*',
         `• Status: ${setting.agentMode ? 'on' : 'off'} (owner: ${prefix}agent on/off)`,
         `• Backend: pengguna biasa otomatis ChatGPT akunnya sendiri; owner chatgpt/gateway/auto (${prefix}agent backend)`,
         `• Gateway owner: ${status.configured ? '✅ terkonfigurasi' : '❌ belum lengkap'} (${status.model.value || 'model belum diatur'}) · fallback user belum login: ${setting.agentGatewayFallback ? 'on' : 'off'}`,
         '• Tools: command bot (limit kepake, media dikutip diwarisi), vision gambar/stiker dikutip, cek kode fitur, bikin fitur (owner), fetch/search web, kalkulator, ingatan, pengingat',
         `• Thinking realtime provider: ${(setting.agentStreamThinking ?? status.streamThinking) ? 'on' : 'off'} (${prefix}agent thinking on/off)`,
         `• Aturan: ${prefix}agent rules · reload: ${prefix}agent reload`,
         `Agent on = merespons tanpa command/prefix. Pribadi: semua pesan. Grup: mention/quote bot agar tidak spam. Sesi per chat seperti side chat (${prefix}agent session/new), ketik "batal" untuk menghentikan.`
      ].join('\n'))
   }
}

const passivePlugin = {
   // Listener runs passive features first, agent last; a handled
   // message never reaches here.
   agentPassive: true,
   onConnect(sock) { reminderSock = sock },
   onDisconnect() {
      reminderSock = null
      for (const timer of reminderTimers) clearTimeout(timer)
      reminderTimers.clear()
   },
   async run(m, context) {
      const { sock, body, setting, user, db, isPremium, isPartner, isPrefix } = context
      // Synthetic run_command dispatch is internal, never a new user
      // request: skip totally (no busy reply, no session entry).
      if (context.internalAgentCommand || m[AGENT_INTERNAL_COMMAND]) return
      if (globalThis[Symbol.for('roccky.owner-agent.runtime')]?.activeChats?.has(m.chat)) return
      if (user?.chatgpt?.autoReply?.chatJid === m.chat && user?.chatgptSession) return
      // Sinkron fitur asli: pesan yang dikonsumsi sesi fitur aktif
      // (gas/batal/status/mode/add/foto sesi render, jawaban learn, form
      // daftar) milik passive fitur itu — agent diam, satu pesan satu
      // penangan, walau agent sedang sibuk sekalipun.
      const prefix = resolvePrefix(m, setting, isPrefix)
      const featureSessions = getActiveFeatureSessions({ m, user, group: context.group, setting, db, prefix, body })
      if (featureSessionConsumesMessage(featureSessions)) return
      if (!setting?.agentMode || !isPremium || m.fromMe) return
      const backend = resolveAgentBackend({ setting, user, isOwner: Boolean(context.isOwner), gatewayConfigured: isAiGatewayConfigured() })
      if (backend.needsLogin) {
         const text0 = (body || '').trim()
         if (!text0 || /^(batal|stop)$/i.test(text0)) return
         if (m.isGroup) {
            const botIds0 = [sock?.user?.decodedId, sock?.user?.decodedLid, sock?.user?.id].filter(Boolean)
            if (!(m.mentionedJid || []).some(jid => botIds0.includes(jid)) && !m.quoted?.fromMe) return
         }
         return m.reply(agentChatgptLoginGuidance(prefix))
      }
      if (backend.backend === 'gateway' && !isAiGatewayConfigured()) return
      const text = (body || '').trim()
      if (!text) return
      if (m.isGroup) {
         const botIds = [sock?.user?.decodedId, sock?.user?.decodedLid, sock?.user?.id].filter(Boolean)
         const mentioned = (m.mentionedJid || []).some(jid => botIds.includes(jid))
         if (!mentioned && !m.quoted?.fromMe) return
      }
      const flightKey = `${m.chat}:${m.sender || ''}`
      if (/^(batal|stop)$/i.test(text)) {
         const flight = inFlight.get(flightKey)
         if (flight) { flight.cancelled = true; flight.abort?.abort(); return m.reply('🛑 Membatalkan agent…') }
         return
      }
      const running = inFlight.get(flightKey)
      if (running) {
         // Real second user message while busy: notify ONCE per task,
         // then stay silent; this notice is not an agent answer and is
         // never appended to the session.
         if (running.busyNotified) return
         running.busyNotified = true
         return m.reply('Tunggu sebentar, agent masih mengerjakan pesan sebelumnya. Ketik "batal" untuk menghentikan.')
      }
      const senderKey = m.sender || m.chat
      if (!isPartner && (cooldownUntil.get(senderKey) || 0) > Date.now())
         return m.reply(`Tunggu ${Math.ceil(((cooldownUntil.get(senderKey) || 0) - Date.now()) / 1000)} detik sebelum meminta agent lagi.`)
      let reserved = false
      let reservedResetDate
      if (!isPartner) {
         if (!user || (Number.isFinite(user.limit) ? user.limit : 0) < LIMIT_COST)
            return m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}) untuk agent. Gunakan \`${isPrefix || '.'}claim\`.`)
         user.limit -= LIMIT_COST
         reserved = true
         reservedResetDate = user.limitResetDate
         db?.requestWrite?.()
      }
      const refund = () => {
         if (reserved && user.limitResetDate === reservedResetDate) { user.limit += LIMIT_COST; db?.requestWrite?.() }
         reserved = false
      }
      try {
         // Quoted/direct media is real context: type, caption, sender and
         // (image/sticker) the pixels via vision. Session stores only the
         // text summary — never base64 media.
         const media = buildAgentMediaContext(m)
         const attributed = m.isGroup ? `[${m.pushName || 'Pengguna'}] ${text}` : text
         const vision = await prepareAgentVision(m)
         const notes = [...vision.notes]
         if (vision.images.length)
            notes.push(`Gambar/stiker (${vision.images.map(img => `${img.kind} ${img.label}`).join(', ')}) terlampir untuk vision; lihat isinya. Vision hanya untuk melihat isi — aksi convert/proses tetap lewat tools/run_command yang mewarisi media yang sama (mis. toimage untuk stiker dikutip), dan tetap wajib dicoba walau vision gagal/ditolak.`)
         const sessionContext = formatFeatureSessionsContext(
            getActiveFeatureSessions({ m, user, group: context.group, setting, db, prefix, body }), prefix)
         const userText = [sessionContext,
            media.summary && `[Konteks media]\n${media.summary}`,
            ...notes.map(note => `[${note}]`), attributed].filter(Boolean).join('\n\n').slice(0, 4000)
         return await runAgent(m, context, userText, agentUserContent(userText, vision.images), vision.images)
      } catch (error) {
         reportError('agent', error)
         refund()
         if (error?.code?.startsWith('CHATGPT_'))
            return m.reply(`❌ ${error.message} Limit kamu tidak terpotong.`)
         return m.reply(backend.backend === 'chatgpt'
            ? '❌ Agent gagal menghubungi ChatGPT akunmu. Limit kamu tidak terpotong.'
            : '❌ Agent gagal menghubungi AI gateway. Limit kamu tidak terpotong.')
      }
   }
}

// Pending destructive-action confirmations are shared session state:
// the agent knows a Ya/Batal button is outstanding for this user/chat.
registerFeatureSessionProvider('agent-confirm', ({ m, prefix = '.' } = {}) => {
   for (const [id, pending] of pendingConfirms)
      if (pending.chat === m?.chat && pending.sender === m?.sender)
         return {
            id: 'agent-confirm', feature: 'Konfirmasi agent', state: 'pending',
            title: 'Menunggu tombol Ya/Batal pengguna',
            detail: 'aksi berdampak belum dijalankan; jangan jalankan ulang sebelum pengguna memilih',
            chat: m.chat, sameChat: true, consumes: false,
            commands: { status: `${prefix}agent confirm ${id}`, batal: `${prefix}agent cancel ${id}` }
         }
   return null
})

export default [commandPlugin, passivePlugin]
