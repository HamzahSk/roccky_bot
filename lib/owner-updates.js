import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import vm from 'node:vm'
import { unzip } from 'fflate'
import { fetchBuffer } from './http.js'
import { atomicWrite } from './persistence.js'
import { reportError } from './runtime.js'

// Owner-only file mutation helpers for `updatesc` and `saveplugin`.
//
// updatesc flow: bounded download -> validated extraction -> files staged in
// a temporary directory inside the bot root -> changed JS/JSON verified ->
// applied one file at a time (temp file + rename in the destination
// directory) with a backup of every overwritten file. Any verification or
// apply failure leaves the tree untouched or rolls the applied files back.
// Protected paths (config, session/auth, database/store, temp, user media,
// dotfiles, dependencies) are never overwritten; traversal, absolute paths
// and symlink components abort the whole update instead of being skipped.
//
// saveplugin flow: the requested name is normalized to a `.js` file inside
// the plugins folder (realpath + prefix checked, symlink escapes rejected),
// the content is syntax-checked, then written atomically.

export const MAX_UPDATE_ARCHIVE_BYTES = 64 * 1024 * 1024
const MAX_UPDATE_FILES = 5000
const MAX_UPDATE_FILE_BYTES = 32 * 1024 * 1024
const MAX_UPDATE_TOTAL_BYTES = 256 * 1024 * 1024
const MAX_PLUGIN_BYTES = 1024 * 1024
const VERIFY_CONCURRENCY = 8

// Top-level trees an update must never overwrite. `media/` holds both
// bundled assets and user media (profile/thumbnail/menu music are written
// there by owner commands), so the whole tree is protected; bundled asset
// changes then need a manual deploy instead of updatesc.
const PROTECTED_TOP_LEVEL = new Set([
   'auth', 'config.js', 'logs', 'media', 'node_modules', 'session', 'storage', 'temp'
])
const PROTECTED_BASENAMES = new Set([
   'broadcast.jpg', 'mosque.jpg', 'package-lock.json', 'profile.jpg', 'thumbnail.jpg', 'yarn.lock'
])

const updateError = (message, code = 'UPDATE_REJECTED') => Object.assign(new Error(message), { code })
const pluginError = (message, code = 'PLUGIN_PATH_REJECTED') => Object.assign(new Error(message), { code })
const isInside = (path, root) => path === root || path.startsWith(root + sep)

// Validates one archive/update-relative path. Returns the normalized
// POSIX-style relative path; throws on anything that could escape the root.
export const validateUpdatePath = (value) => {
   if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\') ||
      value.startsWith('/') || /^[A-Za-z]:/.test(value))
      throw updateError(`Path update tidak valid: ${String(value).slice(0, 120)}`, 'UPDATE_PATH_REJECTED')
   const segments = value.split('/')
   if (segments.some(segment => !segment || segment === '.' || segment === '..'))
      throw updateError(`Path update ditolak (traversal): ${value.slice(0, 120)}`, 'UPDATE_PATH_REJECTED')
   return segments.join('/')
}

// Normalizes caller-supplied protected paths (config-derived: auth folder,
// database/store filenames, temp folder, user thumbnail/music) to relative
// POSIX paths under the root. Paths outside the root protect nothing here.
const normalizeProtectedPaths = (root, protectedPaths = []) => {
   const normalized = []
   for (const entry of protectedPaths) {
      if (typeof entry !== 'string' || !entry) continue
      const absolute = resolve(root, entry)
      const rel = relative(root, absolute)
      if (!rel || rel.startsWith('..' + sep) || isAbsolute(rel)) continue
      normalized.push(rel.split(sep).join('/'))
   }
   return normalized
}

const isProtectedPath = (relativePath, protectedPaths) => {
   const segments = relativePath.split('/')
   // Case-insensitive: on a case-insensitive filesystem Config.js or
   // MEDIA/... would land on the protected path anyway.
   const lower = relativePath.toLowerCase()
   if (PROTECTED_TOP_LEVEL.has(segments[0].toLowerCase())) return true
   if (segments.some(segment => segment.startsWith('.'))) return true
   if (PROTECTED_BASENAMES.has(segments.at(-1).toLowerCase())) return true
   return protectedPaths.some(protectedPath => {
      const protectedLower = protectedPath.toLowerCase()
      return lower === protectedLower || lower.startsWith(protectedLower + '/')
   })
}

// Splits validated entries into files to apply and protected files to skip.
// Traversal/absolute paths throw; duplicates throw; caps throw.
const planUpdateEntries = (entries, protectedPaths) => {
   const files = [], skipped = [], seen = new Set()
   let totalBytes = 0
   for (const [rawPath, content] of entries) {
      const path = validateUpdatePath(rawPath)
      if (seen.has(path)) throw updateError(`Arsip update berisi path duplikat: ${path}`, 'UPDATE_PATH_REJECTED')
      seen.add(path)
      if (isProtectedPath(path, protectedPaths)) { skipped.push(path); continue }
      const bytes = content instanceof Uint8Array ? content : new Uint8Array(content)
      if (bytes.length > MAX_UPDATE_FILE_BYTES)
         throw updateError(`File update terlalu besar: ${path}`, 'UPDATE_TOO_LARGE')
      totalBytes += bytes.length
      if (files.length >= MAX_UPDATE_FILES || totalBytes > MAX_UPDATE_TOTAL_BYTES)
         throw updateError('Arsip update melebihi batas jumlah/ukuran file.', 'UPDATE_TOO_LARGE')
      files.push({ path, content: bytes })
   }
   for (const path of seen) {
      const segments = path.split('/')
      for (let depth = 1; depth < segments.length; depth++)
         if (seen.has(segments.slice(0, depth).join('/')))
            throw updateError(`Arsip update berisi path yang bertabrakan file/direktori: ${path}`, 'UPDATE_PATH_REJECTED')
   }
   files.sort((a, b) => a.path.localeCompare(b.path))
   return { files, skipped }
}

const unzipAsync = (data, filter) =>
   new Promise((resolvePromise, reject) => {
      unzip(data, { filter }, (error, files) => error ? reject(error) : resolvePromise(files))
   })

// Extracts a GitHub-style archive (`<repo>-<branch>/...`) into memory after
// validating every entry name. Protected entries are not even decompressed.
// A symlink entry in a zip is just a regular entry whose content is the
// target path; nothing here ever creates a symlink from archive data.
export const extractUpdateArchive = async (buffer, { topPath = 'roccky_bot-main/', root = process.cwd(), protectedPaths = [] } = {}) => {
   const protectedList = normalizeProtectedPaths(resolve(root), protectedPaths)
   const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
   let filterError = null, fileCount = 0, totalBytes = 0
   const skippedProtected = []
   const files = await unzipAsync(data, (entry) => {
      try {
         if (entry.name.endsWith('/')) { validateUpdatePath(entry.name.slice(0, -1)); return false }
         if (!entry.name.startsWith(topPath)) {
            validateUpdatePath(entry.name)
            throw updateError(`Arsip update tidak terduga (di luar ${topPath}): ${entry.name.slice(0, 120)}`, 'UPDATE_PATH_REJECTED')
         }
         const path = validateUpdatePath(entry.name.slice(topPath.length))
         if (isProtectedPath(path, protectedList)) { skippedProtected.push(path); return false }
         fileCount++
         totalBytes += entry.originalSize || 0
         if (fileCount > MAX_UPDATE_FILES || (entry.originalSize || 0) > MAX_UPDATE_FILE_BYTES || totalBytes > MAX_UPDATE_TOTAL_BYTES)
            throw updateError('Arsip update melebihi batas jumlah/ukuran file.', 'UPDATE_TOO_LARGE')
         return true
      } catch (error) {
         // fflate may swallow filter throws; remember and rethrow below.
         filterError = error
         return false
      }
   })
   if (filterError) throw filterError
   const entries = Object.entries(files).map(([name, content]) => [name.slice(topPath.length), content])
   const { files: planned, skipped } = planUpdateEntries(entries, protectedList)
   return { files: planned, skipped: [...skippedProtected, ...skipped] }
}

// --- Syntax verification -------------------------------------------------
// Parse only, never execute: staged code must not run before it is applied.
// Bun exposes vm.SourceTextModule; Node needs --experimental-vm-modules for
// it, so under Node we spawn `node --check` (the same check scripts/check.mjs
// uses). Never spawn process.execPath under Bun: `bun --check` executes the
// file. If no Node binary is available under Bun, verification fails closed.
const checkWithNode = (file) =>
   new Promise((resolvePromise, reject) => {
      const executable = typeof Bun === 'undefined' ? process.execPath : 'node'
      const child = spawn(executable, ['--check', file], { stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk })
      child.on('error', error => reject(updateError(
         `Verifikasi sintaks tidak tersedia (${error.code || error.message}); update dibatalkan.`,
         'UPDATE_VERIFY_UNAVAILABLE')))
      child.on('close', code => code === 0
         ? resolvePromise()
         : reject(Object.assign(new SyntaxError(stderr.trim().split('\n').at(-1) || 'Syntax error'), { code: 'UPDATE_SYNTAX' })))
   })

export const assertJavaScriptSyntax = async (source, label = 'file.js') => {
   const code = Buffer.isBuffer(source) ? source.toString('utf8') : String(source)
   const isCommonJs = label.endsWith('.cjs')
   if (!isCommonJs && typeof vm.SourceTextModule === 'function') {
      try { new vm.SourceTextModule(code) }
      catch (error) { throw Object.assign(error, { code: 'UPDATE_SYNTAX' }) }
      return
   }
   if (isCommonJs) {
      try { new vm.Script(code) }
      catch (error) { throw Object.assign(error, { code: 'UPDATE_SYNTAX' }) }
      return
   }
   const directory = await mkdtemp(join(tmpdir(), 'roccky-syntax-'))
   try {
      await writeFile(join(directory, 'package.json'), '{"type":"module"}')
      const file = join(directory, 'check.js')
      await writeFile(file, code)
      await checkWithNode(file)
   } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}) }
}

const assertStagedFileSyntax = async (stagedPath, relativePath) => {
   if (/\.(?:js|mjs|cjs)$/.test(relativePath))
      await assertJavaScriptSyntax(await readFile(stagedPath), relativePath)
   else if (relativePath.endsWith('.json')) {
      try { JSON.parse(await readFile(stagedPath, 'utf8')) }
      catch { throw updateError(`JSON tidak valid dalam update: ${relativePath}`, 'UPDATE_SYNTAX') }
   }
}

// Rejects when any existing component of destination (below root) is a
// symlink: writing through it could land outside the root or inside a
// protected tree even though the logical path looks safe.
const assertNoSymlinkComponents = async (root, relativePath) => {
   let current = root
   for (const segment of relativePath.split('/')) {
      current = join(current, segment)
      const info = await lstat(current).catch(error => {
         if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
         throw error
      })
      if (!info) return
      if (info.isSymbolicLink())
         throw updateError(`Path update melewati symlink, ditolak: ${relativePath}`, 'UPDATE_PATH_REJECTED')
      if (!info.isDirectory()) return
   }
}

const writeAtomically = async (destination, content, mode) => {
   const temporary = join(dirname(destination), `.updatesc-${randomUUID()}.tmp`)
   try {
      await writeFile(temporary, content, { flag: 'wx', mode })
      await chmod(temporary, mode)
      await rename(temporary, destination)
   } finally { await unlink(temporary).catch(() => {}) }
}

// Stages, verifies and applies validated update files under root.
// `files` is an array of { path, content } (from extractUpdateArchive) or a
// Map/plain object of relative path -> bytes. Returns applied/unchanged/
// skipped path lists. Throws (after rollback when needed) on any failure.
export const applyScriptUpdate = async ({ root = process.cwd(), files, protectedPaths = [], verifyFile = assertStagedFileSyntax } = {}) => {
   const rootReal = await realpath(resolve(root))
   const entries = Array.isArray(files)
      ? files.map(file => [file.path, file.content])
      : Object.entries(files instanceof Map ? Object.fromEntries(files) : files || {})
   const protectedList = normalizeProtectedPaths(rootReal, protectedPaths)
   const { files: planned, skipped } = planUpdateEntries(entries, protectedList)
   if (!planned.length)
      throw updateError('Arsip update tidak berisi file yang bisa diterapkan.', 'UPDATE_EMPTY')
   for (const file of planned) await assertNoSymlinkComponents(rootReal, file.path)

   const staging = await mkdtemp(join(rootReal, '.updatesc-'))
   const backupRoot = join(staging, '.backup')
   const stagedRoot = join(staging, 'files')
   let keepStaging = false
   try {
      // Stage everything first; nothing in the live tree changes yet.
      await writeFile(join(staging, 'package.json'), '{"type":"module"}')
      for (const file of planned) {
         file.stagedPath = join(stagedRoot, ...file.path.split('/'))
         file.destination = join(rootReal, ...file.path.split('/'))
         if (!isInside(file.destination, rootReal))
            throw updateError(`Path update di luar root: ${file.path}`, 'UPDATE_PATH_REJECTED')
         await mkdir(dirname(file.stagedPath), { recursive: true })
         await writeFile(file.stagedPath, file.content, { flag: 'wx' })
         const existing = await lstat(file.destination).catch(error => {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
            throw error
         })
         file.existing = existing?.isFile() ? existing : null
         file.unchanged = Boolean(file.existing) &&
            file.existing.size === file.content.length &&
            (await readFile(file.destination)).equals(Buffer.from(file.content))
      }
      const changed = planned.filter(file => !file.unchanged)
      // Verify every changed JS/JSON file before applying any of them.
      let cursor = 0, verifyFailure = null
      await Promise.all(Array.from({ length: Math.min(VERIFY_CONCURRENCY, changed.length) }, async () => {
         while (cursor < changed.length && !verifyFailure) {
            const file = changed[cursor++]
            try { await verifyFile(file.stagedPath, file.path) }
            catch (error) { verifyFailure = updateError(
               `Verifikasi update gagal untuk ${file.path}: ${error.message}. Tidak ada file yang diubah.`,
               error.code || 'UPDATE_VERIFY_FAILED') }
         }
      }))
      if (verifyFailure) throw verifyFailure

      // Apply with backups; roll back in reverse order on any failure.
      const applied = [], createdDirectories = []
      try {
         for (const file of changed) {
            await assertNoSymlinkComponents(rootReal, file.path)
            const parent = dirname(file.destination)
            const missing = []
            for (let dir = parent; dir !== rootReal && isInside(dir, rootReal); dir = dirname(dir)) {
               if (await lstat(dir).catch(() => null)) break
               missing.push(dir)
            }
            createdDirectories.push(...missing)
            await mkdir(parent, { recursive: true })
            const current = await lstat(file.destination).catch(error => {
               if (error.code === 'ENOENT') return null
               throw error
            })
            if (current && !current.isFile())
               throw updateError(`Tujuan update bukan file biasa: ${file.path}`, 'UPDATE_APPLY_FAILED')
            file.backupPath = null
            if (current) {
               file.backupPath = join(backupRoot, ...file.path.split('/'))
               await mkdir(dirname(file.backupPath), { recursive: true })
               await copyFile(file.destination, file.backupPath)
            }
            await writeAtomically(file.destination, file.content, current ? current.mode & 0o777 : 0o644)
            applied.push(file)
         }
      } catch (applyError) {
         const rollbackFailures = []
         for (const file of applied.reverse()) {
            try {
               if (file.backupPath)
                  await writeAtomically(file.destination, await readFile(file.backupPath), file.existing?.mode & 0o777 || 0o644)
               else
                  await unlink(file.destination)
            } catch (error) { rollbackFailures.push(file.path); reportError('updatesc rollback', error) }
         }
         for (const directory of createdDirectories.sort((a, b) => b.length - a.length))
            await rmdir(directory).catch(() => {})
         if (rollbackFailures.length) {
            keepStaging = true
            throw updateError(
               `Update gagal (${applyError.message}) dan rollback tidak lengkap untuk: ${rollbackFailures.join(', ')}. ` +
               `Backup dipertahankan di ${backupRoot} untuk pemulihan manual.`,
               'UPDATE_ROLLBACK_FAILED')
         }
         throw updateError(
            `Update gagal dan sudah di-rollback (${applied.length} file dipulihkan): ${applyError.message}`,
            applyError.code || 'UPDATE_APPLY_FAILED')
      }
      return {
         applied: changed.map(file => file.path),
         unchanged: planned.filter(file => file.unchanged).map(file => file.path),
         skipped
      }
   } finally {
      if (!keepStaging) await rm(staging, { recursive: true, force: true }).catch(error => reportError('updatesc staging cleanup', error))
   }
}

// Downloads the update archive through the bounded transport (lib/http.js:
// public-URL + per-hop redirect validation, size cap, timeout) and applies
// it with applyScriptUpdate. Only the project's GitHub archive is accepted;
// redirects may only land on GitHub's archive hosts.
export const downloadScriptUpdate = async ({ root = process.cwd(), url, topPath = 'roccky_bot-main/', protectedPaths = [], fetchImpl } = {}) => {
   const target = new URL(url)
   if (target.protocol !== 'https:' || target.hostname !== 'github.com')
      throw updateError('Sumber update harus arsip HTTPS github.com.', 'UPDATE_SOURCE_REJECTED')
   const { buffer } = await fetchBuffer(target.href, {
      fetchImpl,
      maxBytes: MAX_UPDATE_ARCHIVE_BYTES,
      timeoutMs: 120000,
      validateRedirect: (next) => {
         if (next.protocol !== 'https:' || !['github.com', 'codeload.github.com'].includes(next.hostname))
            throw updateError(`Redirect update ke host tidak dikenal ditolak: ${next.hostname}`, 'UPDATE_SOURCE_REJECTED')
      }
   })
   const { files, skipped } = await extractUpdateArchive(buffer, { topPath, root, protectedPaths })
   const result = await applyScriptUpdate({ root, files, protectedPaths })
   return { ...result, skipped: [...skipped, ...result.skipped] }
}

// --- saveplugin ------------------------------------------------------------

// Normalizes an owner-supplied plugin name to a `.js` path inside the
// plugins folder. Accepts `menu`, `menu.js` and `tools/menu(.js)`; rejects
// absolute paths, traversal, backslashes, dotfiles and unsafe characters.
export const normalizePluginName = (input) => {
   if (typeof input !== 'string' || !input.trim())
      throw pluginError('Nama plugin kosong.')
   const name = input.trim()
   if (name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name))
      throw pluginError(`Nama plugin tidak valid: ${name.slice(0, 120)}`)
   const segments = name.split('/')
   if (segments.length > 4)
      throw pluginError('Path plugin terlalu dalam (maks. 4 tingkat).')
   for (const segment of segments)
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(segment) || segment.includes('..'))
         throw pluginError(`Nama plugin tidak valid: ${name.slice(0, 120)}`)
   let fileName = segments.at(-1)
   if (fileName.endsWith('.js')) fileName = fileName.slice(0, -3)
   else if (fileName.includes('.'))
      throw pluginError('Plugin harus berekstensi .js.')
   if (!fileName)
      throw pluginError(`Nama plugin tidak valid: ${name.slice(0, 120)}`)
   segments[segments.length - 1] = `${fileName}.js`
   return segments.join('/')
}

// Resolves the destination for saveplugin, proving with realpath that the
// existing parent chain stays inside the plugins folder (a symlink pointing
// out is rejected; one pointing elsewhere inside plugins/ is fine). The
// destination itself must not be a symlink or directory.
export const resolvePluginSavePath = async (pluginsRoot, input) => {
   const relativePath = normalizePluginName(input)
   await mkdir(resolve(pluginsRoot), { recursive: true })
   const rootReal = await realpath(resolve(pluginsRoot))
   const destination = join(rootReal, ...relativePath.split('/'))
   if (!isInside(destination, rootReal))
      throw pluginError(`Path plugin di luar folder plugins: ${relativePath}`)
   let ancestor = dirname(destination)
   while (true) {
      const info = await lstat(ancestor).catch(error => {
         if (error.code === 'ENOENT') return null
         throw error
      })
      if (info) {
         if (!info.isDirectory() && !info.isSymbolicLink())
            throw pluginError(`Folder tujuan plugin bukan direktori: ${relativePath}`)
         const ancestorReal = await realpath(ancestor)
         if (!isInside(ancestorReal, rootReal))
            throw pluginError(`Path plugin keluar dari folder plugins lewat symlink: ${relativePath}`)
         if (!(await stat(ancestorReal)).isDirectory())
            throw pluginError(`Folder tujuan plugin bukan direktori: ${relativePath}`)
         break
      }
      if (ancestor === rootReal) break
      ancestor = dirname(ancestor)
   }
   const existing = await lstat(destination).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
      throw error
   })
   if (existing && !existing.isFile())
      throw pluginError(`Tujuan plugin bukan file biasa: ${relativePath}`)
   return { rootReal, destination, relativePath }
}

// Validates and atomically saves plugin source. Syntax is checked before
// anything is written, so a broken plugin never replaces a working one.
export const savePluginFile = async ({ pluginsRoot, name, content }) => {
   if (typeof content !== 'string' || !content.trim())
      throw pluginError('Isi plugin kosong.', 'PLUGIN_CONTENT_INVALID')
   if (Buffer.byteLength(content) > MAX_PLUGIN_BYTES)
      throw pluginError('Isi plugin terlalu besar (maks. 1 MB).', 'PLUGIN_CONTENT_INVALID')
   const { rootReal, destination, relativePath } = await resolvePluginSavePath(pluginsRoot, name)
   try { await assertJavaScriptSyntax(content, relativePath) }
   catch (error) { throw pluginError(`Sintaks plugin tidak valid: ${error.message}`, 'PLUGIN_CONTENT_INVALID') }
   await mkdir(dirname(destination), { recursive: true })
   // Re-check after creating directories: the real parent must still be
   // inside the plugins folder and the destination still a plain file.
   const parentReal = await realpath(dirname(destination))
   if (!isInside(parentReal, rootReal))
      throw pluginError(`Path plugin keluar dari folder plugins lewat symlink: ${relativePath}`)
   const existing = await lstat(destination).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
   })
   if (existing && !existing.isFile())
      throw pluginError(`Tujuan plugin bukan file biasa: ${relativePath}`)
   await atomicWrite(destination, content)
   return { destination, relativePath }
}
