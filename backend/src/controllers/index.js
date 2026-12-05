import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { query } from '../db/pool.js'
import { allocations, containers, cranes, docks, drivers, findByRef, ships, vehicles, warehouses } from '../models/index.js'
import { dockProblems } from '../services/rules.js'
import * as shipService from '../services/shipService.js'
import * as equipment from '../services/equipmentService.js'
import * as containerService from '../services/containerService.js'
import { reserveSpace } from '../services/warehouseService.js'
import * as allocationService from '../services/allocationService.js'
import * as dispatchService from '../services/dispatchService.js'
import * as insights from '../services/analyticsService.js'
import * as simulation from '../services/simulationService.js'
import { callIntelligence } from '../services/intelligenceClient.js'
import { AppError } from '../utils/errors.js'

const send = (work, status = 200) => async (req, res) => res.status(status).json(await work(req))
const byRef = async (model, type, alias, ref, extra = {}) => {
  const row = await findByRef(type, ref)
  return (await model.list({ where: `${alias}id=?`, params: [row.id], ...extra }))[0]
}

const publicUser = u => ({ id: u.id, email: u.email, name: u.name, role: u.role })

export const auth = {
  login: send(async req => {
    const [user] = await query('SELECT * FROM users WHERE email=?', [req.body.email.toLowerCase()])
    if (!user || !(await bcrypt.compare(req.body.password, user.password_hash))) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect')
    return { token: jwt.sign(publicUser(user), env.jwtSecret, { expiresIn: env.jwtExpiresIn }), user: publicUser(user) }
  }),
  me: send(req => publicUser(req.user)),
  createUser: send(async req => {
    const { email, name, password, role } = req.body
    const result = await query('INSERT INTO users (email, name, password_hash, role) VALUES (?,?,?,?)', [email.toLowerCase(), name, await bcrypt.hash(password, 10), role])
    return { id: result.insertId, email: email.toLowerCase(), name, role }
  }, 201),
}

export const ship = {
  list: send(req => ships.list(req.filters.status ? { where: 's.status=?', params: [req.filters.status] } : undefined)),
  get: send(req => byRef(ships, 'ship', 's.', req.params.id)),
  create: send(req => shipService.registerShip(req.body), 201),
  update: send(req => shipService.updateShip(req.params.id, req.body)),
}

export const dock = {
  // ?shipId=… adds compatibility information for that vessel.
  list: send(async req => {
    const all = await docks.list()
    if (!req.filters.shipId) return all
    const vessel = await findByRef('ship', req.filters.shipId)
    return Promise.all(all.map(async d => {
      const problems = dockProblems(await findByRef('dock', d.dbId), vessel)
      return { ...d, compatible: !problems.length, incompatibilities: problems }
    }))
  }),
  get: send(req => byRef(docks, 'dock', 'd.', req.params.id)),
  setStatus: send(req => equipment.updateDockStatus(req.params.id, req.body.status)),
}

export const fleet = {
  overview: send(async () => ({ vehicles: await vehicles.list(), drivers: await drivers.list(), cranes: await cranes.list() })),
  vehicles: send(() => vehicles.list()),
  drivers: send(() => drivers.list()),
  cranes: send(() => cranes.list()),
  createVehicle: send(req => equipment.registerVehicle(req.body), 201),
  updateVehicle: send(req => equipment.updateVehicle(req.params.id, req.body)),
  createDriver: send(req => equipment.registerDriver(req.body), 201),
  updateDriver: send(req => equipment.updateDriver(req.params.id, req.body)),
  updateCrane: send(req => equipment.updateCrane(req.params.id, req.body)),
  maintenance: send(async () => (await query('SELECT * FROM maintenance ORDER BY maintenance_date DESC LIMIT 200')).map(equipment.maintenanceView)),
  scheduleMaintenance: send(req => equipment.scheduleMaintenance(req.body), 201),
  updateMaintenance: send(req => equipment.updateMaintenance(req.params.id, req.body.status)),
}

const containerFilter = async ({ status, shipId, destination, search, limit, offset }) => {
  const where = ['1=1']
  const params = []
  if (status) { where.push('c.status=?'); params.push(containerService.normaliseStatus(status)) }
  if (shipId) { where.push('c.ship_id=?'); params.push((await findByRef('ship', shipId)).id) }
  if (destination) { where.push('c.destination=?'); params.push(destination) }
  if (search) { where.push('(c.container_number LIKE ? OR c.booking_ref LIKE ? OR c.destination LIKE ? OR c.cargo_type LIKE ?)'); params.push(...Array(4).fill(`%${search}%`)) }
  return { where: where.join(' AND '), params, limit, offset, history: true }
}

export const container = {
  list: send(async req => containers.list(await containerFilter(req.filters))),
  get: send(req => byRef(containers, 'container', 'c.', req.params.id, { history: true })),
  history: send(async req => (await byRef(containers, 'container', 'c.', req.params.id, { history: true })).movements),
  create: send(req => containerService.registerContainer(req.body), 201),
  setStatus: send(req => containerService.updateStatus(req.params.id, req.body)),
}

export const warehouse = {
  list: send(() => warehouses.list()),
  get: send(async req => {
    const view = await byRef(warehouses, 'warehouse', '', req.params.id)
    return { ...view, containers: await containers.list({ where: 'c.warehouse_id=?', params: [view.dbId] }) }
  }),
  reserve: send(req => reserveSpace(req.params.id, req.body.units)),
}

export const allocation = {
  list: send(req => allocations.list(req.filters.status ? { where: 'a.allocation_status=?', params: [req.filters.status] } : undefined)),
  get: send(req => byRef(allocations, 'allocation', 'a.', req.params.id)),
  optimize: send(req => allocationService.optimize(req.body, req.user), 201),
  confirm: send(req => allocationService.confirm(req.body, req.user)),
  complete: send(req => allocationService.complete(req.params.id)),
  cancel: send(req => allocationService.cancel(req.params.id)),
}

export const dispatch = {
  list: send(() => dispatchService.listDispatches()),
  get: send(req => dispatchService.getDispatch(req.params.id)),
  create: send(req => dispatchService.createDispatch(req.body), 201),
  setStatus: send(req => dispatchService.updateDispatchStatus(req.params.id, req.body.status)),
  gatePass: send(req => dispatchService.issueGatePass(req.params.id, req.user), 201),
}

export const insight = {
  analytics: send(() => insights.analytics()),
  alerts: send(() => insights.alerts()),
  events: send(req => insights.recentEvents(req.filters.limit)),
  dashboard: send(async () => ({
    ...await insights.analytics(), ships: await ships.list(), docks: await docks.list(), cranes: await cranes.list(), vehicles: await vehicles.list(),
    drivers: await drivers.list(), warehouses: await warehouses.list(), containers: await containers.list(),
    dispatches: await dispatchService.listDispatches(), allocations: await allocations.list(), alerts: await insights.alerts(),
  })),
  predict: path => send(req => callIntelligence(path, req.body)),
}

export const simulationController = {
  event: send(req => simulation.applyEvent(req.body), 201),
  state: send(() => simulation.state()),
  control: send(req => simulation.control(req.body)),
  reset: send(() => simulation.reset()),
  run: send(req => simulation.runWhatIf(req.body)),
}
