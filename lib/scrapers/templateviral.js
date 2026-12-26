// lib/scrapers/templateviral.js — katalog Template Viral
// (templateviral.web.id): preset Alight Motion + template CapCut.
//
// Diadaptasi dari scraper tviral.js oleh JH/Dhika (referensi user);
// implementasi ditulis ulang mengikuti pola repo. Hanya halaman publik
// yang dibaca: SSR HTML listing/detail (termasuk window.__TV_INITIAL__)
// dan aset cover/preview publik. Endpoint JSON /api/t/{id} tertutup
// (403) dan TIDAK dipakai/dibobol. Halaman publik tidak mengekspos link
// preset alight.link maupun template_id CapCut, jadi scraper ini hanya
// metadata katalog — render tetap lewat .jjam/.capcut (lihat plugin).
import { fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const ORIGIN = 'https://templateviral.web.id'
const HOST = 'templateviral.web.id'
const CACHE_TTL_MS = 30 * 60 * 1000
const CACHE_MAX = 64
const PAGE_HEADERS = {
   'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
   accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
   'accept-language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7'
}

export class TemplateViralError extends Error {
   constructor(message, code = 'TVIRAL_ERROR', extra = {}) {
      super(message, extra.cause ? { cause: extra.cause } : undefined)
      this.name = 'TemplateViralError'
      this.code = code
      if (extra.status) this.status = extra.status
   }
}
const fail = (code, message, extra) => { throw new TemplateViralError(message, code, extra) }

const cleanText = (value, max = 300) => typeof value === 'string'
   ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null
   : null
const num = value => Number.isFinite(Number(value)) && value != null && value !== '' ? Number(value) : null

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', middot: '·' }
export const decodeTemplateViralEntities = value => String(value || '').replace(
   /&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, group) => {
      if (group[0] !== '#') return ENTITIES[group] ?? match
      const code = /x/i.test(group[1]) ? parseInt(group.slice(2), 16) : parseInt(group.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match
      try { return String.fromCodePoint(code) } catch { return match }
   })
const stripTags = value => cleanText(decodeTemplateViralEntities(String(value || '').replace(/<[^>]*>/g, ' ')), 1000) || ''

// Normalisasi judul untuk pencarian/pencocokan: huruf kecil, tanpa
// aksen/emoji/simbol, spasi tunggal.
export const normalizeTemplateViralTitle = value => String(value || '')
   .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
   .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
   .toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()

const STOPWORDS = new Set([
   'preset', 'presets', 'template', 'alight', 'motion', 'am', 'cc', 'capcut',
   'viral', 'fyp', 'link', 'bio', 'nya', 'yang', 'dan', 'di', 'ke', 'dari',
   'untuk', 'buat', 'style', 'versi', 'ver', 'part', 'by', 'the', 'and',
   'for', 'with', 'new', 'free', 'gratis', 'original', 'ori', 'hd'
])
const tokensOf = value => normalizeTemplateViralTitle(value).split(' ').filter(Boolean)
const meaningfulTokens = value => {
   const tokens = tokensOf(value)
   const filtered = tokens.filter(token => !STOPWORDS.has(token))
   return filtered.length ? filtered : tokens
}

// Skor judul 0–100: persis 100, salah satu memuat yang lain 75–90,
// selain itu proporsi token bermakna query yang muncul di judul.
export const scoreTemplateViralTitle = (query, title) => {
   const q = normalizeTemplateViralTitle(query)
   const t = normalizeTemplateViralTitle(title)
   if (!q || !t) return 0
   if (q === t) return 100
   if (t.startsWith(q) || q.startsWith(t)) return 90
   if (t.includes(q) || q.includes(t)) return 75
   const queryTokens = meaningfulTokens(query)
   if (!queryTokens.length) return 0
   const titleTokens = new Set(tokensOf(title))
   const matched = queryTokens.filter(token => titleTokens.has(token)).length
   if (!matched) return 0
   return Math.round((matched / queryTokens.length) * 60)
}

export const templateViralAssets = id => ({
   url: `${ORIGIN}/id/t/${id}`,
   editorUrl: `${ORIGIN}/id/t/${id}`,
   cover: `${ORIGIN}/api/t/${id}/cover`,
   coverWebp: `${ORIGIN}/api/t/${id}/cover.webp`,
   previewUrl: `${ORIGIN}/api/t/${id}/preview.mp4`
})

// Terima id angka atau URL templateviral /t/{id} (dengan/tanpa /id).
export const parseTemplateViralId = input => {
   const raw = String(input ?? '').trim()
   if (/^\d{1,12}$/.test(raw)) return raw
   let url
   try { url = publicUrl(raw, { maxLength: 2048 }) } catch {
      fail('TVIRAL_INVALID_INPUT', 'Gunakan id template (angka) atau URL templateviral.web.id/t/<id>.')
   }
   if (url.hostname !== HOST && url.hostname !== `www.${HOST}`)
      fail('TVIRAL_INVALID_INPUT', 'URL harus dari templateviral.web.id.')
   const id = url.pathname.match(/^\/(?:id\/)?t\/(\d{1,12})\/?$/)?.[1]
   if (!id) fail('TVIRAL_INVALID_INPUT', 'URL Template Viral harus mengarah ke /t/<id>.')
   return id
}

export const normalizeTemplateViralApp = app => {
   const value = String(app || '').trim().toLowerCase()
   if (!value) return null
   if (['am', 'alight-motion', 'alightmotion', 'alight'].includes(value)) return 'alight-motion'
   if (['capcut', 'cc'].includes(value)) return 'capcut'
   fail('TVIRAL_INVALID_INPUT', `App tidak dikenal: ${value}. Gunakan am atau capcut.`)
}

const safeApp = app => { try { return normalizeTemplateViralApp(app) } catch { return null } }
const itemOf = (id, title, app, extra = {}) => ({
   id: String(id),
   title: cleanText(title, 200) || 'Tanpa judul',
   app: app || null,
   slots: num(extra.slots),
   durationS: num(extra.durationS ?? extra.duration_s),
   ...templateViralAssets(String(id))
})

// Parse murni halaman listing (/id, /id/alight-motion[/facet],
// /id/capcut[/facet]): link /id/t/{id} + judul, dedup per id, plus
// link facet yang tersedia di halaman.
export const parseTemplateViralListing = (html, { app = null, facet = null, url = null } = {}) => {
   const source = String(html || '')
   const items = []
   const seen = new Set()
   const facets = []
   const seenFacets = new Set()
   for (const match of source.matchAll(/<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)) {
      const href = decodeTemplateViralEntities(match[1] || match[2] || '')
      let path = href
      try { path = new URL(href, ORIGIN).pathname } catch { continue }
      const template = path.match(/^\/(?:id\/)?t\/(\d{1,12})\/?$/)
      if (template) {
         if (seen.has(template[1])) continue
         seen.add(template[1])
         const alt = match[0].match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
         items.push(itemOf(template[1], stripTags(match[3]) || decodeTemplateViralEntities(alt?.[1] || alt?.[2] || ''), app))
         continue
      }
      const facetMatch = path.match(/^\/(?:id\/)?(alight-motion|capcut)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/)
      if (facetMatch && !seenFacets.has(path)) {
         seenFacets.add(path)
         facets.push({ app: facetMatch[1], slug: facetMatch[2], label: stripTags(match[3]) || facetMatch[2], url: `${ORIGIN}${path}` })
      }
   }
   return {
      app, facet, url,
      title: stripTags(source.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]) || null,
      items, facets
   }
}

// Parse murni halaman detail: window.__TV_INITIAL__ utama, paragraf SSR
// (Pakai/Teks di template/Lagu/Kreator) sebagai pelengkap. Halaman shell
// SPA tanpa metadata (id di luar indeks) ditolak jujur, bukan kartu kosong.
export const parseTemplateViralDetail = (html, input) => {
   const source = String(html || '')
   let init = {}
   const initMatch = source.match(/window\.__TV_INITIAL__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/)
   if (initMatch) { try { init = JSON.parse(initMatch[1]) || {} } catch { init = {} } }
   const id = String(init.id || (input != null ? parseTemplateViralId(input) : ''))
   const paragraphs = [...source.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map(match => stripTags(match[1])).filter(Boolean)
   const ssr = source.includes('tv-entry')
   if (!id || (!init.id && !ssr))
      fail('TVIRAL_NOT_FOUND', 'Template tidak ditemukan di Template Viral (id mungkin di luar katalog publik).')
   const description = paragraphs.find(p => /^(Pakai|Use)\s/i.test(p)) || null
   const detail = {
      id,
      title: cleanText(init.title, 200) || stripTags(source.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]) || 'Tanpa judul',
      app: safeApp(init.app) ||
         (/alight\s*motion/i.test(description || '') ? 'alight-motion' : /capcut/i.test(description || '') ? 'capcut' : null),
      ratio: cleanText(init.ratio, 16),
      durationS: num(init.duration_s),
      slots: num(init.slots),
      author: cleanText(init.author, 160),
      songs: (Array.isArray(init.songs) ? init.songs : []).map(song => cleanText(song, 160)).filter(Boolean),
      texts: [],
      description,
      related: [],
      ...templateViralAssets(id)
   }
   const meta = (description || '').match(/\((\d+)\s*(?:foto|photo slots?|photos?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:detik|s|seconds?)\s*,\s*(\d+\s*:\s*\d+)\)/i)
   if (meta) {
      detail.slots ??= Number(meta[1])
      detail.durationS ??= Number(meta[2])
      detail.ratio ??= meta[3].replace(/\s+/g, '')
   }
   for (const paragraph of paragraphs) {
      const texts = paragraph.match(/^(?:Teks di template|Text in template)\s*:\s*([\s\S]+)$/i)
      if (texts) detail.texts = texts[1].split('·').map(part => cleanText(part, 160)).filter(Boolean)
      const songs = paragraph.match(/^(?:Lagu|Songs?)\s*:\s*([\s\S]+)$/i)
      if (songs && !detail.songs.length)
         detail.songs = songs[1].split('·').map(part => cleanText(part, 160)).filter(Boolean)
      const author = paragraph.match(/^(?:Kreator|Creator)\s*:\s*([\s\S]+)$/i)
      if (author && !detail.author) detail.author = cleanText(author[1], 160)
   }
   const related = Array.isArray(init.related) && init.related.length
      ? init.related.filter(entry => entry && /^\d{1,12}$/.test(String(entry.id)))
         .map(entry => itemOf(entry.id, entry.title, safeApp(entry.app), entry))
      : parseTemplateViralListing(source).items
   const seenRelated = new Set()
   detail.related = related.filter(entry => entry.id !== id && !seenRelated.has(entry.id) && seenRelated.add(entry.id))
   return detail
}

// Skor padanan template CapCut (hasil capcutSearch) untuk detail
// Template Viral: judul utama, bonus durasi/rasio/slot bila datanya ada.
export const scoreTemplateViralCapcutMatch = (detail, candidate) => {
   if (!detail?.title || !candidate?.title) return 0
   let score = scoreTemplateViralTitle(detail.title, candidate.title)
   if (!score) return 0
   const candidateDurationS = num(candidate.durationMs) != null ? candidate.durationMs / 1000 : num(candidate.durationS)
   if (detail.durationS != null && candidateDurationS != null) {
      const diff = Math.abs(detail.durationS - candidateDurationS)
      if (diff <= 1) score += 10
      else if (diff <= 3) score += 5
   }
   const candidateSlots = num(candidate.photoSlots ?? candidate.slots)
   if (detail.slots != null && candidateSlots != null && detail.slots === candidateSlots) score += 10
   if (detail.ratio && candidate.width && candidate.height) {
      const [w, h] = detail.ratio.split(':').map(Number)
      if (w && h && Math.abs(candidate.width / candidate.height - w / h) < 0.02) score += 5
   }
   return score
}

// Padanan "kuat" = judul persis/memuat (skor judul >= 75) — token mirip
// saja tidak cukup untuk tombol render langsung.
export const pickTemplateViralCapcutMatch = (detail, results) => {
   let best = null
   for (const candidate of results || []) {
      if (!candidate?.id) continue
      const titleScore = scoreTemplateViralTitle(detail?.title, candidate.title)
      const score = scoreTemplateViralCapcutMatch(detail, candidate)
      if (!best || score > best.score) best = { candidate, score, titleScore, strong: titleScore >= 75 }
   }
   return best
}

// Cache halaman in-memory per URL (panel hemat, katalog jarang berubah).
const cache = new Map()
export const clearTemplateViralCache = () => cache.clear()

const allowedRedirect = target => {
   if (target.protocol !== 'https:' || target.port || target.hostname !== HOST)
      fail('TVIRAL_UNAVAILABLE', `Template Viral mengalihkan permintaan ke host yang tidak diizinkan (${target.hostname}).`)
   return target
}

const fetchPage = async (path, options = {}) => {
   const url = `${ORIGIN}${path}`
   const now = options.now || Date.now
   const hit = cache.get(url)
   if (hit && now() - hit.at < CACHE_TTL_MS && !options.fresh) return hit.html
   let result
   try {
      result = await fetchBuffer(url, {
         headers: PAGE_HEADERS,
         timeoutMs: positiveInt(options.timeoutMs, 20000, 120000),
         maxBytes: 4 * 1024 * 1024,
         maxRedirects: 5,
         signal: options.signal,
         fetchImpl: options.fetchImpl,
         readErrorBody: true,
         validateRedirect: allowedRedirect
      })
   } catch (cause) {
      if (cause instanceof TemplateViralError) throw cause
      if (['TimeoutError', 'AbortError'].includes(cause?.name))
         fail('TVIRAL_TIMEOUT', 'Template Viral tidak merespons tepat waktu.', { cause })
      fail('TVIRAL_UNAVAILABLE', 'Template Viral tidak dapat dihubungi dari server ini.', { cause })
   }
   if (result.status === 404)
      fail('TVIRAL_NOT_FOUND', 'Halaman Template Viral tidak ditemukan.', { status: 404 })
   if ([403, 429].includes(result.status))
      fail('TVIRAL_BLOCKED', `Template Viral menolak permintaan dari server ini (${result.status}).`, { status: result.status })
   if (result.status !== 200)
      fail('TVIRAL_UNAVAILABLE', `Template Viral mengembalikan HTTP ${result.status}.`, { status: result.status })
   const html = result.buffer.toString('utf8')
   if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value)
   cache.set(url, { at: now(), html })
   return html
}

// listing() = beranda katalog; listing('am'|'capcut', facet?) per app.
// facet contoh: '3-foto', '9-16'.
export const templateViralListing = async (app, facet, options = {}) => {
   const normalizedApp = normalizeTemplateViralApp(app)
   const slug = facet ? String(facet).trim().toLowerCase() : null
   if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
      fail('TVIRAL_INVALID_INPUT', 'Facet tidak valid. Contoh: 3-foto atau 9-16.')
   if (slug && !normalizedApp)
      fail('TVIRAL_INVALID_INPUT', 'Facet butuh app: gunakan am atau capcut.')
   const path = normalizedApp ? `/id/${normalizedApp}${slug ? `/${slug}` : ''}` : '/id'
   const html = await fetchPage(path, options)
   const listing = parseTemplateViralListing(html, { app: normalizedApp, facet: slug, url: `${ORIGIN}${path}` })
   if (!listing.items.length)
      fail('TVIRAL_NOT_FOUND', slug
         ? `Tidak ada template untuk facet ${slug}. Contoh facet: 3-foto, 9-16.`
         : 'Katalog Template Viral kosong/tidak terbaca saat ini.')
   return listing
}

export const templateViralDetail = async (input, options = {}) => {
   const id = parseTemplateViralId(input)
   const html = await fetchPage(`/id/t/${id}`, options)
   return parseTemplateViralDetail(html, id)
}

// Cari di gabungan listing beranda + AM + CapCut (dedup id, app yang
// diketahui menang), skor judul ternormalisasi.
export const templateViralSearch = async (query, options = {}) => {
   const keyword = cleanText(query, 120)
   if (!keyword || !normalizeTemplateViralTitle(keyword))
      fail('TVIRAL_INVALID_INPUT', 'Kata kunci pencarian wajib diisi.')
   const settled = await Promise.allSettled([
      templateViralListing(null, null, options),
      templateViralListing('alight-motion', null, options),
      templateViralListing('capcut', null, options)
   ])
   const listings = settled.filter(entry => entry.status === 'fulfilled').map(entry => entry.value)
   if (!listings.length) throw settled[0].reason
   const byId = new Map()
   for (const listing of listings) for (const item of listing.items) {
      const existing = byId.get(item.id)
      if (!existing) byId.set(item.id, item)
      else if (!existing.app && item.app) byId.set(item.id, { ...item, title: existing.title })
   }
   const limit = Math.min(60, Math.max(1, positiveInt(options.limit, 30)))
   return [...byId.values()]
      .map(item => ({ ...item, score: scoreTemplateViralTitle(keyword, item.title) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || Number(b.id) - Number(a.id))
      .slice(0, limit)
}
