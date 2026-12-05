import { z } from 'zod'

const ref = z.union([z.string().trim().min(1).max(40), z.number().int().positive()]).transform(String)
const text = (max = 120) => z.string().trim().min(1).max(max)
const percent = z.coerce.number().int().min(0).max(100)
const priority = z.string().toLowerCase().pipe(z.enum(['low', 'medium', 'high']))
const lower = values => z.string().trim().toLowerCase().transform(v => v.replace(/[\s-]+/g, '_')).pipe(z.enum(values))
const patch = shape => z.object(shape).partial().strict().refine(v => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
const shipStatus = z.enum(['approaching', 'arrived', 'berthed', 'departed'])
const tonnes = z.coerce.number().positive().max(200)

const shipFields = {
  name: text(), eta: text(40), cargo: z.coerce.number().int().min(1).max(30000), priority,
  length: z.coerce.number().min(20).max(450), beam: z.coerce.number().min(5).max(70), draft: z.coerce.number().min(2).max(25), destination: text(),
}
const optionalShip = z.object(shipFields).partial().shape

export const schemas = {
  login: z.object({ email: z.string().email(), password: z.string().min(1).max(200) }),
  user: z.object({ email: z.string().email(), name: text(), password: z.string().min(10).max(200), role: z.enum(['admin', 'operator', 'viewer']) }),

  shipQuery: z.object({ status: shipStatus.optional() }),
  ship: z.object({ ...optionalShip, name: shipFields.name, cargo: shipFields.cargo, priority: priority.default('medium'), shipCode: text(40).optional(), containerCount: z.coerce.number().int().min(0).max(1000).optional() }),
  shipPatch: patch({ ...shipFields, status: shipStatus, actualArrival: text(40) }),

  dockQuery: z.object({ shipId: ref.optional() }),
  dockStatus: z.object({ status: lower(['available', 'maintenance', 'blocked']) }),

  vehicle: z.object({ number: text(40), type: text(40), capacity: tonnes, fuel: percent.default(100), health: percent.default(100), location: text(80).default('Yard A') }),
  vehiclePatch: patch({ fuel: percent, health: percent, location: text(80), capacity: tonnes, status: z.enum(['available', 'maintenance', 'offline']), maintenanceStatus: z.enum(['ok', 'due', 'in_service']), driverId: ref.nullable() }),
  driver: z.object({ name: text(), qualification: text(60) }),
  driverPatch: patch({ status: z.enum(['available', 'off_duty']), dutyHours: z.coerce.number().min(0).max(24) }),
  cranePatch: patch({ status: z.enum(['available', 'maintenance', 'offline']), health: percent, operatingHours: z.coerce.number().int().min(0) }),
  maintenance: z.object({ equipmentType: z.enum(['crane', 'vehicle', 'dock']), equipmentId: ref, date: z.string().datetime({ offset: true }), description: text(255) }),
  maintenanceStatus: z.object({ status: z.enum(['scheduled', 'in_progress', 'completed']) }),

  containerQuery: z.object({ status: text(30).optional(), shipId: ref.optional(), destination: text().optional(), search: text(60).optional(), limit: z.coerce.number().int().min(1).max(5000).default(1000), offset: z.coerce.number().int().min(0).default(0) }),
  container: z.object({ containerNumber: text(40).optional(), booking: text(40).optional(), shipId: ref.optional(), cargoType: text(80), containerType: z.enum(['20ft Dry', '40ft Dry', '20ft Reefer', '40ft Reefer']).default('20ft Dry'), priority: priority.default('medium'), weight: z.coerce.number().positive().max(45), destination: text(), location: text(80).optional() }),
  containerStatus: z.object({ status: text(30), warehouseId: ref.optional(), location: text(80).optional(), note: text(255).optional() }),
  warehouseReserve: z.object({ units: z.number().int().refine(n => n !== 0, 'units must not be zero') }),

  allocationQuery: z.object({ status: z.enum(['recommended', 'confirmed', 'needs_attention', 'completed', 'cancelled', 'rejected']).optional() }),
  optimize: z.object({ shipId: ref }),
  confirm: z.object({ allocationId: ref }),

  dispatch: z.object({
    mode: lower(['road', 'rail']), destination: text().optional(), containerId: ref.optional(), containerIds: z.array(ref).min(1).max(200).optional(),
    containers: z.coerce.number().int().min(1).max(200).optional(), departure: text(40).optional(), vehicleId: ref.optional(), driverId: ref.optional(),
  }).refine(v => v.containerId || v.containerIds || v.containers, { message: 'Provide containerId, containerIds or a containers quantity' }),
  dispatchStatus: z.object({ status: lower(['loading', 'in_transit', 'delivered', 'cancelled']) }),

  eventQuery: z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
  simEvent: z.object({ type: text(40), resourceId: ref.optional(), shipId: ref.optional(), craneId: ref.optional(), dockId: ref.optional(), vehicleId: ref.optional(), warehouseId: ref.optional(), minutes: z.number().int().min(1).max(2880).optional(), percent: z.number().int().min(1).max(100).optional(), count: z.number().int().min(1).max(500).optional(), location: text(80).optional() }),
  simControl: z.object({ action: z.enum(['start', 'pause']).optional(), speed: z.union([z.literal(1), z.literal(2), z.literal(5)]).optional() }),
  whatIf: z.object({ scenario: text(60), parameters: z.record(z.string(), z.unknown()).default({}) }),
}
