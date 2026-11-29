import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Supervisor } from './lib/supervisor.js'
import { installFatalHandlers } from './lib/components/error-handler.js'
import { reportError } from './lib/runtime.js'

const isBun = typeof Bun !== 'undefined'
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
if (!isBun && (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 12))) throw new Error('Node.js 22.12 or later is required')
let supervisor, exitCode = 0
const onStop = (code = 0) => { process.exitCode = exitCode || code }
const shutdown = async code => {
   if (code) exitCode = code
   if (supervisor) await supervisor.stop()
   else onStop(code)
}
installFatalHandlers(shutdown)
process.once('SIGINT', () => { void shutdown(0) })
process.once('SIGTERM', () => { void shutdown(0) })
try {
   supervisor = new Supervisor({
      spawn: () => spawn(process.execPath, [...(isBun ? [] : process.execArgv), fileURLToPath(new URL('./socket.js', import.meta.url)), ...process.argv.slice(2)], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] }),
      onStop
   })
   supervisor.start()
} catch (error) { reportError('Launcher startup', error); await shutdown(1) }
