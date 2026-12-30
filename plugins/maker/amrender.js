// plugins/maker/amrender.js — .amrender/.jjam: render preset Alight Motion
// di GitHub Actions (repo render owner), bukan di panel.
//
// Alur: command URL preset -> metadata dicek lewat workflow mode=inspect
// (di-cache per URL di database) -> user mengirim foto/video sejumlah slot
// dalam batas waktu sesi (passive handler) -> konfirmasi -> media di-upload
// ke uploader publik sementara -> workflow mode=render -> MP4 dikirim balik.
// Mode foto (mode crop/fit/blur/normal, lib/photo-fit.js) bisa diganti
// sebelum render berjalan dan diterapkan ke foto saja saat render mulai;
// URL foto asli tetap tercatat di job untuk pemulihan.
//
// Inspect/render berjalan di background (handler tidak menunggu) supaya
// tidak kena pluginTimeoutMs listener. Biaya 1 limit dipotong manual saat
// sesi dimulai (subcommand render/batal/status gratis) dan direfund penuh
// bila sesi batal/kedaluwarsa/inspect/render gagal — pola yang sama dengan
// agent dan auto-download. Partner/owner bebas biaya.
import {
   AmrenderError, amrenderConfig, createAmrenderClient,
   estimateRenderSeconds, validatePresetUrl
} from '../../lib/amrender.js'
import { randomUUID } from 'node:crypto'
import { downloadLimit, fetchBuffer, fetchResource, publicUrl } from '../../lib/http.js'
import { completeJob, createJob, registerJobHandler, releaseJob, updateJob } from '../../lib/job-recovery.js'
import {
   PHOTO_FIT_LABELS, PHOTO_FIT_MODES, fitPhoto, normalizePhotoFitMode, parsePhotoFitRatio
} from '../../lib/photo-fit.js'
import { albumCache, isAlbumQuoted } from '../../lib/album-cache.js'
import { reportError } from '../../lib/runtime.js'
import { messageOwnedByFeatureSession, registerFeatureSessionProvider } from '../../lib/feature-sessions.js'
import { catbox, quax, uguu } from '../../lib/scrapers/uploader.js'

const LIMIT_COST = 1
const MAX_CACHE_ENTRIES = 200

export const parseAmrenderArgs = (text, config) => {
   const tokens = String(text || '').trim().split(/\s+/).filter(Boolean)
   let res = config.defaultRes
   let resExplicit = false
   const rest = []
   for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]
      const match = token.match(/^--res(?:=(\d+))?$/i)
      if (match) {
         const value = match[1] || tokens[++index]
         if (!/^\d+$/.test(value || ''))
            throw new AmrenderError('Nilai --res harus angka, mis. --res 720.', 'AMRENDER_BAD_RES')
         res = Number(value)
         resExplicit = true
      } else if (token.startsWith('--'))
         throw new AmrenderError(`Opsi ${token} tidak dikenal. Gunakan --res 720 atau --res 1080.`, 'AMRENDER_BAD_OPTION')
      else rest.push(token)
   }
   if (res < 320 || res > config.maxRes)
      throw new AmrenderError(`Resolusi (tinggi output) harus 320–${config.maxRes}px.`, 'AMRENDER_BAD_RES')
   return { res, resExplicit, rest }
}

// Tier resolusi: free terkunci 480; premium/partner memilih sampai
// maxRes config; owner dapat opsi ekstra fps 60.
export const resolutionOptions = (tier, config) => {
   if (tier === 'free') return [{ res: 480, fps: 30 }]
   const options = [480, 720, 1080]
      .filter(res => res <= config.maxRes)
      .map(res => ({ res, fps: 30 }))
   if (!options.length) options.push({ res: config.maxRes, fps: 30 })
   if (tier === 'owner')
      for (const res of [720, 1080])
         if (res <= config.maxRes) options.push({ res, fps: 60 })
   return options
}

export const parseResolutionChoice = (text, options) => {
   const value = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ')
   if (/^\d+$/.test(value)) {
      const index = Number(value)
      if (index >= 1 && index <= options.length) return options[index - 1]
      return options.find(option => option.res === index && option.fps === 30) || null
   }
   const match = value.match(/^(\d{3,4})\s*(?:@|x|fps)?\s*(30|60)?(?:\s*fps)?$/)
   if (!match) return null
   const res = Number(match[1]), fps = Number(match[2] || 30)
   return options.find(option => option.res === res && option.fps === fps) || null
}

const gcd = (a, b) => b ? gcd(b, a % b) : a
export const ratioOf = (width, height) => {
   if (!width || !height) return null
   const divisor = gcd(width, height) || 1
   return `${width / divisor}:${height / divisor}`
}

const formatDuration = ms => {
   const seconds = Math.round((Number(ms) || 0) / 1000)
   return seconds >= 60 ? `${Math.floor(seconds / 60)} menit ${seconds % 60} detik` : `${seconds} detik`
}
const formatEstimate = seconds =>
   seconds >= 90 ? `±${Math.round(seconds / 60)} menit` : `±${seconds} detik`
const formatSeconds = ms => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`

// Kartu metadata sesi gaya referensi user (small-caps dalam kotak).
// Baris yang datanya tidak diketahui (CC/audio/creator/file XML) tidak
// ditampilkan — bot tidak mengarang metadata preset.
export const formatSessionCard = session => {
   const { metadata, prefix } = session
   const imageSlots = metadata.slots.filter(slot => slot.type !== 'video').length
   const videoSlots = metadata.slotCount - imageSlots
   const slotKinds = [imageSlots && `${imageSlots} foto`, videoSlots && `${videoSlots} video`].filter(Boolean).join(', ')
   const ratio = ratioOf(metadata.width, metadata.height)
   const ratios = metadata.ratios?.length ? metadata.ratios : (ratio ? [ratio] : [])
   const lines = [
      '⌜ ᴊᴊᴀᴍ - ᴘᴀsᴀɴɢ ᴍᴇᴅɪᴀ & ᴀᴜᴅɪᴏ ⌟',
      `> ◦  ᴘʀᴇsᴇᴛ : *${metadata.title}*${metadata.xmlFileName ? ` (${metadata.xmlFileName})` : ''}`,
      `> ◦  ʀᴇs / ᴅᴜʀᴀsɪ : ${metadata.width}x${metadata.height}${ratio ? ` (*${ratio}*)` : ''} | ${formatSeconds(metadata.durationMs)}`
   ]
   if (ratios.length)
      lines.push(`> ◦  ʀᴀsɪᴏ ᴘʀᴇsᴇᴛ : ${ratios.length} rasio (${ratios.join(', ')})`)
   lines.push(`> ◦  sʟᴏᴛ ᴍᴇᴅɪᴀ : *${session.media.length}/${metadata.slotCount} terpasang* (${slotKinds})`)
   const ccAudio = []
   if (metadata.cc)
      ccAudio.push(`ᴄᴄ : ${metadata.cc.has
         ? `Ada${metadata.cc.layers ? ` (${metadata.cc.layers} layer CC${metadata.cc.coloring ? ' + Efek Coloring' : ''})` : ''}`
         : 'Tidak ada'}`)
   if (typeof metadata.hasAudio === 'boolean')
      ccAudio.push(`ᴀᴜᴅɪᴏ : ${session.audio ? 'Diganti punyamu' : metadata.hasAudio ? 'Ada' : 'Tidak ada'}`)
   else if (session.audio) ccAudio.push('ᴀᴜᴅɪᴏ : Diganti punyamu')
   if (ccAudio.length) lines.push(`> ◦  ${ccAudio.join(' | ')}`)
   lines.push(`> ◦  ᴍᴏᴅᴇ ғᴏᴛᴏ : *${PHOTO_FIT_LABELS[normalizePhotoFitMode(session.photoMode) || 'normal']}*`)
   lines.push('⌞─────────────────⌟', '')
   const remaining = metadata.slotCount - session.media.length
   lines.push('*Langkah selanjutnya:*')
   if (remaining > 0) {
      lines.push(`• Kirim *${remaining}* foto/video lagi ke chat ini, atau quote media/album lama lalu ketik *add*.`)
      lines.push('• Boleh lebih sedikit: slot sisa memakai media terakhir.')
   } else lines.push('• Media lengkap.')
   lines.push('• Kirim audio/VN/MP3 (atau quote audio lama + *add*) jika ingin ganti audio.')
   lines.push(`• Mode foto: ketik *mode crop* / *mode fit* / *mode blur* / *mode normal* (atau ${prefix}amrender mode) — video tidak diubah.`)
   lines.push(session.tier === 'free'
      ? `• Jika sudah semua, ketik *gas* — pengguna free terkunci di 480p, langsung render. Premium bisa memilih sampai ${session.config.maxRes}p.`
      : '• Jika sudah semua, ketik *gas* untuk memilih resolusi sebelum ekspor.')
   lines.push('', '*Urutan tampil di video* (media pertama yang kamu kirim tampil pertama):')
   metadata.slots.forEach((slot, index) => {
      const filled = index < session.media.length ? '✅' : '⬜'
      lines.push(`${index + 1}. ${filled} ${slot.type === 'video' ? 'video' : 'foto'}` +
         (Number.isFinite(slot.startMs) ? ` (tampil ${formatSeconds(slot.startMs)})` : ''))
   })
   lines.push('Kirim sekaligus (album) juga bisa, tidak harus satu-satu.')
   if (metadata.creator) lines.push(`_Creator: ${metadata.creator}_`)
   lines.push('', '*Pilihan:*', '• Batal', `  ketik: *${prefix}jjam batal*`)
   return lines.join('\n')
}

// Uploader publik: catbox utama (URL file langsung), uguu lalu quax sebagai
// cadangan. URL hasil divalidasi HTTPS publik dan diverifikasi benar-benar
// file media (bukan halaman viewer HTML seperti qu.ax/<id>) sebelum dipakai.
const defaultUpload = async (buffer, kind = 'media') => {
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
         const accepted = kind === 'audio' ? /^(audio\/|application\/octet-stream)/ : /^(image|video)\//
         if (!accepted.test(type))
            throw new Error(`Uploader mengembalikan bukan file media (${type || 'tanpa content-type'})`)
         return url.href
      } catch (error) { lastError = error }
   }
   throw lastError || new Error('Semua uploader gagal')
}

export const createAmrenderPlugin = (deps = {}) => {
   const makeClient = deps.makeClient || (config => createAmrenderClient(config))
   const uploadMedia = deps.uploadMedia || defaultUpload
   const fitPhotoDep = deps.fitPhoto || fitPhoto
   // Foto asli yang sudah ter-upload (buffer dilepas) diunduh lagi hanya
   // saat render bila mode foto bukan normal; URL asli tetap tercatat di
   // job agar pemulihan memproses dari foto asli, bukan hasil proses.
   const fetchMedia = deps.fetchMedia || (async url => {
      const { buffer } = await fetchBuffer(publicUrl(url, { maxLength: 2048 }).href, {
         timeoutMs: 30000, maxBytes: downloadLimit()
      })
      return buffer
   })
   const now = deps.now || Date.now
   const setTimer = deps.setTimer || ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer })
   const clearTimer = deps.clearTimer || clearTimeout
   const progressEditIntervalMs = deps.progressEditIntervalMs ?? 12000
   // Jeda singkat sebelum antrean hasil pemulihan mulai jalan, agar semua
   // job antre yang dipulihkan paralel sempat terdaftar dan terurut
   // prioritas+waktu masuk sebelum slot pertama diambil.
   const recoveryQueueDelayMs = deps.recoveryQueueDelayMs ?? 2000
   const albums = deps.albumCache || albumCache

   const sessions = new Map() // sender -> session (satu sesi aktif per user)
   // Antrean render GLOBAL: semua chat/user berbagi slot yang sama
   // (amrender.maxConcurrentRenders). Urutan efektif: premium/partner
   // mendahului free yang belum mulai, sesama tier FIFO waktu masuk.
   // Owner tidak masuk antrean dan tidak memakan slot (lihat queueRender).
   const renderQueue = []
   const activeSessions = new Set()
   let activeRenders = 0
   let queueSeq = 0
   let recoveryPumpTimer = null
   const background = new Set()
   const track = promise => {
      background.add(promise)
      promise.finally(() => background.delete(promise)).catch(() => {})
      return promise
   }

   const usage = (prefix, command, config) => [
      '🎬 *Render preset Alight Motion (JJ)*',
      '',
      `👉🏻 ${prefix + command} <url preset> [--res 720|1080]`,
      'Contoh: ' + `${prefix + command} https://alight.link/xxxx`,
      '',
      'Bot mengecek preset, lalu kamu kirim foto/video sejumlah slotnya (atau quote media lama + ketik add). Kirim audio/VN/MP3 untuk mengganti audio preset.',
      `Mode foto (sebelum render): ketik mode crop (penuhi frame, potong tengah) / mode fit (utuh + bar hitam) / mode blur (utuh + latar blur) / mode normal (apa adanya, default), atau ${prefix}amrender mode <mode>. Video tidak diubah.`,
      'Resolusi dipilih saat konfirmasi: free terkunci 480p, premium sampai ' + config.maxRes + 'p, owner ada opsi fps 60. --res hanya preselect sesuai tier.',
      `Render berjalan maks ${config.maxConcurrentRenders} bersamaan secara global; bila penuh kamu masuk antrean (posisi ditampilkan dan diperbarui, premium diprioritaskan, owner tanpa antre).`,
      'Foto/video/audio yang kamu kirim di-upload sementara ke uploader publik agar bisa diambil mesin render.',
      '',
      `Subcommand: gas / ${prefix}amrender render (konfirmasi), ${prefix}amrender add (quote media), ${prefix}amrender mode <crop|fit|blur|normal>, ${prefix}amrender batal, ${prefix}amrender status`
   ].join('\n')

   const sendActions = async (session, text) => {
      const { sock, m, prefix } = session
      if (typeof sock?.sendButton === 'function') {
         try {
            return await sock.sendButton(m.chat, {
               text,
               header: '🎬 Amrender',
               footer: 'Render preset Alight Motion',
               buttons: [
                  { type: 'reply', displayText: '▶️ Render sekarang', id: `${prefix}amrender render` },
                  { type: 'reply', displayText: '🖼️ Mode foto', id: `${prefix}amrender mode` },
                  { type: 'reply', displayText: '❌ Batal', id: `${prefix}amrender batal` }
               ],
               fallbackText: text,
               quoted: m
            })
         } catch { /* jatuh ke teks biasa di bawah */ }
      }
      return sock.sendText(m.chat, text, m)
   }

   // Mode penyesuaian foto (lib/photo-fit.js): bisa diganti kapan pun
   // sebelum render berjalan (inspect/collecting/choosing/queued).
   // Rasio preset yang sudah diketahui tapi tidak terbaca -> pilihan
   // crop/fit/blur ditolak jujur, mode lama dipertahankan.
   const photoModeText = session => [
      `🖼️ *Mode foto sesi ini: ${PHOTO_FIT_LABELS[session.photoMode || 'normal']}*`,
      '',
      '• *mode crop* — foto memenuhi frame preset, kelebihan dipotong tengah',
      '• *mode fit* — foto utuh, sisa ruang bar hitam',
      '• *mode blur* — foto utuh di tengah, latarnya foto yang sama diblur',
      '• *mode normal* — foto apa adanya (default)',
      '',
      'Video tidak diubah. Mode berlaku untuk semua foto sesi ini, termasuk yang sudah terkirim.'
   ].join('\n')

   const askPhotoMode = async session => {
      const text = photoModeText(session)
      if (typeof session.sock?.sendList === 'function') {
         try {
            return await session.sock.sendList(session.m.chat, {
               title: '🖼️ Mode foto',
               text,
               buttonText: 'Pilih mode foto',
               footer: session.metadata?.title || 'Render Alight Motion',
               sections: [{
                  title: 'Mode penyesuaian foto',
                  rows: PHOTO_FIT_MODES.map(mode => ({
                     title: PHOTO_FIT_LABELS[mode],
                     description: mode === (session.photoMode || 'normal') ? 'Mode aktif sekarang' : `Ketik mode ${mode}`,
                     id: `${session.prefix}amrender mode ${mode}`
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
      if (mode !== 'normal' && session.metadata && !parsePhotoFitRatio(session.metadata))
         return m.reply('⚠️ Rasio preset ini tidak terbaca dari metadata, jadi mode crop/fit/blur tidak bisa diterapkan. Foto tetap dikirim apa adanya (mode normal).')
      session.photoMode = mode
      if (session.state === 'collecting' || session.state === 'choosing') armExpiry(session)
      await syncJob(session)
      if (session.state === 'collecting' && session.metadata)
         return sendActions(session, `🖼️ Mode foto: *${PHOTO_FIT_LABELS[mode]}*\n\n${formatSessionCard(session)}`)
      return m.reply(`🖼️ Mode foto sesi ini: *${PHOTO_FIT_LABELS[mode]}*`)
   }

   const stageLabel = progress => {
      if (progress.phase === 'dispatch') return 'Menghubungi GitHub'
      if (progress.phase === 'queued') return 'Antre di GitHub'
      const step = progress.currentStep || ''
      if (/install ffmpeg/i.test(step)) return 'Install mesin render (headless)'
      if (/install dependensi|setup mesin/i.test(step)) return 'Siapkan mesin render'
      if (/inspect preset/i.test(step)) return 'Cek preset'
      if (/unduh media/i.test(step)) return 'Unduh media pengisi slot'
      if (/render mp4/i.test(step)) return 'Render video'
      if (/upload hasil/i.test(step)) return 'Upload hasil'
      if (/unduh hasil/i.test(step)) return 'Unduh hasil dari GitHub'
      return step || 'Berjalan di GitHub'
   }

   const progressText = (session, progress, estimateSeconds) => {
      const elapsedSeconds = Math.round((progress.elapsedMs || 0) / 1000)
      const fraction = progress.totalSteps > 0
         ? progress.completedSteps / progress.totalSteps
         : Math.min(0.95, elapsedSeconds / Math.max(1, estimateSeconds))
      const filled = Math.round(Math.min(1, Math.max(0, fraction)) * 10)
      const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled)
      const stepText = progress.totalSteps > 0
         ? ` step ${Math.min(progress.totalSteps, progress.completedSteps + (progress.currentStep ? 1 : 0))}/${progress.totalSteps}`
         : ''
      const remaining = Math.max(0, estimateSeconds - elapsedSeconds)
      return [
         `🎬 *${session.metadata?.title || 'Render Alight Motion'}*`,
         `Tahap: ${stageLabel(progress)}` +
            (session.photoMode && session.photoMode !== 'normal'
               ? ` • mode foto ${session.photoMode}` : ''),
         `${bar}${stepText}`,
         `Berjalan ${formatDuration(progress.elapsedMs || 0)}` +
            (remaining > 0 ? ` • estimasi sisa ${formatEstimate(remaining)}` : ' • hampir selesai')
      ].join('\n')
   }

   // Satu pesan progres yang di-edit di tempat (Baileys { text, edit: key }).
   // Edit di-throttle dan hanya saat teks berubah agar tidak kena rate
   // limit WA; edit yang gagal tidak menggagalkan render — pesan akhir
   // jatuh ke pesan baru. Tanpa key (client/mock tidak mengembalikan
   // pesan terkirim) update antara dilewati, pesan akhir tetap dikirim.
   const createProgress = session => {
      let key = null, lastText = '', lastEditAt = 0, editBroken = false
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
         } catch (error) { reportError('Plugin maker/amrender progress', error) }
      }
      const progress = {
         async start(text) {
            session.lastProgress = text
            // Pesan antrean yang sama di-edit menjadi progres render.
            if (key && !editBroken) return progress.update(text, { force: true })
            await sendFinal(text)
         },
         async update(text, { force = false, final = false } = {}) {
            if (!text || text === lastText) { if (text === lastText) clearPending(); return }
            session.lastProgress = text
            if (!final && !force && now() - lastEditAt < progressEditIntervalMs) {
               // Throttle edit, tapi teks terbaru tetap dikirim setelah
               // jendela throttle lewat (posisi antrean tidak boleh basi).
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

   // Catatan job persisten sesi ini (lib/job-recovery.js): restart bot di
   // tengah inspect/kumpul media/render tidak lagi menghilangkan sesi.
   const syncJob = async (session, payloadPatch = {}, jobPatch = {}) => {
      if (!session.jobId || !session.db) return
      try {
         await updateJob(session.db, session.jobId, {
            payload: {
               phase: session.state,
               presetUrl: session.presetUrl,
               res: session.res,
               fps: session.fps || 30,
               resExplicit: session.resExplicit === true,
               tier: session.tier || 'free',
               queuedAt: session.queuedAt || null,
               audioUrl: session.audio?.url || null,
               audioLocal: Boolean(session.audio && !session.audio.url),
               prefix: session.prefix,
               photoMode: session.photoMode || 'normal',
               metadata: session.metadata || null,
               mediaUrls: session.media.map(media => media.url || null),
               mediaKinds: session.media.map(media => media.kind || null),
               mediaLocal: session.media.filter(media => !media.url).length,
               inspectRequestId: session.inspectRequestId || null,
               inspectRunId: session.inspectRunId || null,
               inspectDispatchedAt: session.inspectDispatchedAt || null,
               renderRequestId: session.renderRequestId || null,
               renderRunId: session.renderRunId || null,
               renderDispatchedAt: session.renderDispatchedAt || null,
               ...payloadPatch
            },
            ...jobPatch
         })
      } catch (error) { reportError('Plugin maker/amrender job sync', error) }
   }

   const refund = session => {
      if (!session.charged) return
      session.charged = false
      // Reset harian sejak reservasi sudah memulihkan jatah penuh;
      // refund di atasnya akan melebihi jatah.
      if (session.user && session.user.limitResetDate === session.limitResetDate) {
         session.user.limit += LIMIT_COST
         session.db?.requestWrite?.()
      }
   }

   const closeSession = (session, { refundLimit = false, keepJob = false } = {}) => {
      if (session.timer) clearTimer(session.timer)
      session.timer = null
      if (session.choiceTimer) clearTimer(session.choiceTimer)
      session.choiceTimer = null
      if (sessions.get(session.sender) === session) sessions.delete(session.sender)
      if (refundLimit) refund(session)
      if (session.jobId && !keepJob) {
         const jobId = session.jobId
         session.jobId = null
         void completeJob(session.db, jobId).catch(error => reportError('Plugin maker/amrender job complete', error))
      }
   }

   const expireSession = session => track((async () => {
      if (sessions.get(session.sender) !== session || !['collecting', 'choosing'].includes(session.state)) return
      closeSession(session, { refundLimit: true })
      await session.sock.sendText(session.m.chat,
         `⏰ Sesi render *${session.metadata.title}* kedaluwarsa (media belum dikonfirmasi). Limit dikembalikan; mulai lagi dengan ${session.prefix}amrender <url preset>.`,
         session.m).catch(error => reportError('Plugin maker/amrender expiry', error))
   })())

   const armExpiry = session => {
      if (session.timer) clearTimer(session.timer)
      session.expiresAt = now() + session.config.sessionTimeoutMs
      session.timer = setTimer(() => expireSession(session), session.config.sessionTimeoutMs)
   }

   const readCache = (setting, url) => {
      const cache = setting?.amrenderPresets
      const entry = cache && typeof cache === 'object' ? cache[url] : null
      if (!entry || !Number.isSafeInteger(entry.slotCount) || entry.slotCount < 1) return null
      return entry
   }

   const writeCache = (session, metadata) => {
      const setting = session.setting
      if (!setting || typeof setting !== 'object') return
      if (!setting.amrenderPresets || typeof setting.amrenderPresets !== 'object')
         setting.amrenderPresets = {}
      setting.amrenderPresets[metadata.url] = { ...metadata, cachedAt: now() }
      const entries = Object.entries(setting.amrenderPresets)
      if (entries.length > MAX_CACHE_ENTRIES) {
         entries.sort((a, b) => (a[1]?.cachedAt || 0) - (b[1]?.cachedAt || 0))
         for (const [key] of entries.slice(0, entries.length - MAX_CACHE_ENTRIES))
            delete setting.amrenderPresets[key]
      }
      session.db?.requestWrite?.()
   }

   const promptMedia = async session => {
      await sendActions(session, formatSessionCard(session))
   }

   const startCollecting = async session => {
      session.state = 'collecting'
      armExpiry(session)
      await promptMedia(session)
   }

   const inspectInBackground = (session, progress) => track((async () => {
      try {
         session.inspectRequestId ||= randomUUID()
         await syncJob(session)
         const metadata = await makeClient(session.config).inspectPreset(session.presetUrl, {
            onProgress: update => progress.update(progressText(session, update, 60)),
            requestId: session.inspectRequestId,
            runId: session.inspectRunId || undefined,
            dispatchedAt: session.inspectDispatchedAt || undefined,
            onDispatch: async ({ dispatchedAt }) => {
               session.inspectDispatchedAt = dispatchedAt
               await syncJob(session)
            },
            onRunFound: async runId => {
               session.inspectRunId = runId
               await syncJob(session)
            }
         })
         if (session.detached) return // socket lama mati; pemulihan yang melanjutkan
         if (sessions.get(session.sender) !== session) return // dibatalkan saat inspect
         writeCache(session, metadata)
         session.metadata = metadata
         await progress.finish(`✅ Preset terbaca: *${metadata.title}* (${metadata.slotCount} slot).`)
         await startCollecting(session)
         await syncJob(session)
      } catch (error) {
         if (session.detached) return
         if (sessions.get(session.sender) !== session) return
         closeSession(session, { refundLimit: true })
         reportError('Plugin maker/amrender inspect', error)
         await progress.finish(`❌ Gagal mengecek preset: ${error.message} Limit dikembalikan.`)
      }
   })())

   const priorityRank = session => session.tier === 'premium' ? 0 : 1
   const sortQueue = () => renderQueue.sort((a, b) =>
      priorityRank(a) - priorityRank(b) ||
      (a.queuedAt || 0) - (b.queuedAt || 0) ||
      (a.queueSeq || 0) - (b.queueSeq || 0))

   const queueWaitEstimateSeconds = session => {
      const index = renderQueue.indexOf(session)
      if (index < 0) return 0
      const slots = Math.max(1, session.config.maxConcurrentRenders)
      let work = 0
      for (const active of activeSessions) {
         if (active.bypassQueue) continue
         const elapsed = (now() - (active.renderStartedAt || now())) / 1000
         work += Math.max(0, (active.renderEstimateSeconds || 60) - elapsed)
      }
      for (const ahead of renderQueue.slice(0, index))
         work += estimateRenderSeconds(ahead.metadata?.durationMs, ahead.res, ahead.fps || 30)
      return Math.ceil(work / slots)
   }

   const queueText = session => {
      const position = renderQueue.indexOf(session) + 1
      const wait = queueWaitEstimateSeconds(session)
      return [
         `🎬 *${session.metadata?.title || 'Render Alight Motion'}*`,
         `⏳ Antrean render global: kamu *ke-${position} dari ${renderQueue.length}* ` +
            `(slot ${activeRenders}/${session.config.maxConcurrentRenders} terpakai).`,
         wait > 0 ? `Estimasi mulai ${formatEstimate(wait)} lagi.` : 'Sebentar lagi mulai.',
         session.tier === 'premium'
            ? 'Jalur prioritas premium: kamu mendahului antrean free.'
            : 'Pengguna premium diprioritaskan; posisi bisa berubah bila ada premium masuk.',
         `Batalkan dengan ${session.prefix}jjam batal (limit kembali).`
      ].join('\n')
   }

   // Perbarui pesan posisi semua yang antre (edit ter-throttle di
   // createProgress; teks terbaru tetap terkirim setelah throttle).
   const updateQueuePositions = () => {
      for (const queued of [...renderQueue])
         void queued.progress?.update(queueText(queued))
   }

   const runRender = session => track((async () => {
      const { sock, m, metadata } = session
      const estimateSeconds = estimateRenderSeconds(metadata.durationMs, session.res, session.fps || 30)
      session.renderEstimateSeconds = estimateSeconds
      session.renderStartedAt = now()
      activeSessions.add(session)
      const progress = session.progress || createProgress(session)
      session.progress = progress
      const startedAt = now()
      try {
         session.state = 'rendering'
         session.renderRequestId ||= randomUUID()
         await syncJob(session)
         await progress.start(
            `🚀 Render *${metadata.title}* dimulai (tinggi ${session.res}px ${session.fps || 30}fps, ${session.media.length}/${metadata.slotCount} media${session.audio ? ', audio diganti' : ''}).\n` +
            `Tahap: Upload media\nEstimasi ${formatEstimate(estimateSeconds)}; progres diperbarui di pesan ini, hasil dikirim ke chat ini.`)
         // Mode foto diterapkan di titik render (bukan saat foto diterima)
         // agar user bisa mengganti mode kapan pun sebelum render jalan,
         // termasuk untuk foto yang sudah terkirim. Yang di-upload untuk
         // runner adalah hasil proses; media.url tetap foto ASLI agar
         // pemulihan lintas restart memproses ulang dari aslinya (tidak
         // dobel proses). Run yang sudah ditemukan di GitHub tidak
         // diproses ulang — inputnya sudah terkunci di run itu.
         const photoMode = normalizePhotoFitMode(session.photoMode) || 'normal'
         const ratioKnown = photoMode === 'normal' || Boolean(parsePhotoFitRatio(metadata))
         session.photoFitNote = ''
         if (photoMode !== 'normal' && !ratioKnown)
            session.photoFitNote = '⚠️ Rasio preset tidak terbaca, jadi mode foto tidak diterapkan; foto dikirim apa adanya.'
         const mediaUrls = []
         for (const [index, media] of session.media.entries()) {
            if (!media.url) {
               media.url = await uploadMedia(media.buffer)
               await syncJob(session)
            }
            let renderUrl = media.url
            const isPhoto = media.kind === 'image' ||
               (!media.kind && metadata.slots[index]?.type !== 'video')
            if (photoMode !== 'normal' && ratioKnown && isPhoto && !session.renderRunId) {
               try {
                  const source = media.buffer || await fetchMedia(media.url)
                  const processed = await fitPhotoDep(source, { mode: photoMode, ratio: metadata })
                  renderUrl = await uploadMedia(processed)
               } catch (error) {
                  reportError('Plugin maker/amrender photo fit', error)
                  session.photoFitNote = '⚠️ Sebagian foto gagal disesuaikan modenya; foto asli dipakai untuk slot itu.'
               }
               media.buffer = null
            }
            mediaUrls.push(renderUrl)
            await progress.update(
               `🎬 *${metadata.title}*\nTahap: Upload media ${index + 1}/${session.media.length}\n` +
               `Berjalan ${formatDuration(now() - startedAt)} • estimasi sisa ${formatEstimate(Math.max(0, estimateSeconds - (now() - startedAt) / 1000))}`)
         }
         if (session.audio && !session.audio.url) {
            session.audio.url = await uploadMedia(session.audio.buffer, 'audio')
            session.audio.buffer = null
         }
         await syncJob(session)
         const result = await makeClient(session.config).renderPreset({
            presetUrl: session.presetUrl, mediaUrls, audioUrl: session.audio?.url || '',
            res: session.res, fps: session.fps || 30,
            requestId: session.renderRequestId,
            runId: session.renderRunId || undefined,
            dispatchedAt: session.renderDispatchedAt || undefined,
            onDispatch: async ({ dispatchedAt }) => {
               session.renderDispatchedAt = dispatchedAt
               await syncJob(session)
            },
            onRunFound: async runId => {
               session.renderRunId = runId
               await syncJob(session)
            },
            onProgress: update => progress.update(progressText(session, {
               ...update, elapsedMs: (now() - startedAt)
            }, estimateSeconds))
         })
         if (session.detached) return // hasil dikirim jalur pemulihan, bukan socket lama
         const caption = `🎬 *${metadata.title}* selesai` +
            (result.render?.width ? `\n${result.render.width}×${result.render.height}` : '') +
            (result.render?.durationSec ? ` • ${result.render.durationSec} detik` : '') +
            (session.audio && result.render?.audioReplaced ? '\n🔊 Audio diganti punyamu.' : '') +
            (session.audio && !result.render?.audioReplaced
               ? `\n⚠️ Audio pengganti gagal dipasang${result.render?.audioNote ? ` (${result.render.audioNote})` : ''}; video dikirim dengan audio preset.` : '') +
            (session.photoFitNote ? `\n${session.photoFitNote}` : '')
         await progress.finish(`✅ Render *${metadata.title}* selesai dalam ${formatDuration(now() - startedAt)}. Video dikirim di bawah ini.`)
         await sock.sendMedia(m.chat, result.mp4, caption, m, { type: 'video', mimetype: 'video/mp4', fileName: 'amrender.mp4' })
         closeSession(session)
      } catch (error) {
         if (session.detached) return
         closeSession(session, { refundLimit: true })
         reportError('Plugin maker/amrender render', error)
         await progress.finish(`❌ Render gagal: ${error.message} Limit dikembalikan.`)
      } finally {
         activeSessions.delete(session)
         if (!session.bypassQueue) activeRenders = Math.max(0, activeRenders - 1)
         pumpQueue()
      }
   })())

   const pumpQueue = () => {
      if (recoveryPumpTimer) return // tunggu semua job antre terdaftar dulu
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

   const queueRender = async (session, { recovered = false, alreadyDispatched = false } = {}) => {
      if (session.timer) clearTimer(session.timer)
      session.timer = null
      if (session.choiceTimer) clearTimer(session.choiceTimer)
      session.choiceTimer = null
      // Owner bebas tanpa antre dan tidak memakan slot global, jadi user
      // lain tidak menunggu lebih lama karenanya. Render hasil pemulihan
      // yang sudah ter-dispatch ke GitHub juga langsung di-polling lagi
      // (run-nya sudah jalan; mengantrekannya hanya menunda hasil).
      if (session.tier === 'owner' || alreadyDispatched) {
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

   const askResolution = async session => {
      session.state = 'choosing'
      await syncJob(session)
      const options = resolutionOptions(session.tier, session.config)
      const estimate = option => formatEstimate(estimateRenderSeconds(session.metadata.durationMs, option.res, option.fps))
      const text = [
         `🎬 *${session.metadata.title}* — pilih resolusi ekspor:`,
         ...options.map((option, index) =>
            `${index + 1}. ${option.res}p${option.fps === 60 ? ' @60fps (owner)' : ''} — estimasi ${estimate(option)}`),
         '',
         'Balas nomornya (mis. 2) atau tulis resolusinya (mis. 720' +
            (session.tier === 'owner' ? ' / 1080@60' : '') + '). Pilihan ditunggu 2 menit; lewat itu kembali ke sesi.'
      ].join('\n')
      if (session.choiceTimer) clearTimer(session.choiceTimer)
      session.choiceTimer = setTimer(() => track((async () => {
         if (sessions.get(session.sender) !== session || session.state !== 'choosing') return
         session.state = 'collecting'
         armExpiry(session)
         await syncJob(session)
         await session.sock.sendText(session.m.chat,
            `⏰ Pilihan resolusi lewat waktu; sesi kembali menunggu media. Ketik *gas* lagi bila siap.`, session.m)
            .catch(error => reportError('Plugin maker/amrender choice timeout', error))
      })()), 2 * 60 * 1000)
      if (typeof session.sock?.sendList === 'function') {
         try {
            return await session.sock.sendList(session.m.chat, {
               title: '🎬 Pilih resolusi',
               text,
               buttonText: 'Pilih resolusi',
               footer: session.metadata.title,
               sections: [{
                  title: 'Resolusi ekspor',
                  rows: options.map((option, index) => ({
                     title: `${option.res}p${option.fps === 60 ? ' @60fps' : ''}`,
                     description: `Estimasi ${estimate(option)}`,
                     id: `${session.prefix}amrender ${index + 1}`
                  }))
               }],
               fallbackText: text,
               quoted: session.m
            })
         } catch { /* jatuh ke teks biasa */ }
      }
      return session.sock.sendText(session.m.chat, text, session.m)
   }

   // Konfirmasi (gas/.amrender render/tombol): free langsung 480 tanpa
   // tanya; premium/owner memilih kecuali --res preselect yang sesuai
   // tier sudah diberikan di awal.
   const confirmRender = async (session, chosen = null) => {
      if (chosen) {
         session.res = chosen.res
         session.fps = chosen.fps
         await syncJob(session)
         return queueRender(session)
      }
      if (session.tier === 'free') {
         session.res = 480
         session.fps = 30
         await syncJob(session)
         await session.sock.sendText(session.m.chat,
            `ℹ️ Pengguna free terkunci di *480p*, langsung render. Premium bisa memilih sampai ${session.config.maxRes}p.`, session.m)
         return queueRender(session)
      }
      if (session.resExplicit) return queueRender(session)
      return askResolution(session)
   }

   const mediaKind = source => {
      const type = source?.type || ''
      const mimetype = source?.mimetype || source?.msg?.mimetype || ''
      if (type === 'imageMessage' || mimetype.startsWith('image/')) return 'image'
      if (type === 'videoMessage' || mimetype.startsWith('video/')) return 'video'
      if (type === 'audioMessage' || mimetype.startsWith('audio/')) return 'audio'
      if (type === 'documentMessage' && /\.(mp3|m4a|ogg|opus|wav)$/i.test(source?.fileName || '')) return 'audio'
      return null
   }

   // Terima satu media (langsung atau quoted lama) ke sesi collecting:
   // foto/video masuk slot berikutnya, audio jadi audio pengganti.
   // Upload langsung agar URL tercatat di job pemulihan.
   // batch: jalur album — tanpa balasan per media, hasil { ok, kind }
   // agar pemanggil merangkum sekali di akhir.
   const acceptMedia = async (session, m, source, { batch = false } = {}) => {
      const kind = mediaKind(source)
      const reject = text => batch ? { ok: false, kind } : m.reply(text)
      if (!kind) return reject('❌ Media tidak dikenal. Quote foto/video/audio/album lalu ketik *add*.')
      if (kind !== 'audio' && session.media.length >= session.metadata.slotCount)
         return reject(`Slot sudah penuh (${session.metadata.slotCount}/${session.metadata.slotCount}). Ketik *gas* untuk mulai.`)
      let buffer
      try { buffer = await source.download() }
      catch (error) {
         reportError('Plugin maker/amrender media download', error)
         return reject('❌ Media gagal diunduh bot (mungkin sudah kedaluwarsa di WhatsApp), kirim ulang ya.')
      }
      if (!Buffer.isBuffer(buffer) || !buffer.length)
         return reject('❌ Media kosong/tidak terbaca, kirim ulang ya.')
      if (buffer.length > downloadLimit())
         return reject(`❌ Media terlalu besar (maks ${Math.round(downloadLimit() / 1024 / 1024)} MB per file).`)
      const entry = {
         buffer, url: null, kind,
         mimetype: source.mimetype || source.msg?.mimetype ||
            (kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/jpeg')
      }
      try {
         entry.url = await uploadMedia(buffer, kind === 'audio' ? 'audio' : 'media')
         // Buffer dilepas (panel kecil); mode foto diterapkan saat render
         // dari URL foto asli ini, sama seperti jalur pemulihan.
         entry.buffer = null
      } catch (error) { reportError('Plugin maker/amrender media upload', error) }
      if (kind === 'audio') session.audio = entry
      else session.media.push(entry)
      armExpiry(session)
      await syncJob(session)
      if (batch) return { ok: true, kind }
      if (kind === 'audio')
         return m.reply(`🔊 Audio pengganti terpasang.\n\n${formatSessionCard(session)}`)
      if (session.media.length >= session.metadata.slotCount)
         return sendActions(session, `✅ Media lengkap.\n\n${formatSessionCard(session)}`)
      return m.reply(formatSessionCard(session))
   }

   // Quote album + add: terima semua anak foto/video berurutan sampai
   // slot penuh, sisanya dilewati dengan catatan.
   const acceptAlbum = async (session, m, children) => {
      const slotCount = session.metadata.slotCount
      let added = 0, skippedFull = 0, failed = 0
      for (const child of children) {
         if (session.media.length >= slotCount) { skippedFull++; continue }
         const result = await acceptMedia(session, m, child, { batch: true })
         if (result?.ok) added++
         else failed++
      }
      const notes = [
         skippedFull && `${skippedFull} media dilewati karena slot sudah penuh`,
         failed && `${failed} media gagal diambil`
      ].filter(Boolean)
      await m.reply(`📸 Album: *${added} media masuk*` +
         (notes.length ? `, ${notes.join(', ')}` : '') +
         `. Slot sekarang ${session.media.length}/${slotCount}.`)
      if (session.media.length >= slotCount)
         return sendActions(session, `✅ Media lengkap.\n\n${formatSessionCard(session)}`)
      return m.reply(formatSessionCard(session))
   }

   // add (pasif maupun .amrender add): quote media tunggal seperti
   // lama, quote album mengambil anak-anaknya dari cache album masuk.
   const handleAdd = async (session, m, prefix) => {
      const quoted = m.quoted
      if (quoted?.download) return acceptMedia(session, m, quoted)
      const children = quoted?.id ? albums.get(quoted.chat || m.chat, quoted.id) : null
      if (children?.length) return acceptAlbum(session, m, children)
      if (isAlbumQuoted(quoted))
         return m.reply('❌ Album itu tidak ada di ingatan bot — album yang dikirim sebelum bot online/restart (atau sudah lebih dari 1 jam) tidak bisa diambil isinya. Kirim ulang medianya ke chat ini, atau quote satu foto/video lalu ketik *add*.')
      return m.reply('Quote pesan foto/video/audio/album lama, lalu ketik *add*' +
         (prefix ? ` (atau ${prefix}amrender add).` : '.'))
   }

   const sessionStatusText = session => {
      const stateText = {
         inspecting: 'sedang mengecek preset',
         collecting: `menunggu media (${session.media.length}/${session.metadata?.slotCount ?? '?'})`,
         choosing: 'menunggu pilihan resolusi',
         queued: `antre render global ke-${renderQueue.indexOf(session) + 1} dari ${renderQueue.length}`,
         rendering: 'sedang render di GitHub'
      }[session.state] || session.state
      return `🎬 Sesi render *${session.metadata?.title || session.presetUrl}*: ${stateText}. Mode foto: *${PHOTO_FIT_LABELS[session.photoMode || 'normal']}*.` +
         (session.lastProgress ? `\n\n${session.lastProgress}` : '')
   }
   const cancelSession = async (session, m) => {
      if (session.state === 'rendering')
         return m.reply('Render sudah berjalan di GitHub dan tidak bisa dibatalkan dari sini; hasilnya tetap dikirim bila selesai.')
      const queueIndex = renderQueue.indexOf(session)
      if (queueIndex >= 0) renderQueue.splice(queueIndex, 1)
      closeSession(session, { refundLimit: true })
      updateQueuePositions()
      return m.reply('❌ Sesi render dibatalkan. Limit dikembalikan.')
   }

   const commandHandler = {
      command: ['amrender', 'jjam'],
      category: 'maker',
      limit: false, // biaya dipotong manual saat sesi mulai; subcommand gratis
      async run(m, { sock, db, user, setting, isOwner, isPartner, isPremium, isPrefix, command, text }) {
         const prefix = isPrefix || '.'
         const config = amrenderConfig()
         const sub = String(text || '').trim().split(/\s+/)[0]?.toLowerCase()
         const existing = sessions.get(m.sender)

         if (['batal', 'cancel'].includes(sub)) {
            if (!existing) return m.reply('Tidak ada sesi render aktif.')
            return cancelSession(existing, m)
         }
         if (sub === 'status') {
            if (!existing) return m.reply(`Tidak ada sesi render aktif. Mulai dengan ${prefix}amrender <url preset>.`)
            return m.reply(sessionStatusText(existing))
         }
         if (sub === 'mode') {
            if (!existing || existing.chat !== m.chat)
               return m.reply(`Tidak ada sesi render aktif di chat ini. Mulai dengan ${prefix}amrender <url preset>, lalu ketik *mode crop/fit/blur/normal*.`)
            return setPhotoMode(existing, m, String(text || '').trim().split(/\s+/)[1])
         }
         if (sub === 'add') {
            if (!existing || existing.state !== 'collecting' || existing.chat !== m.chat)
               return m.reply('Tidak ada sesi render yang menunggu media di chat ini.')
            return handleAdd(existing, m, prefix)
         }
         if (['render', 'konfirmasi', 'go', 'gas'].includes(sub)) {
            if (!existing) return m.reply(`Tidak ada sesi render aktif. Mulai dengan ${prefix}amrender <url preset>.`)
            if (existing.chat !== m.chat)
               return m.reply('Konfirmasi render dari chat yang sama dengan sesi dimulai.')
            if (existing.state === 'inspecting') return m.reply('Preset masih dicek, tunggu sebentar.')
            if (existing.state === 'choosing') return askResolution(existing)
            if (existing.state !== 'collecting') return m.reply('Render sesi ini sudah berjalan/antre.')
            if (!existing.media.length)
               return m.reply(`Kirim minimal 1 foto/video dulu, baru ketik *gas*.`)
            return confirmRender(existing)
         }
         if (existing?.state === 'choosing' && existing.chat === m.chat) {
            const chosen = parseResolutionChoice(text, resolutionOptions(existing.tier, existing.config))
            if (chosen) return confirmRender(existing, chosen)
            return m.reply('Pilihan tidak dikenal. Balas nomor resolusi dari daftar, mis. 2.')
         }

         if (!config.configured)
            return m.reply('⚠️ Fitur render Alight Motion belum diatur owner (config `amrender`: githubToken + repo render). Hubungi owner bot.')
         if (existing)
            return m.reply(`Kamu masih punya sesi render aktif (${existing.state}). Selesaikan, atau batalkan dengan ${prefix}amrender batal.`)

         let parsed
         try { parsed = parseAmrenderArgs(text, config) }
         catch (error) { return m.reply(`❌ ${error.message}\n\n${usage(prefix, command, config)}`) }
         const urlCandidate = parsed.rest.find(token => /^https?:\/\//i.test(token)) ||
            String(m.quoted?.text || m.quoted?.body || '').match(/https?:\/\/\S+/)?.[0]
         if (!urlCandidate) return m.reply(usage(prefix, command, config))
         let presetUrl
         try { presetUrl = validatePresetUrl(urlCandidate.replace(/[),.!?;]+$/, '')) }
         catch (error) { return m.reply(`❌ ${error.message}\n\n${usage(prefix, command, config)}`) }
         const tier = isOwner ? 'owner' : (isPremium || isPartner) ? 'premium' : 'free'
         let tierNotice = ''
         if (parsed.resExplicit && tier === 'free' && parsed.res !== 480) {
            tierNotice = `ℹ️ Pengguna free terkunci di *480p*; --res ${parsed.res} diturunkan ke 480. Premium bisa sampai ${config.maxRes}p.`
            parsed.res = 480
         }

         // Reservasi limit sinkron sebelum kerja async apa pun.
         let charged = false
         if (!isPartner) {
            if (!user || !(user.limit >= LIMIT_COST))
               return m.reply(`⚠️ Limit tidak cukup (perlu ${LIMIT_COST}) untuk render. Reset pukul 00.00 (${global.localTimezone || 'Asia/Jakarta'}), atau gunakan \`${prefix}claim\`.`)
            user.limit -= LIMIT_COST
            charged = true
            db?.requestWrite?.()
         }

         const session = {
            sender: m.sender, chat: m.chat, sock, m, db, user, setting,
            config, presetUrl, res: parsed.res, fps: 30, resExplicit: parsed.resExplicit, tier, prefix,
            state: 'inspecting', media: [], audio: null, metadata: null, photoMode: 'normal',
            charged, limitResetDate: user?.limitResetDate, timer: null, choiceTimer: null, expiresAt: 0
         }
         sessions.set(m.sender, session)
         try {
            const job = await createJob(db, {
               type: 'amrender',
               payload: { phase: session.state, presetUrl, res: session.res, fps: 30, resExplicit: session.resExplicit, tier, prefix, photoMode: session.photoMode },
               chatJid: m.chat, sender: m.sender,
               limitReserved: charged ? LIMIT_COST : 0,
               limitResetDate: user?.limitResetDate || null
            })
            session.jobId = job.id
         } catch (error) { reportError('Plugin maker/amrender job create', error) }
         if (tierNotice) await m.reply(tierNotice)
         const cached = readCache(setting, presetUrl)
         if (cached) {
            session.metadata = cached
            await startCollecting(session)
            await syncJob(session)
            return
         }
         const progress = createProgress(session)
         await progress.start('🔍 Mengecek preset dulu (±1 menit)… Progresnya diperbarui di pesan ini.')
         inspectInBackground(session, progress)
      }
   }

   // Passive: media langsung (otomatis seperti awal), "add" sambil
   // meng-quote media lama, "gas" untuk konfirmasi, dan balasan pilihan
   // resolusi. Semua hanya aktif bila pengirim punya sesi di chat ini,
   // jadi chat biasa tidak terganggu. ("add" polos bukan command baru:
   // .add sudah dipakai admin-tools, jadi jalur quote-nya passive ini
   // plus subcommand .amrender add.)
   const mediaHandler = {
      async run(m, context) {
         const { sock } = context || {}
         const session = sessions.get(m.sender)
         if (!session || session.chat !== m.chat || m.fromMe) return
         const body = String(m.body || m.text || '').trim().toLowerCase()
         const broadClaim = ['gas', 'render sekarang', 'batal', 'cancel', 'status', 'add'].includes(body) ||
            /^mode(\s+\S+)?$/.test(body) ||
            (session.state === 'collecting' && mediaKind(m)) ||
            (session.state === 'choosing' && parseResolutionChoice(body, resolutionOptions(session.tier, session.config)))
         // Klaim akurat sesi ini (selaras featureSessionInfo) untuk
         // deteksi dua sesi render aktif sekaligus di chat yang sama:
         // gas/status/batal/foto polos tidak ditebak milik siapa.
         const consumesHere = ['gas', 'render sekarang', 'batal', 'cancel', 'status'].includes(body) ||
            (/^mode(\s+\S+)?$/.test(body) && ['inspecting', 'collecting', 'choosing', 'queued'].includes(session.state)) ||
            (session.state === 'collecting' && (body === 'add' || mediaKind(m))) ||
            (session.state === 'choosing' && parseResolutionChoice(body, resolutionOptions(session.tier, session.config)))
         if (broadClaim) {
            const other = messageOwnedByFeatureSession({
               m, user: context?.user, group: context?.group,
               setting: context?.setting, db: context?.db, body: m.body
            }, { excludeIds: ['amrender'], onlyIds: ['capcut-render'] })
            if (other && !consumesHere) return // milik sesi CapCut sebelah
            if (other && consumesHere) {
               if (context) context.handled = true
               const prefix = session.prefix || context?.setting?.prefixes?.[0] || '.'
               return m.reply([
                  `⚠️ Kamu punya dua sesi render aktif di chat ini (CapCut *${other.title || ''}* dan Alight Motion *${session.metadata?.title || ''}*), jadi pesan polos ini tidak aku tebak milik yang mana.`,
                  `• CapCut: ${prefix}capcut gas (foto: quote foto lalu ${prefix}capcut add)`,
                  `• Alight Motion: ${prefix}amrender gas (media: quote media lalu ${prefix}amrender add)`,
                  `Atau batalkan salah satu: ${prefix}capcut batal / ${prefix}amrender batal`
               ].join('\n'))
            }
            if (context) context.handled = true
         }
         const modeMatch = body.match(/^mode(?:\s+(\S+))?$/)
         if (modeMatch && ['inspecting', 'collecting', 'choosing', 'queued'].includes(session.state))
            return setPhotoMode(session, m, modeMatch[1])
         // Kata sesi di semua tahap milik fitur ini (agent melewatinya):
         // gas/render sekarang saat queued/rendering = status nyata,
         // bukan render kedua; batal saat rendering dijelaskan jujur.
         if (body === 'status') return m.reply(sessionStatusText(session))
         if (body === 'batal' || body === 'cancel') return cancelSession(session, m)
         if (body === 'gas' || body === 'render sekarang') {
            if (session.state === 'inspecting') return m.reply('Preset masih dicek, tunggu sebentar.')
            if (session.state === 'choosing') return askResolution(session)
            if (session.state === 'collecting') {
               if (!session.media.length)
                  return m.reply('Kirim minimal 1 foto/video dulu, baru ketik *gas*.')
               return confirmRender(session)
            }
            return m.reply(`🎬 Render *${session.metadata?.title || ''}* sudah ${session.state === 'queued' ? 'antre' : 'berjalan di GitHub'}; hasilnya tetap dikirim ke chat ini. Cek: ketik *status*.`)
         }
         if (session.state === 'choosing') {
            const chosen = parseResolutionChoice(body, resolutionOptions(session.tier, session.config))
            if (chosen) return confirmRender(session, chosen)
            return
         }
         if (session.state !== 'collecting') return
         if (body === 'add') return handleAdd(session, m)
         if (mediaKind(m)) return acceptMedia(session, m, m)
      },
      onDisconnect() {
         // Socket lama mati: sesi in-memory dibuang TANPA refund/hapus job.
         // Job persistennya dilepas agar koneksi berikutnya memulihkan sesi
         // (inspect/render dilanjutkan, media ter-upload tetap ada).
         for (const session of [...sessions.values()]) {
            session.detached = true
            if (session.timer) clearTimer(session.timer)
            if (session.choiceTimer) clearTimer(session.choiceTimer)
            if (session.jobId) releaseJob(session.jobId)
            if (sessions.get(session.sender) === session) sessions.delete(session.sender)
         }
         renderQueue.length = 0
      }
   }

   // Pemulihan setelah restart/reconnect: bangun ulang sesi dari job.
   // Mengembalikan { keepJob: true } — sesi hidup yang menghapus job-nya
   // saat selesai/batal/kedaluwarsa.
   const resumeJob = async (job, ctx) => {
      const payload = job.payload || {}
      const config = amrenderConfig()
      if (!config.configured)
         throw new Error('fitur render belum diatur owner (config amrender)')
      if (sessions.has(job.sender))
         throw new Error('sesi render lain sedang aktif untuk pengguna ini')
      const mediaUrls = Array.isArray(payload.mediaUrls) ? payload.mediaUrls : []
      if ((payload.mediaLocal || 0) > 0 || payload.audioLocal)
         throw new Error('media sesi render belum sempat ter-upload sebelum bot restart, jadi sesi dibatalkan')
      const sock = ctx.sock
      const m = {
         chat: job.chatJid, sender: job.sender,
         reply: text => sock.sendText(job.chatJid, text),
         react: async () => {}
      }
      const session = {
         sender: job.sender, chat: job.chatJid, sock, m,
         db: ctx.db, user: ctx.db?.getUser?.(job.sender) || null,
         setting: ctx.db?.getSetting?.() || {},
         config, presetUrl: payload.presetUrl, res: payload.res || config.defaultRes,
         fps: payload.fps || 30, resExplicit: payload.resExplicit === true,
         tier: ['owner', 'premium', 'free'].includes(payload.tier) ? payload.tier : 'free',
         prefix: payload.prefix || '.',
         state: payload.phase || 'inspecting',
         photoMode: normalizePhotoFitMode(payload.photoMode) || 'normal',
         media: mediaUrls.filter(Boolean).map((url, index) => ({
            buffer: null, url,
            kind: Array.isArray(payload.mediaKinds) ? payload.mediaKinds[index] || null : null,
            mimetype: 'image/jpeg'
         })),
         audio: payload.audioUrl ? { buffer: null, url: payload.audioUrl, mimetype: 'audio/mpeg' } : null,
         metadata: payload.metadata || null,
         charged: (job.limitReserved || 0) > 0,
         limitResetDate: job.limitResetDate,
         timer: null, choiceTimer: null, expiresAt: 0, jobId: job.id,
         queuedAt: Number.isFinite(payload.queuedAt) ? payload.queuedAt : (job.createdAt || null),
         inspectRequestId: payload.inspectRequestId || null,
         inspectRunId: payload.inspectRunId || null,
         inspectDispatchedAt: payload.inspectDispatchedAt || null,
         renderRequestId: payload.renderRequestId || null,
         renderRunId: payload.renderRunId || null,
         renderDispatchedAt: payload.renderDispatchedAt || null
      }
      if (!session.presetUrl) throw new Error('data sesi render tidak lengkap')
      sessions.set(session.sender, session)
      try {
         if (session.state === 'inspecting' || !session.metadata) {
            session.state = 'inspecting'
            const progress = createProgress(session)
            await progress.start('🔄 Bot sempat restart; pengecekan preset dilanjutkan dari titik terakhir…')
            inspectInBackground(session, progress)
         } else if (session.state === 'collecting' || session.state === 'choosing') {
            const wasChoosing = session.state === 'choosing'
            await sock.sendText(session.chat,
               `🔄 Bot sempat restart; sesi render *${session.metadata.title}* dilanjutkan. Media ter-upload: ${session.media.length}/${session.metadata.slotCount}. Kirim media lagi atau ketik *gas*.`)
            session.state = 'collecting'
            armExpiry(session)
            if (wasChoosing && session.media.length) await askResolution(session)
            else await promptMedia(session)
         } else if (session.state === 'queued' || session.state === 'rendering') {
            if (!session.media.length) throw new Error('media render tidak ditemukan di catatan pemulihan')
            const alreadyDispatched = Boolean(session.renderDispatchedAt || session.renderRunId)
            await sock.sendText(session.chat, alreadyDispatched
               ? `🔄 Bot sempat restart; render *${session.metadata.title}* dilanjutkan dari run GitHub yang sama, hasil tetap dikirim ke chat ini.`
               : `🔄 Bot sempat restart; render *${session.metadata.title}* masuk lagi ke antrean global sesuai prioritas dan waktu masuk awal, posisi ditampilkan di pesan berikutnya.`)
            session.state = 'collecting' // queueRender yang menentukan antre/jalan
            await queueRender(session, { recovered: true, alreadyDispatched })
         } else {
            throw new Error(`fase sesi render tidak dikenal (${session.state})`)
         }
      } catch (error) {
         if (sessions.get(session.sender) === session) sessions.delete(session.sender)
         session.jobId = null // framework yang refund + notifikasi
         throw error
      }
      return { keepJob: true }
   }

   // Ringkasan sesi untuk agent (lib/feature-sessions.js).
   const featureSessionInfo = ({ m, prefix = '.', body } = {}) => {
      const session = sessions.get(m?.sender)
      if (!session) return null
      const text = String(body ?? m?.body ?? m?.text ?? '').trim().toLowerCase()
      const sameChat = session.chat === m?.chat
      const consumes = sameChat && !m?.fromMe && (
         ['gas', 'render sekarang', 'batal', 'cancel', 'status'].includes(text) ||
         (/^mode(\s+\S+)?$/.test(text) && ['inspecting', 'collecting', 'choosing', 'queued'].includes(session.state)) ||
         (session.state === 'choosing' && Boolean(parseResolutionChoice(text, resolutionOptions(session.tier, session.config)))) ||
         (session.state === 'collecting' && (text === 'add' || Boolean(mediaKind(m)))))
      return {
         id: 'amrender', feature: 'Render Alight Motion', state: session.state,
         title: session.metadata?.title || session.presetUrl,
         detail: `media ${session.media.length}/${session.metadata?.slotCount ?? '?'}, mode ${session.photoMode || 'normal'}` +
            (session.state === 'queued' ? `, antre ke-${renderQueue.indexOf(session) + 1}` : ''),
         chat: session.chat, sameChat, consumes,
         commands: { status: `${prefix}amrender status`, gas: `${prefix}amrender gas`, batal: `${prefix}amrender batal` }
      }
   }

   return {
      handlers: [commandHandler, mediaHandler],
      sessions,
      renderQueue,
      resumeJob,
      featureSessionInfo,
      whenIdle: async () => { while (background.size) await Promise.allSettled([...background]) }
   }
}

const plugin = createAmrenderPlugin()
registerFeatureSessionProvider('amrender', plugin.featureSessionInfo)
registerJobHandler('amrender', plugin.resumeJob, { label: 'render Alight Motion', ttlMs: 24 * 60 * 60 * 1000 })
export default plugin.handlers
