import { fetchResource, downloadLimit } from '../http.js'

/*
 * Observed with Chromium/CDP on 2026-11-30 (not guessed endpoints):
 * GET /en/ embeds playlistRequestSignature (rotating wire names + session token).
 * GET /api/get_signature.php?<wire token>&<wire action>&<base64url context>
 *   -> { success: true, token, exp }; apply the two wire-defined headers.
 * GET /api/get_playlist.php?id=<id>&type=track&lang=en -> { tracks, playlist_info }.
 * Sign download_track, then POST /api/download_track.php with the body below.
 *   -> { status: true, download_url, filename, relay } (or binary audio).
 * GET download_url without site cookies; POST { relay } is the site's fallback.
 *
 * Live test: 3CBxVM0zGj41BQtE6m7gwb = Membasuh / Hindia, Rara Sekar.
 * Chromium metadata/signing/download returned 200. Node fetch of the returned
 * s2-dl.musicsaver.net MP3 returned 200 audio/mpeg, 15052137 bytes, ID3 header.
 * IMPORTANT: Node fetch of /en/ and get_request_token.php returned Cloudflare
 * 403, even with Chromium cookies/UA. Full Node-only resolution is NOT verified.
 * No captured cookies, signatures, IP addresses or expiring URLs are hardcoded.
 * html/cookie/userAgent options allow testing a fresh, matching browser session;
 * they do not solve Cloudflare or guarantee that its clearance transfers to Node.
 *
 * Usage:
 * const { track, buffer, filename } = await spotisaver(spotifyTrackUrl)
 * download:false returns metadata + downloadUrl instead of fetching the audio.
 * To inspect a failure, catch error and read code, stage, status, response.
 */
const ORIGIN = 'https://spotisaver.net'
const PAGE = `${ORIGIN}/en/`
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

function failure(message, details = {}) {
   return Object.assign(new Error(message), details)
}

export async function spotisaver(input, options = {}) {
   const url = new URL(input)
   const id = url.hostname === 'open.spotify.com'
      && url.protocol === 'https:'
      && url.pathname.match(/^\/(?:intl-[a-z-]+\/)?track\/([a-zA-Z0-9]{22})\/?$/)?.[1]
   if (!id) throw failure('Provide an HTTPS open.spotify.com track URL.', { code: 'INVALID_TRACK' })

   const { cookie = '', userAgent = USER_AGENT, timeoutMs = 120000, signal, fetchImpl = globalThis.fetch } = options
   const deadline = AbortSignal.timeout(timeoutMs)
   const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
   const cookies = new Map(cookie.split(';').map(part => part.trim()).filter(Boolean).map(part => {
      const index = part.indexOf('=')
      return [part.slice(0, index), part.slice(index + 1)]
   }))

   async function request(target, stage, init = {}, audio = false) {
      const address = new URL(target, ORIGIN)
      const sameOrigin = address.origin === ORIGIN
      const headers = new Headers(init.headers)
      headers.set('user-agent', userAgent)
      if (sameOrigin) {
         headers.set('referer', PAGE)
         if (init.method === 'POST') headers.set('origin', ORIGIN)
         if (cookies.size) headers.set('cookie', [...cookies].map(([key, value]) => `${key}=${value}`).join('; '))
      }
      // Bounded transport: public URL + validated redirect hops. Site
      // requests (cookies, signature headers) must stay on the site origin
      // across redirects; the provider audio URL may redirect between public
      // CDN hosts, and the transport strips cookie/authorization headers
      // when the origin changes. Session cookies are collected per hop,
      // like fdown.js, because only the final response is returned.
      let resource
      try {
         resource = await fetchResource(address, {
            ...init, headers, signal: requestSignal, timeoutMs, readErrorBody: true,
            maxBytes: audio ? downloadLimit() : 2 * 1024 * 1024,
            validateRedirect: target => {
               if (sameOrigin && target.origin !== ORIGIN) throw failure('Spotisaver mengalihkan permintaan ke host yang tidak diizinkan.', { stage })
            },
            fetchImpl: async (...args) => {
               const hop = await fetchImpl(...args)
               if (new URL(args[0]).origin === ORIGIN) {
                  for (const value of hop.headers.getSetCookie()) {
                     const pair = value.split(';', 1)[0]
                     const index = pair.indexOf('=')
                     if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1))
                  }
               }
               return hop
            }
         })
      } catch (error) {
         if (error && !error.stage) error.stage = stage
         throw error
      }
      const { response, stream } = resource
      const chunks = []
      // HTML/JSON and error bodies stay small; only a successful audio
      // response may use the full download limit.
      const cap = audio && response.ok ? downloadLimit() : 2 * 1024 * 1024
      let size = 0
      try {
         for await (const chunk of stream) {
            size += chunk.length
            if (size > cap) throw failure('Download exceeds configured limit', { code: 'DOWNLOAD_LIMIT', stage })
            chunks.push(chunk)
         }
      } finally { stream.destroy() }
      if (!size && response.ok) throw failure('Empty response body.', { stage })
      const buffer = Buffer.concat(chunks, size)
      const contentType = response.headers.get('content-type') || ''
      const text = audio && response.ok && !contentType.includes('json') ? '' : buffer.toString('utf8')
      const challenge = response.headers.get('cf-mitigated') === 'challenge' || /<title>Just a moment/i.test(text)
      if (!response.ok || challenge) {
         throw failure(challenge ? 'Cloudflare blocks Node fetch; a browser session may not transfer.' : `Spotisaver HTTP ${response.status}.`, {
            code: challenge ? 'CLOUDFLARE_CHALLENGE' : `HTTP_${response.status}`,
            stage, status: response.status,
            response: challenge ? { title: 'Just a moment...', contentType } : text.slice(0, 1000)
         })
      }
      return { buffer, text, contentType }
   }

   async function json(target, stage, init) {
      const result = await request(target, stage, init)
      try { return JSON.parse(result.text) } catch {
         throw failure('Expected JSON from Spotisaver.', { code: 'INVALID_RESPONSE', stage })
      }
   }

   const html = options.html ?? (await request(PAGE, 'bootstrap')).text
   // Read data literals only; never execute scripts obtained from the provider.
   const block = html.match(/const playlistRequestSignature\s*=\s*\{([\s\S]*?)\};/)?.[1]
   const wire = block?.match(/wire:\s*(\{[^\n]+\})/)?.[1]
   const requestToken = block?.match(/requestToken:\s*("[^"\n]*")/)?.[1]
   if (!wire || !requestToken) throw failure('Signature configuration missing; site may have changed or returned a challenge.', { code: 'CONFIG_MISSING', stage: 'bootstrap' })
   const config = {
      wire: JSON.parse(wire), requestToken: JSON.parse(requestToken),
      endpoint: block.match(/\bendpoint:\s*['"]([^'"]+)['"]/)?.[1],
      tokenEndpoint: block.match(/\btokenEndpoint:\s*['"]([^'"]+)['"]/)?.[1]
   }
   const siteEndpoint = value => { try { return new URL(value, ORIGIN).origin === ORIGIN } catch { return false } }
   if (!config.endpoint || !config.tokenEndpoint || !siteEndpoint(config.endpoint) || !siteEndpoint(config.tokenEndpoint) || ['token_param', 'ctx_param', 'action_param', 'sig_header', 'exp_header'].some(key => !config.wire[key])) {
      throw failure('Incomplete signing configuration.', { code: 'CONFIG_MISSING', stage: 'bootstrap' })
   }
   if (/requiresVerification:\s*true/.test(html)) {
      throw failure('The site requires browser Turnstile verification.', { code: 'TURNSTILE_REQUIRED', stage: 'bootstrap' })
   }

   async function signature(action, context, retry = true) {
      const wire = config.wire
      if (!wire.actions?.[action]) throw failure('Signing action missing.', { stage: action })
      const params = new URLSearchParams({
         [wire.token_param]: config.requestToken,
         [wire.action_param]: wire.actions[action],
         [wire.ctx_param]: Buffer.from(JSON.stringify(context)).toString('base64url')
      })
      let result
      try {
         result = await json(`${config.endpoint}?${params}`, `sign:${action}`, { headers: { accept: 'application/json' } })
      } catch (error) {
         if (!retry || error.status !== 403 || !String(error.response).includes('signature_rejected')) throw error
         const refreshed = await json(config.tokenEndpoint, 'refresh-token')
         if (!refreshed.success || !refreshed.request_token) throw failure('Session token refresh failed.', { stage: 'refresh-token' })
         config.requestToken = refreshed.request_token
         return signature(action, context, false)
      }
      if (!result.success || !result.token || !result.exp) throw failure('Signature request rejected.', { stage: `sign:${action}`, response: result })
      return { [wire.sig_header]: String(result.token), [wire.exp_header]: String(result.exp) }
   }

   const context = { id, type: 'track', lang: 'en' }
   const playlist = await json(`/api/get_playlist.php?${new URLSearchParams(context)}`, 'metadata', {
      headers: { accept: 'application/json', ...await signature('get_playlist', context) }
   })
   const track = playlist.tracks?.find(item => item.id === id)
   if (playlist.error || !track) throw failure('Track metadata unavailable.', { stage: 'metadata', response: playlist })
   const downloadContext = { lang: 'en', id: String(track.id), name: track.name.trim(), duration_ms: String(Math.trunc(Number(track.duration_ms))) }
   const result = await request('/api/download_track.php', 'prepare-audio', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...await signature('download_track', downloadContext) },
      body: JSON.stringify({
         track, playlist_info: playlist.playlist_info, download_dir: 'downloads',
         filename_tag: 'SPOTISAVER', user_ip: html.match(/const user_ip\s*=\s*"([^"]*)"/)?.[1] || '',
         is_premium: false, lang: 'en', direct: true
      })
   }, true)
   const base = { track, playlistInfo: playlist.playlist_info, filename: `${track.artists.join(', ')} - ${track.name}.mp3` }
   function audioResult(audio, extra = {}) {
      if (!audio.buffer.length || !/^(?:audio\/|application\/octet-stream)/i.test(audio.contentType)) {
         throw failure('Response is not audio.', { code: 'INVALID_AUDIO', stage: 'audio' })
      }
      return { ...base, ...extra, buffer: audio.buffer, contentType: audio.contentType }
   }
   if (!result.contentType.includes('json')) return audioResult(result)
   const prepared = JSON.parse(result.text)
   if (!prepared.status || !prepared.download_url) throw failure('Audio preparation failed.', { stage: 'prepare-audio', response: prepared })
   base.filename = prepared.filename || base.filename
   if (options.download === false) return { ...base, downloadUrl: prepared.download_url }
   let audio
   try {
      audio = await request(prepared.download_url, 'audio', {}, true)
   } catch (error) {
      if (!prepared.relay || error.name === 'AbortError' || requestSignal.aborted || error.code === 'DOWNLOAD_LIMIT') throw error
      audio = await request('/api/download_track.php', 'relay', {
         method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ relay: prepared.relay })
      }, true)
   }
   return audioResult(audio, { downloadUrl: prepared.download_url })
}