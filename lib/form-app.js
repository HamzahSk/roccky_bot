// Form pendaftaran mini app aiRich: token sesi HMAC sekali pakai,
// validasi data form, dan builder HTML yang ditanam di bubble WhatsApp.
// Token tidak memuat nomor HP/JID mentah — identitas diikat lewat hash
// HMAC dan peta sesi di memori bot (lib/form-relay-client.js).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const FORM_TOKEN_TTL_MS = 15 * 60 * 1000
export const FORM_INTERESTS = ['Teknologi', 'Game', 'Musik', 'Film & Anime', 'Olahraga', 'Kuliner', 'Lainnya']

const b64url = buffer => Buffer.from(buffer).toString('base64url')
const hmac = (secret, value) => createHmac('sha256', secret).update(value).digest()

export const formAppConfig = (raw = globalThis.formApp) => {
   const wsUrl = typeof raw?.wsUrl === 'string' ? raw.wsUrl.trim() : ''
   const secret = typeof raw?.secret === 'string' ? raw.secret : ''
   let url = null
   try { url = new URL(wsUrl) } catch { /* belum diatur */ }
   const urlOk = url && (url.protocol === 'wss:' || (url.protocol === 'ws:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
      && !url.username && !url.password
   const secretOk = secret.length >= 24 && !/ganti|placeholder|contoh/i.test(secret)
   return { wsUrl: urlOk ? url.href : '', secret: secretOk ? secret : '', configured: Boolean(urlOk && secretOk) }
}

// Trusted origin mini app: WebView aiRich default ber-origin opaque/null
// sehingga WebSocket/fetch gagal. Primitive HTML wajib membawa `url`
// (base origin https) + `trusted_sources` (host) supaya halaman dianggap
// berasal dari domain relay dan boleh membuka wss ke host yang sama.
// Diturunkan dari formApp.wsUrl, tidak pernah di-hardcode.
export const formAppOrigin = wsUrl => {
   let url
   try { url = new URL(wsUrl) } catch { return null }
   if (url.protocol === 'wss:') url.protocol = 'https:'
   else if (url.protocol === 'ws:') url.protocol = 'http:'
   else return null
   return { url: url.origin, host: url.host }
}

export const registrationHtmlPrimitive = ({ html, wsUrl }) => {
   const origin = formAppOrigin(wsUrl)
   if (!origin) throw new TypeError('wsUrl form tidak valid untuk trusted origin')
   return {
      payload: html,
      url: origin.url,
      trusted_sources: [origin.host],
      __typename: 'GenAIaeacdsnwHtmlPrimitive'
   }
}

export const identityHash = (secret, sender, chat) =>
   b64url(hmac(secret, `form-identity:${sender}\n${chat}`)).slice(0, 32)

export const createFormToken = ({ secret, sender, chat, now = Date.now(), ttlMs = FORM_TOKEN_TTL_MS, nonce = b64url(randomBytes(18)) }) => {
   const payload = { v: 1, exp: now + ttlMs, nonce, sub: identityHash(secret, sender, chat) }
   const body = b64url(JSON.stringify(payload))
   return { token: `v1.${body}.${b64url(hmac(secret, `form-token:${body}`))}`, payload }
}

export const verifyFormToken = (token, { secret, now = Date.now() } = {}) => {
   const parts = typeof token === 'string' ? token.split('.') : []
   if (parts.length !== 3 || parts[0] !== 'v1' || !secret) return { ok: false, reason: 'token tidak valid' }
   const expected = hmac(secret, `form-token:${parts[1]}`)
   let given
   try { given = Buffer.from(parts[2], 'base64url') } catch { return { ok: false, reason: 'token tidak valid' } }
   if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return { ok: false, reason: 'token tidak valid' }
   let payload
   try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) } catch {
      return { ok: false, reason: 'token tidak valid' }
   }
   if (payload?.v !== 1 || typeof payload.nonce !== 'string' || typeof payload.sub !== 'string'
      || !Number.isFinite(payload.exp))
      return { ok: false, reason: 'token tidak valid' }
   if (payload.exp <= now) return { ok: false, reason: 'token kedaluwarsa, minta form baru dengan .daftar' }
   return { ok: true, payload }
}

const cleanText = (value, max) => typeof value === 'string'
   ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
   : ''

export const validateRegistration = data => {
   if (!data || typeof data !== 'object' || Array.isArray(data))
      return { ok: false, reason: 'data form tidak valid' }
   const name = cleanText(data.name, 60)
   const city = cleanText(data.city, 60)
   const interest = cleanText(data.interest, 40)
   const note = cleanText(data.note, 300)
   const birthDate = cleanText(data.birthDate, 10)
   if (name.length < 2) return { ok: false, reason: 'nama wajib diisi (minimal 2 karakter)' }
   if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return { ok: false, reason: 'tanggal lahir wajib diisi' }
   const birth = new Date(`${birthDate}T00:00:00Z`)
   const age = (Date.now() - birth.getTime()) / (365.25 * 24 * 3600 * 1000)
   if (Number.isNaN(birth.getTime()) || age < 5 || age > 120)
      return { ok: false, reason: 'tanggal lahir tidak masuk akal' }
   if (!city) return { ok: false, reason: 'kota wajib diisi' }
   if (!FORM_INTERESTS.includes(interest)) return { ok: false, reason: 'pilih minat dari daftar' }
   return { ok: true, value: { name, birthDate, city, interest, note } }
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
   ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))

// HTML ringkas tanpa resource eksternal. Kanal keluar adalah WebSocket
// wss ke relay Worker; itu hanya jalan bila primitive membawa trusted
// origin (url + trusted_sources, lihat registrationHtmlPrimitive).
export const buildRegistrationHtml = ({ wsUrl, token }) => {
   const options = FORM_INTERESTS.map(item => `<option>${escapeHtml(item)}</option>`).join('')
   return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#0b141a;color:#e9edef}
#wrap{height:560px;overflow-y:auto;padding:16px}
h1{font-size:19px;margin:0 0 4px}p{font-size:13px;color:#8696a0;margin:0 0 14px}
label{display:block;font-size:13px;margin:12px 0 5px;color:#aebac1}
input,select,textarea{width:100%;padding:11px;border:1px solid #2a3942;border-radius:10px;background:#1f2c34;color:#e9edef;font-size:15px}
button{width:100%;margin-top:18px;padding:13px;border:0;border-radius:10px;background:#00a884;color:#fff;font-size:16px;font-weight:600}
button:disabled{opacity:.55}#status{margin-top:12px;font-size:14px;min-height:20px}
.ok{color:#25d366}.err{color:#f15c6d}
</style></head><body><div id="wrap">
<h1>📝 Form Pendaftaran</h1><p>Isi lalu kirim. Form berlaku 15 menit, sekali pakai.</p>
<form id="f">
<label>Nama lengkap</label><input id="name" maxlength="60" required autocomplete="name">
<label>Tanggal lahir</label><input id="birthDate" type="date" required>
<label>Kota</label><input id="city" maxlength="60" required>
<label>Minat</label><select id="interest">${options}</select>
<label>Catatan (opsional)</label><textarea id="note" maxlength="300" rows="3"></textarea>
<button id="btn" type="submit">Kirim pendaftaran</button>
<div id="status"></div></form></div>
<script>
var WS_URL=${JSON.stringify(wsUrl)},TOKEN=${JSON.stringify(token)};
var statusEl=document.getElementById('status'),btn=document.getElementById('btn');
function setStatus(text,cls){statusEl.textContent=text;statusEl.className=cls||''}
document.getElementById('f').addEventListener('submit',function(ev){
 ev.preventDefault();btn.disabled=true;
 // Diagnostik tahap: status + pesan timeout menyebut tahap terakhir
 // yang tercapai (handshake/auth/ack) supaya laporan kegagalan jelas.
 var stage='membuka koneksi';
 function setStage(next,text){stage=next;setStatus(text)}
 setStage('membuka koneksi','Membuka koneksi…');
 var data={name:document.getElementById('name').value,birthDate:document.getElementById('birthDate').value,
  city:document.getElementById('city').value,interest:document.getElementById('interest').value,
  note:document.getElementById('note').value};
 var ws,done=false,closeInfo='';
 var timer=setTimeout(function(){if(!done){done=true;btn.disabled=false;
  setStatus('Koneksi timeout di tahap: '+stage+'.'+
   (closeInfo?' ('+closeInfo+')':'')+' Coba lagi atau minta form baru.','err');
  try{ws.close()}catch(e){}}},20000);
 try{ws=new WebSocket(WS_URL)}catch(e){clearTimeout(timer);btn.disabled=false;
  setStatus('WebSocket tidak bisa dibuka di perangkat ini (tahap: '+stage+').','err');return}
 ws.onopen=function(){setStage('autentikasi','Terhubung, autentikasi…');
  ws.send(JSON.stringify({type:'auth',role:'form',token:TOKEN}))};
 ws.onmessage=function(msg){
  var m;try{m=JSON.parse(msg.data)}catch(e){return}
  if(m.type==='auth-ok'){setStage('menunggu konfirmasi bot','Mengirim…');
   ws.send(JSON.stringify({type:'submit',data:data}));return}
  if(m.type==='ack'||m.type==='error'){done=true;clearTimeout(timer);
   if(m.ok){setStatus('✅ '+(m.message||'Pendaftaran diterima.'),'ok')}
   else{btn.disabled=false;setStatus('❌ '+(m.message||'Gagal, coba lagi.'),'err')}
   try{ws.close()}catch(e){}}};
 ws.onerror=function(){/* detailnya datang lewat onclose (kode close) */};
 ws.onclose=function(ev){
  closeInfo='kode '+(ev&&ev.code?ev.code:'?')+(ev&&ev.reason?': '+ev.reason:'');
  if(!done){done=true;clearTimeout(timer);btn.disabled=false;
   setStatus('Koneksi gagal di tahap: '+stage+' ('+closeInfo+'). Periksa internet lalu coba lagi.','err')}};
});
</script></body></html>`
}

// ---------------------------------------------------------------------------
// Form native a2ui_form (form_message): jalur utama .daftar sejak mini app
// aiRich terbukti tidak bisa membuka WebSocket dari WebView WhatsApp live
// (2026-12-26, tiga bentuk payload gagal di handshake). Bentuk wire mengikuti
// elaina-baileys main terbaru (sendA2UIForm): interactiveMessage native flow
// 'form_message', messageParamsJson berisi payload a2ui_form versi 2.
// Fork 1.5.1 (pin SHA) punya helper resmi MB.sendA2UIForm, tapi biz
// node-nya stripped (tanpa quality_control/attrs gaya 1.4.7) dan form
// tetap tidak muncul live — sama seperti button sebelum biz node lama
// dikembalikan. Plugin kini mengirim lewat sendFormMessage
// (lib/functions/message.js): wire sama persis, biz node lengkap dengan
// native_flow v2 name=form_message. Payload dibangun di sini agar
// teruji offline.
// Jawaban balik sebagai interactiveResponseMessage
// .nativeFlowResponseMessage.paramsJson — tanpa Worker/config formApp.
export const REGISTRATION_FORM_TTL_MS = FORM_TOKEN_TTL_MS
export const A2UI_FORM_LIMITS = Object.freeze({
   formChildren: 3, choiceOptions: 100, inputFields: 5, inputFieldLength: 128
})

export const buildRegistrationFormPayload = () => ({
   version: '2',
   payload: {
      type: 'a2ui_form',
      data: {
         root: 'form',
         components: [
            { id: 'form', component: 'form', children: ['identitas', 'interest', 'catatan_step'] },
            {
               id: 'identitas', component: 'InputFields', label: 'Data diri',
               fields: [
                  { id: 'name', label: 'Nama lengkap', type: 'text', required: true },
                  { id: 'city', label: 'Kota', type: 'text', required: true },
                  { id: 'birthDate', label: 'Tanggal lahir (cth: 2000-01-31)', type: 'text', required: true }
               ]
            },
            {
               id: 'interest', component: 'ChoicePicker', variant: 'mutuallyExclusive',
               label: 'Minat utama kamu apa?',
               options: FORM_INTERESTS.map(title => ({ id: title, title })),
               allow_custom_answer: false
            },
            {
               id: 'catatan_step', component: 'InputFields', label: 'Catatan tambahan',
               fields: [
                  { id: 'note', label: 'Catatan (opsional)', type: 'text', required: false }
               ]
            }
         ]
      }
   }
})

// Opsi kirim form native: payload a2ui_form + body/button/footer.
export const registrationFormMessage = ({ button = 'Isi Form', text, footer } = {}) => ({
   body: text || '📝 *Form Pendaftaran*\nKetuk tombol di bawah untuk mengisi form (3 langkah singkat). Form berlaku 15 menit dan sekali pakai.',
   footer: footer || 'Jawabanmu langsung masuk ke bot.',
   button,
   payload: buildRegistrationFormPayload(),
   components: buildRegistrationFormPayload().payload.data.components,
   fallbackText: '📝 Form pendaftaran tidak tampil di perangkat ini. ' +
      'Daftar manual dengan format: .daftar Nama|Kota|2000-01-31|Minat|Catatan'
})

const isFormAnswers = value =>
   value !== null && typeof value === 'object' && !Array.isArray(value) &&
   Object.values(value).every(answer => typeof answer === 'string' ||
      (Array.isArray(answer) && answer.every(item => typeof item === 'string')))

// paramsJson jawaban form; Android membungkusnya sebagai
// { response: "<json string>" }.
export const parseA2UIFormAnswers = params => {
   let value = params
   if (typeof value === 'string') {
      try { value = JSON.parse(value) } catch { return undefined }
   }
   if (!isFormAnswers(value)) return undefined
   const keys = Object.keys(value)
   if (keys.length === 1 && keys[0] === 'response' && typeof value.response === 'string') {
      try {
         const inner = JSON.parse(value.response)
         if (isFormAnswers(inner)) return inner
      } catch { return value }
   }
   return value
}

const MONTHS_ID = {
   januari: 1, februari: 2, maret: 3, april: 4, mei: 5, juni: 6, juli: 7,
   agustus: 8, september: 9, oktober: 10, november: 11, desember: 12,
   jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, agu: 8, agt: 8,
   sep: 9, okt: 10, nov: 11, des: 12
}

// Tanggal lahir teks bebas: terima 2000-01-31, 31/01/2000, 31-1-2000,
// "31 Januari 2000". Hasil dinormalkan ke YYYY-MM-DD; null bila tidak masuk akal.
export const parseBirthDateLoose = raw => {
   const text = cleanText(raw, 40).toLowerCase()
   if (!text) return null
   let year, month, day
   let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/)
   if (match) [, year, month, day] = match.map(Number)
   else if ((match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/)))
      [, day, month, year] = match.map(Number)
   else if ((match = text.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/)) && MONTHS_ID[match[2]]) {
      day = Number(match[1]); month = MONTHS_ID[match[2]]; year = Number(match[3])
   } else return null
   const birth = new Date(Date.UTC(year, month - 1, day))
   if (birth.getUTCFullYear() !== year || birth.getUTCMonth() !== month - 1 || birth.getUTCDate() !== day)
      return null
   const age = (Date.now() - birth.getTime()) / (365.25 * 24 * 3600 * 1000)
   if (age < 5 || age > 120) return null
   const pad = value => String(value).padStart(2, '0')
   return `${year}-${pad(month)}-${pad(day)}`
}

const answerText = (answers, id, max) => {
   const value = answers?.[id]
   return cleanText(Array.isArray(value) ? value[0] : value, max)
}

export const validateNativeRegistration = answers => {
   if (!isFormAnswers(answers)) return { ok: false, reason: 'jawaban form tidak valid' }
   const name = answerText(answers, 'name', 60)
   const city = answerText(answers, 'city', 60)
   const interest = answerText(answers, 'interest', 40)
   const note = answerText(answers, 'note', A2UI_FORM_LIMITS.inputFieldLength)
   if (name.length < 2) return { ok: false, reason: 'nama wajib diisi (minimal 2 karakter)' }
   if (!city) return { ok: false, reason: 'kota wajib diisi' }
   const birthDate = parseBirthDateLoose(answerText(answers, 'birthDate', 40))
   if (!birthDate)
      return { ok: false, reason: 'tanggal lahir tidak terbaca, pakai format 2000-01-31' }
   if (!FORM_INTERESTS.includes(interest)) return { ok: false, reason: 'pilih minat dari daftar' }
   return { ok: true, value: { name, birthDate, city, interest, note } }
}

export const MAX_REGISTRATIONS = 500

export const storeRegistration = (setting, record) => {
   if (!setting || typeof setting !== 'object') return false
   if (!Array.isArray(setting.registrations)) setting.registrations = []
   setting.registrations.push(record)
   if (setting.registrations.length > MAX_REGISTRATIONS)
      setting.registrations.splice(0, setting.registrations.length - MAX_REGISTRATIONS)
   return true
}
