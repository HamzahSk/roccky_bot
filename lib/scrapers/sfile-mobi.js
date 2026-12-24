
import * as cheerio from 'cheerio'
import fs from 'fs'
import path from 'path'
import { Buffer } from 'node:buffer'
import crypto from 'crypto'
import FormData from 'form-data'
import { fetchBuffer, publicUrl } from '../http.js'
import { reportError } from '../runtime.js'

// HTML provider kecil; JSON upload lebih kecil lagi. Semua request lewat
// transport bounded (URL publik + redirect tervalidasi + cap + timeout).
const HTML_LIMIT = 2 * 1024 * 1024
const JSON_LIMIT = 1024 * 1024
const setCookiesOf = headers => headers.getSetCookie?.() || []
const cookiePairs = values => values.map(c => c.split(';')[0].trim()).filter(Boolean)
// Halaman download dan URL langkah berikutnya harus tetap di host sfile:
// cookie sesi tidak boleh dikirim ke host pilihan provider/pengguna lain.
const sfileUrl = (value, base) => {
  const url = publicUrl(base ? new URL(value, base) : value, { maxLength: 8192 })
  if (url.protocol !== 'https:' || !/(^|\.)sfile\.(co|mobi)$/.test(url.hostname)) throw new Error('URL Sfile tidak valid')
  return url
}

class SfileMobiClient {
  constructor({ fetchImpl } = {}) {
    // Base URL
    this.baseUrl = 'https://sfile.co'
    this.fetchImpl = fetchImpl
  }

  async _fetchText(url, { headers = {}, method, body, timeoutMs = 30000, maxBytes = HTML_LIMIT } = {}) {
    // Set-Cookie dikumpulkan per hop redirect, bukan hanya respons final.
    const setCookies = []
    const baseFetch = this.fetchImpl || globalThis.fetch
    const result = await fetchBuffer(url, {
      method, body, timeoutMs, maxBytes, readErrorBody: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', ...headers },
      fetchImpl: async (...args) => {
        const hop = await baseFetch(...args)
        setCookies.push(...setCookiesOf(hop.headers))
        return hop
      }
    })
    return { ...result, text: result.buffer.toString('utf8'), setCookies }
  }

  async _fetchJson(url, options = {}) {
    const result = await this._fetchText(url, { maxBytes: JSON_LIMIT, ...options })
    return { ...result, json: JSON.parse(result.text) }
  }

  async latest() {
    try {
      const url = this.baseUrl + '/latest'
      const res = await this._fetchText(url)

      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Request failed: ${res.status}`)
      }

      const html = res.text
      const $ = cheerio.load(html)

      const results = []

      // tiap item file
      $('.divide-y > .group').each((_, el) => {
        const anchor = $(el).find('a').first()

        const title = anchor.text().trim()
        const link = anchor.attr('href')

        const metaText = $(el)
          .find('p.text-xs')
          .text()
          .trim()

        // contoh: "18.01 MB • 26 Feb 2026"
        let size = null
        let date = null
        if (metaText.includes('•')) {
          const split = metaText.split('•').map(v => v.trim())
          size = split[0]
          date = split[1]
        }

        const icon = $(el)
          .find('img')
          .attr('src')

        if (title && link) {
          results.push({
            title,
            url: link,
            size,
            date,
            icon
          })
        }
      })

      return {
        status: true,
        total: results.length,
        results
      }

    } catch (err) {
      return {
        status: false,
        message: err.message || String(err)
      }
    }
  }

  async search(query, page = 1) {
    try {
      const url = this.baseUrl + `/search?q=${encodeURIComponent(query)}&page=${page}`
      const res = await this._fetchText(url)

      if (res.status < 200 || res.status >= 300) throw new Error(`Request failed: ${res.status}`)

      const html = res.text
      const $ = cheerio.load(html)

      /* ===== INFO HEADER ===== */
      const titleText = $('h1.text-2xl').text().trim()
      const subtitleText = $('p.text-sm').text().trim()

      const totalResults =
        titleText.match(/([\d.]+)\sresults/i)?.[1] || null

      const showing =
        subtitleText.match(/Showing\s(.+)/i)?.[1] || null

      /* ===== LIST FILE ===== */
      const results = []

      $('div.divide-y > div.group').each((_, el) => {
        const container = $(el)

        const name = container
          .find('a.search-result-link')
          .first()
          .text()
          .trim()

        const link = container
          .find('a.search-result-link')
          .first()
          .attr('href')

        const icon = container
          .find('img')
          .attr('src')

        const infoText = container
          .find('p.text-xs')
          .text()
          .trim()

        // contoh: "149.48 KB • 26 Feb 2026"
        const [size, date] = infoText.split(' • ').map(v => v?.trim())

        if (name && link) {
          results.push({
            name,
            url: link,
            size: size || null,
            upload_date: date || null,
            icon
          })
        }
      })

      return {
        query,
        total_results: totalResults,
        showing,
        page,
        count: results.length,
        results
      }

    } catch (err) {
      return {
        error: true,
        message: err.message
      }
    }
  }

  async download(url) {
    try {
      const res = await this._fetchText(sfileUrl(url))

      // headers.raw() adalah API node-fetch dan tidak ada di fetch bawaan
      // Node/Bun; getSetCookie() adalah cara standarnya.
      const cookies = cookiePairs(res.setCookies.filter(c => c.includes('path=/download/'))).join('; ')

      const html = res.text
      const $ = cheerio.load(html)

      // 🔥 filename dari img alt
      const filename =
        $('img[src*="/icon/smallicon/"]').attr('alt') || null

      // MIME
      const mime =
        $('span.text-sm.text-slate-600')
          .map((_, el) => $(el).text().trim())
          .get()
          .find(t =>
          /^[a-z]+\/[a-z0-9.+-]+$/i.test(t)
          ) || null
          
      // author & category (1 blok)
      const infoSpan = $('span.text-sm.text-slate-600')
        .has('a[href^="https://sfile.co/user/"]')

      const authorEl = infoSpan.find('a[href^="https://sfile.co/user/"]')
      const catEl = infoSpan.find('a[href^="https://sfile.co/category/"]')

      const author = authorEl.text().trim() || null
      const author_url = authorEl.attr('href') || null

      const category = catEl.text().trim() || null
      const category_url = catEl.attr('href') || null

      // upload date & download count
      const upload_date =
        $('span:contains("Uploaded:") span.font-semibold')
          .text()
          .trim() || null

      const download_count = parseInt(
        $('span:contains("Downloads:") span.font-semibold')
          .text()
          .trim() || 0
      )

      // 📄 description
      const description =
        $('div.text-center.text-sm\\/7 p.text-slate-600')
          .text()
          .trim() || null

      // download step 1
      const dwUrl = $('[data-dw-url]').attr('data-dw-url')
      if (!dwUrl) throw new Error('Download URL not found')

      const dwRes = await this._fetchText(sfileUrl(dwUrl, res.url), {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          ...(cookies ? { 'Cookie': cookies } : {})
        }
      })

      const dwHtml = dwRes.text
      const $$ = cheerio.load(dwHtml)

      const size =
        $$('.text-white\\/90').text().trim() || null

      const dlUrl = dwHtml
        .match(/adblockDetected\s*\?\s*"([^"]+)"/)?.[1]
        ?.replace(/\\\//g, '/')

      if (!dlUrl || publicUrl(dlUrl, { maxLength: 8192 }).protocol !== 'https:') throw new Error('Final download URL not found')

      return {
        success: true,
        results: {
          filename,
          mime_type: mime,
          author,
          author_url,
          category,
          category_url,
          upload_date,
          download_count,
          description,
          size,
          download_url: dlUrl
        }
      }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }

  // ============= UPLOAD FUNCTIONALITY =============
  
  async upload(filename, buffer, description = '') {
    try {
      if (!buffer) throw new Error('Buffer kosong')

      // Hitung hash file dengan MD5 TERLEBIH DAHULU
      const hash = crypto
        .createHash('md5')
        .update(buffer)
        .digest('hex')


      // Ambil cookie dengan session yang valid
      const cookieString = await this._getSessionCookies()
      
      // ENDPOINT upload
      const uploadUrl = 'https://sfile.co/upload/resume_v2.php'
      
      // 1. CHECK HASH - menggunakan URLSearchParams (bukan FormData)
      const checkPayload = new URLSearchParams({
        'intent': 'check-hash',
        'file_hash': hash,
        'file_name': filename || ''
      })

      const checkResponse = await this._fetchJson(uploadUrl, {
        method: 'POST',
        headers: {
          'Accept': '*/*',
          'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'Cookie': cookieString,
          'Origin': 'https://sfile.co',
          'Referer': 'https://sfile.co/user/v1/uploads',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: checkPayload
      })

      const checkResult = checkResponse.json

      if (checkResponse.status < 200 || checkResponse.status >= 300 || checkResult?.status !== 'success') {
        // Handle specific error cases
        if (checkResult?.reason === 'duplicate_hash') {
          return {
            status: 'error',
            message: 'File sudah ada di akun Anda',
            reason: 'duplicate_hash',
            file_short: checkResult.file_short
          }
        }
        if (checkResult?.reason === 'duplicate_name') {
          return {
            status: 'error',
            message: 'File dengan nama ini sudah ada',
            reason: 'duplicate_name',
            file_short: checkResult.file_short
          }
        }
        if (checkResult?.reason === 'daily_limit_reached') {
          return {
            status: 'error',
            message: 'Batas upload harian tercapai',
            reason: 'daily_limit_reached'
          }
        }
        throw new Error(checkResult?.message || 'Gagal check hash')
      }

      // Dapatkan normalized filename
      const normalizedFilename = checkResult.file_name || filename

      // 2. UPLOAD FILE - PAKAI FORMDATA UNTUK SEMUA PARAMETER
      const formData = new FormData()
      
      // Tambahkan file ke FormData
      formData.append('file', buffer, {
        filename: normalizedFilename,
        contentType: 'application/octet-stream'
      })

      // Tambahkan semua parameter Flow.js ke FormData
      formData.append('flowChunkNumber', '1')
      formData.append('flowChunkSize', buffer.length.toString())
      formData.append('flowCurrentChunkSize', buffer.length.toString())
      formData.append('flowTotalSize', buffer.length.toString())
      formData.append('flowIdentifier', `${buffer.length}-${hash}`)
      formData.append('flowFilename', normalizedFilename)
      formData.append('flowRelativePath', normalizedFilename)
      formData.append('flowTotalChunks', '1')
      formData.append('des', description || '') // Description
      formData.append('file_hash', hash) // HASH DI SINI - DALAM FORMDATA
      formData.append('desired_name', normalizedFilename)

      // Body form-data adalah stream sekali pakai: transport menolak
      // redirect yang harus mengirim ulang body itu (fail-closed), sama
      // seperti fetch bawaan tidak bisa memutar ulang stream yang habis.
      const uploadResponse = await this._fetchJson(uploadUrl, {
        method: 'POST',
        timeoutMs: 120000,
        headers: {
          'Accept': '*/*',
          'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
          'Cookie': cookieString,
          'Origin': 'https://sfile.co',
          'Referer': 'https://sfile.co/user/v1/uploads',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36',
          'X-Requested-With': 'XMLHttpRequest',
          ...formData.getHeaders() // Ini penting untuk boundary FormData
        },
        body: formData
      })

      const uploadResult = uploadResponse.json

      // Cek response
      if (uploadResult.share_url || uploadResult.file) {
        return {
          status: 'success',
          share_url: uploadResult.share_url,
          file: uploadResult.file,
          message: uploadResult.message || 'Upload berhasil'
        }
      }

      // Handle chunk response (untuk file besar nantinya)
      if (uploadResult.message === 'Chunk received.' || uploadResult.message === 'Chunk received') {
        return {
          status: 'success',
          message: 'Chunk received',
          chunk_received: true
        }
      }

      throw new Error(uploadResult?.message || 'Upload gagal')

    } catch (err) {
      reportError('Sfile upload', err)
      return {
        status: 'error',
        message: err.message || 'Upload failed',
        error: err.toString()
      }
    }
  }

  // Cookie sesi hanya dari respons segar sfile.co. Tidak ada cookie
  // hardcoded/fallback: bila sesi tidak didapat, gagal jujur (throw)
  // agar upload tidak mengklaim sukses dengan sesi karangan.
  async _getSessionCookies() {
    try {
      const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36'

      // 1. Request awal untuk ambil cookie segar
      const res1 = await this._fetchText('https://sfile.co', {
        headers: { 'User-Agent': UA }
      })
      if (res1.status < 200 || res1.status >= 300)
        throw new Error(`Sesi Sfile tidak didapat (HTTP ${res1.status})`)

      const fresh = new Map()
      const merge = pairs => {
        for (const pair of pairs) {
          const eq = pair.indexOf('=')
          if (eq > 0) fresh.set(pair.slice(0, eq), pair)
        }
      }
      merge(cookiePairs(res1.setCookies))
      if (!fresh.has('PHPSESSID'))
        throw new Error('Sesi Sfile tidak didapat (PHPSESSID kosong)')

      // 2. Request ke halaman upload dengan cookie segar; cookie baru
      // dari respons ini (mis. rotasi sesi) menimpa yang lama per nama.
      const res2 = await this._fetchText('https://sfile.co/user/v1/uploads', {
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'id-ID',
          Cookie: [...fresh.values()].join('; '),
          Origin: 'https://sfile.co',
          Referer: 'https://sfile.co/user/v1/',
          'User-Agent': UA
        }
      })
      if (res2.status < 200 || res2.status >= 300)
        throw new Error(`Sesi Sfile tidak didapat (HTTP ${res2.status})`)
      merge(cookiePairs(res2.setCookies))
      if (!fresh.get('PHPSESSID')?.split('=')[1])
        throw new Error('Sesi Sfile tidak didapat (PHPSESSID kosong)')

      return [...fresh.values()].join('; ')
    } catch (err) {
      reportError('Sfile session cookies', err)
      throw err
    }
  }

  // Fungsi untuk validasi ekstensi file
  isValidExtension(filename, allowedExtensions = this._getAllowedExtensions()) {
    const ext = filename.split('.').pop().toLowerCase()
    return allowedExtensions.includes(ext)
  }

  // Daftar ekstensi yang diizinkan
  _getAllowedExtensions() {
    return [
      'ktr', 'gif', 'jpg', 'png', 'bmp', 'jar', 'jad', 'apk', 'mid', 'jpeg',
      'gz', 'tar', 'txt', 'ttf', 'pdf', 'doc', 'docx', 'cab', 'bin', 'csv',
      'css', 'dll', 'dmg', 'dwg', 'psd', 'raw', 'svg', 'tiff', 'eps', 'ai',
      'indd', 'webp', 'ico', 'iso', 'js', 'ehi', 'ehil', 'midi', 'ktc', 'ktcu',
      'ktcf', 'acm', 'ovpn', 'epro', 'twk', 'vcf', 'swf', 'acl', 'xml', 'lua',
      'm3u', 'zip', 'otf', 'mcpack', 'mcworld', 'hc', 'tls', 'viz', 'json',
      'npv2', 'npv3', 'npv4', 'pnv4', 'tnl', 'garuda', 'hat', 'v2', 'nm',
      'bussidmod', 'ssh', 'sks', 'ssc', 'pptx', 'pb', 'ziv', 'srt', 'rar',
      'xlsx', 'rtf', 'xapk', 'apks', '7z', 'dark', 'epub'
    ]
  }
}

// Buat instance SfileMobi
const sfileMobiInstance = new SfileMobiClient()

// Ekspor instance sebagai Scrap.SfileMobi
export const SfileMobi = sfileMobiInstance
/*
// Untuk kompatibilitas dengan kode lama, ekspor juga fungsi upload langsung
export const sfileUpload = async (filename, buffer, description = '') => {
  return sfileMobiInstance.upload(filename, buffer, description)
}*/