import { readFile, stat, readdir, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { fetchBuffer, publicUrl } from './http.js'
import { CommandIndex, loadModule } from './plugins.js'
import { reportError, withTimeout } from './runtime.js'
import { fixFeatureSuggestions, guardDuplicateFeatureCommand } from './feature-sessions.js'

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
   // .chatgpt di dalam agent = dobel backend/sesi akun yang sama.
   'chatgpt', 'gpt',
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
   const prefix = Array.isArray(setting?.prefixes) && setting.prefixes.length ? setting.prefixes[0] : '.'
   return `${rules}\n\nWaktu: ${date}. Prefix bot pengguna ini adalah "${prefix}": semua contoh command dan suggestions wajib memakai prefix itu (bukan titik bila prefixnya bukan titik).${instruction}\n\nBila kamu tidak bisa memakai function calling, panggil tool dengan membalas HANYA JSON persis {"tool":"nama_tool","arguments":{...}} tanpa teks lain. Jawaban akhir ditulis normal (bukan JSON), boleh diakhiri baris SUGGESTIONS: a | b | c.`
}

// --- listener registry (set by socket.js) for run_command dispatch ---
let agentListener = null
export const setAgentListener = listener => { agentListener = listener }

// Synthetic run_command messages are INTERNAL, not new user messages.
// They carry this non-enumerable flag so the listener force-dispatches the
// command (even if the configured prefix differs) and never lets it fall
// into passive handlers — live bug: ".capcut cari …" dispatched by the
// agent re-entered the passive agent handler, which replied "agent masih
// mengerjakan pesan sebelumnya" and the search result never reached the
// model. Symbol.for so listener/agent-plugin agree without import cycles.
export const AGENT_INTERNAL_COMMAND = Symbol.for('roccky.agent.internalCommand')

// Summarize one message a command sent, for the tool result. Interactive
// list/button content must reach the model (row titles + ids), not just
// "text/interactive" — otherwise the agent cannot present the choices a
// search command just showed the user.
export const summarizeSentMessage = (method, content) => {
   if (typeof content === 'string')
      return `text: ${content.replace(/\s+/g, ' ').slice(0, 500)}`
   if (!content || typeof content !== 'object') return method
   const kind = content.video ? 'video' : content.image ? 'image' : content.audio ? 'audio'
      : content.document ? 'document' : content.sticker ? 'sticker'
      : Array.isArray(content.sections) ? 'list'
      : Array.isArray(content.buttons) ? 'button' : 'text/interactive'
   const clean = value => String(value || '').replace(/\s+/g, ' ').trim()
   const parts = []
   const headline = clean(content.title || content.caption || content.text)
   if (headline) parts.push(headline.slice(0, 300))
   if (content.caption && content.text && clean(content.text) !== clean(content.caption))
      parts.push(clean(content.text).slice(0, 300))
   for (const section of Array.isArray(content.sections) ? content.sections : []) {
      if (section?.title) parts.push(`[${clean(section.title).slice(0, 60)}]`)
      for (const row of Array.isArray(section?.rows) ? section.rows.slice(0, 10) : []) {
         const desc = clean(row?.description)
         parts.push(`- ${clean(row?.title).slice(0, 80)}${desc ? ` (${desc.slice(0, 100)})` : ''}${row?.id ? ` [id: ${clean(row.id).slice(0, 120)}]` : ''}`)
      }
   }
   for (const button of Array.isArray(content.buttons) ? content.buttons.slice(0, 10) : [])
      parts.push(`- tombol: ${clean(button?.text).slice(0, 80)}${button?.id ? ` [id: ${clean(button.id).slice(0, 120)}]` : ''}`)
   // fallbackText only when there is no structured content to report;
   // with rows/buttons it just duplicates them and crowds the result.
   if (!content.sections && !content.buttons && content.fallbackText &&
       clean(content.fallbackText) !== headline)
      parts.push(clean(content.fallbackText).slice(0, 800))
   return `${kind}${parts.length ? `: ${parts.join('\n')}` : ''}`.slice(0, 1800)
}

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


// --- read-only feature/code inspection + owner create_feature ---
const REPO_ROOT = resolve(new URL('..', import.meta.url).pathname)
const CODE_DIRS = ['plugins', 'lib', 'docs']
const CODE_FILES = ['AGENT.md', 'README.md', 'ARCHITECTURE.md']
const PLUGIN_CATEGORIES = ['admin-tools','ai','download','explore','group','maker','other','owner','partner','tools','user-info']
const SECRET_PATH = /(^|\/)(\.env[^/]*|config\.js|.*(secret|credential|token|cookie|session).*)$/i
const redactCode = text => String(text).split('\n').map(line =>
   /(api[_-]?key|token|password|secret|cookie|authorization)\s*[:=]/i.test(line) && /['"`][^'"`]{8,}['"`]/.test(line)
      ? line.replace(/(['"`])[^'"`]+\1/g, '$1<redacted>$1') : line).join('\n')
export const resolveCodePath = input => {
   const raw = String(input || '').trim().replace(/\\/g, '/')
   if (!raw || raw.includes('\0')) throw new Error('path kosong.')
   const abs = resolve(REPO_ROOT, raw)
   const rel = relative(REPO_ROOT, abs)
   if (!rel || rel.startsWith('..' + sep) || rel === '..') throw new Error('path di luar repo ditolak.')
   const relPosix = rel.split(sep).join('/')
   if (SECRET_PATH.test(relPosix) || relPosix.includes('/storage/') || relPosix.startsWith('storage/') || relPosix.startsWith('temp/'))
      throw new Error('file rahasia/data tidak boleh dibaca agent.')
   if (!CODE_DIRS.some(d => relPosix === d || relPosix.startsWith(d + '/')) && !CODE_FILES.includes(relPosix))
      throw new Error('hanya plugins/, lib/, docs/, AGENT.md, README.md, ARCHITECTURE.md yang boleh dibaca.')
   return { abs, rel: relPosix }
}
const walkCode = async (dir, out = []) => {
   if (out.length >= 600) return out
   let entries = []
   try { entries = await readdir(dir, { withFileTypes: true }) } catch { return out }
   for (const e of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
      const file = join(dir, e.name)
      if (e.isDirectory()) await walkCode(file, out)
      else if (/\.(js|md)$/.test(e.name)) out.push(file)
      if (out.length >= 600) break
   }
   return out
}
const execFileAsync = promisify(execFile)
export const validateFeatureCode = async code => {
   const src = String(code || '')
   if (src.length < 40 || src.length > 30000) throw new Error('kode fitur 40..30000 karakter.')
   if (!/export\s+default\s*(\{|\[)/.test(src)) throw new Error('plugin wajib export default object/array.')
   if (!/command\s*:/.test(src) || !/category\s*:/.test(src) || !/run\s*\(|run\s*:/.test(src))
      throw new Error('kontrak plugin: wajib command, category, dan run(m, context).')
   const tmp = join(tmpdir(), `roccky-feature-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`)
   await writeFile(tmp, src)
   try {
      const node = existsSync('/usr/bin/node') ? '/usr/bin/node' : 'node'
      await execFileAsync(node, ['--check', tmp], { timeout: 10000 })
   } catch (e) {
      if (e.code === 'ENOENT') return // no node binary: contract checks above still applied
      throw new Error(`sintaks plugin tidak valid: ${String(e.stderr || e.message).slice(0, 300)}`)
   } finally { await import('node:fs/promises').then(fs => fs.unlink(tmp).catch(() => {})) }
}


// --- quoted / direct media context + vision ---
// The agent must SEE what the user quoted or sent: type, caption/text,
// sender, downloadability, and (for image/sticker) the pixels themselves
// via the gateway's multimodal input. Session storage keeps only the text
// summary below, never base64 media.
const MEDIA_LABELS = {
   stickerMessage: 'stiker', imageMessage: 'gambar', videoMessage: 'video',
   audioMessage: 'audio/voice note', documentMessage: 'dokumen',
   conversation: 'teks', extendedTextMessage: 'teks',
   contactMessage: 'kontak', locationMessage: 'lokasi', pollCreationMessage: 'polling'
}
// Deterministic action hints by media type, using real registry commands.
// Vision is only for SEEING content; converting/processing quoted media
// never needs vision — a non-vision model must still act via tools based
// on the media type + the user's request.
export const MEDIA_ACTION_HINTS = {
   stickerMessage: 'stiker->gambar run_command "toimage" (alias "toimg"), stiker animasi->video "tovideo", ganti watermark stiker "swm <pack>|<publisher>"',
   imageMessage: 'gambar->stiker run_command "sticker", baca teks "ocr", baca QR "qr2text", hapus background "removebg", perjelas "hd", edit gambar "imgedit <instruksi>"',
   videoMessage: 'video->audio run_command "toaudio" (alias "tomp3"), video->voice note "tovn", video->stiker "sticker"',
   audioMessage: 'audio->voice note run_command "tovn", audio->mp3/audio "toaudio" (alias "tomp3"), audio->stiker suara "audiosticker", efek suara mis. "bass"/"nightcore"',
   documentMessage: 'dokumen->tautan unduhan run_command "tourl"'
}
export const NON_VISION_ACTION_NOTE = 'kamu tidak bisa melihat isi media ini, tapi media tetap bisa diproses tools/run_command berdasarkan tipe media + permintaan pengguna (vision hanya untuk melihat isi, bukan untuk convert); jangan bilang tidak bisa convert/proses — jalankan command bot yang sesuai petunjuk aksi'
const maskSender = jid => {
   const digits = String(jid || '').split('@')[0].replace(/\D/g, '')
   return digits.length > 4 ? `…${digits.slice(-4)}` : 'pengguna'
}
export const describeAgentMedia = (source, { quoted = false } = {}) => {
   if (!source || typeof source !== 'object') return null
   const type = source.type || ''
   const msg = source.msg && typeof source.msg === 'object' ? source.msg : source
   const kind = MEDIA_LABELS[type] || (type ? type.replace(/Message$/, '') : 'pesan')
   const caption = String(msg.caption || '').trim()
   const text = String(source.body || source.text || msg.text || '').trim()
   const info = {
      quoted, type, kind,
      mimetype: msg.mimetype || '',
      caption: caption.slice(0, 500),
      text: (caption && text === caption ? '' : text).slice(0, 2000),
      fileName: msg.fileName || '',
      seconds: Number(msg.seconds) || 0,
      width: Number(msg.width) || 0,
      height: Number(msg.height) || 0,
      downloadable: typeof source.download === 'function',
      actionHint: MEDIA_ACTION_HINTS[type] || '',
      sender: source.fromMe ? 'bot' : (source.pushName || maskSender(source.sender)),
      isVision: type === 'imageMessage' || type === 'stickerMessage'
   }
   const bits = [`${quoted ? 'Pesan dikutip' : 'Media dikirim langsung'}: ${kind}`]
   if (info.mimetype) bits.push(info.mimetype)
   if (info.width && info.height) bits.push(`${info.width}x${info.height}`)
   if (info.seconds) bits.push(`${info.seconds} detik`)
   if (info.fileName) bits.push(`file ${info.fileName}`)
   bits.push(`dari ${info.sender}`)
   bits.push(info.downloadable ? 'media bisa diunduh/dipakai command bot' : 'media tidak bisa diunduh')
   if (info.caption) bits.push(`caption: "${info.caption}"`)
   if (info.text && info.kind === 'teks') bits.push(`isi: "${info.text}"`)
   else if (info.text && info.text !== info.caption) bits.push(`teks: "${info.text.slice(0, 500)}"`)
   if (info.downloadable && info.actionHint)
      bits.push(`Petunjuk aksi tools (tanpa vision): ${info.actionHint}. Media ini tetap bisa diproses run_command berdasarkan tipe + permintaan pengguna; vision hanya untuk melihat isi, bukan syarat convert`)
   info.summary = bits.join(' · ')
   return info
}
export const buildAgentMediaContext = m => {
   const quoted = m?.quoted ? describeAgentMedia(m.quoted, { quoted: true }) : null
   const directType = m?.type || ''
   const direct = MEDIA_LABELS[directType] && directType !== 'conversation' && directType !== 'extendedTextMessage'
      ? describeAgentMedia(m) : null
   const lines = [quoted?.summary, direct?.summary].filter(Boolean)
   return { quoted, direct, summary: lines.join('\n') }
}
const VISION_MAX_BYTES = 8 * 1024 * 1024
const VISION_MAX_DIMENSION = 1024
let sharpModule
const convertVisionImage = async (buffer, { sticker }) => {
   sharpModule ||= import('sharp').then(mod => mod.default || mod)
   const sharp = await sharpModule
   const pipeline = sharp(buffer, { limitInputPixels: 50_000_000, pages: 1 }).rotate()
      .resize({ width: VISION_MAX_DIMENSION, height: VISION_MAX_DIMENSION, fit: 'inside', withoutEnlargement: true })
   // Sticker/webp -> PNG (providers rarely accept webp); photos -> JPEG.
   return sticker
      ? { buffer: await pipeline.png().toBuffer(), mime: 'image/png' }
      : { buffer: await pipeline.jpeg({ quality: 85 }).toBuffer(), mime: 'image/jpeg' }
}
// Download image/sticker (quoted and/or direct, max 2) and prepare data
// URIs for the gateway. Best-effort: any failure becomes an honest note,
// the agent still runs on text context.
export const prepareAgentVision = async (m, { convert = convertVisionImage } = {}) => {
   const sources = []
   if (m?.quoted && (m.quoted.type === 'imageMessage' || m.quoted.type === 'stickerMessage'))
      sources.push({ source: m.quoted, label: 'dikutip' })
   if (m?.type === 'imageMessage' || m?.type === 'stickerMessage')
      sources.push({ source: m, label: 'dikirim langsung' })
   const images = [], notes = []
   for (const { source, label } of sources.slice(0, 2)) {
      const kind = source.type === 'stickerMessage' ? 'stiker' : 'gambar'
      try {
         if (typeof source.download !== 'function') throw new Error('media tidak bisa diunduh')
         const declared = Number(source.msg?.fileLength || source.fileLength) || 0
         if (declared > VISION_MAX_BYTES) throw new Error(`ukuran ${Math.round(declared / 1048576)}MB melebihi batas vision 8MB`)
         const buffer = await source.download()
         if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('unduhan media kosong')
         if (buffer.length > VISION_MAX_BYTES) throw new Error('media melebihi batas vision 8MB')
         let out
         try {
            out = await convert(buffer, { sticker: kind === 'stiker', mimetype: source.msg?.mimetype || source.mimetype || '' })
         } catch (error) {
            const mime = source.msg?.mimetype || source.mimetype || ''
            if (/^image\/(jpeg|png)$/.test(mime) && buffer.length <= 2 * 1024 * 1024)
               out = { buffer, mime }
            else throw error
         }
         if (!Buffer.isBuffer(out?.buffer) || !out.buffer.length) throw new Error('konversi gambar kosong')
         images.push({
            label, kind, mime: out.mime, bytes: out.buffer.length,
            dataUri: `data:${out.mime};base64,${out.buffer.toString('base64')}`
         })
      } catch (error) {
         notes.push(`Vision ${kind} ${label} gagal (${String(error?.message || error).slice(0, 120)}); jangan mengarang isi ${kind} itu, tapi ${NON_VISION_ACTION_NOTE}.`)
      }
   }
   return { images, notes }
}
export const agentUserContent = (text, images = []) => images.length
   ? [{ type: 'text', text }, ...images.map(img => ({ type: 'image_url', image_url: { url: img.dataUri } }))]
   : text

// Tool definitions + implementations. ctx: { m, user, db, sock, prefix,
// confirm: async (label) => boolean }
export const createAgentTools = ctx => {
   const audit = []
   const tools = {
      run_command: {
         description: 'Jalankan command bot WhatsApp sebagai pengguna yang meminta (mis. "toimage" untuk stiker dikutip jadi gambar, "sticker", "profile"). Media dikutip/dikirim otomatis diwarisi. Bila sesi fitur itu sudah aktif (render/learn/form), command memulai sesi duplikat TIDAK dijalankan dan hasilnya berisi status nyata + arahan status/gas/batal — ikuti itu, jangan menyuruh batal render yang sedang berjalan. Command berbahaya/owner-rahasia diblokir.',
         parameters: { type: 'object', properties: { command: { type: 'string', description: 'Command tanpa prefix, beserta argumennya' } }, required: ['command'] },
         async run({ command }) {
            const knownPrefixes = [...new Set([ctx.prefix, ...(Array.isArray(ctx.prefixes) ? ctx.prefixes : []), '.'].filter(Boolean))]
            let raw = String(command || '').trim()
            for (const known of knownPrefixes.sort((a, b) => b.length - a.length)) {
               if (!raw.startsWith(known) || raw.length <= known.length) continue
               const stripped = raw.slice(known.length).trim()
               // Prefix huruf (mis. "R") ambigu dengan nama command yang
               // diawali huruf itu ("removebg"): hanya potong bila sisanya
               // command dikenal, mis. "Rcapcut status" -> "capcut status".
               const head = stripped.split(/\s+/)[0]?.toLowerCase()
               if (CommandIndex.has(head) || AGENT_BLOCKED_COMMANDS.has(head)) { raw = stripped; break }
            }
            const name = raw.split(/\s+/)[0]?.toLowerCase()
            if (!name || raw.length > 2000) throw new Error('command tidak valid.')
            if (AGENT_BLOCKED_COMMANDS.has(name))
               throw new Error(`Command "${name}" diblokir untuk agent (keamanan).`)
            const plugin = CommandIndex.get(name)
            if (!plugin) throw new Error(`Command "${name}" tidak dikenal.`)
            const names = [...[].concat(plugin.command || []), ...[].concat(plugin.hidden || [])]
            if (names.some(n => AGENT_BLOCKED_COMMANDS.has(n)))
               throw new Error(`Command "${name}" diblokir untuk agent (keamanan).`)
            // Sinkron sesi fitur: jangan mulai sesi/render/search duplikat
            // untuk fitur yang sesinya aktif (live bug: render kedua saat
            // rendering -> fitur asli menolak -> agent menyuruh batal).
            // Model menerima status nyata + arahan status/gas/batal.
            const featureSessions = typeof ctx.featureSessions === 'function'
               ? ctx.featureSessions() : (ctx.featureSessions || [])
            const duplicate = guardDuplicateFeatureCommand(featureSessions, raw, ctx.prefix)
            if (duplicate) return duplicate
            if (DESTRUCTIVE_COMMANDS.has(name) && !(await ctx.confirm(`Jalankan command berdampak: ${ctx.prefix}${raw}?`)))
               return 'Pengguna membatalkan aksi berdampak tersebut.'
            if (!agentListener?.message) throw new Error('Listener bot belum siap.')
            const limitBefore = Number(ctx.user?.limit)
            const sent = []
            const sock = ctx.sock
            const wrapped = []
            if (sock) for (const method of ['sendMessage','sendButton','sendList','sendCard','sendCarousel','sendText','sendInteractiveMessage']) {
               if (typeof sock[method] !== 'function') continue
               const original = sock[method]
               wrapped.push([method, original])
               sock[method] = async (jid, content, ...rest) => {
                  const result = await original.call(sock, jid, content, ...rest)
                  if (jid === ctx.m.chat) sent.push(summarizeSentMessage(method, content))
                  return result
               }
            }
            // Inherit the user's quoted media (or media sent directly with
            // the request) so media commands work: "ubah stiker ini ke
            // image" -> run_command toimage sees the quoted sticker exactly
            // like a manual quoted command, limit charged to the user.
            const quotedSource = ctx.m.quoted?.type
               ? { type: ctx.m.quoted.type, body: ctx.m.quoted, id: ctx.m.quoted.id, sender: ctx.m.quoted.sender, chat: ctx.m.quoted.chat }
               : (ctx.m.type && ctx.m.msg?.directPath
                  ? { type: ctx.m.type, body: ctx.m.msg, id: ctx.m.id, sender: ctx.m.sender, chat: ctx.m.chat }
                  : null)
            const inherited = quotedSource ? describeAgentMedia(
               quotedSource.body === ctx.m.msg ? ctx.m : ctx.m.quoted, { quoted: true }) : null
            const message = {
               key: {
                  remoteJid: ctx.m.chat, fromMe: false,
                  id: `AGT${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
                  ...(ctx.m.chat.endsWith('@g.us') ? { participant: ctx.m.sender } : {})
               },
               pushName: ctx.m.pushName || '',
               message: quotedSource
                  ? { extendedTextMessage: {
                       text: `${ctx.prefix}${raw}`,
                       contextInfo: {
                          stanzaId: quotedSource.id,
                          participant: quotedSource.sender,
                          remoteJid: quotedSource.chat || ctx.m.chat,
                          quotedMessage: { [quotedSource.type]: quotedSource.body }
                       }
                    } }
                  : { conversation: `${ctx.prefix}${raw}` },
               messageTimestamp: Math.floor(Date.now() / 1000)
            }
            // Internal dispatch marker: non-enumerable so it never leaks
            // into persisted message records or wire payloads.
            Object.defineProperty(message, AGENT_INTERNAL_COMMAND, { value: true })
            try {
               // Dispatch DIRECTLY, never via agentListener.queue: the agent
               // itself already runs inside that per-chat queue, so queueing
               // the command for the same chat self-deadlocks until timeout
               // (live bug: thinking stalled, model retried to step 6).
               // Direct dispatch still goes through the real listener, so
               // permission/premium/limit/refund apply exactly as manual.
               await agentListener.message(message, { receivedAt: Date.now() })
            } finally {
               for (const [method, original] of wrapped) sock[method] = original
            }
            const limitAfter = Number(ctx.user?.limit)
            const limitNote = Number.isFinite(limitBefore) && Number.isFinite(limitAfter)
               ? ` Limit pengguna: ${limitBefore} -> ${limitAfter}${limitAfter < limitBefore ? ` (terpotong ${limitBefore - limitAfter})` : ' (tidak terpotong/refund/gratis)'}.` : ''
            const sentNote = sent.length
               ? ` Terkirim ke chat (${sent.length}):\n${sent.slice(0, 5).join('\n---\n')}\nIni BUKTI command berhasil mengirim hasil (termasuk isi list/tombol interaktif di atas — sajikan pilihan itu ke pengguna, id baris/tombol bisa dijalankan lagi lewat run_command); jangan bilang fitur belum tersedia/gagal/masih menunggu proses.`
               : ' Tidak ada pesan/media terkirim dari command ini (mungkin ditolak izin/limit/format; cek balasan di chat).'
            return `Command ${ctx.prefix}${raw} dijalankan sebagai pengguna lewat listener asli.${inherited ? ` Media warisan: ${inherited.summary}.` : ''}${limitNote}${sentNote}`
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
      ,
      list_features: {
         description: 'Daftar fitur/command bot dari registry asli (per kategori). Untuk menjawab fitur apa saja / cara pakai.',
         parameters: { type: 'object', properties: { category: { type: 'string', description: 'Filter kategori (opsional)' } } },
         async run({ category } = {}) {
            const byCat = new Map()
            for (const [name, plugin] of CommandIndex) {
               const cat = plugin.category || 'lainnya'
               if (category && cat !== category) continue
               if (!byCat.has(cat)) byCat.set(cat, new Set())
               byCat.get(cat).add(name)
            }
            if (!byCat.size) return 'Tidak ada fitur pada kategori itu.'
            return [...byCat.entries()].sort().map(([cat, names]) =>
               `*${cat}* (${names.size}): ${[...names].sort().slice(0, 60).map(n => ctx.prefix + n).join(' ')}`).join('\n').slice(0, MAX_TOOL_RESULT_CHARS)
         }
      },
      search_code: {
         description: 'Cari teks di kode fitur bot (plugins/lib/docs, read-only, rahasia diblokir). Untuk menjelaskan fitur dari kode aslinya.',
         parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
         async run({ query }) {
            const q = String(query || '').trim().slice(0, 120)
            if (q.length < 2) throw new Error('query minimal 2 karakter.')
            const hits = []
            for (const dir of CODE_DIRS) for (const file of await walkCode(join(REPO_ROOT, dir))) {
               const rel = relative(REPO_ROOT, file).split(sep).join('/')
               if (SECRET_PATH.test(rel)) continue
               let text = ''
               try { if ((await stat(file)).size > 512 * 1024) continue; text = await readFile(file, 'utf8') } catch { continue }
               text.split('\n').forEach((line, i) => {
                  if (hits.length < 30 && line.toLowerCase().includes(q.toLowerCase()))
                     hits.push(`${rel}:${i + 1}: ${redactCode(line.trim()).slice(0, 180)}`)
               })
               if (hits.length >= 30) break
            }
            return hits.length ? hits.join('\n').slice(0, MAX_TOOL_RESULT_CHARS) : `Tidak ditemukan "${q}" di kode fitur.`
         }
      },
      read_feature_code: {
         description: 'Baca kode satu fitur: beri nama command (mis. "tiktok") atau path plugins/.../x.js (read-only, dipotong, rahasia diblokir).',
         parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
         async run({ target }) {
            let rel
            const name = String(target || '').trim().toLowerCase().replace(new RegExp(`^\\${ctx.prefix}`), '')
            if (!name.includes('/') && CommandIndex.has(name)) {
               // find file by searching plugins for the command declaration
               let found = null
               for (const file of await walkCode(join(REPO_ROOT, 'plugins'))) {
                  const text = await readFile(file, 'utf8').catch(() => '')
                  if (new RegExp(`command\\s*:\\s*(\\[[^\\]]*['"]${name}['"]|['"]${name}['"])`).test(text)) { found = file; break }
               }
               if (!found) return `Command ${ctx.prefix}${name} terdaftar (kategori ${CommandIndex.get(name).category || '-'}) tapi file-nya tidak ditemukan untuk dibaca.`
               rel = relative(REPO_ROOT, found).split(sep).join('/')
            } else rel = resolveCodePath(target).rel
            const { abs } = resolveCodePath(rel)
            const info = await stat(abs)
            if (!info.isFile()) throw new Error('path bukan file.')
            const text = redactCode(await readFile(abs, 'utf8'))
            return `File: ${rel} (${info.size} byte)\n${text.slice(0, MAX_TOOL_RESULT_CHARS - 100)}${text.length > MAX_TOOL_RESULT_CHARS - 100 ? '\n…(dipotong)' : ''}`
         }
      },
      create_feature: {
         description: 'KHUSUS OWNER: buat plugin fitur baru di plugins/<kategori>/<file>.js setelah konfirmasi tombol owner. Kode wajib kontrak plugin (export default {command, category, run}).',
         parameters: { type: 'object', properties: {
            category: { type: 'string' }, filename: { type: 'string' }, code: { type: 'string' },
            summary: { type: 'string' }, overwrite: { type: 'boolean' }
         }, required: ['category', 'filename', 'code'] },
         async run({ category, filename, code, summary, overwrite }) {
            if (!ctx.isOwner) return 'Tool create_feature khusus owner; pengguna ini bukan owner, fitur tidak dibuat.'
            const cat = String(category || '').trim().toLowerCase()
            if (!PLUGIN_CATEGORIES.includes(cat)) throw new Error(`kategori harus salah satu: ${PLUGIN_CATEGORIES.join(', ')}`)
            const file = String(filename || '').trim().toLowerCase()
            if (!/^[a-z0-9][a-z0-9-]*\.js$/.test(file)) throw new Error('filename wajib kebab-case .js, mis. halo-dunia.js')
            await validateFeatureCode(code)
            const cmdMatch = /command\s*:\s*(?:\[\s*)?['"]([a-z0-9_-]+)['"]/i.exec(String(code))
            const cmdName = cmdMatch?.[1]?.toLowerCase()
            const target = join(REPO_ROOT, 'plugins', cat, file)
            const exists = existsSync(target)
            if (exists && overwrite !== true)
               return `File plugins/${cat}/${file} sudah ada; tidak ditimpa. Minta owner konfirmasi overwrite eksplisit bila memang mau mengganti.`
            if (cmdName && CommandIndex.has(cmdName) && !exists)
               return `Command ${ctx.prefix}${cmdName} sudah dipakai fitur lain; pilih nama command lain.`
            const label = `Buat fitur baru?\nFile: plugins/${cat}/${file}${exists ? ' (MENIMPA file lama)' : ''}\nCommand: ${cmdName ? ctx.prefix + cmdName : '-'}\nRingkasan: ${String(summary || '-').slice(0, 300)}\nKode ${String(code).length} karakter, sintaks + kontrak plugin valid.`
            if (!(await ctx.confirm(label))) return 'Owner membatalkan pembuatan fitur.'
            await mkdir(join(REPO_ROOT, 'plugins', cat), { recursive: true })
            await writeFile(target, String(code).endsWith('\n') ? String(code) : String(code) + '\n', { flag: exists ? 'w' : 'wx' })
            const loaded = await loadModule(target, true).catch(() => false)
            return loaded
               ? `Fitur dibuat + hot-reload aktif: plugins/${cat}/${file}${cmdName ? `, command ${ctx.prefix}${cmdName} siap dicoba` : ''}.`
               : `Fitur tersimpan di plugins/${cat}/${file} tapi hot-reload gagal; restart bot untuk mengaktifkannya (cek log plugin).`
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
   return { definitions, execute, audit, names: Object.keys(tools), prefix: ctx.prefix, featureSessions: ctx.featureSessions }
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
      push(text, { immediate = false } = {}) {
         pending = text
         if (immediate) { if (timer) clearTimeout(timer); timer = null; return flush() }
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

// Klasifikasi awal teks stream: 'tool' = JSON tool internal (persis,
// fenced, atau tertanam setelah intro singkat) yang TIDAK boleh tampil ke
// pengguna; 'maybe' = awalan ambigu yang masih bisa jadi JSON tool
// (mis. '{"tool":".' terpotong) sehingga stream ditahan dulu; 'text' =
// jawaban manusia biasa. Live 2026-12-30: stream ChatGPT berhenti di
// '{"tool":".' dan potongan itu terkirim sebagai jawaban akhir.
export const classifyToolJsonPrefix = text => {
   const raw = String(text || '')
   const trimmed = raw.trim()
   if (!trimmed) return 'maybe'
   const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '')
   if (unfenced !== trimmed && !unfenced) return 'maybe' // baru pagar ```json
   if (/\{\s*"tool"\s*:/.test(unfenced)) return 'tool'
   if (unfenced.startsWith('{')) {
      // Awalan yang masih sejalan menuju {"tool": ...} ditahan; yang
      // menyimpang (JSON biasa {"nama":...}) adalah teks jawaban.
      const head = unfenced.replace(/\s+/g, '')
      if ('{"tool":'.startsWith(head) || /^\{"tool"?:?"?[a-z0-9_-]*$/i.test(head)) return 'maybe'
      return 'text'
   }
   // Intro singkat lalu JSON tool tertanam: tahan buffer awal sampai
   // cukup panjang untuk memastikan tidak ada {"tool": di dalamnya.
   if (unfenced.includes('{')) {
      const tail = unfenced.slice(unfenced.lastIndexOf('{')).replace(/\s+/g, '')
      if ('{"tool":'.startsWith(tail)) return 'maybe'
      return 'text'
   }
   if (unfenced.includes('\n')) return 'text' // JSON tool satu baris
   return unfenced.length < 160 ? 'maybe' : 'text'
}
export const isToolJsonLike = text => classifyToolJsonPrefix(text) === 'tool'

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

// Suggestions memakai prefix asli pengguna (mis. "Rcapcut status", bukan
// ".capcut status" bila prefixnya R) dan tidak menyuruh batal render yang
// sedang berjalan.
export const normalizeSuggestions = (suggestions, prefix = '.', featureSessions = []) => {
   const fixed = (Array.isArray(suggestions) ? suggestions : []).map(suggestion => {
      let text = String(suggestion)
      if (prefix && prefix !== '.')
         text = text.replace(/(^|\s)\.([a-z][a-z0-9_-]*)/gi, (match, lead, name) =>
            CommandIndex.has(name.toLowerCase()) ? `${lead}${prefix}${name}` : match)
      return text
   })
   return fixFeatureSuggestions(fixed, featureSessions, prefix)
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
export const runAgentLoop = async ({ ask, system, history = [], userText, userContent, tools, onProgress, onThinking, onText, onToolPending, signal, isCancelled, maxSteps = AGENT_MAX_STEPS }) => {
   const messages = [
      { role: 'system', content: system },
      ...history,
      { role: 'user', content: userContent ?? userText }
   ]
   const images = [] // gambar hasil provider (mis. ChatGPT) diteruskan ke chat
   for (let step = 0; step <= maxSteps; step++) {
      if (isCancelled?.()) return { cancelled: true, answer: '', suggestions: [], steps: step, images }
      const reply = await ask(messages, tools.definitions, { onThinking, onText, onToolPending, signal })
      if (Array.isArray(reply?.images))
         for (const image of reply.images)
            if (Buffer.isBuffer(image?.data) && image.data.length && images.length < 4) images.push(image)
      if (reply?.visionRejected) // provider refused images: later turns text-only
         for (const item of messages) if (Array.isArray(item.content))
            item.content = item.content.filter(part => part?.type === 'text').map(part => part.text).join('\n')
               + `\n[Gambar tidak bisa dibaca model/provider; jangan mengarang isinya, tapi ${NON_VISION_ACTION_NOTE}.]`
      let calls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : []
      if (!calls.length && reply?.text) {
         const jsonCall = parseJsonToolCall(reply.text)
         if (jsonCall) calls = [jsonCall]
      }
      if (!calls.length || step === maxSteps) {
         // Jawaban akhir tidak pernah JSON tool mentah/terpotong: itu
         // protokol internal. Tool valid sudah dieksekusi di langkah
         // sebelumnya; sisa seperti ini = format model rusak, jujur saja.
         const rawText = isToolJsonLike(reply?.text) ? '' : (reply?.text || '')
         const { answer, suggestions } = parseSuggestions(rawText)
         const featureSessions = typeof tools.featureSessions === 'function'
            ? tools.featureSessions() : (tools.featureSessions || [])
         return { answer: answer || (images.length
               ? 'Nih hasilnya 🎨'
               : reply?.incompleteTool
                  ? 'Maaf, format tool dari model terpotong terus jadi tugasnya belum jalan. Coba kirim lagi permintaannya ya.'
                  : 'Maaf, aku tidak mendapat jawaban.'),
            suggestions: normalizeSuggestions(suggestions, tools.prefix || '.', featureSessions), steps: step, images }
      }
      messages.push({
         role: 'assistant', content: reply.text || '',
         tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {}) } }))
      })
      for (const call of calls.slice(0, 4)) {
         if (isCancelled?.()) return { cancelled: true, answer: '', suggestions: [], steps: step, images }
         let args = {}
         try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : (call.arguments || {}) } catch { args = {} }
         await onProgress?.(`🛠️ Memakai tool *${call.name}*… (langkah ${step + 1}/${maxSteps})`)
         const result = await tools.execute(call.name, args)
         messages.push({ role: 'tool', tool_call_id: call.id, content: result })
      }
   }
}
