import { z } from 'zod'
import { query, withTransaction } from '../db/pool.js'
import { allocations, cranes, docks, drivers, findByRef, ships, vehicles, warehouses } from '../models/index.js'
import { AppError, conflict } from '../utils/errors.js'
import { addMinutes, code, tempCode } from '../utils/format.js'
import { LIMITS, craneProblems, dockProblems, driverProblems, vehicleProblems } from './rules.js'
import { callIntelligence } from './intelligenceClient.js'
import { RESOURCE, findOverlaps, releaseReservations, reserve } from './reservations.js'
import { adjustCapacity } from './warehouseService.js'
import { transition } from './containerService.js'
import { logEvent } from './events.js'

const MAX_HOURS = 14 * 24
const PLANNING_HOURS = 12
const ref = z.union([z.string().min(1), z.number().int().positive()]).transform(String)

export const recommendationSchema = z.object({
  dockId: ref,
  craneIds: z.array(ref).min(1),
  vehicleIds: z.array(ref).min(1),
  driverIds: z.array(ref).min(1),
  warehouseId: ref.nullish(),
  score: z.number().min(0).max(100).nullish(),
  reasons: z.array(z.string()).default([]),
  alternatives: z.array(z.unknown()).default([]),
  estimatedHours: z.number().positive().max(MAX_HOURS).nullish(),
  estimatedCompletion: z.string().datetime({ offset: true }).nullish(),
}).refine(r => r.estimatedHours || r.estimatedCompletion, { message: 'estimatedHours or estimatedCompletion is required' })

const openAllocation = async (run, shipId, lock = '') =>
  (await run(`SELECT * FROM allocations WHERE ship_id=? AND allocation_status IN ('confirmed','needs_attention') ORDER BY id DESC LIMIT 1 ${lock}`, [shipId]))[0]

function assertPlannable(ship, current) {
  if (ship.status === 'departed') throw conflict(`${ship.ship_name} has already departed`)
  if (current?.allocation_status === 'confirmed') throw conflict(`${ship.ship_name} already has confirmed allocation ${current.allocation_code}`)
}

/** Resources still held by an allocation that is being re-planned. They may be re-used by its replacement. */
async function heldBy(allocation, run) {
  if (!allocation) return { allocationId: 0, keys: new Set() }
  const rows = await run("SELECT resource_type, resource_id FROM resource_reservations WHERE allocation_id=? AND status='active'", [allocation.id])
  return { allocationId: allocation.id, keys: new Set(rows.map(r => `${r.resource_type}:${r.resource_id}`)) }
}

/** Every reason why one resource cannot be used for this ship in this time window. */
async function resourceProblems(run, type, row, ship, start, end, held) {
  const { code: nameColumn, status } = RESOURCE[type]
  const own = held.keys.has(`${type}:${row.id}`) && ['reserved', 'occupied', 'busy'].includes(row[status])
  const problems = []
  if (!own && row[status] !== 'available') problems.push(`${row[nameColumn]} is ${row[status].replace('_', ' ')}`)
  if (type === 'dock') problems.push(...dockProblems(row, ship))
  if (type === 'crane') problems.push(...craneProblems(row))
  if (type === 'vehicle') problems.push(...vehicleProblems(row))
  if (type === 'driver') problems.push(...driverProblems(own ? { ...row, availability: 1 } : row))
  if ((await findOverlaps(run, type, row.id, start, end, held.allocationId)).length) problems.push(`${row[nameColumn]} is already assigned in an overlapping time slot`)
  return problems
}

const VIEWS = { dock: [docks, 'd'], crane: [cranes, 'c'], vehicle: [vehicles, 'v'], driver: [drivers, 'dr'] }

/** Resources that currently satisfy the hard constraints for this ship and time window. */
async function candidatePool(ship, start, end, replacing) {
  const held = await heldBy(replacing, query)
  const eligible = async type => {
    // Read-only checks run in parallel: each is a database round trip, so doing them one by one is slow on a remote database.
    const rows = await query(`SELECT * FROM ${RESOURCE[type].table} ORDER BY id`)
    const problems = await Promise.all(rows.map(row => resourceProblems(query, type, row, ship, start, end, held)))
    const ids = rows.filter((row, i) => !problems[i].length).map(row => row.id)
    const [view, alias] = VIEWS[type]
    return ids.length ? view.list({ where: `${alias}.id IN (?)`, params: [ids] }) : []
  }
  const [dockList, craneList, vehicleList, driverList] = await Promise.all(['dock', 'crane', 'vehicle', 'driver'].map(eligible))
  return {
    docks: dockList,
    cranes: craneList,
    vehicles: vehicleList,
    drivers: driverList,
    warehouses: await warehouses.list({
      where: "status='operational' AND total_capacity-occupied_capacity-reserved_capacity + IF(id=?,?,0) >= ?",
      params: [replacing?.warehouse_id ?? 0, replacing?.reserved_units ?? 0, ship.cargo_quantity],
    }),
  }
}

/**
 * Checks a proposed assignment against live data. With lock=true the rows stay locked
 * until commit, which stops two operators from confirming the same resource.
 */
async function resolveAssignment(tx, ship, assignment, start, end, held, { lock }) {
  const problems = []
  const loadOne = async (type, value) => {
    try {
      return { row: await findByRef(type, value, { tx, lock }) }
    } catch (error) {
      if (error.status !== 404) throw error
      return { missing: `${type} ${value} does not exist` }
    }
  }
  const load = async (type, refs) => {
    // Locking must stay sequential (fixed lock order); read-only checks run in parallel to save database round trips.
    const found = lock ? [] : await Promise.all(refs.map(value => loadOne(type, value)))
    if (lock) for (const value of refs) found.push(await loadOne(type, value))
    const rows = found.filter(f => f.row).map(f => f.row)
    const local = found.filter(f => f.missing).map(f => f.missing)
    if (new Set(rows.map(r => r.id)).size !== rows.length) local.push(`a ${type} is listed more than once`)
    const checks = lock ? [] : await Promise.all(rows.map(row => resourceProblems(tx.q, type, row, ship, start, end, held)))
    if (lock) for (const row of rows) checks.push(await resourceProblems(tx.q, type, row, ship, start, end, held))
    for (const list of checks) local.push(...list)
    return { rows, local }
  }
  const loadWarehouse = async () => {
    if (!assignment.warehouseId) return { warehouse: null, local: [] }
    try {
      const warehouse = await findByRef('warehouse', assignment.warehouseId, { tx, lock })
      const returning = warehouse.id === held.warehouseId ? held.units : 0
      const free = warehouse.total_capacity - warehouse.occupied_capacity - warehouse.reserved_capacity + returning
      if (warehouse.status !== 'operational') return { warehouse, local: [`${warehouse.warehouse_code} is closed`] }
      if (free < ship.cargo_quantity) return { warehouse, local: [`${warehouse.warehouse_code} has only ${free} TEU free for ${ship.cargo_quantity} TEU`] }
      return { warehouse, local: [] }
    } catch (error) {
      if (error.status !== 404) throw error
      return { warehouse: null, local: [`warehouse ${assignment.warehouseId} does not exist`] }
    }
  }
  // Fixed lock order (dock, cranes, vehicles, drivers, warehouse) limits deadlocks.
  const steps = [() => load('dock', [assignment.dockId]), () => load('crane', assignment.craneIds), () => load('vehicle', assignment.vehicleIds),
    () => load('driver', assignment.driverIds), loadWarehouse]
  const results = []
  if (lock) for (const step of steps) results.push(await step())
  else results.push(...await Promise.all(steps.map(step => step())))
  const [dockRes, craneRes, vehicleRes, driverRes, warehouseRes] = results
  const [dock] = dockRes.rows
  const craneRows = craneRes.rows, vehicleRows = vehicleRes.rows, driverRows = driverRes.rows
  problems.push(...dockRes.local, ...craneRes.local, ...vehicleRes.local, ...driverRes.local)
  if (driverRows.length !== vehicleRows.length) problems.push('each assigned vehicle needs exactly one driver')
  problems.push(...warehouseRes.local)
  const warehouse = warehouseRes.warehouse
  return { problems, dock, cranes: craneRows, vehicles: vehicleRows, drivers: driverRows, warehouse }
}

/** Asks the optimization service for a plan and stores it as a proposal. Nothing is reserved. */
export async function optimize({ shipId }, user) {
  const ship = await findByRef('ship', shipId)
  const current = await openAllocation(query, ship.id)
  assertPlannable(ship, current)
  const start = new Date(Math.max(Date.now(), ship.actual_arrival ? 0 : ship.eta.getTime()))
  start.setMilliseconds(0)
  const [candidates, [shipView], replacing] = await Promise.all([
    candidatePool(ship, start, addMinutes(start, PLANNING_HOURS * 60), current),
    ships.list({ where: 's.id=?', params: [ship.id] }),
    current ? allocations.list({ where: 'a.id=?', params: [current.id] }) : [],
  ])
  const missing = Object.entries(candidates).filter(([, list]) => !list.length).map(([name]) => name)
  if (missing.length) {
    throw new AppError(409, 'NO_FEASIBLE_RESOURCES', `No eligible ${missing.join(', ')} for ${ship.ship_name}. Check availability, compatibility, health, fuel, duty hours and warehouse space.`, { missing })
  }
  const answer = await callIntelligence('/optimize/resources', {
    ship: shipView, candidates, constraints: LIMITS, window: { start: start.toISOString() },
    replacing: replacing[0] ?? null,
  })
  const parsed = recommendationSchema.safeParse(answer)
  if (!parsed.success) {
    throw new AppError(502, 'INVALID_RECOMMENDATION', 'The optimization service returned an incomplete recommendation', parsed.error.issues.map(i => `${i.path.join('.') || 'response'}: ${i.message}`))
  }
  const plan = parsed.data
  const end = plan.estimatedCompletion ? new Date(plan.estimatedCompletion) : addMinutes(start, plan.estimatedHours * 60)
  end.setMilliseconds(0)
  if (end <= start || end - start > MAX_HOURS * 3600000) throw new AppError(502, 'INVALID_RECOMMENDATION', 'The recommended completion time is outside the planning window')

  // Validation takes no locks, so it runs outside the transaction (in parallel); the transaction only writes.
  const held = { ...await heldBy(current, query), warehouseId: current?.warehouse_id, units: current?.reserved_units }
  const resolved = await resolveAssignment({ q: query }, ship, plan, start, end, held, { lock: false })
  if (resolved.problems.length) throw new AppError(502, 'INVALID_RECOMMENDATION', `The recommendation failed validation: ${resolved.problems.join('; ')}`, resolved.problems)

  return withTransaction(async tx => {
    const result = await tx.q(`INSERT INTO allocations (allocation_code, ship_id, dock_id, warehouse_id, estimated_start, estimated_completion, score, reasons, alternatives, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, [tempCode(), ship.id, resolved.dock.id, resolved.warehouse?.id ?? null, start, end, plan.score ?? null, JSON.stringify(plan.reasons), JSON.stringify(plan.alternatives), user?.id ?? null])
    const allocationCode = code('AL', result.insertId, 4)
    await tx.q('UPDATE allocations SET allocation_code=? WHERE id=?', [allocationCode, result.insertId])
    for (const [table, list] of [['allocation_cranes', resolved.cranes], ['allocation_vehicles', resolved.vehicles], ['allocation_drivers', resolved.drivers]]) {
      if (list.length) await tx.q(`INSERT INTO ${table} VALUES ?`, [list.map(r => [result.insertId, r.id])])
    }
    await logEvent(tx, { type: 'allocation_recommended', resourceType: 'allocation', resourceId: allocationCode, description: `${allocationCode} proposed for ${ship.ship_name}, awaiting operator approval` })
    const [view] = await allocations.list({ where: 'a.id=?', params: [result.insertId] }, tx.q)
    return view
  })
}

async function releaseAllocation(tx, allocation, status) {
  await releaseReservations(tx, 'allocation_id=?', [allocation.id])
  if (allocation.warehouse_id && allocation.reserved_units) await adjustCapacity(tx, allocation.warehouse_id, { reserved: -allocation.reserved_units })
  await tx.q('UPDATE allocations SET allocation_status=?, reserved_units=0 WHERE id=?', [status, allocation.id])
  tx.emit('allocation_updated', { allocationId: allocation.allocation_code, status })
}

/** Operator approval: re-validates under row locks, then reserves everything or nothing. */
export function confirm({ allocationId }, user) {
  return withTransaction(async tx => {
    const allocation = await findByRef('allocation', allocationId, { tx, lock: true })
    if (allocation.allocation_status !== 'recommended') throw conflict(`${allocation.allocation_code} is already ${allocation.allocation_status.replace('_', ' ')}`)
    const ship = await findByRef('ship', allocation.ship_id, { tx, lock: true })
    const current = await openAllocation(tx.q, ship.id, 'FOR UPDATE')
    assertPlannable(ship, current)
    if (current) {
      // Approving a revised plan supersedes the disrupted one inside the same transaction.
      await releaseAllocation(tx, current, 'cancelled')
      await tx.q('UPDATE ships SET assigned_dock_id=NULL WHERE id=?', [ship.id])
    }
    const linked = async (table, key) => (await tx.q(`SELECT ${key} AS id FROM ${table} WHERE allocation_id=? ORDER BY ${key}`, [allocation.id])).map(r => String(r.id))
    const assignment = {
      dockId: String(allocation.dock_id), craneIds: await linked('allocation_cranes', 'crane_id'), vehicleIds: await linked('allocation_vehicles', 'vehicle_id'),
      driverIds: await linked('allocation_drivers', 'driver_id'), warehouseId: allocation.warehouse_id ? String(allocation.warehouse_id) : null,
    }
    const start = new Date(Math.max(Date.now(), allocation.estimated_start.getTime()))
    start.setMilliseconds(0)
    const end = new Date(start.getTime() + (allocation.estimated_completion - allocation.estimated_start))
    const resolved = await resolveAssignment(tx, ship, assignment, start, end, { allocationId: 0, keys: new Set() }, { lock: true })
    if (resolved.problems.length) throw conflict(`The recommendation is no longer valid: ${resolved.problems.join('; ')}. Generate a new one.`, resolved.problems)

    const inPort = ship.status !== 'approaching'
    const working = inPort ? 'busy' : 'reserved'
    const slot = { allocationId: allocation.id, start, end }
    await reserve(tx, 'dock', resolved.dock, slot)
    await tx.q('UPDATE docks SET status=?, current_ship_id=? WHERE id=?', [inPort ? 'occupied' : 'reserved', ship.id, resolved.dock.id])
    for (const crane of resolved.cranes) {
      await reserve(tx, 'crane', crane, slot)
      await tx.q('UPDATE cranes SET status=?, current_dock_id=? WHERE id=?', [working, resolved.dock.id, crane.id])
      tx.emit('crane_status_changed', { craneId: crane.crane_name, status: working, dockId: resolved.dock.dock_name })
    }
    for (const [index, vehicle] of resolved.vehicles.entries()) {
      const driver = resolved.drivers[index]
      await reserve(tx, 'vehicle', vehicle, slot)
      await reserve(tx, 'driver', driver, slot)
      await tx.q('UPDATE vehicles SET status=? WHERE id=?', [working, vehicle.id])
      await tx.q('UPDATE drivers SET assigned_vehicle_id=NULL WHERE assigned_vehicle_id=? AND id<>?', [vehicle.id, driver.id])
      await tx.q('UPDATE drivers SET current_status=?, assigned_vehicle_id=? WHERE id=?', [working, vehicle.id, driver.id])
      tx.emit('vehicle_status_changed', { vehicleId: vehicle.vehicle_number, status: working })
    }
    const units = resolved.warehouse ? ship.cargo_quantity : 0
    if (units) await adjustCapacity(tx, resolved.warehouse.id, { reserved: units })
    await tx.q("UPDATE allocations SET allocation_status='confirmed', reserved_units=?, estimated_start=?, estimated_completion=?, confirmed_by=?, confirmed_at=? WHERE id=?",
      [units, start, end, user?.id ?? null, new Date(), allocation.id])
    await tx.q('UPDATE ships SET assigned_dock_id=?, status=? WHERE id=?', [resolved.dock.id, inPort ? 'berthed' : 'approaching', ship.id])
    // Other open proposals for this ship are now obsolete.
    await tx.q("UPDATE allocations SET allocation_status='cancelled' WHERE ship_id=? AND allocation_status='recommended' AND id<>?", [ship.id, allocation.id])
    const waiting = await tx.q("SELECT * FROM containers WHERE ship_id=? AND status='waiting_queue' FOR UPDATE", [ship.id])
    for (const container of waiting) await transition(tx, container, 'allocated', { note: `Allocated under ${allocation.allocation_code}` })

    await logEvent(tx, { type: 'allocation_confirmed', resourceType: 'allocation', resourceId: allocation.allocation_code, description: `${allocation.allocation_code} confirmed: ${ship.ship_name} to ${resolved.dock.dock_name}` })
    const [view] = await allocations.list({ where: 'a.id=?', params: [allocation.id] }, tx.q)
    tx.emit('allocation_created', view)
    tx.emit('dock_allocated', { dockId: resolved.dock.dock_name, shipId: ship.ship_code, allocationId: allocation.allocation_code })
    return view
  })
}

/** Unloading finished: store the remaining cargo, free every resource and close the berth visit. */
export async function completeInTransaction(tx, allocationRef) {
  const allocation = await findByRef('allocation', allocationRef, { tx, lock: true })
  if (!['confirmed', 'needs_attention'].includes(allocation.allocation_status)) throw conflict(`${allocation.allocation_code} is not active`)
  const ship = await findByRef('ship', allocation.ship_id, { tx, lock: true })
  if (ship.status === 'approaching') throw conflict(`${ship.ship_name} has not arrived yet`)
  const pending = await tx.q("SELECT * FROM containers WHERE ship_id=? AND status IN ('waiting_queue','allocated','loading') ORDER BY id FOR UPDATE", [ship.id])
  let unstored = 0
  for (const container of pending) {
    try {
      await transition(tx, container, 'warehouse', { note: `Unloaded under ${allocation.allocation_code}` })
    } catch (error) {
      if (error.status !== 409) throw error
      unstored++
    }
  }
  await releaseAllocation(tx, await findByRef('allocation', allocation.id, { tx }), 'completed')
  await tx.q("UPDATE ships SET status='departed', departed_at=?, assigned_dock_id=NULL WHERE id=?", [new Date(), ship.id])
  await logEvent(tx, { type: 'allocation_completed', resourceType: 'allocation', resourceId: allocation.allocation_code, severity: unstored ? 'warning' : 'info', description: `${allocation.allocation_code} completed; ${ship.ship_name} departed${unstored ? ` (${unstored} containers still need storage)` : ''}` })
  tx.emit('ship_updated', (await ships.list({ where: 's.id=?', params: [ship.id] }, tx.q))[0])
  return (await allocations.list({ where: 'a.id=?', params: [allocation.id] }, tx.q))[0]
}

export const complete = id => withTransaction(tx => completeInTransaction(tx, id))

/** Rejects a proposal, or cancels a confirmed allocation and frees its resources. */
export function cancel(id) {
  return withTransaction(async tx => {
    const allocation = await findByRef('allocation', id, { tx, lock: true })
    if (allocation.allocation_status === 'recommended') {
      await tx.q("UPDATE allocations SET allocation_status='rejected' WHERE id=?", [allocation.id])
      tx.emit('allocation_updated', { allocationId: allocation.allocation_code, status: 'rejected' })
    } else if (['confirmed', 'needs_attention'].includes(allocation.allocation_status)) {
      const ship = await findByRef('ship', allocation.ship_id, { tx, lock: true })
      await releaseAllocation(tx, allocation, 'cancelled')
      await tx.q("UPDATE ships SET assigned_dock_id=NULL, status=IF(status='berthed','arrived',status) WHERE id=?", [ship.id])
    } else throw conflict(`${allocation.allocation_code} is already ${allocation.allocation_status}`)
    await logEvent(tx, { type: 'allocation_cancelled', resourceType: 'allocation', resourceId: allocation.allocation_code, description: `${allocation.allocation_code} rejected or cancelled by operator` })
    return (await allocations.list({ where: 'a.id=?', params: [allocation.id] }, tx.q))[0]
  })
}
