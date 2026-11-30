import ytsearch from 'yt-search'
import { youtubeToolkit } from '../../lib/scrapers/youtube-toolkit.js'

export default {
   command: ['playvideo', 'ptv'],
   category: 'explore',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} mayonaka`)
         await m.react('🕒')
         const data = await ytsearch(text)
         if (!data.all?.length)
            return m.reply('❌ Failed to get data.')
         const firstVideo = data.all[0]
         if (firstVideo.seconds > 1440)
            return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
         const videoData = await youtubeToolkit(firstVideo.url)
         if (videoData.result.duration_seconds > 1440)
            return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
         await sock.sendMedia(m.chat, videoData.result.download_url, videoData.result.title || firstVideo.title, m, {
            ptv: command === 'ptv'
         })
      }
      catch (error) {
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
