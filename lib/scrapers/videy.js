// Videy videos in one file: the player loads https://cdn.videy.co/<id>.mp4 directly.
import { fetchResource, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'videy'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const fail = (code, message, extra = {}) => Object.assign(new Error(message, extra.cause ? { cause: extra.cause } : undefined), { name: 'DownloaderError', code, provider: PROVIDER, status: extra.status })

// => { id, size, downloadUrl, source }
export const videy = async (input, options = {}) => {
   let url
   try { url = publicUrl(input) } catch { throw fail('DOWNLOADER_BAD_URL', 'Gunakan URL Videy yang valid.') }
   const id = url.searchParams.get('id') || url.pathname.match(/\/([\w-]+)\.(?:mp4|mov)$/)?.[1]
   if (url.port || !/(^|\.)videy\.co$/.test(url.hostname) || !/^[\w-]{4,40}$/.test(id || '')) throw fail('DOWNLOADER_BAD_URL', 'URL Videy harus berisi ID video, contoh https://videy.co/v?id=7ZH1ZRIF.')
   let status, cause
   for (const extension of ['mp4', 'mov']) {
      const downloadUrl = `https://cdn.videy.co/${id}.${extension}`
      try {
         // Only the headers are needed; the caller downloads the file.
         const { response, stream } = await fetchResource(downloadUrl, { headers: { 'user-agent': USER_AGENT }, timeoutMs: positiveInt(options.timeoutMs, 20000, 120000), maxBytes: Infinity, signal: options.signal, fetchImpl: options.fetchImpl })
         stream.destroy()
         if (/^(?:video\/|application\/octet-stream)/i.test(response.headers.get('content-type') || '')) return { id, size: Number(response.headers.get('content-length')) || null, downloadUrl, source: PROVIDER }
      } catch (error) {
         if (options.signal?.aborted) throw error
         cause = error; status = Number(String(error?.code).match(/^HTTP_(\d+)$/)?.[1]) || undefined
         if (!status) throw fail(error?.name === 'TimeoutError' ? 'DOWNLOADER_TIMEOUT' : 'DOWNLOADER_UNAVAILABLE', 'Videy tidak dapat dihubungi.', { cause })
      }
   }
   throw fail('DOWNLOADER_UNAVAILABLE', 'Video Videy tidak ditemukan atau sudah dihapus.', { status, cause })
}
