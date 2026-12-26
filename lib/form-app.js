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
