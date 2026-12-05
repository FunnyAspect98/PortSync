import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { env } from '../config/env.js'
import { query } from '../db/pool.js'
import { admin, authenticate, operator } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { AppError, asyncHandler as handle } from '../utils/errors.js'
import { allocation, auth, container, dispatch, dock, fleet, insight, ship, simulationController as simulation, warehouse } from '../controllers/index.js'
import { schemas } from './schemas.js'

const body = schema => validate(schema)
const filters = schema => validate(schema, 'query')

export const router = Router()

router.get('/health', handle(async (req, res) => {
  try {
    await query('SELECT 1')
    res.json({ status: 'ok', service: 'PortSync API', database: 'connected' })
  } catch {
    res.status(503).json({ status: 'degraded', service: 'PortSync API', database: 'unavailable' })
  }
}))
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true, message: { error: 'Too many sign-in attempts. Try again later.', code: 'RATE_LIMITED' } })
router.post('/auth/login', loginLimit, body(schemas.login), handle(auth.login))

router.use(authenticate)
router.get('/auth/me', handle(auth.me))
router.post('/auth/users', admin, body(schemas.user), handle(auth.createUser))

router.get('/ships', filters(schemas.shipQuery), handle(ship.list))
router.post('/ships', operator, body(schemas.ship), handle(ship.create))
router.get('/ships/:id', handle(ship.get))
router.patch('/ships/:id', operator, body(schemas.shipPatch), handle(ship.update))

router.get('/docks', filters(schemas.dockQuery), handle(dock.list))
router.get('/docks/:id', handle(dock.get))
router.patch('/docks/:id/status', operator, body(schemas.dockStatus), handle(dock.setStatus))

router.get('/fleet', handle(fleet.overview))
router.get('/fleet/vehicles', handle(fleet.vehicles))
router.post('/fleet/vehicles', operator, body(schemas.vehicle), handle(fleet.createVehicle))
router.patch('/fleet/vehicles/:id', operator, body(schemas.vehiclePatch), handle(fleet.updateVehicle))
router.get('/fleet/drivers', handle(fleet.drivers))
router.post('/fleet/drivers', operator, body(schemas.driver), handle(fleet.createDriver))
router.patch('/fleet/drivers/:id', operator, body(schemas.driverPatch), handle(fleet.updateDriver))
router.get('/fleet/cranes', handle(fleet.cranes))
router.patch('/fleet/cranes/:id', operator, body(schemas.cranePatch), handle(fleet.updateCrane))
router.get('/maintenance', handle(fleet.maintenance))
router.post('/maintenance', operator, body(schemas.maintenance), handle(fleet.scheduleMaintenance))
router.patch('/maintenance/:id', operator, body(schemas.maintenanceStatus), handle(fleet.updateMaintenance))

router.get('/containers', filters(schemas.containerQuery), handle(container.list))
router.post('/containers', operator, body(schemas.container), handle(container.create))
router.get('/containers/:id', handle(container.get))
router.get('/containers/:id/history', handle(container.history))
router.patch('/containers/:id/status', operator, body(schemas.containerStatus), handle(container.setStatus))

router.get('/warehouses', handle(warehouse.list))
router.get('/warehouses/:id', handle(warehouse.get))
router.post('/warehouses/:id/reserve', operator, body(schemas.warehouseReserve), handle(warehouse.reserve))

router.post('/allocation/optimize', operator, body(schemas.optimize), handle(allocation.optimize))
router.post('/allocation/confirm', operator, body(schemas.confirm), handle(allocation.confirm))
router.get('/allocation', filters(schemas.allocationQuery), handle(allocation.list))
router.get('/allocation/:id', handle(allocation.get))
router.post('/allocation/:id/complete', operator, handle(allocation.complete))
router.post('/allocation/:id/cancel', operator, handle(allocation.cancel))

router.get('/dispatch', handle(dispatch.list))
router.post('/dispatch', operator, body(schemas.dispatch), handle(dispatch.create))
router.get('/dispatch/:id', handle(dispatch.get))
router.patch('/dispatch/:id/status', operator, body(schemas.dispatchStatus), handle(dispatch.setStatus))
router.post('/dispatch/:id/gate-pass', operator, handle(dispatch.gatePass))

router.get('/analytics', handle(insight.analytics))
router.get('/alerts', handle(insight.alerts))
router.get('/events', filters(schemas.eventQuery), handle(insight.events))
router.get('/dashboard', handle(insight.dashboard))

router.post('/predictions/ship-delay', operator, handle(insight.predict('/predict/ship-delay')))
router.post('/predictions/maintenance', operator, handle(insight.predict('/predict/maintenance')))
router.post('/predictions/demand', operator, handle(insight.predict('/forecast/demand')))

const resetAllowed = (req, res, next) => (env.allowReset ? next() : next(new AppError(403, 'RESET_DISABLED', 'Simulation reset is disabled in this environment')))
router.post('/simulation/events', operator, body(schemas.simEvent), handle(simulation.event))
router.post('/simulation/control', operator, body(schemas.simControl), handle(simulation.control))
router.post('/simulation/run', operator, body(schemas.whatIf), handle(simulation.run))
router.get('/simulation/state', handle(simulation.state))
router.post('/simulation/reset', admin, resetAllowed, handle(simulation.reset))
