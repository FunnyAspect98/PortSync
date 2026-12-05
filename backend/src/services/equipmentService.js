import { withTransaction } from '../db/pool.js'
import { cranes, docks, drivers, findByRef, vehicles } from '../models/index.js'
import { badRequest, conflict, notFound } from '../utils/errors.js'
import { code, iso, tempCode } from '../utils/format.js'
import { LIMITS } from './rules.js'
import { RESOURCE, withdrawResource } from './reservations.js'
import { logEvent } from './events.js'

const nothingAffected = () => ({ allocations: [], dispatches: [] })

const activeReservation = async (tx, type, id) =>
  (await tx.q("SELECT id FROM resource_reservations WHERE resource_type=? AND resource_id=? AND status='active' LIMIT 1", [type, id]))[0]

async function inspectionAlert(tx, type, name, health) {
  const description = `${name} health dropped to ${health}%; inspection required`
  await logEvent(tx, { type: 'maintenance_alert', resourceType: type, resourceId: name, severity: 'warning', description })
  tx.emit('maintenance_alert', { resourceType: type, resourceId: name, description })
}

/** reserved/busy are set by allocations and dispatches only, never by hand. */
async function applyStatus(tx, type, row, status) {
  const name = row[RESOURCE[type].code]
  if (status === 'available') {
    if (await activeReservation(tx, type, row.id)) throw conflict(`${name} still holds an active assignment`)
    if (type === 'vehicle') await tx.q("UPDATE vehicles SET maintenance_status='ok' WHERE id=?", [row.id])
    await tx.q("UPDATE maintenance SET status='completed' WHERE equipment_type=? AND equipment_id=? AND status<>'completed'", [type, row.id])
    await tx.q(`UPDATE ${RESOURCE[type].table} SET status='available' WHERE id=?`, [row.id])
    return nothingAffected()
  }
  const affected = await withdrawResource(tx, type, row, status === 'offline' ? 'went offline' : 'was taken out for maintenance')
  await tx.q(`UPDATE ${RESOURCE[type].table} SET status=? WHERE id=?`, [status, row.id])
  if (type === 'vehicle') await tx.q("UPDATE vehicles SET maintenance_status='in_service' WHERE id=?", [row.id])
  await tx.q("INSERT INTO maintenance (equipment_id, equipment_type, maintenance_date, description, status) VALUES (?,?,?,?,'in_progress')",
    [row.id, type, new Date(), `${name} marked ${status}`])
  const description = `${name} is ${status}${affected.allocations.length ? `; affects ${affected.allocations.join(', ')}` : ''}`
  await logEvent(tx, { type: 'maintenance_alert', resourceType: type, resourceId: name, severity: 'critical', description })
  tx.emit('maintenance_alert', { resourceType: type, resourceId: name, description, affected })
  return affected
}

export async function setCrane(tx, ref, body) {
  const crane = await findByRef('crane', ref, { tx, lock: true })
  if (body.health !== undefined) await tx.q('UPDATE cranes SET health=? WHERE id=?', [body.health, crane.id])
  if (body.operatingHours !== undefined) await tx.q('UPDATE cranes SET operating_hours=? WHERE id=?', [body.operatingHours, crane.id])
  const affected = body.status && body.status !== crane.status ? await applyStatus(tx, 'crane', crane, body.status) : nothingAffected()
  if (body.health < LIMITS.minCraneHealth && crane.health >= LIMITS.minCraneHealth) await inspectionAlert(tx, 'crane', crane.crane_name, body.health)
  const [view] = await cranes.list({ where: 'c.id=?', params: [crane.id] }, tx.q)
  tx.emit('crane_status_changed', { craneId: view.id, status: view.status, health: view.health })
  return { ...view, affected }
}
export const updateCrane = (ref, body) => withTransaction(tx => setCrane(tx, ref, body))

const VEHICLE_COLUMNS = { fuel: 'fuel_level', health: 'health', location: 'current_location', maintenanceStatus: 'maintenance_status', capacity: 'capacity' }

export async function setVehicle(tx, ref, body) {
  const vehicle = await findByRef('vehicle', ref, { tx, lock: true })
  for (const [key, column] of Object.entries(VEHICLE_COLUMNS)) {
    if (body[key] !== undefined) await tx.q(`UPDATE vehicles SET ${column}=? WHERE id=?`, [body[key], vehicle.id])
  }
  const affected = body.status && body.status !== vehicle.status ? await applyStatus(tx, 'vehicle', vehicle, body.status) : nothingAffected()
  if (body.driverId !== undefined) {
    if (await activeReservation(tx, 'vehicle', vehicle.id)) throw conflict('Drivers cannot be changed while the vehicle is assigned')
    await tx.q('UPDATE drivers SET assigned_vehicle_id=NULL WHERE assigned_vehicle_id=?', [vehicle.id])
    if (body.driverId !== null) {
      const driver = await findByRef('driver', body.driverId, { tx, lock: true })
      if (await activeReservation(tx, 'driver', driver.id)) throw conflict(`${driver.driver_code} is on an active assignment`)
      await tx.q('UPDATE drivers SET assigned_vehicle_id=? WHERE id=?', [vehicle.id, driver.id])
    }
  }
  const [view] = await vehicles.list({ where: 'v.id=?', params: [vehicle.id] }, tx.q)
  if (body.location !== undefined) tx.emit('vehicle_location_updated', { vehicleId: view.id, location: view.location })
  tx.emit('vehicle_status_changed', { vehicleId: view.id, status: view.status, fuel: view.fuel, health: view.health })
  if (body.health < LIMITS.minVehicleHealth && vehicle.health >= LIMITS.minVehicleHealth) await inspectionAlert(tx, 'vehicle', view.id, body.health)
  return { ...view, affected }
}
export const updateVehicle = (ref, body) => withTransaction(tx => setVehicle(tx, ref, body))

export function registerVehicle(body) {
  return withTransaction(async tx => {
    const result = await tx.q('INSERT INTO vehicles (vehicle_number, vehicle_type, capacity, fuel_level, health, current_location) VALUES (?,?,?,?,?,?)',
      [body.number, body.type, body.capacity, body.fuel, body.health, body.location])
    await logEvent(tx, { type: 'vehicle_registered', resourceType: 'vehicle', resourceId: body.number, description: `${body.number} registered` })
    const [view] = await vehicles.list({ where: 'v.id=?', params: [result.insertId] }, tx.q)
    tx.emit('vehicle_status_changed', { vehicleId: view.id, status: view.status })
    return view
  })
}

export function registerDriver(body) {
  return withTransaction(async tx => {
    const result = await tx.q('INSERT INTO drivers (driver_code, driver_name, qualification) VALUES (?,?,?)', [tempCode(), body.name, body.qualification])
    await tx.q('UPDATE drivers SET driver_code=? WHERE id=?', [code('DR', result.insertId), result.insertId])
    return (await drivers.list({ where: 'dr.id=?', params: [result.insertId] }, tx.q))[0]
  })
}

export function updateDriver(ref, body) {
  return withTransaction(async tx => {
    const driver = await findByRef('driver', ref, { tx, lock: true })
    if (body.dutyHours !== undefined) await tx.q('UPDATE drivers SET duty_hours=? WHERE id=?', [body.dutyHours, driver.id])
    if (body.status !== undefined) {
      if (await activeReservation(tx, 'driver', driver.id)) {
        if (body.status === 'available') throw conflict(`${driver.driver_code} still holds an active assignment`)
        await withdrawResource(tx, 'driver', driver, 'went off duty')
      }
      const onDuty = body.status === 'available'
      await tx.q('UPDATE drivers SET current_status=?, availability=? WHERE id=?', [body.status, onDuty, driver.id])
      if (!onDuty) await tx.q('UPDATE drivers SET assigned_vehicle_id=NULL WHERE id=?', [driver.id])
    }
    return (await drivers.list({ where: 'dr.id=?', params: [driver.id] }, tx.q))[0]
  })
}

export async function setDockStatus(tx, ref, status) {
  const dock = await findByRef('dock', ref, { tx, lock: true })
  if (!['available', 'maintenance', 'blocked'].includes(status)) throw badRequest('Docks can only be set to available, maintenance or blocked; reservations are made through allocations')
  let affected = nothingAffected()
  if (status === 'available') {
    if (await activeReservation(tx, 'dock', dock.id)) throw conflict(`${dock.dock_name} still holds an active assignment`)
    await tx.q("UPDATE docks SET status='available', current_ship_id=NULL WHERE id=?", [dock.id])
  } else {
    if (dock.status === 'occupied') throw conflict(`${dock.dock_name} has a ship alongside; complete or cancel its allocation first`)
    affected = await withdrawResource(tx, 'dock', dock, `was set to ${status}`)
    if (dock.current_ship_id) await tx.q('UPDATE ships SET assigned_dock_id=NULL WHERE id=?', [dock.current_ship_id])
    await tx.q('UPDATE docks SET status=?, current_ship_id=NULL WHERE id=?', [status, dock.id])
  }
  await logEvent(tx, { type: 'dock_status_changed', resourceType: 'dock', resourceId: dock.dock_name, severity: status === 'available' ? 'info' : 'warning', description: `${dock.dock_name} is now ${status}` })
  const [view] = await docks.list({ where: 'd.id=?', params: [dock.id] }, tx.q)
  tx.emit('dock_status_changed', { dockId: view.id, status: view.status, affected })
  return { ...view, affected }
}
export const updateDockStatus = (ref, status) => withTransaction(tx => setDockStatus(tx, ref, status))

export const maintenanceView = r => ({ id: r.id, equipmentId: r.equipment_id, equipmentType: r.equipment_type, date: iso(r.maintenance_date), description: r.description, status: r.status })

export function scheduleMaintenance(body) {
  return withTransaction(async tx => {
    const equipment = await findByRef(body.equipmentType, body.equipmentId, { tx })
    const result = await tx.q('INSERT INTO maintenance (equipment_id, equipment_type, maintenance_date, description) VALUES (?,?,?,?)',
      [equipment.id, body.equipmentType, new Date(body.date), body.description])
    await logEvent(tx, { type: 'maintenance_scheduled', resourceType: body.equipmentType, resourceId: String(body.equipmentId), description: body.description })
    const [row] = await tx.q('SELECT * FROM maintenance WHERE id=?', [result.insertId])
    return maintenanceView(row)
  })
}

export function updateMaintenance(id, status) {
  return withTransaction(async tx => {
    const [row] = await tx.q('SELECT * FROM maintenance WHERE id=? FOR UPDATE', [id])
    if (!row) throw notFound(`Maintenance record ${id}`)
    await tx.q('UPDATE maintenance SET status=? WHERE id=?', [status, id])
    return maintenanceView({ ...row, status })
  })
}
