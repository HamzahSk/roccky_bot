import { URL_EXTRACT_REGEX } from '../../lib/constants.js'
import { nexray } from '../../lib/request.js'
import { resolveSocialDownload, resolveYouTubeDownload } from '../../lib/scrapers/downloader.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { isURL } from '../../lib/functions/common.js'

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
            const data = await nexray('downloader/capcut', {
               url
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            await sock.sendMedia(m.chat, data.result.url, data.result.title, m)
         }
         else if (url.includes('douyin.com')) {
            await m.react('🕒')
            const data = await nexray('downloader/douyin', {
               url
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            const videoContent = data.result.media.find(media => media.type === 'video')
            const imageContent = data.result.media.filter(media => media.type === 'image')
            if (imageContent.length > 1)
               return sock.sendMessage(m.chat, {
                  album: imageContent.map(image => ({
                     image: {
                        url: image.url
                     }
                  }))
               }, {
                  quoted: m
               })
            await sock.sendMedia(m.chat, videoContent.url, data.result.title, m)
         }
         else if (['facebook', 'instagram', 'pinterest', 'twitter', 'reddit', 'tiktok'].includes(ytDownloaderHub.detect(url))) {
            await m.react('🕒')
            const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url)
            return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { all: true, last: data.platform === 'pinterest' })
         }
         else if (url.includes('drive.google')) {
            await m.react('🕒')
            const data = await nexray('downloader/googledrive', {
               url
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            await sock.sendMedia(m.chat, data.result.url, data.result.name, m)
         }
         else if (url.includes('mediafire.com')) {
            await m.react('🕒')
            const data = await nexray('downloader/mediafire', {
               url
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            await sock.sendMedia(m.chat, data.result.download_url, '', m, {
               document: true
            })
         }
         else if (url.includes('open.spotify.com')) {
            await m.react('🕒')
            const data = await nexray('downloader/spotify', {
               url
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            await sock.sendMedia(m.chat, data.result.url, '', m, {
               audio: true
            })
         }
         else if (url.includes('videy.co')) {
            await m.react('🕒')
            const data = await nexray('downloader/videy', {
               url
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            await sock.sendMedia(m.chat, data.result, '', m)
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
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
   }
}
