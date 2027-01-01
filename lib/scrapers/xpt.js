// XPT (xpt.chat) — AI chat multi-model. API web langsung (dibedah dari
// bundle publik situsnya, terverifikasi live 2027-01-02 untuk endpoint
// tanpa auth):
//   POST /api/v1/auth/send/code {email,type:'login',captchaToken?,
//        fingerprint} -> kirim kode verifikasi; domain temp-mail umum
//        ditolak ("domain is not supported for registration") dan form
//        web-nya dilindungi reCAPTCHA — captcha tidak dibypass.
//   POST /api/v1/auth/login {email,verifyCode} atau {email,password}
//        -> {data:{token,isNewUser}} (akun dibuat otomatis setelah
//        verifikasi kode, tanpa password)
//   POST /api/v1/auth/register {email,password,verificationCode,nickname}
//   GET  /api/v1/user/profile (Bearer token) -> profil + kredit +
//        versionInfo.models.models (daftar model akun)
//   POST /api/v1/topics {name,type:'channel'} / GET /api/v1/topics
//   GET  /api/v1/topics/{id}/history
//   WS   wss://xpt.chat/v1/ws/chat/completions
//        -> {action:'auth',token} => {type:'auth.success'}
//        -> {action:'iweaver_chat',topic_id,messages,model,
//            enable_thinking,incognito,language,web_search,prompt_enhance}
//        <- run.started / reasoning.available {text} (thinking provider) /
//           message.delta {delta} / run.completed {output,reasoning} /
//           run.failed / error / credit.updated
// Header X-Parent-Id: UNCENSAI dipakai klien web resmi. Transport HTTP
// bounded, host hanya xpt.chat; websocket hanya ke host yang sama.
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { fetchBuffer, publicUrl } from '../http.js'

const BASE = 'https://xpt.chat'
const WS_URL = 'wss://xpt.chat/v1/ws/chat/completions'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const JSON_MAX = 2 * 1024 * 1024

export class XptError extends Error {
   constructor(code, message) {
      super(message)
      this.name = 'XptError'
      this.code = code
   }
}
const fail = (code, message) => { throw new XptError(code, message) }

export const xptAssertHost = url => {
   const parsed = publicUrl(url, { maxLength: 8192 })
   if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'xpt.chat')
      fail('XPT_HOST', `Host ${parsed.hostname} tidak termasuk allowlist XPT, jadi permintaan dibatalkan.`)
   return parsed
}

const text = (v, max = 200) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const num = v => v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null

const errorFor = (status, body) => {
   const code = String(body?.error || body?.code || '')
   const message = String(body?.message || '')
   if (/captcha/i.test(code) || /captcha/i.test(message))
      return new XptError('XPT_CAPTCHA',
         'XPT meminta verifikasi reCAPTCHA untuk mengirim kode, jadi bot tidak bisa membuat akun temp-mail otomatis. Login pakai email+password akun sendiri atau token dari browser.')
   if (/domain is not supported/i.test(message))
      return new XptError('XPT_DOMAIN',
         'XPT menolak domain email ini untuk registrasi (domain temp-mail diblokir). Login pakai email+password akun sendiri atau token dari browser.')
   if (status === 401 || /token|unauthor/i.test(message) && status < 500)
      return new XptError('XPT_SESSION', 'Sesi XPT tidak valid/kedaluwarsa. Login ulang ya.')
   if (/insufficient_credit|credit/i.test(code + message) && /insufficient|not enough|kurang/i.test(code + message))
      return new XptError('XPT_CREDIT', 'Kredit XPT akun ini tidak cukup untuk model/pesan ini. Ganti model yang lebih ringan atau tunggu kredit reset.')
   if (/model_tier_daily_limit|daily.*limit/i.test(code + message))
      return new XptError('XPT_CREDIT', 'Batas harian tier model XPT ini sudah tercapai. Ganti model atau coba besok.')
   if (status === 429 || /rate|too many/i.test(code + message))
      return new XptError('XPT_RATE', 'XPT membatasi laju permintaan. Tunggu sebentar lalu coba lagi.')
   if (/invalid or expired verification code/i.test(message))
      return new XptError('XPT_CODE', 'Kode verifikasi XPT salah atau kedaluwarsa.')
   if (/password|credential/i.test(message) && status < 500)
      return new XptError('XPT_CREDENTIALS', 'Email/password XPT ditolak server. Periksa lagi, atau login pakai token.')
   const detail = message.slice(0, 160)
   return new XptError('XPT_HTTP',
      `XPT menolak permintaan (xpt.chat HTTP ${status})${detail ? `: ${detail}` : ''}.`)
}

const request = async (path, { method = 'GET', body, token, fetchImpl, timeoutMs = 30000 } = {}) => {
   const url = xptAssertHost(BASE + path)
   let result
   try {
      result = await fetchBuffer(url.href, {
         method,
         body: body === undefined ? undefined : JSON.stringify(body),
         headers: {
            'user-agent': UA,
            'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
            'x-parent-id': 'UNCENSAI',
            origin: BASE,
            referer: `${BASE}/login`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(token ? { authorization: `Bearer ${token}` } : {})
         },
         maxBytes: JSON_MAX,
         timeoutMs,
         readErrorBody: true,
         validateRedirect: next => { xptAssertHost(next); return next },
         ...(fetchImpl ? { fetchImpl } : {})
      })
   } catch (error) {
      if (error instanceof XptError) throw error
      fail('XPT_NETWORK', `Tidak bisa menghubungi xpt.chat (${error?.code || error?.message || 'jaringan'}). Coba lagi nanti.`)
   }
   let json = null
   try { json = JSON.parse(result.buffer.toString('utf8')) } catch { /* di bawah */ }
   if (!json || typeof json !== 'object')
      fail('XPT_INVALID', `Respons xpt.chat tidak dapat dibaca (HTTP ${result.status}).`)
   if (result.status >= 400 || (json.code != null && Number(json.code) >= 400))
      throw errorFor(result.status >= 400 ? result.status : Number(json.code), json)
   return json.data ?? json
}

const validEmail = email => {
   const value = String(email || '').trim().toLowerCase()
   if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || value.length > 254)
      fail('XPT_EMAIL', 'Format email tidak valid.')
   return value
}

// Minta kode verifikasi login (akun baru dibuat otomatis setelah kode
// diverifikasi). Tanpa captchaToken: bila server menuntut reCAPTCHA atau
// menolak domain, error-nya jujur (XPT_CAPTCHA / XPT_DOMAIN).
export const xptSendCode = async (email, options = {}) => {
   await request('/api/v1/auth/send/code', {
      method: 'POST',
      body: { email: validEmail(email), type: 'login', fingerprint: options.fingerprint || randomUUID() },
      fetchImpl: options.fetchImpl
   })
   return true
}

const loginResult = data => {
   const token = text(data?.token, 8192)
   if (!token) fail('XPT_INVALID', 'Login XPT tidak mengembalikan token sesi.')
   return { token, isNewUser: data?.isNewUser === true }
}

export const xptLoginCode = async (email, code, options = {}) => {
   const verifyCode = String(code || '').trim()
   if (!/^\d{4,8}$/.test(verifyCode)) fail('XPT_CODE', 'Kode verifikasi XPT tidak valid.')
   const data = await request('/api/v1/auth/login', {
      method: 'POST',
      body: { email: validEmail(email), verifyCode, fingerprint: options.fingerprint || randomUUID() },
      fetchImpl: options.fetchImpl
   })
   return loginResult(data)
}

// Password hanya dikirim ke endpoint login terverifikasi ini, tidak
// disimpan/dilog; yang disimpan hanya token hasil login (terenkripsi).
export const xptLoginPassword = async (email, password, options = {}) => {
   if (typeof password !== 'string' || !password)
      fail('XPT_CREDENTIALS', 'Password kosong.')
   const data = await request('/api/v1/auth/login', {
      method: 'POST',
      body: { email: validEmail(email), password, fingerprint: options.fingerprint || randomUUID() },
      fetchImpl: options.fetchImpl
   })
   return loginResult(data)
}

// Token tempel user: terima token polos, "Bearer <token>", header cookie
// berisi uncensai.authToken=..., atau JSON localStorage. Satu normalisasi
// toleran dipakai verifikasi + penyimpanan + baca ulang.
export const xptParseToken = input => {
   let value = String(input || '').trim()
   const cookie = value.match(/uncensai\.authToken=([^;\s]+)/)
   if (cookie) value = decodeURIComponent(cookie[1])
   value = value.replace(/^Bearer\s+/i, '').replace(/^"|"$/g, '').trim()
   if (!value || value.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(value))
      fail('XPT_TOKEN', 'Token XPT tidak valid. Salin nilai uncensai.authToken dari localStorage xpt.chat setelah login, atau login email+password.')
   return value
}

export const normalizeXptModel = raw => {
   if (!raw || typeof raw !== 'object') return null
   const key = text(raw.key || raw.id || raw.model_key, 80)
   if (!key) return null
   return {
      key,
      name: text(raw.name || raw.label || raw.display_name, 80) || key,
      tier: text(raw.tier || raw.plan || raw.level, 40),
      imageGeneration: raw.image_generation === true,
      videoGeneration: raw.video_generation === true
   }
}

export const normalizeXptProfile = raw => {
   const profile = raw && typeof raw === 'object' ? raw : {}
   const version = profile.versionInfo && typeof profile.versionInfo === 'object'
      ? profile.versionInfo : {}
   const modelsRaw = version.models?.models || version.models || profile.models || []
   return {
      email: text(profile.email, 254),
      name: text(profile.nickname || profile.name || profile.username, 120),
      creditBalance: num(profile.creditBalance ?? version.credit_balance),
      versionKey: text(version.version_key, 60),
      models: (Array.isArray(modelsRaw) ? modelsRaw : [])
         .map(normalizeXptModel).filter(Boolean).slice(0, 100)
   }
}

export const xptProfile = async (token, options = {}) => {
   const data = await request('/api/v1/user/profile', {
      token: xptParseToken(token), fetchImpl: options.fetchImpl
   })
   return normalizeXptProfile(data)
}

export const xptCreateTopic = async (token, name, options = {}) => {
   const data = await request('/api/v1/topics', {
      method: 'POST', token: xptParseToken(token),
      body: { name: String(name || 'Chat').slice(0, 35), type: 'channel' },
      fetchImpl: options.fetchImpl
   })
   if (!Number.isFinite(Number(data?.id)))
      fail('XPT_INVALID', 'XPT tidak mengembalikan id percakapan baru.')
   return { id: Number(data.id), name: text(data.name, 120) }
}

export const xptTopics = async (token, options = {}) => {
   const data = await request('/api/v1/topics?limit=20&offset=0', {
      token: xptParseToken(token), fetchImpl: options.fetchImpl
   })
   const topics = Array.isArray(data?.topics) ? data.topics : []
   return topics.map(topic => ({
      id: Number(topic?.id),
      name: text(topic?.name, 120) || '(tanpa judul)',
      updatedAt: topic?.updated_at ?? topic?.created_at ?? null
   })).filter(topic => Number.isFinite(topic.id)).slice(0, 20)
}

export const xptHistory = async (token, topicId, options = {}) => {
   const data = await request(
      `/api/v1/topics/${encodeURIComponent(String(topicId))}/history?limit=50&offset=0`,
      { token: xptParseToken(token), fetchImpl: options.fetchImpl })
   const messages = Array.isArray(data?.messages) ? data.messages : []
   return messages.map(entry => {
      const message = entry?.message ?? {}
      let content = ''
      if (typeof message.content === 'string') content = message.content
      else if (Array.isArray(message.parts))
         content = message.parts.map(part => part?.content || '').filter(Boolean).join('\n\n')
      else if (Array.isArray(message.content))
         content = message.content.map(part => typeof part === 'string' ? part : part?.text || '')
            .filter(Boolean).join('\n')
      return {
         role: entry?.role === 'assistant' ? 'assistant' : 'user',
         content: content.slice(0, 4000),
         model: text(entry?.model, 80)
      }
   }).filter(entry => entry.content)
}

// Chat streaming asli lewat websocket resmi: thinking provider
// (reasoning.available) dan jawaban (message.delta) diteruskan apa
// adanya lewat onThinking/onDelta; tidak ada thinking karangan.
// messages: [{role, content}] riwayat + pesan baru (klien web mengirim
// seluruh riwayat topic). Selesai di run.completed; run.failed/error
// jadi XptError jujur. Bounded: timeout total, cap teks, cap frame.
export const xptChat = (token, {
   topicId, messages, model, enableThinking = true, language = 'id',
   onDelta, onThinking, signal, timeoutMs = 180000, wsImpl
} = {}) => new Promise((resolve, reject) => {
   let authToken
   try { authToken = xptParseToken(token) } catch (error) { reject(error); return }
   if (!Array.isArray(messages) || !messages.length) {
      reject(new XptError('XPT_INVALID', 'Pesan chat XPT kosong.')); return
   }
   const Ws = wsImpl || WebSocket
   let ws
   try {
      ws = new Ws(WS_URL, {
         headers: { 'user-agent': UA, origin: BASE },
         maxPayload: 1024 * 1024,
         handshakeTimeout: 30000
      })
   } catch {
      reject(new XptError('XPT_NETWORK', 'Tidak bisa membuka websocket xpt.chat.')); return
   }
   let settled = false, authed = false, answer = '', thinking = '', credits = null
   const timer = setTimeout(() => finish(new XptError('XPT_TIMEOUT',
      'Chat XPT tidak selesai tepat waktu. Coba lagi ya.')), timeoutMs)
   const onAbort = () => {
      try { ws.send(JSON.stringify({ action: 'cancel', topic_id: topicId })) } catch { /* abaikan */ }
      finish(new XptError('XPT_CANCELLED', 'Chat XPT dibatalkan.'))
   }
   const finish = error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      try { ws.close() } catch { /* abaikan */ }
      if (error) reject(error)
      else resolve({ text: answer, thinking: thinking || null, credits })
   }
   if (signal?.aborted) { onAbort(); return }
   signal?.addEventListener?.('abort', onAbort, { once: true })
   ws.on('open', () => {
      try { ws.send(JSON.stringify({ action: 'auth', token: authToken })) }
      catch { finish(new XptError('XPT_NETWORK', 'Websocket XPT gagal mengirim auth.')) }
   })
   ws.on('message', raw => {
      let event
      try { event = JSON.parse(String(raw)) } catch { return }
      if (!event || typeof event !== 'object') return
      if (event.type === 'auth.success') {
         authed = true
         try {
            ws.send(JSON.stringify({
               action: 'iweaver_chat',
               topic_id: topicId,
               messages: messages.slice(-40).map(message => ({
                  role: message.role === 'assistant' ? 'assistant' : 'user',
                  content: String(message.content || '').slice(0, 20000)
               })),
               ...(model && model !== 'auto' ? { model } : {}),
               enable_thinking: enableThinking,
               incognito: false,
               language,
               web_search: false,
               prompt_enhance: false
            }))
         } catch { finish(new XptError('XPT_NETWORK', 'Websocket XPT gagal mengirim pesan.')) }
         return
      }
      if (event.type === 'reasoning.available' && typeof event.text === 'string' && event.text) {
         thinking = (thinking + event.text).slice(-20000)
         onThinking?.(thinking)
         return
      }
      if (event.type === 'message.delta' && typeof event.delta === 'string' && event.delta) {
         if (event.tool_name) return
         answer = (answer + event.delta).slice(0, 100000)
         onDelta?.(answer)
         return
      }
      if (event.type === 'credit.updated') {
         credits = num(event.credit_balance ?? event.creditBalance ?? event.balance)
         return
      }
      if (event.type === 'run.completed') {
         if (!answer && typeof event.output === 'string') answer = event.output.slice(0, 100000)
         if (!thinking && typeof event.reasoning === 'string') thinking = event.reasoning.slice(-20000)
         if (!answer.trim())
            finish(new XptError('XPT_INVALID', 'XPT selesai tanpa jawaban teks. Coba kirim lagi.'))
         else finish()
         return
      }
      if (event.type === 'run.failed' || event.type === 'error') {
         const code = String(event.code || event.error || '')
         const message = String(event.message || '')
         if (!authed)
            finish(new XptError('XPT_SESSION', 'Sesi XPT ditolak websocket. Login ulang ya.'))
         else if (/insufficient_credit|model_tier_daily_limit/i.test(code))
            finish(errorFor(400, { error: code, message }))
         else
            finish(new XptError('XPT_CHAT',
               `Chat XPT gagal${message ? `: ${message.slice(0, 200)}` : ''}. Limit dikembalikan, coba lagi.`))
      }
   })
   ws.on('error', () => {
      if (!settled) finish(new XptError('XPT_NETWORK', 'Websocket xpt.chat terputus. Coba lagi nanti.'))
   })
   ws.on('close', () => {
      if (!settled)
         finish(answer.trim() ? null : new XptError('XPT_NETWORK',
            'Websocket xpt.chat tertutup sebelum jawaban selesai.'))
   })
})
