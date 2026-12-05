// Hard operational constraints. These apply to every recommendation and assignment,
// regardless of what any optimizer proposes.
export const LIMITS = { minCraneHealth: 70, minVehicleHealth: 70, minVehicleFuel: 40, maxDutyHours: 10, warehouseWarningPct: 90 }

export function dockProblems(dock, ship) {
  const problems = []
  if (ship.length_m > dock.max_ship_length) problems.push(`ship length ${ship.length_m} m exceeds ${dock.dock_name} limit of ${dock.max_ship_length} m`)
  if (ship.draft_m > dock.max_draft) problems.push(`ship draft ${ship.draft_m} m exceeds ${dock.dock_name} limit of ${dock.max_draft} m`)
  if (ship.cargo_quantity > dock.capacity) problems.push(`cargo of ${ship.cargo_quantity} TEU exceeds ${dock.dock_name} capacity of ${dock.capacity} TEU`)
  return problems
}

export function craneProblems(crane) {
  return crane.health < LIMITS.minCraneHealth ? [`${crane.crane_name} health ${crane.health}% is below ${LIMITS.minCraneHealth}%`] : []
}

export function vehicleProblems(vehicle, loadTonnes = 0) {
  const problems = []
  if (vehicle.health < LIMITS.minVehicleHealth) problems.push(`${vehicle.vehicle_number} health ${vehicle.health}% is below ${LIMITS.minVehicleHealth}%`)
  if (vehicle.fuel_level < LIMITS.minVehicleFuel) problems.push(`${vehicle.vehicle_number} fuel ${vehicle.fuel_level}% is below ${LIMITS.minVehicleFuel}%`)
  if (vehicle.maintenance_status === 'in_service') problems.push(`${vehicle.vehicle_number} is in maintenance service`)
  if (loadTonnes > vehicle.capacity) problems.push(`${vehicle.vehicle_number} capacity ${vehicle.capacity} t cannot carry ${loadTonnes} t`)
  return problems
}

export function driverProblems(driver) {
  const problems = []
  if (!driver.availability) problems.push(`${driver.driver_code} is not available for duty`)
  if (driver.duty_hours >= LIMITS.maxDutyHours) problems.push(`${driver.driver_code} has reached the ${LIMITS.maxDutyHours} h duty limit`)
  return problems
}
