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


const TT = 'https://www.tiktok.com/@tiktok/video/7106594312292453675'
await run('tt.savetik', async () => (await import(new URL('../../lib/scrapers/savetik.js', import.meta.url).href)).getTikTokVideo(TT))
await run('tt.page', async () => { const r = await fetch(TT, { headers: nav }), b = await r.text(), v = JSON.parse(b.match(/__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([^<]+)/)[1])['__DEFAULT_SCOPE__']['webapp.video-detail'].itemInfo.itemStruct; const c = r.headers.getSetCookie().map(x => x.split(';')[0]).join('; '); const g = async (u, h = {}) => { const x = await fetch(u, { headers: { 'user-agent': UA, ...h } }); await x.body?.cancel(); return [x.status, x.headers.get('content-type')] }; return { names: c.split('; ').map(x => x.split('=')[0]), plain: await g(v.video.playAddr), ref: await g(v.video.playAddr, { referer: 'https://www.tiktok.com/' }), cook: await g(v.video.playAddr, { referer: 'https://www.tiktok.com/', cookie: c }), dl: await g(v.video.downloadAddr), music: await g(v.music?.playUrl) } })
for (const u of ['https://embed.reddit.com/r/_/comments/1cl9h0u/', 'https://embed.reddit.com/r/all/comments/6rrwyj/x/', 'https://embed.reddit.com/comments/hrrh23/x/', 'https://embed.reddit.com/gallery/hrrh23']) await run('rd.' + u.slice(26), async () => { const r = await fetch(u, { headers: nav, redirect: 'manual' }), b = await r.text(); return { s: r.status, loc: r.headers.get('location'), l: b.length, p: /<shreddit-player/.test(b), g: /gallery-carousel/.test(b), h1: b.match(/<h1[^>]*>([^<]+)/)?.[1] } })
await run('rd.gal', async () => { const b = await (await fetch('https://embed.reddit.com/r/pics/comments/hrrh23/test/', { headers: nav })).text(), i = b.indexOf('<gallery-carousel'); raw.gal = b.slice(i, i + 7000).replace(/ srcset="[^"]*"/g, ''); const ids = [...new Set([...b.slice(i).matchAll(/preview\.redd\.it\/(?:[^"?\s]*-v0-)?([a-z0-9]+\.(?:jpe?g|png|webp|gif))/gi)].map(x => x[1]))]; const o = []; for (const x of ids.slice(0, 4)) o.push([x, await head('https://i.redd.it/' + x)]); return o })
await run('rd.share', async () => { const r = await fetch('https://www.reddit.com/r/pics/comments/hrrh23/', { headers: nav, redirect: 'manual' }); await r.body?.cancel(); return [r.status, r.headers.get('location')] })
for (const h of ['api.nexray.web.id', 'nexray.web.id']) await run('dns.' + h, async () => { const d = await import('node:dns/promises'); return d.lookup(h) })
for (const u of ['https://dns.google/resolve?name=api.nexray.web.id&type=A', 'https://dns.google/resolve?name=nexray.web.id&type=NS']) await run('doh.' + u.slice(32, 60), async () => (await fetch(u)).json())
await run('rd.pack', async () => { const b = await (await fetch('https://embed.reddit.com/r/all/comments/6rrwyj/x/', { headers: nav })).text(); const j = JSON.parse(b.match(/packaged-media-json="([^"]+)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')); const u = j.playbackMp4s.permutations.at(-1).source.url; return [u.slice(0, 60), await head(u)] })
out.raw = raw
const blob = gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')
const { writeFileSync } = await import('node:fs'); writeFileSync('/tmp/probe.b64', blob); process.exit(0)
