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
const IG = 'https://www.instagram.com/', FB = 'https://www.facebook.com/'
await dl('fb.share', FB + 'share/v/1CEcqKVKnv/'); await dl('fb.share2', FB + 'share/v/17n6DAqTfJ/'); await dl('fb.reel', FB + 'reel/1195289147628387'); await dl('fb.360', FB + 'reel/1195289147628387', { quality: '360p' }); await dl('fb.audio', FB + 'reel/1195289147628387', { type: 'audio', format: 'mp3' })
await dl('fb.watch', FB + 'watch/?v=647537299265662'); await dl('fb.page', FB + 'cnn/videos/10155529876156509/'); await dl('fb.1080', FB + 'share/v/1CEcqKVKnv/', { quality: '1080p' }); await dl('fb.none', FB + 'reel/100000000000001')
await dl('ig.reel', IG + 'reel/Chunk8-jurw/'); await dl('ig.album', IG + 'p/BQ0eAlwhDrw/'); await dl('ig.old', IG + 'p/CK0tLXyAzEI/'); await dl('ig.none', IG + 'p/AAAAAAAAAAA/')
const I = await import('../../lib/scrapers/instagram.js')
await dl('tw.video', 'https://x.com/CaptainAmerica/status/719944021058060289'); await dl('tw.t.co', 'https://t.co/Zgzhvix8ES'); await dl('tw.low', 'https://twitter.com/i/status/1790637656616943991', { quality: '360p' }); await dl('tw.sample', 'https://twitter.com/mosidik/status/1475812845249957889?s=20'); await dl('tw.audio', 'https://x.com/historyinmemes/status/1790637656616943991', { type: 'audio' })
await dl('pin.short', 'https://pin.it/5fXaAWE'); await dl('pin.video', 'https://www.pinterest.com/pin/664281013778109217/'); await dl('pin.image', 'https://id.pinterest.com/pin/99360735500167749/')
await dl('rd.image', 'https://www.reddit.com/r/pics/comments/haucpf/ive_found_a_few_funny_memories_during_lockdown/'); await dl('rd.gallery', 'https://www.reddit.com/r/pics/comments/hrrh23/test/'); await dl('rd.video', 'https://www.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/'); await dl('rd.noslug', 'https://www.reddit.com/r/pics/comments/haucpf')
await dl('rd.hls', 'https://www.reddit.com/r/Unexpected/comments/1cl9h0u/the_insurance_claim_will_be_interesting/')
await dl('tt', 'https://www.tiktok.com/@tiktok/video/7106594312292453675'); await dl('tt.audio', 'https://www.tiktok.com/@tiktok/video/7106594312292453675', { type: 'audio' }); await run('tt.fallback', () => D.resolveTikTok('https://www.tiktok.com/@tiktok/video/7106594312292453675', { providers: { tiktok: () => { throw new Error('x') } } }))
const Y = 'https://www.youtube.com/watch?v='
await dl('yt.mp3', Y + 'jNQXAC9IVRw', { type: 'audio' }); await dl('yt.mp4', Y + 'jNQXAC9IVRw', { type: 'video' }); await dl('yt.hd.mp4', Y + 'aqz-KE-bpKQ', { type: 'video' }); await dl('yt.360', Y + 'jNQXAC9IVRw', { type: 'video', quality: '360p' })
const { y2mate } = await import('../../lib/scrapers/y2mate.js')
await run('y2.dq', async () => { const r = await y2mate(Y + 'dQw4w9WgXcQ', { format: 'mp4' }); return [r.title, await check(r.downloadUrl)] })
for (const [n, u] of [['fb', FB + 'reel/1195289147628387'], ['ig', IG + 'reel/Chunk8-jurw/'], ['tw', 'https://x.com/a/status/1790637656616943991'], ['rd', 'https://www.reddit.com/r/pics/comments/hrrh23/test/'], ['yt', Y + 'jNQXAC9IVRw']]) await run('info.' + n, () => D.getSocialDownloadInfo(u))
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')); process.exit(0)
