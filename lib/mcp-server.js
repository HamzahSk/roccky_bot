import { createServer } from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { CommandIndex, ModuleCache } from './plugins.js'
import { fetchBuffer, publicUrl, downloadLimit } from './http.js'
import { positiveInt, reportError, withTimeout } from './runtime.js'
import { listConfigSettings, resetConfigOverride, setConfigOverride } from './owner-settings.js'

// Lightweight in-process MCP (Model Context Protocol) server: a single
// streamable-HTTP JSON-RPC endpoint living inside the bot worker, so an AI
// agent can drive the bot without a second process or WhatsApp session.
// Implemented manually (no SDK dependency) for the small method surface we
// expose: initialize, ping, tools/list, tools/call. Stateless: no SSE
// stream, no server-initiated messages; GET/DELETE answer 405.
//
// Security posture (the endpoint may be reachable via the panel's public
// IP:port allocation): disabled unless explicitly enabled with a long
// token, bearer auth on every request (timing-safe), body cap, per-IP rate
// limit, no CORS. The token lives only in local config.js, is never
// chat-settable, and is never logged or echoed.

export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
export const MCP_MIN_TOKEN_LENGTH = 24

// Owner commands that stay blocked over MCP even though the token holder is
// the owner: they read/write plugin code, exfiltrate a script backup,
// restore/update the whole script, or restart the worker. An MCP client is
// an AI agent on a possibly plaintext HTTP link; these stay WhatsApp-only.
export const MCP_BLOCKED_COMMANDS = new Set([
   'getplugin', 'saveplugin', 'delplugin',
   'backup', 'backupsc', 'restore', 'updatesc', 'restart'
])

const PLACEHOLDER = /ganti|placeholder|xxxx|contoh|your[-_ ]?token|token[-_ ]?anda/i

export const mcpConfig = (raw = global.mcp) => {
   const cfg = raw && typeof raw === 'object' ? raw : {}
   const token = typeof cfg.token === 'string' ? cfg.token.trim() : ''
   const host = typeof cfg.host === 'string' && cfg.host.trim() && !/\s/.test(cfg.host.trim())
      ? cfg.host.trim() : '127.0.0.1'
   const port = Number.isInteger(cfg.port) && cfg.port >= 0 && cfg.port <= 65535 ? cfg.port : 3737
   const path = typeof cfg.path === 'string' && /^\/[A-Za-z0-9/_-]*$/.test(cfg.path) ? cfg.path : '/mcp'
   const enabled = cfg.enabled === true
   const tokenOk = token.length >= MCP_MIN_TOKEN_LENGTH && !PLACEHOLDER.test(token)
   return {
      enabled, host, port, path, token,
      configured: enabled && tokenOk,
      reason: !enabled ? 'mcp.enabled tidak true'
         : !token ? 'mcp.token kosong'
         : token.length < MCP_MIN_TOKEN_LENGTH ? `mcp.token terlalu pendek (minimal ${MCP_MIN_TOKEN_LENGTH} karakter)`
         : PLACEHOLDER.test(token) ? 'mcp.token masih placeholder'
         : null
   }
}

export const normalizeJid = input => {
   const raw = String(input ?? '').trim()
   if (!raw) throw new Error('jid/nomor wajib diisi.')
   if (/^\+?[\d][\d\s-]*$/.test(raw)) {
      const digits = raw.replace(/\D/g, '')
      if (digits.length < 7 || digits.length > 15) throw new Error('Nomor tidak valid (7-15 digit, format internasional).')
      return `${digits}@s.whatsapp.net`
   }
   if (/^\d{7,15}@s\.whatsapp\.net$/.test(raw)) return raw
   if (/^[\d-]{5,40}@g\.us$/.test(raw)) return raw
   if (/^\d{5,25}@lid$/.test(raw)) return raw
   if (/^\d{5,25}@newsletter$/.test(raw)) return raw
   throw new Error('jid tidak valid. Gunakan nomor internasional (62812...), JID pribadi (...@s.whatsapp.net), atau JID grup (...@g.us).')
}

const botVersion = (() => {
   try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0.0.0' }
   catch { return '0.0.0' }
})()

const truncate = (text, max) => {
   const value = String(text ?? '')
   return value.length > max ? `${value.slice(0, max)}…[dipotong]` : value
}

const MEDIA_KEYS = ['image', 'video', 'audio', 'document', 'sticker']
const summarizeContent = (jid, content) => {
   if (!content || typeof content !== 'object') return { type: 'unknown', jid }
   if (content.react) return { type: 'react', jid, emoji: content.react.text || '' }
   for (const key of MEDIA_KEYS)
      if (content[key] != null) {
         const media = content[key]
         return {
            type: key, jid,
            ...(content.caption ? { caption: truncate(content.caption, 500) } : {}),
            ...(content.mimetype ? { mimetype: content.mimetype } : {}),
            ...(Buffer.isBuffer(media) ? { bytes: media.length } : {}),
            ...(content.fileName ? { fileName: content.fileName } : {})
         }
      }
   const interactive = content.interactiveMessage
   if (interactive) return { type: 'interactive', jid, text: truncate(interactive.body?.text || '', 4000) }
   if (typeof content.text === 'string') return { type: 'text', jid, text: truncate(content.text, 4000) }
   if (content.albumMessage || content.album) return { type: 'album', jid }
   return { type: Object.keys(content)[0] || 'unknown', jid }
}

const captureContext = new AsyncLocalStorage()
const wrappedSockets = new WeakSet()
// Capture outgoing messages of the MCP run_command currently executing in
// this async context, without disturbing normal bot traffic: only sends to
// the command's target chat inside the capture context are recorded, and
// every send still goes to WhatsApp for real.
const wrapSocketCapture = sock => {
   if (!sock || wrappedSockets.has(sock)) return
   wrappedSockets.add(sock)
   for (const method of ['sendMessage', 'relayMessage']) {
      const original = sock[method]
      if (typeof original !== 'function') continue
      sock[method] = async (jid, content, ...rest) => {
         const result = await original.call(sock, jid, content, ...rest)
         const capture = captureContext.getStore()
         if (capture && jid === capture.chat && capture.replies.length < 20)
            capture.replies.push(summarizeContent(jid, content))
         return result
      }
   }
}

const TOOLS = [
   {
      name: 'bot_status',
      description: 'Status bot: terhubung/tidak, uptime, versi, jumlah plugin/command, memori proses.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
   },
   {
      name: 'list_commands',
      description: 'Daftar command bot per kategori. Filter opsional kategori dan/atau kata kunci.',
      inputSchema: {
         type: 'object',
         properties: {
            category: { type: 'string', description: 'Filter kategori persis, mis. download' },
            search: { type: 'string', description: 'Kata kunci pada nama command/alias' },
            limit: { type: 'integer', minimum: 1, maximum: 600, description: 'Maksimum command dikembalikan (default 200)' }
         },
         additionalProperties: false
      }
   },
   {
      name: 'run_command',
      description: 'Jalankan satu command bot (mis. ".tiktok <url>") seolah dari owner ke chat tujuan; balasan plugin benar-benar terkirim ke chat itu dan ringkasannya dikembalikan. Command baca/tulis plugin, backup/restore/update, dan restart diblokir lewat MCP.',
      inputSchema: {
         type: 'object',
         properties: {
            command: { type: 'string', description: 'Command lengkap, dengan atau tanpa prefix, mis. ".menu" atau "loker kurir --kota jakarta"' },
            jid: { type: 'string', description: 'Chat tujuan: nomor internasional, JID pribadi, atau JID grup' }
         },
         required: ['command', 'jid'],
         additionalProperties: false
      }
   },
   {
      name: 'send_message',
      description: 'Kirim pesan teks WhatsApp ke nomor/JID/grup, dengan mention opsional.',
      inputSchema: {
         type: 'object',
         properties: {
            jid: { type: 'string' },
            text: { type: 'string', maxLength: 10000 },
            mentions: { type: 'array', items: { type: 'string' }, maxItems: 50 }
         },
         required: ['jid', 'text'],
         additionalProperties: false
      }
   },
   {
      name: 'send_media',
      description: 'Kirim media dari URL HTTPS publik sebagai image/video/audio/document/sticker. URL privat/lokal ditolak; ukuran dibatasi maxDownloadBytes.',
      inputSchema: {
         type: 'object',
         properties: {
            jid: { type: 'string' },
            url: { type: 'string', description: 'URL HTTPS publik' },
            type: { type: 'string', enum: ['image', 'video', 'audio', 'document', 'sticker'] },
            caption: { type: 'string', maxLength: 1024 },
            fileName: { type: 'string', maxLength: 128 }
         },
         required: ['jid', 'url', 'type'],
         additionalProperties: false
      }
   },
   {
      name: 'group_info',
      description: 'Metadata grup: nama, deskripsi, jumlah peserta/admin, pengaturan.',
      inputSchema: {
         type: 'object',
         properties: { jid: { type: 'string', description: 'JID grup (...@g.us)' } },
         required: ['jid'],
         additionalProperties: false
      }
   },
   {
      name: 'group_members',
      description: 'Daftar peserta grup beserta status admin (terbatas, bisa paging dengan offset).',
      inputSchema: {
         type: 'object',
         properties: {
            jid: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 500 },
            offset: { type: 'integer', minimum: 0 }
         },
         required: ['jid'],
         additionalProperties: false
      }
   },
   {
      name: 'recent_messages',
      description: 'Pesan masuk terakhir yang terekam sejak MCP aktif (maks 100, hanya teks terpotong + metadata, tanpa media). Filter chat opsional.',
      inputSchema: {
         type: 'object',
         properties: {
            jid: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 100 }
         },
         additionalProperties: false
      }
   },
   {
      name: 'get_settings',
      description: 'Nilai efektif config yang boleh diatur owner (whitelist yang sama dengan command setting). Secret tidak pernah ditampilkan.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
   },
   {
      name: 'set_setting',
      description: 'Atur/reset satu key config whitelist owner. Secret, nomor, path, dan token MCP tidak bisa diatur lewat sini.',
      inputSchema: {
         type: 'object',
         properties: {
            key: { type: 'string' },
            value: { type: ['string', 'number', 'boolean'] },
            reset: { type: 'boolean', description: 'true untuk mengembalikan ke nilai config.js' }
         },
         required: ['key'],
         additionalProperties: false
      }
   }
]

export const createMcpServer = ({
   getSock, listener, getListener, db, store,
   config = mcpConfig(),
   commandIndex = CommandIndex,
   moduleCache = ModuleCache,
   fetchBufferImpl = fetchBuffer,
   bodyLimitBytes = 1024 * 1024,
   rateLimit = { max: 240, windowMs: 60000 },
   authFailLimit = { max: 30, windowMs: 60000 },
   runCommandTimeoutMs = null,
   startedAt = Date.now()
} = {}) => {
   const recent = []
   const hits = new Map(), authFails = new Map()
   let server = null

   const recordMessage = m => {
      if (!config.configured || !m || m.fromMe || m.isStatus) return
      if (!m.isPrivate && !m.isGroup) return
      recent.push({
         at: new Date().toISOString(),
         chat: m.chat,
         sender: m.sender,
         pushName: truncate(m.pushName, 64),
         type: m.type || '',
         isGroup: Boolean(m.isGroup),
         text: truncate(m.body, 500)
      })
      if (recent.length > 100) recent.splice(0, recent.length - 100)
   }

   const sock = () => {
      const current = getSock?.()
      if (current) wrapSocketCapture(current)
      return current
   }
   const requireConnected = () => {
      const current = sock()
      if (!current?.user?.id && !current?.user?.decodedId)
         throw new Error('Bot belum terhubung ke WhatsApp; coba lagi setelah pairing/koneksi pulih.')
      return current
   }

   const groupMetadata = async jid => {
      const current = requireConnected()
      const cached = store?.getGroup?.(jid)
      if (cached?.participants) return cached
      const metadata = await current.groupMetadata(jid)
      store?.setGroup?.(jid, metadata)
      store?.requestWrite?.()
      return metadata
   }

   const tools = {
      bot_status: async () => {
         const current = sock()
         const modules = new Set([...moduleCache.values()].flat())
         const memory = process.memoryUsage()
         return {
            connected: Boolean(current?.user?.id || current?.user?.decodedId),
            botJid: current?.user?.decodedId || current?.user?.id || null,
            version: botVersion,
            uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
            processUptimeSeconds: Math.round(process.uptime()),
            plugins: modules.size,
            commands: commandIndex.size,
            memoryMB: {
               rss: Math.round(memory.rss / 1048576),
               heapUsed: Math.round(memory.heapUsed / 1048576)
            }
         }
      },
      list_commands: async ({ category, search, limit } = {}) => {
         const max = Math.min(Math.max(Number(limit) || 200, 1), 600)
         const needle = String(search || '').trim().toLowerCase()
         const categories = {}
         let total = 0, returned = 0
         const seen = new Set()
         for (const module of [...moduleCache.values()].flat()) {
            if (!module?.command || seen.has(module)) continue
            seen.add(module)
            const names = [].concat(module.command)
            const aliases = [].concat(module.hidden || [])
            const cat = module.category || 'other'
            if (category && cat !== category) continue
            if (needle && ![...names, ...aliases].some(name => name.includes(needle))) continue
            total += names.length
            if (returned >= max) continue
            categories[cat] ??= []
            for (const name of names) {
               if (returned >= max) break
               categories[cat].push(aliases.length ? { command: name, aliases } : name)
               returned++
            }
         }
         return { total, returned, truncated: total > returned, categories }
      },
      run_command: async ({ command, jid } = {}) => {
         const chat = normalizeJid(jid)
         const raw = String(command || '').trim()
         if (!raw || raw.length > 4000) throw new Error('command wajib diisi (maks 4000 karakter).')
         const setting = db.getSetting()
         const prefixes = Array.isArray(setting?.prefixes) && setting.prefixes.length
            ? setting.prefixes : [global.commandPrefix || '.']
         const hasPrefix = prefixes.some(prefix => raw.startsWith(prefix))
         const body = hasPrefix ? raw : `${prefixes[0]}${raw}`
         const name = body.slice(prefixes.find(prefix => body.startsWith(prefix))?.length || 1)
            .trim().split(/\s+/)[0]?.toLowerCase()
         if (!name) throw new Error('command tidak valid.')
         const plugin = commandIndex.get(name)
         if (!plugin) throw new Error(`Command "${name}" tidak dikenal. Gunakan list_commands untuk melihat daftar.`)
         const handlerNames = [...[].concat(plugin.command || []), ...[].concat(plugin.hidden || [])]
         if (MCP_BLOCKED_COMMANDS.has(name) || handlerNames.some(handler => MCP_BLOCKED_COMMANDS.has(handler)))
            throw new Error(`Command "${name}" diblokir lewat MCP (baca/tulis plugin, backup/restore/update, restart hanya lewat WhatsApp owner).`)
         const current = requireConnected()
         const capture = { chat, replies: [] }
         const message = {
            key: {
               remoteJid: chat,
               fromMe: true,
               id: `MCP${randomBytes(8).toString('hex').toUpperCase()}`,
               ...(chat.endsWith('@g.us') ? { participant: current.user.decodedId || current.user.id } : {})
            },
            pushName: global.ownerName || 'Owner',
            message: { conversation: body },
            messageTimestamp: Math.floor(Date.now() / 1000)
         }
         const activeListener = getListener?.() || listener
         const run = () => captureContext.run(capture, () => activeListener.message(message, { receivedAt: Date.now() }))
         const timeoutMs = runCommandTimeoutMs ?? positiveInt(global.pluginTimeoutMs, 120000, 900000) + 30000
         let timedOut = false
         try {
            if (activeListener.queue?.add) await withTimeout(() => activeListener.queue.add(chat, run), timeoutMs, 'MCP run_command')
            else await withTimeout(run, timeoutMs, 'MCP run_command')
         } catch (error) {
            if (error?.code === 'QUEUE_FULL' || error?.code === 'QUEUE_CLOSED')
               throw new Error('Antrean pesan bot penuh/tertutup; coba lagi sebentar.')
            if (/timed out/i.test(error?.message || '')) timedOut = true
            else throw error
         }
         return {
            command: name,
            chat,
            replies: capture.replies,
            ...(timedOut ? { timedOut: true, note: 'Plugin melewati batas waktu MCP; prosesnya mungkin masih berjalan dan balasannya tetap terkirim ke chat bila selesai.' } : {}),
            ...(!capture.replies.length && !timedOut
               ? { note: 'Command selesai tanpa balasan terkirim ke chat (mungkin ditolak izin/mute, atau bekerja di background).' } : {})
         }
      },
      send_message: async ({ jid, text, mentions } = {}) => {
         const current = requireConnected()
         const chat = normalizeJid(jid)
         const body = String(text ?? '')
         if (!body.trim() || body.length > 10000) throw new Error('text wajib diisi (maks 10000 karakter).')
         const mentionJids = (Array.isArray(mentions) ? mentions.slice(0, 50) : []).map(normalizeJid)
         const result = await current.sendMessage(chat, {
            text: body,
            ...(mentionJids.length ? { mentions: mentionJids } : {})
         })
         return { sent: true, jid: chat, messageId: result?.key?.id || null }
      },
      send_media: async ({ jid, url, type, caption, fileName } = {}) => {
         const current = requireConnected()
         const chat = normalizeJid(jid)
         if (!MEDIA_KEYS.includes(type)) throw new Error('type harus image, video, audio, document, atau sticker.')
         const parsed = publicUrl(String(url || ''), { maxLength: 8192 })
         if (parsed.protocol !== 'https:') throw new Error('URL media harus HTTPS publik.')
         const { buffer, contentType } = await fetchBufferImpl(parsed.href, { maxBytes: downloadLimit() })
         const mimetype = (contentType || '').split(';')[0].trim() || undefined
         const name = String(fileName || parsed.pathname.split('/').pop() || 'file')
            .replace(/[^\w.\- ]+/g, '_').slice(0, 128) || 'file'
         const content = type === 'sticker' ? { sticker: true }
            : type === 'audio' ? { audio: true, mimetype }
            : type === 'document' ? { document: true, mimetype, fileName: name }
            : { type, mimetype }
         const result = await current.sendMedia(chat, buffer, truncate(caption, 1024), null, content)
         return { sent: true, jid: chat, type, bytes: buffer.length, messageId: result?.key?.id || null }
      },
      group_info: async ({ jid } = {}) => {
         const chat = normalizeJid(jid)
         if (!chat.endsWith('@g.us')) throw new Error('jid harus JID grup (...@g.us).')
         const metadata = await groupMetadata(chat)
         const participants = metadata.participants || []
         return {
            jid: chat,
            subject: metadata.subject || '',
            description: truncate(metadata.desc, 1000),
            owner: metadata.owner || null,
            createdAt: metadata.creation ? new Date(metadata.creation * 1000).toISOString() : null,
            participants: participants.length,
            admins: participants.filter(participant => participant.admin).length,
            announceOnly: Boolean(metadata.announce),
            restricted: Boolean(metadata.restrict),
            ephemeralSeconds: metadata.ephemeralDuration || 0
         }
      },
      group_members: async ({ jid, limit, offset } = {}) => {
         const chat = normalizeJid(jid)
         if (!chat.endsWith('@g.us')) throw new Error('jid harus JID grup (...@g.us).')
         const metadata = await groupMetadata(chat)
         const participants = metadata.participants || []
         const start = Math.max(Number(offset) || 0, 0)
         const max = Math.min(Math.max(Number(limit) || 100, 1), 500)
         return {
            jid: chat,
            total: participants.length,
            offset: start,
            members: participants.slice(start, start + max).map(participant => ({
               jid: participant.phoneNumber || participant.id,
               ...(participant.lid ? { lid: participant.lid } : {}),
               admin: participant.admin || null
            }))
         }
      },
      recent_messages: async ({ jid, limit } = {}) => {
         const chat = jid ? normalizeJid(jid) : null
         const max = Math.min(Math.max(Number(limit) || 20, 1), 100)
         const rows = (chat ? recent.filter(row => row.chat === chat) : recent).slice(-max)
         return { count: rows.length, messages: rows }
      },
      get_settings: async () => ({ settings: listConfigSettings(db.getSetting()) }),
      set_setting: async ({ key, value, reset } = {}) => {
         const name = String(key || '').trim()
         if (!name) throw new Error('key wajib diisi.')
         const setting = db.getSetting()
         const result = reset === true
            ? resetConfigOverride(setting, name)
            : setConfigOverride(setting, name, typeof value === 'string' ? value : String(value ?? ''))
         db.requestWrite()
         return { ...result, value: result.value == null ? null : String(result.value) }
      }
   }

   const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

   const handleRpc = async payload => {
      if (!payload || typeof payload !== 'object' || payload.jsonrpc !== '2.0' || typeof payload.method !== 'string')
         return rpcError(payload?.id, -32600, 'Invalid Request')
      const { id, method, params } = payload
      const isNotification = id === undefined
      try {
         switch (method) {
            case 'initialize': {
               const requested = params?.protocolVersion
               return {
                  jsonrpc: '2.0', id,
                  result: {
                     protocolVersion: MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSIONS[1],
                     capabilities: { tools: { listChanged: false } },
                     serverInfo: { name: 'roccky-bot', version: botVersion },
                     instructions: 'Kendali owner untuk bot WhatsApp ROCCKY: run_command menjalankan command bot ke chat tujuan, send_message/send_media mengirim pesan, recent_messages membaca pesan masuk terakhir.'
                  }
               }
            }
            case 'ping':
               return { jsonrpc: '2.0', id, result: {} }
            case 'tools/list':
               return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
            case 'tools/call': {
               const tool = tools[params?.name]
               if (!tool) return rpcError(id, -32602, `Tool tidak dikenal: ${truncate(params?.name, 64)}`)
               const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}
               try {
                  const result = await tool(args)
                  const text = truncate(JSON.stringify(result), 32768)
                  return {
                     jsonrpc: '2.0', id,
                     result: { content: [{ type: 'text', text }], structuredContent: result, isError: false }
                  }
               } catch (error) {
                  return {
                     jsonrpc: '2.0', id,
                     result: {
                        content: [{ type: 'text', text: truncate(error?.message || 'Tool gagal.', 1000) }],
                        isError: true
                     }
                  }
               }
            }
            default:
               if (isNotification) return null
               return rpcError(id, -32601, `Method tidak didukung: ${truncate(method, 64)}`)
         }
      } catch (error) {
         reportError('MCP request', error)
         return rpcError(id, -32603, 'Internal error')
      }
   }

   const limited = (map, ip, { max, windowMs }) => {
      const now = Date.now()
      const rows = (map.get(ip) || []).filter(at => now - at < windowMs)
      rows.push(now)
      map.set(ip, rows)
      if (map.size > 1000) for (const [key, value] of map) if (!value.some(at => now - at < windowMs)) map.delete(key)
      return rows.length > max
   }

   const tokenMatches = header => {
      const match = /^Bearer\s+(.+)$/i.exec(String(header || ''))
      if (!match) return false
      const given = createHash('sha256').update(match[1].trim()).digest()
      const expected = createHash('sha256').update(config.token).digest()
      return timingSafeEqual(given, expected)
   }

   const respond = (res, status, body, extraHeaders = {}) => {
      res.writeHead(status, {
         'Content-Type': 'application/json',
         'Cache-Control': 'no-store',
         'X-Content-Type-Options': 'nosniff',
         'Referrer-Policy': 'no-referrer',
         ...extraHeaders
      })
      res.end(body == null ? undefined : JSON.stringify(body))
   }

   const onRequest = async (req, res) => {
      const ip = req.socket?.remoteAddress || 'unknown'
      try {
         const url = new URL(req.url || '/', 'http://localhost')
         if (url.pathname !== config.path)
            return respond(res, 404, rpcError(null, -32600, 'Not found'))
         if (req.method !== 'POST')
            return respond(res, 405, rpcError(null, -32600, 'Method not allowed; MCP server ini stateless, gunakan POST.'), { Allow: 'POST' })
         if (limited(hits, ip, rateLimit))
            return respond(res, 429, rpcError(null, -32000, 'Rate limit terlampaui; coba lagi sebentar.'), { 'Retry-After': '60' })
         if (!tokenMatches(req.headers.authorization)) {
            if (limited(authFails, ip, authFailLimit))
               return respond(res, 429, rpcError(null, -32000, 'Terlalu banyak percobaan auth gagal.'), { 'Retry-After': '60' })
            return respond(res, 401, rpcError(null, -32001, 'Unauthorized'), { 'WWW-Authenticate': 'Bearer' })
         }
         const protocolHeader = req.headers['mcp-protocol-version']
         if (protocolHeader && !MCP_PROTOCOL_VERSIONS.includes(protocolHeader))
            return respond(res, 400, rpcError(null, -32600, `MCP-Protocol-Version tidak didukung: ${truncate(protocolHeader, 32)}`))
         if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
            return respond(res, 415, rpcError(null, -32600, 'Content-Type harus application/json.'))
         const chunks = []
         let size = 0
         for await (const chunk of req) {
            size += chunk.length
            if (size > bodyLimitBytes) {
               respond(res, 413, rpcError(null, -32600, `Body terlalu besar (maks ${bodyLimitBytes} byte).`))
               req.destroy()
               return
            }
            chunks.push(chunk)
         }
         let payload
         try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
         catch { return respond(res, 400, rpcError(null, -32700, 'Parse error')) }
         if (Array.isArray(payload)) {
            if (!payload.length || payload.length > 20)
               return respond(res, 400, rpcError(null, -32600, 'Batch harus 1-20 request.'))
            const results = []
            for (const item of payload) {
               const result = await handleRpc(item)
               if (result) results.push(result)
            }
            return results.length ? respond(res, 200, results) : respond(res, 202, null)
         }
         const result = await handleRpc(payload)
         if (!result) return respond(res, 202, null)
         const headers = payload.method === 'initialize'
            ? { 'Mcp-Session-Id': randomBytes(16).toString('hex') } : {}
         return respond(res, 200, result, headers)
      } catch (error) {
         reportError('MCP HTTP', error)
         if (!res.headersSent) respond(res, 500, rpcError(null, -32603, 'Internal error'))
         else res.end()
      }
   }

   return {
      recordMessage,
      get listening() { return Boolean(server?.listening) },
      address: () => server?.address() || null,
      start: async () => {
         if (server?.listening) return { started: true, already: true }
         if (!config.configured) {
            console.warn(`[MCP] Tidak aktif: ${config.reason}.`)
            return { started: false, reason: config.reason }
         }
         server = createServer(onRequest)
         server.headersTimeout = 10000
         server.requestTimeout = 900000
         const listen = host => new Promise((resolve, reject) => {
            server.once('error', reject)
            server.listen(config.port, host, resolve)
         })
         let boundHost = config.host
         try {
            try {
               await listen(config.host)
            } catch (error) {
               // Panel publik IP (mis. IP alokasi Pterodactyl) tidak bisa di-bind
               // dari dalam container; alamat yang benar 0.0.0.0.
               if (error.code !== 'EADDRNOTAVAIL' || config.host === '0.0.0.0') throw error
               console.warn(`[MCP] Host ${config.host} tidak bisa di-bind dari container; mencoba 0.0.0.0:${config.port}.`)
               boundHost = '0.0.0.0'
               await listen(boundHost)
            }
         } catch (error) {
            // A taken panel port must never take the bot down with it.
            reportError('MCP bind', error)
            console.warn(`[MCP] Gagal bind ${config.host}:${config.port} (${error.code || 'error'}); bot lanjut tanpa MCP.`)
            server = null
            return { started: false, reason: error.code || 'bind failed' }
         }
         server.on('error', error => reportError('MCP server', error))
         const address = server.address()
         console.log(`[MCP] Aktif di http://${boundHost}:${address.port}${config.path} (bearer token wajib).`)
         return { started: true, host: boundHost, port: address.port, path: config.path }
      },
      stop: async () => {
         const current = server
         server = null
         if (!current) return
         await new Promise(resolve => {
            current.close(() => resolve())
            current.closeIdleConnections?.()
            setTimeout(() => { current.closeAllConnections?.(); resolve() }, 2000).unref?.()
         })
      }
   }
}
