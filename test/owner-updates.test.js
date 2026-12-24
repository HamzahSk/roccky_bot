import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import {
   applyScriptUpdate,
   downloadScriptUpdate,
   extractUpdateArchive,
   normalizePluginName,
   savePluginFile
} from '../lib/owner-updates.js'

const temporary = async t => {
   const directory = await mkdtemp(join(tmpdir(), 'roccky-owner-updates-'))
   t.after(() => rm(directory, { recursive: true, force: true }))
   return directory
}
const write = async (root, path, content) => {
   const file = join(root, ...path.split('/'))
   await mkdir(join(file, '..'), { recursive: true })
   await writeFile(file, content)
   return file
}
const read = (root, path) => readFile(join(root, ...path.split('/')), 'utf8')
const exists = async (root, path) => Boolean(await stat(join(root, ...path.split('/'))).catch(() => null))
const stagingLeftovers = async root => (await readdir(root)).filter(name => name.startsWith('.updatesc-'))

test('updatesc applies verified files, creates directories and reports unchanged files', async t => {
   const root = await temporary(t)
   await write(root, 'lib/a.js', 'export const a = 1\n')
   await write(root, 'package.json', '{"name":"old"}\n')
   const result = await applyScriptUpdate({
      root,
      files: {
         'lib/a.js': strToU8('export const a = 2\n'),
         'lib/nested/b.js': strToU8('export default { command: ["b"], async run(m) {} }\n'),
         'package.json': strToU8('{"name":"old"}\n')
      }
   })
   assert.deepEqual(result.applied.sort(), ['lib/a.js', 'lib/nested/b.js'])
   assert.deepEqual(result.unchanged, ['package.json'])
   assert.equal(await read(root, 'lib/a.js'), 'export const a = 2\n')
   assert.match(await read(root, 'lib/nested/b.js'), /command/)
   assert.deepEqual(await stagingLeftovers(root), [])
})

test('updatesc rejects traversal and absolute paths before writing anything', async t => {
   const root = await temporary(t)
   await write(root, 'keep.js', 'export const keep = true\n')
   for (const path of ['../evil.js', 'lib/../../evil.js', '/tmp/evil.js', 'C:\\evil.js', 'lib\\..\\evil.js', './evil.js', 'lib//evil.js']) {
      await assert.rejects(
         applyScriptUpdate({ root, files: { 'ok.js': strToU8('export const ok = 1\n'), [path]: strToU8('evil') } }),
         { code: 'UPDATE_PATH_REJECTED' },
         path
      )
      assert.equal(await exists(root, 'ok.js'), false, path)
      assert.equal(await read(root, 'keep.js'), 'export const keep = true\n')
   }
   // A file and a directory with the same path cannot both be applied.
   await assert.rejects(applyScriptUpdate({
      root,
      files: { 'lib': strToU8('file'), 'lib/a.js': strToU8('export const a = 1\n') }
   }), { code: 'UPDATE_PATH_REJECTED' })
   assert.equal(await exists(root, 'lib'), false)
})

test('updatesc never overwrites config, session, database, temp or user media', async t => {
   const root = await temporary(t)
   const protectedFiles = {
      'config.js': 'owner-secret',
      'session/creds.json': 'session-secret',
      'auth/creds.json': 'auth-secret',
      'database.json': 'db',
      'store.json': 'store',
      'temp/scratch.txt': 'temp',
      'media/Image/profile.jpg': 'user-photo',
      'media/Audio/menu-music.mp3': 'user-music',
      '.env': 'env-secret',
      'node_modules/pkg/index.js': 'dep'
   }
   for (const [path, content] of Object.entries(protectedFiles)) await write(root, path, content)
   const result = await applyScriptUpdate({
      root,
      protectedPaths: ['session', 'database.json', 'store.json', 'temp', 'media/Image/profile.jpg', 'media/Audio/menu-music.mp3'],
      files: Object.fromEntries([
         ...Object.keys(protectedFiles).map(path => [path, strToU8('OVERWRITTEN')]),
         // Case variants land on the protected path on case-insensitive
         // filesystems, so they are protected too.
         ['Config.js', strToU8('OVERWRITTEN')],
         ['MEDIA/Image/profile.jpg', strToU8('OVERWRITTEN')],
         ['lib/new.js', strToU8('export const fresh = true\n')]
      ])
   })
   assert.deepEqual(result.applied, ['lib/new.js'])
   assert.deepEqual(result.skipped.sort(),
      [...Object.keys(protectedFiles), 'Config.js', 'MEDIA/Image/profile.jpg'].sort())
   for (const [path, content] of Object.entries(protectedFiles))
      assert.equal(await read(root, path), content, path)
})

test('updatesc verification failure applies nothing and cleans staging', async t => {
   const root = await temporary(t)
   await write(root, 'lib/a.js', 'export const a = 1\n')
   await assert.rejects(applyScriptUpdate({
      root,
      files: {
         'lib/a.js': strToU8('export const a = 2\n'),
         'lib/broken.js': strToU8('export default {\n'),
         'lib/new.js': strToU8('export const fresh = true\n')
      }
   }), /Verifikasi update gagal untuk lib\/broken\.js/)
   assert.equal(await read(root, 'lib/a.js'), 'export const a = 1\n')
   assert.equal(await exists(root, 'lib/broken.js'), false)
   assert.equal(await exists(root, 'lib/new.js'), false)
   assert.deepEqual(await stagingLeftovers(root), [])
   // Invalid JSON (e.g. package.json) is verified too.
   await assert.rejects(applyScriptUpdate({
      root,
      files: { 'package.json': strToU8('{bukan json') }
   }), /JSON tidak valid/)
   assert.equal(await exists(root, 'package.json'), false)
})

test('updatesc rolls back applied files when a later apply step fails', async t => {
   const root = await temporary(t)
   await write(root, 'a.js', 'export const a = 1\n')
   await mkdir(join(root, 'sub'), { recursive: true })
   await write(root, 'sub/keep.txt', 'keep')
   // Sorted apply order: a.js (overwrite), b.js (create), sub (file over an
   // existing directory -> apply fails -> a.js restored, b.js removed).
   await assert.rejects(applyScriptUpdate({
      root,
      files: {
         'a.js': strToU8('export const a = 2\n'),
         'b.js': strToU8('export const b = 1\n'),
         'sub': strToU8('bukan direktori')
      }
   }), /sudah di-rollback \(2 file dipulihkan\)/)
   assert.equal(await read(root, 'a.js'), 'export const a = 1\n')
   assert.equal(await exists(root, 'b.js'), false)
   assert.equal(await read(root, 'sub/keep.txt'), 'keep')
   assert.deepEqual(await stagingLeftovers(root), [])
})

test('updatesc rejects symlink components instead of writing through them', async t => {
   const root = await temporary(t)
   const outside = await temporary(t)
   await write(outside, 'target.txt', 'outside')
   await symlink(outside, join(root, 'link'))
   await write(root, 'real.js', 'export const real = 1\n')
   await symlink(join(outside, 'target.txt'), join(root, 'linked.js'))
   for (const path of ['link/evil.js', 'linked.js']) {
      await assert.rejects(
         applyScriptUpdate({ root, files: { [path]: strToU8('export const evil = true\n') } }),
         { code: 'UPDATE_PATH_REJECTED' },
         path
      )
   }
   assert.equal(await read(outside, 'target.txt'), 'outside')
   assert.equal(await exists(outside, 'evil.js'), false)
})

test('archive extraction validates entry names and skips protected entries', async t => {
   const root = await temporary(t)
   const archive = zipSync({
      'roccky_bot-main/lib/a.js': strToU8('export const a = 1\n'),
      'roccky_bot-main/config.js': strToU8('jangan ditimpa'),
      'roccky_bot-main/media/Image/profile.jpg': strToU8('foto user')
   })
   const { files, skipped } = await extractUpdateArchive(archive, { root })
   assert.deepEqual(files.map(file => file.path), ['lib/a.js'])
   assert.deepEqual(skipped.sort(), ['config.js', 'media/Image/profile.jpg'])

   const traversal = zipSync({ 'roccky_bot-main/../evil.js': strToU8('evil') })
   await assert.rejects(extractUpdateArchive(traversal, { root }), { code: 'UPDATE_PATH_REJECTED' })
   const outsideTop = zipSync({ 'lainnya/evil.js': strToU8('evil') })
   await assert.rejects(extractUpdateArchive(outsideTop, { root }), { code: 'UPDATE_PATH_REJECTED' })
})

test('downloadScriptUpdate uses the bounded transport and rejects non-GitHub sources', async t => {
   const root = await temporary(t)
   await write(root, 'lib/a.js', 'export const a = 1\n')
   const archive = zipSync({
      'roccky_bot-main/lib/a.js': strToU8('export const a = 2\n'),
      'roccky_bot-main/config.js': strToU8('jangan ditimpa')
   })
   const calls = []
   const fetchImpl = async (url, init) => {
      calls.push({ url, init })
      return new Response(archive, { status: 200, headers: { 'content-type': 'application/zip' } })
   }
   const result = await downloadScriptUpdate({
      root,
      url: 'https://github.com/HamzahSk/roccky_bot/archive/refs/heads/main.zip',
      fetchImpl
   })
   assert.deepEqual(result.applied, ['lib/a.js'])
   assert.deepEqual(result.skipped, ['config.js'])
   assert.equal(await read(root, 'lib/a.js'), 'export const a = 2\n')
   assert.equal(calls.length, 1)
   assert.equal(calls[0].init.redirect, 'manual')

   let fetched = false
   await assert.rejects(downloadScriptUpdate({
      root,
      url: 'https://example.test/roccky_bot-main.zip',
      fetchImpl: async () => { fetched = true; return new Response(archive) }
   }), { code: 'UPDATE_SOURCE_REJECTED' })
   assert.equal(fetched, false)
})

test('saveplugin normalizes names and writes atomically inside plugins/', async t => {
   const root = await temporary(t)
   const pluginsRoot = join(root, 'plugins')
   const content = "export default { command: ['halo'], async run(m) { await m.reply('halo') } }\n"
   const bare = await savePluginFile({ pluginsRoot, name: 'halo', content })
   assert.equal(bare.relativePath, 'halo.js')
   assert.equal(await readFile(bare.destination, 'utf8'), content)
   const nested = await savePluginFile({ pluginsRoot, name: 'tools/halo-lagi.js', content })
   assert.equal(nested.relativePath, 'tools/halo-lagi.js')
   assert.equal(await readFile(nested.destination, 'utf8'), content)
   // No temp files are left behind by the atomic write.
   assert.deepEqual((await readdir(pluginsRoot)).sort(), ['halo.js', 'tools'])
   assert.deepEqual(await readdir(join(pluginsRoot, 'tools')), ['halo-lagi.js'])
   assert.equal(normalizePluginName('_chatbot'), '_chatbot.js')
})

test('saveplugin rejects traversal, absolute paths and unsafe names', async t => {
   const root = await temporary(t)
   const pluginsRoot = join(root, 'plugins')
   await mkdir(pluginsRoot, { recursive: true })
   const content = 'export default { async run(m) {} }\n'
   for (const name of ['../evil.js', 'tools/../../evil.js', '/tmp/evil.js', '..\\evil.js', 'tools\\evil.js',
      '.hidden.js', 'tools/.hidden.js', 'evil.txt', 'a b.js', '', '   ', '.js', 'a/b/c/d/e.js', 'evil..js']) {
      await assert.rejects(savePluginFile({ pluginsRoot, name, content }), { code: 'PLUGIN_PATH_REJECTED' }, name)
   }
   assert.deepEqual(await readdir(pluginsRoot), [])
   assert.equal(await exists(root, 'evil.js'), false)
})

test('saveplugin rejects symlink escapes but allows links staying inside plugins/', async t => {
   const root = await temporary(t)
   const outside = await temporary(t)
   const pluginsRoot = join(root, 'plugins')
   await mkdir(join(pluginsRoot, 'tools'), { recursive: true })
   await symlink(outside, join(pluginsRoot, 'escape'))
   await symlink(join(pluginsRoot, 'tools'), join(pluginsRoot, 'inside'))
   const content = 'export default { async run(m) {} }\n'
   await assert.rejects(
      savePluginFile({ pluginsRoot, name: 'escape/evil.js', content }),
      { code: 'PLUGIN_PATH_REJECTED' }
   )
   assert.equal(await exists(outside, 'evil.js'), false)
   const saved = await savePluginFile({ pluginsRoot, name: 'inside/ok.js', content })
   assert.equal(await readFile(join(pluginsRoot, 'tools', 'ok.js'), 'utf8'), content)
   assert.match(saved.destination, /inside/)
   // A symlinked destination file is refused rather than replaced.
   await write(outside, 'victim.js', 'victim')
   await symlink(join(outside, 'victim.js'), join(pluginsRoot, 'linked.js'))
   await assert.rejects(
      savePluginFile({ pluginsRoot, name: 'linked.js', content }),
      { code: 'PLUGIN_PATH_REJECTED' }
   )
   assert.equal(await read(outside, 'victim.js'), 'victim')
})

test('saveplugin syntax-checks content before replacing an existing plugin', async t => {
   const root = await temporary(t)
   const pluginsRoot = join(root, 'plugins')
   const working = 'export default { async run(m) {} }\n'
   await savePluginFile({ pluginsRoot, name: 'tools/ok.js', content: working })
   await assert.rejects(
      savePluginFile({ pluginsRoot, name: 'tools/ok.js', content: 'export default {\n' }),
      { code: 'PLUGIN_CONTENT_INVALID' }
   )
   assert.equal(await readFile(join(pluginsRoot, 'tools', 'ok.js'), 'utf8'), working)
   await assert.rejects(
      savePluginFile({ pluginsRoot, name: 'tools/baru.js', content: '   ' }),
      { code: 'PLUGIN_CONTENT_INVALID' }
   )
   assert.equal(await exists(pluginsRoot, 'tools/baru.js'), false)
})

test('owner gate stays on the updatesc and saveplugin handlers', async () => {
   const manageBot = await readFile(new URL('../plugins/owner/manage-bot.js', import.meta.url), 'utf8')
   const managePlugin = await readFile(new URL('../plugins/owner/manage-plugin.js', import.meta.url), 'utf8')
   assert.match(manageBot, /'updatesc'/)
   assert.match(manageBot, /owner: true/)
   assert.match(managePlugin, /'saveplugin'/)
   assert.match(managePlugin, /owner: true/)
})
