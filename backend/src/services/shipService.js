import { withTransaction } from '../db/pool.js'
import { findByRef, ships } from '../models/index.js'
import { badRequest, conflict } from '../utils/errors.js'
import { addMinutes, clock, code, parseWhen, tempCode } from '../utils/format.js'
import { logEvent } from './events.js'
import { generateManifest } from './containerService.js'
import { completeInTransaction } from './allocationService.js'

const view = async (tx, id) => (await ships.list({ where: 's.id=?', params: [id] }, tx.q))[0]

function toDate(value) {
  const date = parseWhen(value)
  if (!date) throw badRequest('Times must be an ISO date-time or HH:MM')
  return date
}

/** Dimensions are estimated from cargo volume when the caller does not provide them. */
function estimateDimensions(cargo) {
  return {
    length: Math.min(300, 150 + Math.round(cargo / 5)),
    draft: Math.min(13, Math.round((8 + cargo / 150) * 10) / 10),
  }
}

export async function insertShip(tx, body) {
  const eta = body.eta ? toDate(body.eta) : addMinutes(new Date(), 120)
  const estimate = estimateDimensions(body.cargo)
  const length = body.length ?? estimate.length
  const result = await tx.q(`INSERT INTO ships (ship_name, ship_code, eta, cargo_quantity, priority, length_m, beam_m, draft_m, destination)
    VALUES (?,?,?,?,?,?,?,?,?)`, [body.name, body.shipCode || tempCode(), eta, body.cargo, body.priority, length, body.beam ?? Math.round(length / 7), body.draft ?? estimate.draft, body.destination ?? null])
  if (!body.shipCode) await tx.q('UPDATE ships SET ship_code=? WHERE id=?', [code('SHIP', result.insertId, 3), result.insertId])
  const ship = await findByRef('ship', result.insertId, { tx })
  if (body.containerCount) await generateManifest(tx, ship, body.containerCount)
  await logEvent(tx, { type: 'ship_registered', resourceType: 'ship', resourceId: ship.ship_code, description: `${ship.ship_name} registered, ETA ${clock(ship.eta)}` })
  const created = await view(tx, ship.id)
  tx.emit('ship_updated', created)
  return created
}

export const registerShip = body => withTransaction(tx => insertShip(tx, body))

export async function markArrived(tx, ship, at = new Date()) {
  if (ship.status !== 'approaching') throw conflict(`${ship.ship_name} is already ${ship.status}`)
  const [allocation] = await tx.q("SELECT * FROM allocations WHERE ship_id=? AND allocation_status IN ('confirmed','needs_attention') ORDER BY id DESC LIMIT 1 FOR UPDATE", [ship.id])
  let berthed = false
  if (allocation) {
    const dock = await findByRef('dock', allocation.dock_id, { tx, lock: true })
    if (dock.status === 'reserved' && dock.current_ship_id === ship.id) {
      berthed = true
      await tx.q("UPDATE docks SET status='occupied' WHERE id=?", [dock.id])
      await tx.q("UPDATE cranes c JOIN allocation_cranes l ON l.crane_id=c.id SET c.status='busy' WHERE l.allocation_id=? AND c.status='reserved'", [allocation.id])
      await tx.q("UPDATE vehicles v JOIN allocation_vehicles l ON l.vehicle_id=v.id SET v.status='busy' WHERE l.allocation_id=? AND v.status='reserved'", [allocation.id])
      await tx.q("UPDATE drivers d JOIN allocation_drivers l ON l.driver_id=d.id SET d.current_status='busy' WHERE l.allocation_id=? AND d.current_status='reserved'", [allocation.id])
    }
  }
  const status = berthed ? 'berthed' : 'arrived'
  await tx.q('UPDATE ships SET status=?, actual_arrival=? WHERE id=?', [status, at, ship.id])
  ship.status = status
  await logEvent(tx, { type: 'ship_arrived', resourceType: 'ship', resourceId: ship.ship_code, description: `${ship.ship_name} arrived${berthed ? ' and berthed' : ', waiting for a berth'}` })
  tx.emit('ship_arrived', await view(tx, ship.id))
}

/** Moves a ship's ETA and its reserved slots together, flagging allocations that now clash. */
export async function delayShip(tx, ship, minutes) {
  if (ship.status !== 'approaching') throw conflict(`${ship.ship_name} has already arrived`)
  await tx.q('UPDATE ships SET eta=?, delay_minutes=delay_minutes+? WHERE id=?', [addMinutes(ship.eta, minutes), minutes, ship.id])
  const slots = await tx.q(`SELECT r.* FROM resource_reservations r JOIN allocations a ON a.id=r.allocation_id
    WHERE a.ship_id=? AND r.status='active' FOR UPDATE`, [ship.id])
  const flagged = new Set()
  for (const slot of slots) {
    const start = addMinutes(slot.start_time, minutes)
    const end = addMinutes(slot.end_time, minutes)
    const clash = await tx.q("SELECT id FROM resource_reservations WHERE resource_type=? AND resource_id=? AND status='active' AND id<>? AND start_time<? AND end_time>?",
      [slot.resource_type, slot.resource_id, slot.id, end, start])
    if (clash.length) flagged.add(slot.allocation_id)
    await tx.q('UPDATE resource_reservations SET start_time=?, end_time=? WHERE id=?', [start, end, slot.id])
  }
  for (const id of new Set(slots.map(s => s.allocation_id))) {
    await tx.q('UPDATE allocations SET estimated_start=DATE_ADD(estimated_start, INTERVAL ? MINUTE), estimated_completion=DATE_ADD(estimated_completion, INTERVAL ? MINUTE) WHERE id=?', [minutes, minutes, id])
    if (flagged.has(id)) await tx.q("UPDATE allocations SET allocation_status='needs_attention' WHERE id=?", [id])
  }
  await logEvent(tx, { type: 'ship_delayed', resourceType: 'ship', resourceId: ship.ship_code, severity: 'warning', description: `${ship.ship_name} ETA moved by ${minutes} minutes` })
  tx.emit('ship_updated', await view(tx, ship.id))
  return { rescheduled: slots.length, conflicts: flagged.size }
}

const COLUMNS = { name: 'ship_name', priority: 'priority', cargo: 'cargo_quantity', length: 'length_m', beam: 'beam_m', draft: 'draft_m', destination: 'destination' }

export function updateShip(ref, body) {
  return withTransaction(async tx => {
    const ship = await findByRef('ship', ref, { tx, lock: true })
    const [active] = await tx.q("SELECT * FROM allocations WHERE ship_id=? AND allocation_status IN ('confirmed','needs_attention') ORDER BY id DESC LIMIT 1", [ship.id])
    if (active && ['cargo', 'length', 'beam', 'draft'].some(k => body[k] !== undefined)) throw conflict('Cargo and dimensions cannot change while the ship holds a confirmed allocation')
    for (const [key, column] of Object.entries(COLUMNS)) {
      if (body[key] !== undefined) await tx.q(`UPDATE ships SET ${column}=? WHERE id=?`, [body[key], ship.id])
    }
    if (body.eta !== undefined) {
      const eta = toDate(body.eta)
      if (active) await delayShip(tx, ship, Math.round((eta - ship.eta) / 60000))
      else await tx.q('UPDATE ships SET eta=? WHERE id=?', [eta, ship.id])
    }
    if (body.status && body.status !== ship.status) {
      if (body.status === 'arrived' || body.status === 'berthed') {
        if (ship.status === 'approaching') await markArrived(tx, ship, body.actualArrival ? toDate(body.actualArrival) : new Date())
        if (body.status === 'berthed' && ship.status !== 'berthed') throw conflict('A ship can only be berthed through a confirmed allocation')
      } else if (body.status === 'departed') {
        if (!['arrived', 'berthed'].includes(ship.status)) throw conflict('Only a ship in port can depart')
        if (active) await completeInTransaction(tx, active.id)
        else await tx.q("UPDATE ships SET status='departed', departed_at=? WHERE id=?", [new Date(), ship.id])
      } else throw conflict(`A ship cannot return to "${body.status}"`)
    }
    const updated = await view(tx, ship.id)
    tx.emit('ship_updated', updated)
    return updated
  })
}
