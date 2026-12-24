import { open, readFile, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'

// Single-instance lock for one auth folder + database pair. Two workers on
// the same session/database corrupt both, so the second must refuse to
// start. The lock file holds the owner PID; a lock left by a dead process
// (crash/power loss) is reclaimed once.
export const acquireInstanceLock = async (file, { pid = process.pid, isAlive = defaultIsAlive } = {}) => {
   const lockPath = resolve(file)
   await mkdir(dirname(lockPath), { recursive: true })
   for (let attempt = 0; attempt < 2; attempt++) {
      try {
         const handle = await open(lockPath, 'wx', 0o600)
         await handle.writeFile(`${pid}\n`)
         await handle.close()
         let released = false
         return {
            path: lockPath,
            async release() {
               if (released) return
               released = true
               // Only remove our own lock, never a successor's.
               const current = await readFile(lockPath, 'utf8').catch(() => null)
               if (current?.trim() === String(pid)) await unlink(lockPath).catch(() => {})
            }
         }
      } catch (error) {
         if (error.code !== 'EEXIST') throw error
         const owner = Number((await readFile(lockPath, 'utf8').catch(() => '')).trim())
         if (owner && owner !== pid && isAlive(owner))
            throw Object.assign(new Error(`Another bot instance (pid ${owner}) already uses this session/database`), { code: 'ERR_INSTANCE_LOCKED' })
         if (owner === pid)
            throw Object.assign(new Error('This process already holds the instance lock'), { code: 'ERR_INSTANCE_LOCKED' })
         // Stale or unreadable lock: reclaim and retry once.
         await unlink(lockPath).catch(() => {})
      }
   }
   throw Object.assign(new Error('Could not acquire instance lock'), { code: 'ERR_INSTANCE_LOCKED' })
}

const defaultIsAlive = pid => {
   try { process.kill(pid, 0); return true }
   catch (error) { return error.code === 'EPERM' }
}
