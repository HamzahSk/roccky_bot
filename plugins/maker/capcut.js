// plugins/maker/capcut.js — .capcut/.ccrender: template CapCut.
//
// Permukaan: cari/detail/download template gratis + stalk creator untuk
// semua user (cari/download/stalk limit 1 manual refund bila gagal,
// detail gratis sebagai langkah antara); render foto ke template
// dan login akun CapCut KHUSUS premium (owner/partner bisa, free diarahkan
// .buyprem). Login utama: akun temp-mail dibuat otomatis per user
// (provider TempMail.id lalu generator.email via lib/temp-mail.js;
// register OTP, cooldown buat akun 1x/jam setelah berhasil termasuk recreate,
// percobaan gagal hanya jeda anti-spam 1 menit, owner/partner bebas); alternatif:
// cookie akun sendiri, hanya chat pribadi. Sesi terenkripsi per user di
// lib/capcut-session.js (sessionSecret); kredensial tidak pernah diecho,
// email temp-mail hanya ditampilkan tersamar.
//
// Render mirip .jjam: kartu metadata -> kumpul foto (langsung / quote +
// add) -> mode foto crop/fit/blur/normal (lib/photo-fit.js, diterapkan
// saat render dari foto asli, hasil maks 2 MiB) -> gas/batal/status ->
// antrean global berprioritas premium (owner
// bypass tanpa memakan slot) -> satu pesan progres di-edit per fase
// (antre/upload/draft/render/download) -> MP4. Limit render 3 manual,
// refund penuh bila batal/kedaluwarsa/gagal; partner/owner bebas.
// Template Pro ditolak sebelum kumpul foto (akun render bukan Pro).
// Render dicatat sebagai job persisten 'capcut-render' (payload aman:
// tanpa cookie/password) agar restart bisa resume polling task CapCut
// yang sama atau mengulang dari foto ter-upload.
import {
   capcut, capcutAccount, capcutDetail, capcutDownloadNoWatermark,
   capcutLogin, capcutParseCookies, capcutRegisterSendCode,
   capcutRegisterVerify, capcutRender, capcutRenderStatus, capcutSearch,
   capcutStalkCreator, capcutWorkspace
} from '../../lib/scrapers/capcut.js'
import { tempMailReceiveCode } from '../../lib/temp-mail.js'
import {
   CapcutSessionError, assertCapcutSessionSecret, capcutSessionStatus, capcutState, clearCapcutSession,
   generateCapcutPassword, getCapcutSession, maskEmail, randomAdultBirthday,
   setCapcutSession, setCapcutState
} from '../../lib/capcut-session.js'
import { processImageTool } from '../../lib/functions/image-tools.js'
import { fetchBuffer, fetchResource, publicUrl } from '../../lib/http.js'
import { completeJob, createJob, registerJobHandler, releaseJob, updateJob } from '../../lib/job-recovery.js'
import {
   PHOTO_FIT_LABELS, PHOTO_FIT_MODES, fitPhoto, normalizePhotoFitMode, parsePhotoFitRatio
} from '../../lib/photo-fit.js'
import { albumCache, isAlbumQuoted } from '../../lib/album-cache.js'
import { reportError } from '../../lib/runtime.js'
import { messageOwnedByFeatureSession, registerFeatureSessionProvider } from '../../lib/feature-sessions.js'
import { catbox, quax, uguu } from '../../lib/scrapers/uploader.js'

export const CAPCUT_RENDER_LIMIT_COST = 3
export const CAPCUT_SEARCH_LIMIT_COST = 1
export const CAPCUT_ACCOUNT_COOLDOWN_MS = 60 * 60 * 1000
export const CAPCUT_ACCOUNT_ATTEMPT_COOLDOWN_MS = 60 * 1000
export const CAPCUT_MAX_PHOTO_BYTES = 2 * 1024 * 1024
const MAX_PHOTOS = 30

export const capcutConfig = (raw = globalThis.capcut) => {
   const source = raw && typeof raw === 'object' ? raw : {}
   const int = (value, fallback, max) =>
      Number.isSafeInteger(value) && value > 0 ? Math.min(value, max) : fallback
   return {
      maxConcurrentRenders: int(source.maxConcurrentRenders, 2, 5),
      sessionTimeoutMs: int(source.sessionTimeoutMs, 5 * 60 * 1000, 60 * 60 * 1000)
   }
}

// Render + login khusus premium; partner/owner termasuk premium di
// listener, tapi tier dibedakan untuk antrean (owner bypass, partner
// prioritas di atas premium) dan bebas limit (partner/owner).
export const capcutTierOf = ({ isOwner, isPartner, isPremium } = {}) =>
   isOwner ? 'owner' : isPartner ? 'partner' : isPremium ? 'premium' : 'free'
export const canUseCapcutRender = tier => ['owner', 'partner', 'premium'].includes(tier)

const SUBCOMMANDS = [
   'cari', 'search', 'detail', 'download', 'unduh', 'stalk', 'login',
   'akun', 'status-akun', 'logout', 'recreate', 'buat-ulang', 'render',
   'gas', 'batal', 'cancel', 'status', 'add', 'mode', 'help', 'bantuan', 'menu'
]

// Parse murni untuk test: command ccrender/cc selalu render; .capcut
// tanpa subcommand = legacy download URL / bantuan.
export const parseCapcutCommand = (text, command = 'capcut') => {
   const input = String(text || '').trim()
   const [first = '', ...restWords] = input.split(/\s+/).filter(Boolean)
   const sub = first.toLowerCase()
   // 'cc' adalah alias lama .capcut (legacy download tetap jalan);
   // hanya ccrender yang selalu berarti render.
   if (command === 'ccrender') {
      if (['gas', 'batal', 'cancel', 'status', 'add', 'mode'].includes(sub))
         return { sub, rest: restWords.join(' ') }
      return { sub: 'render', rest: input }
   }
   if (SUBCOMMANDS.includes(sub))
      return { sub, rest: input.slice(first.length).trim() }
   return { sub: '', rest: input }
}

const num = value => Number.isFinite(Number(value)) && value != null ? Number(value) : null
const fmtCount = value => num(value) == null ? null : Number(value).toLocaleString('id-ID')
export const formatCapcutDuration = durationMs => {
   const ms = num(durationMs)
   if (ms == null) return null
   const seconds = Math.round(ms / 1000)
   return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}d` : `${seconds} detik`
}
const creatorName = detail => {
   const creator = detail?.creator
   if (typeof creator === 'string') return creator
   return creator?.name || creator?.username || detail?.creatorName || null
}
const creatorIdOf = detail =>
   (typeof detail?.creator === 'object' ? detail.creator?.id : null) || detail?.creatorId || null
export const isCapcutPro = detail => detail?.premium === true || detail?.free === false
// free/premium bisa null (tidak diketahui dari API): jangan mengarang label;
// gate gratis final tetap dicek scraper sebelum upload render.
export const capcutStatusLabel = detail =>
   isCapcutPro(detail) ? '👑 Pro' : detail?.free === true ? '🆓 Gratis' : '❔ Status belum diketahui'
export const capcutPhotoSlots = detail => {
   const slots = num(detail?.photoSlots)
   return Math.min(MAX_PHOTOS, Math.max(1, slots == null ? 1 : Math.round(slots)))
}

const templateLine = (item, index, prefix) => [
   `${index + 1}. *${item.title || 'Tanpa judul'}* ${capcutStatusLabel(item)}`,
   [
      (typeof item.creator === 'string' ? item.creator : item.creator?.name || item.creator?.username) &&
         `👤 ${typeof item.creator === 'string' ? item.creator : item.creator.name || item.creator.username}`,
      formatCapcutDuration(item.durationMs) && `⏱️ ${formatCapcutDuration(item.durationMs)}`,
      fmtCount(item.uses) && `▶️ ${fmtCount(item.uses)} dipakai`,
      fmtCount(item.likes) && `❤️ ${fmtCount(item.likes)}`
   ].filter(Boolean).join(' • '),
   `   ${prefix}capcut detail ${item.id}`
].filter(Boolean).join('\n')

export const formatCapcutSearch = (results, prefix, query) => [
   `🎬 *Template CapCut: ${query}*`,
   '',
   ...(results || []).map((item, index) => templateLine(item, index, prefix)),
   '',
   `Ketuk hasil / ketik ${prefix}capcut detail <id> untuk detail, render (premium), atau download template gratis.`
].join('\n')

export const formatCapcutDetail = (detail, prefix) => {
   const lines = [
      `🎬 *${detail.title || 'Template CapCut'}* ${capcutStatusLabel(detail)}`
   ]
   const creator = creatorName(detail)
   if (creator) lines.push(`👤 Creator: ${creator}${detail.creator?.username ? ` (@${detail.creator.username})` : ''}`)
   const duration = formatCapcutDuration(detail.durationMs)
   if (duration) lines.push(`⏱️ Durasi: ${duration}`)
   const ratio = detail.ratio || (detail.width && detail.height ? `${detail.width}×${detail.height}` : null)
   if (ratio) lines.push(`📐 Rasio/resolusi: ${ratio}`)
   lines.push(`🖼️ Slot foto: *${capcutPhotoSlots(detail)}*` +
      (num(detail.videoSlots) ? ` • slot video: ${detail.videoSlots}` : '') +
      (num(detail.textSlots) ? ` • slot teks: ${detail.textSlots}` : ''))
   const stats = [
      fmtCount(detail.uses) && `▶️ ${fmtCount(detail.uses)} dipakai`,
      fmtCount(detail.likes) && `❤️ ${fmtCount(detail.likes)}`,
      fmtCount(detail.plays) && `👁️ ${fmtCount(detail.plays)} ditonton`
   ].filter(Boolean)
   if (stats.length) lines.push(stats.join(' • '))
   if (detail.id) lines.push(`🆔 ID: ${detail.id}`)
   lines.push('')
   if (isCapcutPro(detail))
      lines.push('👑 Template Pro: tidak bisa di-render/di-download lewat bot (akun render bukan Pro). Cari template gratis lain ya.')
   else {
      if (detail.free !== true)
         lines.push('❔ Status gratis/Pro belum diketahui dari API; dicek ulang sebelum render/download dan ditolak bila ternyata Pro.')
      lines.push(`▶️ Render (premium): ${prefix}capcut render ${detail.id}`)
      lines.push(`⬇️ Download tanpa watermark: ${prefix}capcut download ${detail.id}`)
   }
   const creatorId = creatorIdOf(detail)
   if (creatorId) lines.push(`🕵️ Stalk creator: ${prefix}capcut stalk ${creatorId}`)
   return lines.join('\n')
}

export const formatCapcutSessionCard = session => {
   const { detail, prefix } = session
   const needed = capcutPhotoSlots(detail)
   const lines = [
      '⌜ ᴄᴀᴘᴄᴜᴛ - ᴘᴀsᴀɴɢ ғᴏᴛᴏ ⌟',
      `> ◦  ᴛᴇᴍᴘʟᴀᴛᴇ : *${detail.title || 'Template CapCut'}*`,
   ]
   const creator = creatorName(detail)
   if (creator) lines.push(`> ◦  ᴄʀᴇᴀᴛᴏʀ : ${creator}`)
   const duration = formatCapcutDuration(detail.durationMs)
   const ratio = detail.ratio || (detail.width && detail.height ? `${detail.width}×${detail.height}` : null)
   if (duration || ratio)
      lines.push(`> ◦  ᴅᴜʀᴀsɪ / ʀᴀsɪᴏ : ${[duration, ratio].filter(Boolean).join(' | ')}`)
   lines.push(`> ◦  sᴛᴀᴛᴜs : ${capcutStatusLabel(detail)}`)
   lines.push(`> ◦  sʟᴏᴛ ғᴏᴛᴏ : *${session.photos.length}/${needed} terpasang*`)
   lines.push(`> ◦  ᴍᴏᴅᴇ ғᴏᴛᴏ : *${PHOTO_FIT_LABELS[normalizePhotoFitMode(session.photoMode) || 'normal']}*`)
   lines.push('⌞─────────────────⌟', '', '*Langkah selanjutnya:*')
   const remaining = needed - session.photos.length
   if (remaining > 0) {
      lines.push(`• Kirim *${remaining}* foto lagi (JPEG/PNG, maks 2 MB per foto) ke chat ini, atau quote foto/album lama lalu ketik *add*.`)
      lines.push('• Boleh lebih sedikit: slot sisa memakai foto terakhir.')
   } else lines.push('• Foto lengkap.')
   lines.push(`• Mode foto: ketik *mode crop* / *mode fit* / *mode blur* / *mode normal* (atau ${prefix}capcut mode).`)
   lines.push('• Jika sudah semua, ketik *gas* untuk mulai render.')
   lines.push('', '*Urutan tampil di video* (foto pertama tampil pertama):')
   for (let index = 0; index < needed; index++)
      lines.push(`${index + 1}. ${index < session.photos.length ? '✅' : '⬜'} foto`)
   lines.push('', '*Pilihan:*', '• Batal', `  ketik: *${prefix}capcut batal*`,
      '• Status', `  ketik: *${prefix}capcut status*`)
   return lines.join('\n')
}

const truncate = (value, max) => {
   const text = String(value || '')
   return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
const isHttpsUrl = value => {
   try { return publicUrl(value, { maxLength: 2048 }).protocol === 'https:' } catch { return false }
}

// Uploader publik untuk foto sesi (pola amrender): catbox utama, uguu lalu
// quax cadangan; URL diverifikasi benar-benar file gambar. Foto yang
// di-upload hanya dipakai agar sesi/job bisa pulih setelah restart —
// render sendiri mengirim buffer langsung ke CapCut.
const defaultUpload = async buffer => {
   let lastError
   for (const upload of [catbox, uguu, quax]) {
      try {
         const url = publicUrl(await upload(buffer), { maxLength: 2048 })
         if (url.protocol !== 'https:') throw new Error('Uploader mengembalikan URL non-HTTPS')
         const probe = await fetchResource(url.href, {
            method: 'HEAD', timeoutMs: 15000, maxBytes: 1024 * 1024,
            headers: { referer: 'https://qu.ax/' }
         })
         const type = probe.response.headers.get('content-type') || ''
         probe.stream.destroy()
         if (!/^image\//.test(type))
            throw new Error(`Uploader mengembalikan bukan file gambar (${type || 'tanpa content-type'})`)
         return url.href
      } catch (error) { lastError = error }
   }
   throw lastError || new Error('Semua uploader gagal')
}

// Kompres foto >2 MiB memakai helper image-tools existing (convert JPEG
// bertahap kualitas). Helper itu membatasi input 8 MB / 4 juta piksel /
// 2048px per sisi; di luar itu foto ditolak jujur oleh pemanggil.
const defaultCompress = async buffer => {
   for (const quality of [75, 60, 45]) {
      const out = await processImageTool('convert', buffer, { format: 'jpeg', quality })
      const result = Buffer.isBuffer(out) ? out : out?.buffer
      if (Buffer.isBuffer(result) && result.length && result.length <= CAPCUT_MAX_PHOTO_BYTES)
         return result
   }
   return null
}

const defaultFetchPhoto = async url => {
   const { buffer } = await fetchBuffer(publicUrl(url, { maxLength: 2048 }).href, {
      timeoutMs: 30000, maxBytes: CAPCUT_MAX_PHOTO_BYTES
   })
   return buffer
}

export const createCapcutPlugin = (deps = {}) => {
   const api = {
      capcut, capcutSearch, capcutDetail, capcutDownloadNoWatermark,
      capcutStalkCreator, capcutRegisterSendCode, capcutRegisterVerify,
      capcutLogin, capcutParseCookies, capcutAccount, capcutWorkspace,
      capcutRender, capcutRenderStatus, tempMailReceiveCode,
      ...(deps.api || {})
   }
   const uploadMedia = deps.uploadMedia || defaultUpload
   const compressPhoto = deps.compressPhoto || defaultCompress
   const fetchPhoto = deps.fetchPhoto || defaultFetchPhoto
   const fitPhotoDep = deps.fitPhoto || fitPhoto
   const now = deps.now || Date.now
   const setTimer = deps.setTimer || ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer })
   const clearTimer = deps.clearTimer || clearTimeout
   const progressEditIntervalMs = deps.progressEditIntervalMs ?? 8000
   const recoveryQueueDelayMs = deps.recoveryQueueDelayMs ?? 2000
   const secretOverride = deps.sessionSecret
   const albums = deps.albumCache || albumCache

   const sessions = new Map() // sender -> sesi kumpul/render (satu per user)
   const renderQueue = []
   const activeSessions = new Set()
   let activeRenders = 0
   let queueSeq = 0
   let recoveryPumpTimer = null
   const accountInFlight = new Set()
   const background = new Set()
   const track = promise => {
      background.add(promise)
      promise.finally(() => background.delete(promise)).catch(() => {})
      return promise
   }

   const usage = prefix => [
      '🎬 *CapCut — template, download & render*',
      '',
      `🔎 ${prefix}capcut cari <kata> — cari template (ketuk untuk detail)`,
      `📄 ${prefix}capcut detail <id/url> — kartu template + tombol Render/Download`,
      `⬇️ ${prefix}capcut download <id/url> — download template gratis tanpa watermark`,
      `⬇️ ${prefix}capcut <url> — download legacy dari URL CapCut`,
      `🕵️ ${prefix}capcut stalk <creatorId> — profil creator`,
      '',
      '*Render foto ke template (khusus premium):*',
      `▶️ ${prefix}capcut render <id/url> atau ${prefix}ccrender <id/url> — mulai sesi, kirim foto, ketik *gas*`,
      `🖼️ Mode foto sebelum render: ketik mode crop (penuhi frame, potong tengah) / mode fit (utuh + bar hitam) / mode blur (utuh + latar blur) / mode normal (apa adanya, default), atau ${prefix}capcut mode <mode>`,
      `🔐 ${prefix}capcut login — buat akun CapCut otomatis (temp mail) untuk render`,
      `🍪 ${prefix}capcut login cookie <cookie> — pakai akun sendiri (chat pribadi saja)`,
      `👤 ${prefix}capcut akun • ${prefix}capcut logout • ${prefix}capcut recreate (buat ulang akun bila bermasalah)`,
      `⏹️ ${prefix}capcut batal • ${prefix}capcut status`,
      '',
      'Search/download/stalk: limit 1 (refund bila gagal), detail gratis. Render: limit 3 (refund bila gagal/batal), partner/owner bebas.',
      'Template Pro tidak bisa di-render/di-download lewat bot.',
      `Belum premium? Beli di ${prefix}buyprem.`
   ].join('\n')

   const premiumGate = (m, prefix, feature) => m.reply([
      `👑 *${feature} khusus pengguna premium.*`,
      `Beli/perpanjang premium di ${prefix}buyprem (pilih paket, hubungi owner, diaktifkan manual), lalu coba lagi.`,
      `Search/detail/download template gratis tetap bisa: ${prefix}capcut cari <kata>`
   ].join('\n'))

   // Reservasi limit manual sinkron (pola amrender/chatgpt): partner/owner
   // bebas; refund hanya bila tanggal reset harian belum berganti.
   const reserveLimit = (user, db, cost, bypass) => {
      if (bypass) return { ok: true, charged: 0, refund: () => {} }
      if (!user || !(Number(user.limit) >= cost)) return { ok: false, charged: 0, refund: () => {} }
      user.limit -= cost
      const resetDate = user.limitResetDate
      db?.requestWrite?.()
      let refunded = false
      return {
         ok: true, charged: cost,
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
   const limitShort = (m, prefix, cost, feature) => m.reply(
      `⚠️ Limit tidak cukup (perlu ${cost}) untuk ${feature}. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)

   const sendButtons = async (m, sock, { text, header, footer, buttons, image }) => {
      if (typeof sock?.sendButton === 'function' && buttons?.length) {
         try {
            return await sock.sendButton(m.chat, {
               text, header, footer, buttons, fallbackText: text, quoted: m,
               ...(image && isHttpsUrl(image) ? { image } : {})
            })
         } catch { /* jatuh ke teks biasa */ }
      }
      return sock.sendText(m.chat, text, m)
   }

   // Satu pesan progres yang di-edit di tempat (pola amrender): edit
   // di-throttle, hanya saat teks berubah; gagal edit -> pesan akhir baru.
   const createProgress = session => {
      let key = session.progressMessageKey || null
      let lastText = '', lastEditAt = 0, editBroken = false
      let pendingText = null, flushTimer = null
      const clearPending = () => {
         pendingText = null
         if (flushTimer) clearTimer(flushTimer)
         flushTimer = null
      }
      const sendFinal = async text => {
         clearPending()
         try {
            const sent = await session.sock.sendText(session.m.chat, text, session.m)
            key = sent?.key || null
            if (key) void syncJob(session, {}, { progressMessageKey: key })
            lastText = text
            lastEditAt = now()
         } catch (error) { reportError('Plugin maker/capcut progress', error) }
      }
      const progress = {
         async start(text) {
            session.lastProgress = text
            if (key && !editBroken) return progress.update(text, { force: true })
            await sendFinal(text)
         },
         async update(text, { force = false, final = false } = {}) {
            if (!text || text === lastText) { if (text === lastText) clearPending(); return }
            session.lastProgress = text
            if (!final && !force && now() - lastEditAt < progressEditIntervalMs) {
               pendingText = text
               if (!flushTimer) {
                  flushTimer = setTimer(() => {
                     flushTimer = null
                     const pending = pendingText
                     pendingText = null
                     if (pending) void progress.update(pending, { force: true })
                  }, Math.max(0, progressEditIntervalMs - (now() - lastEditAt)))
               }
               return
            }
            clearPending()
            if (!key || editBroken || typeof session.sock.sendMessage !== 'function') {
               if (final) await sendFinal(text)
               return
            }
            try {
               await session.sock.sendMessage(session.m.chat, { text, edit: key })
               lastText = text
               lastEditAt = now()
            } catch {
               editBroken = true
               if (final) await sendFinal(text)
            }
         },
         finish(text) { return this.update(text, { final: true }) }
      }
      return progress
   }

   const PHASE_LABELS = {
      queued: '⏳ Antre render',
      upload: '⬆️ Upload foto ke CapCut',
      uploading: '⬆️ Upload foto ke CapCut',
      draft: '📝 Membuat draft dari template',
      creating: '📝 Membuat draft dari template',
      render: '🎬 Render di CapCut',
      rendering: '🎬 Render di CapCut',
      polling: '🎬 Render di CapCut',
      download: '⬇️ Download hasil render',
      downloading: '⬇️ Download hasil render'
   }
   const phaseText = (session, phase, extra = '') => [
      `🎬 *${session.detail?.title || 'Render CapCut'}*`,
      `Tahap: ${PHASE_LABELS[phase] || phase || 'Berjalan'}` +
         (session.photoMode && session.photoMode !== 'normal'
            ? ` • mode foto ${session.photoMode}` : ''),
      extra
   ].filter(Boolean).join('\n')

   // Payload job aman: tanpa cookie/password/email; sesi terenkripsi tetap
   // di record user, job hanya merujuk sender + foto ter-upload + taskId.
   const jobPayload = session => ({
      phase: session.state,
      templateId: session.templateId,
      title: session.detail?.title || null,
      detail: session.detail ? {
         id: session.detail.id, title: session.detail.title || null,
         creator: creatorName(session.detail), creatorId: creatorIdOf(session.detail),
         cover: session.detail.cover || null, durationMs: session.detail.durationMs ?? null,
         width: session.detail.width ?? null, height: session.detail.height ?? null,
         ratio: session.detail.ratio || null, photoSlots: capcutPhotoSlots(session.detail),
         videoSlots: session.detail.videoSlots ?? null, textSlots: session.detail.textSlots ?? null,
         free: session.detail.free ?? null, premium: session.detail.premium ?? null
      } : null,
      photoUrls: session.photos.map(photo => photo.url || null),
      photoLocal: session.photos.filter(photo => !photo.url).length,
      photoMode: session.photoMode || 'normal',
      taskId: session.taskId || null,
      chat: session.chat,
      sender: session.sender,
      tier: session.tier,
      queuedAt: session.queuedAt || null,
      limitReserved: session.charged || 0,
      prefix: session.prefix
   })
   const syncJob = async (session, payloadPatch = {}, jobPatch = {}, options = {}) => {
      if (!session.jobId || !session.db) return
      try {
         await updateJob(session.db, session.jobId, {
            payload: { ...jobPayload(session), ...payloadPatch }, ...jobPatch
         }, options)
      } catch (error) { reportError('Plugin maker/capcut job sync', error) }
   }

   const closeSession = (session, { refundLimit = false, keepJob = false } = {}) => {
      if (session.timer) clearTimer(session.timer)
      session.timer = null
      if (sessions.get(session.sender) === session) sessions.delete(session.sender)
      if (refundLimit) session.reservation?.refund()
      if (session.jobId && !keepJob) {
         const jobId = session.jobId
         session.jobId = null
         void completeJob(session.db, jobId).catch(error => reportError('Plugin maker/capcut job complete', error))
      }
   }

   const expireSession = session => track((async () => {
      if (sessions.get(session.sender) !== session || session.state !== 'collecting') return
      closeSession(session, { refundLimit: true })
      await session.sock.sendText(session.m.chat,
         `⏰ Sesi render CapCut *${session.detail.title || ''}* kedaluwarsa (foto belum dikonfirmasi). Limit dikembalikan; mulai lagi dengan ${session.prefix}capcut render ${session.templateId}.`,
         session.m).catch(error => reportError('Plugin maker/capcut expiry', error))
   })())
   const armExpiry = session => {
      if (session.timer) clearTimer(session.timer)
      session.expiresAt = now() + session.config.sessionTimeoutMs
      session.timer = setTimer(() => expireSession(session), session.config.sessionTimeoutMs)
   }

   const promptPhotos = async session => {
      const text = formatCapcutSessionCard(session)
      await sendButtons(session.m, session.sock, {
         text, header: '🎬 CapCut Render', footer: 'Render template CapCut (premium)',
         image: session.detail.cover,
         buttons: [
            { type: 'reply', displayText: '▶️ Gas render', id: `${session.prefix}capcut gas` },
            { type: 'reply', displayText: '🖼️ Mode foto', id: `${session.prefix}capcut mode` },
            { type: 'reply', displayText: '❌ Batal', id: `${session.prefix}capcut batal` }
         ]
      })
   }

   // Mode penyesuaian foto (lib/photo-fit.js): bisa diganti sebelum
   // render berjalan (collecting/queued), diterapkan saat render mulai
   // dari foto asli. Rasio template tidak terbaca -> crop/fit/blur
   // ditolak jujur, mode lama dipertahankan.
   const photoModeText = session => [
      `🖼️ *Mode foto sesi ini: ${PHOTO_FIT_LABELS[session.photoMode || 'normal']}*`,
      '',
      '• *mode crop* — foto memenuhi frame template, kelebihan dipotong tengah',
      '• *mode fit* — foto utuh, sisa ruang bar hitam',
      '• *mode blur* — foto utuh di tengah, latarnya foto yang sama diblur',
      '• *mode normal* — foto apa adanya (default)',
      '',
      'Mode berlaku untuk semua foto sesi ini, termasuk yang sudah terkirim.'
   ].join('\n')

   const askPhotoMode = async session => {
      const text = photoModeText(session)
      if (typeof session.sock?.sendList === 'function') {
         try {
            return await session.sock.sendList(session.m.chat, {
               title: '🖼️ Mode foto',
               text,
               buttonText: 'Pilih mode foto',
               footer: session.detail?.title || 'Render CapCut',
               sections: [{
                  title: 'Mode penyesuaian foto',
                  rows: PHOTO_FIT_MODES.map(mode => ({
                     title: PHOTO_FIT_LABELS[mode],
                     description: mode === (session.photoMode || 'normal') ? 'Mode aktif sekarang' : `Ketik mode ${mode}`,
                     id: `${session.prefix}capcut mode ${mode}`
                  }))
               }],
               fallbackText: text,
               quoted: session.m
            })
         } catch { /* jatuh ke teks biasa */ }
      }
      return session.sock.sendText(session.m.chat, text, session.m)
   }

   const setPhotoMode = async (session, m, rawMode) => {
      if (!rawMode) return askPhotoMode(session)
      const mode = normalizePhotoFitMode(rawMode)
      if (!mode)
         return m.reply(`Mode foto tidak dikenal. Pilihan: ${PHOTO_FIT_MODES.join(', ')} — mis. ketik *mode blur*.`)
      if (session.state === 'rendering')
         return m.reply('Render sudah berjalan, mode foto tidak bisa diganti lagi untuk sesi ini.')
      if (mode !== 'normal' && !parsePhotoFitRatio(session.detail))
         return m.reply('⚠️ Rasio template ini tidak terbaca dari metadata, jadi mode crop/fit/blur tidak bisa diterapkan. Foto tetap dikirim apa adanya (mode normal).')
      session.photoMode = mode
      if (session.state === 'collecting') armExpiry(session)
      await syncJob(session)
      if (session.state === 'collecting') {
         await m.reply(`🖼️ Mode foto: *${PHOTO_FIT_LABELS[mode]}*`)
         return promptPhotos(session)
      }
      return m.reply(`🖼️ Mode foto sesi ini: *${PHOTO_FIT_LABELS[mode]}*`)
   }

   // --- Antrean render global (pola amrender) ---
   const priorityRank = session => session.tier === 'partner' ? 0 : 1
   const sortQueue = () => renderQueue.sort((a, b) =>
      priorityRank(a) - priorityRank(b) ||
      (a.queuedAt || 0) - (b.queuedAt || 0) ||
      (a.queueSeq || 0) - (b.queueSeq || 0))
   const queueText = session => {
      const position = renderQueue.indexOf(session) + 1
      return [
         `🎬 *${session.detail?.title || 'Render CapCut'}*`,
         `⏳ Antrean render CapCut: kamu *ke-${position} dari ${renderQueue.length}* ` +
            `(slot ${activeRenders}/${session.config.maxConcurrentRenders} terpakai).`,
         session.tier === 'partner'
            ? 'Jalur prioritas partner: kamu mendahului antrean premium.'
            : 'Posisi bisa berubah bila ada partner masuk.',
         `Batalkan dengan ${session.prefix}capcut batal (limit kembali).`
      ].join('\n')
   }
   const updateQueuePositions = () => {
      for (const queued of [...renderQueue])
         void queued.progress?.update(queueText(queued))
   }
   const pumpQueue = () => {
      if (recoveryPumpTimer) return
      sortQueue()
      while (renderQueue.length &&
         activeRenders < Math.max(1, renderQueue[0].config.maxConcurrentRenders)) {
         const next = renderQueue.shift()
         next.bypassQueue = false
         activeRenders++
         runRender(next)
      }
      updateQueuePositions()
   }
   const scheduleRecoveryPump = () => {
      if (recoveryPumpTimer) return
      track(new Promise(resolve => {
         recoveryPumpTimer = setTimer(() => {
            recoveryPumpTimer = null
            pumpQueue()
            resolve()
         }, recoveryQueueDelayMs)
      }))
   }
   const queueRender = async (session, { recovered = false, resumeTask = false } = {}) => {
      if (session.timer) clearTimer(session.timer)
      session.timer = null
      // Owner bypass tanpa memakan slot; render pemulihan yang task-nya
      // sudah dibuat di CapCut langsung resume polling (tidak antre ulang).
      if (session.tier === 'owner' || resumeTask) {
         session.bypassQueue = true
         session.state = 'rendering'
         await syncJob(session)
         runRender(session)
         return
      }
      session.bypassQueue = false
      if (!recovered && !recoveryPumpTimer && !renderQueue.length &&
         activeRenders < session.config.maxConcurrentRenders) {
         activeRenders++
         runRender(session)
         return
      }
      session.state = 'queued'
      session.queuedAt ||= now()
      session.queueSeq = ++queueSeq
      renderQueue.push(session)
      sortQueue()
      await syncJob(session)
      session.progress ||= createProgress(session)
      await session.progress.start(queueText(session))
      updateQueuePositions()
      if (recovered) scheduleRecoveryPump()
      else pumpQueue()
   }

   const loadAccount = session => {
      const user = session.db?.getUser?.(session.sender) || session.user
      const account = getCapcutSession(user, session.sender, secretOverride)
      return { user, account }
   }
   const persistAccount = (session, user, account) => {
      try {
         setCapcutSession(user, session.sender, account, secretOverride)
         session.db?.requestWrite?.()
      } catch (error) { reportError('Plugin maker/capcut persist account', error) }
   }

   const runRender = session => track((async () => {
      const { sock, m } = session
      session.state = 'rendering'
      session.renderStartedAt = now()
      activeSessions.add(session)
      const progress = session.progress || createProgress(session)
      session.progress = progress
      try {
         await syncJob(session)
         await progress.start(phaseText(session, session.taskId ? 'render' : 'upload',
            session.taskId ? 'Melanjutkan task render yang sudah dibuat…' : 'Menyiapkan foto…'))
         const { user, account } = loadAccount(session)
         if (!account)
            throw Object.assign(new Error(`Akun CapCut belum login. Buat akun otomatis: ${session.prefix}capcut login`),
               { code: 'CAPCUT_NOT_LOGGED_IN' })
         let { workspaceId, spaceId } = account
         if (!workspaceId || !spaceId) {
            const workspace = await api.capcutWorkspace(account.cookies)
            workspaceId = workspace?.workspaceId || workspaceId
            spaceId = workspace?.spaceId || spaceId
            if (workspaceId || spaceId)
               persistAccount(session, user, { ...account, workspaceId, spaceId })
         }
         // Foto: buffer lokal bila ada; pemulihan mengunduh dari URL
         // uploader. Resume task tidak perlu foto (task sudah di CapCut),
         // tapi tetap disiapkan bila scraper membutuhkannya.
         const images = []
         session.photoFitNote = ''
         if (!session.taskId) {
            // Mode foto diterapkan di titik render dari foto ASLI (buffer
            // lokal/URL uploader tidak ditimpa hasil proses), jadi
            // pemulihan lintas restart tidak memproses dobel dan mode
            // bisa diganti sampai render mulai. Hasil proses dibatasi
            // 2 MiB; foto yang gagal diproses memakai aslinya.
            const photoMode = normalizePhotoFitMode(session.photoMode) || 'normal'
            const ratioKnown = photoMode === 'normal' || Boolean(parsePhotoFitRatio(session.detail))
            if (photoMode !== 'normal' && !ratioKnown)
               session.photoFitNote = '⚠️ Rasio template tidak terbaca, jadi mode foto tidak diterapkan; foto dikirim apa adanya.'
            for (const [index, photo] of session.photos.entries()) {
               if (!photo.buffer) {
                  if (!photo.url) throw new Error('Foto sesi render hilang sebelum ter-upload; kirim ulang fotonya.')
                  photo.buffer = await fetchPhoto(photo.url)
               }
               let buffer = photo.buffer
               let filename = photo.filename || `foto-${index + 1}.jpg`
               if (photoMode !== 'normal' && ratioKnown) {
                  try {
                     buffer = await fitPhotoDep(photo.buffer, {
                        mode: photoMode, ratio: session.detail, maxBytes: CAPCUT_MAX_PHOTO_BYTES
                     })
                     filename = `foto-${index + 1}.jpg`
                  } catch (error) {
                     reportError('Plugin maker/capcut photo fit', error)
                     buffer = photo.buffer
                     session.photoFitNote = '⚠️ Sebagian foto gagal disesuaikan modenya; foto asli dipakai untuk slot itu.'
                  }
               }
               images.push({ buffer, filename })
            }
         }
         const result = await api.capcutRender(account.cookies, {
            templateId: session.templateId,
            images,
            workspaceId, spaceId,
            resumeTaskId: session.taskId || undefined,
            onTaskCreated: async taskId => {
               session.taskId = taskId
               // Flush: crash setelah task dibuat tidak boleh mengulang
               // pembuatan draft/render dari nol.
               await syncJob(session, {}, {}, { flush: true })
            },
            onProgress: update => {
               const phase = typeof update === 'string' ? update : update?.phase || update?.status
               const detail = typeof update === 'object' && update?.message ? String(update.message).slice(0, 200) : ''
               void progress.update(phaseText(session, phase, detail))
            }
         })
         if (session.detached) return // hasil dikirim jalur pemulihan
         const videoBuffer = result?.videoBuffer || result?.buffer
         if (!Buffer.isBuffer(videoBuffer) || !videoBuffer.length)
            throw new Error('Render selesai tapi video hasil kosong/tidak terbaca.')
         if (result?.taskId) session.taskId = result.taskId
         const caption = `🎬 *${session.detail.title || 'Template CapCut'}* selesai di-render` +
            (session.detail.id ? `\nTemplate: ${session.detail.id}` : '') +
            (session.photoFitNote ? `\n${session.photoFitNote}` : '')
         await progress.finish(`✅ Render *${session.detail.title || 'CapCut'}* selesai. Video dikirim di bawah ini.`)
         await sock.sendMedia(m.chat, videoBuffer, caption, m,
            { type: 'video', mimetype: 'video/mp4', fileName: 'capcut-render.mp4' })
         closeSession(session)
      } catch (error) {
         if (session.detached) return
         closeSession(session, { refundLimit: true })
         reportError('Plugin maker/capcut render', error)
         const authHint = /AUTH|UNAUTHORIZED|LOGIN|401|403/i.test(`${error?.code || ''} ${error?.message || ''}`)
            ? `\nAkun CapCut mungkin bermasalah/kedaluwarsa. Buat ulang akun: ${session.prefix}capcut recreate (cooldown 1x/jam setelah berhasil), atau login cookie sendiri di chat pribadi.`
            : ''
         await progress.finish(`❌ Render CapCut gagal: ${error.message} Limit dikembalikan.${authHint}`)
      } finally {
         activeSessions.delete(session)
         if (!session.bypassQueue) activeRenders = Math.max(0, activeRenders - 1)
         pumpQueue()
      }
   })())

   // --- Sesi kumpul foto ---
   const imageKind = source => {
      const type = source?.type || ''
      const mimetype = source?.mimetype || source?.msg?.mimetype || ''
      if (type === 'imageMessage' || /^image\/(jpeg|jpg|png)$/.test(mimetype)) return true
      if (type === 'documentMessage' && /\.(jpe?g|png)$/i.test(source?.fileName || source?.msg?.fileName || '')) return true
      return false
   }
   const sniffImage = buffer => {
      if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg'
      if (buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png'
      return null
   }

   // batch: jalur album — tanpa balasan per foto, hasil dikembalikan
   // sebagai { ok } agar pemanggil merangkum sekali di akhir.
   const acceptPhoto = async (session, m, source, { batch = false } = {}) => {
      const needed = capcutPhotoSlots(session.detail)
      const reject = text => batch ? { ok: false } : m.reply(text)
      if (!imageKind(source))
         return reject('❌ Render CapCut hanya menerima foto JPEG/PNG. Kirim foto, atau quote foto/album lama lalu ketik *add*.')
      if (session.photos.length >= needed)
         return reject(`Slot foto sudah penuh (${needed}/${needed}). Ketik *gas* untuk mulai render.`)
      let buffer
      try { buffer = await source.download() }
      catch (error) {
         reportError('Plugin maker/capcut photo download', error)
         return reject('❌ Foto gagal diunduh bot (mungkin sudah kedaluwarsa di WhatsApp), kirim ulang ya.')
      }
      if (!Buffer.isBuffer(buffer) || !buffer.length)
         return reject('❌ Foto kosong/tidak terbaca, kirim ulang ya.')
      let ext = sniffImage(buffer)
      if (!ext)
         return reject('❌ File itu bukan JPEG/PNG yang valid. Kirim foto JPEG/PNG ya.')
      if (buffer.length > CAPCUT_MAX_PHOTO_BYTES) {
         if (buffer.length > 8 * 1024 * 1024)
            return reject('❌ Foto terlalu besar (maks 2 MB; kompres otomatis hanya sanggup sampai 8 MB / 4 juta piksel). Kecilkan dulu ya.')
         let compressed = null
         try { compressed = await compressPhoto(buffer) }
         catch (error) { reportError('Plugin maker/capcut photo compress', error) }
         if (!Buffer.isBuffer(compressed) || !compressed.length || compressed.length > CAPCUT_MAX_PHOTO_BYTES)
            return reject('❌ Foto di atas 2 MB dan gagal dikompres otomatis (helper kompres maks 8 MB / 4 juta piksel / 2048px). Kirim versi lebih kecil ya.')
         buffer = compressed
         ext = sniffImage(buffer) || 'jpg'
      }
      const entry = {
         buffer, url: null,
         filename: `foto-${session.photos.length + 1}.${ext}`,
         mimetype: ext === 'png' ? 'image/png' : 'image/jpeg'
      }
      try {
         entry.url = await uploadMedia(buffer)
      } catch (error) { reportError('Plugin maker/capcut photo upload', error) }
      session.photos.push(entry)
      armExpiry(session)
      await syncJob(session)
      if (batch) return { ok: true }
      if (session.photos.length >= needed) {
         await m.reply('✅ Foto lengkap.')
         return promptPhotos(session)
      }
      return m.reply(formatCapcutSessionCard(session))
   }

   // Quote album + add: terima semua foto anak berurutan sampai slot
   // penuh; video anak album dilewati (CapCut foto saja).
   const acceptAlbum = async (session, m, children) => {
      const needed = capcutPhotoSlots(session.detail)
      let added = 0, skippedVideo = 0, skippedFull = 0, failed = 0
      for (const child of children) {
         const type = child?.type || ''
         const mimetype = child?.mimetype || child?.msg?.mimetype || ''
         if (type === 'videoMessage' || mimetype.startsWith('video/')) { skippedVideo++; continue }
         if (session.photos.length >= needed) { skippedFull++; continue }
         const result = await acceptPhoto(session, m, child, { batch: true })
         if (result?.ok) added++
         else failed++
      }
      const notes = [
         skippedVideo && `${skippedVideo} video dilewati (render CapCut hanya foto)`,
         skippedFull && `${skippedFull} foto dilewati karena slot sudah penuh`,
         failed && `${failed} foto gagal diambil`
      ].filter(Boolean)
      await m.reply(`📸 Album: *${added} foto masuk*` +
         (notes.length ? `, ${notes.join(', ')}` : '') +
         `. Slot sekarang ${session.photos.length}/${needed}.`)
      if (session.photos.length >= needed) return promptPhotos(session)
      return m.reply(formatCapcutSessionCard(session))
   }

   // add (pasif maupun .capcut add): quote foto tunggal seperti lama,
   // quote album mengambil anak-anaknya dari cache album masuk.
   const handleAdd = async (session, m, prefix) => {
      const quoted = m.quoted
      if (quoted?.download) return acceptPhoto(session, m, quoted)
      const children = quoted?.id ? albums.get(quoted.chat || m.chat, quoted.id) : null
      if (children?.length) return acceptAlbum(session, m, children)
      if (isAlbumQuoted(quoted))
         return m.reply('❌ Album itu tidak ada di ingatan bot — album yang dikirim sebelum bot online/restart (atau sudah lebih dari 1 jam) tidak bisa diambil isinya. Kirim ulang fotonya ke chat ini, atau quote satu foto lalu ketik *add*.')
      return m.reply('Quote foto/album lama, lalu ketik *add*' +
         (prefix ? ` (atau ${prefix}capcut add).` : '.'))
   }

   const startRenderSession = async (m, ctx, input) => {
      const { sock, db, user } = ctx
      const prefix = ctx.isPrefix || '.'
      const tier = capcutTierOf(ctx)
      if (!canUseCapcutRender(tier)) return premiumGate(m, prefix, 'Render CapCut')
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}capcut render <id/url template>\nCari template dulu: ${prefix}capcut cari <kata>`)
      const existing = sessions.get(m.sender)
      if (existing)
         return m.reply(`Kamu masih punya sesi render CapCut aktif (${existing.state}). Selesaikan, atau batalkan dengan ${prefix}capcut batal.`)
      // Belum login: tawarkan buat akun otomatis sebelum memotong limit.
      let account = null
      try { account = getCapcutSession(user, m.sender, secretOverride) }
      catch (error) {
         if (error instanceof CapcutSessionError && error.code === 'SESSION_SECRET_MISSING')
            return m.reply('❌ sessionSecret belum diatur owner di config.js (string acak minimal 32 karakter), jadi akun CapCut tidak bisa disimpan dengan aman. Minta owner mengaturnya.')
         return m.reply(`❌ Sesi CapCut tersimpan tidak dapat dibaca. Buat ulang akun: ${prefix}capcut recreate`)
      }
      if (!account) {
         return sendButtons(m, sock, {
            text: [
               '🔐 *Belum ada akun CapCut untuk render.*',
               'Bot bisa membuatkan akun otomatis (temp mail) khusus untukmu, atau kamu login pakai cookie akun sendiri di chat pribadi.',
               '',
               `Buat akun otomatis: ${prefix}capcut login`,
               `Cookie sendiri (chat pribadi): ${prefix}capcut login cookie <cookie>`
            ].join('\n'),
            header: '🎬 CapCut Render', footer: 'Khusus premium',
            buttons: [
               { type: 'reply', displayText: '🔐 Buat akun otomatis', id: `${prefix}capcut login` },
               { type: 'reply', displayText: '🔎 Cari template', id: `${prefix}capcut cari jj` }
            ]
         })
      }
      const reservation = reserveLimit(user, db, CAPCUT_RENDER_LIMIT_COST, tier === 'owner' || tier === 'partner')
      if (!reservation.ok) return limitShort(m, prefix, CAPCUT_RENDER_LIMIT_COST, 'render CapCut')
      let detail
      try {
         await m.react('🕒').catch(() => {})
         detail = await api.capcutDetail(input)
      } catch (error) {
         reservation.refund()
         reportError('Plugin maker/capcut detail render', error)
         return m.reply(`❌ Gagal membaca template: ${error.message} Limit tidak terpotong.`)
      }
      if (!detail?.id) {
         reservation.refund()
         return m.reply('❌ Template tidak ditemukan. Cek id/url-nya, atau cari lewat ' + prefix + 'capcut cari <kata>. Limit tidak terpotong.')
      }
      if (isCapcutPro(detail)) {
         reservation.refund()
         return m.reply([
            `👑 Template *${detail.title || detail.id}* adalah template *Pro* — ditolak sebelum kumpul foto karena akun render bot bukan Pro.`,
            `Cari template gratis: ${prefix}capcut cari <kata>`,
            'Limit tidak terpotong.'
         ].join('\n'))
      }
      const session = {
         sender: m.sender, chat: m.chat, sock, m, db, user, prefix, tier,
         config: capcutConfig(deps.config),
         state: 'collecting', templateId: String(detail.id), detail,
         photos: [], taskId: null, queuedAt: null, photoMode: 'normal',
         reservation, charged: reservation.charged,
         timer: null, expiresAt: 0, jobId: null, progress: null, lastProgress: ''
      }
      sessions.set(m.sender, session)
      try {
         const job = await createJob(db, {
            type: 'capcut-render',
            payload: jobPayload(session),
            chatJid: m.chat, sender: m.sender,
            limitReserved: reservation.charged,
            limitResetDate: user?.limitResetDate || null
         })
         session.jobId = job.id
      } catch (error) { reportError('Plugin maker/capcut job create', error) }
      armExpiry(session)
      await promptPhotos(session)
   }

   const sessionStatusText = session => {
      const stateText = {
         collecting: `menunggu foto (${session.photos.length}/${capcutPhotoSlots(session.detail)})`,
         queued: `antre render ke-${renderQueue.indexOf(session) + 1} dari ${renderQueue.length}`,
         rendering: 'sedang render di CapCut'
      }[session.state] || session.state
      return `🎬 Sesi render *${session.detail?.title || session.templateId}*: ${stateText}. Mode foto: *${PHOTO_FIT_LABELS[session.photoMode || 'normal']}*.` +
         (session.lastProgress ? `\n\n${session.lastProgress}` : '')
   }
   const cancelSession = async (session, m) => {
      if (session.state === 'rendering')
         return m.reply('Render sudah berjalan di CapCut dan tidak bisa dibatalkan dari sini; hasilnya tetap dikirim bila selesai.')
      const queueIndex = renderQueue.indexOf(session)
      if (queueIndex >= 0) renderQueue.splice(queueIndex, 1)
      closeSession(session, { refundLimit: true })
      updateQueuePositions()
      return m.reply('❌ Sesi render CapCut dibatalkan. Limit dikembalikan.')
   }

   const confirmRender = async session => {
      if (!session.photos.length)
         return session.m.reply('Kirim minimal 1 foto dulu, baru ketik *gas*.')
      await queueRender(session)
   }

   // --- Akun: temp-mail otomatis / cookie sendiri ---
   // Cooldown 1x/jam hanya dari akun yang BENAR-BENAR tercipta
   // (lastSuccessCreateAt); percobaan gagal cukup jeda anti-spam 1 menit
   // sejak percobaan dimulai (lastAttemptAt). Owner/partner bebas.
   const cooldownLeftMs = (user, bypass) => {
      if (bypass) return 0
      const last = capcutState(user).lastSuccessCreateAt
      return last ? Math.max(0, CAPCUT_ACCOUNT_COOLDOWN_MS - (now() - last)) : 0
   }
   const attemptLeftMs = (user, bypass) => {
      if (bypass) return 0
      const last = capcutState(user).lastAttemptAt
      return last ? Math.max(0, CAPCUT_ACCOUNT_ATTEMPT_COOLDOWN_MS - (now() - last)) : 0
   }
   const formatCooldown = ms => {
      const minutes = Math.ceil(ms / 60000)
      return minutes >= 60 ? `${Math.floor(minutes / 60)} jam ${minutes % 60} menit` : `${minutes} menit`
   }

   // Buat akun temp-mail di background (register OTP bisa lama, jangan
   // kena pluginTimeoutMs). Jeda anti-spam dicatat sebelum kerja eksternal,
   // cooldown 1x/jam hanya setelah akun berhasil dibuat; keduanya bertahan
   // melewati logout/recreate. Password/email utuh tidak diecho.
   const createTempMailAccount = (m, ctx, { recreate = false } = {}) => {
      const { db, user } = ctx
      const prefix = ctx.isPrefix || '.'
      const tier = capcutTierOf(ctx)
      if (!canUseCapcutRender(tier)) return premiumGate(m, prefix, 'Login/render CapCut')
      try { assertCapcutSessionSecret(secretOverride) }
      catch (error) { return m.reply(`❌ ${error.message}`) }
      if (accountInFlight.has(m.sender))
         return m.reply('⏳ Pembuatan akun CapCut kamu masih berjalan, tunggu sebentar.')
      const bypass = tier === 'owner' || tier === 'partner'
      const left = cooldownLeftMs(user, bypass)
      if (left > 0)
         return m.reply(`⏳ Akun CapCut baru berhasil dibuat; pembuatan berikutnya dibatasi 1x/jam. Coba lagi dalam ${formatCooldown(left)}, atau login cookie akun sendiri di chat pribadi: ${prefix}capcut login cookie <cookie>`)
      const attemptLeft = attemptLeftMs(user, bypass)
      if (attemptLeft > 0)
         return m.reply(`⏳ Percobaan buat akun CapCut terlalu berdekatan. Coba lagi dalam ${formatCooldown(attemptLeft)}, atau login cookie akun sendiri di chat pribadi: ${prefix}capcut login cookie <cookie>`)
      setCapcutState(user, { ...capcutState(user), lastAttemptAt: now() })
      db?.requestWrite?.()
      accountInFlight.add(m.sender)
      return track((async () => {
         let email = null
         let progressKey = null
         const editProgress = async text => {
            if (!progressKey || typeof ctx.sock?.sendMessage !== 'function') return
            try { await ctx.sock.sendMessage(m.chat, { text, edit: progressKey }) }
            catch { /* progres opsional */ }
         }
         try {
            const progress = await ctx.sock?.sendText?.(m.chat,
               '🔐 Membuat akun CapCut otomatis (temp mail + kode OTP)… Ini bisa makan waktu, hasilnya dikirim ke chat ini.', m)
               .catch(() => null)
            progressKey = progress?.key || null
            if (!progressKey)
               await m.reply('🔐 Membuat akun CapCut otomatis (temp mail + kode OTP)… Ini bisa makan waktu, hasilnya dikirim ke chat ini.')
            const password = generateCapcutPassword()
            const birthday = randomAdultBirthday(now())
            // Satu percobaan penuh per provider (TempMail.id lalu
            // generator.email): buat inbox -> minta OTP CapCut -> tunggu
            // kode. Cookie langkah kirim-kode ditangkap per percobaan
            // untuk verifikasi; captcha/rate-limit CapCut tidak diulang
            // ke provider berikutnya (lib/temp-mail.js).
            let sentCookies = null
            const received = await api.tempMailReceiveCode(async address => {
               email = address
               const sent = await api.capcutRegisterSendCode(address, password)
               sentCookies = sent?.cookies || null
            }, {
               timeoutMs: 120000,
               onProgress: (label, stage) => {
                  if (stage === 'inbox')
                     void editProgress(`📬 Membuat inbox sementara ${label} untuk akun CapCut…`)
                  else if (stage === 'send')
                     void editProgress(`📨 Meminta kode verifikasi CapCut ke inbox ${label}…`)
                  else if (stage === 'wait')
                     void editProgress(`📩 Kode verifikasi diminta ke inbox ${label}. Menunggu OTP masuk…`)
               }
            })
            email = received.email
            const code = received.code
            if (!email || !code) throw new Error('Kode OTP CapCut tidak kunjung masuk ke temp mail.')
            const providerLabel = received.provider === 'generator-email' ? 'Generator.email' : 'TempMail.id'
            const verified = await api.capcutRegisterVerify(email, password, code, birthday, sentCookies)
            const cookies = verified?.cookies
            if (!cookies) throw new Error('Register CapCut tidak mengembalikan sesi login.')
            let workspaceId = null, spaceId = null
            try {
               const workspace = await api.capcutWorkspace(cookies)
               workspaceId = workspace?.workspaceId || null
               spaceId = workspace?.spaceId || null
            } catch (error) { reportError('Plugin maker/capcut workspace', error) }
            const accountEmail = verified.email || email
            setCapcutSession(user, m.sender, {
               cookies, email: accountEmail, password, method: 'temp-mail',
               workspaceId, spaceId,
               userId: verified.userId || null, name: verified.name || null,
               createdAt: now()
            }, secretOverride)
            setCapcutState(user, { ...capcutState(user), lastSuccessCreateAt: now() })
            db?.requestWrite?.()
            await editProgress('✅ Akun CapCut berhasil dibuat.')
            await m.reply([
               `✅ Akun CapCut ${recreate ? 'baru ' : ''}berhasil dibuat & tersimpan terenkripsi untukmu.`,
               `📧 Email temp: ${maskEmail(accountEmail) || '(tersamar)'} (${providerLabel})`,
               received.provider === 'generator-email'
                  ? 'ℹ️ Inbox generator.email bersifat publik, jadi akun ini untuk render template saja — jangan pakai untuk data penting.'
                  : null,
               `▶️ Render template gratis: ${prefix}capcut render <id/url> (cari: ${prefix}capcut cari <kata>)`,
               `Bermasalah nanti? Buat ulang: ${prefix}capcut recreate (cooldown 1x/jam setelah berhasil).`
            ].filter(Boolean).join('\n'))
         } catch (error) {
            reportError('Plugin maker/capcut create account', error)
            const masked = email ? maskEmail(email) : null
            await editProgress('❌ Pembuatan akun CapCut gagal.')
            await m.reply(`❌ Gagal membuat akun CapCut${masked ? ` (${masked})` : ''}: ${error.message}\nCooldown 1 jam tidak berlaku untuk percobaan gagal — coba lagi sekitar 1 menit, atau login cookie akun sendiri di chat pribadi: ${prefix}capcut login cookie <cookie>`)
               .catch(() => {})
         } finally {
            accountInFlight.delete(m.sender)
         }
      })())
   }

   const loginWithCookie = async (m, ctx, cookieText) => {
      const { db, user } = ctx
      const prefix = ctx.isPrefix || '.'
      const tier = capcutTierOf(ctx)
      if (!canUseCapcutRender(tier)) return premiumGate(m, prefix, 'Login/render CapCut')
      if (m.isGroup || String(m.chat || '').endsWith('@g.us'))
         return m.reply(`🔒 Login cookie CapCut hanya bisa di chat pribadi bot, demi keamanan akunmu. Jangan pernah mengirim cookie di grup. Chat bot secara pribadi: ${prefix}capcut login cookie <cookie>`)
      if (!cookieText)
         return m.reply(`👉🏻 *Contoh*: ${prefix}capcut login cookie <cookie>\nTempel cookie string akun CapCut-mu. Cookie adalah kunci akun: jangan bagikan ke siapa pun dan hapus pesan cookie setelah login. Alternatif tanpa cookie: ${prefix}capcut login (akun temp mail otomatis).`)
      try { assertCapcutSessionSecret(secretOverride) }
      catch (error) { return m.reply(`❌ ${error.message}`) }
      let cookies
      try { cookies = await api.capcutParseCookies(cookieText) }
      catch (error) { return m.reply(`❌ Cookie tidak terbaca: ${error.message}`) }
      if (!cookies) return m.reply('❌ Cookie CapCut tidak valid/kosong. Ekspor ulang cookie capcut.com (sudah login) lalu coba lagi.')
      let accountInfo = null
      try { accountInfo = await api.capcutAccount(cookies) }
      catch (error) {
         reportError('Plugin maker/capcut cookie verify', error)
         return m.reply(`❌ Cookie itu tidak terverifikasi login ke CapCut: ${error.message} Sesi lama (kalau ada) tidak diubah.`)
      }
      let workspaceId = null, spaceId = null
      try {
         const workspace = await api.capcutWorkspace(cookies)
         workspaceId = workspace?.workspaceId || null
         spaceId = workspace?.spaceId || null
      } catch (error) { reportError('Plugin maker/capcut workspace', error) }
      const email = accountInfo?.email || accountInfo?.user?.email || null
      try {
         setCapcutSession(user, m.sender, {
            cookies, email, method: 'cookie', workspaceId, spaceId,
            userId: accountInfo?.userId || accountInfo?.id || accountInfo?.user?.id || null,
            name: accountInfo?.name || accountInfo?.user?.name || null,
            createdAt: now()
         }, secretOverride)
      } catch (error) { return m.reply(`❌ ${error.message}`) }
      db?.requestWrite?.()
      return m.reply([
         '✅ Login CapCut berhasil, cookie tersimpan terenkripsi untuk akunmu. Segera hapus pesan berisi cookie tadi.',
         email ? `📧 Email: ${maskEmail(email)}` : '',
         `▶️ Render template gratis: ${prefix}capcut render <id/url>`
      ].filter(Boolean).join('\n'))
   }

   const accountStatus = async (m, ctx) => {
      const { user } = ctx
      const prefix = ctx.isPrefix || '.'
      const tier = capcutTierOf(ctx)
      const status = capcutSessionStatus(user)
      if (!status.loggedIn) {
         return m.reply([
            '👤 Kamu belum login CapCut.',
            canUseCapcutRender(tier)
               ? `Buat akun otomatis: ${prefix}capcut login\nAtau cookie sendiri (chat pribadi): ${prefix}capcut login cookie <cookie>`
               : `Render/login CapCut khusus premium — beli di ${prefix}buyprem.`
         ].join('\n'))
      }
      const lines = [
         '👤 *Akun CapCut kamu*',
         `Metode: ${status.method === 'temp-mail' ? 'temp mail otomatis' : 'cookie akun sendiri'}`,
         status.maskedEmail ? `📧 Email: ${status.maskedEmail}` : '',
         status.since ? `Login sejak: ${new Date(status.since).toLocaleString('id-ID', { timeZone: global.localTimezone || 'Asia/Jakarta' })}` : '',
         canUseCapcutRender(tier) ? `▶️ Render: ${prefix}capcut render <id/url>` : `👑 Premium kamu tidak aktif; render terkunci. Perpanjang di ${prefix}buyprem.`,
         `Buat ulang akun: ${prefix}capcut recreate • Logout: ${prefix}capcut logout`
      ].filter(Boolean)
      try {
         const account = getCapcutSession(user, m.sender, secretOverride)
         if (account?.name) lines.splice(2, 0, `Nama: ${account.name}`)
         const info = account ? await api.capcutAccount(account.cookies) : null
         const name = info?.name || info?.user?.name
         if (name && name !== account?.name) lines.splice(2, 0, `Nama: ${name}`)
      } catch (error) {
         reportError('Plugin maker/capcut account status', error)
         lines.push(`⚠️ Sesi tersimpan tidak terverifikasi saat ini (${error.message}). Bila render gagal, buat ulang: ${prefix}capcut recreate`)
      }
      return m.reply(lines.join('\n'))
   }

   const logout = async (m, ctx) => {
      const { db, user } = ctx
      const prefix = ctx.isPrefix || '.'
      const { lastSuccessCreateAt, lastAttemptAt } = capcutState(user)
      const had = clearCapcutSession(user)
      // Cooldown buat akun tidak boleh ter-reset oleh logout.
      if (lastSuccessCreateAt || lastAttemptAt)
         setCapcutState(user, { lastSuccessCreateAt, lastAttemptAt })
      db?.requestWrite?.()
      return m.reply(had
         ? `✅ Logout CapCut berhasil; sesi terenkripsi dihapus dari bot. Login lagi: ${prefix}capcut login`
         : 'Kamu memang belum login CapCut.')
   }

   // --- Search/detail/download/stalk/legacy (semua user, limit 1) ---
   const withSearchLimit = async (m, ctx, feature, work) => {
      const tier = capcutTierOf(ctx)
      const reservation = reserveLimit(ctx.user, ctx.db, CAPCUT_SEARCH_LIMIT_COST,
         tier === 'owner' || tier === 'partner')
      if (!reservation.ok) return limitShort(m, ctx.isPrefix || '.', CAPCUT_SEARCH_LIMIT_COST, feature)
      try {
         return await work()
      } catch (error) {
         reservation.refund()
         throw error
      }
   }

   const searchTemplates = (m, ctx, query) => {
      const { sock } = ctx
      const prefix = ctx.isPrefix || '.'
      if (!query) return m.reply(`👉🏻 *Contoh*: ${prefix}capcut cari jj foto`)
      return withSearchLimit(m, ctx, 'cari template CapCut', async () => {
         await m.react('🕒').catch(() => {})
         const { results } = await api.capcutSearch(query)
         if (!results?.length)
            return m.reply(`❌ Tidak ada template CapCut untuk “${query}”.`)
         const text = formatCapcutSearch(results, prefix, query)
         if (typeof sock?.sendList === 'function') {
            try {
               return await sock.sendList(m.chat, {
                  title: '🎬 Template CapCut',
                  text: `Hasil untuk “${query}” — ketuk untuk detail:`,
                  buttonText: 'Pilih template',
                  footer: 'Render khusus premium, download gratis semua user',
                  sections: [{
                     title: truncate(query, 24),
                     rows: results.slice(0, 10).map(item => ({
                        title: truncate(item.title || 'Tanpa judul', 24),
                        description: truncate([
                           capcutStatusLabel(item),
                           (typeof item.creator === 'string' ? item.creator : item.creator?.name) || '',
                           formatCapcutDuration(item.durationMs) || '',
                           fmtCount(item.uses) ? `${fmtCount(item.uses)} dipakai` : ''
                        ].filter(Boolean).join(' • '), 72),
                        id: `${prefix}capcut detail ${item.id}`
                     }))
                  }],
                  quoted: m, fallbackText: text
               })
            } catch { /* jatuh ke teks biasa */ }
         }
         return m.reply(text)
      }).catch(async error => {
         reportError('Plugin maker/capcut search', error)
         await m.reply(`❌ Gagal mencari template CapCut: ${error.message} Limit tidak terpotong.`)
      })
   }

   const detailTemplate = (m, ctx, input) => {
      const { sock } = ctx
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}capcut detail <id/url template>`)
      return (async () => {
         await m.react('🕒').catch(() => {})
         const detail = await api.capcutDetail(input)
         if (!detail?.id) return m.reply('❌ Template tidak ditemukan. Cek id/url-nya.')
         const text = formatCapcutDetail(detail, prefix)
         const buttons = []
         if (!isCapcutPro(detail)) {
            buttons.push({ type: 'reply', displayText: '▶️ Render (premium)', id: `${prefix}capcut render ${detail.id}` })
            buttons.push({ type: 'reply', displayText: '⬇️ Download', id: `${prefix}capcut download ${detail.id}` })
         }
         const creatorId = creatorIdOf(detail)
         if (creatorId)
            buttons.push({ type: 'reply', displayText: '🕵️ Stalk creator', id: `${prefix}capcut stalk ${creatorId}` })
         return sendButtons(m, sock, {
            text, header: '🎬 Template CapCut', footer: 'CapCut template',
            image: detail.cover, buttons
         })
      })().catch(async error => {
         reportError('Plugin maker/capcut detail', error)
         await m.reply(`❌ Gagal membaca detail template: ${error.message}`)
      })
   }

   const downloadTemplate = (m, ctx, input) => {
      const { sock } = ctx
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}capcut download <id/url template>`)
      return withSearchLimit(m, ctx, 'download template CapCut', async () => {
         await m.react('🕒').catch(() => {})
         const data = await api.capcutDownloadNoWatermark(input)
         if (!data?.downloadUrl) throw new Error('URL download tidak ditemukan.')
         const caption = `🎬 *${data.title || 'Template CapCut'}*` +
            (data.duration ? `\n⏱️ ${formatCapcutDuration(data.duration * 1000) || `${data.duration} detik`}` : '')
         await sock.sendMedia(m.chat, data.downloadUrl, caption, m)
      }).catch(async error => {
         if (error?.code === 'CAPCUT_PREMIUM_TEMPLATE') {
            await m.reply(`👑 Template itu *Pro* — tidak bisa di-download/render lewat bot (akun bot bukan Pro). Cari template gratis: ${prefix}capcut cari <kata> Limit tidak terpotong.`)
            return
         }
         reportError('Plugin maker/capcut download', error)
         await m.reply(`❌ Gagal download template CapCut: ${error.message} Limit tidak terpotong.`)
      })
   }

   const legacyDownload = (m, ctx, url) => {
      const { sock } = ctx
      const prefix = ctx.isPrefix || '.'
      if (!url || !/capcut\.com/i.test(url))
         return m.reply(usage(prefix))
      return withSearchLimit(m, ctx, 'download CapCut', async () => {
         await m.react('🕒').catch(() => {})
         const data = await api.capcut(url)
         await sock.sendMedia(m.chat, data.downloadUrl, data.title || '', m)
      }).catch(async error => {
         reportError('Plugin maker/capcut legacy', error)
         await m.reply(`❌ ${error.message} Limit tidak terpotong.`)
      })
   }

   const stalkCreator = (m, ctx, input) => {
      const prefix = ctx.isPrefix || '.'
      if (!input) return m.reply(`👉🏻 *Contoh*: ${prefix}capcut stalk <creatorId> (dari ${prefix}capcut detail <id>)`)
      return withSearchLimit(m, ctx, 'stalk creator CapCut', async () => {
         await m.react('🕒').catch(() => {})
         const data = await api.capcutStalkCreator(input)
         if (!data) return m.reply('❌ Creator tidak ditemukan.')
         const creator = data.creator || data
         const lines = [
            `🕵️ *${creator.name || creator.username || 'Creator CapCut'}*${creator.username ? ` (@${creator.username})` : ''}`,
            creator.bio || creator.signature || '',
            [
               fmtCount(creator.followers ?? data.followers) && `👥 ${fmtCount(creator.followers ?? data.followers)} followers`,
               fmtCount(creator.following ?? data.following) && `${fmtCount(creator.following ?? data.following)} following`,
               fmtCount(creator.likes ?? data.likes) && `❤️ ${fmtCount(creator.likes ?? data.likes)} likes`,
               fmtCount(creator.templateCount ?? data.templateCount ?? data.templates?.length) &&
                  `🎬 ${fmtCount(creator.templateCount ?? data.templateCount ?? data.templates.length)} template`
            ].filter(Boolean).join(' • '),
            creator.id || data.id ? `🆔 ID: ${creator.id || data.id}` : ''
         ].filter(Boolean)
         const templates = data.templates || data.results || []
         if (templates.length) {
            lines.push('', '*Template creator:*')
            templates.slice(0, 10).forEach((item, index) => lines.push(templateLine(item, index, prefix)))
         }
         return m.reply(lines.join('\n'))
      }).catch(async error => {
         reportError('Plugin maker/capcut stalk', error)
         await m.reply(`❌ Gagal stalk creator CapCut: ${error.message} Limit tidak terpotong.`)
      })
   }

   const commandHandler = {
      command: ['capcut', 'ccrender'],
      hidden: ['cc'],
      category: 'maker',
      limit: false, // manual: search/download 1, render 3, subcommand akun gratis
      async run(m, ctx) {
         const prefix = ctx.isPrefix || '.'
         const { sub, rest } = parseCapcutCommand(ctx.text, ctx.command)
         const existing = sessions.get(m.sender)

         if (['help', 'bantuan', 'menu'].includes(sub) || (!sub && !rest))
            return m.reply(usage(prefix))
         if (sub === 'cari' || sub === 'search') return searchTemplates(m, ctx, rest)
         if (sub === 'detail') return detailTemplate(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'download' || sub === 'unduh') return downloadTemplate(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'stalk') return stalkCreator(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'login') {
            const [mode = '', ...cookieParts] = rest.split(/\s+/).filter(Boolean)
            if (mode.toLowerCase() === 'cookie')
               return loginWithCookie(m, ctx, rest.slice(mode.length).trim())
            if (rest && mode.toLowerCase() !== 'otomatis' && mode.toLowerCase() !== 'temp')
               return m.reply(`👉🏻 *Contoh*:\n${prefix}capcut login — buat akun temp mail otomatis\n${prefix}capcut login cookie <cookie> — akun sendiri (chat pribadi saja)\nJangan kirim email/password akunmu ke bot.`)
            if (capcutSessionStatus(ctx.user).loggedIn)
               return m.reply(`✅ Kamu sudah login CapCut. Lihat akun: ${prefix}capcut akun • buat ulang bila bermasalah: ${prefix}capcut recreate • logout: ${prefix}capcut logout`)
            return createTempMailAccount(m, ctx)
         }
         if (sub === 'recreate' || sub === 'buat-ulang')
            return createTempMailAccount(m, ctx, { recreate: true })
         if (sub === 'akun' || sub === 'status-akun') return accountStatus(m, ctx)
         if (sub === 'logout') return logout(m, ctx)
         if (sub === 'render') return startRenderSession(m, ctx, rest.split(/\s+/)[0])
         if (sub === 'gas') {
            if (!existing) return m.reply(`Tidak ada sesi render CapCut aktif. Mulai dengan ${prefix}capcut render <id/url>.`)
            if (existing.chat !== m.chat) return m.reply('Konfirmasi render dari chat yang sama dengan sesi dimulai.')
            if (existing.state !== 'collecting') return m.reply('Render sesi ini sudah antre/berjalan.')
            return confirmRender(existing)
         }
         if (sub === 'mode') {
            if (!existing || existing.chat !== m.chat)
               return m.reply(`Tidak ada sesi render CapCut aktif di chat ini. Mulai dengan ${prefix}capcut render <id/url>, lalu ketik *mode crop/fit/blur/normal*.`)
            return setPhotoMode(existing, m, rest.split(/\s+/).filter(Boolean)[0])
         }
         if (sub === 'add') {
            if (!existing || existing.state !== 'collecting' || existing.chat !== m.chat)
               return m.reply('Tidak ada sesi render CapCut yang menunggu foto di chat ini.')
            return handleAdd(existing, m, prefix)
         }
         if (sub === 'batal' || sub === 'cancel') {
            if (!existing) return m.reply('Tidak ada sesi render CapCut aktif.')
            return cancelSession(existing, m)
         }
         if (sub === 'status') {
            if (!existing) return m.reply(`Tidak ada sesi render CapCut aktif. Mulai dengan ${prefix}capcut render <id/url>.`)
            return m.reply(sessionStatusText(existing))
         }
         // Legacy: .capcut <url>
         return legacyDownload(m, ctx, rest.split(/\s+/)[0])
      }
   }

   // Passive: foto langsung, quote foto + "add", dan kata sesi
   // gas/batal/status/mode di SEMUA tahap (collecting/queued/rendering)
   // — hanya bila pengirim punya sesi di chat ini. Agent melewati pesan
   // yang sama (lib/feature-sessions.js), jadi satu pesan satu penangan:
   // "Render sekarang"/gas saat rendering dijawab status nyata di sini,
   // bukan render kedua dari agent.
   const mediaHandler = {
      async run(m, context) {
         const session = sessions.get(m.sender)
         if (!session || session.chat !== m.chat || m.fromMe) return
         const body = String(m.body || m.text || '').trim().toLowerCase()
         const modeWord = /^mode(\s+\S+)?$/.test(body)
         const broadClaim = ['gas', 'render sekarang', 'batal', 'cancel', 'status', 'add'].includes(body) || modeWord ||
            (session.state === 'collecting' && imageKind(m))
         // Klaim akurat sesi ini (selaras featureSessionInfo) untuk
         // deteksi dua sesi render aktif sekaligus di chat yang sama:
         // gas/status/batal/foto polos tidak ditebak milik siapa.
         const consumesHere = ['gas', 'render sekarang', 'batal', 'cancel', 'status'].includes(body) ||
            (modeWord && ['collecting', 'queued'].includes(session.state)) ||
            (session.state === 'collecting' && (body === 'add' || imageKind(m)))
         if (broadClaim) {
            const other = messageOwnedByFeatureSession({
               m, user: context?.user, group: context?.group,
               setting: context?.setting, db: context?.db, body: m.body
            }, { excludeIds: ['capcut-render'], onlyIds: ['amrender'] })
            if (other && !consumesHere) return // milik sesi Alight Motion sebelah
            if (other && consumesHere) {
               if (context) context.handled = true
               const prefix = session.prefix || context?.setting?.prefixes?.[0] || '.'
               return m.reply([
                  `⚠️ Kamu punya dua sesi render aktif di chat ini (CapCut *${session.detail?.title || ''}* dan Alight Motion *${other.title || ''}*), jadi pesan polos ini tidak aku tebak milik yang mana.`,
                  `• CapCut: ${prefix}capcut gas (foto: quote foto lalu ${prefix}capcut add)`,
                  `• Alight Motion: ${prefix}amrender gas (media: quote media lalu ${prefix}amrender add)`,
                  `Atau batalkan salah satu: ${prefix}capcut batal / ${prefix}amrender batal`
               ].join('\n'))
            }
            if (context) context.handled = true
         }
         const modeMatch = body.match(/^mode(?:\s+(\S+))?$/)
         if (modeMatch && ['collecting', 'queued'].includes(session.state))
            return setPhotoMode(session, m, modeMatch[1])
         if (body === 'status') return m.reply(sessionStatusText(session))
         if (body === 'batal' || body === 'cancel') return cancelSession(session, m)
         if (body === 'gas' || body === 'render sekarang') {
            if (session.state === 'collecting') return confirmRender(session)
            return m.reply(`🎬 Render *${session.detail?.title || ''}* sudah ${session.state === 'queued' ? 'antre' : 'berjalan di CapCut'}; hasilnya tetap dikirim ke chat ini. Cek: ketik *status*.`)
         }
         if (session.state !== 'collecting') return
         if (body === 'add') return handleAdd(session, m)
         if (imageKind(m)) return acceptPhoto(session, m, m)
      },
      onDisconnect() {
         // Socket lama mati: sesi in-memory dibuang TANPA refund/hapus job;
         // job persisten dilepas agar koneksi berikutnya memulihkannya.
         for (const session of [...sessions.values()]) {
            session.detached = true
            if (session.timer) clearTimer(session.timer)
            if (session.jobId) releaseJob(session.jobId)
            if (sessions.get(session.sender) === session) sessions.delete(session.sender)
         }
         renderQueue.length = 0
      }
   }

   // Pemulihan setelah restart/reconnect dari job 'capcut-render'.
   // keepJob: sesi hidup yang menghapus job saat selesai/batal/kedaluwarsa.
   // Throw = framework refund limit + notifikasi (payload tanpa secret).
   const resumeJob = async (job, ctx) => {
      const payload = job.payload || {}
      if (sessions.has(job.sender))
         throw new Error('sesi render CapCut lain sedang aktif untuk pengguna ini')
      if (!payload.templateId || !payload.detail)
         throw new Error('data sesi render CapCut tidak lengkap')
      const photoUrls = Array.isArray(payload.photoUrls) ? payload.photoUrls : []
      const phase = payload.phase || 'collecting'
      if (phase !== 'rendering' && ((payload.photoLocal || 0) > 0 || photoUrls.some(url => !url)))
         throw new Error('foto sesi render belum sempat ter-upload sebelum bot restart, jadi sesi dibatalkan')
      const sock = ctx.sock
      const user = ctx.db?.getUser?.(job.sender) || null
      const m = {
         chat: job.chatJid, sender: job.sender,
         reply: text => sock.sendText(job.chatJid, text),
         react: async () => {}
      }
      const charged = Number(job.limitReserved) || 0
      const resetDate = job.limitResetDate
      const session = {
         sender: job.sender, chat: job.chatJid, sock, m,
         db: ctx.db, user,
         prefix: payload.prefix || '.',
         tier: ['owner', 'partner', 'premium'].includes(payload.tier) ? payload.tier : 'premium',
         config: capcutConfig(deps.config),
         state: phase,
         templateId: String(payload.templateId),
         detail: { ...payload.detail, creator: payload.detail.creator || null },
         photos: photoUrls.filter(Boolean).map((url, index) => ({
            buffer: null, url, filename: `foto-${index + 1}.jpg`, mimetype: 'image/jpeg'
         })),
         taskId: payload.taskId || null,
         photoMode: normalizePhotoFitMode(payload.photoMode) || 'normal',
         queuedAt: Number.isFinite(payload.queuedAt) ? payload.queuedAt : (job.createdAt || null),
         charged,
         reservation: {
            charged,
            refund: () => {
               if (!charged || !user) return
               if (!resetDate || user.limitResetDate === resetDate) {
                  user.limit = (Number(user.limit) || 0) + charged
                  ctx.db?.requestWrite?.()
               }
            }
         },
         timer: null, expiresAt: 0, jobId: job.id,
         progress: null, lastProgress: '',
         progressMessageKey: job.progressMessageKey || null
      }
      sessions.set(session.sender, session)
      try {
         if (phase === 'collecting') {
            await sock.sendText(session.chat,
               `🔄 Bot sempat restart; sesi render CapCut *${session.detail.title || ''}* dilanjutkan. Foto ter-upload: ${session.photos.length}/${capcutPhotoSlots(session.detail)}. Kirim foto lagi atau ketik *gas*.`)
            armExpiry(session)
            await promptPhotos(session)
         } else if (phase === 'queued' || phase === 'rendering') {
            if (!session.taskId && !session.photos.length)
               throw new Error('foto render tidak ditemukan di catatan pemulihan')
            await sock.sendText(session.chat, session.taskId
               ? `🔄 Bot sempat restart; render CapCut *${session.detail.title || ''}* dilanjutkan dari task yang sama, hasil tetap dikirim ke chat ini.`
               : `🔄 Bot sempat restart; render CapCut *${session.detail.title || ''}* masuk lagi ke antrean sesuai prioritas dan waktu masuk awal, posisi ditampilkan di pesan berikutnya.`)
            session.state = 'collecting' // queueRender yang menentukan antre/jalan
            await queueRender(session, { recovered: true, resumeTask: Boolean(session.taskId) })
         } else {
            throw new Error(`fase sesi render CapCut tidak dikenal (${phase})`)
         }
      } catch (error) {
         if (sessions.get(session.sender) === session) sessions.delete(session.sender)
         session.jobId = null // framework yang refund + notifikasi
         throw error
      }
      return { keepJob: true }
   }

   // Ringkasan sesi untuk agent (lib/feature-sessions.js): agent tahu
   // tahap/slot/command sesi ini dan pesan mana yang milik passive ini.
   const featureSessionInfo = ({ m, prefix = '.', body } = {}) => {
      const session = sessions.get(m?.sender)
      if (!session) return null
      const text = String(body ?? m?.body ?? m?.text ?? '').trim().toLowerCase()
      const sameChat = session.chat === m?.chat
      const consumes = sameChat && !m?.fromMe && (
         ['gas', 'render sekarang', 'batal', 'cancel', 'status'].includes(text) ||
         (/^mode(\s+\S+)?$/.test(text) && ['collecting', 'queued'].includes(session.state)) ||
         (session.state === 'collecting' && (text === 'add' || imageKind(m))))
      return {
         id: 'capcut-render', feature: 'Render CapCut', state: session.state,
         title: session.detail?.title || session.templateId,
         detail: `foto ${session.photos.length}/${capcutPhotoSlots(session.detail)}, mode ${session.photoMode || 'normal'}` +
            (session.state === 'queued' ? `, antre ke-${renderQueue.indexOf(session) + 1}` : ''),
         chat: session.chat, sameChat, consumes,
         commands: { status: `${prefix}capcut status`, gas: `${prefix}capcut gas`, batal: `${prefix}capcut batal` }
      }
   }

   return {
      handlers: [commandHandler, mediaHandler],
      sessions, renderQueue, resumeJob, featureSessionInfo,
      whenIdle: async () => { while (background.size) await Promise.allSettled([...background]) }
   }
}

const plugin = createCapcutPlugin()
registerFeatureSessionProvider('capcut-render', plugin.featureSessionInfo)
registerJobHandler('capcut-render', plugin.resumeJob, { label: 'render CapCut', ttlMs: 24 * 60 * 60 * 1000 })
export default plugin.handlers
