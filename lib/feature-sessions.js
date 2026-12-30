// Shared registry of ACTIVE feature sessions/tasks for ALL features, so
// the agent and the real features stay in sync instead of colliding or
// executing the same task twice.
//
// Generic contract (documented in AGENTS.md / ARCHITECTURE.md): a plugin
// that owns a session/state/task registers ONE provider:
//
//   registerFeatureSessionProvider('my-feature', ({ m, user, group,
//     setting, db, prefix, body }) => null | info | info[])
//
//   info = {
//     id, feature, state, title, detail, chat, sameChat,
//     commands: { status, gas, batal },   // prefixed, user-facing
//     consumes,                            // this message is ours
//     startCommands: [{ names: ['cmd','alias'],
//                       isStart: rest => bool }]  // duplicate guard
//   }
//
// Features that keep state in the DB (user record / db.jobs) are detected
// generically below, so new job types and learn-style user state are
// covered without touching this file. Button/list/form taps are recorded
// as shared session events (recordButtonEvent, called by the listener)
// and surface in the agent context + duplicate guard, so pressing
// "Gas render" is known to the agent and never re-executed by it.
//
// Never put secrets, cookies, quiz answers or form answers in an info.

const providers = new Map()

export const registerFeatureSessionProvider = (id, provider) => {
   if (id && typeof provider === 'function') providers.set(id, provider)
}
export const featureSessionProviderIds = () => [...providers.keys()]

const clean = (value, max = 120) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
const bodyOf = (m, body) => String(body ?? m?.body ?? m?.text ?? '').trim()
const hasPrefix = (m, setting, body) => {
   if (m?.isHasPrefix) return true
   const prefixes = Array.isArray(setting?.prefixes) && setting.prefixes.length
      ? setting.prefixes : ['.']
   return prefixes.some(prefix => prefix && body.startsWith(prefix))
}
const stripPrefix = (value, setting) => {
   const text = String(value || '').trim()
   const prefixes = [...(Array.isArray(setting?.prefixes) ? setting.prefixes : []), '.', '/', '!', '#']
   for (const prefix of prefixes)
      if (prefix && text.startsWith(prefix)) return text.slice(prefix.length).trim()
   return text
}

// ---------------------------------------------------------------------
// Button / list / form tap events (shared session events)
// ---------------------------------------------------------------------
// Every nativeFlowResponse / quick-reply / single-select / template
// button / a2ui form submission the listener sees is recorded here,
// keyed chat+sender, bounded. The agent reads them next turn; a tap
// that STARTS a task (gas render, render, learn, ...) also acts as a
// duplicate guard so run_command cannot execute the same task again.
const BUTTON_EVENT_TTL_MS = 30 * 60 * 1000
const BUTTON_TASK_GUARD_MS = 10 * 60 * 1000
const buttonEvents = new Map() // chat\nsender -> [event]

export const extractButtonEvent = m => {
   if (!m || m.fromMe) return null
   const msg = m.msg || {}
   const native = msg.nativeFlowResponseMessage ||
      (m.type === 'interactiveResponseMessage' ? msg : null)
   if (native?.paramsJson || native?.name) {
      let id = ''
      try { id = JSON.parse(native.paramsJson || '{}')?.id || '' } catch { id = '' }
      const name = native.name || 'native_flow'
      if (name === 'form_message' || (!id && native.paramsJson))
         return { kind: 'form', name, id: '', label: 'form' }
      if (id) return { kind: name === 'single_select' ? 'list' : 'button', name, id: String(id) }
      return null
   }
   const selected = msg.selectedId || msg.selectedButtonId ||
      msg.singleSelectReply?.selectedRowId || msg.selectedRowId
   if (selected) return {
      kind: msg.singleSelectReply || msg.selectedRowId ? 'list' : 'button',
      name: 'selected', id: String(selected),
      label: clean(msg.selectedDisplayText || msg.title || '', 60)
   }
   return null
}

// Which feature a button command belongs to + whether it starts a task.
// Generic: derived from the command id itself; known session features
// map to their registry id, everything else keeps its command name.
const BUTTON_FEATURES = [
   // cari/search TIDAK startsTask: search selesai dalam hitungan detik,
   // tombolnya tidak boleh memblokir render/agent berikutnya.
   { id: 'capcut-render', feature: 'Render CapCut', names: ['capcut', 'ccrender', 'cc'],
     start: rest => /^(gas|render)\b/i.test(rest) || /^https?:\/\//i.test(rest) || /^\d{5,}$/.test(rest) },
   { id: 'capcut-render', feature: 'Render CapCut', names: ['tviral', 'templateviral'],
     start: rest => /^render\b/i.test(rest) },
   // Tombol "Render sekarang" amrender id-nya `<prefix>amrender render`.
   { id: 'amrender', feature: 'Render Alight Motion', names: ['amrender', 'jjam'],
     start: rest => /^(gas|render)\b/i.test(rest) || /^https?:\/\//i.test(rest) || /^\d/.test(rest) },
   // jawab TIDAK startsTask: menjawab satu soal tidak boleh memblokir
   // learn berikutnya; sesi learn aktif sudah dijaga tabel legacy.
   { id: 'busuu-learn', feature: 'Busuu learn', names: ['busuu'],
     start: rest => /^(learn|belajar)\b/i.test(rest) },
   { id: 'duolingo-learn', feature: 'Duolingo learn', names: ['duolingo', 'duo'],
     start: rest => /^(learn|auto)\b/i.test(rest) },
   { id: 'chatgpt', feature: 'ChatGPT', names: ['chatgpt', 'gpt'],
     start: rest => !/^(akun|status|help|bantuan|menu|logout|model)\b/i.test(rest) },
   { id: 'daftar', feature: 'Form pendaftaran', names: ['daftar'],
     start: rest => !/^list\b/i.test(rest) },
   { id: 'agent', feature: 'Agent', names: ['agent'],
     start: rest => /^(confirm|cancel)\b/i.test(rest) }
]

export const classifyButtonCommand = (rawId, setting) => {
   const raw = stripPrefix(rawId, setting)
   const [name = '', ...restParts] = raw.split(/\s+/)
   const rest = restParts.join(' ')
   const known = BUTTON_FEATURES.find(item => item.names.includes(name.toLowerCase()))
   if (known) return { featureId: known.id, feature: known.feature, command: name.toLowerCase(), rest, startsTask: known.start(rest) }
   // Agent suggestion buttons carry the suggestion text itself, not a
   // command; anything else is a plain feature button.
   const hadPrefix = raw !== String(rawId || '').trim()
   const looksCommand = hadPrefix ||
      (/^[a-z][a-z0-9_-]*(\s+\S+)?$/i.test(raw) && raw.length <= 80)
   return {
      featureId: looksCommand ? `cmd-${name.toLowerCase()}` : 'agent-suggestion',
      feature: looksCommand ? `Fitur ${name.toLowerCase()}` : 'Saran agent',
      command: looksCommand ? name.toLowerCase() : '',
      rest, startsTask: false
   }
}

export const recordButtonEvent = (m, { setting, now = Date.now() } = {}) => {
   const extracted = extractButtonEvent(m)
   if (!extracted || !m?.chat) return null
   const classified = extracted.kind === 'form'
      ? { featureId: 'daftar', feature: 'Form pendaftaran', command: 'daftar', rest: '', startsTask: true }
      : classifyButtonCommand(extracted.id, setting)
   const event = {
      ...extracted, ...classified,
      chat: m.chat, sender: m.sender || '', at: now
   }
   const key = `${m.chat}\n${m.sender || ''}`
   const list = (buttonEvents.get(key) || []).filter(item => now - item.at < BUTTON_EVENT_TTL_MS)
   list.push(event)
   buttonEvents.set(key, list.slice(-10))
   // Bound the map itself (many chats): drop oldest keys past 500.
   if (buttonEvents.size > 500)
      for (const oldKey of [...buttonEvents.keys()].slice(0, buttonEvents.size - 500))
         buttonEvents.delete(oldKey)
   return event
}

export const getButtonEvents = (m, { now = Date.now() } = {}) => {
   if (!m?.chat) return []
   const key = `${m.chat}\n${m.sender || ''}`
   return (buttonEvents.get(key) || []).filter(item => now - item.at < BUTTON_EVENT_TTL_MS)
}
export const clearButtonEvents = () => buttonEvents.clear()

// Event tombol hanya dianggap task berjalan bila sesi/job fitur itu
// MASIH aktif sekarang. Event basi (sesi selesai/gagal/batal, tombol
// ditolak handler, tap Gas saat foto 0 -> sesi tetap collecting) tidak
// boleh memblokir perintah berikutnya atau diklaim "sudah dimulai".
// collecting = menunggu media pengguna, task belum jalan.
const TASK_ACTIVE_STATES = new Set([
   'rendering', 'queued', 'inspecting', 'choosing',
   'job', 'learn', 'auto', 'form', 'quiz'
])
const BUTTON_ACTIVE_ALIASES = { 'duolingo-learn': ['duolingo-learn', 'duolingo-auto'] }
const buttonTaskActive = (event, activeInfos) => {
   if (!event.startsTask) return false
   const ids = BUTTON_ACTIVE_ALIASES[event.featureId] || [event.featureId]
   return (activeInfos || []).some(info =>
      ids.includes(info.id) && TASK_ACTIVE_STATES.has(info.state))
}

const buttonEventInfos = (m, prefix, activeInfos = []) => getButtonEvents(m).slice(-3).map(event => {
   const taskActive = buttonTaskActive(event, activeInfos)
   return {
   id: `button-${event.featureId}`,
   feature: event.feature,
   state: taskActive ? 'button-task' : 'button',
   taskActive,
   title: event.kind === 'form' ? 'form dikirim pengguna'
      : clean(event.id, 80) || event.label || event.name,
   detail: `tombol/list/form ditekan pengguna ${Math.max(0, Math.round((Date.now() - event.at) / 1000))} detik lalu` +
      (taskActive ? '; task itu SUDAH dimulai dari tombol dan masih aktif, jangan eksekusi ulang'
         : event.startsTask ? '; task dari tombol itu tidak sedang berjalan sekarang (sesi mungkin masih collecting, atau sudah selesai/gagal/batal/ditolak), jangan anggap task berjalan' : ''),
   chat: event.chat, sameChat: true, consumes: false,
   buttonEvent: event,
   commands: event.featureId === 'capcut-render'
      ? { status: `${prefix}capcut status`, batal: `${prefix}capcut batal` }
      : event.featureId === 'amrender'
         ? { status: `${prefix}amrender status`, batal: `${prefix}amrender batal` }
         : {}
   }
})

// ---------------------------------------------------------------------
// Built-in detectors: state that lives in the DB (all features)
// ---------------------------------------------------------------------
const learnProviders = [
   {
      id: 'busuu-learn', feature: 'Busuu learn', command: 'busuu',
      stateOf: user => user?.busuuLearn,
      titleOf: state => state.lesson?.objectiveTitle || state.lesson?.unitTitle || 'Lesson Busuu',
      detailOf: state => `soal ${(Number(state.index) || 0) + 1}/${state.lesson?.exerciseCount || '?'}`
   },
   {
      id: 'duolingo-learn', feature: 'Duolingo learn', command: 'duolingo',
      stateOf: user => user?.duolingoLearn,
      titleOf: state => state.title || state.lessonTitle || 'Lesson Duolingo',
      detailOf: state => {
         const total = Array.isArray(state.challenges) ? state.challenges.length : 0
         return total ? `soal ${(Number(state.index) || 0) + 1}/${total}` : 'sesi learn aktif'
      }
   }
]

const learnSessionInfo = (def, { m, user, setting, prefix, body }) => {
   const state = def.stateOf(user)
   if (!state || state.finished || !state.expiresAt || state.expiresAt < Date.now()) return null
   const text = bodyOf(m, body)
   const sameChat = state.chatJid === m?.chat
   return {
      id: def.id, feature: def.feature, state: 'learn',
      title: clean(def.titleOf(state)), detail: def.detailOf(state),
      chat: state.chatJid, sameChat,
      commands: { status: `${prefix}${def.command}`, batal: `${prefix}${def.command} batal` },
      consumes: sameChat && Boolean(text) && !hasPrefix(m, setting, text)
   }
}

const duolingoAutoInfo = ({ m, user, prefix, body }) => {
   const state = user?.duolingoAuto
   if (!state?.active) return null
   const text = bodyOf(m, body)
   return {
      id: 'duolingo-auto', feature: 'Duolingo auto learn', state: 'auto',
      title: 'Auto learn berjalan', detail: 'jawaban otomatis sedang dikerjakan',
      chat: state.chatJid, sameChat: state.chatJid === m?.chat,
      commands: { status: `${prefix}duolingo`, batal: `${prefix}duolingo batal` },
      consumes: state.chatJid === m?.chat && /^(batal|stop|cancel)$/i.test(text) && !m?.isHasPrefix
   }
}

// ChatGPT auto mode owns its chat: agent must not double-reply, and
// run_command chatgpt prompts must not duplicate an auto conversation.
const chatgptAutoInfo = ({ m, user, setting, prefix, body }) => {
   const auto = user?.chatgpt?.autoReply || user?.chatgpt?.chatbot
   if (!auto?.chatJid || !user?.chatgptSession) return null
   const text = bodyOf(m, body)
   const sameChat = auto.chatJid === m?.chat
   let consumes = false
   if (sameChat && text && !m?.fromMe && !hasPrefix(m, setting, text)) {
      consumes = !m?.isGroup || Boolean(m?.quoted?.fromMe) ||
         (m?.mentionedJid || []).length > 0
   }
   return {
      id: 'chatgpt-auto', feature: 'ChatGPT auto', state: 'auto',
      title: 'Mode balas otomatis ChatGPT aktif di chat ini',
      detail: 'pesan natural di chat ini dijawab ChatGPT, bukan agent',
      chat: auto.chatJid, sameChat, consumes,
      commands: { status: `${prefix}chatgpt akun`, batal: `${prefix}chatgpt auto off` }
   }
}

const userStateInfos = ({ m, user, setting, prefix }) => {
   const infos = []
   if (!user) return infos
   // AFK: agent should know the user marked themselves away.
   if (user.afkTimestamp > 0 && user.afkContext && Object.keys(user.afkContext).length)
      infos.push({
         id: 'afk', feature: 'AFK', state: 'mode', title: clean(user.afkReason) || 'AFK',
         detail: 'pengguna menandai dirinya AFK', chat: m?.chat, sameChat: true,
         consumes: false, commands: { batal: `${prefix}afk` }
      })
   // Pending agent reminders (persisted on the user record).
   const reminders = Array.isArray(user.agentReminders)
      ? user.agentReminders.filter(item => item && Number(item.at) > Date.now()) : []
   if (reminders.length)
      infos.push({
         id: 'agent-reminders', feature: 'Pengingat agent', state: 'scheduled',
         title: `${reminders.length} pengingat terjadwal`,
         detail: reminders.slice(0, 3).map(item => clean(item.text, 60)).join('; '),
         chat: reminders[0].chat || m?.chat, sameChat: reminders.some(item => item.chat === m?.chat),
         consumes: false, commands: {}
      })
   // Pending premium purchase owned by this user.
   const pending = Array.isArray(setting?.premiumStore?.pending)
      ? setting.premiumStore.pending.filter(item =>
         item && (item.sender === m?.sender || item.jid === m?.sender || item.user === m?.sender)) : []
   if (pending.length)
      infos.push({
         id: 'premium-pending', feature: 'Pembelian premium', state: 'pending',
         title: clean(pending[0].package || pending[0].paket || 'paket premium'),
         detail: 'menunggu aktivasi manual owner', chat: m?.chat, sameChat: true,
         consumes: false, commands: { status: `${prefix}buyprem` }
      })
   return infos
}

// Group/global modes that change how a message is handled. Only surfaced
// when relevant to THIS message, so context stays lean.
const modeInfos = ({ m, group, setting, prefix, body }) => {
   const infos = []
   const text = bodyOf(m, body)
   const isUrl = /https?:\/\//i.test(text)
   const hasMedia = Boolean(m?.msg?.mimetype || m?.mimetype)
   if (setting?.autoDownload && isUrl)
      infos.push({
         id: 'auto-download', feature: 'Auto-download', state: 'mode',
         title: 'Link terdeteksi', detail: 'auto-download menangani link yang didukung; jangan download ulang link yang sama',
         chat: m?.chat, sameChat: true, consumes: false, commands: {}
      })
   if (m?.isGroup && group) {
      const active = []
      if (group.autoSticker && hasMedia) active.push('auto-sticker (media jadi stiker)')
      if ((group.antiLink || group.antiWALink) && isUrl) active.push('anti-link')
      if (group.antiSpam) active.push('anti-spam')
      if (group.antiPorn && hasMedia) active.push('anti-porn')
      if (group.sholatReminder) active.push('pengingat sholat')
      if (group.mute) active.push('grup di-mute')
      if (group.adminOnly) active.push('admin-only')
      if (active.length)
         infos.push({
            id: 'group-modes', feature: 'Mode grup', state: 'mode',
            title: active.join(', '), detail: 'mode grup aktif yang memengaruhi pesan ini',
            chat: m.chat, sameChat: true, consumes: false, commands: {}
         })
   }
   return infos
}

// Persistent jobs (lib/job-recovery.js): ANY job type, present or
// future, is visible + guarded. Payload is secret-free by contract;
// only safe summary fields are read, never prompts/inputs.
const JOB_FEATURES = {
   'capcut-render': { id: 'capcut-render', feature: 'Render CapCut', names: ['capcut', 'ccrender', 'cc', 'tviral', 'templateviral'] },
   amrender: { id: 'amrender', feature: 'Render Alight Motion', names: ['amrender', 'jjam'] },
   chatgpt: { id: 'chatgpt', feature: 'ChatGPT', names: ['chatgpt', 'gpt'] },
   mindgrasp: { id: 'mindgrasp', feature: 'Mindgrasp', names: null },
   'download-social': { id: 'download-social', feature: 'Download sosial', names: ['socialdl', 'alldl', 'socialdownload', 'reddit', 'redditdl', 'reddl'] },
   'download-auto': { id: 'download-auto', feature: 'Auto-download', names: [] }
}
const MINDGRASP_COMMANDS = ['ringkas', 'catatan', 'flashcard', 'quizmaker', 'soal', 'latihan',
   'parafrase', 'grammar', 'plagiat', 'pr', 'math', 'esai', 'tesis', 'akademik', 'transkripyt', 'mindgrasp']

const jobInfos = ({ m, db, prefix }) => {
   const jobs = db?.jobs instanceof Map ? [...db.jobs.values()]
      : Array.isArray(db?.jobs) ? db.jobs : []
   const infos = []
   for (const job of jobs) {
      if (!job || job.status === 'done' || job.status === 'completed') continue
      if (job.expiresAt && job.expiresAt < Date.now()) continue
      // Hanya job MILIK pengirim ini: job orang lain di grup yang sama
      // tidak boleh bocor ke konteks (judul template) atau memblokir
      // render/task pengguna ini lewat guard.
      const mine = job.sender === m?.sender
      const sameChat = job.chatJid === m?.chat
      if (!mine) continue
      const known = JOB_FEATURES[job.type]
      const payload = job.payload && typeof job.payload === 'object' ? job.payload : {}
      const title = clean(payload.detail?.title || payload.title || payload.metadata?.title ||
         payload.platform || payload.tool || payload.mode || job.type)
      infos.push({
         id: known?.id || `job-${job.type}`,
         feature: known?.feature || `Task ${job.type}`,
         state: 'job',
         title,
         detail: `task berjalan sejak ${Math.max(0, Math.round((Date.now() - (job.createdAt || Date.now())) / 1000))} detik lalu` +
            `${job.attempts ? `, percobaan ${job.attempts}` : ''}; hasil tetap dikirim, jangan jalankan ulang task yang sama`,
         chat: job.chatJid, sameChat, consumes: false,
         jobType: job.type,
         startCommands: [{
            names: known?.names === null ? MINDGRASP_COMMANDS
               : known?.names?.length ? known.names
                  : [String(payload.command || job.type).toLowerCase()],
            isStart: rest => !/^(status|batal|cancel|akun|help|bantuan|menu|list)\b/i.test(rest)
         }],
         commands: known?.id === 'capcut-render'
            ? { status: `${prefix}capcut status`, batal: `${prefix}capcut batal` }
            : known?.id === 'amrender'
               ? { status: `${prefix}amrender status`, batal: `${prefix}amrender batal` }
               : {}
      })
   }
   return infos
}

export const getActiveFeatureSessions = ({ m, user, group, setting, db, prefix = '.', body } = {}) => {
   const infos = []
   const ctx = { m, user, group, setting, db, prefix, body }
   const push = info => { if (info) infos.push({ prefix, ...info }) }
   for (const def of learnProviders) {
      try { push(learnSessionInfo(def, ctx)) } catch { /* provider rusak tidak boleh menjatuhkan agent */ }
   }
   for (const detector of [duolingoAutoInfo, chatgptAutoInfo]) {
      try { push(detector(ctx)) } catch { /* abaikan */ }
   }
   try { userStateInfos(ctx).forEach(push) } catch { /* abaikan */ }
   try { modeInfos(ctx).forEach(push) } catch { /* abaikan */ }
   for (const provider of providers.values()) {
      try {
         const info = provider(ctx)
         for (const item of Array.isArray(info) ? info : [info]) push(item)
      } catch { /* abaikan provider rusak */ }
   }
   // Jobs last, deduped against live provider sessions of same feature.
   try {
      for (const info of jobInfos(ctx))
         if (!infos.some(item => item.id === info.id && item.state !== 'button' && item.state !== 'button-task'))
            push(info)
   } catch { /* abaikan */ }
   try { buttonEventInfos(m, prefix, [...infos]).forEach(push) } catch { /* abaikan */ }
   return infos
}

export const featureSessionConsumesMessage = infos =>
   (Array.isArray(infos) ? infos : []).some(info => info?.consumes)

// Untuk passive umum (chatgpt-auto, auto-download, auto-sticker) yang
// urutan muatnya mendahului pemilik sesi: bila sesi render/learn/form
// aktif mengonsumsi pesan ini, passive umum harus mengalah (return
// tanpa mengonsumsi) supaya pemilik sesi yang menjawab. excludeIds =
// fitur pemanggil sendiri; onlyIds membatasi fitur yang dicek.
export const messageOwnedByFeatureSession = (ctx = {}, { excludeIds = [], onlyIds = null } = {}) => {
   try {
      const prefix = ctx.prefix ||
         (Array.isArray(ctx.setting?.prefixes) && ctx.setting.prefixes[0]) || '.'
      const infos = getActiveFeatureSessions({ ...ctx, prefix })
      return infos.find(info => info?.consumes && !info.buttonEvent &&
         !excludeIds.includes(info.id) &&
         (!onlyIds || onlyIds.includes(info.id))) || null
   } catch { return null }
}

const STATE_LABELS = {
   collecting: 'menunggu foto/media dari pengguna',
   queued: 'antre render',
   rendering: 'SEDANG RENDER (berjalan, tidak bisa dibatalkan)',
   inspecting: 'sedang mengecek preset',
   choosing: 'menunggu pilihan resolusi',
   learn: 'sesi belajar aktif (jawaban ketik masuk ke fitur ini)',
   auto: 'mode otomatis berjalan',
   form: 'form pendaftaran menunggu diisi',
   quiz: 'kuis berjalan di chat ini',
   job: 'task berjalan (job persisten, hasil tetap dikirim)',
   mode: 'mode aktif',
   scheduled: 'terjadwal',
   pending: 'menunggu',
   button: 'tombol baru ditekan pengguna',
   'button-task': 'task SUDAH dimulai dari tombol pengguna'
}

export const formatFeatureSessionsContext = (infos, prefix = '.') => {
   if (!Array.isArray(infos) || !infos.length) return ''
   const lines = infos.map(info => {
      const cmds = [
         info.commands?.status && `status: ${info.commands.status}`,
         info.commands?.gas && `gas: ${info.commands.gas}`,
         info.commands?.batal && `batal: ${info.commands.batal}`
      ].filter(Boolean).join(' · ')
      return `- ${info.feature}: "${clean(info.title) || '-'}" — ${STATE_LABELS[info.state] || info.state}` +
         `${info.detail ? ` (${clean(info.detail, 160)})` : ''}` +
         `${info.sameChat === false ? ' [di chat lain]' : ''}${cmds ? ` — ${cmds}` : ''}`
   })
   return [
      '[Sesi/task fitur aktif pengguna — sinkron dengan fitur asli bot, termasuk tombol yang baru ditekan]',
      ...lines,
      `Prefix bot pengguna ini adalah "${prefix}" — semua contoh command dan suggestions WAJIB memakai prefix itu, bukan titik bila prefixnya bukan titik.`,
      'Aturan sinkron: JANGAN memulai sesi/render/search/task baru untuk fitur yang sesinya aktif di atas, ' +
      'dan jangan mengulang task yang sudah dimulai pengguna lewat tombol. ' +
      '"Render sekarang"/"gas" saat collecting = jalankan gas fitur itu; saat queued/rendering = render SUDAH jalan, ' +
      'jawab statusnya dan JANGAN menyuruh batal (render berjalan tidak bisa dibatalkan, hasil tetap dikirim). ' +
      'Batal hanya bila pengguna eksplisit minta batal. Pesan gas/batal/status/mode/add/foto/jawaban learn/form ' +
      'ditangani fitur aslinya langsung, bukan olehmu.'
   ].join('\n')
}

// Guard for run_command: starting a duplicate session/task for a feature
// that already has an active one (or that the user just started by
// pressing a button) is NOT dispatched; the model gets the real state +
// the right next command instead. Generic: provider-declared
// startCommands first, legacy table as fallback, then button tasks.
const START_COMMANDS = [
   { id: 'capcut-render', names: ['capcut', 'ccrender', 'cc'],
     isStart: rest => /^(gas|render|cari|search)\b/i.test(rest) || /^https?:\/\//i.test(rest) || /^\d{5,}$/.test(rest),
     confirm: rest => /^gas\b/i.test(rest) },
   { id: 'capcut-render', names: ['tviral', 'templateviral'],
     isStart: rest => /^render\b/i.test(rest) },
   { id: 'amrender', names: ['amrender', 'jjam'],
     isStart: rest => /^(gas|render)\b/i.test(rest) || /^https?:\/\//i.test(rest) || /^\d/.test(rest),
     confirm: rest => /^(gas|render)\b/i.test(rest) },
   { id: 'busuu-learn', names: ['busuu'],
     isStart: rest => /^(learn|belajar)\b/i.test(rest) },
   { id: 'duolingo-learn', names: ['duolingo', 'duo'],
     isStart: rest => /^(learn|auto)\b/i.test(rest) },
   { id: 'duolingo-auto', names: ['duolingo', 'duo'],
     isStart: rest => /^(learn|auto)\b/i.test(rest) },
   { id: 'chatgpt-auto', names: ['chatgpt', 'gpt'],
     isStart: rest => !/^(akun|status|help|bantuan|menu|logout|auto\s+off)\b/i.test(rest) },
   { id: 'daftar', names: ['daftar'],
     isStart: rest => !/^list\b/i.test(rest) }
]

const guardMessage = (info, raw, prefix) => {
   const running = ['rendering', 'queued', 'job', 'button-task'].includes(info.state)
   return [
      `TIDAK dijalankan: ${prefix}${raw} akan menabrak sesi/task ${info.feature} yang sudah aktif ` +
      `("${clean(info.title) || '-'}", ${STATE_LABELS[info.state] || info.state}` +
      `${info.detail ? `, ${clean(info.detail, 160)}` : ''}). Ini status NYATA dari fitur aslinya, bukan kegagalan.`,
      running
         ? 'Tasknya SUDAH berjalan/antre (atau sudah dimulai pengguna lewat tombol) dan hasilnya tetap dikirim ke chat. Sampaikan itu ke pengguna; JANGAN menyuruh batal dan jangan mulai task/search baru yang sama. Bila perlu bukti terbaru, jalankan run_command status fitur itu.'
         : `Arahkan sesuai permintaan pengguna: status (${info.commands?.status || '-'}), gas bila foto/media sudah cukup (${info.commands?.gas || 'ketik gas'}), atau batal HANYA bila pengguna eksplisit minta batal (${info.commands?.batal || '-'}).`,
      `Prefix pengguna ini "${prefix}"; pakai prefix itu di jawaban/suggestions.`
   ].join('\n')
}

export const guardDuplicateFeatureCommand = (infos, rawCommand, prefix = '.') => {
   if (!Array.isArray(infos) || !infos.length) return null
   const raw = String(rawCommand || '').trim()
   const [name = '', ...restParts] = raw.split(/\s+/)
   const rest = restParts.join(' ')
   const commandName = name.toLowerCase()
   // 1. Provider/job-declared start commands (generic, future-proof).
   for (const info of infos) {
      for (const rule of info.startCommands || []) {
         if (!rule.names?.map(item => item.toLowerCase()).includes(commandName)) continue
         if (typeof rule.isStart === 'function' && !rule.isStart(rest)) continue
         return guardMessage(info, raw, prefix)
      }
   }
   // 2. Legacy table for built-in session features.
   for (const rule of START_COMMANDS) {
      if (!rule.names.includes(commandName) || !rule.isStart(rest)) continue
      const info = infos.find(item => item.id === rule.id)
      if (!info) continue
      // gas/render saat collecting = konfirmasi sesi yang sama (mis.
      // setelah tap Gas foto 0 lalu foto terkirim), bukan duplikat;
      // saat queued/rendering/inspecting/choosing baru ditahan.
      if (info.state === 'collecting' && rule.confirm?.(rest)) continue
      return guardMessage(info, raw, prefix)
   }
   // 3. Button-started tasks: same feature start/gas within guard window.
   for (const info of infos) {
      const event = info.buttonEvent
      if (!event?.startsTask || !info.taskActive || Date.now() - event.at > BUTTON_TASK_GUARD_MS) continue
      const known = BUTTON_FEATURES.filter(item => item.id === event.featureId)
      const isSameStart = known.some(item =>
         item.names.includes(commandName) && (item.start(rest) || /^(gas)\b/i.test(rest)))
      const isExactRepeat = event.command === commandName &&
         clean(event.rest).toLowerCase() === clean(rest).toLowerCase()
      if (isSameStart || isExactRepeat) return guardMessage(info, raw, prefix)
   }
   return null
}

// Suggestions must not tell the user to cancel a render that is already
// running (it cannot be cancelled); swap those for a status suggestion.
export const fixFeatureSuggestions = (suggestions, infos, prefix = '.') => {
   if (!Array.isArray(suggestions) || !suggestions.length) return suggestions || []
   const rendering = (Array.isArray(infos) ? infos : [])
      .filter(info => info.state === 'rendering' && info.commands?.batal)
   if (!rendering.length) return suggestions
   return suggestions.map(suggestion => {
      const text = String(suggestion)
      for (const info of rendering) {
         const batalCmd = info.commands.batal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
         if (new RegExp(`(^|\\s)${batalCmd}\\b`, 'i').test(text) || /batal/i.test(text) && /render|capcut|amrender|jjam/i.test(text))
            return info.commands.status || `Cek status render`
      }
      return text
   }).filter((item, index, all) => all.indexOf(item) === index)
}
