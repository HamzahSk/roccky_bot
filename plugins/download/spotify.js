import { spotisaver } from '../../lib/scrapers/spotisaver.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'spotify',
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args,
      Func
   }) {
      if (!args[0])
         return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://open.spotify.com/track/3CBxVM0zGj41BQtE6m7gwb`)
      const url = URL.canParse(args[0]) ? new URL(args[0]) : null
      if (url?.protocol !== 'https:' || url.hostname !== 'open.spotify.com'
         || !/^\/(?:intl-[a-z-]+\/)?track\/[a-zA-Z0-9]{22}\/?$/.test(url.pathname))
         return m.reply('❌ Provide a valid Spotify track URL.')
      await m.react('🕒')
      let data
      try {
         data = await spotisaver(url.href)
      }
      catch (error) {
         reportError('Spotify download', error)
         const blocked = ['CLOUDFLARE_CHALLENGE', 'TURNSTILE_REQUIRED'].includes(error.code)
         return m.reply(blocked
            ? '❌ Spotisaver requires browser verification. Please try again later.'
            : '❌ Failed to download the track from Spotisaver. Please try again later.')
      }
      const { track, buffer, filename } = data
      const artist = track.artists.join(', ')
      const thumbnailUrl = track.image || track.thumbnail || track.album?.images?.[0]?.url || global.botThumbnail
      const preview = Func.frame('SPOTIFY', [
         `*Title*: ${track.name}`,
         `*Artist*: ${artist}`,
         `*Duration*: ${Func.toTime(track.duration_ms)}`
      ], '🎵')
      await sock.sendText(m.chat, preview, m, {
         externalAdReply: {
            title: track.name,
            body: '✍🏻 Artist: ' + artist,
            thumbnail: await Func.fetchAsBuffer(thumbnailUrl),
            mediaType: 1,
            sourceUrl: url.href,
            largeThumbnail: true,
            renderLargerThumbnail: true
         }
      })
      await sock.sendMedia(m.chat, buffer, '', m, {
         audio: true,
         fileName: filename
      })
   },
   limit: 1
}
