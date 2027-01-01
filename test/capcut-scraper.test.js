import assert from 'node:assert/strict'
import test from 'node:test'

import {
   capcut, capcutAccount, capcutDetail, capcutDownloadNoWatermark, capcutLogin,
   capcutParseCookies, capcutRegisterSendCode, capcutRegisterVerify, capcutRender,
   capcutRenderStatus, capcutSearch, capcutStalkCreator, capcutWorkspace
} from '../lib/scrapers/capcut.js'
import { gptmailCreateInbox, gptmailWaitForCode } from '../lib/scrapers/gptmail.js'

const TID = '7531259721391623477'
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } })
const envelope = data => json({ ret: 0, data })
const mock = routes => {
   const calls = []
   const fetchImpl = async (url, init = {}) => {
      const call = {
         url: String(url), method: init.method || 'GET',
         body: typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : '',
         headers: Object.fromEntries(new Headers(init.headers).entries())
      }
      calls.push(call)
      const route = routes.find(([needle]) => typeof needle === 'function' ? needle(call) : call.url.includes(needle))
      if (!route) return json({ error: 'no mock route' }, 404)
      return typeof route[1] === 'function' ? route[1](call) : route[1]
   }
   return { fetchImpl, calls }
}
const ssr = templateDetail => new Response(
   `<html><script id="__MODERN_ROUTER_DATA__" type="application/json">${JSON.stringify({ loaderData: { page: { templateDetail } } })}</script></html>`,
   { headers: { 'content-type': 'text/html' } })
const detailPage = () => ssr({
   templateId: TID, title: 'Happy Anniversary', desc: 'desc', usageAmount: 100, likeAmount: 10, playAmount: 1000,
   templateDuration: 14855, videoRatio: '9:16', videoWidth: 720, videoHeight: 1280,
   coverUrl: 'https://p16.ibyteimg.com/cover.jpg', videoUrl: 'https://v.ibyteimg.com/preview.mp4',
   capabilityName: ['clipping', 'text'], author: { name: 'Creator One' }
})
const draftJson = JSON.stringify({
   canvas_config: { width: 720, height: 1280, ratio: '9:16' },
   mutable_config: { mutable_materials: [{ id: 'm1', cover_path: 'video/orig.mp4' }, { id: 'm2', cover_path: 'video/clip.mp4' }] },
   materials: {
      videos: [{ id: 'm1', type: 'photo', path: 'video/orig.mp4' }, { id: 'm2', type: 'video', path: 'video/clip.mp4' }],
      texts: [{ id: 't1' }, { id: 't2' }]
   },
   tracks: []
})
const ccItem = (extra = {}) => ({
   id: TID, biz_vip_pay: 0, title: 'Happy Anniversary', duration: 14855, cover_url: 'https://p16.ibyteimg.com/cover.jpg',
   author: { web_uid: '7153509546257744897', unique_id: 'creatorone', name: 'Creator One' },
   draft_parse_info: {
      FileInfo: JSON.stringify([{ Storage: { Uri: 'tos/builtin', Encryption: { SourceMd5: 'aaa111' } }, Path: 'video/orig.mp4' }]),
      TotalDraft: { Draft: draftJson }
   },
   ...extra
})
const session = { cookies: { sessionid: 'sess-secret', passport_csrf_token: 'csrf' } }
const jpeg = () => {
   const buffer = Buffer.alloc(32)
   buffer.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0x64])
   return buffer
}

test('capcut lama: preview dari halaman publik tetap utuh', async () => {
   const api = mock([['/template-detail/', () => detailPage()]])
   const data = await capcut(`https://www.capcut.com/template-detail/${TID}`, api)
   assert.deepEqual(data, {
      id: TID, title: 'Happy Anniversary', uploader: 'Creator One', duration: 14.855,
      thumbnail: 'https://p16.ibyteimg.com/cover.jpg', downloadUrl: 'https://v.ibyteimg.com/preview.mp4', source: 'capcut'
   })
   await assert.rejects(capcut('https://evil.test/template-detail/12345678901', mock([])), { code: 'DOWNLOADER_BAD_URL' }) // kontrak legacy auto-download
})

test('search: seed -> related pageId -> KEP list ternormalisasi', async () => {
   const api = mock([
      ['getSimilarTemplates', () => json({ status: 1000, data: { videoTemplateList: { videoTemplates: [{ templateId: TID }] } } })],
      ['getTemplateRelatedKep', () => json({ status: 1000, data: { pageInfoList: [{ pageID: 'page-1', keyword: 'jj' }] } })],
      ['getKepTemplateList', () => json({
         status: 1000,
         data: {
            hasMore: true, nextCursor: 'cursor-2',
            videoTemplates: [
               { templateId: TID, title: 'JJ Gratis', coverUrl: 'https://p16.ibyteimg.com/a.jpg', templateDuration: 15000, coverWidth: 720, coverHeight: 1280, useCount: 50, likeCount: 5, biz_vip_pay: 0, author: { name: 'A', web_uid: '11111111111' } },
               { templateId: '7531259721391623478', title: 'JJ Pro', biz_vip_pay: 1, author: { name: 'B' } },
               { templateId: 'bukan-id', title: 'buang' }
            ]
         }
      })]
   ])
   const data = await capcutSearch('jedag jedug', api)
   assert.equal(data.nextCursor, 'cursor-2')
   assert.equal(data.pageId, 'page-1')
   assert.equal(data.results.length, 2)
   assert.deepEqual(data.results[0], {
      id: TID, title: 'JJ Gratis', creator: 'A', creatorId: '11111111111', cover: 'https://p16.ibyteimg.com/a.jpg',
      durationMs: 15000, width: 720, height: 1280, uses: 50, likes: 5, free: true, premium: false
   })
   assert.equal(data.results[1].free, false)
   assert.equal(data.results[1].premium, true)
   assert.match(api.calls.at(-1).body, /"cursor":"0"/)
})

test('detail: SSR + cc_web untuk slot dan status gratis', async () => {
   const api = mock([
      ['/template-detail/', () => detailPage()],
      ['multi_get_templates', () => envelope({ templates: [ccItem()] })]
   ])
   const data = await capcutDetail(TID, api)
   assert.equal(data.title, 'Happy Anniversary')
   assert.deepEqual(data.creator, { id: '7153509546257744897', name: 'Creator One', username: 'creatorone' })
   assert.equal(data.ratio, '9:16')
   assert.equal(data.photoSlots, 1)
   assert.equal(data.videoSlots, 1)
   assert.equal(data.textSlots, 2)
   assert.equal(data.free, true)
   assert.equal(data.premium, false)
   assert.equal(data.uses, 100)
   assert.deepEqual(data.capabilities, ['clipping', 'text'])
})

test('download no-watermark: gratis lolos gate, Pro/tidak diketahui ditolak sebelum origin', async () => {
   const feedItem = {
      id: TID, title: 'Happy Anniversary', duration: 14855, cover_url: 'https://p16.ibyteimg.com/cover.jpg',
      origin_video_info: { video_url: 'https://v.ibyteimg.com/origin.mp4?sig=rahasia' },
      sign_info: { json_str: JSON.stringify({ capcut_commerce_info: { need_purchase: false } }) }
   }
   const free = mock([
      ['edit-api-sg.capcut.com', () => envelope({ templates: [ccItem()] })],
      ['feed-api.capcutapi.com', () => envelope({ templates: [feedItem] })]
   ])
   const data = await capcutDownloadNoWatermark(TID, free)
   assert.equal(data.free, true)
   assert.equal(data.downloadUrl, 'https://v.ibyteimg.com/origin.mp4?sig=rahasia')
   assert.equal(data.duration, 14.855)

   for (const item of [ccItem({ biz_vip_pay: 1 }), ccItem({ biz_vip_pay: undefined })]) {
      const gated = mock([
         ['edit-api-sg.capcut.com', () => envelope({ templates: [item] })],
         ['feed-api.capcutapi.com', () => envelope({ templates: [feedItem] })]
      ])
      await assert.rejects(capcutDownloadNoWatermark(TID, gated), error =>
         error.code === 'CAPCUT_PREMIUM_TEMPLATE' && error.name === 'CapcutError' && !error.message.includes('rahasia'))
      assert.equal(gated.calls.some(call => call.url.includes('feed-api')), false, 'origin/feed tidak boleh disentuh untuk Pro')
   }
})

test('stalk kreator: profil + template + statistik relasi', async () => {
   const api = mock([
      ['/lv/v1/web/homepage/profile', () => envelope({ uid: '7153509546257744897', public_id: 'publicid1234567890abcd', name: 'Creator One' })],
      ['/lv/v1/cc_web/homepage/profile/templates', () => envelope({
         templates: [{ id: TID, title: 'Shine', cover_url: 'https://p16.ibyteimg.com/s.jpg', usage_amount: 48, author: { unique_id: 'creatorone', name: 'Creator One' } }]
      })],
      ['feed-api.capcutapi.com', () => envelope({
         user: { uid: '7153509546257744897', unique_id: 'creatorone', relation_info: { statistics: { follower_count: 20, following_count: 32 } } },
         user_statistics: { like_count: 99 }
      })]
   ])
   const data = await capcutStalkCreator('7153509546257744897', api)
   assert.deepEqual(data, {
      id: '7153509546257744897', name: 'Creator One', username: 'creatorone', followers: 20, following: 32, likes: 99,
      templates: [{ id: TID, title: 'Shine', cover: 'https://p16.ibyteimg.com/s.jpg', uses: 48 }]
   })
   await assert.rejects(capcutStalkCreator('usernamebiasa', mock([])), { code: 'CAPCUT_INVALID_INPUT' })
})

test('register send/verify + login: XOR-5, cookie diteruskan, tanpa bocor kredensial', async () => {
   const api = mock([
      ['/login', () => new Response('<html></html>', { headers: { 'set-cookie': 'passport_csrf_token=csrf1; Path=/' } })],
      ['/signup', () => new Response('<html></html>', { headers: { 'set-cookie': 'pre=1; Path=/' } })],
      ['send_code', () => json({ message: 'success', data: { email_ticket: 'ticket-secret' } }, 200, { 'set-cookie': 'sent=1; Path=/' })],
      ['register_verify_login', () => json(
         { message: 'success', data: { user_id_str: '12345678901', name: 'Rocky' } }, 200, { 'set-cookie': 'sessionid=sess123; Path=/' })]
   ])
   const sent = await capcutRegisterSendCode('user@example.com', 'password1', api)
   assert.equal(sent.cookies.passport_csrf_token, 'csrf1')
   assert.equal(sent.cookies.sent, '1')
   assert.equal('email_ticket' in sent, false)
   const sendCall = api.calls.find(call => call.url.includes('send_code'))
   assert.match(sendCall.body, /type=34/)
   assert.equal(sendCall.body.includes('user@example.com'), false)
   assert.equal(sendCall.body.includes('password1'), false)
   assert.equal(sendCall.headers['x-tt-passport-csrf-token'], 'csrf1')

   const verified = await capcutRegisterVerify('user@example.com', 'password1', '654321', '2000-01-01', sent.cookies, api)
   assert.deepEqual(
      { email: verified.email, userId: verified.userId, name: verified.name },
      { email: 'user@example.com', userId: '12345678901', name: 'Rocky' })
   assert.equal(verified.cookies.sessionid, 'sess123')
   const verifyCall = api.calls.find(call => call.url.includes('register_verify_login'))
   assert.equal(verifyCall.body.includes('email_ticket'), false)
   assert.equal(verifyCall.body.includes('password1'), false)
   assert.match(verifyCall.body, /birthday=2000-01-01/)

   const loginApi = mock([
      ['/passport/web/email/login/', () => json(
         { message: 'success', data: { user_id_str: '12345678901', name: 'Rocky' } }, 200, { 'set-cookie': 'sessionid_ss=sess456; Path=/' })],
      ['/login', () => new Response('<html></html>', { headers: { 'set-cookie': 'passport_csrf_token=csrf2; Path=/' } })],
      ['/signup', () => new Response('<html></html>')]
   ])
   const logged = await capcutLogin('user@example.com', 'password1', loginApi)
   assert.equal(logged.cookies.sessionid_ss, 'sess456')
})

test('captcha fail-closed dengan kode CAPCUT_CAPTCHA_REQUIRED', async () => {
   const api = mock([
      ['/login', () => new Response('<html></html>')],
      ['/signup', () => new Response('<html></html>')],
      ['send_code', () => json({ message: 'error', data: { captcha: 'challenge-secret', error_code: 1105 } })]
   ])
   await assert.rejects(capcutRegisterSendCode('user@example.com', 'password1', api), error =>
      error.code === 'CAPCUT_CAPTCHA_REQUIRED' && !error.message.includes('challenge-secret') && !error.message.includes('password1'))
})

test('parse cookies: string + Netscape, domain asing dibuang, session wajib', () => {
   assert.deepEqual(capcutParseCookies('Cookie: sessionid=abc; foo=bar'), { sessionid: 'abc', foo: 'bar' })
   const netscape = [
      '# Netscape HTTP Cookie File',
      '.capcut.com\tTRUE\t/\tTRUE\t9999999999\tsessionid_ss\txyz',
      '.evil.test\tTRUE\t/\tTRUE\t9999999999\tsessionid\tjahat',
      '#HttpOnly_.bytedance.com\tTRUE\t/\tTRUE\t9999999999\tbd=1\tv',
      '.capcut.com\tTRUE\t/\tTRUE\t1000000000\tkedaluwarsa\tlama'
   ].join('\n')
   const parsed = capcutParseCookies(netscape)
   assert.equal(parsed.sessionid_ss, 'xyz')
   assert.equal('sessionid' in parsed, false)
   assert.equal('kedaluwarsa' in parsed, false)
   assert.throws(() => capcutParseCookies('foo=bar'), { code: 'CAPCUT_INVALID_INPUT' })
})

test('account + workspace dari sesi', async () => {
   const api = mock([
      ['account/info/v2', () => json({ message: 'success', data: { user_id_str: '12345678901', name: 'Rocky', email: 'user@example.com', screen_name: 'rocky', country_code: 'ID' } })],
      ['get_user_workspaces', () => envelope({ workspace_infos: [{ workspace_id: '11111111111', space_id: '22222222222' }] })]
   ])
   assert.deepEqual(await capcutAccount(session, api), {
      userId: '12345678901', name: 'Rocky', email: 'user@example.com', screenName: 'rocky', countryCode: 'ID'
   })
   assert.deepEqual(await capcutWorkspace(session, api), { workspaceId: '11111111111', spaceId: '22222222222' })
   await assert.rejects(capcutAccount({ cookies: {} }, mock([])), { code: 'CAPCUT_UNAUTHORIZED' })
})

const renderRoutes = () => [
   ['multi_get_templates', () => envelope({ templates: [ccItem()] })],
   ['prepare_upload_cloud', call => envelope({
      everphoto_user_id: '12345678901', state: 1, service_id: 'svc', upload_domain: 'vod-ap.byteapi.com', upload_id: 'up1',
      security_token: { access_key_id: 'ak', secret_access_key: 'sk', session_token: 'st', current_time: new Date().toISOString() }
   })],
   ['Action=ApplyUploadInner', () => json({ Result: { InnerUploadAddress: { UploadNodes: [{ UploadHost: 'tos-ap.ibyteimg.com', SessionKey: 'sess', StoreInfos: [{ StoreUri: 'bucket/oid123', Auth: 'auth123' }] }] } } })],
   ['tos-ap.ibyteimg.com', () => json({ code: 2000 })],
   ['Action=CommitUploadInner', () => json({ Result: { Results: [{ Uri: 'tos/uri', UriStatus: 2000 }] } })],
   ['create_cloud_asset', () => envelope({ cloud_asset: { asset_id: 'asset1', width: 100, height: 100 } })],
   ['sync_template_asset', () => envelope({ succ_id_list: ['x'] })],
   ['/lv/v1/asset/list', () => envelope({ assets: [{ md5: 'aaa111', size: 123 }] })],
   ['video_draft/save', () => envelope({ package_id: 'pkg1' })],
   ['render_task/create', () => envelope({ task_id: 'task123', miss_materials: false })],
   ['render_task/batch_get', () => envelope({ render_task: { task123: { status: 1, file_id: 'file123', progress: 100 } } })],
   ['asset/detail', () => envelope({ assets: [{ origin_download_link: 'https://cdn.ibyteimg.com/result.mp4?sig=rahasia' }] })],
   ['cdn.ibyteimg.com', () => new Response(new TextEncoder().encode('fake-mp4'), { headers: { 'content-type': 'video/mp4' } })]
]

test('render: urutan upload -> draft -> create -> poll -> download', async () => {
   const api = mock(renderRoutes())
   const phases = []
   let createdTaskId = null, callsAtCreate = -1
   const data = await capcutRender(session, {
      templateId: TID, images: [{ buffer: jpeg(), filename: 'photo.jpg' }],
      workspaceId: '11111111111', spaceId: '22222222222',
      fetchImpl: api.fetchImpl, pollIntervalMs: 1,
      onProgress: phase => phases.push(phase),
      onTaskCreated: taskId => { createdTaskId = taskId; callsAtCreate = api.calls.length }
   })
   assert.equal(data.taskId, 'task123')
   assert.equal(data.fileId, 'file123')
   assert.equal(data.videoBuffer.toString(), 'fake-mp4')
   assert.deepEqual(phases, ['upload', 'draft', 'render', 'download'])
   assert.equal(createdTaskId, 'task123')
   const order = ['prepare_upload_cloud', 'ApplyUploadInner', 'tos-ap.ibyteimg.com', 'CommitUploadInner',
      'create_cloud_asset', 'sync_template_asset', 'video_draft/save', 'render_task/create',
      'render_task/batch_get', 'asset/detail', 'cdn.ibyteimg.com']
      .map(needle => api.calls.findIndex(call => call.url.includes(needle)))
   assert.ok(order.every(index => index >= 0), `semua tahap terpanggil: ${order}`)
   assert.deepEqual(order, [...order].sort((a, b) => a - b), 'urutan tahap render benar')
   assert.ok(order.at(-3) >= callsAtCreate, 'onTaskCreated dipanggil sebelum polling')
   const saveBody = JSON.parse(api.calls.find(call => call.url.includes('video_draft/save')).body)
   assert.match(saveBody.template_data, /video\/photo\.jpg/)
   assert.equal(typeof saveBody.package_assets[0].meta, 'string')
})

test('allowlist upload: byteoversea diterima, host mirip ditolak menyebut hostname', async () => {
   const routesWithHost = host => renderRoutes().map(([needle, handler]) => [
      needle.replace('tos-ap.ibyteimg.com', host),
      needle === 'Action=ApplyUploadInner'
         ? () => json({ Result: { InnerUploadAddress: { UploadNodes: [{ UploadHost: host, SessionKey: 'sess', StoreInfos: [{ StoreUri: 'bucket/oid123', Auth: 'auth123' }] }] } } })
         : handler
   ])
   for (const host of ['tos-d-alisg16-up.byteoversea.com', 'imagex-sg.tosv.com', 'tos-up.bytedanceapi.com', 'vod.byteplusapi.com',
      'imagex-us-east-1.bytevcloudapi.com', 'vas-alisg16.byteoversea.com', 'capcutimg.com', 'capcutvod.com',
      'byteeffecttos-g.com', 'tiktokcdn-eu.com', 'ttwstatic.com', 'capcutstatic-us.com']) {
      const ok = mock(routesWithHost(host))
      const data = await capcutRender(session, {
         templateId: TID, images: [{ buffer: jpeg(), filename: 'photo.jpg' }],
         workspaceId: '11111111111', spaceId: '22222222222', fetchImpl: ok.fetchImpl, pollIntervalMs: 1
      })
      assert.equal(data.videoBuffer.toString(), 'fake-mp4', host)
   }
   for (const host of ['evilbyteoversea.com', 'byteoversea.com.evil.com', 'eviltosv.com', 'tosv.com.evil.com']) {
      const bad = mock(routesWithHost(host))
      await assert.rejects(capcutRender(session, {
         templateId: TID, images: [{ buffer: jpeg(), filename: 'photo.jpg' }],
         workspaceId: '11111111111', spaceId: '22222222222', fetchImpl: bad.fetchImpl, pollIntervalMs: 1
      }), error => error.code === 'CAPCUT_INVALID_INPUT' && error.message.includes(host))
   }
})

test('render Pro ditolak sebelum upload; resumeTaskId hanya polling + unduh', async () => {
   const gated = mock([['multi_get_templates', () => envelope({ templates: [ccItem({ biz_vip_pay: 1 })] })]])
   await assert.rejects(capcutRender(session, {
      templateId: TID, images: [{ buffer: jpeg(), filename: 'photo.jpg' }],
      workspaceId: '11111111111', spaceId: '22222222222', fetchImpl: gated.fetchImpl
   }), { code: 'CAPCUT_PREMIUM_TEMPLATE' })
   assert.equal(gated.calls.some(call => call.url.includes('prepare_upload_cloud')), false)

   const resumed = mock(renderRoutes().slice(10))
   const phases = []
   const data = await capcutRender(session, {
      resumeTaskId: 'task123', workspaceId: '11111111111', spaceId: '22222222222',
      fetchImpl: resumed.fetchImpl, pollIntervalMs: 1, onProgress: phase => phases.push(phase)
   })
   assert.equal(data.videoBuffer.toString(), 'fake-mp4')
   assert.deepEqual(phases, ['render', 'download'])
   assert.deepEqual(resumed.calls.map(call => new URL(call.url).pathname), [
      '/lv/v1/render_task/batch_get', '/lv/v1/asset/detail', '/result.mp4'
   ])
})

test('render status: processing dan success', async () => {
   const processing = mock([['batch_get', () => envelope({ render_task: { task123: { status: 0, progress: 10 } } })]])
   assert.deepEqual(await capcutRenderStatus(session, 'task123', processing),
      { status: 'processing', taskId: 'task123', fileId: null, downloadUrl: null })
   const done = mock(renderRoutes().slice(10, 12))
   const status = await capcutRenderStatus(session, 'task123',
      { ...done, workspaceId: '11111111111', spaceId: '22222222222' })
   assert.equal(status.status, 'success')
   assert.equal(status.fileId, 'file123')
   assert.match(status.downloadUrl, /^https:\/\/cdn\.ibyteimg\.com\//)
})

const gptmailRoutes = (listHandler, detailHandler) => [
   ['/api/domains/public', () => json({ success: true, data: { domains: [{ domain_name: 'example-mail.com', is_active: 1 }] } })],
   ['/api/browser-verification', () => json({ success: true, data: { expires_at: 9999999999 } }, 200, { 'set-cookie': 'gm_browser_verified=1; Path=/' })],
   ['/api/inbox-token', () => json({ success: true, auth: { token: 'inbox-token-secret' }, data: { inbox: { emails: [] } } })],
   ['/api/emails?', listHandler],
   ['/api/email/', detailHandler]
]

test('gptmail: buat inbox dari katalog domain + buka token', async () => {
   const api = mock(gptmailRoutes(() => json({ success: true, data: { emails: [] } }), () => json({ success: true, data: {} })))
   const { email } = await gptmailCreateInbox(api)
   assert.match(email, /^temp[0-9a-f]+@example-mail\.com$/)
   const tokenCall = api.calls.find(call => call.url.includes('inbox-token'))
   assert.match(tokenCall.headers.cookie, /gm_browser_verified=1/)
   assert.match(tokenCall.body, /example-mail\.com/)
})

test('gptmail: polling daftar + detail, ekstrak OTP CapCut 6 digit', async () => {
   let lists = 0
   const api = mock(gptmailRoutes(
      () => json({
         success: true,
         data: {
            emails: lists++ === 0 ? [] : [{
               id: 'mail1', subject: 'CapCut verification', from_address: 'noreply@capcut.com',
               timestamp: Math.floor(Date.now() / 1000)
            }]
         }
      }),
      () => json({ success: true, data: { subject: 'CapCut verification', text_content: 'Your CapCut verification code is 654321. It expires in 10 minutes.' } })
   ))
   const code = await gptmailWaitForCode('tempabc@example-mail.com', { ...api, timeoutMs: 5000, pollIntervalMs: 1, since: Date.now() - 60000 })
   assert.equal(code, '654321')
   const listCall = api.calls.find(call => call.url.includes('/api/emails?'))
   assert.equal(listCall.headers['x-inbox-token'], 'inbox-token-secret')
})

test('gptmail: kode ambigu tanpa konteks tidak ditebak, timeout jujur', async () => {
   const api = mock(gptmailRoutes(
      () => json({ success: true, data: { emails: [{ id: 'mail1', subject: 'Receipt', timestamp: Math.floor(Date.now() / 1000) }] } }),
      () => json({ success: true, data: { subject: 'Receipt', text_content: 'Order 111111 and reference 222222 for your purchase.' } })
   ))
   await assert.rejects(
      gptmailWaitForCode('tempabc@example-mail.com', { ...api, timeoutMs: 250, pollIntervalMs: 10 }),
      error => error.code === 'GPTMAIL_TIMEOUT' && !error.message.includes('111111') && !error.message.includes('inbox-token-secret'))
})
