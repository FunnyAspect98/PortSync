import { query } from '../db/pool.js'
import { notFound } from '../utils/errors.js'
import { iso, clock, durationLabel } from '../utils/format.js'

const TABLES = {
  ship: ['ships', ['ship_code']],
  dock: ['docks', ['dock_name']],
  crane: ['cranes', ['crane_name']],
  vehicle: ['vehicles', ['vehicle_number']],
  driver: ['drivers', ['driver_code']],
  warehouse: ['warehouses', ['warehouse_code']],
  container: ['containers', ['container_number', 'booking_ref']],
  allocation: ['allocations', ['allocation_code']],
}

const label = type => type[0].toUpperCase() + type.slice(1)

/** Looks a record up by numeric id or public code. Pass a transaction and lock=true to lock the row. */
export async function findByRef(type, ref, { tx, lock = false } = {}) {
  const [table, codeColumns] = TABLES[type]
  const numeric = /^\d+$/.test(String(ref))
  const where = numeric ? 'id = ?' : codeColumns.map(c => `${c} = ?`).join(' OR ')
  const params = numeric ? [Number(ref)] : codeColumns.map(() => String(ref))
  const run = tx ? tx.q : query
  const [row] = await run(`SELECT * FROM ${table} WHERE ${where} LIMIT 1${lock ? ' FOR UPDATE' : ''}`, params)
  if (!row) throw notFound(`${label(type)} ${ref}`)
  return row
}

export const spaced = status => status.replace(/_/g, ' ')

export const ships = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT s.*, d.dock_name FROM ships s LEFT JOIN docks d ON d.id = s.assigned_dock_id
      WHERE ${where} ORDER BY FIELD(s.status,'approaching','arrived','berthed','departed'), s.eta`, params)
    return rows.map(s => ({
      id: s.ship_code, dbId: s.id, name: s.ship_name, eta: clock(s.eta), etaAt: iso(s.eta), delayMinutes: s.delay_minutes,
      actualArrival: clock(s.actual_arrival), actualArrivalAt: iso(s.actual_arrival), departedAt: iso(s.departed_at),
      cargo: s.cargo_quantity, priority: s.priority, length: s.length_m, beam: s.beam_m, draft: s.draft_m,
      destination: s.destination, status: s.status, dock: s.dock_name,
    }))
  },
}

export const docks = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT d.*, s.ship_name, s.ship_code,
        (SELECT GROUP_CONCAT(c.crane_name ORDER BY c.crane_name) FROM cranes c WHERE c.current_dock_id = d.id) AS crane_names,
        (SELECT MAX(r.end_time) FROM resource_reservations r WHERE r.resource_type='dock' AND r.resource_id=d.id AND r.status='active') AS busy_until
      FROM docks d LEFT JOIN ships s ON s.id = d.current_ship_id WHERE ${where} ORDER BY d.dock_name`, params)
    return rows.map(d => ({
      id: d.dock_name, dbId: d.id, name: d.dock_name, capacity: d.capacity, length: d.max_ship_length, maxShipLength: d.max_ship_length,
      draft: d.max_draft, status: d.status, location: d.location, ship: d.ship_name, shipId: d.ship_code,
      crane: d.crane_names, cranes: d.crane_names ? d.crane_names.split(',') : [],
      availableAt: d.status === 'available' ? 'Now' : clock(d.busy_until) || 'To be confirmed', availableAtTime: iso(d.busy_until),
    }))
  },
}

export const cranes = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT c.*, d.dock_name FROM cranes c LEFT JOIN docks d ON d.id = c.current_dock_id WHERE ${where} ORDER BY c.crane_name`, params)
    return rows.map(c => ({
      id: c.crane_name, dbId: c.id, name: c.crane_name, type: c.crane_type, capacity: c.capacity, health: c.health,
      status: c.status, dock: c.dock_name, operatingHours: c.operating_hours,
    }))
  },
}

export const vehicles = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT v.*, (SELECT dr.driver_code FROM drivers dr WHERE dr.assigned_vehicle_id = v.id ORDER BY dr.id LIMIT 1) AS driver_code
      FROM vehicles v WHERE ${where} ORDER BY v.vehicle_number`, params)
    return rows.map(v => ({
      id: v.vehicle_number, dbId: v.id, number: v.vehicle_number, type: v.vehicle_type, capacity: v.capacity, fuel: v.fuel_level,
      health: v.health, status: v.status, location: v.current_location, maintenanceStatus: v.maintenance_status, driver: v.driver_code,
    }))
  },
}

export const drivers = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT dr.*, v.vehicle_number FROM drivers dr LEFT JOIN vehicles v ON v.id = dr.assigned_vehicle_id
      WHERE ${where} ORDER BY dr.driver_code`, params)
    return rows.map(d => ({
      id: d.driver_code, dbId: d.id, name: d.driver_name, qualification: d.qualification, availability: Boolean(d.availability),
      dutyHours: d.duty_hours, duty: durationLabel(d.duty_hours), status: d.current_status, vehicle: d.vehicle_number,
    }))
  },
}

export const warehouses = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT * FROM warehouses WHERE ${where} ORDER BY warehouse_code`, params)
    return rows.map(w => ({
      id: w.warehouse_code, dbId: w.id, name: w.warehouse_name, zone: w.location, location: w.location,
      capacity: w.total_capacity, used: w.occupied_capacity, reserved: w.reserved_capacity,
      available: w.total_capacity - w.occupied_capacity - w.reserved_capacity,
      occupancy: Math.round((w.occupied_capacity / w.total_capacity) * 100), status: w.status,
    }))
  },
}

export const containers = {
  async list({ where = '1=1', params = [], limit = 1000, offset = 0, history = false } = {}, run = query) {
    const rows = await run(`SELECT c.*, s.ship_code, w.warehouse_code,
        (SELECT MIN(dp.scheduled_departure) FROM dispatches dp WHERE dp.container_id = c.id AND dp.status IN ('scheduled','loading')) AS departure
      FROM containers c LEFT JOIN ships s ON s.id = c.ship_id LEFT JOIN warehouses w ON w.id = c.warehouse_id
      WHERE ${where} ORDER BY c.id LIMIT ? OFFSET ?`, [...params, limit, offset])
    const entries = history && rows.length
      ? await run('SELECT * FROM container_history WHERE container_id IN (?) ORDER BY id', [rows.map(r => r.id)])
      : []
    return rows.map(c => {
      const own = entries.filter(e => e.container_id === c.id)
      return {
        id: c.container_number, dbId: c.id, booking: c.booking_ref, shipId: c.ship_code, warehouseId: c.warehouse_code,
        cargo: c.cargo_type, type: c.container_type, teu: c.teu, priority: c.priority, weight: c.weight, yard: c.current_location,
        location: c.current_location, destination: c.destination, status: spaced(c.status), transportMode: c.transport_mode,
        estimatedDispatch: ['in_transit', 'delivered'].includes(c.status) ? 'Dispatched' : clock(c.departure),
        ...(history ? {
          history: own.map(e => e.note),
          movements: own.map(e => ({ status: spaced(e.status), location: e.location, note: e.note, at: iso(e.created_at) })),
        } : {}),
      }
    })
  },
}

export const allocations = {
  async list({ where = '1=1', params = [] } = {}, run = query) {
    const rows = await run(`SELECT a.*, s.ship_code, s.ship_name, d.dock_name, w.warehouse_code
      FROM allocations a JOIN ships s ON s.id = a.ship_id JOIN docks d ON d.id = a.dock_id
      LEFT JOIN warehouses w ON w.id = a.warehouse_id WHERE ${where} ORDER BY a.id DESC LIMIT 200`, params)
    if (!rows.length) return []
    const ids = rows.map(r => r.id)
    const detail = (link, table, key, column) =>
      run(`SELECT l.allocation_id, t.${column} AS code FROM ${link} l JOIN ${table} t ON t.id = l.${key} WHERE l.allocation_id IN (?) ORDER BY t.${column}`, [ids])
    const craneRows = await detail('allocation_cranes', 'cranes', 'crane_id', 'crane_name')
    const vehicleRows = await detail('allocation_vehicles', 'vehicles', 'vehicle_id', 'vehicle_number')
    const driverRows = await detail('allocation_drivers', 'drivers', 'driver_id', 'driver_code')
    return rows.map(a => {
      const of = list => list.filter(x => x.allocation_id === a.id).map(x => x.code)
      const assignments = { dockId: a.dock_name, craneIds: of(craneRows), vehicleIds: of(vehicleRows), driverIds: of(driverRows), warehouseId: a.warehouse_code }
      return {
        id: a.allocation_code, allocationId: a.allocation_code, dbId: a.id, shipId: a.ship_code, shipName: a.ship_name,
        status: a.allocation_status, approved: ['confirmed', 'needs_attention', 'completed'].includes(a.allocation_status),
        score: a.score === null ? null : Math.round(a.score), reasons: a.reasons || [], alternatives: a.alternatives || [],
        assignments,
        resources: {
          Dock: assignments.dockId, Crane: assignments.craneIds.join(', '), Vehicle: assignments.vehicleIds.join(', '),
          Driver: assignments.driverIds.join(', '), ...(a.warehouse_code ? { Warehouse: a.warehouse_code } : {}),
        },
        reservedUnits: a.reserved_units, estimatedStart: iso(a.estimated_start), estimatedCompletion: iso(a.estimated_completion),
        eta: durationLabel(Math.max(0, (a.estimated_completion - a.estimated_start) / 3600000)),
        createdAt: iso(a.created_at), confirmedAt: iso(a.confirmed_at),
      }
    })
  },
}
