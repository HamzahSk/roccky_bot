import { gzipSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import '../../config.js'
const out = {}
const slim = v => JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 90 ? x.slice(0, 90) + '…' + x.length : Array.isArray(x) && x.length > 8 ? x.slice(0, 8) : x)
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
const W = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', L = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
for (const [n, pageUa, apiUa, extra] of [['same', L, L, {}], ['win', W, W, {}], ['winslash', W, W, { referer: 'https://y2-mate.sc/' }], ['mixed', W, L, {}], ['lang', L, L, { 'accept-language': 'en-US,en;q=0.9' }]]) await run('y2.' + n, async () => { const pr = await fetch('https://y2-mate.sc/', { headers: { 'user-agent': pageUa } }), h = await pr.text(), t = h.match(/\btoken\s*=\s*['"]([^'"]+)['"]/)?.[1]; const r = await fetch(`https://eta.etacloud.org/api/v1/init?_=${Date.now()}`, { headers: { 'user-agent': apiUa, origin: 'https://y2-mate.sc', referer: 'https://y2-mate.sc/', 'x-init-token': t, ...extra } }); return { p: pr.status, all: [...h.matchAll(/token\s*=\s*.{0,60}/g)].map(x => x[0]), s: r.status, ck: pr.headers.getSetCookie().length, b: (await r.text()).slice(0, 80) } })
await run('fb.miss', async () => { const r = await fetch(FB + 'share/v/17n6DAqTfJ/', { headers: { 'user-agent': W, accept: 'text/html', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' } }), h = await r.text(); return { u: r.url, l: h.length, t: h.match(/<title>([^<]*)/)?.[1], og: h.match(/og:title" content="([^"]*)/)?.[1] } })
await dl('fb.reel', FB + 'reel/1195289147628387'); await dl('fb.audio', FB + 'share/v/1CEcqKVKnv/', { type: 'audio', format: 'mp3' })
await dl('ig.old', IG + 'p/CK0tLXyAzEI/')
await dl('rd.hls', 'https://www.reddit.com/r/Unexpected/comments/1cl9h0u/the_insurance_claim_will_be_interesting/')
await dl('yt.mp3', Y + 'jNQXAC9IVRw', { type: 'audio' }); await dl('yt.mp4', Y + 'jNQXAC9IVRw', { type: 'video' }); await dl('yt.360', Y + 'jNQXAC9IVRw', { type: 'video', quality: '360p' }); await dl('yt.hd', Y + 'aqz-KE-bpKQ', { type: 'video', quality: '720p' })
const { ytDownloaderHub: H } = await import('../../lib/scrapers/ytdownloaderhub.js')
await run('hub.yt', async () => { const r = await H.download(Y + 'jNQXAC9IVRw', undefined, { type: 'audio', format: 'mp3' }); return [r, await check(r.downloadUrl)] })
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
