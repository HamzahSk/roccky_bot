import { URL_EXTRACT_REGEX } from '../../lib/constants.js'
import { capcut } from '../../lib/scrapers/capcut.js'
import { resolveSocialDownload, resolveYouTubeDownload } from '../../lib/scrapers/downloader.js'
import { douyin } from '../../lib/scrapers/douyin.js'
import { googleDrive } from '../../lib/scrapers/google-drive.js'
import { mediafire } from '../../lib/scrapers/mediafire.js'
import { spotisaver } from '../../lib/scrapers/spotisaver.js'
import { videy } from '../../lib/scrapers/videy.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { sendDownloaderFile, sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { isURL } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'
import { completeJob, createJob, registerJobHandler } from '../../lib/job-recovery.js'
import { messageOwnedByFeatureSession } from '../../lib/feature-sessions.js'

// Platform detection is by parsed hostname only (exact or subdomain), so a
// supported host name appearing in another URL's path/query cannot trigger
// the wrong scraper or burn the user's limit.
const hostMatches = (host, domain) => host === domain || host.endsWith(`.${domain}`)

export const detectAutoDownloadPlatform = value => {
   let host
   try { host = new URL(value).hostname.toLowerCase() } catch { return null }
   if (hostMatches(host, 'capcut.com')) return 'capcut'
   if (hostMatches(host, 'douyin.com') || hostMatches(host, 'iesdouyin.com')) return 'douyin'
   if (host === 'drive.google.com') return 'google-drive'
   if (hostMatches(host, 'mediafire.com')) return 'mediafire'
   if (host === 'open.spotify.com') return 'spotify'
   if (hostMatches(host, 'videy.co')) return 'videy'
   const detected = ytDownloaderHub.detect(value)
   if (detected === 'youtube') return 'youtube'
   if (['facebook', 'instagram', 'pinterest', 'twitter', 'reddit', 'tiktok'].includes(detected)) return 'social'
   return null
}

// Satu jalur eksekusi untuk auto-download langsung maupun pemulihan
// setelah restart (payload job hanya platform + URL).
export const executeAutoDownload = async (m, { sock, Func, Scrap }, platform, url) => {
   if (platform === 'capcut') {
      const data = await capcut(url)
      await sock.sendMedia(m.chat, data.downloadUrl, data.title || '', m)
   }
   else if (platform === 'douyin') {
      await sendDownloaderMedia(m, sock, Func, await douyin(url), { all: true })
   }
   else if (platform === 'social') {
      const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url)
      await (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { all: true })
   }
   else if (platform === 'google-drive') {
      await sendDownloaderFile(m, sock, await googleDrive(url))
   }
   else if (platform === 'mediafire') {
      await sendDownloaderFile(m, sock, await mediafire(url), { document: true })
   }
   else if (platform === 'spotify') {
      const data = await spotisaver(url)
      await sock.sendMedia(m.chat, data.buffer, '', m, {
         audio: true,
         fileName: data.filename
      })
   }
   else if (platform === 'videy') {
      const data = await videy(url)
      await sock.sendMedia(m.chat, data.downloadUrl, '', m)
   }
   else if (platform === 'youtube') {
      const data = await (Scrap?.resolveYouTubeDownload || resolveYouTubeDownload)(url, { type: 'video', format: 'mp4', quality: '720p' })
      if (data.duration > 1440)
         throw Object.assign(new Error('Video is too long. Maximum duration is 24 minutes.'), { code: 'AUTO_DOWNLOAD_TOO_LONG' })
      await sock.sendMedia(m.chat, data.downloadUrl, data.title, m)
   }
   else throw new Error(`Platform auto-download tidak dikenal: ${platform}`)
}

registerJobHandler('download-auto', async (job, ctx) => {
   const { platform, url } = job.payload || {}
   if (!platform || !url) throw new Error('data download tidak tercatat')
   const m = {
      chat: job.chatJid, sender: job.sender,
      reply: text => ctx.sock.sendText(job.chatJid, text),
      react: async () => {}
   }
   await ctx.sock.sendText(job.chatJid, '🔄 Bot sempat restart; download dilanjutkan…')
   await executeAutoDownload(m, ctx, platform, url)
}, { label: 'auto-download', ttlMs: 6 * 60 * 60 * 1000 })

export default {
   async run(m, {
      sock,
      db,
      user,
      group,
      setting,
      isPartner,
      isPremium,
      body,
      Func,
      Scrap
   }) {
      if (
         !setting.autoDownload ||
         !isPremium ||
         !isURL(body)
      ) return
      URL_EXTRACT_REGEX.lastIndex = 0
      const match = URL_EXTRACT_REGEX.exec(body)
      if (!match?.[0]) return
      const url = match[0].replace(/[),.!?;]+$/, '')
      const platform = detectAutoDownloadPlatform(url)
      if (!platform) return
      // Link yang merupakan jawaban learn / milik sesi aktif bukan
      // unduhan: mengalah ke pemilik sesi (passive ini termuat lebih dulu).
      if (messageOwnedByFeatureSession({ m, user, group, setting, db, body })) return
      // Link ini milik auto-download; agent jangan download ulang
      // (return true di akhir = pesan dikonsumsi).
      // Charge only once a supported download is about to start, and refund
      // on any failure (provider error, send error, over-long video).
      let charged = false
      if (!isPartner) {
         if (user.limit > 0) {
            user.limit -= 1
            charged = true
         } else {
            await m.reply(`⚠️ Your limit is not enough to use auto download, try \`${setting.prefixes[0]}claim\` command to claim limit.`)
            return true
         }
      }
      let job = null
      try {
         job = await createJob(db, {
            type: 'download-auto', payload: { platform, url },
            chatJid: m.chat, sender: m.sender,
            limitReserved: charged ? 1 : 0,
            limitResetDate: user?.limitResetDate || null
         })
      } catch (error) { reportError('Auto-download job', error) }
      try {
         await m.react('🕒')
         await executeAutoDownload(m, { sock, Func, Scrap }, platform, url)
      }
      catch (error) {
         if (charged) user.limit += 1
         if (error?.code !== 'AUTO_DOWNLOAD_TOO_LONG')
            reportError('Plugin download/_auto-download', error)
         await m.reply('❌ ' + error.message)
      }
      finally {
         if (job) await completeJob(db, job.id).catch(() => {})
      }
      return true
   }
}
