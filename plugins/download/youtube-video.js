import { parseVidSave, vidSave } from '../../lib/scrapers/vidsave.js'

const usage = (prefix, command) =>
   `👉 Contoh: ${prefix}${command} https://youtu.be/tt9U3MjpTm0 [kualitas]\n` +
   `Lihat pilihan: ${prefix}${command} <URL> list`

const splitQuality = args => {
   if (args.length < 2) return { url: args.join(' '), quality: 'auto' }
   const last = args.at(-1)
   if (/^(?:list|auto|highest|4k|\d{3,4}p?)$/i.test(last))
      return { url: args.slice(0, -1).join(' '), quality: last.toLowerCase() }
   return { url: args.join(' '), quality: 'auto' }
}

export default {
   command: 'ytmp4',
   hidden: ['ytvideo', 'ytdl'],
   category: 'download',
   async run(m, { sock, isPrefix, command, args }) {
      try {
         const { url, quality } = splitQuality(args || [])
         if (!url) return m.reply(usage(isPrefix, command))

         await m.react('🕒')
         if (quality === 'list') {
            const parsed = await parseVidSave(url)
            const choices = parsed.available_qualities.video
            if (!choices.length) return m.reply('❌ VidSave tidak menyediakan format video untuk tautan ini.')
            return m.reply(`🎥 *Kualitas video tersedia*\n${choices.map(value => `• ${value}`).join('\n')}\n\nGunakan: ${isPrefix}${command} ${url} <kualitas>`)
         }

         const result = await vidSave(url, { type: 'video', quality })
         const { metadata, selected_resource: selected, download, available_qualities: choices } = result.data
         const caption = `🎥 *${metadata.title}*\nKualitas: ${selected.quality}` +
            (choices.length ? `\nTersedia: ${choices.join(', ')}` : '')
         return sock.sendMedia(m.chat, download.download_url, caption, m, { type: 'video' })
      } catch (error) {
         console.error(error)
         return m.reply('❌ Gagal mengunduh video YouTube: ' + error.message)
      }
   },
   limit: 1
}
