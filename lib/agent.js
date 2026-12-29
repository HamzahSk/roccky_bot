import { readFile, stat } from 'node:fs/promises'
import { fetchBuffer, publicUrl } from './http.js'
import { CommandIndex } from './plugins.js'
import { reportError, withTimeout } from './runtime.js'

// Agent mode core: an allowlisted tool loop over the AI gateway.
// Native function calling is used when the model emits tool_calls; models
// without tool support fall back to a strict JSON protocol embedded in the
// system prompt ({"tool":"name","arguments":{...}} as the whole reply).
// Tools never include shell/eval/plugin-write/backup/update/restart or any
// secret-bearing setting; run_command dispatches through the real listener
// as the requesting user, so permission/limit/premium gates apply unchanged.

export const AGENT_MAX_STEPS = 6
export const AGENT_SESSION_IDLE_MS = 6 * 3600 * 1000
export const AGENT_SESSION_MAX_MESSAGES = 40
export const AGENT_SESSION_MAX_CHATS = 200

// --- per-chat sessions (side-chat concept) ---
// setting.agentSessions[chat] = { createdAt, updatedAt, summary, messages }
// One persistent conversation per chat, surviving restarts; chats never mix.
// Group messages carry sender attribution inside the stored user content.
const freshSession = now => ({ createdAt: now, updatedAt: now, summary: '', messages: [] })
export const getAgentSession = (setting, chat, now = Date.now()) => {
   if (!setting || typeof setting !== 'object') return freshSession(now)
   if (!setting.agentSessions || typeof setting.agentSessions !== 'object' || Array.isArray(setting.agentSessions))
      setting.agentSessions = {}
   let session = setting.agentSessions[chat]
   if (!session || typeof session !== 'object' || !Array.isArray(session.messages) ||
       now - (Number(session.updatedAt) || 0) > AGENT_SESSION_IDLE_MS) {
      session = freshSession(now)
      setting.agentSessions[chat] = session
   }
   const keys = Object.keys(setting.agentSessions)
   if (keys.length > AGENT_SESSION_MAX_CHATS) {
      keys.sort((a, b) => (setting.agentSessions[a]?.updatedAt || 0) - (setting.agentSessions[b]?.updatedAt || 0))
      for (const key of keys.slice(0, keys.length - AGENT_SESSION_MAX_CHATS))
         if (key !== chat) delete setting.agentSessions[key]
   }
   return session
}
export const resetAgentSession = (setting, chat, now = Date.now()) => {
   if (!setting.agentSessions || typeof setting.agentSessions !== 'object') setting.agentSessions = {}
   setting.agentSessions[chat] = freshSession(now)
   return setting.agentSessions[chat]
}
export const agentSessionHistory = session => [
   ...(session?.summary ? [{ role: 'system', content: `Ringkasan sesi percakapan ini sebelumnya:\n${session.summary}` }] : []),
   ...(Array.isArray(session?.messages) ? session.messages : [])
      .filter(item => item && (item.role === 'user' || item.role === 'assistant') && item.content)
      .map(item => ({ role: item.role, content: String(item.content).slice(0, 2000) }))
]
export const appendAgentSession = (session, userText, answer, toolNames = [], now = Date.now()) => {
   const toolNote = toolNames.length ? `\n[tool dipakai: ${[...new Set(toolNames)].join(', ')}]` : ''
   session.messages.push(
      { role: 'user', content: String(userText).slice(0, 2000), at: now },
      { role: 'assistant', content: (String(answer).slice(0, 2000) + toolNote).slice(0, 2200), at: now })
   session.updatedAt = now
   while (session.messages.length > AGENT_SESSION_MAX_MESSAGES) {
      const dropped = session.messages.splice(0, 2)
      const note = dropped.map(item => `${item.role === 'user' ? 'User' : 'Agent'}: ${String(item.content).replace(/\s+/g, ' ').slice(0, 160)}`).join(' | ')
      session.summary = `${session.summary ? session.summary + '\n' : ''}${note}`.slice(-2000)
   }
   return session
}
export const AGENT_BLOCKED_COMMANDS = new Set([
   'getplugin', 'saveplugin', 'delplugin', 'backup', 'backupsc', 'restore',
   'updatesc', 'restart', 'eval', 'exec', 'setconfig', 'resetconfig',
   'setmodel', 'setendpoint', 'setapitype', 'aisetting', 'agent'
])
const DESTRUCTIVE_COMMANDS = new Set([
   'kick', 'ban', 'unban', 'del', 'delete', 'clear', 'resetlimit',
   'delfile', 'delplugin', 'leave', 'demote', 'close', 'open'
])
const TOOL_TIMEOUT_MS = 120000
const MAX_TOOL_RESULT_CHARS = 4000

// --- AGENT.md rules (cached, mtime reload) ---
const RULES_URL = new URL('../AGENT.md', import.meta.url)
let rulesCache = { mtimeMs: 0, text: '' }
export const loadAgentRules = async ({ force = false } = {}) => {
   try {
      const info = await stat(RULES_URL)
      if (force || info.mtimeMs !== rulesCache.mtimeMs) {
         const text = (await readFile(RULES_URL, 'utf8')).slice(0, 12000)
         rulesCache = { mtimeMs: info.mtimeMs, text }
      }
   } catch (error) {
      reportError('agent rules', error)
      if (!rulesCache.text) rulesCache.text = 'Kamu ROCKYY, agent WhatsApp yang membantu memakai tools yang tersedia dengan aman.'
   }
   return rulesCache.text
}
export const reloadAgentRules = () => loadAgentRules({ force: true })

export const buildAgentSystemPrompt = async setting => {
   const rules = await loadAgentRules()
   const date = new Date().toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta', dateStyle: 'full', timeStyle: 'long' })
   const instruction = typeof setting?.agentInstruction === 'string' && setting.agentInstruction.trim()
      ? `\n\nInstruksi tambahan owner:\n${setting.agentInstruction.trim().slice(0, 2000)}` : ''
   return `${rules}\n\nWaktu: ${date}.${instruction}\n\nBila kamu tidak bisa memakai function calling, panggil tool dengan membalas HANYA JSON persis {"tool":"nama_tool","arguments":{...}} tanpa teks lain. Jawaban akhir ditulis normal (bukan JSON), boleh diakhiri baris SUGGESTIONS: a | b | c.`
}

// --- listener registry (set by socket.js) for run_command dispatch ---
let agentListener = null
export const setAgentListener = listener => { agentListener = listener }

// --- safe calculator (recursive descent, no eval) ---
export const calculate = expression => {
   const src = String(expression || '').replace(/,/g, '.')
   if (!src || src.length > 200 || /[^0-9+\-*/().%\s^]/.test(src)) throw new Error('Ekspresi tidak valid.')
   let pos = 0
   const peek = () => { while (src[pos] === ' ') pos++; return src[pos] }
   const parseExpr = () => {
      let value = parseTerm()
      while (peek() === '+' || peek() === '-') { const op = src[pos++]; const rhs = parseTerm(); value = op === '+' ? value + rhs : value - rhs }
      return value
   }
   const parseTerm = () => {
      let value = parseFactor()
      while (peek() === '*' || peek() === '/' || peek() === '%') {
         const op = src[pos++]; const rhs = parseFactor()
         value = op === '*' ? value * rhs : op === '/' ? value / rhs : value % rhs
      }
      return value
   }
   const parseFactor = () => {
      let value = parseUnary()
      if (peek() === '^') { pos++; value = value ** parseFactor() }
      return value
   }
   const parseUnary = () => {
      if (peek() === '-') { pos++; return -parseUnary() }
      if (peek() === '+') { pos++; return parseUnary() }
      return parseAtom()
   }
   const parseAtom = () => {
      while (peek() === ' ') pos++
      if (peek() === '(') { pos++; const value = parseExpr(); if (peek() !== ')') throw new Error('Kurung tidak seimbang.'); pos++; return value }
      const match = /^\d+(?:\.\d+)?/.exec(src.slice(pos))
      if (!match) throw new Error('Ekspresi tidak valid.')
      pos += match[0].length
      return Number(match[0])
   }
   const result = parseExpr()
   while (peek() === ' ') pos++
   if (pos !== src.length || !Number.isFinite(result)) throw new Error('Ekspresi tidak valid.')
   return result
}

const stripHtml = html => html
   .replace(/<script[\s\S]*?<\/script>/gi, ' ')
   .replace(/<style[\s\S]*?<\/style>/gi, ' ')
   .replace(/<[^>]+>/g, ' ')
   .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
   .replace(/\s+/g, ' ').trim()

// Tool definitions + implementations. ctx: { m, user, db, sock, prefix,
// confirm: async (label) => boolean }
export const createAgentTools = ctx => {
   const audit = []
   const tools = {
      run_command: {
         description: 'Jalankan command bot WhatsApp sebagai pengguna yang meminta (mis. "sticker", "play lagu", "profile"). Balasan command terkirim langsung ke chat. Command berbahaya/owner-rahasia diblokir.',
         parameters: { type: 'object', properties: { command: { type: 'string', description: 'Command tanpa prefix, beserta argumennya' } }, required: ['command'] },
         async run({ command }) {
            const raw = String(command || '').trim().replace(new RegExp(`^\\${ctx.prefix}`), '')
            const name = raw.split(/\s+/)[0]?.toLowerCase()
            if (!name || raw.length > 2000) throw new Error('command tidak valid.')
            if (AGENT_BLOCKED_COMMANDS.has(name))
               throw new Error(`Command "${name}" diblokir untuk agent (keamanan).`)
            const plugin = CommandIndex.get(name)
            if (!plugin) throw new Error(`Command "${name}" tidak dikenal.`)
            const names = [...[].concat(plugin.command || []), ...[].concat(plugin.hidden || [])]
            if (names.some(n => AGENT_BLOCKED_COMMANDS.has(n)))
               throw new Error(`Command "${name}" diblokir untuk agent (keamanan).`)
            if (DESTRUCTIVE_COMMANDS.has(name) && !(await ctx.confirm(`Jalankan command berdampak: ${ctx.prefix}${raw}?`)))
               return 'Pengguna membatalkan aksi berdampak tersebut.'
            if (!agentListener?.message) throw new Error('Listener bot belum siap.')
            const message = {
               key: {
                  remoteJid: ctx.m.chat, fromMe: false,
                  id: `AGT${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
                  ...(ctx.m.chat.endsWith('@g.us') ? { participant: ctx.m.sender } : {})
               },
               pushName: ctx.m.pushName || '',
               message: { conversation: `${ctx.prefix}${raw}` },
               messageTimestamp: Math.floor(Date.now() / 1000)
            }
            const run = () => agentListener.message(message, { receivedAt: Date.now() })
            if (agentListener.queue?.add) await agentListener.queue.add(ctx.m.chat, run)
            else await run()
            return `Command ${ctx.prefix}${raw} dijalankan sebagai pengguna; balasannya terkirim ke chat (izin/limit berlaku seperti biasa).`
         }
      },
      fetch_url: {
         description: 'Baca isi halaman web publik (HTTPS/HTTP publik, dibatasi ukuran) sebagai teks.',
         parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
         async run({ url }) {
            const parsed = publicUrl(String(url || ''), { maxLength: 2048 })
            const { buffer, contentType } = await fetchBuffer(parsed.href, { maxBytes: 512 * 1024 })
            const text = buffer.toString('utf8')
            return (contentType?.includes('html') ? stripHtml(text) : text).slice(0, MAX_TOOL_RESULT_CHARS)
         }
      },
      web_search: {
         description: 'Cari informasi terkini di web (hasil ringkas + tautan).',
         parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
         async run({ query }) {
            const q = String(query || '').trim().slice(0, 200)
            if (!q) throw new Error('query kosong.')
            const { buffer } = await fetchBuffer(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, { maxBytes: 512 * 1024 })
            const html = buffer.toString('utf8')
            const results = [...html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
               .slice(0, 5)
               .map(match => `- ${stripHtml(match[2])}: ${decodeURIComponent(match[1].replace(/^.*?uddg=/, '').split('&')[0])}`)
            return results.length ? results.join('\n') : 'Tidak ada hasil pencarian.'
         }
      },
      get_time: {
         description: 'Waktu sekarang di zona bot.',
         parameters: { type: 'object', properties: {} },
         async run() {
            return new Date().toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta', dateStyle: 'full', timeStyle: 'long' })
         }
      },
      calculator: {
         description: 'Hitung ekspresi matematika (+ - * / % ^ kurung).',
         parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] },
         async run({ expression }) { return String(calculate(expression)) }
      },
      memory_save: {
         description: 'Simpan catatan/ingatan untuk pengguna ini.',
         parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
         async run({ text }) {
            const note = String(text || '').trim().slice(0, 500)
            if (!note) throw new Error('catatan kosong.')
            ctx.user.agentMemory = [...(Array.isArray(ctx.user.agentMemory) ? ctx.user.agentMemory : []), { text: note, at: Date.now() }].slice(-50)
            ctx.db?.requestWrite?.()
            return `Tersimpan: ${note}`
         }
      },
      memory_list: {
         description: 'Lihat catatan/ingatan pengguna ini.',
         parameters: { type: 'object', properties: {} },
         async run() {
            const notes = Array.isArray(ctx.user.agentMemory) ? ctx.user.agentMemory : []
            return notes.length ? notes.map((n, i) => `${i + 1}. ${n.text}`).join('\n') : 'Belum ada catatan.'
         }
      },
      memory_delete: {
         description: 'Hapus catatan pengguna berdasarkan nomor urut (dari memory_list).',
         parameters: { type: 'object', properties: { index: { type: 'integer' } }, required: ['index'] },
         async run({ index }) {
            const notes = Array.isArray(ctx.user.agentMemory) ? ctx.user.agentMemory : []
            const i = Number(index) - 1
            if (!notes[i]) throw new Error('Nomor catatan tidak ada.')
            if (!(await ctx.confirm(`Hapus catatan: "${notes[i].text}"?`))) return 'Pengguna membatalkan penghapusan.'
            const [removed] = notes.splice(i, 1)
            ctx.user.agentMemory = notes
            ctx.db?.requestWrite?.()
            return `Terhapus: ${removed.text}`
         }
      },
      reminder_set: {
         description: 'Buat pengingat untuk pengguna ini setelah sekian menit.',
         parameters: { type: 'object', properties: { text: { type: 'string' }, minutes: { type: 'number' } }, required: ['text', 'minutes'] },
         async run({ text, minutes }) {
            const note = String(text || '').trim().slice(0, 300)
            const mins = Number(minutes)
            if (!note || !Number.isFinite(mins) || mins < 1 || mins > 10080) throw new Error('Pengingat: teks + 1..10080 menit.')
            const at = Date.now() + mins * 60000
            ctx.user.agentReminders = [...(Array.isArray(ctx.user.agentReminders) ? ctx.user.agentReminders : []), { text: note, at, chat: ctx.m.chat }].slice(-20)
            ctx.db?.requestWrite?.()
            ctx.scheduleReminder?.({ text: note, at, chat: ctx.m.chat })
            return `Pengingat dibuat: "${note}" pada ${new Date(at).toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta' })}.`
         }
      }
   }
   const definitions = Object.entries(tools).map(([name, tool]) => ({
      type: 'function',
      function: { name, description: tool.description, parameters: tool.parameters }
   }))
   const execute = async (name, args) => {
      const tool = tools[name]
      if (!tool) return `Tool "${name}" tidak dikenal/diblokir.`
      const started = Date.now()
      try {
         const result = await withTimeout(() => tool.run(args || {}), TOOL_TIMEOUT_MS, `agent tool ${name}`)
         audit.push({ tool: name, ok: true, ms: Date.now() - started })
         return String(result ?? '').slice(0, MAX_TOOL_RESULT_CHARS)
      } catch (error) {
         audit.push({ tool: name, ok: false, ms: Date.now() - started })
         return `Tool ${name} gagal: ${String(error?.message || error).slice(0, 300)}`
      }
   }
   return { definitions, execute, audit, names: Object.keys(tools) }
}

// Throttled, coalescing progress editor: realtime thinking deltas arrive
// far faster than WhatsApp message edits should be sent. edit(text) is
// called at most once per intervalMs, always with the latest text.
export const createThrottledEditor = (edit, intervalMs = 1200, now = Date.now) => {
   let lastAt = 0
   let pending = null
   let timer = null
   let shown = ''
   const flush = async () => {
      if (pending == null || pending === shown) { pending = null; return }
      const text = pending
      pending = null
      shown = text
      lastAt = now()
      await edit(text)
   }
   return {
      push(text) {
         pending = text
         const wait = intervalMs - (now() - lastAt)
         if (wait <= 0) return flush()
         if (!timer) {
            timer = setTimeout(() => { timer = null; flush() }, wait)
            timer.unref?.()
         }
         return Promise.resolve()
      },
      async show(text) { // immediate, cancels pending (tool status / final)
         if (timer) clearTimeout(timer)
         timer = null
         pending = text
         await flush()
      },
      stop() {
         if (timer) clearTimeout(timer)
         timer = null
         pending = null
      }
   }
}

export const parseJsonToolCall = text => {
   const trimmed = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
   if (!trimmed.startsWith('{')) return null
   try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed?.tool === 'string' && parsed.arguments && typeof parsed.arguments === 'object')
         return { id: `json_${Date.now()}`, name: parsed.tool, arguments: JSON.stringify(parsed.arguments) }
   } catch { /* bukan JSON tool call */ }
   return null
}

export const parseSuggestions = text => {
   const lines = String(text || '').split('\n')
   const index = lines.findIndex(line => /^SUGGESTIONS:/i.test(line.trim()))
   if (index < 0) return { answer: String(text || '').trim(), suggestions: [] }
   const suggestions = lines[index].replace(/^SUGGESTIONS:/i, '').split('|')
      .map(item => item.trim().slice(0, 120)).filter(Boolean).slice(0, 3)
   lines.splice(index, 1)
   return { answer: lines.join('\n').trim(), suggestions }
}

// Agent loop. ask(messages, definitions, { onThinking, signal }) ->
// { text, thinking, toolCalls } (gateway or mock). onThinking receives the
// provider's realtime reasoning deltas (cumulative) when streaming.
export const runAgentLoop = async ({ ask, system, history = [], userText, tools, onProgress, onThinking, signal, isCancelled, maxSteps = AGENT_MAX_STEPS }) => {
   const messages = [
      { role: 'system', content: system },
      ...history,
      { role: 'user', content: userText }
   ]
   for (let step = 0; step <= maxSteps; step++) {
      if (isCancelled?.()) return { cancelled: true, answer: '', suggestions: [], steps: step }
      const reply = await ask(messages, tools.definitions, { onThinking, signal })
      let calls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : []
      if (!calls.length && reply?.text) {
         const jsonCall = parseJsonToolCall(reply.text)
         if (jsonCall) calls = [jsonCall]
      }
      if (!calls.length || step === maxSteps) {
         const { answer, suggestions } = parseSuggestions(reply?.text || '')
         return { answer: answer || 'Maaf, aku tidak mendapat jawaban.', suggestions, steps: step }
      }
      messages.push({
         role: 'assistant', content: reply.text || '',
         tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {}) } }))
      })
      for (const call of calls.slice(0, 4)) {
         if (isCancelled?.()) return { cancelled: true, answer: '', suggestions: [], steps: step }
         let args = {}
         try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : (call.arguments || {}) } catch { args = {} }
         await onProgress?.(`🛠️ Memakai tool *${call.name}*… (langkah ${step + 1}/${maxSteps})`)
         const result = await tools.execute(call.name, args)
         messages.push({ role: 'tool', tool_call_id: call.id, content: result })
      }
   }
}
