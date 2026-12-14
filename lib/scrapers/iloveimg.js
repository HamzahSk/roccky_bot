import { fileTypeFromBuffer } from 'file-type'

import { downloadLimit, fetchBuffer } from '../http.js'

const TOOL_URL = 'https://www.iloveimg.com/upscale-image'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const MAX_PAGE_BYTES = 5 * 1024 * 1024
const MAX_API_RESPONSE_BYTES = 1024 * 1024

const readJson = (buffer, label) => {
   try { return JSON.parse(buffer.toString('utf8')) }
   catch { throw new Error(`Respons ${label} dari iLoveIMG tidak valid.`) }
}

/** Upscale one image through iLoveIMG's public web-tool workflow. */
export const upscaleImage = async (input, multiplier = 2) => {
   if (!Buffer.isBuffer(input) || input.length === 0)
      throw new TypeError('Input harus berupa gambar.')
   if (![2, 4].includes(Number(multiplier)))
      throw new RangeError('Skala gambar hanya mendukung 2x atau 4x.')

   const imageType = await fileTypeFromBuffer(input)
   if (!imageType?.mime.startsWith('image/'))
      throw new TypeError('File yang dikirim bukan gambar yang didukung.')

   const { buffer: pageBuffer } = await fetchBuffer(TOOL_URL, {
      timeoutMs: 15000,
      maxBytes: MAX_PAGE_BYTES,
      headers: { 'User-Agent': USER_AGENT }
   })
   const html = pageBuffer.toString('utf8')
   const configMatch = html.match(/var\s+ilovepdfConfig\s*=\s*(\{[\s\S]*?\});/)
   if (!configMatch)
      throw new Error('Token iLoveIMG tidak ditemukan.')

   let config
   try { config = JSON.parse(configMatch[1]) }
   catch { throw new Error('Konfigurasi iLoveIMG tidak valid.') }

   const taskMatch = html.match(/ilovepdfConfig\.taskId\s*=\s*['"]([^'"]+)['"]/)
   const taskId = taskMatch?.[1]
   if (!config.token || !taskId)
      throw new Error('Data tugas iLoveIMG tidak lengkap.')

   const server = Array.isArray(config.servers) && config.servers.length
      ? config.servers[Math.floor(Math.random() * config.servers.length)]
      : 'api1g'
   if (!/^[a-z0-9-]+$/i.test(server))
      throw new Error('Server iLoveIMG tidak valid.')

   const workerUrl = `https://${server}.iloveimg.com`
   const headers = {
      Authorization: `Bearer ${config.token}`,
      'User-Agent': USER_AGENT,
      Origin: 'https://www.iloveimg.com',
      Referer: 'https://www.iloveimg.com/'
   }

   const uploadForm = new FormData()
   uploadForm.append('task', taskId)
   uploadForm.append('file', new Blob([input], { type: imageType.mime }), `image.${imageType.ext}`)
   const { buffer: uploadBuffer } = await fetchBuffer(`${workerUrl}/v1/upload`, {
      method: 'POST',
      headers,
      body: uploadForm,
      timeoutMs: 30000,
      maxBytes: MAX_API_RESPONSE_BYTES
   })
   const upload = readJson(uploadBuffer, 'upload')
   if (!upload?.server_filename)
      throw new Error(upload?.error || 'iLoveIMG gagal menerima gambar.')

   const upscaleForm = new FormData()
   upscaleForm.append('task', taskId)
   upscaleForm.append('server_filename', upload.server_filename)
   upscaleForm.append('scale', String(Number(multiplier)))
   const { buffer: result, contentType } = await fetchBuffer(`${workerUrl}/v1/upscale`, {
      method: 'POST',
      headers,
      body: upscaleForm,
      timeoutMs: 90000,
      maxBytes: downloadLimit()
   })
   const resultType = await fileTypeFromBuffer(result)
   if (!resultType?.mime.startsWith('image/') || (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream'))
      throw new Error('iLoveIMG tidak mengembalikan file gambar yang valid.')

   return { buffer: result, mime: resultType.mime, scale: Number(multiplier) }
}

export default { upscaleImage }
