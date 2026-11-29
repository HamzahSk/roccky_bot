import { readdir, readFile, stat } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { isBuiltin } from 'node:module'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const files = []
const walk = async directory => {
   for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`
      if (entry.isDirectory()) await walk(file)
      else if (/\.(?:m?js|cjs)$/.test(file)) files.push(file)
   }
}
for (const directory of ['lib', 'plugins', 'scripts', 'test']) await walk(directory)
for (const entry of await readdir('.')) if (/\.(?:m?js|cjs)$/.test(entry)) files.push(entry)
let failures = 0
for (const file of files) {
   const checked = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
   if (checked.status !== 0) { console.error(checked.stderr); failures++ }
   const code = await readFile(file, 'utf8')
   // Literal imports only; runtime plugin/utility discovery is exercised separately.
   const imports = code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)['"]([^'"\n]+)['"]/gm)
   for (const [, specifier] of imports) {
      if (specifier.startsWith('.') || specifier.startsWith('#')) {
         const target = specifier.startsWith('#') ? pkg.imports[specifier] : resolve(dirname(file), specifier)
         if (!target || !(await stat(target).catch(() => null))?.isFile()) {
            console.error(`${file}: unresolved ${specifier}`); failures++
         }
      } else if (!isBuiltin(specifier)) {
         const dependency = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
         if (!pkg.dependencies[dependency] && !pkg.devDependencies?.[dependency]) {
            console.error(`${file}: undeclared dependency ${dependency}`); failures++
         }
      }
   }
}
console.log(`Checked syntax and literal imports in ${files.length} files; ${failures} failures`)
process.exitCode = failures ? 1 : 0
