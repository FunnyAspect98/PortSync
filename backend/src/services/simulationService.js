import { query, withTransaction } from '../db/pool.js'
import { cranes, docks, drivers, findByRef, ships, vehicles, warehouses } from '../models/index.js'
import { badRequest, conflict } from '../utils/errors.js'
import { addMinutes, clock } from '../utils/format.js'
import { seedOperationalData } from '../db/seed.js'
import { delayShip, insertShip, markArrived } from './shipService.js'
import { setCrane, setDockStatus, setVehicle } from './equipmentService.js'
import { CARGO, DESTINATIONS, insertContainer, transition } from './containerService.js'
import { adjustCapacity } from './warehouseService.js'
import { updateDispatchStatus } from './dispatchService.js'
import { alerts, analytics, recentEvents } from './analyticsService.js'
import { callIntelligence } from './intelligenceClient.js'
import { logEvent } from './events.js'

const first = async (tx, sql, message) => {
  const [row] = await tx.q(sql)
  if (!row) throw conflict(message)
  return row
}
const outcome = (title, summary, recommendation, impact = [], extra = {}) => ({ title, summary, recommendation, impact: impact.map(([label, value]) => ({ label, value: String(value) })), ...extra })
const replan = affected => (affected.allocations.length
  ? `Re-optimize the vessel on ${affected.allocations.join(', ')} and approve the revised plan.`
  : 'No confirmed allocation is affected. The resource is excluded from new recommendations.')
const nextApproaching = (tx, message) => first(tx, "SELECT * FROM ships WHERE status='approaching' ORDER BY eta LIMIT 1 FOR UPDATE", message)

const SCENARIOS = {
  async ship_arrival(tx, p) {
    if (p.shipId) {
      const ship = await findByRef('ship', p.shipId, { tx, lock: true })
      await markArrived(tx, ship)
      return outcome(`${ship.ship_name} arrived`, `${ship.ship_name} is now ${ship.status}.`, ship.status === 'berthed' ? 'Start unloading.' : 'Generate a berth allocation.', [['Vessel', ship.ship_name]])
    }
    const [{ n }] = await tx.q('SELECT COUNT(*) n FROM ships')
    const cargo = p.count ?? 60
    const ship = await insertShip(tx, { name: `MV Demo Arrival ${n + 1}`, cargo, priority: 'medium', containerCount: cargo })
    return outcome(`${ship.name} scheduled`, `A new vessel with ${ship.cargo} TEU is expected at ${ship.eta}.`, 'Generate a resource allocation for this vessel.', [['Vessel', ship.id], ['Cargo', `${ship.cargo} TEU`]])
  },
  async ship_delay(tx, p) {
    const ship = p.shipId ? await findByRef('ship', p.shipId, { tx, lock: true }) : await nextApproaching(tx, 'There is no approaching ship to delay')
    const minutes = p.minutes ?? 30
    const result = await delayShip(tx, ship, minutes)
    return outcome(`${ship.ship_name} delay simulated`, `A ${minutes}-minute delay moved the ETA to ${clock(addMinutes(ship.eta, minutes))}.`,
      result.conflicts ? 'Shifted reservations now overlap another job. Re-optimize this vessel.' : 'Check the downstream berth sequence and notify yard and dispatch teams.',
      [['Affected vessel', ship.ship_name], ['ETA impact', `+${minutes} minutes`], ['Schedule conflicts', result.conflicts]])
  },
  async crane_breakdown(tx, p) {
    const id = p.craneId ?? (await first(tx, "SELECT id FROM cranes WHERE status IN ('busy','reserved','available') ORDER BY FIELD(status,'reserved','busy','available'), id LIMIT 1", 'No working crane is left to disable')).id
    const result = await setCrane(tx, id, { status: 'maintenance' })
    const spare = (await tx.q("SELECT crane_name FROM cranes WHERE status='available' AND health>=70 ORDER BY health DESC LIMIT 5")).map(s => s.crane_name)
    return outcome(`${result.id} breakdown simulated`, `${result.id} is out of service and excluded from new allocations.`,
      `${replan(result.affected)}${spare.length ? ` Eligible spare cranes: ${spare.join(', ')}.` : ' No spare crane is currently available.'}`,
      [['Affected asset', result.id], ['Affected allocations', result.affected.allocations.join(', ') || 'None'], ['Eligible alternatives', spare.length]],
      { affected: result.affected, alternatives: spare })
  },
  async dock_block(tx, p) {
    const id = p.dockId ?? (await first(tx, "SELECT id FROM docks WHERE status IN ('reserved','available') ORDER BY FIELD(status,'reserved','available'), id LIMIT 1", 'No dock can be blocked right now')).id
    const result = await setDockStatus(tx, id, 'blocked')
    return outcome(`${result.id} blocked`, `${result.id} can no longer receive ships.`, replan(result.affected), [['Affected dock', result.id], ['Affected allocations', result.affected.allocations.join(', ') || 'None']], { affected: result.affected })
  },
  async truck_reduction(tx, p) {
    const percent = p.percent ?? 30
    const free = await tx.q("SELECT id FROM vehicles WHERE status='available' ORDER BY id FOR UPDATE")
    if (!free.length) throw conflict('No available vehicles to remove')
    const count = Math.max(1, Math.round((free.length * percent) / 100))
    for (const v of free.slice(0, count)) await setVehicle(tx, v.id, { status: 'offline' })
    return outcome('Truck availability reduced', `${count} available vehicles (${percent}%) were taken offline.`, 'Re-run allocation for pending vessels and review road dispatch timing.', [['Vehicles offline', count], ['Vehicles still available', free.length - count]])
  },
  async demand_surge(tx, p) {
    const ship = p.shipId ? await findByRef('ship', p.shipId, { tx, lock: true }) : await nextApproaching(tx, 'There is no approaching ship to receive extra cargo')
    if (ship.status === 'departed') throw conflict(`${ship.ship_name} has already departed`)
    const [held] = await tx.q("SELECT id FROM allocations WHERE ship_id=? AND allocation_status='confirmed'", [ship.id])
    const count = p.count ?? 25
    for (let i = 0; i < count; i++) {
      await insertContainer(tx, { shipId: ship.id, cargo: CARGO[i % CARGO.length], type: '20ft Dry', teu: 1, priority: ship.priority, weight: 12, location: `On board ${ship.ship_name}`, destination: DESTINATIONS[i % DESTINATIONS.length] })
    }
    await tx.q('UPDATE ships SET cargo_quantity=cargo_quantity+? WHERE id=?', [count, ship.id])
    if (held) await tx.q("UPDATE allocations SET allocation_status='needs_attention' WHERE id=?", [held.id])
    return outcome('Container demand increased', `${count} containers were added to ${ship.ship_name}.`, held ? 'Re-optimize: the confirmed plan was sized for less cargo.' : 'Allocate resources for the larger cargo volume.', [['Vessel', ship.ship_name], ['Added containers', count]])
  },
  async warehouse_fill(tx, p) {
    const w = p.warehouseId ? await findByRef('warehouse', p.warehouseId, { tx, lock: true })
      : await first(tx, 'SELECT * FROM warehouses ORDER BY (occupied_capacity+reserved_capacity)/total_capacity LIMIT 1 FOR UPDATE', 'No warehouse found')
    const target = Math.floor((w.total_capacity * (p.percent ?? 90)) / 100)
    const add = Math.min(target - w.occupied_capacity, w.total_capacity - w.occupied_capacity - w.reserved_capacity)
    if (add <= 0) throw conflict(`${w.warehouse_code} is already at or above that level`)
    await adjustCapacity(tx, w.id, { occupied: add })
    return outcome(`${w.warehouse_code} filled`, `${add} TEU of simulated stock was added.`, 'Route new inbound cargo to other warehouses.', [['Warehouse', w.warehouse_code], ['Added', `${add} TEU`]])
  },
  async vehicle_move(tx, p) {
    const id = p.vehicleId ?? (await first(tx, "SELECT id FROM vehicles WHERE status IN ('busy','reserved') ORDER BY RAND() LIMIT 1", 'No vehicle is working')).id
    const view = await setVehicle(tx, id, { location: p.location || 'Yard A' })
    return outcome(`${view.id} moved`, `${view.id} is now at ${view.location}.`, 'No action required.', [['Vehicle', view.id], ['Location', view.location]])
  },
}

const SCENARIO_TYPES = Object.keys(SCENARIOS)
const TARGET = { crane_breakdown: 'craneId', dock_block: 'dockId', ship_arrival: 'shipId', ship_delay: 'shipId', demand_surge: 'shipId', warehouse_fill: 'warehouseId', vehicle_move: 'vehicleId' }

/** Applies a disruption to the live operational state. */
export function applyEvent({ type, resourceId, ...params }) {
  const key = String(type).toLowerCase().replace(/-/g, '_')
  if (!Object.hasOwn(SCENARIOS, key)) throw badRequest(`Unknown event type "${type}". Supported: ${SCENARIO_TYPES.join(', ')}`)
  if (resourceId && TARGET[key]) params[TARGET[key]] ??= resourceId
  return withTransaction(async tx => {
    const result = await SCENARIOS[key](tx, params)
    await logEvent(tx, { type: 'simulation_event', resourceType: 'simulation', resourceId: key, description: result.summary })
    tx.emit('simulation_event', { type: key, ...result })
    return { type: key, ...result }
  })
}

const engine = { running: false, speed: 1, ticks: 0, timer: null, busy: false, lastError: null }
const LOCATIONS = ['Yard A', 'Yard B', 'Yard C', 'Gate 1', 'Gate 2', 'Rail terminal', 'Quay apron']
const BASE_TICK_MS = 5000

/** One step of routine activity: arrivals, truck movement, unloading and deliveries. */
export async function tick() {
  engine.ticks++
  await withTransaction(async tx => {
    const [due] = await tx.q("SELECT * FROM ships WHERE status='approaching' AND eta <= ? ORDER BY eta LIMIT 1 FOR UPDATE", [new Date()])
    if (due) await markArrived(tx, due)
    const moving = await tx.q("SELECT id, vehicle_number FROM vehicles WHERE status='busy' ORDER BY RAND() LIMIT 3 FOR UPDATE")
    for (const v of moving) {
      const location = LOCATIONS[Math.floor(Math.random() * LOCATIONS.length)]
      await tx.q('UPDATE vehicles SET current_location=? WHERE id=?', [location, v.id])
      tx.emit('vehicle_location_updated', { vehicleId: v.vehicle_number, location })
    }
    const cargo = await tx.q(`SELECT c.* FROM containers c JOIN ships s ON s.id=c.ship_id JOIN allocations a ON a.ship_id=s.id AND a.allocation_status='confirmed'
      WHERE s.status='berthed' AND c.status IN ('allocated','loading') ORDER BY c.status DESC, c.id LIMIT 3 FOR UPDATE`)
    for (const c of cargo) {
      const next = c.status === 'allocated' ? 'loading' : 'warehouse'
      try {
        await transition(tx, c, next, { note: next === 'loading' ? 'Crane lift started' : 'Stored after unloading' })
        tx.emit('container_status_changed', { containerId: c.container_number, status: next })
      } catch (error) {
        if (error.status !== 409) throw error
      }
    }
  })
  const [arrived] = await query("SELECT dispatch_code FROM dispatches WHERE status='in_transit' AND departed_at <= ? LIMIT 1", [addMinutes(new Date(), -1)])
  if (arrived) await updateDispatchStatus(arrived.dispatch_code, 'delivered')
}

function schedule() {
  clearInterval(engine.timer)
  engine.timer = null
  if (!engine.running) return
  engine.timer = setInterval(async () => {
    if (engine.busy) return
    engine.busy = true
    try {
      await tick()
      engine.lastError = null
    } catch (error) {
      engine.lastError = error.message
      console.error('Simulation tick failed:', error.message)
    } finally {
      engine.busy = false
    }
  }, BASE_TICK_MS / engine.speed)
  engine.timer.unref()
}

const engineStatus = () => ({ running: engine.running, speed: engine.speed, ticks: engine.ticks, lastError: engine.lastError })

export function control({ action, speed }) {
  if (speed) engine.speed = speed
  if (action === 'start') engine.running = true
  if (action === 'pause') engine.running = false
  schedule()
  return engineStatus()
}

export async function state() {
  return {
    engine: engineStatus(), ...(await analytics()),
    ships: await ships.list(), docks: await docks.list(), cranes: await cranes.list(), vehicles: await vehicles.list(), warehouses: await warehouses.list(),
    alerts: await alerts(), events: await recentEvents(25),
  }
}

export async function reset() {
  control({ action: 'pause' })
  engine.ticks = 0
  await seedOperationalData()
  return state()
}

/** What-if analysis by the Python service on a snapshot. Never writes to the database. */
export async function runWhatIf(body) {
  const { events, ...snapshot } = await state()
  return callIntelligence('/simulate/scenario', { scenario: body.scenario, parameters: body.parameters, state: { ...snapshot, drivers: await drivers.list() } })
}
