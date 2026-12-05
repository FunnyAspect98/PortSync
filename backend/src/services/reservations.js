import { conflict } from '../utils/errors.js'
import { logEvent } from './events.js'

export const RESOURCE = {
  dock: { table: 'docks', code: 'dock_name', status: 'status' },
  crane: { table: 'cranes', code: 'crane_name', status: 'status' },
  vehicle: { table: 'vehicles', code: 'vehicle_number', status: 'status' },
  driver: { table: 'drivers', code: 'driver_code', status: 'current_status' },
}

export async function findOverlaps(run, type, resourceId, start, end, ignoreAllocationId = 0) {
  return run(`SELECT * FROM resource_reservations WHERE resource_type=? AND resource_id=? AND status='active'
    AND start_time < ? AND end_time > ? AND COALESCE(allocation_id,0) <> ?`, [type, resourceId, end, start, ignoreAllocationId])
}

export async function reserve(tx, type, resource, { allocationId = null, dispatchCode = null, start, end }) {
  const clashes = await findOverlaps(tx.q, type, resource.id, start, end)
  if (clashes.length) throw conflict(`${resource[RESOURCE[type].code]} is already assigned in an overlapping time slot`)
  await tx.q('INSERT INTO resource_reservations (resource_type, resource_id, allocation_id, dispatch_code, start_time, end_time) VALUES (?,?,?,?,?,?)',
    [type, resource.id, allocationId, dispatchCode, start, end])
}

/** Returns reserved/busy resources to the pool. Resources in maintenance or blocked keep that status. */
async function freeResource(tx, type, id) {
  const [remaining] = await tx.q("SELECT id FROM resource_reservations WHERE resource_type=? AND resource_id=? AND status='active' LIMIT 1", [type, id])
  if (remaining) return
  if (type === 'dock') {
    await tx.q("UPDATE docks SET current_ship_id=NULL, status=IF(status IN ('reserved','occupied'),'available',status) WHERE id=?", [id])
  } else if (type === 'driver') {
    await tx.q("UPDATE drivers SET assigned_vehicle_id=NULL, current_status=IF(current_status IN ('reserved','busy'),'available',current_status) WHERE id=?", [id])
  } else {
    await tx.q(`UPDATE ${RESOURCE[type].table} SET status=IF(status IN ('reserved','busy'),'available',status) WHERE id=?`, [id])
    if (type === 'crane') await tx.q('UPDATE cranes SET current_dock_id=NULL WHERE id=?', [id])
  }
}

export async function releaseReservations(tx, where, params) {
  const rows = await tx.q(`SELECT * FROM resource_reservations WHERE status='active' AND ${where} FOR UPDATE`, params)
  if (!rows.length) return
  await tx.q("UPDATE resource_reservations SET status='released' WHERE id IN (?)", [rows.map(r => r.id)])
  for (const row of rows) await freeResource(tx, row.resource_type, row.resource_id)
}

/**
 * A resource has failed or been blocked: drop its reservations, flag affected
 * allocations for re-planning and unassign it from pending dispatches.
 */
export async function withdrawResource(tx, type, resource, reason) {
  const name = resource[RESOURCE[type].code]
  const rows = await tx.q("SELECT * FROM resource_reservations WHERE resource_type=? AND resource_id=? AND status='active' FOR UPDATE", [type, resource.id])
  if (rows.length) await tx.q("UPDATE resource_reservations SET status='released' WHERE id IN (?)", [rows.map(r => r.id)])

  const affected = { allocations: [], dispatches: [] }
  for (const row of rows) {
    if (row.allocation_id) {
      const [allocation] = await tx.q('SELECT * FROM allocations WHERE id=? FOR UPDATE', [row.allocation_id])
      if (!['confirmed', 'needs_attention'].includes(allocation.allocation_status)) continue
      await tx.q("UPDATE allocations SET allocation_status='needs_attention' WHERE id=?", [allocation.id])
      affected.allocations.push(allocation.allocation_code)
      tx.emit('allocation_updated', { allocationId: allocation.allocation_code, status: 'needs_attention', reason })
      await logEvent(tx, { type: 'allocation_needs_attention', resourceType: 'allocation', resourceId: allocation.allocation_code, severity: 'critical', description: `${allocation.allocation_code} needs re-planning: ${name} ${reason}` })
    } else if (row.dispatch_code) {
      const column = type === 'vehicle' ? 'vehicle_id' : 'driver_id'
      await tx.q(`UPDATE dispatches SET ${column}=NULL WHERE dispatch_code=? AND ${column}=? AND status IN ('scheduled','loading')`, [row.dispatch_code, resource.id])
      affected.dispatches.push(row.dispatch_code)
      await logEvent(tx, { type: 'dispatch_needs_attention', resourceType: 'dispatch', resourceId: row.dispatch_code, severity: 'warning', description: `${row.dispatch_code} needs a replacement: ${name} ${reason}` })
    }
  }
  return affected
}
