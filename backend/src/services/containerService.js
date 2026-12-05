import { withTransaction } from '../db/pool.js'
import { findByRef, containers, spaced } from '../models/index.js'
import { badRequest, conflict } from '../utils/errors.js'
import { code, tempCode } from '../utils/format.js'
import { adjustCapacity } from './warehouseService.js'
import { logEvent } from './events.js'

export const LIFECYCLE = {
  waiting_queue: ['allocated'],
  allocated: ['loading', 'waiting_queue'],
  loading: ['in_transit', 'warehouse'],
  in_transit: ['warehouse', 'delivered'],
  warehouse: ['loading', 'dispatch'],
  dispatch: ['in_transit', 'warehouse'],
  delivered: [],
}

export const normaliseStatus = value => String(value).trim().toLowerCase().replace(/[\s-]+/g, '_')

const HELD = `SELECT * FROM allocations WHERE ship_id=? AND allocation_status IN ('confirmed','needs_attention') AND reserved_units >= ?`

async function chooseTarget(tx, container, warehouseRef) {
  if (warehouseRef) {
    const { id } = await findByRef('warehouse', warehouseRef, { tx })
    const [allocation] = await tx.q(`${HELD} AND warehouse_id=? ORDER BY id DESC LIMIT 1 FOR UPDATE`, [container.ship_id ?? 0, container.teu, id])
    return { warehouseId: id, allocation }
  }
  // Prefer space already reserved for this ship, otherwise the emptiest operational warehouse.
  const [allocation] = await tx.q(`${HELD} AND warehouse_id IS NOT NULL ORDER BY id DESC LIMIT 1 FOR UPDATE`, [container.ship_id ?? 0, container.teu])
  if (allocation) return { warehouseId: allocation.warehouse_id, allocation }
  const [free] = await tx.q(`SELECT id FROM warehouses WHERE status='operational' AND total_capacity-occupied_capacity-reserved_capacity >= ?
    ORDER BY (occupied_capacity+reserved_capacity)/total_capacity LIMIT 1`, [container.teu])
  if (!free) throw conflict('No warehouse has space for this container')
  return { warehouseId: free.id }
}

/** Moves a locked container to a new lifecycle status, keeping warehouse occupancy in step. */
export async function transition(tx, container, status, { warehouseRef, location, note, transportMode } = {}) {
  let warehouseId = container.warehouse_id
  let place = location
  if (status === 'warehouse') {
    if (!warehouseId || warehouseRef) {
      const target = await chooseTarget(tx, container, warehouseRef)
      if (target.warehouseId !== warehouseId) {
        if (warehouseId) await adjustCapacity(tx, warehouseId, { occupied: -container.teu })
        // Arriving cargo converts reserved space into occupied space.
        if (target.allocation) await tx.q('UPDATE allocations SET reserved_units=reserved_units-? WHERE id=?', [container.teu, target.allocation.id])
        await adjustCapacity(tx, target.warehouseId, { occupied: container.teu, reserved: target.allocation ? -container.teu : 0 })
        warehouseId = target.warehouseId
      }
    }
    place ||= (await findByRef('warehouse', warehouseId, { tx })).warehouse_code
  } else if (['in_transit', 'delivered'].includes(status) && warehouseId) {
    await adjustCapacity(tx, warehouseId, { occupied: -container.teu })
    warehouseId = null
  }
  place ||= status === 'in_transit' ? `En route to ${container.destination}` : status === 'delivered' ? container.destination : container.current_location
  place = place.slice(0, 80)
  await tx.q('UPDATE containers SET status=?, warehouse_id=?, current_location=?, transport_mode=COALESCE(?, transport_mode) WHERE id=?',
    [status, warehouseId, place, transportMode ?? null, container.id])
  await tx.q('INSERT INTO container_history (container_id, status, location, note) VALUES (?,?,?,?)',
    [container.id, status, place, (note || `Status updated to ${spaced(status)}`).slice(0, 255)])
  Object.assign(container, { status, warehouse_id: warehouseId, current_location: place })
}

export function updateStatus(ref, body) {
  return withTransaction(async tx => {
    const container = await findByRef('container', ref, { tx, lock: true })
    const status = normaliseStatus(body.status)
    if (!LIFECYCLE[status]) throw badRequest(`Unknown container status "${body.status}"`)
    const allowed = LIFECYCLE[container.status]
    if (!allowed.includes(status)) {
      throw conflict(`${container.container_number} cannot move from "${spaced(container.status)}" to "${spaced(status)}". Allowed next: ${allowed.map(spaced).join(', ') || 'none'}`, { allowed: allowed.map(spaced) })
    }
    const [dispatched] = await tx.q("SELECT dispatch_code FROM dispatches WHERE container_id=? AND status IN ('scheduled','loading','in_transit') LIMIT 1", [container.id])
    if (dispatched) throw conflict(`${container.container_number} is managed by ${dispatched.dispatch_code}; update the dispatch instead`)
    if (status === 'dispatch') throw conflict('Create a dispatch to move a container into dispatch')
    await transition(tx, container, status, { warehouseRef: body.warehouseId, location: body.location, note: body.note })
    await logEvent(tx, { type: 'container_status_changed', resourceType: 'container', resourceId: container.container_number, description: `${container.container_number} moved to ${spaced(status)}` })
    tx.emit('container_status_changed', { containerId: container.container_number, status: spaced(status), location: container.current_location })
    const [view] = await containers.list({ where: 'c.id=?', params: [container.id], history: true }, tx.q)
    return view
  })
}

export const CARGO = ['Consumer electronics', 'Textiles', 'Food products', 'Machinery', 'Auto parts', 'Chemicals', 'Pharmaceuticals', 'Steel coils']
export const DESTINATIONS = ['Mumbai ICD', 'Delhi ICD', 'Pune Logistics Hub', 'Ahmedabad', 'Nagpur', 'Indore']

export async function insertContainer(tx, data) {
  const temp = tempCode()
  const result = await tx.q(`INSERT INTO containers (container_number, booking_ref, ship_id, cargo_type, container_type, teu, priority, weight, current_location, destination)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, [data.number || temp, data.booking || temp, data.shipId ?? null, data.cargo, data.type, data.teu, data.priority, data.weight, data.location.slice(0, 80), data.destination])
  const number = data.number || code('CONT', 1000 + result.insertId, 4)
  await tx.q('UPDATE containers SET container_number=?, booking_ref=? WHERE id=?', [number, data.booking || `BK-${7000 + result.insertId}`, result.insertId])
  await tx.q('INSERT INTO container_history (container_id, status, location, note) VALUES (?,?,?,?)', [result.insertId, 'waiting_queue', data.location.slice(0, 80), 'Vessel manifest received'])
  return result.insertId
}

/** Creates a simulated manifest of 20 ft containers for a ship. */
export async function generateManifest(tx, ship, count) {
  for (let i = 0; i < count; i++) {
    await insertContainer(tx, {
      shipId: ship.id, cargo: CARGO[i % CARGO.length], type: '20ft Dry', teu: 1, priority: ship.priority,
      weight: 8 + (i % 15), location: `On board ${ship.ship_name}`, destination: ship.destination || DESTINATIONS[i % DESTINATIONS.length],
    })
  }
}

export function registerContainer(body) {
  return withTransaction(async tx => {
    const ship = body.shipId ? await findByRef('ship', body.shipId, { tx }) : null
    const id = await insertContainer(tx, {
      number: body.containerNumber, booking: body.booking, shipId: ship?.id, cargo: body.cargoType, type: body.containerType,
      teu: body.containerType.startsWith('40') ? 2 : 1, priority: body.priority, weight: body.weight,
      location: body.location || (ship ? `On board ${ship.ship_name}` : 'Gate in'), destination: body.destination,
    })
    const [view] = await containers.list({ where: 'c.id=?', params: [id], history: true }, tx.q)
    await logEvent(tx, { type: 'container_registered', resourceType: 'container', resourceId: view.id, description: `${view.id} registered` })
    tx.emit('container_status_changed', { containerId: view.id, status: view.status, location: view.location })
    return view
  })
}
