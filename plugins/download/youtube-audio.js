import { parseVidSave, vidSave } from '../../lib/scrapers/vidsave.js'

const usage = (prefix, command) =>
   `👉 Contoh: ${prefix}${command} https://youtu.be/tt9U3MjpTm0 [bitrate]\n` +
   `Lihat pilihan: ${prefix}${command} <URL> list`

const splitQuality = args => {
   if (args.length < 2) return { url: args.join(' '), quality: 'auto' }
   const last = args.at(-1)
   if (/^(?:list|auto|highest|\d{2,4}|\d{2,4}k?bps)$/i.test(last))
      return { url: args.slice(0, -1).join(' '), quality: last.toUpperCase() === 'AUTO' ? 'auto' : last }
   return { url: args.join(' '), quality: 'auto' }
}

export default {
   command: 'ytmp3',
   hidden: ['yta', 'ytaudio'],
   category: 'download',
   async run(m, { sock, isPrefix, command, args }) {
      try {
         const { url, quality } = splitQuality(args || [])
         if (!url) return m.reply(usage(isPrefix, command))

         await m.react('🕒')
         if (quality === 'list') {
            const parsed = await parseVidSave(url)
            const choices = parsed.available_qualities.audio
            if (!choices.length) return m.reply('❌ VidSave tidak menyediakan format audio untuk tautan ini.')
            return m.reply(`🎧 *Bitrate audio tersedia*\n${choices.map(value => `• ${value}`).join('\n')}\n\nGunakan: ${isPrefix}${command} ${url} <bitrate>`)
         }

         const result = await vidSave(url, { type: 'audio', quality })
         const { metadata, selected_resource: selected, download, available_qualities: choices } = result.data
         const caption = `🎧 *${metadata.title}*\nKualitas: ${selected.quality}` +
            (choices.length ? `\nTersedia: ${choices.join(', ')}` : '')
         return sock.sendMedia(m.chat, download.download_url, caption, m, { audio: true })
      } catch (error) {
         console.error(error)
         return m.reply('❌ Gagal mengunduh audio YouTube: ' + error.message)
      }
   },
   limit: 1
}
