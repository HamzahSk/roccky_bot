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
      if (!isPartner) {
         if (user.limit > 0)
            user.limit -= 1
         else
            return m.reply(`⚠️ Your limit is not enough to use auto download, try \`${setting.prefixes[0]}claim\` command to claim limit.`)
      }
      URL_EXTRACT_REGEX.lastIndex = 0
      const match = URL_EXTRACT_REGEX.exec(body)
      if (!match?.[0]) return
      const url = match[0].replace(/[),.!?;]+$/, '')
      try {
         if (url.includes('capcut.com')) {
            await m.react('🕒')
            const data = await capcut(url)
            await sock.sendMedia(m.chat, data.downloadUrl, data.title || '', m)
         }
         else if (url.includes('douyin.com')) {
            await m.react('🕒')
            await sendDownloaderMedia(m, sock, Func, await douyin(url), { all: true })
         }
         else if (['facebook', 'instagram', 'pinterest', 'twitter', 'reddit', 'tiktok'].includes(ytDownloaderHub.detect(url))) {
            await m.react('🕒')
            const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url)
            return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { all: true })
         }
         else if (url.includes('drive.google')) {
            await m.react('🕒')
            await sendDownloaderFile(m, sock, await googleDrive(url))
         }
         else if (url.includes('mediafire.com')) {
            await m.react('🕒')
            await sendDownloaderFile(m, sock, await mediafire(url), { document: true })
         }
         else if (url.includes('open.spotify.com')) {
            await m.react('🕒')
            const data = await spotisaver(url)
            await sock.sendMedia(m.chat, data.buffer, '', m, {
               audio: true,
               fileName: data.filename
            })
         }
         else if (url.includes('videy.co')) {
            await m.react('🕒')
            const data = await videy(url)
            await sock.sendMedia(m.chat, data.downloadUrl, '', m)
         }
         else if (ytDownloaderHub.detect(url) === 'youtube') {
            await m.react('🕒')
            const data = await (Scrap?.resolveYouTubeDownload || resolveYouTubeDownload)(url, { type: 'video', format: 'mp4', quality: '720p' })
            if (data.duration > 1440)
               return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
            await sock.sendMedia(m.chat, data.downloadUrl, data.title, m)
         }
      }
      catch (error) {
         reportError('Plugin download/_auto-download', error)
         await m.reply('❌ ' + error.message)
      }
   }
}
