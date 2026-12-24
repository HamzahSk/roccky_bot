import { isJidNewsletter } from 'baileys'

import { zenzxz } from '../../lib/request.js'
import { fetchAsBuffer, frame } from '../../lib/functions/utilities.js'
import { toTime } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'spotsearch',
   category: 'explore',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         const keyCache = m.sender + 'spotify-search'
         const userPreviousResult = ExploreSession.get(keyCache)
         if (
            text &&
            !isNaN(text) &&
            userPreviousResult
         ) {
            const result = userPreviousResult[Number(text) - 1]
            if (!result)
               return m.reply(`❌ Invalid input.`)
            await m.react('🕒')
            const trackUrl = 'https://open.spotify.com/track/' + result.id
            const data = await zenzxz('download/spotify', {
               url: trackUrl
            })
            if (!data.status)
               return m.reply('❌ Failed to get data.')
            const printMessage = frame('SPOTIFY', [
               `*Title*: ${data.result.title}`,
               `*Artist*: ${data.result.artist}`,
               `*Duration*: ${toTime(data.result.duration_ms)}`
            ], '🎵')
            await m.reply(printMessage, {
               externalAdReply: {
                  title: data.result.title,
                  body: '✍🏻 Artist: ' + data.result.artist,
                  thumbnail: await fetchAsBuffer(data.result.thumbnail || botThumbnail),
                  url: trackUrl,
                  sourceUrl: trackUrl,
                  largeThumbnail: true
               }
            })
            await sock.sendMedia(m.chat, data.result.download_url, '', m, {
               audio: true,
               ptt: isJidNewsletter(m.chat)
            })
         }
         else {
            if (!text)
               return m.reply(`👉🏻 *Example*: ${isPrefix + command} heat abnormal`)
            await m.react('🕒')
            const data = await zenzxz('search/spotify', {
               q: text
            })
            if (!data.status || !data.result?.success)
               return m.reply('❌ Failed to get data.')
            const flattedResult = data.result.results.flatMap((result, index, array) => {
               const lines = [
                  `${index + 1}. ${result.title}`,
                  `*Artist*: ${result.artists}`
               ]
               if (index !== array.length - 1)
                  lines.push('')
               return lines
            })
            const printHowTo = frame('HOW TO GET', [
               `To get the music use \`${isPrefix + command} <number>\` command`,
               `*Example*: ${isPrefix + command} 1`
            ], '📄')
            const printList = frame('SPOTIFY SEARCH', flattedResult, '🎶')
            ExploreSession.set(keyCache, data.result.results)
            await m.reply(printHowTo + '\n\n' +
               printList)
         }
      }
      catch (error) {
         reportError('Plugin explore/spotify-search', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}