import { isURL } from '../../lib/functions/common.js'
import { resolveSocialDownload } from '../../lib/scrapers/downloader.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { DownloaderError, downloaderUrls } from '../../lib/scrapers/downloader-utils.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: ['facebook', 'fbmp3', 'fbvn'],
   hidden: 'fb',
   category: 'download',
   async run(m, {
      sock, Func, Scrap, isPrefix, command, args
   }) {
      try {
         const url = downloaderUrls(args?.[0])[0] || downloaderUrls(m.quoted?.body)[0] || downloaderUrls(m.quoted?.text)[0] || args?.[0]
         if (!url) return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://www.facebook.com/share/v/17n6DAqTfJ/`)
         if (!isURL(url) || ytDownloaderHub.detect(url) !== 'facebook') return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const audio = command === 'fbmp3' || command === 'fbvn'
         const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url, { type: audio ? 'audio' : 'video', format: audio ? 'mp3' : 'mp4' })
         return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { audio: command === 'fbmp3', ptt: command === 'fbvn' })
      }
      catch (error) {
         if (!(error instanceof DownloaderError)) reportError('Facebook downloader', error)
         await m.reply('❌ ' + (error instanceof DownloaderError ? error.message : 'Failed to download Facebook media.'))
      }
   },
   limit: 1
}