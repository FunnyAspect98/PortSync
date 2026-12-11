import bcrypt from 'bcryptjs'
import { env } from '../config/env.js'
import { query, withTransaction } from './pool.js'
import { addMinutes, code } from '../utils/format.js'

// Child tables first.
const OPERATIONAL = ['resource_reservations', 'gate_passes', 'dispatches', 'allocation_cranes', 'allocation_vehicles', 'allocation_drivers', 'allocations',
  'container_history', 'containers', 'drivers', 'vehicles', 'cranes', 'maintenance', 'events', 'ships', 'docks', 'warehouses']

export async function seedUsers() {
  const hash = await bcrypt.hash(env.seedPassword(), 10)
  for (const [email, name, role] of [['admin@portsync.demo', 'Port Administrator', 'admin'], ['operator@portsync.demo', 'Port Operator', 'operator'], ['viewer@portsync.demo', 'Port Viewer', 'viewer']]) {
    await query('INSERT INTO users (email, name, password_hash, role) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash)', [email, name, hash, role])
  }
}

async function insert(tx, table, rows) {
  const columns = Object.keys(rows[0])
  await tx.q(`INSERT INTO ${table} (${columns.map(c => `\`${c}\``).join(',')}) VALUES ?`, [rows.map(r => columns.map(c => r[c]))])
}

const range = n => Array.from({ length: n }, (_, i) => i + 1)

/** Replaces all operational data with a consistent prototype scenario. All values are simulated. */
export async function seedOperationalData(now = new Date()) {
  now = new Date(now)
  now.setSeconds(0, 0)
  const at = minutes => addMinutes(now, minutes)
  await withTransaction(async tx => {
    await tx.q('SET FOREIGN_KEY_CHECKS=0')
    try {
      for (const table of OPERATIONAL) await tx.q(`DELETE FROM ${table}`)

      // 10 ships: 1-3 approaching, 4-9 berthed on six docks, 10 departed.
      const shipSpecs = [
        ['MV Ocean Star', 'high', 300, 12.5], ['Blue Horizon', 'high', 330, 13.5], ['MV Horizon', 'medium', 260, 11.0],
        ['Sea Falcon', 'medium', 280, 12.0], ['MV Pacific', 'high', 310, 13.0], ['Eastern Pearl', 'low', 240, 10.5],
        ['Coral Trader', 'medium', 255, 11.5], ['Northern Light', 'low', 230, 10.0], ['Indus Carrier', 'medium', 290, 12.0], ['Malabar Express', 'medium', 270, 11.5],
      ]
      // Containers per ship: 126 waiting on the approaching ships, 500 in total.
      const manifest = [42, 42, 42, 44, 44, 44, 44, 44, 44, 110]
      const types = i => (i % 9 === 0 ? ['40ft Reefer', 2] : i % 4 === 0 ? ['40ft Dry', 2] : ['20ft Dry', 1])
      const cargoOf = n => range(n).reduce((sum, i) => sum + types(i)[1], 0)
      const dockSpecs = [['D-01', 'North quay', 340, 14], ['D-02', 'Central quay', 350, 15], ['D-03', 'South quay', 330, 13.5], ['D-04', 'East quay', 380, 16],
        ['D-05', 'Outer quay', 340, 14], ['D-06', 'West quay', 300, 13], ['D-07', 'Feeder berth', 280, 12.5], ['D-08', 'Bulk berth', 320, 13]]
      const berths = { 4: 1, 5: 3, 6: 7, 7: 5, 8: 6, 9: 8 } // ship id -> dock id; D-02 and D-04 stay free

      await insert(tx, 'docks', dockSpecs.map(([dock_name, location, max_ship_length, max_draft], i) => ({
        id: i + 1, dock_name, capacity: 1500 + i * 100, max_ship_length, max_draft, status: 'available', location,
      })))
      await insert(tx, 'ships', shipSpecs.map(([ship_name, priority, length_m, draft_m], i) => {
        const id = i + 1
        const state = id <= 3 ? 'approaching' : id <= 9 ? 'berthed' : 'departed'
        const eta = id <= 3 ? at([60, 140, 260][i]) : id <= 9 ? at(-60 * (id - 2)) : at(-60 * 30)
        return {
          id, ship_name, ship_code: code('SHIP', id, 3), eta, actual_arrival: state === 'approaching' ? null : addMinutes(eta, 8),
          departed_at: state === 'departed' ? at(-60 * 22) : null, cargo_quantity: cargoOf(manifest[i]), priority, length_m,
          beam_m: Math.round(length_m / 7), draft_m, status: state, assigned_dock_id: berths[id] ?? null,
        }
      }))
      for (const [shipId, dockId] of Object.entries(berths)) await tx.q("UPDATE docks SET status='occupied', current_ship_id=? WHERE id=?", [Number(shipId), dockId])

      // 15 cranes: 1-8 working, 9-12 free, 13-15 in maintenance.
      await insert(tx, 'cranes', range(15).map(i => ({
        id: i, crane_name: code('CR', i), crane_type: i % 3 === 0 ? 'RTG' : 'STS', capacity: i % 3 === 0 ? 40 : 65,
        health: i >= 13 ? [58, 49, 63][i - 13] : 78 + ((i * 7) % 20), status: i <= 8 ? 'busy' : i <= 12 ? 'available' : 'maintenance',
        operating_hours: 1200 + i * 370,
      })))
      // 40 vehicles: 1-12 on berth jobs, 13-16 on road dispatch, 17-35 free, 36-40 unavailable.
      const vehicleTypes = ['Terminal tractor', 'Container truck', 'Container truck', 'Reach stacker']
      await insert(tx, 'vehicles', range(40).map(i => ({
        id: i, vehicle_number: code('TR', i), vehicle_type: vehicleTypes[i % 4], capacity: i % 4 === 3 ? 45 : 32 + (i % 3) * 4,
        fuel_level: i === 19 || i === 27 ? 24 : 52 + ((i * 11) % 47), health: i >= 36 ? 55 : 74 + ((i * 5) % 25),
        status: i <= 12 ? 'busy' : i <= 16 ? 'reserved' : i <= 35 ? 'available' : i <= 38 ? 'maintenance' : 'offline',
        current_location: i <= 12 ? 'Quay apron' : i >= 36 ? 'Workshop' : ['Yard A', 'Yard B', 'Gate 1', 'Gate 2'][i % 4],
        maintenance_status: i >= 36 ? 'in_service' : i % 13 === 0 ? 'due' : 'ok',
      })))
      // 45 drivers: 1-16 paired with working vehicles, 17-39 free, 40-45 off duty.
      const names = ['Aarav', 'Ishita', 'Kabir', 'Mira', 'Rohan', 'Ananya', 'Vikram', 'Sana', 'Dev']
      const surnames = ['Mehta', 'Rao', 'Shah', 'Nair', 'Iyer']
      await insert(tx, 'drivers', range(45).map(i => ({
        id: i, driver_code: code('DR', i), driver_name: `${names[(i - 1) % 9]} ${surnames[(i - 1) % 5]}`,
        qualification: i % 3 === 0 ? 'Yard tractor' : 'Heavy vehicle', availability: i <= 39,
        duty_hours: i >= 40 ? 10.5 : 1 + ((i * 13) % 70) / 10, assigned_vehicle_id: i <= 16 ? i : null,
        current_status: i <= 12 ? 'busy' : i <= 16 ? 'reserved' : i <= 39 ? 'available' : 'off_duty',
      })))

      // [code, name, zone, capacity, occupied]. Occupied includes untracked background stock.
      const warehouseSpecs = [['W-01', 'Central Container Yard', 'North yard', 5000, 3350], ['W-02', 'Export Warehouse', 'East zone', 3000, 2760],
        ['W-03', 'General Cargo Store', 'South zone', 4200, 2100], ['W-04', 'Reefer Yard', 'West zone', 2500, 1150], ['W-05', 'Rail-side Depot', 'Rail terminal', 3600, 1440]]
      await insert(tx, 'warehouses', warehouseSpecs.map(([warehouse_code, warehouse_name, location, total_capacity, occupied_capacity], i) => ({
        id: i + 1, warehouse_code, warehouse_name, total_capacity, occupied_capacity, location,
      })))

      const destinations = ['Mumbai ICD', 'Delhi ICD', 'Pune Logistics Hub', 'Ahmedabad', 'Nagpur', 'Indore']
      const cargo = ['Consumer electronics', 'Textiles', 'Food products', 'Machinery', 'Auto parts', 'Chemicals', 'Pharmaceuticals', 'Steel coils']
      const containerRows = []
      manifest.forEach((count, index) => {
        const shipId = index + 1
        for (const i of range(count)) {
          const id = containerRows.length + 1
          let status = 'waiting_queue'
          let destination = destinations[(id - 1) % 6]
          let dispatch = null
          if (shipId >= 4 && shipId <= 9) status = i <= 18 ? 'allocated' : i <= 28 ? 'loading' : 'warehouse'
          if (shipId === 10) {
            if (i <= 42) [status, destination, dispatch] = ['dispatch', 'Mumbai ICD', 'DSP-201']
            else if (i <= 46) [status, destination, dispatch] = ['dispatch', 'Pune Logistics Hub', 'DSP-202']
            else if (i <= 82) [status, destination, dispatch] = ['dispatch', 'Delhi ICD', 'DSP-203']
            else status = i <= 102 ? 'delivered' : 'warehouse'
          }
          const warehouse = ['warehouse', 'dispatch'].includes(status) ? [1, 3, 4, 5][id % 4] : null
          const location = status === 'waiting_queue' ? `On board ${shipSpecs[index][0]}` : status === 'delivered' ? destination
            : warehouse ? `${warehouseSpecs[warehouse - 1][0]} / ${'ABC'[id % 3]}-${String((id % 20) + 1).padStart(2, '0')}` : `Quay apron ${dockSpecs[berths[shipId] - 1][0]}`
          const [container_type, teu] = types(i)
          containerRows.push({
            id, container_number: `CONT-${1000 + id}`, booking_ref: `BK-${7000 + id}`, ship_id: shipId, warehouse_id: warehouse, cargo_type: cargo[id % 8],
            container_type, teu, priority: ['high', 'medium', 'medium', 'low'][id % 4], weight: 8 + (id % 20), current_location: location, destination, status,
            transport_mode: dispatch ? (dispatch === 'DSP-202' ? 'road' : 'rail') : null, dispatch,
          })
        }
      })
      await insert(tx, 'containers', containerRows.map(({ dispatch, ...row }) => row))
      await insert(tx, 'container_history', containerRows.map(c => ({ container_id: c.id, status: 'waiting_queue', location: 'Vessel', note: 'Vessel manifest received' })))
      await insert(tx, 'container_history', containerRows.filter(c => c.status !== 'waiting_queue')
        .map(c => ({ container_id: c.id, status: c.status, location: c.current_location, note: `Status updated to ${c.status.replace(/_/g, ' ')}` })))

      // Confirmed allocations for the berthed ships, each with cranes, two vehicles and two drivers.
      const reservations = []
      const slot = (resource_type, resource_id, allocation_id, dispatch_code, start_time, end_time) => reservations.push({ resource_type, resource_id, allocation_id, dispatch_code, start_time, end_time })
      const craneSets = [[1, 7], [2, 8], [3], [4], [5], [6]]
      for (const [index, [shipId, dockId]] of Object.entries(berths).entries()) {
        const id = index + 1
        const start = at(-60 * (Number(shipId) - 2))
        const end = at(90 + index * 55)
        await insert(tx, 'allocations', [{ id, allocation_code: code('AL', id, 4), ship_id: Number(shipId), dock_id: dockId, estimated_start: start, estimated_completion: end, allocation_status: 'confirmed', reasons: JSON.stringify(['Seeded baseline assignment']), confirmed_at: start }])
        slot('dock', dockId, id, null, start, end)
        for (const craneId of craneSets[index]) {
          await insert(tx, 'allocation_cranes', [{ allocation_id: id, crane_id: craneId }])
          await tx.q('UPDATE cranes SET current_dock_id=? WHERE id=?', [dockId, craneId])
          slot('crane', craneId, id, null, start, end)
        }
        for (const vehicleId of [index * 2 + 1, index * 2 + 2]) {
          await insert(tx, 'allocation_vehicles', [{ allocation_id: id, vehicle_id: vehicleId }])
          await insert(tx, 'allocation_drivers', [{ allocation_id: id, driver_id: vehicleId }])
          slot('vehicle', vehicleId, id, null, start, end)
          slot('driver', vehicleId, id, null, start, end)
        }
      }

      const departures = { 'DSP-201': at(180), 'DSP-202': at(45), 'DSP-203': at(300) }
      let crew = 12
      await insert(tx, 'dispatches', containerRows.filter(c => c.dispatch).map(c => {
        const road = c.dispatch === 'DSP-202'
        if (road) {
          crew++
          slot('vehicle', crew, null, c.dispatch, departures[c.dispatch], addMinutes(departures[c.dispatch], 240))
          slot('driver', crew, null, c.dispatch, departures[c.dispatch], addMinutes(departures[c.dispatch], 240))
        }
        return { dispatch_code: c.dispatch, container_id: c.id, transport_mode: road ? 'road' : 'rail', destination: c.destination, vehicle_id: road ? crew : null, driver_id: road ? crew : null, scheduled_departure: departures[c.dispatch], status: road ? 'loading' : 'scheduled' }
      }))
      await insert(tx, 'gate_passes', [{ pass_number: 'GP-00001', dispatch_code: 'DSP-201' }, { pass_number: 'GP-00002', dispatch_code: 'DSP-203' }])
      await insert(tx, 'resource_reservations', reservations)

      const service = (type, id, minutes, text) => ({ equipment_id: id, equipment_type: type, maintenance_date: at(minutes), description: text, status: 'in_progress' })
      await insert(tx, 'maintenance', [
        ...[13, 14, 15].map(id => service('crane', id, -120, `${code('CR', id)} corrective maintenance`)),
        ...[36, 37, 38, 39, 40].map(id => service('vehicle', id, -200, `${code('TR', id)} workshop service`)),
      ])
      await insert(tx, 'events', [
        { event_type: 'ship_registered', resource_type: 'ship', resource_id: 'SHIP-001', description: 'MV Ocean Star expected within the hour. Berth planning required.', severity: 'info', timestamp: at(-35) },
        { event_type: 'maintenance_alert', resource_type: 'crane', resource_id: 'CR-14', description: 'CR-14 health below threshold; removed from service', severity: 'critical', timestamp: at(-22) },
        { event_type: 'warehouse_capacity_warning', resource_type: 'warehouse', resource_id: 'W-02', description: 'W-02 occupancy reached 92%', severity: 'warning', timestamp: at(-8) },
      ])
      tx.emit('simulation_reset', {})
    } finally {
      await tx.q('SET FOREIGN_KEY_CHECKS=1')
    }
  })
}
