// CapCut template search/detail/stalk, unduhan tanpa watermark template
// gratis, akun (register/login/cookie), workspace, dan cloud render dengan
// foto sendiri — dalam satu file.
//
// Diadaptasi dari gist/toolkit CapCut yang diberikan user (capcut.mjs +
// capcut.README.md: KEP search, SSR templateDetail, cc_web/feed free gate
// biz_vip_pay, passport web email OTP XOR-5, edit-api workspace/upload
// TOS/VOD/save draft/render_task). Adaptasi roccky_bot: semua HTTP lewat
// bounded transport lib/http.js (validasi URL publik + tiap redirect, cap
// ukuran, timeout), host dibatasi allowlist CapCut/ByteDance/TOS di bawah,
// error typed CapcutError berkode CAPCUT_* berbahasa Indonesia tanpa
// cookie/password/OTP/body mentah/signed URL, captcha fail-closed, dan
// fetchImpl/signal/timeoutMs injectable di semua options (test offline).
//
// Batasan jujur dari gist: unduhan origin tanpa watermark dan cloud render
// hanya untuk template gratis (biz_vip_pay persis 0/'0'); template Pro atau
// status tidak diketahui ditolak sebelum origin/upload disentuh. Render
// butuh sesi stack SG (login dari egress SG); sesi stack US menjawab
// ret 1015 di plane upload/save/render. Upload foto JPEG/PNG maks 2 MiB.
import { createHash, createHmac, randomUUID } from 'node:crypto'
import * as cheerio from 'cheerio'
import { downloadLimit, fetchBuffer, publicUrl } from '../http.js'
import { positiveInt } from '../runtime.js'

const PROVIDER = 'capcut'
const WEB = 'https://www.capcut.com'
const EDIT_API = 'https://edit-api-sg.capcut.com'
const EDIT_API_US = 'https://web-edit-us-ttp2.us.capcut.com'
const FEED_API = 'https://feed-api.capcutapi.com'
const PASSPORT_MOBILE = 'https://tt-passport16-normal-sg.capcutapi.com'
const PASSPORT_MOBILE_US = 'https://passport16-normal-us-ttp.capcutapi.us'
const WEB_APP_ID = 348188
const MOBILE_AID = 3006
const PASSPORT_WEB_QUERY = `aid=${WEB_APP_ID}&account_sdk_source=web&sdk_version=2.1.10-tiktok`
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const PAGE_HEADERS = {
   'user-agent': UA,
   accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9',
   'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-user': '?1', 'upgrade-insecure-requests': '1'
}
const MAX_PAGE_BYTES = 8 * 1024 * 1024
const MAX_JSON_BYTES = 4 * 1024 * 1024
// draft_parse_info (TotalDraft) template banyak slot bisa besar.
const MAX_EDIT_BYTES = 16 * 1024 * 1024
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_IMAGES = 40

// Host API/akun yang benar-benar dipakai gist.
const API_HOSTS = ['capcut.com', 'capcutapi.com', 'capcutapi.us']
// Host media/CDN + VOD/TOS ByteDance yang dikembalikan server gist
// (origin/cover/download signed URL, upload_domain, UploadHost).
// Daftar ini juga mencakup static_domain/dynamic_domain dari APK CapCut
// 20.4.0 (assets/sdk_domain_config.json) + allowlist upload/CDN (imagex,
// byteeffecttos, tiktokcdn-eu/us, capcutvod/capcutimg, ttwstatic, dll).
// Typo "cpacutapi.com" di config APK tidak dimasukkan.
const MEDIA_HOSTS = [...API_HOSTS,
   // CDN/media/static CapCut/ByteDance (static_domain APK 20.4.0: default+ttp)
   'capcutstatic.com', 'capcutstatic-us.com', 'capcutcdn.com', 'capcutcdn-us.com', 'capcutimg.com', 'capcutvod.com',
   'ibyteimg.com', 'byteimg.com', 'bytedance.com', 'bytecdn.com', 'byteapi.com', 'byteeffecttos-g.com',
   'tiktokcdn.com', 'tiktokcdn-eu.com', 'tiktokcdn-us.com', 'tiktokpangle.us', 'tiktokpangle-cdn-us.com',
   'ttwstatic.com', 'muscdn.com', 'ibytedtos.com', 'bytedtos.com', 'bytegecko-i18n.com', 'i18n-pglstatp.com',
   'retouch-pics.com', 'faceulv.com', 'faceueditorv.com', 'heytapimg.com', 'tiktok-row.net', 'capcuts.click',
   'hypicstatic-us.com', 'oecstatic.com',
   // VOD/TOS BytePlus yang dikembalikan prepare_upload_cloud/ApplyUploadInner
   // (upload_domain + UploadHost) — host persisnya berganti per region/sesi,
   // mis. vod-*.bytepluses.com, tos-*.bytepluses.com, *.ibytedtos.com,
   // tos-*-up.vodupload.com, tos-d-*-up.byteoversea.com (live 2026-12-26).
   // Keluarga upload ByteDance lain yang terdokumentasi di sistem upload
   // CapCut/Dreamina + BytePlus VOD: imagex-*.tosv.com (intl),
   // *.bytedanceapi.com (CN), vod.byteplusapi.com (ApplyUploadInfo).
   'bytepluses.com', 'volces.com', 'bytevcloudapi.com', 'vcloudapi.com', 'snssdk.com', 'vodupload.com', 'byteoversea.com',
   'tosv.com', 'bytedanceapi.com', 'byteplusapi.com',
   // dynamic_domain APK 20.4.0 (default+ttp): API/akun/CDN keluarga CapCut,
   // ByteDance, Hypic, Dreamina, Pangle, TikTok (tiktokv/isnssdk/sgsnssdk).
   'heycanner.com', 'faceu.mobi', 'ulikecam.mobi', 'capcutpro.com', 'capcutapks.com', 'capcutapp.net',
   'capcutapppc.com', 'capcuteditor.com', 'capcutforpc.co', 'capcutforpc.net', 'capcutforpc.com', 'capcut.org',
   'dreamina.com', 'capcut-app.com', 'capcutcommercepro.com', 'pangle.io', 'isnssdlk.com', 'tiktokv.com',
   'faceueditor.com', 'hypic.com', 'faceucam.com', 'byteintlapi.com', 'tiktokw.us', 'pipopay.com', 'isnssdk.com',
   'tiktok.com', 'pangle-b.io', 'byteintl.com', 'sgsnssdk.com', 'tiktokv.us', 'ugsdk.com', 'capcut.net',
   'byteoversea.net', 'capcut.us', 'capcut3rd-us.com', 'hypicapi-us.com', 'capcutapi-us.com', 'ocapi-us.com',
   'capcutw.us', 'pipopayment.us']
const COOKIE_DOMAINS = [...API_HOSTS, 'bytedance.com']

export class CapcutError extends Error {
   constructor(code, message, extra = {}) {
      super(message)
      this.name = 'CapcutError'
      this.code = code
      this.provider = PROVIDER
      if (extra.status != null) this.status = extra.status
      if (extra.errorCode != null) this.errorCode = extra.errorCode
      if (extra.ret != null) this.ret = extra.ret
      if (extra.taskId != null) this.taskId = extra.taskId
      if (extra.fileId != null) this.fileId = extra.fileId
   }
}
const fail = (code, message, extra) => { throw new CapcutError(code, message, extra) }
const premiumFail = () => fail('CAPCUT_PREMIUM_TEMPLATE',
   'Template ini Pro/premium atau status gratisnya tidak dapat dipastikan, jadi unduhan/render tanpa watermark tidak tersedia untuk template ini. Pilih template gratis lain.')
const text = (value, max = 250) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || null : null
const num = value => value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : null
const posNum = value => { const parsed = num(value); return parsed > 0 ? parsed : null }
const clamp = (value, fallback, min, max) => Math.min(max, Math.max(min, Math.trunc(Number(value)) || fallback))
const hostAllowed = (url, hosts) => url.protocol === 'https:' && !url.port &&
   hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
const mediaUrl = value => {
   try { const url = publicUrl(value, { maxLength: 8192 }); return hostAllowed(url, MEDIA_HOSTS) ? url.href : null } catch { return null }
}
// ID besar CapCut (>2^53) dikutip sebelum JSON.parse agar tidak kehilangan presisi.
const parseBigIds = raw => JSON.parse(raw.replace(/"(id|uid|web_uid|template_id|music_id|vid|pageID|pageId|package_id|task_id|asset_id|entry_id|file_id)":(\d{15,})/g, '"$1":"$2"'))

// Satu-satunya jalur HTTP file ini: bounded transport + allowlist host untuk
// URL awal dan tiap redirect. Error tidak pernah membawa body/URL bertanda
// tangan/kredensial.
const requestRaw = async (address, { options = {}, method = 'GET', headers = {}, body, maxBytes = MAX_JSON_BYTES, hosts = API_HOSTS } = {}) => {
   let url
   try { url = publicUrl(address, { maxLength: 8192 }) } catch { fail('CAPCUT_INVALID_INPUT', 'URL CapCut tidak valid.') }
   if (!hostAllowed(url, hosts)) fail('CAPCUT_INVALID_INPUT', `Host tujuan ${url.hostname} tidak termasuk allowlist CapCut/ByteDance.`)
   let result
   try {
      result = await fetchBuffer(url.href, {
         method, body, headers: { 'user-agent': UA, ...headers },
         timeoutMs: positiveInt(options.timeoutMs, 30000, 120000), maxBytes, maxRedirects: 6,
         signal: options.signal, fetchImpl: options.fetchImpl, readErrorBody: true,
         validateRedirect: target => {
            if (!hostAllowed(target, hosts)) fail('CAPCUT_API_ERROR', 'CapCut mengalihkan permintaan ke host yang tidak diizinkan.')
            return target.href
         }
      })
   } catch (cause) {
      if (cause instanceof CapcutError) throw cause
      if (options.signal?.aborted) fail('CAPCUT_ABORTED', 'Permintaan CapCut dibatalkan.')
      if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError') fail('CAPCUT_TIMEOUT', 'CapCut tidak merespons tepat waktu.')
      if (cause?.code === 'DOWNLOAD_LIMIT') fail('CAPCUT_TOO_LARGE', 'Respons CapCut melebihi batas ukuran yang diizinkan.')
      if (cause?.code === 'HTTP_REDIRECT') fail('CAPCUT_API_ERROR', 'CapCut mengalihkan permintaan terlalu sering atau ke tujuan tidak valid.')
      fail('CAPCUT_NETWORK', 'CapCut tidak dapat dihubungi dari server ini. Coba lagi sebentar.')
   }
   if (result.status === 429) fail('CAPCUT_RATE_LIMITED', 'CapCut membatasi permintaan dari server ini (429). Tunggu sebentar lalu coba lagi.', { status: 429 })
   return result
}
const requestJson = async (address, config = {}) => {
   const result = await requestRaw(address, { ...config, headers: { accept: 'application/json', ...(config.body != null && typeof config.body === 'string' ? { 'content-type': 'application/json' } : {}), ...config.headers } })
   let data
   try { data = parseBigIds(result.buffer.toString('utf8')) } catch { fail('CAPCUT_PARSE_ERROR', 'Respons CapCut bukan JSON yang valid.', { status: result.status }) }
   if (!result.status || result.status >= 400) {
      if ([401, 403].includes(result.status)) fail('CAPCUT_BLOCKED', `CapCut menolak permintaan dari server ini (${result.status}).`, { status: result.status })
      fail('CAPCUT_API_ERROR', `CapCut menjawab HTTP ${result.status}.`, { status: result.status })
   }
   return { data, status: result.status, headers: result.headers, url: result.url }
}
const postJson = async (address, body, { options = {}, headers = {}, maxBytes } = {}) =>
   (await requestJson(address, { options, method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers, maxBytes })).data
const getPage = async (address, options = {}) => {
   const result = await requestRaw(address, { options, headers: PAGE_HEADERS, maxBytes: MAX_PAGE_BYTES })
   return { url: result.url, status: result.status, body: result.buffer.toString('utf8'), headers: result.headers }
}
const routerData = html => {
   try { return JSON.parse(cheerio.load(html)('#__MODERN_ROUTER_DATA__').text()) } catch { return null }
}
const findKey = (value, key) => {
   if (!value || typeof value !== 'object') return undefined
   if (value[key] != null) return value[key]
   for (const item of Object.values(value)) { const found = findKey(item, key); if (found !== undefined) return found }
   return undefined
}
const sleep = (ms, signal) => new Promise((resolve, reject) => {
   if (signal?.aborted) return reject(new CapcutError('CAPCUT_ABORTED', 'Permintaan CapCut dibatalkan.'))
   const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
   const onAbort = () => { clearTimeout(timer); reject(new CapcutError('CAPCUT_ABORTED', 'Permintaan CapCut dibatalkan.')) }
   signal?.addEventListener?.('abort', onAbort, { once: true })
})

// --- Template id / URL ---------------------------------------------------
const requireTemplateId = value => {
   const id = String(value ?? '').trim()
   if (!/^\d{10,25}$/.test(id)) fail('CAPCUT_INVALID_INPUT', 'ID template CapCut harus berupa angka.')
   return id
}
const idFromUrl = url => url.pathname.match(/template-detail\/(?:[^/]+\/)?(\d{10,25})/)?.[1] ||
   url.searchParams.get('template_id')?.match(/^\d{10,25}$/)?.[0] || null
const resolveTemplateId = async (input, options = {}) => {
   const value = String(input ?? '').trim()
   if (/^\d{10,25}$/.test(value)) return value
   let url
   try { url = publicUrl(value) } catch { fail('CAPCUT_INVALID_INPUT', 'Gunakan ID template atau URL CapCut yang valid.') }
   url.protocol = 'https:'
   if (!hostAllowed(url, ['capcut.com'])) fail('CAPCUT_INVALID_INPUT', 'Gunakan ID template atau URL CapCut yang valid.')
   const direct = idFromUrl(url)
   if (direct) return direct
   if (/^\/(tv2|t)\//.test(url.pathname)) {
      const page = await getPage(url.href, options)
      let resolved = null
      try { resolved = idFromUrl(new URL(page.url)) } catch { /* di bawah */ }
      if (!resolved) {
         const detail = findKey(routerData(page.body) || {}, 'templateDetail')
         if (detail?.templateId) resolved = String(detail.templateId)
      }
      if (resolved && /^\d{10,25}$/.test(resolved)) return resolved
      fail('CAPCUT_NOT_FOUND', 'Tautan bagikan CapCut tidak mengarah ke template yang ditemukan.')
   }
   fail('CAPCUT_INVALID_INPUT', 'URL CapCut harus mengarah ke sebuah template.')
}

// biz_vip_pay persis 0/'0' = gratis; nilai lain = Pro; tidak ada = tidak
// diketahui (null) dan semua gate memperlakukannya fail-closed.
const freeFlag = item => {
   const value = item?.biz_vip_pay ?? item?.bizVipPay
   if (value === 0 || value === '0') return true
   if (value != null && value !== '') return false
   return null
}
const freePremium = item => { const free = freeFlag(item); return { free, premium: free == null ? null : !free } }

// --- capcut() lama: preview template dari halaman publik -----------------
// => { id, title, uploader, duration, thumbnail, downloadUrl, source }
// Kontrak legacy dipertahankan persis untuk auto-download/.capcut <url>:
// kode error DOWNLOADER_* seperti scraper lama, bukan CAPCUT_*.
const legacyFail = (code, message, extra) => fail(code, message, extra)
export const capcut = async (input, options = {}) => {
   const value = String(input ?? '').trim()
   let address
   if (/^\d{10,25}$/.test(value)) address = `${WEB}/template-detail/${value}`
   else {
      let url
      try { url = publicUrl(value) } catch { legacyFail('DOWNLOADER_BAD_URL', 'Gunakan URL CapCut yang valid.') }
      url.protocol = 'https:'
      if (!hostAllowed(url, ['capcut.com'])) legacyFail('DOWNLOADER_BAD_URL', 'Gunakan URL CapCut yang valid.')
      address = url.href
   }
   let page
   try { page = await getPage(address, options) } catch (cause) {
      if (cause?.code === 'CAPCUT_TIMEOUT') legacyFail('DOWNLOADER_TIMEOUT', 'CapCut tidak merespons tepat waktu.')
      if (['CAPCUT_BLOCKED', 'CAPCUT_RATE_LIMITED'].includes(cause?.code))
         legacyFail('DOWNLOADER_BLOCKED', cause.message, { status: cause.status })
      legacyFail('DOWNLOADER_UNAVAILABLE', 'CapCut tidak dapat dihubungi.')
   }
   const template = findKey(routerData(page.body) || {}, 'templateDetail')
   const downloadUrl = template?.templateId && mediaUrl(template.videoUrl)
   if (!downloadUrl) {
      if ([403, 429].includes(page.status)) legacyFail('DOWNLOADER_BLOCKED', `CapCut menolak permintaan dari server ini (${page.status}).`, { status: page.status })
      legacyFail('DOWNLOADER_UNAVAILABLE', 'Template CapCut tidak ditemukan atau tidak publik.', { status: page.status })
   }
   return {
      id: String(template.templateId), title: text(template.title) || text(template.desc),
      uploader: text(template.author?.name, 160),
      duration: posNum(template.templateDuration) ? template.templateDuration / 1000 : null,
      thumbnail: mediaUrl(template.coverUrl), downloadUrl, source: PROVIDER
   }
}

// --- Search (KEP) ---------------------------------------------------------
const kepPost = async (path, body, options) => {
   const data = await postJson(`${WEB}${path}?app_id=${WEB_APP_ID}`, body, { options })
   if (data?.status !== undefined && Number(data.status) !== 1000) fail('CAPCUT_API_ERROR', 'CapCut menolak permintaan pencarian template.')
   return data?.data || {}
}
const searchItem = item => {
   const structured = item?.structuredData || item?.structured_data || {}
   const creator = structured.creator || {}
   const id = String(item?.templateId || item?.template_id || item?.id || '')
   if (!/^\d{10,25}$/.test(id)) return null
   return {
      id, title: text(item.title) || text(item.titleDesc || item.desc),
      creator: text(creator.name || item.author?.name, 160),
      creatorId: text(String(creator.id || item.author?.web_uid || item.author?.uid || item.author?.id || ''), 64),
      cover: mediaUrl(item.coverUrl || item.cover_url),
      durationMs: posNum(item.templateDuration ?? item.template_duration ?? item.duration),
      width: posNum(item.coverWidth ?? item.cover_width ?? item.videoWidth),
      height: posNum(item.coverHeight ?? item.cover_height ?? item.videoHeight),
      uses: num(item.useCount ?? item.use_count ?? item.usageAmount ?? item.usage_amount),
      likes: num(item.likeCount ?? item.like_count ?? item.likeAmount),
      ...freePremium(item)
   }
}
// => { results: [{id,title,creator,creatorId,cover,durationMs,width,height,uses,likes,free,premium}], nextCursor, pageId }
export const capcutSearch = async (query, options = {}) => {
   const keyword = text(query, 120)
   if (!keyword) fail('CAPCUT_INVALID_INPUT', 'Kata kunci pencarian CapCut wajib diisi.')
   const regionCode = text(options.regionCode, 8) || 'ID'
   const language = text(options.language, 8) || 'id'
   let pageId = text(options.pageId, 64)
   if (!pageId) {
      const seed = await kepPost('/kep/api/getSimilarTemplates', { keyword, tabs: ['video'], size: 1, regionCode, language }, options)
      const seedId = seed.videoTemplateList?.videoTemplates?.[0]?.templateId
      if (seedId) {
         const related = await kepPost('/kep/api/getTemplateRelatedKep', { templateId: String(seedId) }, options)
         pageId = text(String(related.pageInfoList?.[0]?.pageID || related.pageInfoList?.[0]?.pageId || ''), 64)
      }
   }
   if (!pageId) fail('CAPCUT_NOT_FOUND', 'Tidak ada template CapCut yang cocok dengan kata kunci itu.')
   const data = await kepPost('/kep/api/getKepTemplateList', {
      appID: WEB_APP_ID, pageID: pageId, regionCode, language, locale: text(options.locale, 16) || 'id-ID',
      keyword, reqSource: 1, selectedConditions: [], cursor: String(options.cursor ?? '0'),
      normalizedKeyword: keyword.toLowerCase().replace(/[^a-z0-9]+/g, '-')
   }, options)
   const limit = clamp(options.limit, 24, 1, 24)
   const results = (Array.isArray(data.videoTemplates) ? data.videoTemplates : []).map(searchItem).filter(Boolean).slice(0, limit)
   return { results, nextCursor: data.nextCursor != null && data.hasMore !== false ? String(data.nextCursor) : null, pageId }
}

// --- Signed edit/feed plane ----------------------------------------------
const webSignHeaders = path => {
   const deviceTime = Math.floor(Date.now() / 1000)
   const sign = createHash('md5').update(`9e2c|${path.slice(-7)}|7|5.8.0|${deviceTime}||11ac`).digest('hex')
   return { loc: 'sg', lan: 'en', pf: '7', appvr: '5.8.0', tdid: '', 'sign-ver': '1', 'app-sdk-version': '48.0.0', 'device-time': String(deviceTime), sign }
}
const signedEnvelope = async (host, path, body, { options = {}, headers = {} } = {}) =>
   postJson(`${host}${path}`, body, { options, headers: { ...webSignHeaders(path), ...headers }, maxBytes: MAX_EDIT_BYTES })
const signedData = async (host, path, body, config = {}) => {
   const envelope = await signedEnvelope(host, path, body, config)
   if (String(envelope?.ret) !== '0') {
      fail('CAPCUT_API_ERROR', 'CapCut menolak permintaan ini. Sesi mungkin kedaluwarsa atau berasal dari region lain; coba login ulang.',
         { ret: String(envelope?.ret ?? '') || null })
   }
   return envelope.data || {}
}
const editPost = (path, body, options) => signedData(EDIT_API, path, body, { options })
const feedPost = (path, body, options) => signedData(FEED_API, path, body, { options })

// Item cc_web (biz_vip_pay + draft_parse_info). SG dulu, US sebagai fallback
// baca seperti gist; null bila template tidak ada di kedua plane.
const ccWebTemplate = async (id, options = {}, { sessionHeaders = null, sgOnly = false } = {}) => {
   const hosts = sgOnly ? [EDIT_API] : [EDIT_API, EDIT_API_US]
   let lastError = null
   for (const host of hosts) {
      try {
         const data = await signedData(host, '/lv/v1/cc_web/replicate/multi_get_templates',
            { biz_id: null, id: [id], enter_from: 'template_editor', sdk_version: '180.0.0', cc_web_version: 1 },
            { options, headers: sessionHeaders || {} })
         const item = (data.templates || []).find(entry => String(entry?.id) === id)
         if (item) return item
      } catch (cause) {
         if (options.signal?.aborted) throw cause
         lastError = cause
      }
   }
   if (lastError && !sgOnly) return null
   if (lastError) throw lastError
   return null
}
const assertFreeItem = item => { if (freeFlag(item) !== true) premiumFail(); return item }

// --- Detail ---------------------------------------------------------------
const gcd = (a, b) => b ? gcd(b, a % b) : a
const slotCounts = item => {
   let photoSlots = null, videoSlots = null, textSlots = num(item?.draft_seg_info?.text_seg_len)
   try {
      const draft = JSON.parse(item?.draft_parse_info?.TotalDraft?.Draft || 'null')
      const videos = Array.isArray(draft?.materials?.videos) ? draft.materials.videos : []
      const mutable = Array.isArray(draft?.mutable_config?.mutable_materials) ? draft.mutable_config.mutable_materials : []
      const slots = mutable.length
         ? mutable.map(entry => videos.find(video => video?.id === entry?.id)).filter(Boolean)
         : videos
      if (slots.length) {
         photoSlots = slots.filter(video => video.type === 'photo').length
         videoSlots = slots.filter(video => video.type === 'video').length
      }
      if (textSlots == null && Array.isArray(draft?.materials?.texts)) textSlots = draft.materials.texts.length
   } catch { /* slot tidak diketahui: tetap null, jangan mengarang */ }
   return { photoSlots, videoSlots, textSlots }
}
// => { id,title,creator:{id,name,username},cover,durationMs,width,height,ratio,
//      photoSlots,videoSlots,textSlots,free,premium,uses,likes,plays,capabilities }
export const capcutDetail = async (input, options = {}) => {
   const id = await resolveTemplateId(input, options)
   const page = await getPage(`${WEB}/template-detail/${id}`, options)
   const detail = findKey(routerData(page.body) || {}, 'templateDetail')
   if (!detail || String(detail.templateId || '') !== id || !text(detail.title)) {
      if ([403, 429].includes(page.status)) fail('CAPCUT_BLOCKED', `CapCut menolak permintaan dari server ini (${page.status}).`, { status: page.status })
      fail('CAPCUT_NOT_FOUND', 'Template CapCut tidak ditemukan atau terkunci region.', { status: page.status })
   }
   // Status gratis + slot hanya ada di plane cc_web; kegagalannya tidak
   // menggagalkan detail, tapi free/premium/slot jadi null (tidak diketahui).
   const item = await ccWebTemplate(id, options).catch(cause => { if (options.signal?.aborted) throw cause; return null })
   const width = posNum(detail.videoWidth) || posNum(item?.cover_width)
   const height = posNum(detail.videoHeight) || posNum(item?.cover_height)
   const divisor = width && height ? gcd(width, height) : null
   return {
      id, title: text(detail.title),
      creator: {
         id: text(String(item?.author?.web_uid || item?.author?.uid || detail.author?.id || detail.author?.uid || ''), 64),
         name: text(detail.author?.name || item?.author?.name, 160),
         username: text(item?.author?.unique_id || detail.author?.unique_id, 80)
      },
      cover: mediaUrl(detail.coverUrl) || mediaUrl(item?.cover_url),
      durationMs: posNum(detail.templateDuration) || posNum(item?.duration),
      width, height,
      ratio: text(detail.videoRatio, 16) || (divisor ? `${width / divisor}:${height / divisor}` : null),
      ...slotCounts(item),
      ...freePremium(item),
      uses: num(detail.usageAmount ?? item?.usage_amount),
      likes: num(detail.likeAmount ?? item?.like_count),
      plays: num(detail.playAmount ?? item?.play_amount),
      capabilities: (Array.isArray(detail.capabilityName) ? detail.capabilityName : []).map(name => text(name, 48)).filter(Boolean).slice(0, 32)
   }
}

// --- Unduhan tanpa watermark (template gratis saja) -----------------------
// => { id, title, downloadUrl, thumbnail, duration, free: true }
export const capcutDownloadNoWatermark = async (input, options = {}) => {
   const id = await resolveTemplateId(input, options)
   // Gate 1 (cc_web) sebelum plane feed disentuh sama sekali.
   const free = assertFreeItem(await ccWebTemplate(id, options))
   const data = await feedPost('/lv/v1/replicate/multi_get_templates', { id: [id] }, options)
   const item = (data.templates || []).find(entry => String(entry?.id) === id)
   // Gate 2 (feed): biz_vip_pay bila ada harus 0 dan commerce need_purchase
   // harus persis false; selain itu Pro/tidak diketahui.
   let needPurchase
   try { needPurchase = JSON.parse(item?.sign_info?.json_str || '').capcut_commerce_info?.need_purchase } catch { needPurchase = undefined }
   if (!item || (freeFlag(item) !== null && freeFlag(item) !== true) || needPurchase !== false) premiumFail()
   // Gate 3: cek ulang cc_web tepat sebelum origin dikembalikan (gist).
   assertFreeItem(await ccWebTemplate(id, options))
   const downloadUrl = mediaUrl(item.origin_video_info?.video_url)
   if (!downloadUrl) fail('CAPCUT_API_ERROR', 'Template ini gratis, tetapi CapCut tidak memberikan video origin tanpa watermark.')
   const durationMs = posNum(item.duration) || posNum(free.duration)
   return {
      id, title: text(item.title || free.title), downloadUrl,
      thumbnail: mediaUrl(item.cover_url || free.cover_url),
      duration: durationMs ? durationMs / 1000 : null, free: true
   }
}

// --- Stalk kreator ---------------------------------------------------------
const creatorRef = input => {
   const value = String(input ?? '').trim()
   const inUrl = value.match(/\/profile\/([A-Za-z0-9_-]{20,})/)
   if (inUrl && /capcut\.com/.test(value)) return { public_id: inUrl[1] }
   if (/^\d{10,25}$/.test(value)) return { uid: value }
   if (/^[A-Za-z0-9_-]{20,128}$/.test(value)) return { public_id: value }
   fail('CAPCUT_INVALID_INPUT', 'Gunakan ID kreator CapCut (angka), public_id, atau URL profil CapCut. Pencarian kreator dari username tidak tersedia.')
}
// => { id, name, username, followers, following, likes, templates: [{id,title,cover,uses}] }
export const capcutStalkCreator = async (input, options = {}) => {
   const ref = creatorRef(input)
   const profile = await editPost('/lv/v1/web/homepage/profile', ref, options)
   if (!profile.public_id && !profile.uid) fail('CAPCUT_NOT_FOUND', 'Kreator CapCut tidak ditemukan.')
   const uid = profile.uid ? String(profile.uid) : ref.uid || null
   const templatesData = await editPost('/lv/v1/cc_web/homepage/profile/templates', {
      cursor: '0', count: 20, uid: ref.uid || uid || '', public_id: ref.public_id || profile.public_id || '',
      status_list: [], template_type_list: [1]
   }, options)
   const rawTemplates = Array.isArray(templatesData.templates) ? templatesData.templates : []
   const author = rawTemplates[0]?.author || {}
   // Statistik relasi ada di plane feed (uid numerik); kegagalannya membuat
   // angka jadi null, bukan menggagalkan stalk yang profilnya sudah dapat.
   let counts = null
   if (uid) {
      try {
         const data = await feedPost('/lv/v1/homepage/profile', `{"uid":${uid}}`, options)
         if (data.user?.uid) counts = data
      } catch (cause) { if (options.signal?.aborted) throw cause }
   }
   const user = counts?.user || {}
   return {
      id: uid || text(String(profile.public_id || ''), 128),
      name: text(profile.name || user.name || author.name, 160),
      username: text(user.unique_id || author.unique_id, 80),
      followers: num(user.relation_info?.statistics?.follower_count),
      following: num(user.relation_info?.statistics?.following_count),
      likes: num(counts?.user_statistics?.like_count),
      templates: rawTemplates.flatMap(item => {
         const id = String(item?.id || '')
         return /^\d{10,25}$/.test(id) ? [{
            id, title: text(item.title), cover: mediaUrl(item.cover_url || item.coverUrl),
            uses: num(item.usage_amount ?? item.use_count)
         }] : []
      }).slice(0, 20)
   }
}

// --- Cookie sesi ------------------------------------------------------------
const cleanCookiePair = (name, value) => {
   const key = String(name ?? '').trim()
   const val = typeof value === 'string' ? value.trim() : ''
   if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(key) || !val || val.length > 8192 || /[\u0000-\u001f\u007f;]/.test(val)) return null
   return [key, val]
}
const cookieDomainOk = domain => {
   const host = String(domain ?? '').trim().replace(/^\./, '').toLowerCase()
   return COOKIE_DOMAINS.some(base => host === base || host.endsWith(`.${base}`))
}
// Parse cookie string ("a=1; sessionid=...") atau file Netscape; hanya domain
// CapCut/ByteDance yang dipertahankan dan sessionid/sessionid_ss wajib ada.
// => cookies object map { name: value }
export const capcutParseCookies = input => {
   const raw = String(input ?? '').slice(0, 256 * 1024)
   const cookies = {}
   const put = (name, value) => { const pair = cleanCookiePair(name, value); if (pair && Object.keys(cookies).length < 100) cookies[pair[0]] = pair[1] }
   if (raw.includes('\t')) {
      for (let line of raw.split(/\r?\n/)) {
         if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length)
         else if (!line.trim() || line.startsWith('#')) continue
         const fields = line.split('\t')
         if (fields.length < 7 || !cookieDomainOk(fields[0])) continue
         const expires = Number(fields[4])
         if (Number.isFinite(expires) && expires > 0 && expires * 1000 <= Date.now()) continue
         put(fields[5], fields.slice(6).join('\t'))
      }
   } else {
      for (const part of raw.replace(/^\s*cookie\s*:\s*/i, '').split(/[;\n]/)) {
         const index = part.indexOf('=')
         if (index > 0) put(part.slice(0, index), part.slice(index + 1))
      }
   }
   if (!cookies.sessionid && !cookies.sessionid_ss) {
      fail('CAPCUT_INVALID_INPUT', 'Cookie CapCut tidak memuat sessionid/sessionid_ss. Ekspor ulang cookie dari browser yang sedang login CapCut.')
   }
   return cookies
}
const cookieMap = input => {
   const source = input?.cookies && typeof input.cookies === 'object' ? input.cookies : input
   const cookies = {}
   if (source && typeof source === 'object') {
      for (const [name, value] of Object.entries(source)) {
         const pair = cleanCookiePair(name, typeof value === 'string' ? value : value?.value)
         if (pair && Object.keys(cookies).length < 100) cookies[pair[0]] = pair[1]
      }
   }
   return cookies
}
const cookieHeader = cookies => Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ')
const mergeSetCookies = (cookies, headers) => {
   const lines = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : [headers?.get?.('set-cookie')].filter(Boolean)
   for (const line of lines) {
      const pair = String(line).split(';')[0]
      const index = pair.indexOf('=')
      if (index <= 0) continue
      const cleaned = cleanCookiePair(pair.slice(0, index), pair.slice(index + 1))
      if (cleaned) cookies[cleaned[0]] = cleaned[1]
      else delete cookies[pair.slice(0, index).trim()]
   }
   return cookies
}
const requireSession = session => {
   const cookies = cookieMap(session)
   if (!cookies.sessionid && !cookies.sessionid_ss) {
      fail('CAPCUT_UNAUTHORIZED', 'Sesi CapCut belum login atau sudah kedaluwarsa. Login/daftar dulu, atau masukkan cookie CapCut yang masih aktif.')
   }
   return cookies
}

// --- Register / login (passport web, email OTP) ----------------------------
const xor5 = value => [...Buffer.from(String(value), 'utf8')].map(byte => (byte ^ 5).toString(16)).join('')
const requireEmail = value => {
   const email = String(value ?? '').trim()
   if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('CAPCUT_INVALID_INPUT', 'Alamat email tidak valid.')
   return email
}
const requirePassword = value => {
   const password = String(value ?? '')
   if (password.length < 6 || password.length > 20) fail('CAPCUT_INVALID_INPUT', 'Password CapCut harus 6–20 karakter.')
   return password
}
const preloadCookies = async options => {
   const cookies = {}
   for (const path of ['/login', '/signup']) {
      const page = await getPage(`${WEB}${path}`, options)
      mergeSetCookies(cookies, page.headers)
   }
   return cookies
}
const passportPost = async (path, fields, cookies, options) => {
   const headers = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
   if (Object.keys(cookies).length) headers.cookie = cookieHeader(cookies)
   if (cookies.passport_csrf_token) headers['x-tt-passport-csrf-token'] = cookies.passport_csrf_token
   const body = new URLSearchParams({ ...fields, mix_mode: '1', fixed_mix_mode: '1' }).toString()
   const result = await requestRaw(`${WEB}${path}?${PASSPORT_WEB_QUERY}`, { options, method: 'POST', headers, body, maxBytes: MAX_JSON_BYTES })
   mergeSetCookies(cookies, result.headers)
   let data
   try { data = parseBigIds(result.buffer.toString('utf8')) } catch { fail('CAPCUT_PARSE_ERROR', 'Respons akun CapCut bukan JSON yang valid.', { status: result.status }) }
   // Captcha: berhenti di sini, jangan pernah mencoba menyelesaikan/melewatinya.
   if (typeof data?.data?.captcha === 'string' && data.data.captcha) {
      fail('CAPCUT_CAPTCHA_REQUIRED', 'CapCut meminta verifikasi captcha untuk langkah ini, jadi proses dihentikan. Selesaikan pendaftaran/login manual di situs CapCut, lalu masukkan cookie sesinya.')
   }
   if (data?.message !== 'success') {
      const errorCode = num(data?.data?.error_code)
      if (errorCode === 1206) fail('CAPCUT_RATE_LIMITED', 'Terlalu sering meminta kode verifikasi CapCut. Tunggu beberapa menit sebelum mencoba lagi.', { errorCode })
      if (errorCode === 1012) fail('CAPCUT_INVALID_INPUT', 'Password CapCut harus 6–20 karakter.', { errorCode })
      fail('CAPCUT_API_ERROR', `CapCut menolak permintaan akun${errorCode ? ` (kode ${errorCode})` : ''}. Periksa email/password/kode lalu coba lagi.`, { errorCode, status: result.status })
   }
   return data.data || {}
}
const sessionResult = (data, cookies, email, label) => {
   if (!cookies.sessionid && !cookies.sessionid_ss) fail('CAPCUT_API_ERROR', `CapCut ${label} berhasil tanpa menerbitkan cookie sesi. Coba login lagi.`)
   return {
      cookies, email,
      userId: text(String(data.user_id_str || data.user_id || ''), 64),
      name: text(data.name || data.screen_name || data.username, 160)
   }
}
// Kirim OTP pendaftaran ke email. => { cookies } (teruskan apa adanya ke verify)
export const capcutRegisterSendCode = async (email, password, options = {}) => {
   const address = requireEmail(email), secret = requirePassword(password)
   const cookies = await preloadCookies(options)
   await passportPost('/passport/web/email/send_code/', { email: xor5(address), password: xor5(secret), type: xor5('1') }, cookies, options)
   return { cookies }
}
// Selesaikan pendaftaran dengan OTP. birthday 'YYYY-MM-DD'.
// => { cookies, email, userId, name }
export const capcutRegisterVerify = async (email, password, code, birthday, cookies, options = {}) => {
   const address = requireEmail(email), secret = requirePassword(password)
   const otp = String(code ?? '').trim()
   if (!/^\d{6}$/.test(otp)) fail('CAPCUT_INVALID_INPUT', 'Kode verifikasi CapCut harus 6 digit angka.')
   const birth = String(birthday ?? '').trim()
   const parsed = /^(\d{4})-(\d{2})-(\d{2})$/.test(birth) ? new Date(`${birth}T00:00:00Z`) : null
   if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== birth) {
      fail('CAPCUT_INVALID_INPUT', 'Tanggal lahir harus format YYYY-MM-DD yang valid.')
   }
   const jar = cookieMap(cookies)
   if (!Object.keys(jar).length) fail('CAPCUT_INVALID_INPUT', 'Cookie dari langkah kirim kode wajib diteruskan untuk verifikasi pendaftaran.')
   // Sengaja tanpa email_ticket/force_user_region (kombinasi itu gagal live di gist).
   const data = await passportPost('/passport/web/email/register_verify_login/',
      { email: xor5(address), password: xor5(secret), code: xor5(otp), type: xor5('1'), birthday: birth }, jar, options)
   return sessionResult(data, jar, address, 'pendaftaran')
}
// => { cookies, email, userId, name }
export const capcutLogin = async (email, password, options = {}) => {
   const address = requireEmail(email), secret = requirePassword(password)
   const cookies = await preloadCookies(options)
   const data = await passportPost('/passport/web/email/login/', { email: xor5(address), password: xor5(secret) }, cookies, options)
   return sessionResult(data, cookies, address, 'login')
}

// --- Akun & workspace (sesi) -----------------------------------------------
// => { userId, name, email, screenName, countryCode }
export const capcutAccount = async (session, options = {}) => {
   const cookies = requireSession(session)
   let data = null
   for (const host of [PASSPORT_MOBILE, PASSPORT_MOBILE_US]) {
      const result = await requestRaw(`${host}/passport/account/info/v2/?aid=${MOBILE_AID}`, {
         options, method: 'POST', body: '',
         headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', cookie: cookieHeader(cookies) }
      })
      try { data = parseBigIds(result.buffer.toString('utf8')) } catch { fail('CAPCUT_PARSE_ERROR', 'Respons akun CapCut bukan JSON yang valid.', { status: result.status }) }
      // Sesi terikat region stack penerbitnya; error 13 = coba stack sebelah.
      if (data?.message === 'success' || num(data?.data?.error_code) !== 13) break
   }
   if (data?.message !== 'success') {
      fail('CAPCUT_UNAUTHORIZED', 'Sesi CapCut tidak valid/kedaluwarsa atau berasal dari region lain. Login ulang lalu coba lagi.',
         { errorCode: num(data?.data?.error_code) })
   }
   const info = data.data || {}
   return {
      userId: text(String(info.user_id_str || info.user_id || ''), 64),
      name: text(info.name, 160), email: text(info.email, 254),
      screenName: text(info.screen_name, 80), countryCode: text(info.country_code, 8)
   }
}
// Helper edit-plane sesi dengan fallback US hanya pada ret 1015 (region stack).
const sessionEditData = async (session, path, body, options = {}) => {
   const headers = { cookie: cookieHeader(requireSession(session)) }
   const envelope = await signedEnvelope(EDIT_API, path, body, { options, headers })
   if (String(envelope?.ret) === '1015') {
      const retry = await signedEnvelope(EDIT_API_US, path, body, { options, headers })
      if (String(retry?.ret) !== '0') fail('CAPCUT_UNAUTHORIZED', 'Sesi CapCut ditolak di kedua region. Login ulang dari region yang sama dengan pemakaian.', { ret: String(retry?.ret ?? '') || null })
      return retry.data || {}
   }
   if (String(envelope?.ret) !== '0') fail('CAPCUT_API_ERROR', 'CapCut menolak permintaan sesi ini. Coba login ulang.', { ret: String(envelope?.ret ?? '') || null })
   return envelope.data || {}
}
// => { workspaceId, spaceId } workspace pertama akun
export const capcutWorkspace = async (session, options = {}) => {
   const data = await sessionEditData(session, '/cc/v1/workspace/get_user_workspaces',
      { count: 100, cursor: '0', need_convert_workspace: true }, options)
   const items = data.workspace_infos || data.workspaces || data.workspace_list || data.items || []
   const first = (Array.isArray(items) ? items : []).find(item => item?.workspace_id || item?.id)
   if (!first) fail('CAPCUT_NOT_FOUND', 'Workspace CapCut tidak ditemukan untuk akun ini. Buka CapCut web sekali agar workspace dibuat, lalu coba lagi.')
   return {
      workspaceId: text(String(first.workspace_id || first.id || ''), 64),
      spaceId: text(String(first.space_id || ''), 64)
   }
}
const resolveWorkspace = async (session, { workspaceId, spaceId }, options) => {
   const given = { workspaceId: text(String(workspaceId ?? ''), 64), spaceId: text(String(spaceId ?? ''), 64) }
   if (given.workspaceId && given.spaceId) return given
   const listed = await capcutWorkspace(session, options)
   const resolved = { workspaceId: given.workspaceId || listed.workspaceId, spaceId: given.spaceId || listed.spaceId }
   if (!resolved.workspaceId || !resolved.spaceId) fail('CAPCUT_NOT_FOUND', 'Workspace/space CapCut akun ini tidak lengkap, jadi render tidak bisa dilanjutkan.')
   return resolved
}

// --- Cloud render (sesi stack SG, template gratis saja) ---------------------
const sgData = (session, path, body, options = {}) =>
   signedData(EDIT_API, path, body, { options, headers: { cookie: cookieHeader(requireSession(session)) } })
const sgEnvelope = (session, path, body, options = {}) =>
   signedEnvelope(EDIT_API, path, body, { options, headers: { cookie: cookieHeader(requireSession(session)) } })

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32Hex = bytes => { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8); return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0') }
const sha256Hex = data => createHash('sha256').update(data).digest('hex')
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()
const imageSize = bytes => {
   if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
   if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let offset = 2
      while (offset + 9 < bytes.length && bytes[offset] === 0xff) {
         const marker = bytes[offset + 1], length = bytes.readUInt16BE(offset + 2)
         if ([0xc0, 0xc1, 0xc2].includes(marker)) return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
         if (length < 2) break
         offset += 2 + length
      }
   }
   return {}
}
const requireImage = (entry, index) => {
   const raw = entry?.buffer ?? entry?.bytes ?? entry
   const buffer = Buffer.isBuffer(raw) ? raw : raw instanceof Uint8Array ? Buffer.from(raw) : null
   if (!buffer?.length) fail('CAPCUT_INVALID_INPUT', 'Foto untuk render wajib berupa buffer gambar.')
   if (buffer.length > MAX_IMAGE_BYTES) fail('CAPCUT_INVALID_INPUT', 'Foto untuk render maks 2 MiB per foto. Kompres/resize dulu lalu coba lagi.')
   const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
   const isJpeg = buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
   if (!isPng && !isJpeg) fail('CAPCUT_INVALID_INPUT', 'Foto untuk render harus JPEG atau PNG.')
   const rawName = String(entry?.filename ?? '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, '-')
   const filename = /[A-Za-z0-9]/.test(rawName) ? rawName.slice(0, 80) : `image-${index + 1}.${isPng ? 'png' : 'jpg'}`
   return { buffer, filename }
}
// VOD SigV4 (ApplyUploadInner/CommitUploadInner); token STS tidak pernah
// masuk pesan error/return.
const vodRequest = async (method, host, query, body, token, options) => {
   const now = Date.parse(token.current_time) || (Number(token.current_time) > 1e12 ? Number(token.current_time) : Number(token.current_time) > 0 ? Number(token.current_time) * 1000 : Date.now())
   const date = new Date(now)
   const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
   const dateStamp = amzDate.slice(0, 8)
   const payloadHash = sha256Hex(body || '')
   const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, 'x-amz-security-token': token.session_token }
   const signedHeaders = Object.keys(headers).sort().join(';')
   const canonicalQuery = Object.entries(query).sort(([a], [b]) => a < b ? -1 : 1)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
   const canonical = [method, '/', canonicalQuery, Object.keys(headers).sort().map(key => `${key}:${headers[key]}\n`).join(''), signedHeaders, payloadHash].join('\n')
   const scope = `${dateStamp}/i18n/vod/aws4_request`
   const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonical)].join('\n')
   const signingKey = hmac(hmac(hmac(hmac(`AWS4${token.secret_access_key}`, dateStamp), 'i18n'), 'vod'), 'aws4_request')
   const authorization = `AWS4-HMAC-SHA256 Credential=${token.access_key_id}/${scope}, SignedHeaders=${signedHeaders}, Signature=${createHmac('sha256', signingKey).update(toSign).digest('hex')}`
   const result = await requestRaw(`https://${host}/?${canonicalQuery}`, {
      options, method, body: body || undefined, hosts: MEDIA_HOSTS,
      headers: { ...headers, authorization, ...(body ? { 'content-type': 'application/json' } : {}) }
   })
   let data
   try { data = JSON.parse(result.buffer.toString('utf8')) } catch { fail('CAPCUT_PARSE_ERROR', 'Respons upload CapCut bukan JSON yang valid.', { status: result.status }) }
   if (result.status >= 400 || data?.ResponseMetadata?.Error) fail('CAPCUT_API_ERROR', 'Upload foto ke CapCut ditolak. Coba lagi sebentar.', { status: result.status })
   return data.Result || {}
}
const uploadImage = async (session, image, workspaceId, options) => {
   const { buffer, filename } = image
   const md5 = createHash('md5').update(buffer).digest('hex')
   const init = await sgData(session, '/lv/v1/asset/prepare_upload_cloud', { space_id: '0', workspace_id: workspaceId, is_web_user: true }, options)
   const prepared = await sgData(session, '/lv/v1/asset/prepare_upload_cloud',
      { workspace_id: workspaceId, space_id: '0', md5, size: buffer.length, file_type: 'image', is_web_user: true }, options)
   if (prepared.state === 4) fail('CAPCUT_API_ERROR', 'CapCut tidak mengizinkan upload foto ini.')
   const everphotoId = String(prepared.everphoto_user_id || init.everphoto_user_id || '')
   if (!everphotoId) fail('CAPCUT_API_ERROR', 'CapCut tidak memberikan identitas upload untuk sesi ini. Login ulang lalu coba lagi.')
   let uri
   if (prepared.state !== 0) {
      const token = prepared.security_token || init.security_token
      const serviceId = prepared.service_id || init.service_id
      const uploadDomain = prepared.upload_domain || init.upload_domain
      if (!token?.access_key_id || !token?.secret_access_key || !token?.session_token || !serviceId || !uploadDomain) {
         fail('CAPCUT_API_ERROR', 'CapCut tidak memberikan kredensial upload. Coba lagi sebentar.')
      }
      const applied = await vodRequest('GET', uploadDomain, {
         Action: 'ApplyUploadInner', Version: '2020-11-19', SpaceName: serviceId, FileType: 'object',
         IsInner: '1', FileSize: String(buffer.length), s: String(Math.random()).slice(2), device_platform: 'web'
      }, '', token, options)
      const node = applied.InnerUploadAddress?.UploadNodes?.[0]
      const store = node?.StoreInfos?.[0]
      if (!node?.UploadHost || !store?.StoreUri || !store?.Auth || !node.SessionKey) fail('CAPCUT_API_ERROR', 'CapCut tidak memberikan node upload foto.')
      if (!/^[A-Za-z0-9._~/-]+$/.test(store.StoreUri) || store.StoreUri.includes('..')) fail('CAPCUT_API_ERROR', 'CapCut memberikan alamat upload yang tidak valid.')
      const extraHeaders = {}
      for (const [name, value] of Object.entries(node.UploadHeader || {})) {
         if (/^x-[a-z0-9-]+$/i.test(name) && typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value)) extraHeaders[name.toLowerCase()] = value
      }
      const tos = await requestRaw(`https://${node.UploadHost}/upload/v1/${store.StoreUri}`, {
         options, method: 'POST', body: buffer, hosts: MEDIA_HOSTS, maxBytes: MAX_JSON_BYTES,
         headers: { authorization: store.Auth, 'content-crc32': crc32Hex(buffer), 'x-storage-u': everphotoId, ...extraHeaders }
      })
      let tosData = {}
      try { tosData = JSON.parse(tos.buffer.toString('utf8')) } catch { /* di bawah */ }
      if (tos.status >= 400 || tosData.code !== 2000) fail('CAPCUT_API_ERROR', 'Upload foto ke storage CapCut gagal. Coba lagi sebentar.', { status: tos.status })
      const committed = await vodRequest('POST', uploadDomain, { Action: 'CommitUploadInner', Version: '2020-11-19', SpaceName: serviceId },
         JSON.stringify({ SessionKey: node.SessionKey, Functions: [] }), token, options)
      uri = committed.Results?.[0]?.Uri
      if (!uri || committed.Results[0].UriStatus !== 2000) fail('CAPCUT_API_ERROR', 'CapCut tidak mengonfirmasi upload foto.')
   }
   const created = await sgData(session, '/lv/v1/asset/create_cloud_asset', {
      everphoto_id: everphotoId, is_web_user: true,
      asset: {
         ...(uri ? { uri } : {}), size: buffer.length, workspace_id: workspaceId, filename,
         ...(prepared.upload_id ? { upload_id: prepared.upload_id } : {}),
         if_image_async_resize: true, space_id: '0', file_type: 'image', folder_id: '-1',
         meta: JSON.stringify({ uploadSource: { owner: everphotoId, platform: 'browser', systemVersion: UA, appVersion: '1.1.0' } }),
         md5, permission: 0
      }
   }, options)
   const asset = created.cloud_asset || {}
   const size = imageSize(buffer)
   return {
      assetId: text(String(asset.asset_id || created.cloud_file_entry?.entry_id || ''), 64),
      filename, md5, sizeBytes: buffer.length,
      width: posNum(asset.width) || size.width || null, height: posNum(asset.height) || size.height || null,
      sourcePath: `video/${filename}`
   }
}
// Simpan draft template dengan slot foto diganti foto upload (item cc_web
// sudah lolos gate gratis oleh pemanggil; tidak fetch ulang).
const saveDraft = async (session, { templateId, item, workspaceId, spaceId, images, dropVideoEffectNames, dropOverlayPaths }, options) => {
   let draft, fileInfo
   try { draft = JSON.parse(item.draft_parse_info?.TotalDraft?.Draft || 'null') } catch { draft = null }
   try { fileInfo = JSON.parse(item.draft_parse_info?.FileInfo || 'null') } catch { fileInfo = null }
   if (!draft || typeof draft !== 'object' || Array.isArray(draft) || !Array.isArray(fileInfo)) {
      fail('CAPCUT_PARSE_ERROR', 'Struktur draft template CapCut tidak dapat dibaca, jadi render tidak dilanjutkan.')
   }
   const droppedIds = new Set()
   const dropEffects = (Array.isArray(dropVideoEffectNames) ? dropVideoEffectNames : []).filter(name => typeof name === 'string' && name)
   const dropOverlays = (Array.isArray(dropOverlayPaths) ? dropOverlayPaths : []).filter(path => typeof path === 'string' && path)
   if (dropEffects.length && Array.isArray(draft.materials?.video_effects)) {
      draft.materials.video_effects = draft.materials.video_effects.filter(effect => {
         const drop = dropEffects.includes(effect?.name)
         if (drop && effect?.id) droppedIds.add(effect.id)
         return !drop
      })
   }
   if (dropOverlays.length && Array.isArray(draft.materials?.videos)) {
      draft.materials.videos = draft.materials.videos.filter(video => {
         const drop = video?.type === 'video' && dropOverlays.includes(video?.path)
         if (drop && video?.id) droppedIds.add(video.id)
         return !drop
      })
   }
   if (droppedIds.size && Array.isArray(draft.tracks)) {
      for (const track of draft.tracks) if (Array.isArray(track?.segments)) track.segments = track.segments.filter(segment => !droppedIds.has(segment?.material_id))
   }
   const videos = Array.isArray(draft.materials?.videos) ? draft.materials.videos : []
   const mutable = Array.isArray(draft.mutable_config?.mutable_materials) ? draft.mutable_config.mutable_materials : []
   const photoSlots = mutable.length
      ? mutable.map(entry => ({ mutable: entry, video: videos.find(video => video?.id === entry?.id) })).filter(slot => slot.video?.type === 'photo')
      : videos.filter(video => video?.type === 'photo').map(video => ({ mutable: null, video }))
   if (images.length > photoSlots.length) {
      fail('CAPCUT_INVALID_INPUT', `Template ini punya ${photoSlots.length} slot foto yang bisa diganti, lebih sedikit dari ${images.length} foto yang dikirim.`)
   }
   const replaced = images.map((image, index) => {
      const slot = photoSlots[index]
      slot.video.path = image.sourcePath
      slot.video.material_name = image.filename
      if (image.width) slot.video.width = image.width
      if (image.height) slot.video.height = image.height
      if (slot.mutable) { slot.mutable.cover_path = image.sourcePath; slot.mutable.is_user_modified = true }
      return image
   })
   const uris = fileInfo.map(entry => text(entry?.Storage?.Uri || entry?.Storage?.uri, 512)).filter(Boolean).slice(0, 200)
   if (uris.length) {
      await sgData(session, '/lv/v1/ever_photo/sync_template_asset',
         { template_id: templateId, workspace_id: workspaceId, invisible: false, no_occupy: false, uris }, options)
   }
   const listed = await sgData(session, '/lv/v1/asset/list', { count: 100, cursor: '0', workspace_id: workspaceId, space_id: spaceId }, options)
   const sizeByMd5 = Object.fromEntries((listed.assets || []).filter(asset => asset?.md5).map(asset => [asset.md5, asset.size]))
   const packageKey = randomUUID().toUpperCase()
   draft.id = packageKey
   const draftJson = JSON.stringify(draft)
   const packageAssets = fileInfo.filter(entry => entry?.Storage?.Encryption?.SourceMd5 && entry?.Path).map(entry => ({
      md5: entry.Storage.Encryption.SourceMd5,
      size: sizeByMd5[entry.Storage.Encryption.SourceMd5] || entry.Storage.ImageMeta?.Size || Math.max((entry.Storage.Encryption.Extra?.encryption_size || 284) - 284, 0),
      source_path: entry.Path, meta: JSON.stringify({ visible: true })
   }))
   for (const image of replaced) packageAssets.push({ md5: image.md5, size: image.sizeBytes, source_path: image.sourcePath, meta: JSON.stringify({ visible: true }) })
   const now = Date.now()
   const source = { owner: spaceId, platform: 'browser', systemVersion: UA, appVersion: '20.7.0', createTime: now, commitId: randomUUID() }
   const cloudMeta = {
      uploadSource: source, createSource: source,
      draft: {
         id: packageKey, name: 'capcut-render', type: 1, duration: item.duration, updateTime: now,
         size: draftJson.length + packageAssets.reduce((sum, asset) => sum + (Number(asset.size) || 0), 0),
         version: draft.new_version, platformSupport: 'browser', isMainTrackEmpty: false, isScriptTemplate: false,
         isBusiness: false, itemType: 1, renderIndexTrackMode: false, createScenario: '', transferedFrom: 0,
         templateId, segmentCount: mutable.length || 1
      }
   }
   const saveBody = {
      workspace_id: workspaceId, package_type: 2, package_key: packageKey, base_package_id: '0',
      template_data: draftJson, template_meta: JSON.stringify(cloudMeta), is_cover_change: false,
      package_assets: packageAssets, render_mutable_list: [], render_segment_list: [],
      device_id: `${Date.now()}${Math.floor(1e5 * Math.random())}`
   }
   let saved
   try { saved = await sgData(session, '/lv/v1/editor/video_draft/save', saveBody, options) } catch (cause) {
      if (cause?.ret !== '2009' || !uris.length) throw cause
      await sleep(4000, options.signal)
      await sgEnvelope(session, '/lv/v1/ever_photo/sync_template_asset',
         { template_id: templateId, workspace_id: workspaceId, invisible: false, no_occupy: false, uris }, options)
      saved = await sgData(session, '/lv/v1/editor/video_draft/save', saveBody, options)
   }
   if (!saved.package_id) fail('CAPCUT_API_ERROR', 'CapCut menyimpan draft tanpa mengembalikan package_id, jadi render tidak dilanjutkan.')
   return {
      packageId: String(saved.package_id), packageKey,
      canvasWidth: posNum(draft.canvas_config?.width), canvasHeight: posNum(draft.canvas_config?.height),
      durationMs: posNum(item.duration)
   }
}
const batchGetTask = async (session, taskId, options) => {
   const headers = { cookie: cookieHeader(requireSession(session)) }
   let envelope = await signedEnvelope(EDIT_API, '/lv/v1/render_task/batch_get', { task_ids: [taskId] }, { options, headers })
   if (String(envelope?.ret) === '1015') envelope = await signedEnvelope(EDIT_API_US, '/lv/v1/render_task/batch_get', { task_ids: [taskId] }, { options, headers })
   if (String(envelope?.ret) !== '0') {
      fail('CAPCUT_API_ERROR', 'Status render CapCut tidak dapat dibaca. Sesi mungkin kedaluwarsa atau task tidak dikenal.', { ret: String(envelope?.ret ?? '') || null, taskId })
   }
   const raw = envelope.data?.render_task || {}
   const task = Array.isArray(raw) ? raw[0] : raw[taskId] || Object.values(raw)[0]
   if (!task) fail('CAPCUT_NOT_FOUND', 'Task render CapCut tidak ditemukan untuk sesi ini.', { taskId })
   return task
}
const taskState = task => {
   const fileId = task?.file_id ? String(task.file_id) : null
   if (Number(task?.status) === 1 && fileId) return { status: 'success', fileId }
   if (Number(task?.status) >= 2 || (task?.task_err_code && String(task.task_err_code) !== '0')) return { status: 'failed', fileId }
   return { status: 'processing', fileId }
}
const assetDownloadUrl = async (session, workspace, fileId, options) => {
   const detail = await sgData(session, '/lv/v1/asset/detail',
      { workspace_id: workspace.workspaceId, space_id: workspace.spaceId, asset_ids: [fileId] }, options)
   const asset = detail.assets?.[0] || {}
   return mediaUrl(asset.origin_download_link) || mediaUrl(asset.play_info?.player_480p?.primary_url)
}
// => { status: 'processing'|'success'|'failed', taskId, fileId, downloadUrl }
export const capcutRenderStatus = async (session, taskId, options = {}) => {
   const id = text(String(taskId ?? ''), 64)
   if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) fail('CAPCUT_INVALID_INPUT', 'ID task render CapCut tidak valid.')
   const task = await batchGetTask(session, id, options)
   const { status, fileId } = taskState(task)
   let downloadUrl = null
   if (status === 'success' && fileId) {
      try {
         const workspace = await resolveWorkspace(session, options, options)
         downloadUrl = await assetDownloadUrl(session, workspace, fileId, options)
      } catch (cause) { if (options.signal?.aborted) throw cause }
   }
   return { status, taskId: id, fileId, downloadUrl }
}
const pollRender = async (session, taskId, options) => {
   const interval = clamp(options.pollIntervalMs, 5000, 1, 60000)
   const deadline = Date.now() + (options.pollTimeoutMs != null
      ? clamp(options.pollTimeoutMs, 300000, 1000, 900000)
      : clamp(options.timeoutMs, 300000, 60000, 900000))
   for (;;) {
      const task = await batchGetTask(session, taskId, options)
      const { status, fileId } = taskState(task)
      if (status === 'success') return { task, fileId }
      if (status === 'failed') fail('CAPCUT_RENDER_FAILED', 'Render CapCut gagal di server CapCut. Coba template/foto lain atau ulangi render.', { taskId, fileId })
      if (Date.now() + interval > deadline) {
         fail('CAPCUT_RENDER_TIMEOUT', 'Render CapCut belum selesai dalam batas waktu. Statusnya bisa dicek lagi nanti tanpa mengulang upload.', { taskId })
      }
      await sleep(interval, options.signal)
   }
}
const downloadRendered = async (session, workspace, taskId, fileId, options, onProgress) => {
   onProgress?.('download')
   const downloadUrl = await assetDownloadUrl(session, workspace, fileId, options)
   if (!downloadUrl) fail('CAPCUT_API_ERROR', 'Render selesai, tetapi CapCut tidak memberikan tautan unduhan hasilnya.', { taskId, fileId })
   const result = await requestRaw(downloadUrl, {
      options, hosts: MEDIA_HOSTS, headers: { accept: 'video/mp4,*/*' },
      maxBytes: positiveInt(options.maxBytes, downloadLimit(), 128 * 1024 * 1024)
   })
   if (result.status >= 400 || !result.buffer.length) fail('CAPCUT_API_ERROR', 'Hasil render CapCut tidak dapat diunduh.', { taskId, fileId, status: result.status })
   return { videoBuffer: result.buffer, taskId, fileId, downloadUrl }
}
// Render template gratis dengan foto sendiri, atau lanjutkan polling task
// lama (resumeTaskId: tanpa upload/draft/create ulang).
// => { videoBuffer, taskId, fileId, downloadUrl }
export const capcutRender = async (session, config = {}) => {
   const options = { fetchImpl: config.fetchImpl, signal: config.signal, timeoutMs: config.requestTimeoutMs }
   const onProgress = typeof config.onProgress === 'function' ? config.onProgress : null
   requireSession(session)
   const workspace = await resolveWorkspace(session, config, options)
   if (config.resumeTaskId) {
      const taskId = text(String(config.resumeTaskId), 64)
      if (!taskId || !/^[A-Za-z0-9_-]+$/.test(taskId)) fail('CAPCUT_INVALID_INPUT', 'ID task render CapCut tidak valid.')
      onProgress?.('render')
      const { fileId } = await pollRender(session, taskId, { ...options, pollIntervalMs: config.pollIntervalMs, pollTimeoutMs: config.pollTimeoutMs, timeoutMs: config.timeoutMs })
      return downloadRendered(session, workspace, taskId, fileId, { ...options, maxBytes: config.maxBytes }, onProgress)
   }
   const templateId = requireTemplateId(config.templateId)
   const rawImages = Array.isArray(config.images) ? config.images : []
   if (!rawImages.length || rawImages.length > MAX_IMAGES) fail('CAPCUT_INVALID_INPUT', `Render CapCut butuh 1–${MAX_IMAGES} foto.`)
   const images = rawImages.map(requireImage)
   // Gate gratis di plane SG sebelum upload apa pun.
   const item = assertFreeItem(await ccWebTemplate(templateId, options, {
      sgOnly: true, sessionHeaders: { cookie: cookieHeader(requireSession(session)) }
   }))
   onProgress?.('upload')
   const uploaded = []
   for (const image of images) uploaded.push(await uploadImage(session, image, workspace.workspaceId, options))
   onProgress?.('draft')
   const saved = await saveDraft(session, {
      templateId, item, workspaceId: workspace.workspaceId, spaceId: workspace.spaceId, images: uploaded,
      dropVideoEffectNames: config.dropVideoEffectNames, dropOverlayPaths: config.dropOverlayPaths
   }, options)
   onProgress?.('render')
   const envelope = await sgEnvelope(session, '/lv/v1/render_task/create', {
      app_version: '5.8.0', sdk_version: '180.0.0', extra: '', type: 21, region: 'sg', app_id: WEB_APP_ID,
      width: saved.canvasWidth || 720, height: saved.canvasHeight || 1280, fps: 30, format: 'mp4', cover: '',
      duration: saved.durationMs, quality: 1, definition: 1080, task_id: '', video_name: 'capcut-render',
      draft_id: saved.packageKey, package_id: saved.packageId, video_id: '', video_path: '', group_id: '',
      custom_info: '', from_workspace_id: workspace.workspaceId, to_workspace_id: workspace.workspaceId,
      force_export: false, submit_id: randomUUID()
   }, options)
   if (String(envelope?.ret) !== '0' || !envelope.data?.task_id || String(envelope.data.task_id) === '0') {
      fail('CAPCUT_API_ERROR', 'CapCut menolak membuat task render (mungkin ada material template yang tidak tersedia di cloud).',
         { ret: String(envelope?.ret ?? '') || null })
   }
   const taskId = String(envelope.data.task_id)
   // Segera laporkan taskId agar pemanggil bisa mencatat job pemulihan
   // sebelum polling lama dimulai.
   if (typeof config.onTaskCreated === 'function') await config.onTaskCreated(taskId)
   const { fileId } = await pollRender(session, taskId, { ...options, pollIntervalMs: config.pollIntervalMs, pollTimeoutMs: config.pollTimeoutMs, timeoutMs: config.timeoutMs })
   return downloadRendered(session, workspace, taskId, fileId, { ...options, maxBytes: config.maxBytes }, onProgress)
}
