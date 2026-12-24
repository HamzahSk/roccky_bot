
import { Func } from '#func'
import { fetchResource } from '../http.js'

// Size probe on the bounded transport (public URL + validated redirects).
// maxBytes: Infinity is deliberate here, as in videy/google-drive: only the
// headers are read and the stream is destroyed immediately, so a file
// larger than the download cap still reports its real size instead of
// being rejected by the content-length check. The body is never buffered.
const probe = async (url, init, { fetchImpl, timeoutMs }) => {
   const { response, stream } = await fetchResource(url, {
      ...init, timeoutMs, fetchImpl, maxBytes: Infinity,
      headers: { 'User-Agent': 'Mozilla/5.0', ...init.headers }
   })
   stream.destroy()
   const range = response.headers.get('content-range')?.match(/\/(\d+)\s*$/)?.[1]
   const bytes = parseInt(range || response.headers.get('content-length') || 0, 10)
   return Number.isFinite(bytes) && bytes > 0 ? bytes : 0
}

export const getFileSize = async (url, { fetchImpl, timeoutMs = 10000 } = {}) => {
   try {
      const bytes = await probe(url, { method: 'HEAD' }, { fetchImpl, timeoutMs })
      if (bytes) return { bytes, size: Func.formatSize(bytes) }
   } catch { /* fall through to the range probe */ }
   try {
      // Some servers refuse HEAD or omit content-length there; a one-byte
      // range request reveals the total via content-range/content-length.
      const bytes = await probe(url, { headers: { range: 'bytes=0-0' } }, { fetchImpl, timeoutMs })
      if (bytes) return { bytes, size: Func.formatSize(bytes) }
   } catch { /* unknown size below */ }
   return { bytes: 0, size: 'Unknown' }
}
