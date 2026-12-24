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

export default {
   async run(m, {
      sock,
      user,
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
      // Charge only once a supported download is about to start, and refund
      // on any failure (provider error, send error, over-long video).
      let charged = false
      if (!isPartner) {
         if (user.limit > 0) {
            user.limit -= 1
            charged = true
         } else
            return m.reply(`⚠️ Your limit is not enough to use auto download, try \`${setting.prefixes[0]}claim\` command to claim limit.`)
      }
      try {
         await m.react('🕒')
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
            if (data.duration > 1440) {
               if (charged) { user.limit += 1; charged = false }
               return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
            }
            await sock.sendMedia(m.chat, data.downloadUrl, data.title, m)
         }
      }
      catch (error) {
         if (charged) user.limit += 1
         reportError('Plugin download/_auto-download', error)
         await m.reply('❌ ' + error.message)
      }
   }
}
