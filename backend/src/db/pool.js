import mysql from 'mysql2/promise'
import { env } from '../config/env.js'
import { publish } from '../sockets/index.js'

export const connectionOptions = { ...env.db, timezone: 'Z', decimalNumbers: true }

export const pool = mysql.createPool({ ...connectionOptions, connectionLimit: 10 })
// Keep CURRENT_TIMESTAMP in UTC, matching how the driver reads DATETIME values.
pool.pool.on('connection', connection => connection.query("SET time_zone = '+00:00'"))

export async function query(sql, params = [], db = pool) {
  const [rows] = await db.query(sql, params)
  return rows
}

/**
 * Runs `work(tx)` in a transaction. Socket events queued with tx.emit() are only
 * published after a successful commit. Deadlocks are retried.
 */
export async function withTransaction(work) {
  for (let attempt = 1; ; attempt++) {
    const connection = await pool.getConnection()
    const outbox = []
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
      await connection.beginTransaction()
      const tx = {
        q: (sql, params) => query(sql, params, connection),
        emit: (event, payload) => outbox.push([event, payload]),
      }
      const result = await work(tx)
      await connection.commit()
      outbox.forEach(([event, payload]) => publish(event, payload))
      return result
    } catch (error) {
      await connection.rollback()
      if (error.code !== 'ER_LOCK_DEADLOCK' || attempt >= 3) throw error
    } finally {
      connection.release()
    }
  }
}
