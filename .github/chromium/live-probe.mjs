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
const L = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
const raw = (n, ua) => run('raw.' + n, async () => { const h = await (await fetch('https://y2-mate.sc/', { headers: { 'user-agent': ua } })).text(), t = h.match(/token='([^']+)'/)[1]; const r = await fetch(`https://eta.etacloud.org/api/v1/init?_=${Date.now()}`, { headers: { 'user-agent': ua, origin: 'https://y2-mate.sc', referer: 'https://y2-mate.sc/', 'x-init-token': t } }); return [r.status, t, (await r.text()).slice(0, 60)] })
const { y2mate } = await import('../../lib/scrapers/y2mate.js')
const mod = (n, v, format) => run('mod.' + n, async () => { const st = []; try { const r = await y2mate(Y + v, { format, onProgress: e => st.push(e.stage) }); return [r.title, await check(r.downloadUrl), st.join()] } catch (e) { e.message += ' @' + st.join(); throw e } })
await run('ip', async () => { const r = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text(); return r.match(/(?:loc|colo|ip)=[\w.:]+/g) })
await raw('L', L); await raw('W', W); await mod('zoo.mp3', 'jNQXAC9IVRw', 'mp3'); await mod('zoo.mp4', 'jNQXAC9IVRw', 'mp4'); await mod('dq.mp3', 'dQw4w9WgXcQ', 'mp3'); await raw('L2', L)
const { ytDownloaderHub: H } = await import('../../lib/scrapers/ytdownloaderhub.js')
await run('hub.info', async () => { const r = await H.info(Y + 'aqz-KE-bpKQ'); return r.options.map(o => [o.formatId, o.kind, o.quality, o.ext].join('|')).join(' ') })
await run('hub.720', async () => { const st = [], t = Date.now(); try { const r = await H.download(Y + 'aqz-KE-bpKQ', undefined, { type: 'video', format: 'mp4', quality: '720p', onProgress: p => st.push([Math.round((Date.now() - t) / 1000), p.status, p.stage, p.progress].join('|')) }); return [st.slice(-3), await check(r.downloadUrl)] } catch (e) { e.message += st.slice(-4).join(' '); throw e } })
await dl('yt.dq360', Y + 'dQw4w9WgXcQ', { type: 'video', quality: '360p' }); await dl('yt.short', 'https://youtu.be/dQw4w9WgXcQ', { type: 'audio' })
await dl('fb.miss', FB + 'share/v/17n6DAqTfJ/'); await dl('fb.hi', FB + 'share/v/1CEcqKVKnv/', { quality: 'highest' })
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
