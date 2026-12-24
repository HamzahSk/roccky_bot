import { createRequire } from 'node:module'
import { watch } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { positiveInt, reportError, withTimeout } from './runtime.js'

export const FileCache = new Map()
export const ModuleCache = new Map()
export const CommandIndex = new Map()
export const EventIndex = new Set()
export let registryRevision = 0
const watchers = new Map(), changes = new Map()
const require = createRequire(import.meta.url)
const array = value => value == null ? [] : Array.isArray(value) ? value : [value]
const commands = module => [...array(module.command), ...array(module.hidden)]

export const validatePlugin = plugin => {
   if (!plugin || typeof plugin !== 'object' || typeof plugin.run !== 'function')
      throw new TypeError('Plugin must be an object with run(m, context)')
   const normalized = { ...plugin }
   for (const field of ['command', 'hidden']) {
      if (plugin[field] == null) continue
      const values = array(plugin[field])
      if (!values.length || values.some(value => typeof value !== 'string' || !value.trim() || /\s/.test(value.trim())))
         throw new TypeError(`Invalid plugin ${field}`)
      const names = [...new Set(values.map(value => value.trim().toLowerCase()))]
      normalized[field] = Array.isArray(plugin[field]) ? names : names[0]
   }
   if (normalized.hidden && !normalized.command) throw new TypeError('Aliases require a command')
   for (const field of ['owner', 'partner', 'premium', 'group', 'private', 'admin', 'botAdmin'])
      if (plugin[field] !== undefined && typeof plugin[field] !== 'boolean') throw new TypeError(`Invalid plugin ${field}`)
   for (const field of ['limit', 'energy'])
      if (plugin[field] !== undefined && typeof plugin[field] !== 'boolean' && !(typeof plugin[field] === 'number' && Number.isFinite(plugin[field]) && plugin[field] >= 0))
         throw new TypeError(`Invalid plugin ${field}`)
   if (plugin.category !== undefined && (typeof plugin.category !== 'string' || !plugin.category.trim())) throw new TypeError('Invalid plugin category')
   for (const field of ['onConnect', 'onDisconnect'])
      if (plugin[field] !== undefined && typeof plugin[field] !== 'function') throw new TypeError(`Invalid plugin ${field}`)
   return normalized
}

export const indexModule = module => {
   if (module.command) for (const command of commands(module)) {
      if (CommandIndex.has(command) && CommandIndex.get(command) !== module) {
         console.warn(`[Plugins] Duplicate command skipped: ${command}`)
         continue
      }
      CommandIndex.set(command, module)
   }
   else EventIndex.add(module)
   registryRevision++
}
export const unindexModule = file => {
   file = resolve(file)
   FileCache.delete(file)
   for (const module of array(ModuleCache.get(file))) {
      for (const command of commands(module)) if (CommandIndex.get(command) === module) CommandIndex.delete(command)
      EventIndex.delete(module)
   }
   ModuleCache.delete(file)
   registryRevision++
}
export const loadModule = async (file, reload = false) => {
   file = resolve(file)
   try {
      const url = pathToFileURL(resolve(file))
      if (reload) {
         if (typeof Bun !== 'undefined') delete require.cache[resolve(file)]
         url.searchParams.set('update', String(++registryRevision))
      }
      const mod = await import(url.href)
      const modules = array(mod.default).map(validatePlugin)
      if (!modules.length) throw new TypeError('Plugin must have a default export')
      const info = await stat(file)
      // Keep the previous working plugin if import/validation failed.
      unindexModule(file)
      ModuleCache.set(file, modules)
      modules.forEach(indexModule)
      FileCache.set(file, { mtimeMs: info.mtimeMs, size: info.size })
      return true
   } catch (error) { reportError(`Plugin load ${file}`, error); return false }
}
export const scanDirectory = async (directory, { hotReload = global.hotReload === true } = {}) => {
   directory = resolve(directory)
   const result = { loaded: 0, failed: 0 }
   const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
   for (const entry of entries) {
      const file = join(directory, entry.name)
      if (entry.isDirectory()) {
         const nested = await scanDirectory(file, { hotReload })
         result.loaded += nested.loaded; result.failed += nested.failed
      }
      else if (entry.isFile() && file.endsWith('.js') && !FileCache.has(file)) {
         if (await loadModule(file)) result.loaded++
         else result.failed++
      }
   }
   if (hotReload && !watchers.has(directory)) {
      const watcher = watch(directory, (_event, name) => {
         if (!name?.endsWith('.js')) return
         const file = join(directory, name)
         clearTimeout(changes.get(file))
         changes.set(file, setTimeout(() => {
            changes.delete(file)
            void handleChange(file).catch(error => reportError('Plugin watcher', error))
         }, 500))
      })
      watcher.on('error', error => reportError('Plugin watcher', error))
      watchers.set(directory, watcher)
   }
   return result
}
const handleChange = async file => {
   try {
      const info = await stat(file)
      if (info.isFile()) await loadModule(file, true)
   } catch (error) {
      if (error.code !== 'ENOENT') throw error
      FileCache.delete(file)
      unindexModule(file)
   }
}
export const closeWatchers = () => {
   for (const watcher of watchers.values()) watcher.close()
   for (const timer of changes.values()) clearTimeout(timer)
   watchers.clear(); changes.clear()
}

export const pluginLifecycle = async (event, sock) => {
   const modules = new Set([...ModuleCache.values()].flatMap(array))
   const timeoutMs = positiveInt(global.lifecycleTimeoutMs, 10000, 60000)
   // Hooks run concurrently, each time-bounded and isolated: one hung or
   // failing plugin cannot delay reconnect/shutdown or starve the others.
   const results = await Promise.allSettled([...modules]
      .filter(module => typeof module[event] === 'function')
      .map(module => withTimeout(() => module[event](sock), timeoutMs, `Plugin ${event}`)))
   for (const result of results)
      if (result.status === 'rejected') reportError(`Plugin ${event}`, result.reason)
   return results
}
