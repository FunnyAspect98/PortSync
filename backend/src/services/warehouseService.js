import { withTransaction } from '../db/pool.js'
import { findByRef, warehouses } from '../models/index.js'
import { conflict } from '../utils/errors.js'
import { LIMITS } from './rules.js'
import { logEvent } from './events.js'

/** Changes occupied/reserved space on a locked warehouse row, refusing overflow. */
export async function adjustCapacity(tx, warehouseId, { occupied = 0, reserved = 0 }) {
  const w = await findByRef('warehouse', warehouseId, { tx, lock: true })
  const nextOccupied = Math.max(0, w.occupied_capacity + occupied)
  const nextReserved = Math.max(0, w.reserved_capacity + reserved)
  const growth = nextOccupied + nextReserved - w.occupied_capacity - w.reserved_capacity
  if (growth > 0 && w.status !== 'operational') throw conflict(`${w.warehouse_code} is closed`)
  if (nextOccupied + nextReserved > w.total_capacity) {
    throw conflict(`${w.warehouse_code} capacity would overflow: ${w.total_capacity - w.occupied_capacity - w.reserved_capacity} TEU available`)
  }
  await tx.q('UPDATE warehouses SET occupied_capacity=?, reserved_capacity=? WHERE id=?', [nextOccupied, nextReserved, w.id])
  const pct = value => (value / w.total_capacity) * 100
  const before = pct(w.occupied_capacity + w.reserved_capacity)
  const after = pct(nextOccupied + nextReserved)
  if (after >= LIMITS.warehouseWarningPct && before < LIMITS.warehouseWarningPct) {
    const description = `${w.warehouse_code} committed capacity reached ${Math.round(after)}%`
    await logEvent(tx, { type: 'warehouse_capacity_warning', resourceType: 'warehouse', resourceId: w.warehouse_code, severity: 'warning', description })
    tx.emit('warehouse_capacity_warning', { warehouseId: w.warehouse_code, committedPct: Math.round(after), description })
  }
}

export function reserveSpace(ref, units) {
  return withTransaction(async tx => {
    const w = await findByRef('warehouse', ref, { tx, lock: true })
    if (units < 0) {
      // Space held by allocations is released through the allocation, not by hand.
      const [{ held }] = await tx.q("SELECT COALESCE(SUM(reserved_units),0) held FROM allocations WHERE warehouse_id=? AND allocation_status IN ('confirmed','needs_attention')", [w.id])
      if (-units > w.reserved_capacity - Number(held)) throw conflict(`Only ${w.reserved_capacity - Number(held)} TEU of manual reservations can be released`)
    }
    await adjustCapacity(tx, w.id, { reserved: units })
    await logEvent(tx, { type: 'warehouse_reserved', resourceType: 'warehouse', resourceId: w.warehouse_code, description: `${units > 0 ? 'Reserved' : 'Released'} ${Math.abs(units)} TEU in ${w.warehouse_code}` })
    const [view] = await warehouses.list({ where: 'id=?', params: [w.id] }, tx.q)
    return view
  })
}
