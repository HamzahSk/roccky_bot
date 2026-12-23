import { gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
if (process.argv[2] === 'emit') {
   const n = Number(process.argv[3]), blob = readFileSync('/tmp/probe.b64', 'utf8')
   for (let i = n * 10; i < n * 10 + 10; i++) { const part = blob.slice(i * 3500, (i + 1) * 3500); if (part) console.log(`::notice title=P${String(i).padStart(3, '0')}::${part}`) }
   process.exit()
}
const out = {}, target = process.env.FB_URL
const get = async (name, url, init = {}) => {
   try {
      const r = await fetch(url, { ...init, headers: { 'user-agent': UA, ...init.headers }, signal: AbortSignal.timeout(40000) })
      const body = await r.text(); out[name] = { url, final: r.url, status: r.status, type: r.headers.get('content-type'), cookies: r.headers.getSetCookie?.().map(c => c.split('=')[0]), body }
      return body
   } catch (e) { out[name] = { url, error: String(e), cause: String(e.cause) }; return '' }
}
const post = (name, url, data) => get(name, url, { method: 'POST', body: new URLSearchParams(data), headers: { origin: 'https://fdownloader.net', referer: 'https://fdownloader.net/en', 'x-requested-with': 'XMLHttpRequest', accept: '*/*' } })
const page = await get('page', 'https://fdownloader.net/en')
await get('private', 'https://fdownloader.net/en/download-private-video')
for (const [i, m] of [...page.matchAll(/<script[^>]+src="([^"]+)"/g)].entries()) { const u = new URL(m[1].replace(/&amp;/g, '&'), 'https://fdownloader.net/en'); if (/fdownloader\.net$/.test(u.hostname) && !/jquery/i.test(u.pathname)) await get('js' + i, u.href) }
const v = name => page.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`))?.[1] || ''
let verify = {}; const raw = await post('verify', 'https://fdownloader.net/api/userverify', { url: target }); try { verify = JSON.parse(raw) } catch {}
const base = { k_exp: v('k_exp'), k_token: v('k_token'), q: target, html: '', lang: 'en', web: 'fdownloader.net', v: 'v2', w: '' }
const search = v('k_url_search') || 'https://v3.fdownloader.net/api/ajaxSearch'
await post('search', search, { ...base, cftoken: verify.token || '' })
await post('search_nocf', search, { ...base, cftoken: '' })
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64'))
