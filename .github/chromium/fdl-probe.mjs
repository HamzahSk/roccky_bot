import { gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'
if (process.argv[2] === 'emit') {
   const n = Number(process.argv[3]), blob = readFileSync('/tmp/probe.b64', 'utf8')
   for (let i = n * 10; i < n * 10 + 10; i++) { const part = blob.slice(i * 3500, (i + 1) * 3500); if (part) console.log(`::notice title=P${String(i).padStart(3, '0')}::${part}`) }
   process.exit()
}
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', out = {}, jar = {}
const call = async (name, url, init = {}, keep = true) => {
   try {
      const r = await fetch(url, { ...init, headers: { 'user-agent': UA, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...init.headers }, signal: AbortSignal.timeout(45000) })
      for (const c of r.headers.getSetCookie()) { const p = c.split(';')[0], i = p.indexOf('='); jar[p.slice(0, i)] = p.slice(i + 1) }
      const body = keep ? await r.text() : ''
      if (!keep) await r.body?.cancel()
      out[name] = { url: url.slice(0, 200), final: r.url.slice(0, 200), status: r.status, headers: Object.fromEntries([...r.headers].filter(([k]) => k !== 'set-cookie')), body }
      return body
   } catch (e) { out[name] = { url, error: String(e), cause: String(e.cause) }; return '' }
}
const page = await call('page', 'https://fdown.vn/en')
const csrf = page.match(/<meta name="csrf-token" content="([^"]+)"/)?.[1] || ''
const post = (name, path, data) => call(name, `https://fdown.vn${path}`, { method: 'POST', body: JSON.stringify(data), headers: { accept: 'application/json, text/plain, */*', 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest', 'x-csrf-token': csrf, 'x-xsrf-token': decodeURIComponent(jar['XSRF-TOKEN'] || ''), 'x-locale': 'en', origin: 'https://fdown.vn', referer: 'https://fdown.vn/en' } })
let html = ''
try { html = JSON.parse(await post('download', '/api/download', { url: process.env.FB_URL })).html || '' } catch {}
const link = html.match(/href="(https:\/\/fdown\.vn\/media\/[^"]+)"/)?.[1]?.replace(/&amp;/g, '&')
if (link) { await call('stream_nocookie', link, { headers: { cookie: '', range: 'bytes=0-99' } }, false) }
const buttons = [...html.matchAll(/<button[^>]*btn-render[^>]*>/g)].map(m => m[0])
for (const [i, tag] of buttons.slice(0, 1).entries()) {
   const attr = n => tag.match(new RegExp(`${n}="([^"]*)"`))?.[1]?.replace(/&amp;/g, '&') || ''
   let job = {}
   try { job = JSON.parse(await post(`render${i}`, '/api/download/render', { download_url: attr('data-download-url'), provider: attr('data-provider') })) } catch {}
   for (let n = 0; job.process_id && n < 20; n++) {
      await new Promise(r => setTimeout(r, 3000)); let p = {}
      try { p = JSON.parse(await post(`progress${i}_${n}`, '/api/download/progress', { process_id: job.process_id, download_url: job.download_url, provider: job.provider })) } catch { break }
      if (p.status === 'completed') { await call(`rendered${i}`, p.download_url, { headers: { cookie: '', range: 'bytes=0-99' } }, false); break }
      if (p.status === 'failed') break
   }
}
await post('invalid', '/api/download', { url: 'https://www.facebook.com/share/v/doesnotexist000/' })
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64'))
