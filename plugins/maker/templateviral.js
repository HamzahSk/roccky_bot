// plugins/maker/templateviral.js — .tviral/.templateviral: katalog
// Template Viral (templateviral.web.id) preset Alight Motion + template
// CapCut, terintegrasi render .jjam (AM) dan .capcut (CapCut).
//
// Batas jujur integrasi: halaman publik Template Viral tidak membuka
// link preset alight.link maupun template_id CapCut. Jadi:
// - CapCut: judul dipadankan ke hasil .capcut cari; padanan kuat (bukan
//   Pro) dapat tombol render yang masuk handler .capcut asli (gate
//   premium/limit 3/antrean tetap berlaku), selain itu tombol cari.
// - Alight Motion: panduan + tombol preview/editor; render asli jalan
//   lewat .jjam <link preset> bila user punya link presetnya (antrean,
//   resolusi, mode foto di sesi .jjam).
// Browse/cari/preview/acak: limit 1 manual refund bila gagal;
// menu/detail/terkait/render (langkah antara): gratis. Partner/owner bebas.
import {
   parseTemplateViralId, pickTemplateViralCapcutMatch, templateViralDetail,
   templateViralListing, templateViralSearch
} from '../../lib/scrapers/templateviral.js'
import { capcutSearch } from '../../lib/scrapers/capcut.js'
import { reportError } from '../../lib/runtime.js'

export const TVIRAL_LIMIT_COST = 1
const PAGE_SIZE = 9 // + row "halaman berikutnya" = maks 10 row list

const SUBCOMMANDS = [
   'menu', 'help', 'bantuan', 'cara', 'am', 'capcut', 'cc', 'cari', 'search',
   'detail', 'info', 'preview', 'terkait', 'related', 'acak', 'random', 'render'
]

// Parse murni untuk test. Tanpa subcommand = menu; id/URL langsung =
// detail; kata lain = pencarian judul.
export const parseTemplateViralCommand = text => {
   const input = String(text || '').trim()
   if (!input) return { sub: 'menu', rest: '' }
   const [first = '', ...restWords] = input.split(/\s+/).filter(Boolean)
   const sub = first.toLowerCase()
   if (SUBCOMMANDS.includes(sub)) return { sub, rest: restWords.join(' ') }
   try {
      parseTemplateViralId(first)
      return { sub: 'detail', rest: first }
   } catch { /* bukan id/URL: anggap kata kunci */ }
   return { sub: 'cari', rest: input }
}

// Argumen browse: [facet] [halaman], facet ramah user:
// "3-foto" / "3 foto" / "9-16" / "9:16"; angka tunggal = halaman.
export const parseTemplateViralBrowse = rest => {
   const tokens = String(rest || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
   let facet = null
   let page = 1
   for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]
      if (/^\d+$/.test(token) && tokens[index + 1] === 'foto') { facet = `${token}-foto`; index++ }
      else if (/^\d{1,2}:\d{1,2}$/.test(token)) facet = token.replace(':', '-')
      else if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(token)) facet = token
      else if (/^\d+$/.test(token)) page = Math.max(1, Number(token))
      else facet = token
   }
   return { facet, page }
}

const truncate = (value, max) => {
   const text = String(value || '')
   return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
export const formatTemplateViralDuration = seconds => {
   const value = Number(seconds)
   if (!Number.isFinite(value) || value <= 0) return null
   const rounded = Math.round(value)
   return rounded >= 60 ? `${Math.floor(rounded / 60)}m ${rounded % 60}d` : `${rounded} detik`
}
export const templateViralAppLabel = app =>
   app === 'capcut' ? '✂️ CapCut' : app === 'alight-motion' ? '🎬 Alight Motion' : '❔ App tidak diketahui'

const itemMeta = item => [
   item.app ? templateViralAppLabel(item.app) : null,
   item.slots ? `🖼️ ${item.slots} foto` : null,
   formatTemplateViralDuration(item.durationS) ? `⏱️ ${formatTemplateViralDuration(item.durationS)}` : null
].filter(Boolean).join(' • ')

export const formatTemplateViralList = (items, prefix, heading, extraLines = []) => [
   heading,
   '',
   ...(items || []).map((item, index) => [
      `${index + 1}. *${item.title}*`,
      itemMeta(item) ? `   ${itemMeta(item)}` : null,
      `   ${prefix}tviral detail ${item.id}`
   ].filter(Boolean).join('\n')),
   ...extraLines
].join('\n')

export const formatTemplateViralDetail = (detail, prefix) => {
   const lines = [
      `🔥 *${detail.title}*`,
      templateViralAppLabel(detail.app)
   ]
   const meta = [
      detail.slots ? `🖼️ Slot foto: *${detail.slots}*` : null,
      formatTemplateViralDuration(detail.durationS) ? `⏱️ Durasi: ${formatTemplateViralDuration(detail.durationS)}` : null,
      detail.ratio ? `📐 Rasio: ${detail.ratio}` : null
   ].filter(Boolean)
   if (meta.length) lines.push(meta.join(' • '))
   if (detail.author) lines.push(`👤 Kreator: ${detail.author}`)
   if (detail.songs?.length) lines.push(`🎵 Lagu: ${detail.songs.join(' · ')}`)
   if (detail.texts?.length) lines.push(`💬 Teks di template: ${detail.texts.join(' · ')}`)
   lines.push(`🆔 ID: ${detail.id}`, '')
   lines.push(`▶️ Preview: ${prefix}tviral preview ${detail.id}`)
   lines.push(detail.app === 'capcut'
      ? `🎬 Render CapCut: ${prefix}tviral render ${detail.id} (dipadankan ke template CapCut, render premium)`
      : detail.app === 'alight-motion'
         ? `🎬 Render AM: ${prefix}tviral render ${detail.id} (panduan render preset)`
         : `🎬 Render: ${prefix}tviral render ${detail.id}`)
   lines.push(`🔀 Terkait: ${prefix}tviral terkait ${detail.id}`)
   lines.push(`🌐 Buka editor Template Viral: ${detail.editorUrl}`)
   return lines.join('\n')
}

const isCapcutProCandidate = candidate => candidate?.premium === true || candidate?.free === false

export const createTemplateViralPlugin = (deps = {}) => {
   const api = {
      templateViralListing, templateViralDetail, templateViralSearch,
      capcutSearch, ...(deps.api || {})
   }
   const random = deps.random || Math.random

   const usage = prefix => [
      '🔥 *Template Viral — preset AM & template CapCut*',
      '',
      `🎬 ${prefix}tviral am [facet] [halaman] — preset Alight Motion (facet: 3-foto, 9-16)`,
      `✂️ ${prefix}tviral capcut [facet] [halaman] — template CapCut`,
      `🔎 ${prefix}tviral cari <kata> — cari judul di katalog`,
      `📄 ${prefix}tviral detail <id/url> (atau ${prefix}tviral <id>) — kartu template + tombol`,
      `▶️ ${prefix}tviral preview <id> — video preview`,
      `🔀 ${prefix}tviral terkait <id> — template terkait`,
      `🎲 ${prefix}tviral acak [am|capcut] — template acak`,
      '',
      '*Integrasi render:*',
      `🎬 ${prefix}tviral render <id> — CapCut: judul dipadankan ke template CapCut; padanan kuat dapat tombol render .capcut asli (premium, limit 3, antrean). AM: panduan render lewat ${prefix}jjam <link preset> (antrean/resolusi/mode foto).`,
      'Catatan jujur: Template Viral tidak membuka link preset alight.link / template_id CapCut di halaman publik, jadi render AM butuh link preset dari kamu dan render CapCut dipadankan dari judul — cek preview dulu ya.',
      '',
      'Browse/cari/preview/acak: limit 1 (refund bila gagal), menu/detail/terkait gratis. Partner/owner bebas.'
   ].join('\n')

   // Reservasi limit manual sinkron (pola capcut/amrender).
   const reserveLimit = (user, db, cost, bypass) => {
      if (bypass) return { ok: true, refund: () => {} }
      if (!user || !(Number(user.limit) >= cost)) return { ok: false, refund: () => {} }
      user.limit -= cost
      const resetDate = user.limitResetDate
      db?.requestWrite?.()
      let refunded = false
      return {
         ok: true,
         refund: () => {
            if (refunded) return
            refunded = true
            if (user.limitResetDate === resetDate) {
               user.limit += cost
               db?.requestWrite?.()
            }
         }
      }
   }
   const withLimit = async (m, ctx, feature, work) => {
      const prefix = ctx.isPrefix || '.'
      const reservation = reserveLimit(ctx.user, ctx.db, TVIRAL_LIMIT_COST,
         ctx.isOwner || ctx.isPartner)
      if (!reservation.ok)
         return m.reply(`⚠️ Limit tidak cukup (perlu ${TVIRAL_LIMIT_COST}) untuk ${feature}. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
      try {
         return await work()
      } catch (error) {
         reservation.refund()
         reportError('Plugin maker/templateviral', error)
         return m.reply(`❌ ${error.message} Limit tidak terpotong.`)
      }
   }

   // Tombol quick_reply saja: helper native-flow tidak mengizinkan
   // quick_reply dicampur CTA url, jadi link editor ada di teks kartu.
   const sendButtons = async (m, sock, { text, header, footer, buttons, image }) => {
      if (typeof sock?.sendButton === 'function' && buttons?.length) {
         try {
            return await sock.sendButton(m.chat, {
               text, header, footer, buttons, fallbackText: text, quoted: m,
               ...(image ? { image } : {})
            })
         } catch { /* jatuh ke teks biasa */ }
      }
      return sock.sendText(m.chat, text, m)
   }
   const sendList = async (m, sock, { title, text, buttonText, footer, rows, fallbackText }) => {
      if (typeof sock?.sendList === 'function' && rows?.length) {
         try {
            return await sock.sendList(m.chat, {
               title, text, buttonText, footer,
               sections: [{ title: truncate(title, 24), rows }],
               quoted: m, fallbackText
            })
         } catch { /* jatuh ke teks biasa */ }
      }
      return m.reply(fallbackText)
   }
   const rowsOf = (items, prefix) => items.map(item => ({
      title: truncate(item.title, 24),
      description: truncate(itemMeta(item) || `ID ${item.id}`, 72),
      id: `${prefix}tviral detail ${item.id}`
   }))

   const menu = (m, ctx) => {
      const prefix = ctx.isPrefix || '.'
      return sendButtons(m, ctx.sock, {
         text: usage(prefix),
         header: '🔥 Template Viral',
         footer: 'Preset AM • Template CapCut • Render terintegrasi',
         buttons: [
            { type: 'reply', displayText: '🎬 Preset AM', id: `${prefix}tviral am` },
            { type: 'reply', displayText: '✂️ Template CapCut', id: `${prefix}tviral capcut` },
            { type: 'reply', displayText: '🎲 Acak', id: `${prefix}tviral acak` },
            { type: 'reply', displayText: '❓ Cara pakai', id: `${prefix}tviral cara` }
         ]
      })
   }

   const browse = (m, ctx, app, rest) => {
      const prefix = ctx.isPrefix || '.'
      const { facet, page } = parseTemplateViralBrowse(rest)
      const label = app === 'capcut' ? 'template CapCut' : 'preset Alight Motion'
      return withLimit(m, ctx, `browse ${label}`, async () => {
         await m.react('🕒').catch(() => {})
         const listing = await api.templateViralListing(app, facet)
         const totalPages = Math.max(1, Math.ceil(listing.items.length / PAGE_SIZE))
         const current = Math.min(page, totalPages)
         const items = listing.items.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
         const sub = app === 'capcut' ? 'capcut' : 'am'
         const nextCommand = current < totalPages
            ? `${prefix}tviral ${sub}${facet ? ` ${facet}` : ''} ${current + 1}` : null
         const heading = `${app === 'capcut' ? '✂️' : '🎬'} *Template Viral — ${label}${facet ? ` (${facet})` : ''}* halaman ${current}/${totalPages}`
         const fallbackText = formatTemplateViralList(items, prefix, heading, [
            '',
            nextCommand ? `➡️ Halaman berikutnya: ${nextCommand}` : '🏁 Halaman terakhir.',
            `Facet lain: ${prefix}tviral ${sub} 3-foto • ${prefix}tviral ${sub} 9-16`
         ])
         const rows = rowsOf(items, prefix)
         if (nextCommand) rows.push({
            title: '➡️ Halaman berikutnya',
            description: `Halaman ${current + 1} dari ${totalPages}`,
            id: nextCommand
         })
         return sendList(m, ctx.sock, {
            title: heading.replace(/\*/g, ''),
            text: `Ketuk template untuk detail (halaman ${current}/${totalPages}):`,
            buttonText: 'Pilih template',
            footer: 'Detail gratis • Preview/render dari kartu detail',
            rows, fallbackText
         })
      })
   }

   const search = (m, ctx, query) => {
      const prefix = ctx.isPrefix || '.'
      if (!query) return m.reply(`👉🏻 *Contoh*: ${prefix}tviral cari jj foto`)
      return withLimit(m, ctx, 'cari Template Viral', async () => {
         await m.react('🕒').catch(() => {})
         const results = await api.templateViralSearch(query)
         if (!results.length)
            return m.reply(`❌ Tidak ada template yang cocok dengan “${query}” di katalog publik Template Viral. Coba kata lain, atau browse: ${prefix}tviral am / ${prefix}tviral capcut`)
         const shown = results.slice(0, 10)
         const fallbackText = formatTemplateViralList(shown, prefix,
            `🔎 *Template Viral: ${query}* (${results.length} hasil)`, [
               '', `Ketuk hasil / ketik ${prefix}tviral detail <id> untuk kartu + tombol preview/render.`
            ])
         return sendList(m, ctx.sock, {
            title: '🔎 Template Viral',
            text: `Hasil untuk “${query}” — ketuk untuk detail:`,
            buttonText: 'Pilih template',
            footer: 'Preset AM • Template CapCut',
            rows: rowsOf(shown, prefix), fallbackText
         })
      })
   }

   const detailCard = (m, ctx, detail) => {
      const prefix = ctx.isPrefix || '.'
      return sendButtons(m, ctx.sock, {
         text: formatTemplateViralDetail(detail, prefix),
         header: '🔥 Template Viral',
         footer: templateViralAppLabel(detail.app),
         image: detail.cover,
         buttons: [
            { type: 'reply', displayText: '▶️ Preview', id: `${prefix}tviral preview ${detail.id}` },
            {
               type: 'reply',
               displayText: detail.app === 'capcut' ? '🎬 Render CapCut' : '🎬 Render AM',
               id: `${prefix}tviral render ${detail.id}`
            },
            { type: 'reply', displayText: '🔀 Terkait', id: `${prefix}tviral terkait ${detail.id}` }
         ]
      })
   }
   const detail = async (m, ctx, input) => {
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}tviral detail 532`)
      try {
         await m.react('🕒').catch(() => {})
         return await detailCard(m, ctx, await api.templateViralDetail(input))
      } catch (error) {
         reportError('Plugin maker/templateviral detail', error)
         return m.reply(`❌ ${error.message}`)
      }
   }

   const related = async (m, ctx, input) => {
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}tviral terkait 532`)
      try {
         await m.react('🕒').catch(() => {})
         const data = await api.templateViralDetail(input)
         if (!data.related?.length)
            return m.reply(`🔀 Belum ada template terkait untuk *${data.title}*. Browse lain: ${prefix}tviral am / ${prefix}tviral capcut`)
         const shown = data.related.slice(0, 10)
         const fallbackText = formatTemplateViralList(shown, prefix,
            `🔀 *Terkait: ${data.title}*`, ['', `Detail asal: ${prefix}tviral detail ${data.id}`])
         return sendList(m, ctx.sock, {
            title: '🔀 Template terkait',
            text: `Terkait dengan “${truncate(data.title, 60)}” — ketuk untuk detail:`,
            buttonText: 'Pilih template',
            footer: 'Template Viral',
            rows: rowsOf(shown, prefix), fallbackText
         })
      } catch (error) {
         reportError('Plugin maker/templateviral related', error)
         return m.reply(`❌ ${error.message}`)
      }
   }

   const preview = (m, ctx, input) => {
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}tviral preview 532`)
      return withLimit(m, ctx, 'preview Template Viral', async () => {
         await m.react('🕒').catch(() => {})
         const data = await api.templateViralDetail(input)
         const caption = [
            `▶️ *${data.title}*`,
            itemMeta(data) || null,
            `🎬 Render: ${prefix}tviral render ${data.id} • 🔀 Terkait: ${prefix}tviral terkait ${data.id}`,
            `🌐 Editor: ${data.editorUrl}`
         ].filter(Boolean).join('\n')
         await ctx.sock.sendMedia(m.chat, data.previewUrl, caption, m,
            { type: 'video', mimetype: 'video/mp4' })
         return sendButtons(m, ctx.sock, {
            text: `Lanjut dari *${data.title}*?`,
            header: '🔥 Template Viral',
            footer: templateViralAppLabel(data.app),
            buttons: [
               {
                  type: 'reply',
                  displayText: data.app === 'capcut' ? '🎬 Render CapCut' : '🎬 Render AM',
                  id: `${prefix}tviral render ${data.id}`
               },
               { type: 'reply', displayText: '🔀 Terkait', id: `${prefix}tviral terkait ${data.id}` },
               { type: 'reply', displayText: '📄 Detail', id: `${prefix}tviral detail ${data.id}` }
            ]
         })
      })
   }

   const randomTemplate = (m, ctx, rest) => {
      const app = ['capcut', 'cc'].includes(String(rest || '').trim().toLowerCase())
         ? 'capcut'
         : ['am', 'alight-motion'].includes(String(rest || '').trim().toLowerCase())
            ? 'alight-motion' : null
      return withLimit(m, ctx, 'template acak', async () => {
         await m.react('🕒').catch(() => {})
         const listing = await api.templateViralListing(app)
         const pick = listing.items[Math.floor(random() * listing.items.length)] || listing.items[0]
         return detailCard(m, ctx, await api.templateViralDetail(pick.id))
      })
   }

   const renderCapcut = async (m, ctx, data) => {
      const prefix = ctx.isPrefix || '.'
      let match = null
      let searchFailed = false
      try {
         const { results } = await api.capcutSearch(data.title)
         match = pickTemplateViralCapcutMatch(data, (results || []).filter(item => !isCapcutProCandidate(item)))
      } catch (error) {
         searchFailed = true
         reportError('Plugin maker/templateviral capcut match', error)
      }
      if (match?.strong) {
         const candidate = match.candidate
         const text = [
            `🎬 *Render CapCut: ${data.title}*`,
            '',
            `Padanan kuat di CapCut: *${candidate.title}*` +
               (candidate.free === true ? ' 🆓 Gratis' : ' ❔ Status gratis dicek ulang sebelum render'),
            'Dipadankan dari judul (Template Viral tidak membuka template_id CapCut-nya) — cek preview dulu ya.',
            '',
            `▶️ Render di CapCut (premium, limit 3, antrean): ${prefix}capcut render ${candidate.id}`,
            `▶️ Preview Template Viral: ${prefix}tviral preview ${data.id}`,
            `🔀 Terkait: ${prefix}tviral terkait ${data.id}`,
            `🌐 Buka editor Template Viral: ${data.editorUrl}`
         ].join('\n')
         return sendButtons(m, ctx.sock, {
            text, header: '🎬 Render CapCut', footer: 'Render premium via .capcut',
            image: data.cover,
            buttons: [
               { type: 'reply', displayText: '▶️ Render di CapCut', id: `${prefix}capcut render ${candidate.id}` },
               { type: 'reply', displayText: '▶️ Preview', id: `${prefix}tviral preview ${data.id}` },
               { type: 'reply', displayText: '🔀 Terkait', id: `${prefix}tviral terkait ${data.id}` }
            ]
         })
      }
      const query = truncate(data.title, 60)
      const text = [
         `🎬 *Render CapCut: ${data.title}*`,
         '',
         searchFailed
            ? 'Pencarian padanan di CapCut lagi gagal dari server ini.'
            : 'Belum ketemu padanan judul yang cukup kuat (dan bukan Pro) di CapCut.',
         'Template Viral tidak membuka template_id CapCut-nya di halaman publik, jadi bot tidak bisa render langsung dari id ini.',
         '',
         `🔍 Cari manual di CapCut: ${prefix}capcut cari ${query}`,
         `▶️ Preview Template Viral: ${prefix}tviral preview ${data.id}`,
         `🔀 Terkait: ${prefix}tviral terkait ${data.id}`,
         `🌐 Buka editor Template Viral: ${data.editorUrl}`
      ].join('\n')
      return sendButtons(m, ctx.sock, {
         text, header: '🎬 Render CapCut', footer: 'Padanan belum kuat',
         image: data.cover,
         buttons: [
            { type: 'reply', displayText: '🔍 Cari di CapCut', id: `${prefix}capcut cari ${query}` },
            { type: 'reply', displayText: '▶️ Preview', id: `${prefix}tviral preview ${data.id}` },
            { type: 'reply', displayText: '🔀 Terkait', id: `${prefix}tviral terkait ${data.id}` }
         ]
      })
   }

   const renderAm = (m, ctx, data) => {
      const prefix = ctx.isPrefix || '.'
      const text = [
         `🎬 *Render AM: ${data.title}*`,
         itemMeta(data) || null,
         '',
         'Template Viral tidak membuka link preset alight.link di halaman publik, jadi bot tidak bisa mengambil preset ini langsung dari id-nya.',
         '',
         '*Punya link presetnya?* Render asli jalan di sesi AM bot:',
         `${prefix}jjam <link preset>`,
         'Di sesi itu kamu kumpul foto/video sejumlah slot, pilih mode foto (crop/fit/blur/normal) dan resolusi sesuai tier, lalu masuk antrean render global.',
         '',
         `▶️ Preview: ${prefix}tviral preview ${data.id}`,
         `🔀 Terkait: ${prefix}tviral terkait ${data.id}`,
         `🌐 Buka editor Template Viral: ${data.editorUrl}`
      ].filter(line => line != null).join('\n')
      return sendButtons(m, ctx.sock, {
         text, header: '🎬 Render Alight Motion', footer: `Render asli via ${prefix}jjam`,
         image: data.cover,
         buttons: [
            { type: 'reply', displayText: '▶️ Preview', id: `${prefix}tviral preview ${data.id}` },
            { type: 'reply', displayText: '🔀 Terkait', id: `${prefix}tviral terkait ${data.id}` },
            { type: 'reply', displayText: '🎬 Preset AM lain', id: `${prefix}tviral am` }
         ]
      })
   }

   const render = async (m, ctx, input) => {
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}tviral render 532`)
      try {
         await m.react('🕒').catch(() => {})
         const data = await api.templateViralDetail(input)
         if (data.app === 'capcut') return await renderCapcut(m, ctx, data)
         if (data.app === 'alight-motion') return renderAm(m, ctx, data)
         return m.reply([
            `🎬 *${data.title}*`,
            'App template ini tidak diketahui dari halaman publiknya, jadi jalur rendernya belum bisa ditentukan.',
            `▶️ Preview: ${prefix}tviral preview ${data.id}`,
            `🌐 Buka editor Template Viral: ${data.editorUrl}`
         ].join('\n'))
      } catch (error) {
         reportError('Plugin maker/templateviral render', error)
         return m.reply(`❌ ${error.message}`)
      }
   }

   const handler = {
      command: ['tviral'],
      hidden: ['templateviral'],
      category: 'maker',
      limit: false, // manual: browse/cari/preview/acak 1, sisanya gratis
      async run(m, ctx) {
         const { sub, rest } = parseTemplateViralCommand(ctx.text)
         if (['menu', 'help', 'bantuan', 'cara'].includes(sub)) return menu(m, ctx)
         if (sub === 'am') return browse(m, ctx, 'alight-motion', rest)
         if (sub === 'capcut' || sub === 'cc') return browse(m, ctx, 'capcut', rest)
         if (sub === 'cari' || sub === 'search') return search(m, ctx, rest)
         if (sub === 'detail' || sub === 'info') return detail(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'preview') return preview(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'terkait' || sub === 'related') return related(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'acak' || sub === 'random') return randomTemplate(m, ctx, rest)
         if (sub === 'render') return render(m, ctx, rest.split(/\s+/)[0])
         return menu(m, ctx)
      }
   }
   return { handlers: [handler], usage }
}

export default createTemplateViralPlugin().handlers
