import { basename, resolve } from 'node:path'
import { rename, unlink } from 'node:fs/promises'
import { atomicWrite, readLocal, encode, decode } from './persistence.js'
import { cloudDatabase } from './cloud-database.js'
import { reportError } from './runtime.js'

// Single-writer snapshots with monotonic revisions. The marker is written
// before the local snapshot and removed only after a confirmed remote
// upsert. A corrupt snapshot is quarantined (never silently deleted) and
// the other copy is tried; a newer cloud revision is never overwritten by
// an older local one, and uploads compare-and-swap on the revision last
// seen from the cloud so a second instance cannot silently roll data back.
export const LocalDatabase = (fileName = global.databaseFilename, { cloud = cloudDatabase } = {}) => {
   const filePath = resolve(fileName)
   const marker = `${filePath}.pending`
   const revisionFile = `${filePath}.rev`
   const namespace = typeof global.snapshotNamespace === 'string' && global.snapshotNamespace.trim()
      ? `${global.snapshotNamespace.trim()}:` : ''
   const key = namespace + basename(filePath, '.json')
   let tail = Promise.resolve()
   let localRevision = null
   let remoteRevision = null
   const serialized = run => {
      const result = tail.then(run)
      tail = result.catch(() => {})
      return result
   }
   const parse = content => {
      const value = decode(typeof content === 'string' ? content : JSON.stringify(content))
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid database snapshot')
      return value
   }
   const loadRevision = async () => {
      if (localRevision !== null) return localRevision
      try {
         const parsed = JSON.parse(await readLocal(revisionFile) || '{}')
         localRevision = Number.isSafeInteger(parsed.revision) && parsed.revision > 0 ? parsed.revision : 0
      } catch { localRevision = 0 }
      return localRevision
   }
   const saveRevision = async revision => {
      localRevision = revision
      await atomicWrite(revisionFile, JSON.stringify({ revision, updatedAt: Date.now() }) + '\n')
   }
   const quarantine = async () => {
      const target = `${filePath}.corrupt-${Date.now()}`
      try { await rename(filePath, target); return target } catch { return null }
   }
   const readRemote = async () => {
      if (typeof cloud.readMeta === 'function') return cloud.readMeta(key)
      const json = await cloud.read(key)
      return json == null ? null : { json, revision: 0, updatedAt: null }
   }
   const upload = async (content, revision) => {
      if (!cloud.connected) return false
      let result
      try {
         result = await cloud.write(key, content, { revision, expectedRevision: remoteRevision })
      } catch (error) { reportError('Snapshot upload deferred', error); return false }
      if (result === false) {
         // Another writer advanced the cloud revision; keep the marker and
         // local copy for operator reconciliation instead of overwriting.
         reportError('Snapshot upload conflict; cloud revision is newer', Object.assign(new Error('Snapshot conflict'), { code: 'SNAPSHOT_CONFLICT' }))
         return false
      }
      remoteRevision = revision
      await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error })
      return true
   }
   return {
      read: file => serialized(async () => {
         if (file !== undefined) {
            const content = await readLocal(resolve(file))
            if (content === null) throw Object.assign(new Error('Snapshot missing'), { code: 'ENOENT' })
            return parse(content)
         }
         await loadRevision()
         let local = await readLocal(filePath)
         let localValue = null
         if (local !== null) {
            try { localValue = parse(local) }
            catch (error) {
               const quarantined = await quarantine()
               reportError(`Corrupt local snapshot quarantined${quarantined ? '' : ' (rename failed)'}; trying cloud copy`, error)
               local = null
               await unlink(marker).catch(() => {})
            }
         }
         if (local !== null && await readLocal(marker) !== null) return localValue
         if (cloud.configured) {
            if (cloud.connected) {
               let remote = null
               try { remote = await readRemote() }
               catch (error) { reportError('Snapshot read; using local copy', error) }
               if (remote?.json != null) {
                  remoteRevision = Number.isSafeInteger(remote.revision) ? remote.revision : 0
                  let value = null
                  try { value = parse(remote.json) }
                  catch (error) { reportError('Corrupt cloud snapshot; using local copy', error) }
                  if (value !== null) {
                     // Adopt the cloud copy when it is newer, when there is
                     // no local copy, or for legacy snapshots without
                     // revisions (previous behaviour: cloud wins).
                     if (local === null || remoteRevision > localRevision || (remoteRevision === 0 && localRevision === 0)) {
                        await atomicWrite(filePath, encode(value))
                        await saveRevision(remoteRevision)
                        await unlink(marker).catch(() => {})
                        return value
                     }
                     if (localRevision > remoteRevision) await atomicWrite(marker, 'pending\n')
                     return localValue
                  }
                  if (local === null) return {}
               } else if (remote === null) { remoteRevision = 0; if (local !== null) await atomicWrite(marker, 'pending\n') }
            }
            if (!cloud.connected && local === null) throw new Error('Cloud unavailable and no local snapshot')
            if (local !== null && localRevision > (remoteRevision ?? 0)) await atomicWrite(marker, 'pending\n')
            else if (local !== null && remoteRevision === null) await atomicWrite(marker, 'pending\n')
         }
         return localValue ?? {}
      }),
      write(data = {}) {
         // Capture now, not after earlier queued writes have finished.
         const content = encode(data)
         return serialized(async () => {
            const revision = (await loadRevision()) + 1
            if (cloud.configured) await atomicWrite(marker, 'pending\n')
            await atomicWrite(filePath, content)
            await saveRevision(revision)
            if (cloud.configured) await upload(content, revision)
         })
      },
      sync: () => serialized(async () => {
         if (!cloud.connected || await readLocal(marker) === null) return false
         const content = await readLocal(filePath)
         if (content === null) throw new Error('Pending snapshot missing')
         parse(content)
         const revision = await loadRevision()
         try {
            const remote = await readRemote()
            if (remote) {
               remoteRevision = Number.isSafeInteger(remote.revision) ? remote.revision : 0
               if (remoteRevision > revision) {
                  reportError('Snapshot sync conflict; cloud revision is newer', Object.assign(new Error('Snapshot conflict'), { code: 'SNAPSHOT_CONFLICT' }))
                  return false
               }
            } else remoteRevision = 0
         } catch (error) { reportError('Snapshot sync check deferred', error); return false }
         return upload(content, revision)
      }),
      close: () => tail
   }
}
