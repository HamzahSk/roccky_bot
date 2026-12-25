import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import {
   AmrenderError, amrenderConfig, createAmrenderClient, estimateRenderSeconds,
   extractArtifactZip, normalizePresetMetadata, normalizeRepo, validatePresetUrl
} from '../lib/amrender.js'

const TOKEN = 'github_pat_FAKE-TEST-TOKEN-0123456789'
const config = () => amrenderConfig({ githubToken: TOKEN, repo: 'HamzahSk/render-repo' })
const PRESET = 'https://alightcreative.com/am/share/u/abc/p/xyz'
const inspectJson = {
   ok: true, url: PRESET, title: 'PRESET JJ', width: 1080, height: 1920,
   durationMs: 26400, fps: 60, slotCount: 2,
   slots: [{ index: 1, type: 'image' }, { index: 2, type: 'video' }]
}

test('normalizeRepo menerima owner/repo, URL, dan SSH', () => {
   assert.deepEqual(normalizeRepo('HamzahSk/render'), { owner: 'HamzahSk', repo: 'render' })
   assert.deepEqual(normalizeRepo('https://github.com/HamzahSk/render.git'), { owner: 'HamzahSk', repo: 'render' })
   assert.deepEqual(normalizeRepo('https://github.com/HamzahSk/render/actions'), { owner: 'HamzahSk', repo: 'render' })
   assert.deepEqual(normalizeRepo('git@github.com:HamzahSk/render.git'), { owner: 'HamzahSk', repo: 'render' })
   assert.equal(normalizeRepo('https://evil.example/HamzahSk/render'), null)
   assert.equal(normalizeRepo('bukan-repo'), null)
   assert.equal(normalizeRepo(''), null)
})

test('amrenderConfig: placeholder/kosong = belum dikonfigurasi, nilai dinormalisasi', () => {
   assert.equal(amrenderConfig(undefined).configured, false)
   assert.deepEqual(amrenderConfig({}).missing, ['githubToken', 'repo'])
   assert.equal(amrenderConfig({ githubToken: 'ganti-dengan-token-anda-123456', repo: 'a/b' }).configured, false)
   const cfg = amrenderConfig({
      githubToken: TOKEN, repo: 'https://github.com/HamzahSk/render',
      defaultRes: 2000, maxRes: 1080, fps: 999, workflow: 'jahat.yml; rm', branch: 'dev'
   })
   assert.equal(cfg.configured, true)
   assert.equal(cfg.owner, 'HamzahSk')
   assert.equal(cfg.defaultRes, 1080)
   assert.equal(cfg.fps, 60)
   assert.equal(cfg.workflow, 'amrender.yml')
   assert.equal(cfg.branch, 'dev')
})

test('validatePresetUrl hanya host Alight resmi HTTPS', () => {
   assert.equal(validatePresetUrl('https://alight.link/abc'), 'https://alight.link/abc')
   assert.equal(validatePresetUrl(PRESET), PRESET)
   for (const bad of ['http://alight.link/abc', 'https://evil.example/abc',
      'https://alight.link.evil.example/abc', 'bukan url', ''])
      assert.throws(() => validatePresetUrl(bad), AmrenderError, bad)
})

test('estimateRenderSeconds mengikuti pengukuran 1080p', () => {
   assert.equal(estimateRenderSeconds(26400, 1080), 404)
   assert.ok(estimateRenderSeconds(26400, 720) < 200)
})

test('normalizePresetMetadata memvalidasi bentuk dan slot', () => {
   const meta = normalizePresetMetadata(inspectJson, PRESET)
   assert.equal(meta.slotCount, 2)
   assert.deepEqual(meta.slots, [{ type: 'image' }, { type: 'video' }])
   // inspect.json lama tanpa field lengkap: tetap valid, field null.
   assert.equal(meta.xmlFileName, null)
   assert.deepEqual(meta.ratios, [])
   assert.equal(meta.cc, null)
   assert.equal(meta.hasAudio, null)
   assert.equal(meta.creator, null)
   assert.throws(() => normalizePresetMetadata({ ok: false }, PRESET), AmrenderError)
   assert.throws(() => normalizePresetMetadata({ ...inspectJson, slotCount: 99 }, PRESET), AmrenderError)
})

test('extractArtifactZip mengambil file hasil dan menolak traversal', async () => {
   const zip = zipSync({
      'inspect.json': strToU8(JSON.stringify(inspectJson)),
      'amrender_out.mp4': new Uint8Array([0, 1, 2, 3]),
      'lain.txt': strToU8('abaikan')
   })
   const files = await extractArtifactZip(Buffer.from(zip))
   assert.deepEqual(Object.keys(files).sort(), ['amrender_out.mp4', 'inspect.json'])
   const evil = zipSync({ '../amrender_out.mp4': new Uint8Array([1]) })
   await assert.rejects(extractArtifactZip(Buffer.from(evil)), /path tidak aman/)
   await assert.rejects(extractArtifactZip(Buffer.from('bukan zip')), AmrenderError)
})

// Mock GitHub API: dispatch -> run muncul -> completed -> artifact zip.
// Mencatat header tiap request untuk membuktikan token hanya ke api.github.com.
const mockGithub = ({ conclusion = 'success', dispatchStatus = 204 } = {}) => {
   const calls = []
   let requestId = null
   const zip = Buffer.from(zipSync({
      'inspect.json': strToU8(JSON.stringify(inspectJson)),
      'render.json': strToU8(JSON.stringify({ ok: true, width: 608, height: 1080, durationSec: 26.4, slotsUsed: 2 })),
      'amrender_out.mp4': new Uint8Array([9, 9, 9])
   }))
   const json = (status, value) => new Response(value == null ? null : JSON.stringify(value), {
      status, headers: { 'content-type': 'application/json' }
   })
   const fetchImpl = async (url, init = {}) => {
      const headers = new Headers(init.headers)
      calls.push({ url: String(url), method: init.method || 'GET', authorization: headers.get('authorization') })
      const path = new URL(url).pathname
      if (path.endsWith('/dispatches')) {
         requestId = JSON.parse(init.body).inputs.request_id
         return json(dispatchStatus, dispatchStatus === 204 ? null : { message: 'nope' })
      }
      if (path.endsWith('/actions/runs'))
         return json(200, { workflow_runs: [{ id: 42, name: `amrender ${requestId}`, created_at: new Date().toISOString() }] })
      if (path.endsWith('/actions/runs/42'))
         return json(200, { id: 42, status: 'completed', conclusion })
      if (path.endsWith('/actions/runs/42/artifacts'))
         return json(200, { artifacts: [{ id: 7, name: `amrender-${requestId}`, expired: false }] })
      if (path.endsWith('/actions/artifacts/7/zip'))
         return new Response(null, { status: 302, headers: { location: 'https://storage.example/signed.zip?sig=abc' } })
      if (String(url).startsWith('https://storage.example/'))
         return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip' } })
      return json(404, { message: 'not found' })
   }
   return { calls, fetchImpl }
}

test('client inspect: dispatch, temukan run via request_id, unduh artifact', async () => {
   const { calls, fetchImpl } = mockGithub()
   const client = createAmrenderClient(config(), { fetchImpl, sleep: async () => {}, pollIntervalMs: 1 })
   const meta = await client.inspectPreset(PRESET)
   assert.equal(meta.title, 'PRESET JJ')
   assert.equal(meta.slotCount, 2)
   const storage = calls.find(call => call.url.startsWith('https://storage.example/'))
   assert.ok(storage, 'redirect artifact diikuti')
   assert.equal(storage.authorization, null, 'token tidak dikirim ke host artifact')
   for (const call of calls.filter(c => c.url.startsWith('https://api.github.com')))
      assert.equal(call.authorization, `Bearer ${TOKEN}`)
})

test('client render mengembalikan MP4 dan metadata render', async () => {
   const { fetchImpl } = mockGithub()
   const client = createAmrenderClient(config(), { fetchImpl, sleep: async () => {}, pollIntervalMs: 1 })
   const result = await client.renderPreset({
      presetUrl: PRESET, mediaUrls: ['https://uguu.example/a.jpg'], res: 720
   })
   assert.deepEqual([...result.mp4], [9, 9, 9])
   assert.equal(result.render.height, 1080)
})

test('client memetakan error GitHub tanpa membocorkan token', async () => {
   for (const [status, pattern] of [[401, /401\/403/], [404, /tidak ditemukan/], [422, /422/]]) {
      const { fetchImpl } = mockGithub({ dispatchStatus: status })
      const client = createAmrenderClient(config(), { fetchImpl, sleep: async () => {}, pollIntervalMs: 1 })
      await assert.rejects(client.inspectPreset(PRESET), error => {
         assert.match(error.message, pattern)
         assert.ok(!error.message.includes(TOKEN))
         return true
      })
   }
})

test('client run gagal dan timeout dilaporkan jujur', async () => {
   const failed = mockGithub({ conclusion: 'failure' })
   const client = createAmrenderClient(config(), { fetchImpl: failed.fetchImpl, sleep: async () => {}, pollIntervalMs: 1 })
   await assert.rejects(client.inspectPreset(PRESET), /status failure/)

   let clock = 0
   const hanging = mockGithub()
   const hangingFetch = async (url, init) => {
      if (new URL(url).pathname.endsWith('/actions/runs/42'))
         return new Response(JSON.stringify({ id: 42, status: 'in_progress' }), { status: 200 })
      return hanging.fetchImpl(url, init)
   }
   const timeoutClient = createAmrenderClient(config(), {
      fetchImpl: hangingFetch, sleep: async ms => { clock += ms }, now: () => clock, pollIntervalMs: 1000
   })
   await assert.rejects(timeoutClient.inspectPreset(PRESET, { timeoutMs: 2500 }), /batas waktu/)
})

test('onProgress: fase dispatch→queued→running(step aktif)→completed', async () => {
   const base = mockGithub()
   let listCalls = 0, runCalls = 0
   const fetchImpl = async (url, init) => {
      const path = new URL(url).pathname
      if (path.endsWith('/actions/runs') && ++listCalls === 1)
         return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 })
      if (path.endsWith('/actions/runs/42/jobs'))
         return new Response(JSON.stringify({ jobs: [{ steps: [
            { name: 'Install ffmpeg + library EGL/GLES + xvfb (render headless)', status: 'completed' },
            { name: 'Render MP4', status: 'in_progress' },
            { name: 'Upload hasil', status: 'queued' }
         ] }] }), { status: 200 })
      if (path.endsWith('/actions/runs/42') && ++runCalls === 1)
         return new Response(JSON.stringify({ id: 42, status: 'in_progress' }), { status: 200 })
      return base.fetchImpl(url, init)
   }
   const events = []
   const client = createAmrenderClient(config(), { fetchImpl, sleep: async () => {}, pollIntervalMs: 1 })
   await client.renderPreset({
      presetUrl: PRESET, mediaUrls: ['https://uguu.example/a.jpg'], res: 720,
      onProgress: progress => events.push(progress)
   })
   assert.deepEqual(events.map(e => e.phase), ['dispatch', 'queued', 'running', 'running', 'running', 'completed'])
   const running = events[2]
   assert.equal(running.currentStep, 'Render MP4')
   assert.equal(running.completedSteps, 1)
   assert.equal(running.totalSteps, 3)
   assert.ok(events.every(e => Number.isFinite(e.elapsedMs)))
})

test('onProgress: jobs API gagal dan callback melempar tidak menggagalkan render', async () => {
   const base = mockGithub()
   const fetchImpl = async (url, init) => {
      if (new URL(url).pathname.endsWith('/jobs'))
         return new Response(JSON.stringify({ message: 'boom' }), { status: 500 })
      return base.fetchImpl(url, init)
   }
   const client = createAmrenderClient(config(), { fetchImpl, sleep: async () => {}, pollIntervalMs: 1 })
   const result = await client.renderPreset({
      presetUrl: PRESET, mediaUrls: ['https://uguu.example/a.jpg'], res: 720,
      onProgress: () => { throw new Error('callback rusak') }
   })
   assert.deepEqual([...result.mp4], [9, 9, 9])
})


test('normalizePresetMetadata: field lengkap divalidasi + dibatasi', () => {
   const meta = normalizePresetMetadata({
      ...inspectJson,
      xmlFileName: 'folder/preset jj.xml', ratios: ['9:16', '9/16', 'jahat', '1:1'],
      cc: { has: true, layers: 3, coloring: true }, hasAudio: true, creator: 'rnzdzy',
      slots: [{ type: 'image', startMs: 0 }, { type: 'video', startMs: 10900 }]
   }, PRESET)
   assert.equal(meta.xmlFileName, 'preset jj.xml')
   assert.deepEqual(meta.ratios, ['9:16', '1:1'])
   assert.deepEqual(meta.cc, { has: true, layers: 3, coloring: true })
   assert.equal(meta.hasAudio, true)
   assert.equal(meta.creator, 'rnzdzy')
   assert.equal(meta.slots[1].startMs, 10900)
   const bad = normalizePresetMetadata({
      ...inspectJson, xmlFileName: 'jahat.exe', cc: { has: 'ya' }, hasAudio: 'ada',
      slots: [{ type: 'image', startMs: -5 }, { type: 'video', startMs: 'x' }]
   }, PRESET)
   assert.equal(bad.xmlFileName, null)
   assert.equal(bad.cc, null)
   assert.equal(bad.hasAudio, null)
   assert.deepEqual(bad.slots, [{ type: 'image' }, { type: 'video' }])
})

test('estimateRenderSeconds: fps 60 lebih lama dari 30', () => {
   assert.ok(estimateRenderSeconds(26400, 1080, 60) > estimateRenderSeconds(26400, 1080, 30))
})
