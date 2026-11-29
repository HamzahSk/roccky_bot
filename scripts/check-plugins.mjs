// Offline validation: configuration and imports only, no socket/auth/cloud startup.
import '../config.js'
const { default: loadFunc } = await import('#func')
const { default: loadScrap } = await import('#scrap')
const { scanDirectory, FileCache, ModuleCache, CommandIndex, EventIndex, closeWatchers } = await import('../lib/plugins.js')
const { closeUtilityWatchers } = await import('../lib/directory-loader.js')
try {
   await loadFunc()
   await loadScrap()
   const result = await scanDirectory('plugins', { hotReload: false })
   if (result.failed) throw new Error(`${result.failed} plugin files failed to load`)
   for (const modules of ModuleCache.values()) for (const plugin of modules) {
      for (const name of [...(plugin.command ? [plugin.command].flat() : []), ...(plugin.hidden ? [plugin.hidden].flat() : [])])
         if (CommandIndex.get(name) !== plugin) throw new Error(`Command collision: ${name}`)
   }
   console.log(`Loaded ${FileCache.size} files, ${[...ModuleCache.values()].flat().length} handlers, ${CommandIndex.size} commands/aliases, ${EventIndex.size} events`)
} finally {
   closeWatchers()
   closeUtilityWatchers()
}
