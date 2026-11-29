import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { positiveInt, reportError } from './runtime.js'

export const atomicWrite = async (file, content) => {
   await mkdir(dirname(file), { recursive: true })
   const temporary = `${file}.${process.pid}.temp`
   try { await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 }); await rename(temporary, file) }
   finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') reportError('Temporary database file', error) }) }
}

const typedArrays = { Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array,
   Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array }
const binaryTypes = new Set(['Buffer', 'ArrayBuffer', 'DataView', ...Object.keys(typedArrays)])

export const decode = text => JSON.parse(text, (_key, value) => {
   if (!value?.__type || typeof value.data !== 'string') return value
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
   return JSON.stringify(data, function (_key, value) {
      if (typeof value === 'function') return undefined
      if (typeof value === 'bigint') return { __type: 'BigInt', data: String(value) }
      if (value?.type === 'Buffer' && Array.isArray(value.data)) return { __type: 'Buffer', data: Buffer.from(value.data).toString('base64') }
      if (value instanceof ArrayBuffer) return { __type: 'ArrayBuffer', data: Buffer.from(value).toString('base64') }
      if (ArrayBuffer.isView(value)) return { __type: value.constructor.name, data: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') }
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
