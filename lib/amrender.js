// lib/amrender.js — Render preset Alight Motion lewat GitHub Actions.
//
// Panel bot tidak punya EGL/native addon untuk mesin am-render, jadi bot
// hanya menjadi klien: ia memicu workflow_dispatch di repo render milik
// owner (config global.amrender), menunggu run selesai, lalu mengunduh
// artifact hasilnya. Workflow-nya ada di .github/workflows/amrender.yml
// (salin ke repo render khusus; berfungsi juga bila repo render = repo ini).
//
// Token GitHub hanya dibaca dari config.js lokal, hanya dikirim sebagai
// header Authorization ke api.github.com, dan tidak pernah masuk pesan
// error/log. Redirect unduhan artifact ke signed URL ditangani transport
// bounded (lib/http.js) yang membuang header kredensial saat origin
// berubah, jadi token tidak ikut ke host penyimpanan artifact.
import { randomUUID } from 'node:crypto'
import { unzip } from 'fflate'
import { fetchBuffer, publicUrl } from './http.js'
import { positiveInt } from './runtime.js'

export class AmrenderError extends Error {
   constructor(message, code = 'AMRENDER_ERROR') {
      super(message)
      this.name = 'AmrenderError'
      this.code = code
   }
}

const PRESET_HOSTS = new Set(['alight.link', 'alightcreative.com', 'www.alightcreative.com'])
export const MAX_PRESET_SLOTS = 35
export const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024
export const MAX_MP4_BYTES = 100 * 1024 * 1024
const MAX_JSON_BYTES = 1024 * 1024
const GITHUB_API = 'https://api.github.com'

// Hanya tautan preset resmi Alight Motion yang diterima; host lain ditolak
// sebelum apa pun dikirim ke GitHub.
export const validatePresetUrl = value => {
   let url
   try { url = publicUrl(String(value || '').trim(), { maxLength: 2048 }) }
   catch { throw new AmrenderError('URL preset tidak valid. Gunakan tautan alight.link / alightcreative.com.', 'AMRENDER_BAD_URL') }
   if (url.protocol !== 'https:' || !PRESET_HOSTS.has(url.hostname.toLowerCase()) || url.port)
      throw new AmrenderError('URL preset harus HTTPS dari alight.link / alightcreative.com.', 'AMRENDER_BAD_URL')
   return url.href
}

// Terima 'owner/repo', URL https://github.com/owner/repo(.git)(/...) dan
// bentuk SSH git@github.com:owner/repo.git; hasilkan { owner, repo }.
export const normalizeRepo = value => {
   if (typeof value !== 'string') return null
   let text = value.trim()
   if (!text) return null
   const ssh = text.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/i)
   if (ssh) text = `${ssh[1]}/${ssh[2]}`
   else if (/^https?:\/\//i.test(text)) {
      let url
      try { url = new URL(text) } catch { return null }
      if (url.hostname.toLowerCase() !== 'github.com' || url.username || url.password) return null
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts.length < 2) return null
      text = `${parts[0]}/${parts[1]}`
   }
   const match = text.replace(/\.git$/i, '').match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/)
   if (!match || match[2] === '.' || match[2] === '..') return null
   return { owner: match[1], repo: match[2] }
}

const isPlaceholder = value =>
   typeof value !== 'string' || !value.trim() ||
   /ganti|placeholder|xxxx|contoh|your[-_ ]/i.test(value)

// Normalisasi global.amrender. Mengembalikan { configured, missing, ... };
// token tidak pernah ikut di objek hasil selain field token untuk klien.
export const amrenderConfig = (raw = globalThis.amrender) => {
   const source = raw && typeof raw === 'object' ? raw : {}
   const missing = []
   const token = typeof source.githubToken === 'string' ? source.githubToken.trim() : ''
   if (isPlaceholder(token) || token.length < 20 || /\s/.test(token)) missing.push('githubToken')
   const repo = normalizeRepo(source.repo)
   if (!repo) missing.push('repo')
   const workflow = typeof source.workflow === 'string' && /^[\w.-]+\.ya?ml$/.test(source.workflow.trim())
      ? source.workflow.trim() : 'amrender.yml'
   const branch = typeof source.branch === 'string' && source.branch.trim() && !/\s/.test(source.branch.trim())
      ? source.branch.trim() : (typeof source.ref === 'string' && source.ref.trim() && !/\s/.test(source.ref.trim()) ? source.ref.trim() : 'main')
   const maxRes = Math.min(2160, Math.max(320, positiveInt(source.maxRes, 1080)))
   const defaultRes = Math.min(maxRes, Math.max(320, positiveInt(source.defaultRes, 720)))
   return {
      configured: missing.length === 0,
      missing,
      token: missing.includes('githubToken') ? '' : token,
      owner: repo?.owner || '',
      repo: repo?.repo || '',
      workflow,
      branch,
      defaultRes,
      maxRes,
      fps: Math.min(60, Math.max(1, positiveInt(source.fps, 30))),
      sessionTimeoutMs: positiveInt(source.sessionTimeoutMs, 5 * 60 * 1000, 60 * 60 * 1000),
      inspectTimeoutMs: positiveInt(source.inspectTimeoutMs, 5 * 60 * 1000, 30 * 60 * 1000),
      renderTimeoutMs: positiveInt(source.renderTimeoutMs, 45 * 60 * 1000, 3 * 60 * 60 * 1000),
      maxConcurrentRenders: Math.min(5, Math.max(1, positiveInt(source.maxConcurrentRenders, 2)))
   }
}

// Estimasi kasar dari pengukuran nyata: preset 26,4 detik di tinggi 1080
// butuh render 405 detik di runner tanpa GPU; skala kuadrat terhadap res.
export const estimateRenderSeconds = (durationMs, res, fps = 30) => {
   const seconds = Math.max(1, (Number(durationMs) || 0) / 1000)
   const fpsScale = Math.min(60, Math.max(1, Number(fps) || 30)) / 30
   return Math.max(60, Math.round(seconds * 15.3 * fpsScale * (Math.min(2160, Math.max(320, res || 720)) / 1080) ** 2))
}

const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms))

const githubError = status => {
   if (status === 401 || status === 403)
      return new AmrenderError('GitHub menolak token render (401/403). Owner perlu memeriksa githubToken dan izin Actions pada repo render.', 'AMRENDER_GITHUB_AUTH')
   if (status === 404)
      return new AmrenderError('Repo/workflow render tidak ditemukan di GitHub (404). Owner perlu memeriksa repo, workflow, dan akses token.', 'AMRENDER_GITHUB_NOT_FOUND')
   if (status === 422)
      return new AmrenderError('GitHub menolak dispatch workflow (422). Periksa branch/ref dan input workflow di repo render.', 'AMRENDER_GITHUB_UNPROCESSABLE')
   if (status === 429)
      return new AmrenderError('GitHub membatasi permintaan API (429). Coba lagi beberapa menit.', 'AMRENDER_GITHUB_RATE_LIMIT')
   return new AmrenderError(`GitHub API menjawab HTTP ${status}.`, 'AMRENDER_GITHUB_HTTP')
}

// Ekstrak artifact zip di memori. Setiap entry divalidasi sebelum
// didekompresi: tanpa path traversal/absolut/backslash, jumlah dan ukuran
// total dibatasi. Hanya file yang diminta yang didekompresi.
export const extractArtifactZip = async (buffer, { maxTotalBytes = MAX_MP4_BYTES + 2 * 1024 * 1024 } = {}) => {
   const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || [])
   if (!data.length) throw new AmrenderError('Artifact render kosong.', 'AMRENDER_ARTIFACT_EMPTY')
   let filterError = null, totalBytes = 0, fileCount = 0
   const files = await new Promise((resolvePromise, reject) => {
      unzip(data, {
         filter: entry => {
            try {
               const name = entry.name
               if (name.endsWith('/')) return false
               if (!name || name.startsWith('/') || name.includes('\\') ||
                  name.split('/').some(part => part === '..' || part === '.'))
                  throw new AmrenderError('Artifact render berisi path tidak aman.', 'AMRENDER_ARTIFACT_PATH')
               fileCount++
               totalBytes += entry.originalSize || 0
               if (fileCount > 20 || totalBytes > maxTotalBytes)
                  throw new AmrenderError('Artifact render melebihi batas ukuran.', 'AMRENDER_ARTIFACT_TOO_LARGE')
               return /(?:^|\/)(amrender_out\.mp4|inspect\.json|render\.json)$/.test(name)
            } catch (error) {
               // fflate dapat menelan throw dari filter; simpan dan lempar ulang.
               filterError = error
               return false
            }
         }
      }, (error, result) => error ? reject(error) : resolvePromise(result))
   }).catch(error => {
      if (error instanceof AmrenderError) throw error
      throw new AmrenderError('Artifact render bukan zip yang valid.', 'AMRENDER_ARTIFACT_ZIP')
   })
   if (filterError) throw filterError
   const byBase = {}
   for (const [name, content] of Object.entries(files))
      byBase[name.split('/').at(-1)] = Buffer.from(content)
   return byBase
}

const parseJsonFile = (buffer, label) => {
   if (!buffer) return null
   try { return JSON.parse(buffer.toString('utf8')) }
   catch { throw new AmrenderError(`Hasil ${label} dari runner tidak valid.`, 'AMRENDER_BAD_RESULT') }
}

// Metadata preset dari inspect.json divalidasi bentuknya sebelum dipakai
// plugin / disimpan ke cache database.
const cleanText = (value, max = 120) => {
   const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
   return text ? text.slice(0, max) : null
}
const cleanRatio = value => {
   const match = String(value || '').match(/^(\d{1,3})\s*[:/x]\s*(\d{1,3})$/)
   return match ? `${Number(match[1])}:${Number(match[2])}` : null
}

// Metadata preset dari inspect.json divalidasi bentuknya sebelum dipakai
// plugin / disimpan ke cache database. Field lengkap (xmlFileName,
// ratios, cc, hasAudio, creator, slots[].startMs) semuanya opsional:
// inspect.json/cache lama tanpa field itu tetap valid, dan nilai yang
// bentuknya tidak masuk akal dibuang (jadi null), bukan dikarang.
export const normalizePresetMetadata = (value, presetUrl) => {
   if (!value || typeof value !== 'object' || value.ok !== true)
      throw new AmrenderError('Runner gagal membaca preset. Pastikan tautan preset masih aktif.', 'AMRENDER_INSPECT_FAILED')
   const slotCount = Number(value.slotCount)
   const slots = Array.isArray(value.slots) ? value.slots.slice(0, MAX_PRESET_SLOTS).map(slot => {
      const startMs = Number(slot?.startMs)
      return {
         type: slot?.type === 'video' ? 'video' : 'image',
         ...(Number.isFinite(startMs) && startMs >= 0 && startMs <= 10 * 60 * 1000
            ? { startMs: Math.round(startMs) } : {})
      }
   }) : []
   if (!Number.isSafeInteger(slotCount) || slotCount < 1 || slotCount > MAX_PRESET_SLOTS)
      throw new AmrenderError(`Preset punya ${Number.isFinite(slotCount) ? slotCount : '?'} slot media; bot mendukung 1–${MAX_PRESET_SLOTS} slot.`, 'AMRENDER_BAD_SLOTS')
   const xmlFileNameRaw = cleanText(value.xmlFileName, 200)
   const xmlFileName = xmlFileNameRaw && /^[\w.() -]+\.xml$/i.test(xmlFileNameRaw.split('/').at(-1))
      ? xmlFileNameRaw.split('/').at(-1) : null
   const ratios = Array.isArray(value.ratios)
      ? [...new Set(value.ratios.map(cleanRatio).filter(Boolean))].slice(0, 8) : []
   const ccRaw = value.cc && typeof value.cc === 'object' ? value.cc : null
   const cc = ccRaw && typeof ccRaw.has === 'boolean' ? {
      has: ccRaw.has,
      layers: positiveInt(ccRaw.layers, 0, 500),
      coloring: ccRaw.coloring === true
   } : null
   return {
      url: presetUrl,
      title: cleanText(value.title) || 'Preset Alight Motion',
      width: positiveInt(value.width, 0, 10000),
      height: positiveInt(value.height, 0, 10000),
      durationMs: positiveInt(value.durationMs, 0, 10 * 60 * 1000),
      fps: positiveInt(value.fps, 0, 240),
      slotCount,
      slots: slots.length === slotCount ? slots : Array.from({ length: slotCount }, () => ({ type: 'image' })),
      xmlFileName,
      ratios,
      cc,
      hasAudio: typeof value.hasAudio === 'boolean' ? value.hasAudio : null,
      creator: cleanText(value.creator, 80)
   }
}

export const createAmrenderClient = (config, {
   fetchImpl = globalThis.fetch,
   sleep = sleepDefault,
   now = Date.now,
   pollIntervalMs = 10000,
   findRunTimeoutMs = 3 * 60 * 1000
} = {}) => {
   if (!config?.configured)
      throw new AmrenderError('Fitur render belum diatur owner (config amrender).', 'AMRENDER_NOT_CONFIGURED')
   const base = `${GITHUB_API}/repos/${config.owner}/${config.repo}`
   const headers = {
      authorization: `Bearer ${config.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28'
   }

   const apiJson = async (path, { method = 'GET', body, timeoutMs = 30000 } = {}) => {
      let result
      try {
         result = await fetchBuffer(`${base}${path}`, {
            method,
            headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
            body: body ? JSON.stringify(body) : undefined,
            fetchImpl, timeoutMs, maxBytes: MAX_JSON_BYTES, readErrorBody: true
         })
      } catch (error) {
         if (error instanceof AmrenderError) throw error
         throw new AmrenderError('Tidak bisa menghubungi GitHub API. Coba lagi nanti.', 'AMRENDER_GITHUB_NETWORK')
      }
      if (result.status < 200 || result.status >= 300) throw githubError(result.status)
      if (!result.buffer.length) return null
      try { return JSON.parse(result.buffer.toString('utf8')) }
      catch { throw new AmrenderError('Respons GitHub API tidak valid.', 'AMRENDER_GITHUB_BAD_JSON') }
   }

   const dispatch = async inputs => {
      const dispatchedAt = now()
      await apiJson(`/actions/workflows/${encodeURIComponent(config.workflow)}/dispatches`, {
         method: 'POST',
         body: { ref: config.branch, inputs }
      })
      return dispatchedAt
   }

   // workflow_dispatch tidak mengembalikan run id; run ditemukan lewat
   // run-name yang memuat request_id unik + jendela waktu dispatch.
   // Progres bersifat opsional: callback yang melempar (sinkron/async)
   // tidak boleh menggagalkan render.
   const emitProgress = (onProgress, progress) => {
      if (typeof onProgress !== 'function') return
      try {
         const result = onProgress(progress)
         if (result?.catch) result.catch(() => {})
      } catch { /* abaikan */ }
   }

   const phaseOf = run => {
      if (run?.status === 'completed')
         // Sukses belum 'completed' bagi pemanggil: artifact masih diunduh.
         return run.conclusion === 'success' ? 'running' : 'failed'
      if (run?.status === 'in_progress') return 'running'
      return 'queued'
   }

   // Ringkasan step dari jobs run; kegagalan API jobs hanya menghilangkan
   // detail step, bukan menggagalkan penantian run.
   const fetchSteps = async runId => {
      try {
         const data = await apiJson(`/actions/runs/${runId}/jobs?per_page=30`)
         const steps = (Array.isArray(data?.jobs) ? data.jobs : [])
            .flatMap(job => Array.isArray(job?.steps) ? job.steps : [])
         if (!steps.length) return null
         const current = steps.find(step => step?.status === 'in_progress')
         return {
            currentStep: typeof current?.name === 'string' ? current.name.slice(0, 120) : null,
            completedSteps: steps.filter(step => step?.status === 'completed').length,
            totalSteps: steps.length
         }
      } catch { return null }
   }

   const findRun = async (requestId, dispatchedAt, deadline, report) => {
      while (now() < deadline) {
         const data = await apiJson(`/actions/runs?event=workflow_dispatch&branch=${encodeURIComponent(config.branch)}&per_page=100`)
         const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : []
         const run = runs.find(candidate =>
            String(candidate?.name || candidate?.display_title || '').includes(requestId) &&
            Date.parse(candidate?.created_at || '') >= dispatchedAt - 120000)
         if (run?.id) return run
         report({ phase: 'queued', runStatus: 'queued', conclusion: null, currentStep: null, completedSteps: 0, totalSteps: 0 })
         await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - now())))
      }
      throw new AmrenderError('Run render tidak ditemukan di GitHub setelah dispatch. Coba lagi nanti.', 'AMRENDER_RUN_NOT_FOUND')
   }

   const waitRun = async (runId, deadline, onStatus, report) => {
      for (;;) {
         const run = await apiJson(`/actions/runs/${runId}`)
         try { onStatus?.(run) } catch { /* callback lama juga opsional */ }
         const steps = run?.status === 'completed' ? null : await fetchSteps(runId)
         report({
            phase: phaseOf(run),
            runStatus: run?.status || null,
            conclusion: run?.conclusion || null,
            currentStep: steps?.currentStep ?? null,
            completedSteps: steps?.completedSteps ?? 0,
            totalSteps: steps?.totalSteps ?? 0
         })
         if (run?.status === 'completed') {
            if (run.conclusion === 'success') return run
            throw new AmrenderError(`Workflow render di GitHub berakhir dengan status ${run.conclusion || 'gagal'}.`, 'AMRENDER_RUN_FAILED')
         }
         if (now() >= deadline) {
            report({ phase: 'failed', runStatus: run?.status || null, conclusion: null, currentStep: steps?.currentStep ?? null, completedSteps: steps?.completedSteps ?? 0, totalSteps: steps?.totalSteps ?? 0 })
            throw new AmrenderError('Render melewati batas waktu tunggu. Hasilnya mungkin tetap selesai di GitHub, tapi bot berhenti menunggu.', 'AMRENDER_TIMEOUT')
         }
         await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - now())))
      }
   }

   const downloadArtifact = async (runId, requestId) => {
      const data = await apiJson(`/actions/runs/${runId}/artifacts?per_page=30`)
      const artifacts = Array.isArray(data?.artifacts) ? data.artifacts : []
      const artifact = artifacts.find(item => item?.name === `amrender-${requestId}` && !item.expired)
      if (!artifact?.id)
         throw new AmrenderError('Artifact hasil render tidak ditemukan (mungkin sudah kedaluwarsa).', 'AMRENDER_ARTIFACT_MISSING')
      let result
      try {
         // Transport membuang Authorization saat redirect beda origin,
         // jadi signed URL artifact tidak menerima token.
         result = await fetchBuffer(`${base}/actions/artifacts/${artifact.id}/zip`, {
            headers, fetchImpl, timeoutMs: 120000, maxBytes: MAX_ARTIFACT_BYTES, readErrorBody: true
         })
      } catch (error) {
         if (error?.code === 'DOWNLOAD_LIMIT')
            throw new AmrenderError('Hasil render terlalu besar untuk diunduh bot.', 'AMRENDER_ARTIFACT_TOO_LARGE')
         throw new AmrenderError('Gagal mengunduh hasil render dari GitHub.', 'AMRENDER_ARTIFACT_DOWNLOAD')
      }
      if (result.status < 200 || result.status >= 300) throw githubError(result.status)
      return extractArtifactZip(result.buffer)
   }

   // requestId/runId/dispatchedAt boleh diteruskan dari job pemulihan:
   // run yang sudah ter-dispatch sebelum bot restart dilanjutkan polling-nya,
   // bukan di-dispatch ulang. onDispatch/onRunFound memberi tahu pemanggil
   // agar identitas run tercatat persisten sebelum penantian dimulai.
   const runWorkflow = async ({ mode, presetUrl, mediaUrls = [], audioUrl = '', res, fps, timeoutMs, onStatus, onProgress,
      requestId: givenRequestId, runId: givenRunId, dispatchedAt: givenDispatchedAt, onDispatch, onRunFound }) => {
      const requestId = givenRequestId || randomUUID()
      const startedAt = now()
      const deadline = startedAt + timeoutMs
      const report = progress => emitProgress(onProgress, { ...progress, elapsedMs: Math.max(0, now() - startedAt) })
      let run = givenRunId ? { id: givenRunId } : null
      if (!run && givenDispatchedAt) {
         // Kemungkinan dispatch sudah terjadi sebelum restart: cari run-nya
         // dulu sebentar; tidak ketemu = dispatch (ulang) di bawah.
         try {
            run = await findRun(requestId, givenDispatchedAt, Math.min(deadline, now() + 30000), report)
            try { await onRunFound?.(run.id) } catch { /* pencatatan opsional */ }
         } catch (error) {
            if (error?.code !== 'AMRENDER_RUN_NOT_FOUND') throw error
            run = null
         }
      }
      if (!run) {
         report({ phase: 'dispatch', runStatus: null, conclusion: null, currentStep: null, completedSteps: 0, totalSteps: 0 })
         let dispatchedAt
         try {
            dispatchedAt = await dispatch({
               mode,
               preset_url: presetUrl,
               media_urls: JSON.stringify(mediaUrls),
               // Hanya dikirim bila ada audio pengganti, agar workflow
               // lama di repo render (belum kenal input ini) tetap jalan.
               ...(audioUrl ? { audio_url: audioUrl } : {}),
               res: String(res),
               fps: String(fps),
               request_id: requestId
            })
         } catch (error) {
            report({ phase: 'failed', runStatus: null, conclusion: null, currentStep: null, completedSteps: 0, totalSteps: 0 })
            throw error
         }
         try { await onDispatch?.({ requestId, dispatchedAt }) } catch { /* pencatatan opsional */ }
         run = await findRun(requestId, dispatchedAt, Math.min(deadline, now() + findRunTimeoutMs), report)
         try { await onRunFound?.(run.id) } catch { /* pencatatan opsional */ }
      }
      await waitRun(run.id, deadline, onStatus, report)
      report({ phase: 'running', runStatus: 'completed', conclusion: 'success', currentStep: 'Unduh hasil dari GitHub', completedSteps: 0, totalSteps: 0 })
      const files = await downloadArtifact(run.id, requestId)
      report({ phase: 'completed', runStatus: 'completed', conclusion: 'success', currentStep: null, completedSteps: 0, totalSteps: 0 })
      return files
   }

   return {
      async inspectPreset(presetUrl, { timeoutMs = config.inspectTimeoutMs, onProgress, requestId, runId, dispatchedAt, onDispatch, onRunFound } = {}) {
         const files = await runWorkflow({
            mode: 'inspect', presetUrl, res: config.defaultRes, fps: config.fps, timeoutMs, onProgress,
            requestId, runId, dispatchedAt, onDispatch, onRunFound
         })
         return normalizePresetMetadata(parseJsonFile(files['inspect.json'], 'inspect preset'), presetUrl)
      },
      async renderPreset({ presetUrl, mediaUrls, audioUrl = '', res, fps = config.fps, timeoutMs = config.renderTimeoutMs, onStatus, onProgress,
         requestId, runId, dispatchedAt, onDispatch, onRunFound }) {
         const files = await runWorkflow({ mode: 'render', presetUrl, mediaUrls, audioUrl, res, fps, timeoutMs, onStatus, onProgress,
            requestId, runId, dispatchedAt, onDispatch, onRunFound })
         const mp4 = files['amrender_out.mp4']
         if (!mp4?.length)
            throw new AmrenderError('Runner selesai tapi tidak menghasilkan MP4.', 'AMRENDER_NO_MP4')
         if (mp4.length > MAX_MP4_BYTES)
            throw new AmrenderError('Hasil render terlalu besar untuk dikirim bot.', 'AMRENDER_ARTIFACT_TOO_LARGE')
         const render = parseJsonFile(files['render.json'], 'render')
         if (render && render.ok !== true)
            throw new AmrenderError('Runner melaporkan render gagal.', 'AMRENDER_RENDER_FAILED')
         return {
            mp4,
            render: render ? {
               width: positiveInt(render.width, 0, 10000),
               height: positiveInt(render.height, 0, 10000),
               durationSec: Number(render.durationSec) || 0,
               slotsUsed: positiveInt(render.slotsUsed, 0, MAX_PRESET_SLOTS),
               audioReplaced: render.audioReplaced === true,
               audioNote: cleanText(render.audioNote, 200)
            } : null,
            inspect: files['inspect.json'] ? normalizePresetMetadata(parseJsonFile(files['inspect.json'], 'inspect preset'), presetUrl) : null
         }
      }
   }
}
