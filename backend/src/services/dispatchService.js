import { query, withTransaction } from '../db/pool.js'
import { findByRef, spaced } from '../models/index.js'
import { badRequest, conflict, notFound } from '../utils/errors.js'
import { addMinutes, clock, iso, parseWhen, tempCode } from '../utils/format.js'
import { driverProblems, vehicleProblems } from './rules.js'
import { RESOURCE, findOverlaps, releaseReservations, reserve } from './reservations.js'
import { transition } from './containerService.js'
import { logEvent } from './events.js'

const ROAD_TRIP_HOURS = 4
const NEXT = { scheduled: ['loading', 'cancelled'], loading: ['in_transit', 'cancelled'], in_transit: ['delivered'], delivered: [], cancelled: [] }
const MODE = { road: 'Road', rail: 'Rail' }
const NOT_DISPATCHED = "NOT EXISTS (SELECT 1 FROM dispatches dp WHERE dp.container_id=c.id AND dp.status IN ('scheduled','loading','in_transit'))"

/** A dispatch is a consignment: one row per container sharing a dispatch code. */
export async function listDispatches({ code, run = query } = {}) {
  const rows = await run(`SELECT dp.*, c.container_number, v.vehicle_number, dr.driver_code, g.pass_number, g.issued_at
    FROM dispatches dp JOIN containers c ON c.id=dp.container_id LEFT JOIN vehicles v ON v.id=dp.vehicle_id
    LEFT JOIN drivers dr ON dr.id=dp.driver_id LEFT JOIN gate_passes g ON g.dispatch_code=dp.dispatch_code
    ${code ? 'WHERE dp.dispatch_code=?' : ''} ORDER BY dp.id`, code ? [code] : [])
  const groups = new Map()
  for (const r of rows) {
    if (!groups.has(r.dispatch_code)) {
      groups.set(r.dispatch_code, {
        id: r.dispatch_code, mode: MODE[r.transport_mode], transportMode: r.transport_mode, destination: r.destination, status: spaced(r.status),
        departure: clock(r.scheduled_departure), scheduledDeparture: iso(r.scheduled_departure), departedAt: iso(r.departed_at), deliveredAt: iso(r.delivered_at),
        gatePass: r.pass_number ? 'Generated' : 'Pending', gatePassNumber: r.pass_number, gatePassIssuedAt: iso(r.issued_at),
        containers: 0, containerIds: [], assignments: [],
      })
    }
    const group = groups.get(r.dispatch_code)
    group.containers++
    group.containerIds.push(r.container_number)
    group.assignments.push({ containerId: r.container_number, vehicleId: r.vehicle_number, driverId: r.driver_code })
  }
  return [...groups.values()].reverse()
}

export async function getDispatch(code, run = query) {
  const [found] = await listDispatches({ code, run })
  if (!found) throw notFound(`Dispatch ${code}`)
  return found
}

async function pickContainers(tx, body) {
  const refs = body.containerIds || (body.containerId ? [body.containerId] : null)
  if (refs) {
    const rows = []
    for (const ref of refs) {
      const c = await findByRef('container', ref, { tx, lock: true })
      const [free] = await tx.q(`SELECT c.id FROM containers c WHERE c.id=? AND ${NOT_DISPATCHED}`, [c.id])
      if (!free) throw conflict(`${c.container_number} is already on an active dispatch`)
      if (c.status !== 'warehouse') throw conflict(`${c.container_number} must be stored in a warehouse before dispatch (it is ${spaced(c.status)})`)
      if (rows.some(r => r.id === c.id)) throw badRequest(`${c.container_number} is listed twice`)
      rows.push(c)
    }
    return rows
  }
  if (!body.destination) throw badRequest('destination is required when dispatching by quantity')
  const rows = await tx.q(`SELECT c.* FROM containers c WHERE c.status='warehouse' AND c.destination=? AND ${NOT_DISPATCHED}
    ORDER BY FIELD(c.priority,'high','medium','low'), c.id LIMIT ? FOR UPDATE`, [body.destination, body.containers])
  if (rows.length < body.containers) throw conflict(`Only ${rows.length} stored containers are ready for ${body.destination}; ${body.containers} requested`)
  return rows
}

/** Picks the first eligible vehicle or driver (eligibility only, not optimization), or validates the requested one. */
async function pickCrew(tx, type, requested, load, start, end, used) {
  const { table, code: nameColumn, status } = RESOURCE[type]
  const candidates = requested
    ? [await findByRef(type, requested, { tx, lock: true })]
    : await tx.q(`SELECT * FROM ${table} WHERE ${status}='available' ORDER BY ${type === 'vehicle' ? 'capacity, fuel_level DESC' : 'duty_hours'}, id FOR UPDATE`)
  for (const row of candidates) {
    if (used.has(row.id)) continue
    const problems = type === 'vehicle' ? vehicleProblems(row, load) : driverProblems(row)
    if (row[status] !== 'available') problems.push(`${row[nameColumn]} is ${spaced(row[status])}`)
    if ((await findOverlaps(tx.q, type, row.id, start, end)).length) problems.push(`${row[nameColumn]} is already assigned in an overlapping time slot`)
    if (!problems.length) {
      used.add(row.id)
      return row
    }
    if (requested) throw conflict(problems.join('; '))
  }
  throw conflict(`Not enough eligible ${type}s are available for this road dispatch`)
}

export function createDispatch(body) {
  return withTransaction(async tx => {
    const { mode } = body
    const departure = body.departure ? parseWhen(body.departure) : addMinutes(new Date(), 60)
    if (!departure) throw badRequest('departure must be an ISO date-time or HH:MM')
    departure.setMilliseconds(0)
    const end = addMinutes(departure, ROAD_TRIP_HOURS * 60)
    const rows = await pickContainers(tx, body)
    const destination = body.destination || rows[0].destination
    if (rows.some(c => c.destination !== destination)) throw conflict('All containers in a dispatch must share its destination')
    if (mode === 'road' && rows.length > 1 && (body.vehicleId || body.driverId)) throw badRequest('A specific vehicle or driver can only be named for a single-container road dispatch')

    const temp = tempCode()
    const used = { vehicle: new Set(), driver: new Set() }
    let dispatchCode = temp
    for (const container of rows) {
      let vehicle = null
      let driver = null
      if (mode === 'road') {
        vehicle = await pickCrew(tx, 'vehicle', body.vehicleId, container.weight, departure, end, used.vehicle)
        driver = await pickCrew(tx, 'driver', body.driverId, 0, departure, end, used.driver)
      }
      const result = await tx.q('INSERT INTO dispatches (dispatch_code, container_id, transport_mode, destination, vehicle_id, driver_id, scheduled_departure) VALUES (?,?,?,?,?,?,?)',
        [dispatchCode, container.id, mode, destination, vehicle?.id ?? null, driver?.id ?? null, departure])
      if (dispatchCode === temp) {
        dispatchCode = `DSP-${1000 + result.insertId}`
        await tx.q('UPDATE dispatches SET dispatch_code=? WHERE id=?', [dispatchCode, result.insertId])
      }
      if (vehicle) {
        const slot = { dispatchCode, start: departure, end }
        await reserve(tx, 'vehicle', vehicle, slot)
        await reserve(tx, 'driver', driver, slot)
        await tx.q("UPDATE vehicles SET status='reserved' WHERE id=?", [vehicle.id])
        await tx.q('UPDATE drivers SET assigned_vehicle_id=NULL WHERE assigned_vehicle_id=? AND id<>?', [vehicle.id, driver.id])
        await tx.q("UPDATE drivers SET current_status='reserved', assigned_vehicle_id=? WHERE id=?", [vehicle.id, driver.id])
      }
      await transition(tx, container, 'dispatch', { transportMode: mode, note: `Scheduled on ${dispatchCode} (${MODE[mode]}) to ${destination}` })
    }
    await logEvent(tx, { type: 'dispatch_created', resourceType: 'dispatch', resourceId: dispatchCode, description: `${dispatchCode}: ${rows.length} container(s) by ${mode} to ${destination}` })
    const view = await getDispatch(dispatchCode, tx.q)
    tx.emit('dispatch_created', view)
    return view
  })
}

async function lockRows(tx, code) {
  const rows = await tx.q('SELECT * FROM dispatches WHERE dispatch_code=? ORDER BY id FOR UPDATE', [code])
  if (!rows.length) throw notFound(`Dispatch ${code}`)
  return rows
}

const crewMissing = rows => rows[0].transport_mode === 'road' && rows.some(r => !r.vehicle_id || !r.driver_id)

/** Fills road containers that lost their vehicle or driver (breakdown, off duty). */
async function restoreCrew(tx, code, rows) {
  const used = { vehicle: new Set(), driver: new Set() }
  const start = new Date(Math.max(Date.now(), rows[0].scheduled_departure.getTime()))
  const end = addMinutes(start, ROAD_TRIP_HOURS * 60)
  for (const row of rows) {
    for (const type of ['vehicle', 'driver']) {
      if (row[`${type}_id`]) continue
      const load = type === 'vehicle' ? (await findByRef('container', row.container_id, { tx })).weight : 0
      const picked = await pickCrew(tx, type, null, load, start, end, used[type])
      await reserve(tx, type, picked, { dispatchCode: code, start, end })
      await tx.q(`UPDATE ${RESOURCE[type].table} SET ${RESOURCE[type].status}='reserved' WHERE id=?`, [picked.id])
      await tx.q(`UPDATE dispatches SET ${type}_id=? WHERE id=?`, [picked.id, row.id])
      row[`${type}_id`] = picked.id
    }
    await tx.q('UPDATE drivers SET assigned_vehicle_id=? WHERE id=?', [row.vehicle_id, row.driver_id])
  }
}

export function issueGatePass(code, user) {
  return withTransaction(async tx => {
    const rows = await lockRows(tx, code)
    if (!['scheduled', 'loading'].includes(rows[0].status)) throw conflict('Gate passes are only issued before departure')
    if (crewMissing(rows)) await restoreCrew(tx, code, rows)
    const [existing] = await tx.q('SELECT id FROM gate_passes WHERE dispatch_code=?', [code])
    if (existing) throw conflict(`${code} already has a gate pass`)
    const result = await tx.q('INSERT INTO gate_passes (pass_number, dispatch_code, issued_by) VALUES (?,?,?)', [tempCode(), code, user?.id ?? null])
    const pass = `GP-${String(result.insertId).padStart(5, '0')}`
    await tx.q('UPDATE gate_passes SET pass_number=? WHERE id=?', [pass, result.insertId])
    await logEvent(tx, { type: 'gate_pass_issued', resourceType: 'dispatch', resourceId: code, description: `Gate pass ${pass} issued for ${code}` })
    const view = await getDispatch(code, tx.q)
    tx.emit('dispatch_updated', view)
    return view
  })
}

export function updateDispatchStatus(code, status) {
  return withTransaction(async tx => {
    const rows = await lockRows(tx, code)
    const current = rows[0].status
    if (!NEXT[current].includes(status)) throw conflict(`${code} cannot move from ${spaced(current)} to ${spaced(status)}`, { allowed: NEXT[current] })
    if (status === 'in_transit') {
      const [pass] = await tx.q('SELECT id FROM gate_passes WHERE dispatch_code=?', [code])
      if (!pass) throw conflict(`${code} needs a gate pass before departure`)
      if (crewMissing(rows)) await restoreCrew(tx, code, rows)
    }
    const stamp = { in_transit: 'departed_at', delivered: 'delivered_at' }[status]
    await tx.q(`UPDATE dispatches SET status=?${stamp ? `, ${stamp}=?` : ''} WHERE dispatch_code=?`, stamp ? [status, new Date(), code] : [status, code])
    for (const row of rows) {
      const container = await findByRef('container', row.container_id, { tx, lock: true })
      if (status === 'in_transit' || status === 'delivered') {
        await transition(tx, container, status, { note: status === 'delivered' ? `Delivered to ${row.destination}` : `Departed on ${code}` })
        tx.emit('container_status_changed', { containerId: container.container_number, status: spaced(status) })
      } else if (status === 'cancelled') {
        await transition(tx, container, 'warehouse', { note: `${code} cancelled` })
      }
      if (status === 'in_transit' && row.vehicle_id) {
        await tx.q("UPDATE vehicles SET status='busy', current_location=? WHERE id=?", [`En route to ${row.destination}`.slice(0, 80), row.vehicle_id])
        await tx.q("UPDATE drivers SET current_status='busy' WHERE id=?", [row.driver_id])
      }
    }
    if (status === 'delivered' || status === 'cancelled') {
      await releaseReservations(tx, 'dispatch_code=?', [code])
      const ids = rows.map(r => r.vehicle_id).filter(Boolean)
      if (status === 'delivered' && ids.length) await tx.q("UPDATE vehicles SET current_location='Returning to terminal' WHERE id IN (?)", [ids])
    }
    await logEvent(tx, { type: status === 'delivered' ? 'dispatch_completed' : 'dispatch_status_changed', resourceType: 'dispatch', resourceId: code, description: `${code} is now ${spaced(status)}` })
    const view = await getDispatch(code, tx.q)
    tx.emit(status === 'delivered' ? 'dispatch_completed' : 'dispatch_updated', view)
    return view
  })
}
