import { gzipSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import '../../config.js'
const out = {}
const slim = v => JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 300 ? x.slice(0, 300) + '…' + x.length : Array.isArray(x) && x.length > 8 ? x.slice(0, 8) : x)
const errs = e => { const l = []; for (let c = e; c && l.length < 4; c = c.cause) l.push(`${c.name}:${c.code || ''}:${c.message}`); return l }
const run = async (name, fn) => { const t = Date.now(); let r; try { r = { ok: true, v: slim(await Promise.race([fn(), new Promise((_, j) => setTimeout(() => j(new Error('probe timeout')), 200000))])) } } catch (e) { r = { ok: false, e: errs(e) } } out[name] = { ...r, ms: Date.now() - t } }
// Status, type, size and (for MP4) the coded dimensions and audio presence of the first and last bytes.
const check = async u => {
   const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } }), b = Buffer.from(await r.arrayBuffer().catch(() => new ArrayBuffer())), o = [r.status, r.headers.get('content-type'), b.length]
   for (const c of ['avc1', 'hvc1', 'vp09', 'av01']) { const i = b.lastIndexOf(c); for (let p = b.indexOf(c); p >= 0; p = b.indexOf(c, p + 1)) { const w = b.readUInt16BE(p + 28), h = b.readUInt16BE(p + 30); if (w > 99 && w < 8000 && h > 99 && h < 8000) { o.push(`${c} ${w}x${h}`); break } } if (i < 0) continue }
   o.push(b.includes('mp4a') ? 'audio' : 'noaudio', b.subarray(0, 12).toString('latin1').replace(/[^ -~]/g, '.'))
   return o
}
const D = await import('../../lib/scrapers/downloader.js')
const dl = (n, u, o) => run(n, async () => { const r = await (/youtu/.test(u) ? D.resolveYouTubeDownload(u, o) : D.resolveSocialDownload(u, o)), list = r.media || [{ url: r.downloadUrl, format: r.format, quality: r.quality }]; return { src: r.source, title: r.title, dur: r.duration, by: r.uploader, opt: r.options?.map(x => x.formatId), n: list.length, media: await Promise.all(list.slice(0, 3).map(async x => [x.type, x.format, x.quality, ...await check(x.url)])) } })
const IG = 'https://www.instagram.com/', FB = 'https://www.facebook.com/', Y = 'https://www.youtube.com/watch?v='
const W = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const nav = { 'user-agent': W, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-user': '?1', 'upgrade-insecure-requests': '1' }
for (const [n, ph, wait] of [['nav', nav, 0], ['navwait', nav, 3000], ['plain', { 'user-agent': W }, 3000], ['nav2', nav, 0]]) await run('y2.' + n, async () => { const pr = await fetch('https://y2-mate.sc/', { headers: ph }), h = await pr.text(), t = h.match(/token='([^']+)'/)[1]; await new Promise(r => setTimeout(r, wait)); const r = await fetch(`https://eta.etacloud.org/api/v1/init?_=${Date.now()}`, { headers: { 'user-agent': W, origin: 'https://y2-mate.sc', referer: 'https://y2-mate.sc/', 'x-init-token': t } }); return { t, now: Date.now(), h: Object.fromEntries([...pr.headers].filter(([k]) => /cache|age|date|cf-ray/.test(k))), s: r.status, rh: Object.fromEntries([...r.headers].filter(([k]) => /server|cf-|x-/.test(k))), b: (await r.text()).slice(0, 80) } })
await run('ip', async () => { const r = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text(); return r.match(/(?:loc|colo)=\w+/g) })
for (const u of ['share/v/17n6DAqTfJ/', 'reel/2224977884594882', 'watch/?v=2224977884594882']) await run('fb.' + u, async () => { const r = await fetch(FB + u, { headers: nav }), h = await r.text(); const c = k => (h.match(new RegExp(k, 'g')) || []).length; const err = [...h.matchAll(/"(?:message|summary|description|title|text)":"([^"]{10,160})"/g)].map(x => x[1]); return { u: r.url.slice(0, 90), l: h.length, n: ['browser_native', 'videoDelivery', 'playback_video', 'base_url', 'login', 'CometErrorRoot', 'age_gat', 'geo', 'error', '2224977884594882', 'progressive_url', 'unavailable', 'video_owner'].map(k => k + ':' + c(k)).join(' '), ctx: h.split('2224977884594882').slice(1, 9).map((x, i, z) => x.slice(0, 80)), err: err.slice(0, 8), root: [...h.matchAll(/"rootView":\{[^]{0,200}/g)].map(x => x[0]).slice(0, 2) } })
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
