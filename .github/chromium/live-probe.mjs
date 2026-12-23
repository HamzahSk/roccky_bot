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
const one = (n, f) => run(n, async () => { const d = await f(); return [d, await check(d.downloadUrl || d.media[0].url)] })
const { mediafire } = await import('../../lib/scrapers/mediafire.js'), { googleDrive } = await import('../../lib/scrapers/google-drive.js'), { videy } = await import('../../lib/scrapers/videy.js'), { capcut } = await import('../../lib/scrapers/capcut.js'), { douyin } = await import('../../lib/scrapers/douyin.js')
await one('mf', () => mediafire('https://www.mediafire.com/file/1fqjqg7e8e2v3ao/YOWA.v8.87_By.SamMods.apk/file/')); await one('mf.bad', () => mediafire('https://www.mediafire.com/file/zzzzzzzzzzzzzzz/a.zip/file'))
await one('gd', () => googleDrive('https://drive.google.com/file/d/0B9P1L--7Wd2vU3VUVlFnbTgtS2c/view')); await run('gd.big', async () => { const d = await googleDrive('https://drive.google.com/uc?id=1l_5RK28JRL19wpT22B-DY9We3TVXnnQQ'), r = await fetch(d.downloadUrl); const o = [r.status, r.headers.get('content-type'), r.headers.get('content-length'), r.headers.get('content-disposition')]; await r.body.cancel(); return [d, o] }); await one('gd.private', () => googleDrive('https://drive.google.com/file/d/1YTD7Ymux9puFNqu__5WPlYdFZHcGI3Wz/view'))
await one('vd', () => videy('https://videy.co/v?id=7ZH1ZRIF')); await one('vd.bad', () => videy('https://videy.co/v?id=zzzzzzz1'))
await one('cc', () => capcut('https://www.capcut.com/watch/7178705274797067521?use_new_ui=0&template_id=7178705274797067521')); await one('cc.bad', () => capcut('https://www.capcut.com/template-detail/1178705274797067529'))
await one('dy.short', () => douyin('https://v.douyin.com/if894Bb/')); await one('dy.www', () => douyin('https://www.douyin.com/video/6961737553342991651')); await one('dy.gone', () => douyin('https://www.douyin.com/video/7298145681699622182'))
await dl('yt.hd', Y + '9bZkp7q19f0', { type: 'video', quality: '720p' }); await dl('yt.mp3', Y + '9bZkp7q19f0', { type: 'audio' })
await dl('tw', 'https://x.com/SpaceX/status/1845442658397049011', {}); await dl('tt', 'https://www.tiktok.com/@scout2015/video/6718335390845095173', {})
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
