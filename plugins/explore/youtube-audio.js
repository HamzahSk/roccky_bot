import { resolveYouTubeDownload, searchYouTube } from '../../lib/scrapers/downloader.js'

export default {
   command: 'play',
   hidden: ['ytplay'],
   category: 'explore',
   async run(m, { sock, Scrap, isPrefix, command, text }) {
      if (!text?.trim())
         return m.reply(`👉🏻 *Example*: ${isPrefix + command} abnormal heat`)
      await m.react('🕒')
      const data = await (Scrap?.searchYouTube || searchYouTube)(text)
      const firstVideo = data.videos?.[0]
      if (!firstVideo)
         return m.reply('❌ No videos found.')
      if (firstVideo.seconds > 1440)
         return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
      const audioData = await (Scrap?.resolveYouTubeDownload || resolveYouTubeDownload)(firstVideo.url, { type: 'audio', format: 'mp3' })
      await sock.sendMedia(m.chat, audioData.downloadUrl, audioData.title || firstVideo.title, m, {
         audio: true
      })
   },
   limit: 1
}
