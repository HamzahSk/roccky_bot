// .pin — downloader Pinterest (terpisah dari pencarian di explore/pinterest.js).
import { DownloaderError, downloaderUrls, resolveSocialDownload } from '../../lib/scrapers/downloader.js'
import { getPin } from '../../lib/scrapers/pinterest.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { reportError } from '../../lib/runtime.js'

const captionOf = pin => [
   pin.title || 'Pinterest pin',
   pin.pinner?.username ? `📌 @${pin.pinner.username}${pin.saves != null ? ` • ${pin.saves.toLocaleString('id-ID')} saves` : ''}` : '',
   pin.url || ''
].filter(Boolean).join('\n')

export const pinToDownload = pin => {
   const media = (pin.media || []).filter(item => item.type !== 'hls').map(item => ({
      type: item.type === 'video' ? 'video' : 'image',
      url: item.url,
      format: item.type === 'gif' ? 'gif' : item.url.match(/\.(\w+)(?:\?|$)/)?.[1] || (item.type === 'video' ? 'mp4' : 'jpg')
   }))
   return { title: captionOf(pin), media, hlsOnly: !media.length && (pin.media || []).some(item => item.type === 'hls') }
}

export default {
   command: 'pin',
   category: 'download',
   async run(m, {
      sock, Func, Scrap, isPrefix, command, args
   }) {
      try {
         const input = downloaderUrls(args?.[0])[0] || downloaderUrls(m.quoted?.body)[0] || downloaderUrls(m.quoted?.text)[0] || args?.[0]
         if (!input) return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://pin.it/5fXaAWE/\nAtau ID pin: ${isPrefix + command} 543387511310747191`)
         const isId = /^\d{5,25}$/.test(String(input).trim())
         if (!isId && ytDownloaderHub.detect(input) !== 'pinterest') return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         try {
            const pin = await (Scrap?.getPin || getPin)(input)
            const data = pinToDownload(pin)
            if (data.hlsOnly)
               return m.reply(`❌ Pin ini hanya tersedia sebagai stream HLS, belum ada MP4 yang bisa dikirim bot.\n${pin.url || ''}`)
            if (!data.media.length) return m.reply('❌ Pin ini tidak memuat media yang dapat diunduh.')
            return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { all: true })
         } catch (error) {
            // Jalur lama (resolveSocialDownload + fallback provider) tetap jadi
            // cadangan bila resource API anon menolak.
            if (isId) throw error
            reportError('Pinterest downloader fallback', error)
            const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(input)
            return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { all: true })
         }
      }
      catch (error) {
         if (!(error instanceof DownloaderError)) reportError('Pinterest downloader', error)
         await m.reply('❌ ' + (error instanceof DownloaderError ? error.message : 'Failed to download Pinterest media.'))
      }
   },
   limit: 1
}
