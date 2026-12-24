import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { positiveInt, reportError } from './runtime.js'

export const atomicWrite = async (file, content) => {
   await mkdir(dirname(file), { recursive: true })
   // Unique temp per write: concurrent writes to the same file in one
   // process cannot clobber each other's staging file.
   const temporary = `${file}.${process.pid}.${randomUUID()}.temp`
   try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
         await handle.writeFile(content, 'utf8')
         // fsync before rename so a crash/power loss cannot leave the
         // renamed file empty or torn after we reported it saved.
         await handle.sync()
      } finally { await handle.close() }
      await rename(temporary, file)
      // fsync the directory so the rename itself is durable (best effort:
      // some platforms/filesystems reject directory fsync).
      try {
         const directory = await open(dirname(file), 'r')
         try { await directory.sync() } finally { await directory.close() }
      } catch { /* rename already succeeded */ }
   } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') reportError('Temporary database file', error) }) }
}

const typedArrays = { Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array,
   Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array }
const binaryTypes = new Set(['Buffer', 'ArrayBuffer', 'DataView', ...Object.keys(typedArrays)])

export const decode = text => JSON.parse(text, (_key, value) => {
   if (!value?.__type || typeof value.data !== 'string') return value
   if (value.__type === '__escaped') return JSON.parse(value.data)
   if (value.__type === 'BigInt') return BigInt(value.data)
   if (!binaryTypes.has(value.__type)) return value
   const bytes = Buffer.from(value.data, 'base64')
   if (value.__type === 'Buffer') return bytes
   // Buffer's pooled backing storage may be larger and unaligned. Copy only for
   // types that require an exact, independently owned ArrayBuffer.
   const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
   if (value.__type === 'ArrayBuffer') return buffer
   if (value.__type === 'DataView') return new DataView(buffer)
   return new typedArrays[value.__type](buffer)
})

export const encode = data => {
   const ancestors = []
   const produced = new WeakSet()
   const wrap = value => { produced.add(value); return value }
   return JSON.stringify(data, function (_key, value) {
      if (typeof value === 'function') return undefined
      if (typeof value === 'bigint') return wrap({ __type: 'BigInt', data: String(value) })
      if (value?.type === 'Buffer' && Array.isArray(value.data)) return wrap({ __type: 'Buffer', data: Buffer.from(value.data).toString('base64') })
      if (value instanceof ArrayBuffer) return wrap({ __type: 'ArrayBuffer', data: Buffer.from(value).toString('base64') })
      if (ArrayBuffer.isView(value)) return wrap({ __type: value.constructor.name, data: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') })
      // User data that merely looks like our binary encoding must round-trip
      // as plain data, not be decoded into a Buffer/BigInt on load.
      if (value && typeof value === 'object' && !produced.has(value) &&
         typeof value.__type === 'string' && typeof value.data === 'string')
         return wrap({ __type: '__escaped', data: JSON.stringify(value) })
      if (value && typeof value === 'object') {
         while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop()
         if (ancestors.includes(value)) throw new TypeError('Circular database value')
         ancestors.push(value)
      }
      return value
   })
}

export const readLocal = async file => {
   try { return await readFile(file, 'utf8') }
   catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

export const createFlushController = save => {
   let revision = 0, saved = 0, timer = null, active = null, suppress = false, closed = false
   let retryDelay = 0
   const schedule = (ms = positiveInt(global.dbFlushDebounce, 5000)) => {
      if (timer || closed) return
      timer = setTimeout(() => { timer = null; void flush().catch(error => reportError('Database flush', error)) }, ms)
      timer.unref?.()
   }
   const requestWrite = () => { if (!suppress) { revision++; if (!active) schedule() } }
   const flush = () => {
      if (timer) { clearTimeout(timer); timer = null }
      if (active) return active
      if (saved === revision) return Promise.resolve()
      active = (async () => {
         // A busy bot must still yield between snapshots. Only shutdown drains
         // changes that arrive during an active write without another debounce.
         do {
            const target = revision
            await save()
            saved = target
         } while (closed && saved !== revision)
         retryDelay = 0
      })().catch(error => { retryDelay = positiveInt(global.dbFlushRetryMs, 30000); throw error })
         .finally(() => {
            active = null
            if (saved !== revision) schedule(retryDelay || undefined)
         })
      return active
   }
   return {
      requestWrite, flush,
      async flushNowGuarded() {
         const target = ++revision
         do { await flush() } while (saved < target)
      },
      suppressDirty(callback) { suppress = true; try { callback() } finally { suppress = false } },
      isDirty: () => saved !== revision,
      async close() { closed = true; do { await flush() } while (saved !== revision) }
   }
}
