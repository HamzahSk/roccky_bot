import { gzipSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import '../../config.js'
const out = {}
const slim = v => JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 300 ? x.slice(0, 300) + '…' + x.length : Array.isArray(x) && x.length > 14 ? x.slice(0, 14) : x)
const errs = e => { const l = []; for (let c = e; c && l.length < 4; c = c.cause) l.push(`${c.name}:${c.code || ''}:${c.message}`); return l }
const run = async (name, fn) => { const t = Date.now(); let r; try { r = { ok: true, v: slim(await Promise.race([fn(), new Promise((_, j) => setTimeout(() => j(new Error('probe timeout')), 420000))])) } } catch (e) { r = { ok: false, e: errs(e) } } out[name] = { ...r, ms: Date.now() - t } }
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
const { ytDownloaderHub: H, ytDownloaderHubStart: start, ytDownloaderHubJob: job } = await import('../../lib/scrapers/ytdownloaderhub.js')
const time = (n, v, quality, type = 'video') => run(n, async () => { const t = Date.now(), log = [], sec = () => Math.round((Date.now() - t) / 1000); const i = await H.info(Y + v), f = H.selectFormat(i.options, { type, quality }); log.push([sec(), f.formatId, f.filesizeMb].join('|')); let j = await start(Y + v, f.formatId), last; while (sec() < 360 && !['completed', 'failed', 'expired', 'cancelled'].includes(j.status)) { const k = [j.status, j.stage, j.queuePosition].join('|'); if (k !== last) { log.push(sec() + '|' + k); last = k } await new Promise(r => setTimeout(r, 2500)); j = await job(j.id) } log.push([sec(), j.status, j.progress, j.error, j.filesizeMb].join('|')); return log })
await Promise.all([time('h.gang720', '9bZkp7q19f0', '720p'), raw('L', L)]); await time('h.dq360', 'dQw4w9WgXcQ', '360p'); await time('h.new720', 'kJQP7kiw5Fk', '720p'); await time('h.gang.again', '9bZkp7q19f0', '720p')
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
