import { spotisaver } from '../../lib/scrapers/spotisaver.js'

export default {
   command: 'spotify',
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://open.spotify.com/track/3CBxVM0zGj41BQtE6m7gwb`)
         if (!args[0].includes('open.spotify.com'))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await nexray('downloader/spotify', {
            url: args[0]
         })
         if (!data.status)
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, data.result.url, '', m, {
            audio: true
         })
      }
      catch (error) {
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}