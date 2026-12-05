import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import mysql from 'mysql2/promise'
import { env } from '../config/env.js'
import { connectionOptions, pool, query } from './pool.js'
import { seedOperationalData, seedUsers } from './seed.js'

export async function createSchema() {
  const { database, ...server } = connectionOptions
  const connection = await mysql.createConnection(server)
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4`)
    await connection.query(`USE \`${database}\``)
    const sql = (await readFile(new URL('./schema.sql', import.meta.url), 'utf8')).replace(/^--.*$/gm, '')
    for (const statement of sql.split(/;\s*(?:\r?\n|$)/).map(s => s.trim()).filter(Boolean)) {
      try {
        await connection.query(statement)
      } catch (error) {
        // Re-running setup: the one ALTER TABLE constraint already exists.
        if (!['ER_FK_DUP_NAME', 'ER_DUP_KEYNAME'].includes(error.code)) throw error
      }
    }
  } finally {
    await connection.end()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await createSchema()
    console.log(`Schema ready in database "${env.db.database}".`)
    await seedUsers()
    if (process.argv.includes('--seed')) {
      const [{ n }] = await query('SELECT COUNT(*) n FROM ships')
      if (n && !process.argv.includes('--force')) console.log('Operational data already exists; run "npm run db:seed -- --force" to replace it.')
      else {
        await seedOperationalData()
        console.log('Seed data loaded.')
      }
    }
  } catch (error) {
    console.error(`Database setup failed: ${error.message}`)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
