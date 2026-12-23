// TikTok videos, slideshows and audio through TikWM. savetik.js is the fallback used by downloader.js.
import { request } from '../request.js'

const transport = options => Object.fromEntries(['timeoutMs', 'maxBytes', 'signal', 'fetchImpl'].filter(key => options?.[key] !== undefined).map(key => [key, options[key]]))

export const tikwm = async (url, options = {}) => {
   const json = await request('https://www.tikwm.com/api/', {
      method: 'POST',
      headers: {
         'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
         Origin: 'https://www.tikwm.com',
         Referer: 'https://www.tikwm.com/',
         'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36',
         'X-Requested-With': 'XMLHttpRequest'
      },
      body: new URLSearchParams({
         url,
         hd: 1
      }),
      ...transport(options)
   })

   if (json.code != 0)
      throw Object.assign(new Error(`TikWM: ${String(json.msg || 'data tidak tersedia').slice(0, 200)}`), { name: 'DownloaderError', code: 'DOWNLOADER_UNAVAILABLE', provider: 'tikwm' })

   return json.data
}
