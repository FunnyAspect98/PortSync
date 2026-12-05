// Starts the backend and the website together. If no optimization service is running locally,
// it also starts the labelled stand-in so allocation can be tried. Use --no-stub to disable that.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const backend = `${root}backend`
const frontend = `${root}frontend`
const vite = `${frontend}/node_modules/vite/bin/vite.js`

function fail(message) {
  console.error(message)
  process.exit(1)
}

if (!existsSync(`${backend}/.env`) || !existsSync(`${backend}/node_modules`) || !existsSync(vite)) {
  fail('PortSync is not set up yet. Run: npm run setup')
}

const dotenv = createRequire(`${backend}/package.json`)('dotenv')
const settings = { ...dotenv.parse(readFileSync(`${backend}/.env`)), ...process.env }
const apiPort = Number(settings.PORT || 5000)
const webPort = 5173
const optimizer = new URL(settings.INTELLIGENCE_URL || 'http://localhost:8000')

const isListening = (port, host = 'localhost') =>
  new Promise(resolve => {
    const socket = net.connect({ port, host })
    socket.setTimeout(1000)
    const done = result => {
      socket.destroy()
      resolve(result)
    }
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })

for (const port of [apiPort, webPort]) {
  if (await isListening(port)) fail(`Port ${port} is already in use. Close the other program (or an earlier PortSync window) and try again.`)
}

const children = []
let stopping = false

function stop(code = 0) {
  if (stopping) return
  stopping = true
  children.forEach(child => child.kill())
  process.exitCode = code
}

function launch(name, args, cwd, env, onExit) {
  const child = spawn(process.execPath, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })
  child.on('exit', code => {
    if (!stopping) onExit(name, code)
  })
  children.push(child)
}

const stopAll = (name, code) => {
  console.error(`\n${name} stopped unexpectedly (exit code ${code}).`)
  stop(1)
}

const local = ['localhost', '127.0.0.1'].includes(optimizer.hostname)
const optimizerPort = Number(optimizer.port || 80)

if (!local) {
  console.log(`Using the optimization service at ${optimizer.origin}`)
} else if (await isListening(optimizerPort)) {
  console.log(`Using the optimization service already running on port ${optimizerPort}`)
} else if (process.argv.includes('--no-stub')) {
  console.log('No optimization service is running. Allocation requests will return "service unavailable".')
} else {
  console.log('\n*** No optimization service found: starting the development STAND-IN. ***')
  console.log('*** It is not an ML model or optimizer; its recommendations are placeholders. ***\n')
  launch('Stand-in service', ['scripts/mock-intelligence.js'], backend, { MOCK_PORT: String(optimizerPort) }, stopAll)
}

launch('Backend', ['src/server.js'], backend, {}, stopAll)

launch('Website', [vite, '--port', String(webPort), '--strictPort'], frontend, { VITE_API_URL: `http://localhost:${apiPort}` }, (name, code) => {
  console.error(`\nThe website could not run (exit code ${code}); see the error above. The backend is still running on http://localhost:${apiPort}.`)
  console.error('If Windows reports that an "Application Control policy has blocked this file", this computer\'s security policy is blocking the build tool.')
})

console.log(`\nPortSync is starting: open http://localhost:${webPort}  (press Ctrl+C to stop)\n`)

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
