import { query } from '../db/pool.js'
import { iso } from '../utils/format.js'
import { LIMITS } from './rules.js'

const number = value => Number(value || 0)
const pct = (part, whole) => (number(whole) ? Math.round((number(part) / number(whole)) * 100) : 0)
const one = async sql => (await query(sql))[0]

export async function analytics() {
  const ship = await one("SELECT SUM(status IN ('approaching','arrived','berthed')) active, SUM(status='approaching') approaching FROM ships")
  const dock = await one("SELECT COUNT(*) total, SUM(status='occupied') occupied, SUM(status='available') available FROM docks")
  const crane = await one("SELECT COUNT(*) total, SUM(status='busy') busy, SUM(status IN ('maintenance','offline')) down, AVG(health) health FROM cranes")
  const vehicle = await one("SELECT COUNT(*) total, SUM(status='busy') busy, SUM(status='available') available, SUM(status IN ('maintenance','offline')) down, AVG(health) health FROM vehicles")
  const driver = await one("SELECT COUNT(*) total, SUM(current_status='busy') busy FROM drivers")
  const store = await one('SELECT SUM(occupied_capacity) used, SUM(total_capacity) total FROM warehouses')
  const turnaround = await one('SELECT AVG(TIMESTAMPDIFF(MINUTE, actual_arrival, departed_at))/60 hours, COUNT(*) sample FROM ships WHERE departed_at IS NOT NULL AND actual_arrival IS NOT NULL')
  const byStatus = Object.fromEntries((await query('SELECT status, COUNT(*) count FROM containers GROUP BY status')).map(r => [r.status, r.count]))
  const warehousePct = pct(store.used, store.total)
  const equipment = number(crane.total) + number(vehicle.total)
  const equipmentHealth = (number(crane.health) + number(vehicle.health)) / 2
  const inService = pct(equipment - number(crane.down) - number(vehicle.down), equipment)
  const storageHeadroom = Math.max(0, 100 - Math.max(0, warehousePct - 60) * 2.5)
  return {
    kpis: {
      activeShips: number(ship.active), approachingShips: number(ship.approaching),
      dockOccupancy: pct(dock.occupied, dock.total), availableDocks: number(dock.available),
      availableVehicles: number(vehicle.available), totalVehicles: number(vehicle.total),
      pendingContainers: byStatus.waiting_queue || 0,
      portHealth: Math.round(0.4 * equipmentHealth + 0.35 * inService + 0.25 * storageHeadroom),
    },
    utilization: {
      docks: pct(dock.occupied, dock.total), cranes: pct(crane.busy, crane.total),
      vehicles: pct(vehicle.busy, vehicle.total), drivers: pct(driver.busy, driver.total), warehouse: warehousePct,
    },
    containers: byStatus,
    turnaround: { averageHours: turnaround.hours === null ? null : Math.round(Number(turnaround.hours) * 10) / 10, sample: turnaround.sample },
    portHealthFormula: '0.40 equipment health + 0.35 equipment in service + 0.25 storage headroom',
    note: 'Calculated from the current simulated prototype data.',
  }
}

function ago(date) {
  const minutes = Math.max(0, Math.round((Date.now() - date) / 60000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  return minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} d ago`
}

/** Standing conditions computed from live data, followed by recent warning and critical events. */
export async function alerts() {
  const list = []
  const add = (severity, title, message, resourceType, resourceId) => list.push({ id: `COND-${resourceId}`, severity, title, message, resourceType, resourceId, time: 'Active', at: null })
  for (const a of await query("SELECT allocation_code FROM allocations WHERE allocation_status='needs_attention'")) {
    add('critical', `${a.allocation_code} needs re-planning`, 'A reserved resource or plan assumption changed. Generate a new recommendation for this vessel.', 'allocation', a.allocation_code)
  }
  for (const w of await query('SELECT warehouse_code, ROUND((occupied_capacity+reserved_capacity)/total_capacity*100) pct FROM warehouses WHERE (occupied_capacity+reserved_capacity)/total_capacity*100 >= ?', [LIMITS.warehouseWarningPct])) {
    add('warning', `Warehouse ${w.warehouse_code} nearing capacity`, `Committed capacity is ${w.pct}%. Review inbound storage assignments.`, 'warehouse', w.warehouse_code)
  }
  for (const c of await query("SELECT crane_name, health FROM cranes WHERE health < ? AND status NOT IN ('maintenance','offline')", [LIMITS.minCraneHealth])) {
    add('warning', `Crane ${c.crane_name} requires inspection`, `Equipment health is ${c.health}%, below the ${LIMITS.minCraneHealth}% threshold.`, 'crane', c.crane_name)
  }
  for (const e of await query("SELECT * FROM events WHERE severity<>'info' ORDER BY id DESC LIMIT 20")) {
    const words = e.event_type.replace(/_/g, ' ')
    list.push({ id: `EVT-${e.id}`, severity: e.severity, title: `${words[0].toUpperCase()}${words.slice(1)}${e.resource_id ? ` · ${e.resource_id}` : ''}`, message: e.description, resourceType: e.resource_type, resourceId: e.resource_id, time: ago(e.timestamp), at: iso(e.timestamp) })
  }
  return list
}

export const eventView = e => ({ id: e.id, type: e.event_type, resourceType: e.resource_type, resourceId: e.resource_id, description: e.description, severity: e.severity, at: iso(e.timestamp) })
export const recentEvents = async limit => (await query('SELECT * FROM events ORDER BY id DESC LIMIT ?', [limit])).map(eventView)
