import ytsearch from 'yt-search'
import { y2mate } from '../../lib/scrapers/y2mate.js'

export default {
   command: 'play',
   hidden: ['ytplay'],
   category: 'explore',
   async run(m, { sock, isPrefix, command, text }) {
      if (!text?.trim())
         return m.reply(`👉🏻 *Example*: ${isPrefix + command} abnormal heat`)
      await m.react('🕒')
      const data = await ytsearch(text)
      const firstVideo = data.videos?.[0]
      if (!firstVideo)
         return m.reply('❌ No videos found.')
      if (firstVideo.seconds > 1440)
         return m.reply('❌ Video is too long. Maximum duration is 24 minutes.')
      const audioData = await y2mate(firstVideo.url)
      await sock.sendMedia(m.chat, audioData.downloadUrl, audioData.title || firstVideo.title, m, {
         audio: true
      })
   },
   limit: 1
}
