// Pintarnya job search (.loker). Guest search works without an account; a
// user may optionally store their own Pintarnya cookie session (encrypted,
// see lib/pintarnya-session.js) via `.loker login <cookie>` in a private
// chat only. The cookie is used solely for that user's search/similar
// requests to api.pintarnya.com and is never echoed or logged. Public
// reference data (locations/categories/filters) is fetched without any
// cookie and cached in memory, so the shared cache can never hold
// per-user data. Job detail/apply/bookmark are not implemented: they need
// verified logged-in account endpoints that are not available yet.
import {
   pintarnyaSearchJobs, pintarnyaSimilarJobs, pintarnyaFilters,
   pintarnyaCategories, pintarnyaLocations, PintarnyaError
} from '../../lib/scrapers/pintarnya.js'
import {
   setPintarnyaSession, getPintarnyaSession, clearPintarnyaSession,
   pintarnyaSessionStatus, PintarnyaSessionError
} from '../../lib/pintarnya-session.js'
import { reportError } from '../../lib/runtime.js'

const PAGE_SIZE = 10
const REFERENCE_TTL_MS = 60 * 60 * 1000
const referenceCache = new Map()
export const clearPintarnyaReferenceCache = () => referenceCache.clear()

const usageError = message => Object.assign(new Error(message), { code: 'PINTARNYA_USAGE' })

// --- argument parsing -----------------------------------------------------
// Keywords come first; flags follow. Multi-word flag values may be quoted
// (--kota "jakarta pusat") or run until the next --flag, so put keywords
// before flags. Unknown flags/bad values are errors, never ignored.
const VALUE_FLAGS = {
   '--kota': 'city', '--kategori': 'category', '--gaji': 'salary',
   '--pendidikan': 'education', '--halaman': 'page', '--page': 'page'
}
const SINGLE_VALUE_FLAGS = new Set(['--gaji', '--halaman', '--page'])
const BOOLEAN_FLAGS = {
   '--wfh': 'wfh', '--parttime': 'parttime', '--part-time': 'parttime',
   '--fulltime': 'fulltime', '--full-time': 'fulltime',
   '--tanpa-pengalaman': 'noExperience'
}

const tokenize = text => {
   const tokens = []
   const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
   let match
   while ((match = pattern.exec(text))) tokens.push(match[1] ?? match[2] ?? match[3])
   return tokens
}

export const parsePintarnyaSalary = value => {
   const raw = String(value ?? '').trim().toLowerCase().replace(/^rp\.?\s*/, '').replace(/\s+/g, '')
   const match = /^(\d[\d.,]*?)(jt|juta|rb|ribu|k)?$/.exec(raw)
   if (!match) throw usageError(`Nilai --gaji "${value}" tidak valid. Contoh: --gaji 5jt, --gaji 5000000, atau --gaji 5.000.000.`)
   const [, digits, suffix] = match
   let amount
   if (suffix) {
      const base = Number(digits.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'))
      amount = base * (suffix === 'jt' || suffix === 'juta' ? 1_000_000 : 1_000)
   } else {
      if (!/^\d{1,3}(\.\d{3})+$|^\d+$/.test(digits))
         throw usageError(`Nilai --gaji "${value}" tidak valid. Contoh: --gaji 5jt, --gaji 5000000, atau --gaji 5.000.000.`)
      amount = Number(digits.replace(/\./g, ''))
   }
   if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000)
      throw usageError(`Nilai --gaji "${value}" di luar rentang wajar (maks. Rp1.000.000.000).`)
   return Math.round(amount)
}

export const parsePintarnyaArgs = text => {
   const parsed = { query: '', page: 1 }
   const keywords = []
   const tokens = tokenize(String(text ?? ''))
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (!token.startsWith('--')) { keywords.push(token); continue }
      const flag = token.toLowerCase()
      if (BOOLEAN_FLAGS[flag]) { parsed[BOOLEAN_FLAGS[flag]] = true; continue }
      if (!VALUE_FLAGS[flag])
         throw usageError(`Filter "${token}" tidak dikenal. Filter yang tersedia: --kota, --kategori, --gaji, --pendidikan, --halaman, --wfh, --parttime, --fulltime, --tanpa-pengalaman.`)
      const values = []
      while (i + 1 < tokens.length && !tokens[i + 1].startsWith('--')) {
         values.push(tokens[++i])
         if (SINGLE_VALUE_FLAGS.has(flag)) break
      }
      if (!values.length) throw usageError(`Filter ${flag} butuh nilai. Contoh: ${flag} ${flag === '--gaji' ? '5jt' : flag === '--halaman' || flag === '--page' ? '2' : '"jakarta pusat"'}.`)
      const value = values.join(' ')
      const key = VALUE_FLAGS[flag]
      if (key === 'salary') parsed.minSalary = parsePintarnyaSalary(value)
      else if (key === 'page') {
         if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 10000)
            throw usageError(`Nilai --halaman "${value}" tidak valid (angka 1–10000).`)
         parsed.page = Number(value)
      } else parsed[key] = value
   }
   parsed.query = keywords.join(' ').trim()
   return parsed
}

const rebuildCommand = (prefix, parsed, page) => {
   const parts = [`${prefix}loker`]
   if (parsed.query) parts.push(parsed.query)
   if (parsed.city) parts.push(`--kota "${parsed.city}"`)
   if (parsed.category) parts.push(`--kategori "${parsed.category}"`)
   if (parsed.minSalary) parts.push(`--gaji ${parsed.minSalary}`)
   if (parsed.education) parts.push(`--pendidikan "${parsed.education}"`)
   if (parsed.wfh) parts.push('--wfh')
   if (parsed.parttime) parts.push('--parttime')
   if (parsed.fulltime) parts.push('--fulltime')
   if (parsed.noExperience) parts.push('--tanpa-pengalaman')
   if (page > 1) parts.push(`--halaman ${page}`)
   return parts.join(' ')
}

// --- formatting -----------------------------------------------------------
const rupiah = value => 'Rp' + Number(value).toLocaleString('id-ID')
export const formatPintarnyaSalary = (minSalary, maxSalary) => {
   const min = Number(minSalary) > 0 ? Number(minSalary) : null
   const max = Number(maxSalary) > 0 ? Number(maxSalary) : null
   if (min && max) return min === max ? rupiah(min) : `${rupiah(min)}–${rupiah(max)}`
   if (min) return `mulai ${rupiah(min)}`
   if (max) return `hingga ${rupiah(max)}`
   return 'Gaji tidak ditampilkan'
}

const formatDate = value => {
   const date = new Date(value)
   if (!value || Number.isNaN(date.getTime())) return null
   return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric', month: 'short', year: 'numeric',
      timeZone: globalThis.localTimezone || 'Asia/Jakarta'
   }).format(date)
}
const formatDateTime = value => {
   const date = new Date(value)
   if (!value || Number.isNaN(date.getTime())) return null
   return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
      timeZone: globalThis.localTimezone || 'Asia/Jakarta'
   }).format(date)
}

const truncate = (value, max) => {
   const text = String(value ?? '').trim()
   return text.length > max ? text.slice(0, max - 1) + '…' : text
}

export const formatPintarnyaJob = (job, index, prefix = '.') => {
   const place = [job.city?.name, job.province?.name].filter(Boolean).join(', ')
   const meta = [
      formatPintarnyaSalary(job.minSalary, job.maxSalary),
      ...(job.employments || []).map(item => item?.name).filter(Boolean),
      job.workType?.name,
      job.shift?.name
   ].filter(Boolean).join(' • ')
   const extra = [
      job.minEducation?.name ? `🎓 Min. ${job.minEducation.name}` : null,
      formatDate(job.expiredAt) ? `⏳ s.d. ${formatDate(job.expiredAt)}` : null,
      Number(job.totalVacancies) > 0 ? `👥 ${job.totalVacancies} lowongan` : null,
      Number(job.applyQuota) > 0 ? `📨 Kuota lamar ${job.applyQuota}` : null
   ].filter(Boolean).join(' • ')
   const lines = [
      `*${index + 1}. ${truncate(job.title || 'Tanpa judul', 90)}* (ID: ${job.id})`,
      `🏢 ${job.employer?.name || 'Perusahaan tidak ditampilkan'}${place ? ` • 📍 ${place}` : ''}`,
      `💰 ${meta}`
   ]
   if (extra) lines.push(extra)
   if (job.skills?.length) lines.push(`🛠️ ${truncate(job.skills.join(', '), 120)}`)
   lines.push(`↳ Lowongan serupa: ${prefix}loker serupa ${job.id}`)
   return lines.join('\n')
}

// --- reference data (public, no cookie, shared TTL cache) -----------------
const reference = async (key, loader) => {
   const cached = referenceCache.get(key)
   if (cached && Date.now() - cached.at < REFERENCE_TTL_MS) return cached.value
   const value = await loader()
   referenceCache.set(key, { at: Date.now(), value })
   return value
}

const allLocations = api => reference('locations', async () => {
   const items = []
   for (let page = 1; page <= 20; page++) {
      const result = await api.pintarnyaLocations({ page, pageSize: 200 })
      items.push(...(result.items || []))
      if (!result.totalPage || page >= result.totalPage || !(result.items || []).length) break
   }
   return items
})
const allCategories = api => reference('categories', () => api.pintarnyaCategories({}))
const allFilters = api => reference('filters', () => api.pintarnyaFilters({}))

const normalizeName = value => String(value ?? '').toLowerCase()
   .replace(/^(kota|kabupaten|kab\.?)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim()

const closeMatches = (items, wanted, limit = 5) => {
   const target = normalizeName(wanted)
   return items
      .map(item => {
         const name = normalizeName(item.name)
         const score = name.includes(target) || target.includes(name) ? 2
            : target.split(' ').some(word => word.length > 2 && name.includes(word)) ? 1 : 0
         return { item, score }
      })
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(entry => entry.item)
}

// Exact normalized match wins; a single partial match is accepted; several
// partial matches are ambiguous and reported with suggestions instead of
// silently picking one.
const resolveNamed = (items, wanted, label, listHint) => {
   const target = normalizeName(wanted)
   const exact = items.filter(item => normalizeName(item.name) === target)
   if (exact.length === 1) return exact[0]
   if (exact.length > 1) return exact[0]
   const partial = items.filter(item => normalizeName(item.name).includes(target))
   if (partial.length === 1) return partial[0]
   const suggestions = (partial.length ? partial : closeMatches(items, wanted))
      .slice(0, 8).map(item => item.name).filter(Boolean)
   throw usageError(partial.length
      ? `${label} "${wanted}" ambigu, maksudmu salah satu ini?\n${suggestions.map(name => `• ${name}`).join('\n')}\nTulis nama yang lebih spesifik${listHint ? `, atau lihat daftar: ${listHint}` : ''}.`
      : `${label} "${wanted}" tidak ditemukan.${suggestions.length ? `\nMungkin maksudmu:\n${suggestions.map(name => `• ${name}`).join('\n')}` : ''}${listHint ? `\nLihat daftar: ${listHint}` : ''}`)
}

const filterOption = async (api, field, pattern) => {
   const filters = await allFilters(api)
   const options = filters.flatMap(filter => filter.options || [])
      .filter(option => option.field === field && option.value !== undefined && option.value !== null && option.value !== '')
   return {
      option: options.find(option => pattern.test(option.name || '')),
      available: options.map(option => option.name).filter(Boolean)
   }
}

// --- plugin ---------------------------------------------------------------
export default {
   command: ['loker'],
   hidden: ['pintarnya'],
   category: 'explore',
   limit: 1,
   async run(m, { sock, db, user, isPrefix, text, Scrap }) {
      const prefix = isPrefix || '.'
      const imported = { pintarnyaSearchJobs, pintarnyaSimilarJobs, pintarnyaFilters, pintarnyaCategories, pintarnyaLocations }
      const api = Object.fromEntries(Object.entries(imported)
         .map(([name, fn]) => [name, typeof Scrap?.[name] === 'function' ? Scrap[name] : fn]))
      const input = String(text ?? '').trim()
      const isGroupChat = Boolean(m.isGroup) || String(m.chat || '').endsWith('@g.us')
      const requestWrite = () => { if (typeof db?.requestWrite === 'function') db.requestWrite() }

      const menu = () => {
         const status = isGroupChat
            ? 'Status akun hanya ditampilkan di chat pribadi.'
            : (() => {
               const session = pintarnyaSessionStatus(user)
               return session.loggedIn
                  ? `✅ Kamu login Pintarnya${session.since ? ` sejak ${formatDateTime(session.since)}` : ''}.`
                  : '👤 Kamu belum login Pintarnya (pencarian tamu tetap bisa).'
            })()
         return [
            '💼 *Pintarnya — Cari Lowongan Kerja*',
            status,
            '',
            '*Pencarian*',
            `${prefix}loker <kata kunci> [filter]`,
            `Contoh: ${prefix}loker kasir --kota "jakarta pusat" --gaji 5jt`,
            `Contoh: ${prefix}loker admin --wfh --tanpa-pengalaman`,
            'Filter: --kota <nama>, --kategori <nama>, --gaji <5jt|5000000|5.000.000>, --pendidikan <S1|SMA|...>, --wfh, --parttime, --fulltime, --tanpa-pengalaman, --halaman <n>.',
            'Nilai multi-kata pakai tanda kutip atau letakkan kata kunci sebelum filter.',
            `${prefix}loker kategori — daftar kategori`,
            `${prefix}loker kota [nama] — daftar/cari kota`,
            `${prefix}loker serupa <id> — lowongan serupa`,
            '',
            '*Akun (chat pribadi saja)*',
            `${prefix}loker login <cookie> — simpan sesi Pintarnya kamu (terenkripsi)`,
            `${prefix}loker akun — status login`,
            `${prefix}loker logout — hapus sesi tersimpan`,
            'Cookie adalah kunci akunmu: jangan bagikan ke siapa pun, hapus pesan cookie setelah login, dan logout untuk mencabut sesi dari bot. Cookie hanya dipakai untuk pencarian akunmu sendiri ke Pintarnya.',
            '',
            'ℹ️ Detail lowongan, melamar, dan bookmark belum tersedia karena butuh endpoint akun terverifikasi; hasil pencarian sudah memuat info utama lowongan.'
         ].join('\n')
      }

      // Returns the cookie, null for guest, or undefined after replying an
      // honest error (corrupt record cleared; missing secret keeps record).
      const sessionCookie = async () => {
         try { return getPintarnyaSession(user, m.sender) }
         catch (error) {
            if (error instanceof PintarnyaSessionError && error.code === 'SESSION_CORRUPT') {
               clearPintarnyaSession(user); requestWrite()
               await m.react('❌').catch(() => {})
               await m.reply(`❌ Sesi Pintarnya tersimpan tidak dapat dibaca dan sudah dihapus. Silakan login ulang di chat pribadi: ${prefix}loker login <cookie>`)
               return undefined
            }
            if (error instanceof PintarnyaSessionError && error.code === 'SESSION_SECRET_MISSING') {
               await m.react('❌').catch(() => {})
               await m.reply('❌ sessionSecret belum diatur owner di config.js, jadi sesi Pintarnya tersimpan tidak bisa dibaca (sesi tidak dihapus). Minta owner mengaturnya, atau hapus sesi dengan ' + `${prefix}loker logout di chat pribadi.`)
               return undefined
            }
            throw error
         }
      }

      const sendJobs = async (jobs, heading, footerLines = []) => {
         const fallbackText = [heading, '', ...jobs.map((job, i) => formatPintarnyaJob(job, i, prefix)), ...footerLines]
            .join('\n\n')
         const rows = jobs.slice(0, 10).map(job => ({
            title: truncate(job.title || 'Tanpa judul', 24),
            description: truncate([job.employer?.name, job.city?.name, formatPintarnyaSalary(job.minSalary, job.maxSalary)]
               .filter(Boolean).join(' • '), 72),
            id: `${prefix}loker serupa ${job.id}`
         }))
         if (typeof sock?.sendList === 'function') {
            try {
               await sock.sendList(m.chat, {
                  title: '💼 Lowongan Pintarnya',
                  text: heading,
                  buttonText: 'Pilih Lowongan',
                  footer: 'Ketuk lowongan untuk melihat yang serupa',
                  sections: [{ title: 'Hasil pencarian', rows }],
                  quoted: m,
                  fallbackText
               })
               return
            } catch { /* fall through to plain text */ }
         }
         await m.reply(fallbackText)
      }

      const sendReferenceList = async (heading, entries, rowId, fallbackLines) => {
         const fallbackText = [heading, '', ...fallbackLines].join('\n')
         if (typeof sock?.sendList === 'function' && entries.length) {
            try {
               await sock.sendList(m.chat, {
                  title: heading,
                  text: heading,
                  buttonText: 'Pilih',
                  sections: [{
                     title: heading,
                     rows: entries.slice(0, 10).map(entry => ({
                        title: truncate(entry.name || '-', 24),
                        description: truncate(entry.description || '', 72),
                        id: rowId(entry)
                     }))
                  }],
                  quoted: m,
                  fallbackText
               })
               return
            } catch { /* fall through to plain text */ }
         }
         await m.reply(fallbackText)
      }

      // Shared Pintarnya failure handling; returns true when handled.
      const handleApiError = async error => {
         if (error?.code === 'PINTARNYA_USAGE') {
            await m.react('❌').catch(() => {})
            await m.reply(`❌ ${error.message}`)
            return true
         }
         if (error instanceof PintarnyaError || error?.name === 'PintarnyaError') {
            await m.react('❌').catch(() => {})
            if (error.code === 'SESSION_EXPIRED') {
               clearPintarnyaSession(user); requestWrite()
               await m.reply(`❌ Sesi Pintarnya kamu sudah kedaluwarsa atau tidak valid dan sudah dihapus. Silakan login ulang di chat pribadi: ${prefix}loker login <cookie>`)
            } else await m.reply(`❌ ${error.message}`)
            return true
         }
         if (error instanceof PintarnyaSessionError) {
            await m.react('❌').catch(() => {})
            await m.reply(`❌ ${error.message}`)
            return true
         }
         return false
      }

      try {
         if (!input) return m.reply(menu())
         const [firstWord, ...restWords] = input.split(/\s+/)
         const subcommand = firstWord.toLowerCase()
         const rest = input.slice(firstWord.length).trim()

         if (['bantuan', 'help', 'menu'].includes(subcommand)) return m.reply(menu())

         // All account subcommands are private-chat only: login must never
         // process a cookie in a group, and status/logout would reveal or
         // change account state there.
         if (['login', 'akun', 'status', 'logout'].includes(subcommand)) {
            if (isGroupChat)
               return m.reply(`🔒 Perintah akun Pintarnya hanya bisa di chat pribadi, demi keamanan sesimu. Chat bot secara pribadi lalu gunakan ${prefix}loker ${subcommand}${subcommand === 'login' ? ' <cookie>' : ''}. Jangan pernah mengirim cookie di grup.`)
            if (!user || typeof user !== 'object')
               return m.reply('❌ Data pengguna tidak tersedia, jadi sesi Pintarnya tidak bisa dikelola saat ini.')
            if (subcommand === 'login') {
               if (!rest)
                  return m.reply(`👉🏻 *Contoh*: ${prefix}loker login nama=FAKE-COOKIE; nama2=FAKE-COOKIE-2\nKirim header Cookie lengkap dari akun Pintarnya kamu sendiri. Cookie adalah kunci akun: jangan bagikan ke siapa pun dan hapus pesan cookie setelah login.`)
               try {
                  setPintarnyaSession(user, m.sender, rest)
               } catch (error) {
                  if (error instanceof PintarnyaSessionError) {
                     await m.react('❌').catch(() => {})
                     return m.reply(error.code === 'SESSION_SECRET_MISSING'
                        ? '❌ sessionSecret belum diatur owner di config.js (string acak minimal 32 karakter), jadi sesi tidak bisa disimpan dengan aman dan tidak disimpan. Minta owner mengaturnya lalu coba lagi.'
                        : `❌ Format cookie tidak valid. Kirim header Cookie lengkap (nama=nilai; nama2=nilai2) atau token sesi saja: ${prefix}loker login <cookie>`)
                  }
                  throw error
               }
               requestWrite()
               await m.react('✅').catch(() => {})
               return m.reply('✅ Sesi Pintarnya tersimpan terenkripsi untuk akunmu. Segera hapus pesan berisi cookie tadi. Cookie adalah kunci akunmu — jangan bagikan ke siapa pun. Gunakan ' +
                  `${prefix}loker akun untuk status dan ${prefix}loker logout untuk mencabut sesi dari bot.`)
            }
            if (subcommand === 'logout') {
               const removed = clearPintarnyaSession(user)
               if (removed) requestWrite()
               await m.react(removed ? '✅' : '❌').catch(() => {})
               return m.reply(removed
                  ? '✅ Sesi Pintarnya kamu sudah dihapus dari bot. Pencarian berikutnya memakai mode tamu.'
                  : 'ℹ️ Kamu memang belum login Pintarnya, jadi tidak ada sesi yang dihapus.')
            }
            const session = pintarnyaSessionStatus(user)
            return m.reply(session.loggedIn
               ? `✅ Kamu login Pintarnya${session.since ? ` sejak ${formatDateTime(session.since)}` : ''}. Gunakan ${prefix}loker logout untuk menghapus sesi.`
               : `👤 Kamu belum login Pintarnya. Pencarian tamu tetap bisa; untuk login: ${prefix}loker login <cookie>`)
         }

         if (subcommand === 'kategori') {
            await m.react('🕒').catch(() => {})
            const categories = await allCategories(api)
            if (!categories.length) {
               await m.react('❌').catch(() => {})
               return m.reply('❌ Daftar kategori Pintarnya sedang kosong/tidak tersedia. Coba lagi nanti.')
            }
            await sendReferenceList(
               '🗂️ Kategori Lowongan Pintarnya',
               categories,
               entry => `${prefix}loker --kategori "${entry.name}"`,
               categories.map((entry, i) => `${i + 1}. ${entry.name} — ${prefix}loker --kategori "${entry.name}"`)
            )
            return m.react('✅').catch(() => {})
         }

         if (subcommand === 'kota') {
            await m.react('🕒').catch(() => {})
            const locations = await allLocations(api)
            const wanted = restWords.join(' ').trim()
            const matches = wanted
               ? locations.filter(place => normalizeName(place.name).includes(normalizeName(wanted)))
               : locations
            if (!matches.length) {
               await m.react('❌').catch(() => {})
               const suggestions = closeMatches(locations, wanted).map(place => place.name)
               return m.reply(`❌ Kota "${wanted}" tidak ditemukan.${suggestions.length ? `\nMungkin maksudmu:\n${suggestions.map(name => `• ${name}`).join('\n')}` : ''}`)
            }
            const shown = matches.slice(0, 50)
            await sendReferenceList(
               wanted ? `📍 Kota mirip "${wanted}"` : '📍 Kota Pintarnya',
               shown,
               entry => `${prefix}loker --kota "${entry.name}"`,
               [
                  ...shown.map((entry, i) => `${i + 1}. ${entry.name} — ${prefix}loker --kota "${entry.name}"`),
                  ...(matches.length > shown.length ? ['', `Menampilkan ${shown.length} dari ${matches.length} kota. Persempit: ${prefix}loker kota <nama>`] : [])
               ]
            )
            return m.react('✅').catch(() => {})
         }

         if (subcommand === 'serupa') {
            const id = restWords[0] || ''
            if (!/^\d+$/.test(id) || Number(id) <= 0)
               return m.reply(`👉🏻 *Contoh*: ${prefix}loker serupa 12345\nID lowongan harus berupa angka (lihat ID di hasil pencarian).`)
            const cookie = await sessionCookie()
            if (cookie === undefined) return
            await m.react('🕒').catch(() => {})
            const jobs = await api.pintarnyaSimilarJobs(id, cookie ? { cookie } : {})
            if (!jobs.length) {
               await m.react('✅').catch(() => {})
               return m.reply(`🔍 Tidak ada lowongan serupa untuk ID ${id}. Coba pencarian lain: ${prefix}loker <kata kunci>`)
            }
            await sendJobs(jobs.slice(0, PAGE_SIZE), `💼 Lowongan serupa dengan ID ${id} (${jobs.length} ditemukan)`)
            return m.react('✅').catch(() => {})
         }

         // Search (keywords and/or filters).
         const parsed = parsePintarnyaArgs(input)
         const hasFilter = ['city', 'category', 'minSalary', 'education', 'wfh', 'parttime', 'fulltime', 'noExperience']
            .some(key => parsed[key])
         if (!parsed.query && !hasFilter) return m.reply(menu())
         if (parsed.parttime && parsed.fulltime)
            throw usageError('Pilih salah satu: --parttime atau --fulltime, tidak bisa keduanya.')

         const cookie = await sessionCookie()
         if (cookie === undefined) return
         await m.react('🕒').catch(() => {})

         const options = { page: parsed.page, pageSize: PAGE_SIZE }
         if (parsed.query) options.query = parsed.query
         if (cookie) options.cookie = cookie
         if (parsed.minSalary) options.min_salary = parsed.minSalary
         if (parsed.noExperience) options.filter_no_experience = true
         if (parsed.city) {
            const place = resolveNamed(await allLocations(api), parsed.city, 'Kota', `${prefix}loker kota ${parsed.city}`)
            if (/prov/i.test(String(place.type || ''))) options.province_id = place.id
            else options.city_id = place.id
         }
         if (parsed.category) {
            const category = resolveNamed(await allCategories(api), parsed.category, 'Kategori', `${prefix}loker kategori`)
            options.job_category = category.id
         }
         if (parsed.wfh) {
            // Resolve from the live filter list; documented fallback is the
            // gist's type_of_work value 2 ("Kerja dari Rumah") when the
            // filter list cannot be read or has no matching option.
            let value = 2
            try {
               const { option } = await filterOption(api, 'type_of_work', /rumah|wfh|remote|jarak jauh/i)
               if (option) value = option.value
            } catch { /* keep documented fallback */ }
            options.type_of_work = value
         }
         if (parsed.parttime || parsed.fulltime) {
            const label = parsed.parttime ? '--parttime' : '--fulltime'
            const { option, available } = await filterOption(api, 'type_of_employment',
               parsed.parttime ? /paruh|part/i : /penuh|full/i)
            if (!option)
               throw usageError(`Filter ${label} tidak tersedia di daftar filter Pintarnya saat ini.${available.length ? ` Pilihan tipe pekerjaan: ${available.join(', ')}.` : ''}`)
            options.type_of_employment = option.value
         }
         if (parsed.education) {
            const { option, available } = await filterOption(api, 'education_level',
               new RegExp(`^${parsed.education.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'))
            const fallback = option || (await filterOption(api, 'education_level',
               new RegExp(parsed.education.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))).option
            if (!fallback)
               throw usageError(`Pendidikan "${parsed.education}" tidak ditemukan.${available.length ? ` Pilihan: ${available.join(', ')}.` : ''}`)
            options.education_level = fallback.value
         }

         const result = await api.pintarnyaSearchJobs(options)
         const jobs = result.items || []
         if (!jobs.length) {
            await m.react('✅').catch(() => {})
            return m.reply([
               `🔍 Tidak ada lowongan${parsed.query ? ` untuk "${parsed.query}"` : ''}${parsed.page > 1 ? ` di halaman ${parsed.page}` : ''}.`,
               'Coba kata kunci lebih umum, longgarkan filter (mis. turunkan --gaji), atau lihat kategori:',
               `${prefix}loker kategori`
            ].join('\n'))
         }
         const totalPage = result.totalPage ?? parsed.page
         const footer = [
            `📄 Halaman ${result.page ?? parsed.page} dari ${totalPage}${result.totalData != null ? ` • ${result.totalData} lowongan` : ''}`,
            ...(parsed.page < totalPage ? [`Halaman berikutnya: ${rebuildCommand(prefix, parsed, parsed.page + 1)}`] : []),
            ...(parsed.page > 1 ? [`Halaman sebelumnya: ${rebuildCommand(prefix, parsed, parsed.page - 1)}`] : [])
         ]
         await sendJobs(jobs, `💼 Lowongan Pintarnya${parsed.query ? ` — "${parsed.query}"` : ''}`, footer)
         return m.react('✅').catch(() => {})
      } catch (error) {
         if (await handleApiError(error)) return
         reportError('Plugin explore/pintarnya', error)
         await m.react('❌').catch(() => {})
         return m.reply('❌ Terjadi kesalahan tak terduga saat mengakses Pintarnya. Coba lagi nanti.')
      }
   }
}
