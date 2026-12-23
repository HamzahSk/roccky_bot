const CONFIG = {
   AUTH: '20250901majwlqo',
   DOMAIN: 'api-ak.vidssave.com',
   BASE_URL: 'https://api.vidssave.com/api/contentsite_api/media',
   SSE_URL: 'https://api.vidssave.com/sse/contentsite_api/media/download_query',
   SITE_URL: 'https://mm.vidssave.com',
   DEFAULT_TIMEOUT: 30000,
   SSE_TIMEOUT: 45000
}

const QUALITY_ORDER = ['2160P', '1440P', '1080P', '720P', '480P', '360P', '240P', '144P', '320KBPS', '256KBPS', '192KBPS', '160KBPS', '128KBPS', '96KBPS', '64KBPS', '48KBPS', 'LOW']
const DEFAULT_HEADERS = {
   'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
   Accept: 'application/json, text/event-stream;q=0.9, */*;q=0.8',
   Origin: CONFIG.SITE_URL,
   Referer: `${CONFIG.SITE_URL}/`,
   'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8'
}

const youtubeHosts = new Set([
   'youtu.be',
   'youtube.com',
   'www.youtube.com',
   'm.youtube.com',
   'music.youtube.com'
])

const timeoutSignal = timeout => AbortSignal.timeout(timeout)

const validateYoutubeUrl = value => {
   let url
   try { url = new URL(value) }
   catch { throw new TypeError('Masukkan URL video YouTube yang valid.') }
   if (!['http:', 'https:'].includes(url.protocol) || !youtubeHosts.has(url.hostname.toLowerCase()))
      throw new TypeError('URL harus berasal dari YouTube atau youtu.be.')
   if (url.hostname.toLowerCase() === 'youtu.be' && !url.pathname.slice(1))
      throw new TypeError('ID video YouTube tidak ditemukan di URL.')
   return url.href
}

const normalizedQuality = (value, type = null) => {
   const normalized = String(value || '').trim().toUpperCase().replace(/[\s_-]/g, '')
   if (type === 'video') {
      if (normalized === '4K' || normalized === '2160') return '2160P'
      if (/^\d{3,4}$/.test(normalized)) return `${normalized}P`
   }
   if (type === 'audio' && /^\d{2,4}$/.test(normalized)) return `${normalized}KBPS`
   return normalized
}

const resourceType = resource => {
   const description = [resource?.type, resource?.format, resource?.quality, resource?.mime_type]
      .filter(Boolean).join(' ').toLowerCase()
   if (/audio|mp3|m4a|aac|opus|flac|wav|kbps/.test(description)) return 'audio'
   if (/video|mp4|webm|mkv|\d{3,4}\s*p/.test(description)) return 'video'
   return resource?.quality ? 'video' : null
}

const qualityScore = (resource, type) => {
   const quality = normalizedQuality(resource?.quality)
   const number = Number(quality.match(/\d+/)?.[0] || 0)
   if (number) return number
   const rank = QUALITY_ORDER.indexOf(quality)
   return rank < 0 ? -1 : QUALITY_ORDER.length - rank
}

const sortResources = (resources, type) => [...resources].sort((a, b) =>
   qualityScore(b, type) - qualityScore(a, type)
)

const ensureResponseOk = (response, action) => {
   if (!response?.ok)
      throw new Error(`Gagal ${action}: HTTP ${response?.status ?? 'tidak diketahui'}.`)
}

const readJsonResponse = async (response, action) => {
   ensureResponseOk(response, action)
   try { return await response.json() }
   catch { throw new Error(`Respons ${action} dari VidSave bukan JSON yang valid.`) }
}

/** Parse YouTube media and return every video/audio quality VidSave provides. */
export async function parseVidSave(url, { fetchImpl = globalThis.fetch, timeoutMs = CONFIG.DEFAULT_TIMEOUT } = {}) {
   const link = validateYoutubeUrl(url)
   const params = new URLSearchParams({
      auth: CONFIG.AUTH,
      domain: CONFIG.DOMAIN,
      origin: 'source',
      link
   })
   const response = await fetchImpl(`${CONFIG.BASE_URL}/parse`, {
      method: 'POST',
      headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: timeoutSignal(timeoutMs)
   })
   const parsed = await readJsonResponse(response, 'membaca video')
   const data = parsed?.data
   if (parsed?.success === false || !Array.isArray(data?.resources) || !data.resources.length)
      throw new Error(parsed?.message || 'VidSave tidak menemukan format yang bisa diunduh untuk video ini.')

   const resources = data.resources.filter(item =>
      item && typeof item.resource_content === 'string' && item.resource_content.length > 0
   )
   const video = sortResources(resources.filter(item => resourceType(item) === 'video'), 'video')
   const audio = sortResources(resources.filter(item => resourceType(item) === 'audio'), 'audio')
   return {
      metadata: {
         id: data.id || null,
         title: data.title || 'YouTube video',
         thumbnail: data.thumbnail || null,
         duration: Number(data.duration) || 0
      },
      resources: { video, audio },
      available_qualities: {
         video: video.map(item => item.quality).filter(Boolean),
         audio: audio.map(item => item.quality).filter(Boolean)
      }
   }
}

const selectResource = (resources, quality, type) => {
   if (!resources.length) return null
   if (!quality || normalizedQuality(quality) === 'AUTO' || normalizedQuality(quality) === 'HIGHEST')
      return resources[0]
   const requested = normalizedQuality(quality, type)
   return resources.find(item => normalizedQuality(item.quality, type) === requested) || null
}

const requestDownload = async (resourceUrl, { fetchImpl, timeoutMs }) => {
   const body = new URLSearchParams({
      auth: CONFIG.AUTH,
      domain: CONFIG.DOMAIN,
      request: resourceUrl,
      no_encrypt: '1'
   })
   const response = await fetchImpl(`${CONFIG.BASE_URL}/download`, {
      method: 'POST',
      headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: timeoutSignal(timeoutMs)
   })
   return readJsonResponse(response, 'meminta tautan unduhan')
}

const getDownloadUrlViaSSE = async (taskId, { fetchImpl, timeoutMs }) => {
   const params = new URLSearchParams({
      auth: CONFIG.AUTH,
      domain: CONFIG.DOMAIN,
      task_id: taskId,
      download_domain: 'vidssave.com',
      origin: 'content_site'
   })
   const response = await fetchImpl(`${CONFIG.SSE_URL}?${params}`, {
      method: 'GET',
      headers: { ...DEFAULT_HEADERS, Accept: 'text/event-stream', 'Cache-Control': 'no-cache' },
      signal: timeoutSignal(timeoutMs)
   })
   if (!response.ok) return null

   const text = await response.text()
   for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      try {
         const data = JSON.parse(line.slice(5).trim())
         if (data?.download_link) return data.download_link
      } catch { /* Keep reading SSE events until a download link arrives. */ }
   }
   return null
}

/** Select and request an exact audio/video quality from already parsed media. */
export async function downloadVidSave(parsed, options = {}) {
   if (typeof options === 'string') options = { quality: options }
   const {
      type = 'video',
      quality = 'auto',
      fetchImpl = globalThis.fetch,
      timeoutMs = CONFIG.DEFAULT_TIMEOUT,
      sseTimeoutMs = CONFIG.SSE_TIMEOUT
   } = options
   if (!['video', 'audio'].includes(type)) throw new TypeError('Tipe media harus video atau audio.')
   if (!parsed?.resources || !parsed?.available_qualities)
      throw new TypeError('Data VidSave belum diparsing.')

   const available = parsed.resources[type]
   const selected = selectResource(available, quality, type)
   if (!selected) {
      const choices = parsed.available_qualities[type]
      throw new Error(choices.length
         ? `Kualitas ${quality} tidak tersedia. Pilihan: ${choices.join(', ')}`
         : `VidSave tidak menyediakan format ${type} untuk video ini.`)
   }

   const requested = await requestDownload(selected.resource_content, { fetchImpl, timeoutMs })
   let taskId = requested?.data?.task_id || null
   let downloadUrl = requested?.data?.download_url || null
   if (taskId && !downloadUrl)
      downloadUrl = await getDownloadUrlViaSSE(taskId, { fetchImpl, timeoutMs: sseTimeoutMs })
   downloadUrl ||= selected.resource_content
   if (typeof downloadUrl !== 'string' || !/^https?:\/\//i.test(downloadUrl))
      throw new Error('VidSave tidak mengembalikan tautan unduhan yang valid.')

   return {
      status: 200,
      success: true,
      message: 'Berhasil menyiapkan unduhan VidSave.',
      data: {
         metadata: parsed.metadata,
         selected_resource: {
            quality: selected.quality || 'unknown',
            format: selected.format || null,
            type,
            size: Number(selected.size) || 0
         },
         download: { task_id: taskId, download_url: downloadUrl },
         available_qualities: parsed.available_qualities[type]
      }
   }
}

/** Parse a URL and immediately request one selected resource. */
export async function vidSave(url, options = {}) {
   if (typeof options === 'string') options = { quality: options }
   const fetchImpl = options.fetchImpl || globalThis.fetch
   const timeoutMs = options.timeoutMs ?? CONFIG.DEFAULT_TIMEOUT
   const parsed = await parseVidSave(url, { fetchImpl, timeoutMs })
   return downloadVidSave(parsed, { ...options, fetchImpl, timeoutMs })
}

export default { parseVidSave, downloadVidSave, vidSave }
