import { gzipSync } from 'node:zlib'
import '../../config.js'
const out = {}
const slim = v => JSON.stringify(v, (k, x) => typeof x === 'string' && x.length > 220 ? x.slice(0, 220) + '…' + x.length : Array.isArray(x) && x.length > 12 ? x.slice(0, 12) : x)
const errs = e => { const l = []; for (let c = e; c && l.length < 5; c = c.cause) l.push(`${c.name}:${c.code || ''}:${c.message}`); return l }
const log = []
const realFetch = globalThis.fetch
globalThis.fetch = async (u, i) => { const row = { u: String(u?.url || u).slice(0, 160), m: i?.method }; log.push(row); try { const r = await realFetch(u, i); row.s = r.status; row.t = r.headers.get('content-type'); if (r.status >= 400) row.b = (await r.clone().text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300); return r } catch (e) { row.e = String(e.message) + ' ' + String(e.cause || ''); throw e } }
const run = async (name, fn) => { log.length = 0; const t = Date.now(); let r; try { r = { ok: true, v: slim(await Promise.race([fn(), new Promise((_, j) => setTimeout(() => j(new Error('probe timeout')), 100000))])) } } catch (e) { r = { ok: false, e: errs(e) } } out[name] = { ...r, ms: Date.now() - t, log: log.slice(0, 3).map(x => ({ ...x })) } }
const S = '../../lib/scrapers/'
const m = Object.fromEntries(await Promise.all(['real-y2mate', 'y2mate', 'vidsave', 'youtube-toolkit', 'ytdownloaderhub', 'fdownloader', 'fdown', 'reels', 'spotisaver', 'savetik', 'aio', 'imagetools', 'downloader', 'search'].map(async n => [n, await import(`${S}${n}.js`)])))
const { nexray, nekolabs } = await import('../../lib/request.js')
const U = { yt: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', fb: 'https://www.facebook.com/share/v/1CEcqKVKnv/', fb2: 'https://www.facebook.com/reel/1195289147628387', ig: 'https://www.instagram.com/reel/Chunk8-jurw/', tw: 'https://x.com/starwars/status/665052190608723968', pin: 'https://www.pinterest.com/pin/664281013778109217/', rd: 'https://www.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/', tt: 'https://www.tiktok.com/@leenabhushan/video/6748451240264420610', sp: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' }

const hub = m.ytdownloaderhub.ytDownloaderHub
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const nav = { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-user': '?1', 'upgrade-insecure-requests': '1' }
const raw = {}
const page = async (k, u, o = {}, max = 6000) => run(k, async () => { const r = await fetch(u, { headers: nav, ...o }), b = await r.text(); raw[k] = b.slice(0, max); return { url: r.url, s: r.status, len: b.length, title: b.match(/<title>([^<]*)/)?.[1] } })
const head = async u => { const x = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } }); await x.body?.cancel(); return [x.status, x.headers.get('content-type'), x.headers.get('content-length')] }
const around = (b, re, pre = 100, post = 500, n = 2) => [...b.matchAll(re)].slice(0, n).map(x => b.slice(Math.max(0, x.index - pre), x.index + post))

const jsons = b => [...b.matchAll(/<script type="application\/json"[^>]*>([^]*?)<\/script>/g)].flatMap(x => { try { return [JSON.parse(x[1])] } catch { return [] } })
const walk = (v, f, path = '') => { if (!v || typeof v !== 'object') return; f(v, path); for (const [k, x] of Object.entries(v)) walk(x, f, Array.isArray(v) ? path + '[]' : path + '.' + k) }
const shape = (o, d = 1) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, v && typeof v === 'object' ? (d ? shape(Array.isArray(v) ? { n: v.length, 0: v[0] } : v, d - 1) : Array.isArray(v) ? `[${v.length}]` : '{}') : typeof v === 'string' ? v.slice(0, 90) : v]))
for (const [k, u] of Object.entries({ a: U.fb, b: U.fb2, c: 'https://www.facebook.com/watch/?v=647537299265662', d: 'https://www.facebook.com/cnn/videos/10155529876156509/', e: 'https://www.facebook.com/share/r/doesnotexist0/', f: 'https://m.facebook.com/reel/1195289147628387' })) await run(`fb.${k}`, async () => {
   const r = await fetch(u, { headers: nav }), b = await r.text(), hits = [], reps = []
   for (const j of jsons(b)) walk(j, (o, p) => { if ('browser_native_hd_url' in o || 'playable_url' in o || 'browser_native_sd_url' in o) hits.push([p.slice(-120), shape(o, 0)]); if (Array.isArray(o.representations)) reps.push([p.slice(-120), Object.keys(o), o.video_id, o.representations.map(x => [x.mime_type, x.width, x.height, x.codecs])]) })
   raw[`fb.${k}`] = { hits: hits.slice(0, 2), reps: reps.slice(0, 2), n: hits.length }
   return { url: r.url, s: r.status, len: b.length, n: hits.length } })
for (const id of ['Chunk8-jurw', 'BQ0eAlwhDrw']) await run(`ig.${id}`, async () => { const r = await fetch(`https://www.instagram.com/p/${id}/`, { headers: nav }), b = await r.text(), hits = []; for (const j of jsons(b)) walk(j, (o, p) => { if (o.code === id) hits.push([p.slice(-100), shape(o, 1)]) }); raw[`ig.${id}`] = hits.slice(0, 3); return { n: hits.length, s: r.status } })
await run('ig.reelurl', async () => { const r = await fetch('https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc', { headers: nav }); return { u: r.url, s: r.status, len: (await r.text()).length } })
await run('pin', async () => { const r = await fetch('https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=664281013778109217', { headers: { 'user-agent': UA } }), j = await r.json(); raw.pin = { videos: j.data[0].videos, story: j.data[0].story_pin_data, images: j.data[0].images, desc: j.data[0].description }; const p = await (await fetch('https://www.pinterest.com/pin/664281013778109217/', { headers: nav })).text(); raw.pinmp4 = [...new Set([...p.matchAll(/https:\/\/v1?[^"\\]*pinimg[^"\\]*\.(?:mp4|m3u8)/g)].map(x => x[0]))].slice(0, 10); raw.pinvl = around(p, /"videoList|"video_list|V_720P|v720P/g, 100, 900, 2) })
for (const [k, u] of Object.entries({ a: 'https://embed.reddit.com/r/Unexpected/comments/1cl9h0u/the_insurance_claims_will_be_interesting/', b: 'https://embed.reddit.com/r/aww/comments/90bu6w/heat_index_was_110_degrees_so_we_offered_him_a/', c: 'https://embed.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/', d: 'https://embed.reddit.com/r/pics/comments/haucpf/ive_found_a_few_funny_memories_during_lockdown/' })) await run(`rd.${k}`, async () => { const r = await fetch(u, { headers: nav }), b = await r.text(); raw[`rd.${k}`] = { player: around(b, /<shreddit-player|<shreddit-embed|packaged-media-json/g, 0, 2200, 2), img: [...new Set([...b.matchAll(/https:\/\/(?:i|preview|v|packaged-media)\.redd\.it\/[^"'\s<>]+/g)].map(x => x[0]))].slice(0, 10), title: around(b, /post-title|slot="title"/g, 60, 300, 2) }; return r.status })
await run('y2', async () => { const r = await fetch('https://y2-mate.sc/', { headers: nav }), b = await r.text(); raw.y2tail = b.slice(b.indexOf('</style>'), b.indexOf('</style>') + 3500); const x = b.match(/<script[^>]*src=["']([^"']*y2mate\.js)/)?.[1]; const j = await fetch(new URL(x, 'https://y2-mate.sc/'), { headers: { ...nav, referer: 'https://y2-mate.sc/' } }); raw.y2js = (await j.text()).slice(0, 15000); return [r.status, x, j.status] })
await run('hub.fb.dl', async () => { const j = await hub.info(U.fb2); const o = j.options.find(x => x.formatId === 'audio:mp3') || j.options[0]; const d = await hub.download(U.fb2, o.formatId, { pollTimeoutMs: 120000 }); return { o, d, h: await head(d.downloadUrl) } })
out.raw = raw
const blob = gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')
const { writeFileSync } = await import('node:fs'); writeFileSync('/tmp/probe.b64', blob); process.exit(0)
