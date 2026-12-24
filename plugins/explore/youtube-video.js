import { resolveYouTubeDownload, searchYouTube } from '../../lib/scrapers/downloader.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: ['playvideo', 'ptv'],
   category: 'explore',
   async run(m, {
      sock, Scrap, isPrefix, command, text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} mayonaka`)
         await m.react('🕒')
         const data = await (Scrap?.searchYouTube || searchYouTube)(text)
         const firstVideo = data.videos?.[0]
         if (!firstVideo)
            return m.reply('❌ Failed to get data.')
         if (firstVideo.seconds > 1440)
            return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
         const videoData = await (Scrap?.resolveYouTubeDownload || resolveYouTubeDownload)(firstVideo.url, { type: 'video', format: 'mp4', quality: '720p' })
         if (videoData.duration > 1440)
            return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
         await sock.sendMedia(m.chat, videoData.downloadUrl, videoData.title || firstVideo.title, m, {
            ptv: command === 'ptv'
         })
      }
      catch (error) {
         reportError('Plugin explore/youtube-video', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
