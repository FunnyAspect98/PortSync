import http from 'node:http'
import { env } from './config/env.js'
import { createApp } from './app.js'
import { initSockets } from './sockets/index.js'
import { pool, query } from './db/pool.js'

const server = http.createServer(createApp())
const io = initSockets(server)

try {
  await query('SELECT 1 FROM ships LIMIT 1')
} catch (error) {
  console.warn(`Database not ready (${error.code || error.message}). Check backend/.env and run "npm run db:seed".`)
}

server.listen(env.port, () => console.log(`PortSync API listening on http://localhost:${env.port}`))

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    io.close(async () => {
      await pool.end()
      process.exit(0)
    })
    setTimeout(() => process.exit(1), 5000).unref()
  })
}
