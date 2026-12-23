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
await run('fb.direct', async () => { const r = await fetch(U.fb, { headers: nav }), b = await r.text(); raw.fbctx = around(b, /browser_native_hd_url/g, 1500, 2500, 1); raw.fbdash = around(b, /"base_url"/g, 400, 1600, 2); raw.fbaudio = around(b, /"mime_type":"audio/g, 1800, 500, 1); raw.fbown = around(b, /"owner":\{|"video_owner"/g, 50, 400, 2); raw.fbdur = around(b, /playable_duration_in_ms|length_in_second/g, 100, 100, 2); const u = JSON.parse('"' + b.match(/"browser_native_hd_url":"([^"]+)"/)[1] + '"'); return { u: u.length, h: await head(u) } })
await run('hub.fb.dl', async () => { const j = await hub.info(U.fb); const o = j.options.find(x => x.qualityHeight === 720); const d = await hub.download(U.fb, o.formatId); return { d, h: await head(d.downloadUrl) } })
await run('hub.yt.mp3', async () => { const d = await hub.download(U.yt, 'audio:mp3'); return { d, h: await head(d.downloadUrl) } })
await run('hub.yt.mp4', async () => { const j = await hub.info(U.yt); const d = await hub.download(U.yt, j.options[0].formatId); return { d, h: await head(d.downloadUrl) } })
await run('hub.yt2', () => hub.info('https://www.youtube.com/watch?v=dQw4w9WgXcQ'))
const TW = ['https://x.com/captainamerica/status/719944021058060289', 'https://x.com/historyinmemes/status/1790637656616943991', 'https://x.com/oshtru/status/1577855540407197696']
for (const [i, u] of TW.entries()) { const id = u.split('/').at(-1)
   await page(`tw.fx${i}`, `https://api.fxtwitter.com/status/${id}`, { headers: { 'user-agent': 'roccky-bot/1.0' } }, 5000)
   await page(`tw.vx${i}`, `https://api.vxtwitter.com/x/status/${id}`, { headers: { 'user-agent': 'roccky-bot/1.0' } }, 2500)
   await run(`tw.hub${i}`, () => hub.info(u)) }
for (const [k, id] of [['a', 'Chunk8-jurw'], ['b', 'BQ0eAlwhDrw']]) {
   await run(`ig.embed.${k}`, async () => { const r = await fetch(`https://www.instagram.com/p/${id}/embed/captioned/`, { headers: nav }), b = await r.text(); raw[`igembed${k}`] = around(b, /video_url|display_url|EmbeddedMediaImage|contextJSON/g, 200, 900, 5); return { url: r.url, s: r.status, len: b.length } })
   await run(`ig.page.${k}`, async () => { const r = await fetch(`https://www.instagram.com/p/${id}/`, { headers: nav }), b = await r.text(); raw[`igpage${k}`] = around(b, /video_versions|"video_url|og:video|og:image|carousel_media"/g, 200, 900, 5); return { url: r.url, s: r.status, len: b.length } })
   await run(`ig.hub.${k}`, () => hub.info(`https://www.instagram.com/p/${id}/`)) }
const RD = ['https://www.reddit.com/r/Unexpected/comments/1cl9h0u/the_insurance_claims_will_be_interesting/', 'https://www.reddit.com/r/aww/comments/90bu6w/heat_index_was_110_degrees_so_we_offered_him_a/']
for (const [i, u] of RD.entries()) { await page(`rd.json${i}`, `${u}.json?raw_json=1`, {}, 4000); await page(`rd.embed${i}`, u.replace('www.reddit.com', 'embed.reddit.com'), {}, 4000); await run(`rd.hub${i}`, () => hub.info(u)); await run(`rd.it${i}`, () => m.imagetools.extractImages(u)) }
const TT = ['https://www.tiktok.com/@denidil6/video/7065799023130643713', 'https://www.tiktok.com/@_le_cannibale_/video/7139980461132074283', 'https://www.tiktok.com/@tiktok/video/7106594312292453675']
for (const [i, u] of TT.entries()) {
   await page(`tt.wm${i}`, 'https://www.tikwm.com/api/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'user-agent': UA }, body: new URLSearchParams({ url: u, hd: 1 }) }, 3000)
   await run(`tt.page${i}`, async () => { const r = await fetch(u, { headers: nav }), b = await r.text(); raw[`ttpage${i}`] = around(b, /"playAddr"|"video-detail"|"itemStruct"/g, 200, 900, 3); return { s: r.status, len: b.length, url: r.url } }) }
for (const [k, id] of [['v', '664281013778109217'], ['i', '99360735500167749']]) await run(`pin.page.${k}`, async () => { const r = await fetch(`https://www.pinterest.com/pin/${id}/`, { headers: nav }), b = await r.text(); raw[`pin${k}`] = around(b, /V_720P|V_EXP7|"orig":|"images_orig"|og:image|og:video/g, 200, 700, 5); return { s: r.status, len: b.length, url: r.url } })
await run('pin.widget', async () => { const r = await fetch('https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=664281013778109217,99360735500167749', { headers: { 'user-agent': UA } }); raw.pinwidget = (await r.text()).slice(0, 5000); return r.status })
await page('y2.page', 'https://y2mate.gs/', {}, 9000)
await run('y2.scripts', async () => { const b = await (await fetch('https://y2mate.gs/', { headers: nav })).text(); const l = [...b.matchAll(/<script[^>]*src=["']([^"']+)/g)].map(x => x[1]); raw.y2inline = [...b.matchAll(/<script(?![^>]*src)[^>]*>([^]*?)<\/script>/g)].map(x => x[1].slice(0, 3000)); for (const x of l.filter(x => !/google|cloudflare/.test(x)).slice(0, 2)) raw['y2js:' + x] = (await (await fetch(new URL(x, 'https://y2mate.gs/'), { headers: nav })).text()).slice(0, 14000); return l })
await run('vs.body', async () => { const r = await fetch('https://api.vidssave.com/api/contentsite_api/media/parse', { method: 'POST', headers: { 'user-agent': UA, origin: 'https://mm.vidssave.com', referer: 'https://mm.vidssave.com/', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ auth: '20250901majwlqo', domain: 'api-ak.vidssave.com', origin: 'source', link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }) }); raw.vs = (await r.text()).slice(0, 3000); return r.status })
out.raw = raw
const blob = gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')
const { writeFileSync } = await import('node:fs'); writeFileSync('/tmp/probe.b64', blob); process.exit(0)
