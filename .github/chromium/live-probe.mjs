import { gzipSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import '../../config.js'
const out = {}
const slim = v => JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 300 ? x.slice(0, 300) + '…' + x.length : Array.isArray(x) && x.length > 14 ? x.slice(0, 14) : x)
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
const L = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
const raw = (n, ua) => run('raw.' + n, async () => { const h = await (await fetch('https://y2-mate.sc/', { headers: { 'user-agent': ua } })).text(), t = h.match(/token='([^']+)'/)[1]; const r = await fetch(`https://eta.etacloud.org/api/v1/init?_=${Date.now()}`, { headers: { 'user-agent': ua, origin: 'https://y2-mate.sc', referer: 'https://y2-mate.sc/', 'x-init-token': t } }); return [r.status, t, (await r.text()).slice(0, 60)] })
const { y2mate } = await import('../../lib/scrapers/y2mate.js')
const mod = (n, v, format) => run('mod.' + n, async () => { const st = []; try { const r = await y2mate(Y + v, { format, onProgress: e => st.push(e.stage) }); return [r.title, await check(r.downloadUrl), st.join()] } catch (e) { e.message += ' @' + st.join(); throw e } })
await run('ip', async () => { const r = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text(); return r.match(/(?:loc|colo|ip)=[\w.:]+/g) })
const M = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'
const page = async (u, h = nav) => { const r = await fetch(u, { headers: h }); return { r, h: await r.text() } }
const around = (h, re, n = 160) => [...h.matchAll(re)].slice(0, 5).map(m => h.slice(Math.max(0, m.index - 60), m.index + n))
const walk = (v, f, p = '') => { if (!v || typeof v !== 'object') return; f(v, p); for (const k in v) walk(v[k], f, p + '.' + k) }
const brief = o => Object.entries(o).map(([k, v]) => `${k}=${typeof v === 'object' ? (Array.isArray(v) ? '[' + v.length + ']' : '{}') : String(v).slice(0, 70)}`)
for (const [n, u] of [['cc', 'https://www.capcut.com/template-detail/7178705274797067521'], ['cc.share', 'https://www.capcut.com/t/Zs8RqH5pQ/'], ['cc.bad', 'https://www.capcut.com/template-detail/1178705274797067529']]) await run(n, async () => { const { r, h } = await page(u); const o = [r.status, r.url, h.match(/<video[^>]*>/)?.[0]]; const d = JSON.parse(h.match(/id="__MODERN_ROUTER_DATA__"[^>]*>([^]*?)<\/script>/)?.[1] || '{}'); walk(d, (v, p) => { if (Object.entries(v).some(([k, x]) => /video_?url/i.test(k) && typeof x === 'string') && !/\.\d+$/.test(p)) o.push([p, brief(v).join(' ; ').slice(0, 290), brief(v).join(' ; ').slice(290, 580), brief(v).join(' ; ').slice(580, 870)]) }); return o.slice(0, 7) })
for (const [n, u] of [['dy', 'https://www.iesdouyin.com/share/video/6961737553342991651/'], ['dy.gone', 'https://www.iesdouyin.com/share/video/7298145681699622182/'], ['dy.www', 'https://www.douyin.com/video/6961737553342991651'], ['dy.note', 'https://www.iesdouyin.com/share/note/7298145681699622182/']]) await run(n, async () => { const { r, h } = await page(u, { ...nav, 'user-agent': M }); const d = JSON.parse(h.match(/window\._ROUTER_DATA\s*=\s*([^]*?)<\/script>/)?.[1].trim().replace(/;$/, '') || '{}'); const o = [r.status, r.url.slice(0, 120), Object.keys(d.loaderData || {})]; for (const [k, v] of Object.entries(d.loaderData || {})) if (v?.videoInfoRes) { o.push(k, brief(v.videoInfoRes).join(' ; '), JSON.stringify(v.videoInfoRes.filter_list || null).slice(0, 280)); const i = v.videoInfoRes.item_list?.[0]; if (i) { o.push(brief(i).join(' ; ').slice(0, 295), brief(i.video || {}).join(' ; ').slice(0, 295), JSON.stringify(i.music || null).slice(0, 295)); const pu = i.video?.play_addr?.url_list?.[0]; for (const x of [pu, pu?.replace('/playwm/', '/play/')]) if (x) o.push(await check(x).then(z => z.join(), e => String(e))) } } return o.slice(0, 14) })
await run('vd.new', async () => { const { h } = await page('https://videy.co/v?id=7ZH1ZRIF'); return h.match(/<script[^]*?<\/script>|<video[^>]*>|<source[^>]*>/g)?.map(x => x.slice(0, 290)) })
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
