import { open, rm, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { byteLimit, fetchBuffer, fetchResource } from '../http.js'
import { reportError } from '../runtime.js'

const SITE = 'https://y2mate.gs/'
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

/*
 * Observed with Chromium DevTools Network on 2026-11-30, not inferred endpoints:
 * GET / -> decodeKey(reverse-base64), /js/1795694590/y2mate.js -> endpoint
 * GET eta.etacloud.org/api/v1/auth?api_key=...&_=... -> {err:0,geo:"1",key}
 * GET /api/v1/init?_=... + Authorization: Bearer <key> -> {error:"0",convertURL}
 * GET convertURL + v,f,_ -> {error:0,redirect:1,redirectURL}
 * GET redirectURL + fresh v,f,_ -> {error:0,title,progressURL,downloadURL}
 * The browser treats that second response as ready (cProgress is only UI delay).
 * Without redirect, it polls progressURL every 3s until progress >= 3.
 * Download appends v,f,r=y2mate.gs. JSj0mh4HE1Q returned audio/mpeg, HTTP 200.
 * API keys, bearer tokens and signed URLs are obtained afresh, never hardcoded.
 *
 * Usage: node lib/scrapers/y2mate.js https://youtu.be/JSj0mh4HE1Q /tmp/audio.mp3
 * Import: await y2mate(url, { outputPath, signal, onProgress(event) {} })
 * Omit outputPath to return the download URL. This module uses Node fetch via
 * the existing bounded HTTP helpers; Chromium is only needed for investigation.
 */
export async function y2mate(videoUrl, options = {}) {
   let input
   try { input = new URL(videoUrl) } catch { throw new TypeError('Provide a YouTube video URL.') }
   if (!['https:', 'http:'].includes(input.protocol) || !/^(?:(?:www|m|music)\.)?youtube\.com$|^youtu\.be$/.test(input.hostname)) {
      throw new TypeError('The URL must point to youtube.com or youtu.be.')
   }
   const videoId = input.hostname === 'youtu.be' ? input.pathname.slice(1).split('/')[0]
      : input.searchParams.get('v') || input.pathname.match(/^\/(?:embed|live|shorts)\/([^/]+)/)?.[1]
   if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId || '')) throw new TypeError('The URL must contain an 11-character video ID.')

   const { timeoutMs = 180_000, maxPolls = 40, pollIntervalMs = 3000, onProgress } = options
   if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new TypeError('timeoutMs must be a positive timer interval.')
   if (!Number.isSafeInteger(maxPolls) || maxPolls < 1) throw new TypeError('maxPolls must be a positive integer.')
   if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 0 || pollIntervalMs > 2_147_483_647) throw new TypeError('pollIntervalMs must be a nonnegative timer interval.')
   if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('onProgress must be a function.')
   if (options.maxDownloadBytes !== undefined && (!Number.isSafeInteger(options.maxDownloadBytes) || options.maxDownloadBytes <= 0)) throw new TypeError('maxDownloadBytes must be a positive integer.')
   const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
   const headers = { 'User-Agent': USER_AGENT, Origin: new URL(SITE).origin, Referer: SITE }
   const emit = async (stage, details = {}) => { await onProgress?.({ stage, ...details }) }
   const endpointUrl = value => {
      const url = new URL(value)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Provider returned an invalid HTTPS URL.')
      return url
   }
   const withParams = (value, params = {}) => {
      const url = endpointUrl(value)
      for (const [key, val] of Object.entries({ ...params, _: Date.now() })) url.searchParams.set(key, val)
      return url
   }
   async function request(stage, url, extraHeaders = {}, json = true) {
      await emit(stage)
      let resource
      try {
         resource = await fetchBuffer(url, { headers: { ...headers, ...extraHeaders }, signal, timeoutMs, maxBytes: 2 * 1024 * 1024 })
      } catch (cause) {
         throw Object.assign(new Error(`Y2Mate ${stage} request failed (${cause.code || cause.name}).`, { cause }), { code: cause.code || 'Y2MATE_REQUEST_FAILED', stage })
      }
      const text = resource.buffer.toString('utf8')
      if (!json) return text
      let data
      try { data = JSON.parse(text) } catch { throw new Error(`Y2Mate ${stage} returned invalid JSON.`) }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Y2Mate ${stage} returned an invalid response.`)
      const providerError = data.error ?? data.err ?? 0
      if (Number(providerError) !== 0) {
         throw Object.assign(new Error(`Y2Mate ${stage} returned provider error ${providerError}.`), { code: 'Y2MATE_PROVIDER_ERROR', stage, providerError })
      }
      return data
   }

   const html = await request('page', SITE, {}, false)
   const encodedKey = html.match(/decodeKey\(\s*['"]([^'"]+)['"]\s*\)/)?.[1]
   const scriptPath = html.match(/<script\b[^>]*src=['"]([^'"]*\/y2mate\.js)['"]/i)?.[1]
   if (!encodedKey || !scriptPath) throw new Error('Y2Mate page no longer exposes its API key or client script.')
   const apiKey = atob([...encodedKey].reverse().join(''))
   const scriptUrl = new URL(scriptPath, SITE)
   if (scriptUrl.origin !== new URL(SITE).origin) throw new Error('Unexpected Y2Mate client script origin.')
   const script = await request('client-script', scriptUrl, {}, false)
   const encodedEndpoint = script.match(/\bendpoint\s*=\s*atob\(\s*['"]([^'"]+)['"]\s*\)/)?.[1]
   if (!encodedEndpoint) throw new Error('Y2Mate client script no longer exposes its API hostname.')
   const endpoint = atob(encodedEndpoint)
   if (!/^[a-z0-9.-]+$/i.test(endpoint)) throw new Error('Invalid Y2Mate API hostname.')

   let converted
   let redirected = false
   let auth
   try {
      auth = await request('auth', withParams(`https://eta.${endpoint}/api/v1/auth`, { api_key: apiKey }))
   } catch (error) {
      // The site's authorization().onerror uses this worker, not TubeAPI.
      // HTTP/provider errors do not activate the browser's network-error fallback.
      if (error.stage !== 'auth' || !error.cause || /^HTTP_/.test(error.code) || signal.aborted) throw error
      const encodedWorker = script.match(/function internal\([\s\S]*?\.open\(['"]GET['"],atob\(['"]([^'"]+)['"]\)/)?.[1]
      if (!encodedWorker) throw error
      converted = await request('internal', withParams(atob(encodedWorker), { k: apiKey, v: videoId, f: 'mp3' }))
      if (!['download', 'progress'].includes(converted.status)) throw new Error('Y2Mate fallback returned an unknown status.')
      redirected = converted.status === 'download'
   }
   if (!converted) {
      if (typeof auth.key !== 'string' || !auth.key) throw new Error('Y2Mate authorization response has no bearer key.')
      const initialized = await request('init', withParams(`https://eta.${endpoint}/api/v1/init`), { Authorization: `Bearer ${auth.key}` })
      if (!initialized.convertURL) throw new Error('Y2Mate initialization response has no convertURL.')
      converted = await request('convert', withParams(initialized.convertURL, { v: videoId, f: 'mp3' }))
      if (Number(converted.redirect) === 1) {
         if (!converted.redirectURL) throw new Error('Y2Mate conversion response has no redirectURL.')
         converted = await request('convert-redirect', withParams(converted.redirectURL, { v: videoId, f: 'mp3' }))
         redirected = true
      }
   }

   let title = converted.title || null
   if (!redirected) {
      if (!converted.progressURL) throw new Error('Y2Mate conversion response has no progressURL.')
      let ready = false
      for (let attempt = 0; attempt < maxPolls; attempt++) {
         const progress = await request('progress', withParams(converted.progressURL))
         title = progress.title || title
         const value = Number(progress.progress)
         if (!Number.isFinite(value) || value < 0) throw new Error('Y2Mate returned invalid conversion progress.')
         await emit('conversion-progress', { progress: value, title })
         if (value >= 3) { ready = true; break }
         if (attempt + 1 < maxPolls) await delay(pollIntervalMs, undefined, { signal })
      }
      if (!ready) throw new Error(`Y2Mate conversion is still processing after ${maxPolls} checks.`)
   }
   if (!converted.downloadURL) throw new Error('Y2Mate conversion response has no downloadURL.')
   const downloadUrl = endpointUrl(converted.downloadURL)
   for (const [key, value] of Object.entries({ v: videoId, f: 'mp3', r: new URL(SITE).hostname })) downloadUrl.searchParams.set(key, value)
   const result = { videoId, title, format: 'mp3', downloadUrl: downloadUrl.href }

   if (options.outputPath) {
      await emit('download', { title })
      const resource = await fetchResource(downloadUrl, { headers, signal, timeoutMs, ...(options.maxDownloadBytes === undefined ? {} : { maxBytes: options.maxDownloadBytes }) })
      const contentType = resource.response.headers.get('content-type') || ''
      if (!/^(?:audio\/|application\/octet-stream)/i.test(contentType)) {
         resource.stream.destroy()
         throw new Error(`Y2Mate download returned ${contentType || 'an unknown content type'} instead of audio.`)
      }
      let file
      try {
         file = await open(options.outputPath, 'wx')
         await pipeline(resource.stream, byteLimit(resource.maxBytes), file.createWriteStream(), { signal: resource.signal })
      } catch (error) {
         resource.stream.destroy()
         if (file) {
            await file.close().catch(() => {})
            await rm(options.outputPath, { force: true })
         }
         throw error
      }
      result.file = { path: options.outputPath, contentType, bytes: (await stat(options.outputPath)).size }
   }
   await emit('completed', { title })
   return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
   y2mate(process.argv[2], { outputPath: process.argv[3] }).then(
      result => console.log(JSON.stringify(result, null, 2)),
      error => { reportError('y2mate', error); console.error(error.message); process.exitCode = 1 },
   )
}