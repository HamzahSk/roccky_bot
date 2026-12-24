// Keep diagnostics useful without serializing requests, headers, or auth state.
// The message itself is never logged (it can embed URLs, tokens, or payloads),
// but a bare name like Bun's "BuildMessage" is useless in a panel log, so the
// source location (file:line:column) is extracted and appended when present.
const errorLocation = error => {
   const position = error?.position
   let file = typeof position?.file === 'string' ? position.file : null
   let line = Number(position?.line), column = Number(position?.column)
   if (!file && typeof error?.stack === 'string') {
      const frame = error.stack.match(/([^\s()'"]+\.(?:mjs|cjs|js)):(\d+)(?::(\d+))?/)
      if (frame) { file = frame[1]; line = Number(frame[2]); column = Number(frame[3]) }
   }
   if (!file || !Number.isSafeInteger(line) || line < 1 || line > 10_000_000) return ''
   file = file.replace(/^file:\/\//, '').replaceAll('\\', '/')
   const cwd = process.cwd().replaceAll('\\', '/')
   if (file.startsWith(`${cwd}/`)) file = file.slice(cwd.length + 1)
   else if (file.includes('/node_modules/')) file = file.slice(file.indexOf('/node_modules/') + 1)
   else if (file.startsWith('/')) file = file.split('/').slice(-2).join('/')
   if (file.length > 160 || !/^[\w@.+-]+(?:\/[\w@.+-]+)*$/.test(file)) return ''
   const col = Number.isSafeInteger(column) && column >= 1 && column <= 1_000_000 ? `:${column}` : ''
   return ` at ${file}:${line}${col}`
}

export const errorCode = error => {
   const name = /^[A-Za-z][A-Za-z0-9]*$/.test(error?.name) ? error.name : 'Error'
   const code = error?.code ?? error?.output?.statusCode ?? error?.statusCode
   return `${name}${code != null && /^[A-Z_0-9-]{1,40}$/i.test(String(code)) ? ` (${code})` : ''}${errorLocation(error)}`
}

export const reportError = (scope, error) => console.error(`[${scope}] ${errorCode(error)}`)

export const positiveInt = (value, fallback, max = Number.MAX_SAFE_INTEGER) =>
   Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Math.min(Number(value), max) : fallback

// Bound an await that must not block reconnect/shutdown/dispatch forever.
// The underlying work is not cancelled (JS cannot cancel it), but the caller
// is released and a late rejection is consumed instead of going unhandled.
export const withTimeout = (work, timeoutMs, scope = 'Operation') => {
   const ms = positiveInt(timeoutMs, 0)
   const promise = Promise.resolve().then(typeof work === 'function' ? work : () => work)
   if (!ms) return promise
   let timer
   const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${scope} timed out`), { code: 'OPERATION_TIMEOUT' })), ms)
      timer.unref?.()
   })
   promise.catch(() => {})
   return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// EventEmitter does not await async listeners. Every boundary owns its rejection.
export const onEvent = (emitter, name, handler) => {
   const wrapped = (...args) => Promise.resolve().then(() => handler(...args)).catch(error => reportError(name, error))
   emitter.on(name, wrapped)
   return () => emitter.off(name, wrapped)
}

// A bounded FIFO across chats, with at most one running task per chat.
export const createTaskQueue = ({ concurrency = 2, maxPending = 100, taskTimeoutMs = 0 } = {}) => {
   const pending = [], keys = new Set(), idle = []
   let active = 0, closed = false
   const drain = () => {
      while (!closed && active < concurrency) {
         const index = pending.findIndex(task => !keys.has(task.key))
         if (index < 0) break
         const task = pending.splice(index, 1)[0]
         active++
         keys.add(task.key)
         // A hung task releases its slot after taskTimeoutMs; it may still
         // finish in the background, but it cannot stall every other chat.
         withTimeout(task.run, taskTimeoutMs, 'Queued task').then(task.resolve, task.reject).finally(() => {
            active--
            keys.delete(task.key)
            drain()
         })
      }
      if (!active && !pending.length) idle.splice(0).forEach(resolve => resolve())
   }
   return {
      add(key, run) {
         if (closed || pending.length >= maxPending) {
            const error = new Error(closed ? 'Queue closed' : 'Message queue full')
            error.code = closed ? 'QUEUE_CLOSED' : 'QUEUE_FULL'
            return Promise.reject(error)
         }
         return new Promise((resolve, reject) => { pending.push({ key, run, resolve, reject }); drain() })
      },
      async close() {
         closed = true
         // Dropped tasks reject (never silently resolve) so callers can
         // release dedup keys and a redelivery is not swallowed.
         for (const task of pending.splice(0))
            task.reject(Object.assign(new Error('Queue closed'), { code: 'QUEUE_CLOSED' }))
         if (active) await new Promise(resolve => { idle.push(resolve) })
      },
      onIdle() { return active || pending.length ? new Promise(resolve => { idle.push(resolve) }) : Promise.resolve() },
      get size() { return pending.length },
      get active() { return active }
   }
}
