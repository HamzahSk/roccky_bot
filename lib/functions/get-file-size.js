
import { Func } from '#func'
import axios from 'axios'

export const getFileSize = async (url) => {
   try {
      const res = await axios.head(url, { timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } })
      const bytes = parseInt(res.headers['content-length'] || 0)
      return {
         bytes: bytes,
         size: Func.formatSize(bytes)
      }
   } catch {
      try {
         const res = await axios.get(url, { timeout: 10000, responseType: 'stream', headers: { 'User-Agent': 'Mozilla/5.0' } })
         const bytes = parseInt(res.headers['content-length'] || 0)
         res.data.destroy()
         return {
            bytes: bytes,
            size: Func.formatSize(bytes)
         }
      } catch {
         return { bytes: 0, size: 'Unknown' }
      }
   }
}