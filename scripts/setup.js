// First-time setup: installs packages, creates backend/.env and loads the database.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const backend = `${root}backend`
const frontend = `${root}frontend`
const envFile = `${backend}/.env`

function fail(message) {
  console.error(`\n${message}`)
  process.exit(1)
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  return result.status === 0
}

// npm sets npm_execpath, which lets us call npm without going through a shell.
function npmInstall(cwd) {
  if (!process.env.npm_execpath) fail('Start this with: npm run setup')
  if (!run(process.execPath, [process.env.npm_execpath, 'install'], cwd)) fail(`npm install failed in ${cwd}`)
}

async function ask(question) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await prompt.question(question)
  prompt.close()
  return answer.trim()
}

const quote = value => (/[#'"\s]/.test(value) ? (value.includes("'") ? `"${value}"` : `'${value}'`) : value)

async function createEnvFile() {
  if (existsSync(envFile)) {
    console.log('backend/.env already exists, keeping it.')
    return
  }
  const values = { JWT_SECRET: randomBytes(32).toString('hex') }
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    if (process.env[key] !== undefined) values[key] = process.env[key]
  }
  if (values.DB_PASSWORD === undefined) {
    values.DB_PASSWORD = await ask(`MySQL password for user "${values.DB_USER || 'root'}" (shown as you type): `)
  }
  let text = readFileSync(`${backend}/.env.example`, 'utf8')
  for (const [key, value] of Object.entries(values)) {
    text = text.replace(new RegExp(`^${key}=.*$`, 'm'), () => `${key}=${quote(value)}`)
  }
  writeFileSync(envFile, text)
  console.log('Created backend/.env')
}

if (Number(process.versions.node.split('.')[0]) < 20) fail(`Node.js 20 or newer is required (found ${process.versions.node}).`)

console.log('\n[1/3] Installing packages')
npmInstall(backend)
npmInstall(frontend)

console.log('\n[2/3] Configuration')
await createEnvFile()

console.log('\n[3/3] Database')
if (!run(process.execPath, ['src/db/setup.js', '--seed'], backend)) {
  fail('Could not set up the database. Check that MySQL 8 is running and that DB_HOST, DB_PORT, DB_USER and DB_PASSWORD in backend/.env are correct, then run "npm run setup" again.')
}

console.log('\nSetup finished. Start PortSync with: npm start')
