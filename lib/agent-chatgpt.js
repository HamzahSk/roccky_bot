// Backend ChatGPT untuk mode agent: memakai sesi .chatgpt MILIK USER ITU
// SENDIRI (cookie terenkripsi per user, lib/chatgpt-session.js) — tidak
// pernah sesi owner/orang lain. Pengguna biasa otomatis backend ini;
// owner boleh memilih chatgpt/gateway/auto untuk dirinya. ChatGPT web
// tidak punya function-calling native, jadi tools disetel lewat protokol
// JSON ketat satu-tool-per-giliran di prompt; hasil tool dikirim balik
// sebagai pesan lanjutan di percakapan ChatGPT yang sama. Percakapan
// agent terpisah per chat+user (user.agentChatgptConversations), tidak
// mencampuri percakapan .chatgpt/.chatgpt auto (user.chatgpt).
import { createChatgptSession } from './scrapers/chatgpt.js'
import {
   ChatgptSessionError, chatgptSessionStatus, chatgptState, clearChatgptSession,
   getChatgptSession, setChatgptSession
} from './chatgpt-session.js'
import { NON_VISION_ACTION_NOTE, classifyToolJsonPrefix, parseJsonToolCall } from './agent.js'

export const AGENT_BACKEND_MODES = ['chatgpt', 'gateway', 'auto']
export const AGENT_CHATGPT_IDLE_MS = 6 * 3600 * 1000
const MAX_CONVERSATIONS_PER_USER = 50
const MAX_PROMPT_CHARS = 16000

export class AgentBackendError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'AgentBackendError'
      this.code = code
   }
}

// Pilihan backend satu giliran agent.
// - Owner: mode dirinya (user.agentBackend, default auto):
//   chatgpt selalu ChatGPT, gateway selalu AI gateway,
//   auto = ChatGPT bila login, selain itu gateway.
// - Pengguna biasa: otomatis ChatGPT akunnya sendiri. Belum login ->
//   needsLogin (arahan login, limit tidak dipotong), KECUALI owner
//   mengizinkan fallback gateway global (setting.agentGatewayFallback,
//   default mati — kunci gateway owner tidak dipakai orang lain diam-diam).
export const resolveAgentBackend = ({ setting, user, isOwner = false, gatewayConfigured = false } = {}) => {
   const loggedIn = chatgptSessionStatus(user).loggedIn
   if (isOwner) {
      const mode = AGENT_BACKEND_MODES.includes(user?.agentBackend) ? user.agentBackend : 'auto'
      if (mode === 'gateway') return { mode, backend: 'gateway', loggedIn, needsLogin: false, fallback: false }
      if (mode === 'chatgpt') return { mode, backend: 'chatgpt', loggedIn, needsLogin: !loggedIn, fallback: false }
      return loggedIn
         ? { mode, backend: 'chatgpt', loggedIn, needsLogin: false, fallback: false }
         : { mode, backend: 'gateway', loggedIn, needsLogin: false, fallback: true }
   }
   if (loggedIn) return { mode: 'chatgpt', backend: 'chatgpt', loggedIn, needsLogin: false, fallback: false }
   if (setting?.agentGatewayFallback && gatewayConfigured)
      return { mode: 'chatgpt', backend: 'gateway', loggedIn, needsLogin: false, fallback: true }
   return { mode: 'chatgpt', backend: 'chatgpt', loggedIn, needsLogin: true, fallback: false }
}

export const agentChatgptLoginGuidance = prefix =>
   `🔒 Agent memakai ChatGPT akunmu sendiri, tapi kamu belum login ChatGPT. Login dulu di chat pribadi bot:\n${prefix}chatgpt login <cookie>\nCookie adalah kunci akunmu — jangan kirim di grup dan hapus pesan cookie setelah login. Limit tidak terpotong.`

// --- percakapan agent per chat, di record user pemilik akun ---
const conversationsOf = user => {
   if (!user.agentChatgptConversations || typeof user.agentChatgptConversations !== 'object' ||
       Array.isArray(user.agentChatgptConversations))
      user.agentChatgptConversations = {}
   return user.agentChatgptConversations
}
export const getAgentChatgptConversation = (user, chat, now = Date.now()) => {
   if (!user || typeof user !== 'object') return null
   const record = conversationsOf(user)[chat]
   if (!record?.conversationId || now - (Number(record.updatedAt) || 0) > AGENT_CHATGPT_IDLE_MS)
      return null
   return record
}
export const setAgentChatgptConversation = (user, chat, { conversationId, parentMessageId }, now = Date.now()) => {
   const conversations = conversationsOf(user)
   conversations[chat] = {
      conversationId: conversationId || null,
      parentMessageId: parentMessageId || null,
      updatedAt: now
   }
   const keys = Object.keys(conversations)
   if (keys.length > MAX_CONVERSATIONS_PER_USER) {
      keys.sort((a, b) => (conversations[a]?.updatedAt || 0) - (conversations[b]?.updatedAt || 0))
      for (const key of keys.slice(0, keys.length - MAX_CONVERSATIONS_PER_USER))
         if (key !== chat) delete conversations[key]
   }
   return conversations[chat]
}
export const clearAgentChatgptConversation = (user, chat) => {
   if (!user || typeof user !== 'object') return false
   const conversations = conversationsOf(user)
   const had = Boolean(conversations[chat])
   delete conversations[chat]
   return had
}

// --- protokol tools untuk ChatGPT (tanpa function-calling native) ---
export const buildChatgptToolProtocol = definitions => {
   const lines = (definitions || []).map(definition => {
      const fn = definition.function || {}
      const params = fn.parameters?.properties ? Object.keys(fn.parameters.properties) : []
      const required = fn.parameters?.required || []
      const signature = params.map(name => required.includes(name) ? name : `${name}?`).join(', ')
      return `- ${fn.name}(${signature}): ${String(fn.description || '').slice(0, 220)}`
   })
   return [
      '[TOOLS AGENT — WAJIB]',
      'Kamu terhubung ke tools bot WhatsApp berikut. ChatGPT tidak memanggil tool secara native di sini, jadi protokolnya:',
      ...lines,
      'Untuk memakai SATU tool, balas HANYA satu baris JSON persis tanpa teks/markdown lain:',
      '{"tool":"nama_tool","arguments":{...}}',
      'Sistem menjalankan tool itu lalu mengirim hasilnya sebagai pesan [HASIL TOOL ...]. Setelah itu panggil satu tool berikutnya dengan format sama, atau tulis jawaban akhir normal (bukan JSON), boleh diakhiri baris SUGGESTIONS: a | b | c.',
      'Jangan mengarang hasil tool, jangan menulis JSON tool di tengah jawaban akhir, dan jangan mengaku tidak punya akses bot — pakai tools di atas.'
   ].join('\n')
}

// Parser toleran: JSON persis, fenced, atau JSON tool yang tertanam
// setelah teks singkat. Tetap ketat soal bentuk {tool, arguments}.
export const parseChatgptToolReply = text => {
   const strict = parseJsonToolCall(text)
   if (strict) return strict
   const raw = String(text || '')
   const start = raw.indexOf('{')
   if (start < 0 || !/"tool"\s*:/.test(raw.slice(start))) return null
   let depth = 0, inString = false, escaped = false
   for (let index = start; index < raw.length; index++) {
      const char = raw[index]
      if (escaped) { escaped = false; continue }
      if (char === '\\') { escaped = true; continue }
      if (char === '"') inString = !inString
      if (inString) continue
      if (char === '{') depth++
      else if (char === '}' && --depth === 0) {
         try {
            const parsed = JSON.parse(raw.slice(start, index + 1))
            if (typeof parsed?.tool !== 'string' || !parsed.tool) return null
            const args = typeof parsed.arguments === 'string'
               ? JSON.parse(parsed.arguments || '{}') : (parsed.arguments || {})
            if (!args || typeof args !== 'object' || Array.isArray(args)) return null
            return { id: `chatgpt_${Date.now()}`, name: parsed.tool, arguments: JSON.stringify(args) }
         } catch { return null }
      }
   }
   return null
}

const contentText = content => Array.isArray(content)
   ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n')
   : String(content || '')

// ask(messages, definitions, { onThinking, onText, signal }) yang
// kompatibel runAgentLoop. Giliran pertama satu run mengirim system +
// protokol tools + riwayat sesi agent + permintaan; giliran berikutnya
// hanya hasil tool, di percakapan ChatGPT yang sama.
export const createChatgptAgentAsk = ({
   user, sender, chat, prefix = '.', images = [], db = null,
   createSession = options => createChatgptSession(options), now = Date.now
} = {}) => {
   let session = null
   let started = false
   let visionRejected = false
   const persist = () => {
      if (!session) return
      try { setChatgptSession(user, sender, session.cookies.toArray()) } catch { /* secret berubah: sesi lama tetap */ }
      setAgentChatgptConversation(user, chat, {
         conversationId: session.conversationId ?? null,
         parentMessageId: session.parentMessageId ?? null
      }, now())
      db?.requestWrite?.()
   }
   const open = () => {
      let cookies
      try {
         cookies = getChatgptSession(user, sender)
      } catch (error) {
         if (error instanceof ChatgptSessionError && error.code === 'SESSION_SECRET_MISSING')
            throw new AgentBackendError('CHATGPT_SESSION_SECRET',
               'sessionSecret belum diatur owner di config.js, jadi sesi ChatGPT tidak bisa dibaca dengan aman. Minta owner mengaturnya.')
         clearChatgptSession(user)
         db?.requestWrite?.()
         throw new AgentBackendError('CHATGPT_NOT_LOGGED_IN',
            `Sesi ChatGPT tersimpan tidak dapat dibaca dan sudah dihapus. ${agentChatgptLoginGuidance(prefix)}`)
      }
      if (!cookies)
         throw new AgentBackendError('CHATGPT_NOT_LOGGED_IN', agentChatgptLoginGuidance(prefix))
      const conversation = getAgentChatgptConversation(user, chat, now())
      session = createSession({
         cookies,
         conversationId: conversation?.conversationId ?? null,
         parentMessageId: conversation?.parentMessageId ?? null
      })
      return session
   }
   // Satu panggilan chat dengan gate stream: teks jawaban hanya diteruskan
   // ke UI setelah dipastikan bukan JSON tool (buffer awal ditahan selama
   // klasifikasinya 'maybe'); JSON tool disembunyikan dan UI diberi status
   // menyiapkan tool. Thinking asli provider tetap realtime.
   const sendChat = async (prompt, { attachments = [], systemHints = [], onThinking, onText, onToolPending, signal } = {}) => {
      let streamState = 'pending' // pending | text | tool
      const gateText = cumulative => {
         if (streamState === 'tool') return
         if (streamState === 'text') { onText?.(cumulative); return }
         const kind = classifyToolJsonPrefix(cumulative)
         if (kind === 'maybe') return
         streamState = kind
         if (kind === 'tool') onToolPending?.()
         else onText?.(cumulative)
      }
      try {
         return await session.chat(prompt.slice(0, MAX_PROMPT_CHARS), {
            model: chatgptState(user).model,
            attachments,
            systemHints,
            signal,
            onDelta: ({ text, thinking }) => {
               if (thinking) onThinking?.(thinking)
               else if (text) gateText(text)
            }
         })
      } catch (error) {
         persist()
         if (error?.code === 'CHATGPT_UNAUTHORIZED') {
            clearChatgptSession(user)
            db?.requestWrite?.()
            throw new AgentBackendError('CHATGPT_NOT_LOGGED_IN',
               `Cookie ChatGPT kamu sudah kedaluwarsa/tidak login lagi, sesi dihapus. ${agentChatgptLoginGuidance(prefix)}`)
         }
         throw error
      }
   }
   return async (messages, definitions, { onThinking, onText, onToolPending, signal } = {}) => {
      if (!session) open()
      let prompt
      let attachments = []
      let systemHints = []
      if (!started) {
         const system = contentText(messages.find(item => item.role === 'system')?.content)
         const history = messages.filter(item => item.role === 'user' || item.role === 'assistant')
         const lastUser = [...history].reverse().find(item => item.role === 'user')
         const prior = history.slice(0, history.lastIndexOf(lastUser))
         const priorText = prior.length
            ? `\n\n[RIWAYAT SESI AGENT CHAT INI]\n${prior.map(item =>
               `${item.role === 'user' ? 'Pengguna' : 'Agent'}: ${contentText(item.content).slice(0, 800)}`).join('\n')}`
            : ''
         prompt = `${system}\n\n${buildChatgptToolProtocol(definitions)}${priorText}\n\n[PERMINTAAN PENGGUNA]\n${contentText(lastUser?.content)}`
         // Permintaan generate gambar: hint picture_v2 yang sama dengan
         // .chatgpt gambar, supaya ChatGPT benar-benar membuat gambar
         // (hasilnya diteruskan ke WhatsApp di bawah), bukan cuma teks.
         if (/\b(bikin|buat|buatkan|generate|lukis|gambarkan|draw|create)\b[^.\n]{0,40}\b(gambar|image|foto|ilustrasi|picture)\b/i
            .test(contentText(lastUser?.content)))
            systemHints = ['picture_v2']
         // Vision: gambar/stiker dikutip jadi attachment ChatGPT akun
         // user sendiri. Gagal upload bukan alasan menyerah — tools
         // convert tetap jalan berdasarkan tipe media.
         for (const image of images.slice(0, 2)) {
            try {
               const match = /^data:([^;]+);base64,(.+)$/.exec(image.dataUri || '')
               if (!match) throw new Error('data gambar tidak valid')
               const ext = match[1] === 'image/png' ? 'png' : 'jpg'
               attachments.push(await session.uploadFile({
                  data: Buffer.from(match[2], 'base64'),
                  name: `agent-${image.kind || 'gambar'}-${image.label || 'media'}.${ext}`.replace(/\s+/g, '-'),
                  mimeType: match[1], signal
               }))
            } catch (error) {
               if (error?.code === 'CHATGPT_ABORTED' || signal?.aborted) throw error
               visionRejected = true
               prompt += `\n\n[Lampiran ${image.kind || 'gambar'} gagal diunggah ke ChatGPT (${String(error?.message || error).slice(0, 120)}); jangan mengarang isinya, tapi ${NON_VISION_ACTION_NOTE}.]`
            }
         }
         if (attachments.length)
            prompt += '\n\n[Gambar/stiker terlampir di pesan ini untuk dilihat (vision). Aksi convert/proses tetap lewat tools/run_command yang mewarisi media yang sama.]'
         started = true
      } else {
         const toolResults = messages.filter(item => item.role === 'tool')
         const latest = toolResults.at(-1)
         prompt = `[HASIL TOOL]\n${String(latest?.content || '').slice(0, 4000)}\n\nLanjutkan tugasnya: panggil satu tool berikutnya HANYA dengan JSON persis {"tool":"nama_tool","arguments":{...}}, atau tulis jawaban akhir normal bila sudah selesai.`
      }
      const callbacks = { onThinking, onText, onToolPending, signal }
      let result = await sendChat(prompt, { attachments, systemHints, ...callbacks })
      persist()
      let call = parseChatgptToolReply(result.text)
      // Stream berakhir di JSON tool terpotong/tidak valid (live:
      // '{"tool":".'): jangan kirim potongan itu ke pengguna — minta
      // model mengulang formatnya sekali di percakapan yang sama.
      let incompleteTool = false
      if (!call && classifyToolJsonPrefix(result.text) === 'tool') {
         onToolPending?.()
         result = await sendChat(
            '[FORMAT TOOL TIDAK LENGKAP] Balasan JSON tool-mu sebelumnya terpotong/tidak valid dan tidak dijalankan. Ulangi HANYA satu JSON lengkap persis {"tool":"nama_tool","arguments":{...}} tanpa teks lain, atau tulis jawaban akhir normal bila tidak perlu tool.',
            callbacks)
         persist()
         call = parseChatgptToolReply(result.text)
         incompleteTool = !call && classifyToolJsonPrefix(result.text) === 'tool'
      }
      // Gambar hasil ChatGPT (generate/edit) diteruskan ke WhatsApp:
      // chat() baru memberi asset pointer, unduh isinya seperti
      // .chatgpt gambar. Gagal unduh = catatan jujur, bukan teks saja
      // yang mengaku gambar sudah dibuat.
      const resultImages = []
      let imageNote = ''
      for (const image of (result.images || []).filter(item => item?.fileId).slice(0, 4)) {
         try {
            const download = await session.downloadFile(image.fileId)
            if (Buffer.isBuffer(download?.data) && download.data.length)
               resultImages.push({ data: download.data, mimeType: download.mimeType || 'image/png' })
         } catch (error) {
            if (error?.code === 'CHATGPT_ABORTED' || signal?.aborted) throw error
            imageNote = `\n\n⚠️ ChatGPT membuat gambar tapi gagal diunduh untuk diteruskan (${String(error?.message || error).slice(0, 120)}). Coba minta lagi ya.`
         }
      }
      persist()
      return {
         text: call || incompleteTool ? '' : `${result.text || ''}${imageNote}`,
         thinking: result.thinking || '',
         toolCalls: call ? [call] : [],
         ...(resultImages.length ? { images: resultImages } : {}),
         ...(incompleteTool ? { incompleteTool: true } : {}),
         ...(visionRejected ? { visionRejected: true } : {})
      }
   }
}
