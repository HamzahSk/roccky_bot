import { gzipSync } from 'node:zlib'
import '../../config.js'
const out = {}
const slim = v => JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 220 ? x.slice(0, 220) + '…' + x.length : Array.isArray(x) && x.length > 12 ? x.slice(0, 12) : x)
const errs = e => { const l = []; for (let c = e; c && l.length < 5; c = c.cause) l.push(`${c.name}:${c.code || ''}:${c.message}`); return l }
const log = []
const realFetch = globalThis.fetch
globalThis.fetch = async (u, i) => { const row = { u: String(u?.url || u).slice(0, 160), m: i?.method }; log.push(row); try { const r = await realFetch(u, i); row.s = r.status; row.t = r.headers.get('content-type'); if (r.status >= 400) row.b = (await r.clone().text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300); return r } catch (e) { row.e = String(e.message) + ' ' + String(e.cause || ''); throw e } }
const run = async (name, fn) => { log.length = 0; const t = Date.now(); let r; try { r = { ok: true, v: slim(await Promise.race([fn(), new Promise((_, j) => setTimeout(() => j(new Error('probe timeout')), 100000))])) } } catch (e) { r = { ok: false, e: errs(e) } } out[name] = { ...r, ms: Date.now() - t, log: log.slice(0, 14).map(x => ({ ...x })) } }
const S = '../../lib/scrapers/'
const m = Object.fromEntries(await Promise.all(['real-y2mate', 'y2mate', 'vidsave', 'youtube-toolkit', 'ytdownloaderhub', 'fdownloader', 'fdown', 'reels', 'spotisaver', 'savetik', 'aio', 'imagetools', 'downloader', 'search'].map(async n => [n, await import(`${S}${n}.js`)])))
const { nexray, nekolabs } = await import('../../lib/request.js')
const U = { yt: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', fb: 'https://www.facebook.com/share/v/1CEcqKVKnv/', fb2: 'https://www.facebook.com/reel/1195289147628387', ig: 'https://www.instagram.com/reel/Chunk8-jurw/', tw: 'https://x.com/starwars/status/665052190608723968', pin: 'https://www.pinterest.com/pin/664281013778109217/', rd: 'https://www.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/', tt: 'https://www.tiktok.com/@leenabhushan/video/6748451240264420610', sp: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' }
await run('y2.search', () => m['real-y2mate'].realY2mate.search('lofi'))
await run('y2.info', () => m['real-y2mate'].realY2mate.videoInfo(U.yt))
await run('y2.mp3', () => m['real-y2mate'].realY2mate.resolve(U.yt, { type: 'audio' }))
await run('y2.mp4', () => m['real-y2mate'].realY2mate.resolve(U.yt, { type: 'video', quality: '360p' }))
await run('y2mate.gs', () => m.y2mate.y2mate(U.yt, { timeoutMs: 60000 }))
await run('vidsave.mp3', () => m.vidsave.vidSave(U.yt, { type: 'audio' }))
await run('vidsave.mp4', () => m.vidsave.vidSave(U.yt, { type: 'video', quality: '360' }))
await run('toolkit', () => m['youtube-toolkit'].youtubeToolkit(U.yt, { quality: '360' }))
const hub = m.ytdownloaderhub.ytDownloaderHub
await run('hub.health', () => hub.health())
for (const k of ['yt', 'fb', 'fb2', 'ig', 'tw', 'pin', 'rd']) await run(`hub.${k}`, () => hub.info(U[k]))
await run('hub.dl.tw', () => hub.download(U.tw, undefined, { type: 'video' }))
await run('fdownloader', () => m.fdownloader.fDownloader.info(U.fb))
await run('fdown', () => m.fdown.fdown.info(U.fb))
await run('reelsvideo', () => m.reels.reelsvideo(U.ig))
await run('tikwm', () => m.reels.tikwm(U.tt))
await run('spotisaver', () => m.spotisaver.spotisaver(U.sp))
await run('savetik', () => m.savetik.getTikTokVideo(U.tt))
await run('aio', () => m.aio.socialDl(U.tw))
await run('meloboom', () => m.search.meloboom('love'))
await run('stickerly', () => m.search.stickerLy('cat'))
await run('imagetools.rd', () => m.imagetools.extractImages(U.rd))
await run('imagetools.pin', () => m.imagetools.extractImages(U.pin))
await run('nexray.tw', () => nexray('downloader/twitter', { url: U.tw }))
await run('nexray.fb', () => nexray('downloader/facebook', { url: U.fb }))
await run('nekolabs.pin', () => nekolabs('downloader/pinterest', { url: U.pin }))
const D = m.downloader
for (const k of ['fb', 'ig', 'tw', 'pin', 'rd', 'tt']) await run(`resolve.${k}`, async () => { const r = await D.resolveSocialDownload(U[k]); const u = r.media[0].url, x = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } }); await x.body?.cancel(); return { r, s: x.status, ct: x.headers.get('content-type') } })
await run('resolve.yt.mp3', () => D.resolveYouTubeDownload(U.yt, { type: 'audio' }))
await run('resolve.yt.mp4', () => D.resolveYouTubeDownload(U.yt, { type: 'video' }))
// Facebook's own public pages
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const nav = { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-user': '?1', 'upgrade-insecure-requests': '1' }
for (const k of ['fb', 'fb2']) await run(`direct.${k}`, async () => {
   const r = await fetch(U[k], { headers: nav }), b = await r.text(), at = []
   for (const x of b.matchAll(/"(browser_native_(?:hd|sd)_url|playable_url(?:_quality_hd)?|progressive_url|dash_manifest_url|base_url)":(null|"[^"]{0,90})/g)) at.push(x[0])
   return { url: r.url, s: r.status, len: b.length, title: b.match(/<title>([^<]*)/)?.[1], og: b.match(/og:(?:title|video|image)"[^>]*/g)?.slice(0, 4), at: at.slice(0, 12), n: at.length, keys: [...new Set([...b.matchAll(/"([a-z_]*(?:hd|sd|playable|dash|progressive)[a-z_]*)":/g)].map(x => x[1]))].slice(0, 40), ctx: b.slice(Math.max(0, b.indexOf('progressive_url') - 700), b.indexOf('progressive_url') + 100) }
})
const blob = gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')
const { writeFileSync } = await import('node:fs'); writeFileSync('/tmp/probe.b64', blob); process.exit(0)
