import { y2mate } from '../../lib/scrapers/y2mate.js'

export default {
   command: 'ytmp3',
   hidden: ['yta', 'ytaudio'],
   category: 'download',
   async run(m, { sock, isPrefix, command, args }) {
      if (!args[0])
         return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://youtu.be/JSj0mh4HE1Q`)
      await m.react('🕒')
      let data
      try {
         data = await y2mate(args[0])
      }
      catch (error) {
         if (error instanceof TypeError)
            return m.reply('❌ Invalid YouTube URL.')
         throw error
      }
      await sock.sendMedia(m.chat, data.downloadUrl, data.title || 'YouTube audio', m, {
         audio: true
      })
   },
   limit: 1
}
