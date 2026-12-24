import { isJidNewsletter } from 'baileys'

import { zenzxz } from '../../lib/request.js'
import { fetchAsBuffer, frame } from '../../lib/functions/utilities.js'
import { toTime } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'spotplay',
   category: 'explore',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} abnormal heat`)
         await m.react('🕒')
         const data = await zenzxz('search/spotify', {
            q: text
         })
         if (!data.status || !data.result?.success)
            return m.reply('❌ Failed to get data.')
         const firstAudio = data.result.results[0]
         const trackUrl = 'https://open.spotify.com/track/' + firstAudio.id
         const audioData = await zenzxz('download/spotify', {
            url: trackUrl
         })
         if (!audioData.status)
            return m.reply('❌ Failed to get data.')
         const printMessage = frame('SPOTIFY', [
            `*Title*: ${audioData.result.title}`,
            `*Artist*: ${audioData.result.artist}`,
            `*Duration*: ${toTime(audioData.result.duration_ms)}`
         ], '🎵')
         await m.reply(printMessage, {
            externalAdReply: {
               title: audioData.result.title,
               body: '✍🏻 Artist: ' + audioData.result.artist,
               thumbnail: await fetchAsBuffer(audioData.result.thumbnail || botThumbnail),
               url: trackUrl,
               sourceUrl: trackUrl,
               largeThumbnail: true
            }
         })
         await sock.sendMedia(m.chat, audioData.result.download_url, '', m, {
            audio: true,
            ptt: isJidNewsletter(m.chat)
         })
      }
      catch (error) {
         reportError('Plugin explore/spotify-play', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}