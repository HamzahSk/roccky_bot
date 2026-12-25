// plugins/maker/amrender.js — .amrender/.jjam: render preset Alight Motion
// di GitHub Actions (repo render owner), bukan di panel.
//
// Alur: command URL preset -> metadata dicek lewat workflow mode=inspect
// (di-cache per URL di database) -> user mengirim foto/video sejumlah slot
// dalam batas waktu sesi (passive handler) -> konfirmasi -> media di-upload
// ke uploader publik sementara -> workflow mode=render -> MP4 dikirim balik.
//
// Inspect/render berjalan di background (handler tidak menunggu) supaya
// tidak kena pluginTimeoutMs listener. Biaya 1 limit dipotong manual saat
// sesi dimulai (subcommand render/batal/status gratis) dan direfund penuh
// bila sesi batal/kedaluwarsa/inspect/render gagal — pola yang sama dengan
// chatbot dan auto-download. Partner/owner bebas biaya.
import {
   AmrenderError, amrenderConfig, createAmrenderClient,
   estimateRenderSeconds, validatePresetUrl
} from '../../lib/amrender.js'
import { downloadLimit, fetchResource, publicUrl } from '../../lib/http.js'
import { reportError } from '../../lib/runtime.js'
import { catbox, quax, uguu } from '../../lib/scrapers/uploader.js'

const LIMIT_COST = 1
const MAX_CACHE_ENTRIES = 200

export const parseAmrenderArgs = (text, config) => {
   const tokens = String(text || '').trim().split(/\s+/).filter(Boolean)
   let res = config.defaultRes
   const rest = []
   for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]
      const match = token.match(/^--res(?:=(\d+))?$/i)
      if (match) {
         const value = match[1] || tokens[++index]
         if (!/^\d+$/.test(value || ''))
            throw new AmrenderError('Nilai --res harus angka, mis. --res 720.', 'AMRENDER_BAD_RES')
         res = Number(value)
      } else if (token.startsWith('--'))
         throw new AmrenderError(`Opsi ${token} tidak dikenal. Gunakan --res 720 atau --res 1080.`, 'AMRENDER_BAD_OPTION')
      else rest.push(token)
   }
   if (res < 320 || res > config.maxRes)
      throw new AmrenderError(`Resolusi (tinggi output) harus 320–${config.maxRes}px.`, 'AMRENDER_BAD_RES')
   return { res, rest }
}

const formatDuration = ms => {
   const seconds = Math.round((Number(ms) || 0) / 1000)
   return seconds >= 60 ? `${Math.floor(seconds / 60)} menit ${seconds % 60} detik` : `${seconds} detik`
}
const formatEstimate = seconds =>
   seconds >= 90 ? `±${Math.round(seconds / 60)} menit` : `±${seconds} detik`

// Uploader publik: catbox utama (URL file langsung), uguu lalu quax sebagai
// cadangan. URL hasil divalidasi HTTPS publik dan diverifikasi benar-benar
// file media (bukan halaman viewer HTML seperti qu.ax/<id>) sebelum dipakai.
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
         if (!/^(image|video)\//.test(type))
            throw new Error(`Uploader mengembalikan bukan file media (${type || 'tanpa content-type'})`)
         return url.href
      } catch (error) { lastError = error }
   }
   throw lastError || new Error('Semua uploader gagal')
}

export const createAmrenderPlugin = (deps = {}) => {
   const makeClient = deps.makeClient || (config => createAmrenderClient(config))
   const uploadMedia = deps.uploadMedia || defaultUpload
   const now = deps.now || Date.now
   const setTimer = deps.setTimer || ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer })
   const clearTimer = deps.clearTimer || clearTimeout
   const progressEditIntervalMs = deps.progressEditIntervalMs ?? 12000

   const sessions = new Map() // sender -> session (satu sesi aktif per user)
   const renderQueue = []
   let activeRenders = 0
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
      'Bot mengecek preset, lalu kamu kirim foto/video sejumlah slotnya.',
      `Resolusi default tinggi ${config.defaultRes}px (maks ${config.maxRes}px). ` +
      'Estimasi render preset ±26 detik: 720p ±3 menit, 1080p ±7 menit.',
      'Foto/video yang kamu kirim di-upload sementara ke uploader publik agar bisa diambil mesin render.',
      '',
      `Subcommand: ${prefix}amrender render (konfirmasi), ${prefix}amrender batal, ${prefix}amrender status`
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
                  { type: 'reply', displayText: '❌ Batal', id: `${prefix}amrender batal` }
               ],
               fallbackText: text,
               quoted: m
            })
         } catch { /* jatuh ke teks biasa di bawah */ }
      }
      return sock.sendText(m.chat, text, m)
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
         `Tahap: ${stageLabel(progress)}`,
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
      const sendFinal = async text => {
         try {
            const sent = await session.sock.sendText(session.m.chat, text, session.m)
            key = sent?.key || null
            lastText = text
            lastEditAt = now()
         } catch (error) { reportError('Plugin maker/amrender progress', error) }
      }
      return {
         async start(text) {
            session.lastProgress = text
            await sendFinal(text)
         },
         async update(text, { force = false, final = false } = {}) {
            if (!text || text === lastText) return
            session.lastProgress = text
            if (!final && !force && now() - lastEditAt < progressEditIntervalMs) return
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

   const closeSession = (session, { refundLimit = false } = {}) => {
      if (session.timer) clearTimer(session.timer)
      session.timer = null
      if (sessions.get(session.sender) === session) sessions.delete(session.sender)
      if (refundLimit) refund(session)
   }

   const expireSession = session => track((async () => {
      if (sessions.get(session.sender) !== session || session.state !== 'collecting') return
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
      const { metadata, config, prefix } = session
      const imageSlots = metadata.slots.filter(slot => slot.type !== 'video').length
      const videoSlots = metadata.slotCount - imageSlots
      const slotText = [imageSlots && `${imageSlots} foto`, videoSlots && `${videoSlots} video`].filter(Boolean).join(' + ')
      const minutes = Math.max(1, Math.round(config.sessionTimeoutMs / 60000))
      const text = [
         `🎬 *${metadata.title}*`,
         `Preset asli ${metadata.width}×${metadata.height}${metadata.fps ? ` ${metadata.fps}fps` : ''}, durasi ${formatDuration(metadata.durationMs)}, butuh *${metadata.slotCount} media* (${slotText}).`,
         '',
         `Kirim foto/video satu per satu di chat ini (maks ${minutes} menit). Bot membalas progres tiap media masuk.`,
         `Boleh kirim lebih sedikit: slot sisa memakai media terakhir. Kalau sudah cukup, ketik ${prefix}amrender render. Batal: ${prefix}amrender batal.`,
         `Render tinggi ${session.res}px, estimasi ${formatEstimate(estimateRenderSeconds(metadata.durationMs, session.res))} setelah konfirmasi.`
      ].join('\n')
      await sendActions(session, text)
   }

   const startCollecting = async session => {
      session.state = 'collecting'
      armExpiry(session)
      await promptMedia(session)
   }

   const inspectInBackground = (session, progress) => track((async () => {
      try {
         const metadata = await makeClient(session.config).inspectPreset(session.presetUrl, {
            onProgress: update => progress.update(progressText(session, update, 60))
         })
         if (sessions.get(session.sender) !== session) return // dibatalkan saat inspect
         writeCache(session, metadata)
         session.metadata = metadata
         await progress.finish(`✅ Preset terbaca: *${metadata.title}* (${metadata.slotCount} slot).`)
         await startCollecting(session)
      } catch (error) {
         if (sessions.get(session.sender) !== session) return
         closeSession(session, { refundLimit: true })
         reportError('Plugin maker/amrender inspect', error)
         await progress.finish(`❌ Gagal mengecek preset: ${error.message} Limit dikembalikan.`)
      }
   })())

   const runRender = session => track((async () => {
      const { sock, m, metadata } = session
      const estimateSeconds = estimateRenderSeconds(metadata.durationMs, session.res)
      const progress = createProgress(session)
      const startedAt = now()
      try {
         session.state = 'rendering'
         await progress.start(
            `🚀 Render *${metadata.title}* dimulai (tinggi ${session.res}px, ${session.media.length}/${metadata.slotCount} media).\n` +
            `Tahap: Upload media\nEstimasi ${formatEstimate(estimateSeconds)}; progres diperbarui di pesan ini, hasil dikirim ke chat ini.`)
         const mediaUrls = []
         for (const [index, media] of session.media.entries()) {
            mediaUrls.push(await uploadMedia(media.buffer))
            await progress.update(
               `🎬 *${metadata.title}*\nTahap: Upload media ${index + 1}/${session.media.length}\n` +
               `Berjalan ${formatDuration(now() - startedAt)} • estimasi sisa ${formatEstimate(Math.max(0, estimateSeconds - (now() - startedAt) / 1000))}`)
         }
         const result = await makeClient(session.config).renderPreset({
            presetUrl: session.presetUrl, mediaUrls, res: session.res,
            onProgress: update => progress.update(progressText(session, {
               ...update, elapsedMs: (now() - startedAt)
            }, estimateSeconds))
         })
         const caption = `🎬 *${metadata.title}* selesai` +
            (result.render?.width ? `\n${result.render.width}×${result.render.height}` : '') +
            (result.render?.durationSec ? ` • ${result.render.durationSec} detik` : '')
         await progress.finish(`✅ Render *${metadata.title}* selesai dalam ${formatDuration(now() - startedAt)}. Video dikirim di bawah ini.`)
         await sock.sendMedia(m.chat, result.mp4, caption, m, { type: 'video', mimetype: 'video/mp4', fileName: 'amrender.mp4' })
         closeSession(session)
      } catch (error) {
         closeSession(session, { refundLimit: true })
         reportError('Plugin maker/amrender render', error)
         await progress.finish(`❌ Render gagal: ${error.message} Limit dikembalikan.`)
      } finally {
         activeRenders--
         const next = renderQueue.shift()
         if (next) {
            activeRenders++
            runRender(next)
         }
      }
   })())

   const confirmRender = async session => {
      if (session.timer) clearTimer(session.timer)
      session.timer = null
      if (activeRenders >= session.config.maxConcurrentRenders) {
         session.state = 'queued'
         renderQueue.push(session)
         return session.sock.sendText(session.m.chat,
            `⏳ Render kamu antre di posisi ${renderQueue.length} (maks ${session.config.maxConcurrentRenders} render bersamaan). Bot memberi tahu saat mulai dan saat selesai.`,
            session.m)
      }
      activeRenders++
      runRender(session)
   }

   const commandHandler = {
      command: ['amrender', 'jjam'],
      category: 'maker',
      limit: false, // biaya dipotong manual saat sesi mulai; subcommand gratis
      async run(m, { sock, db, user, setting, isPartner, isPrefix, command, text }) {
         const prefix = isPrefix || '.'
         const config = amrenderConfig()
         const sub = String(text || '').trim().split(/\s+/)[0]?.toLowerCase()
         const existing = sessions.get(m.sender)

         if (['batal', 'cancel'].includes(sub)) {
            if (!existing) return m.reply('Tidak ada sesi render aktif.')
            if (existing.state === 'rendering')
               return m.reply('Render sudah berjalan di GitHub dan tidak bisa dibatalkan dari sini; hasilnya tetap dikirim bila selesai.')
            const queueIndex = renderQueue.indexOf(existing)
            if (queueIndex >= 0) renderQueue.splice(queueIndex, 1)
            closeSession(existing, { refundLimit: true })
            return m.reply('❌ Sesi render dibatalkan. Limit dikembalikan.')
         }
         if (sub === 'status') {
            if (!existing) return m.reply(`Tidak ada sesi render aktif. Mulai dengan ${prefix}amrender <url preset>.`)
            const stateText = {
               inspecting: 'sedang mengecek preset',
               collecting: `menunggu media (${existing.media.length}/${existing.metadata.slotCount})`,
               queued: `antre render posisi ${renderQueue.indexOf(existing) + 1}`,
               rendering: 'sedang render di GitHub'
            }[existing.state] || existing.state
            return m.reply(`🎬 Sesi render *${existing.metadata?.title || existing.presetUrl}*: ${stateText}.` +
               (existing.lastProgress ? `\n\n${existing.lastProgress}` : ''))
         }
         if (['render', 'konfirmasi', 'go'].includes(sub)) {
            if (!existing) return m.reply(`Tidak ada sesi render aktif. Mulai dengan ${prefix}amrender <url preset>.`)
            if (existing.chat !== m.chat)
               return m.reply('Konfirmasi render dari chat yang sama dengan sesi dimulai.')
            if (existing.state === 'inspecting') return m.reply('Preset masih dicek, tunggu sebentar.')
            if (existing.state !== 'collecting') return m.reply('Render sesi ini sudah berjalan/antre.')
            if (!existing.media.length)
               return m.reply(`Kirim minimal 1 foto/video dulu, baru ketik ${prefix}amrender render.`)
            return confirmRender(existing)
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
            config, presetUrl, res: parsed.res, prefix,
            state: 'inspecting', media: [], metadata: null,
            charged, limitResetDate: user?.limitResetDate, timer: null, expiresAt: 0
         }
         sessions.set(m.sender, session)
         const cached = readCache(setting, presetUrl)
         if (cached) {
            session.metadata = cached
            await startCollecting(session)
            return
         }
         const progress = createProgress(session)
         await progress.start('🔍 Mengecek preset dulu (±1 menit)… Progresnya diperbarui di pesan ini.')
         inspectInBackground(session, progress)
      }
   }

   const mediaHandler = {
      async run(m, { sock }) {
         const session = sessions.get(m.sender)
         if (!session || session.state !== 'collecting' || session.chat !== m.chat || m.fromMe) return
         const type = m.type || ''
         const mimetype = m.msg?.mimetype || ''
         const isImage = type === 'imageMessage' || mimetype.startsWith('image/')
         const isVideo = type === 'videoMessage' || mimetype.startsWith('video/')
         if (!isImage && !isVideo) return
         if (session.media.length >= session.metadata.slotCount)
            return m.reply(`Slot sudah penuh (${session.metadata.slotCount}/${session.metadata.slotCount}). Ketik ${session.prefix}amrender render untuk mulai.`)
         let buffer
         try {
            buffer = await m.download()
         } catch (error) {
            reportError('Plugin maker/amrender media download', error)
            return m.reply('❌ Media gagal diunduh bot, kirim ulang ya.')
         }
         if (!Buffer.isBuffer(buffer) || !buffer.length)
            return m.reply('❌ Media kosong/tidak terbaca, kirim ulang ya.')
         if (buffer.length > downloadLimit())
            return m.reply(`❌ Media terlalu besar (maks ${Math.round(downloadLimit() / 1024 / 1024)} MB per file).`)
         session.media.push({ buffer, mimetype: mimetype || (isVideo ? 'video/mp4' : 'image/jpeg') })
         armExpiry(session) // aktivitas memperpanjang batas waktu sesi
         const count = session.media.length, total = session.metadata.slotCount
         if (count >= total)
            return sendActions(session,
               `✅ Media lengkap ${count}/${total}. Ketik ${session.prefix}amrender render untuk mulai render (estimasi ${formatEstimate(estimateRenderSeconds(session.metadata.durationMs, session.res))}), atau ${session.prefix}amrender batal.`)
         return m.reply(`📥 Media diterima ${count}/${total}. Kirim lagi, atau ketik ${session.prefix}amrender render bila cukup (slot sisa memakai media terakhir).`)
      },
      onDisconnect() {
         // Sesi hanya di memori; reconnect tidak bisa melanjutkannya.
         for (const session of [...sessions.values()]) closeSession(session, { refundLimit: true })
         renderQueue.length = 0
      }
   }

   return {
      handlers: [commandHandler, mediaHandler],
      sessions,
      whenIdle: async () => { while (background.size) await Promise.allSettled([...background]) }
   }
}

const plugin = createAmrenderPlugin()
export default plugin.handlers
