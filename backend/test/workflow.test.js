// Integration tests against a real MySQL server. They create and DROP the database named in
// TEST_DB_NAME (default port_sync_test). Connection settings come from DB_HOST/DB_PORT/DB_USER/DB_PASSWORD.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

process.env.DB_NAME = process.env.TEST_DB_NAME || 'port_sync_test'
if (!process.env.DB_NAME.endsWith('_test')) throw new Error('TEST_DB_NAME must end in _test')
const MOCK_PORT = 8765
process.env.INTELLIGENCE_URL = `http://127.0.0.1:${MOCK_PORT}`
process.env.ALLOW_SIMULATION_RESET = 'true'
process.env.SEED_PASSWORD = 'portsync123'

const { createApp } = await import('../src/app.js')
const { initSockets } = await import('../src/sockets/index.js')
const { pool, query } = await import('../src/db/pool.js')
const { createSchema } = await import('../src/db/setup.js')
const { seedUsers, seedOperationalData } = await import('../src/db/seed.js')
const { tick } = await import('../src/services/simulationService.js')
const { createMockServer } = await import('../scripts/mock-intelligence.js')
const { io: connect } = await import('socket.io-client')

let server, base, mock, socket
const tokens = {}
const received = []

async function api(method, path, body, role = 'admin') {
  const response = await fetch(`${base}/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(role ? { authorization: `Bearer ${tokens[role]}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, body: await response.json() }
}
async function ok(method, path, body) {
  const r = await api(method, path, body)
  assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`)
  return r.body
}
const startMock = () => new Promise(resolve => { mock = createMockServer(); mock.listen(MOCK_PORT, resolve) })
const stopMock = () => new Promise(resolve => { mock.closeAllConnections(); mock.close(resolve) })

/** Every reserved or busy resource is backed by a reservation, and no slots overlap. */
async function assertConsistent() {
  const overlaps = await query(`SELECT a.id FROM resource_reservations a JOIN resource_reservations b ON a.resource_type=b.resource_type AND a.resource_id=b.resource_id
    AND a.id<b.id AND a.status='active' AND b.status='active' AND a.start_time<b.end_time AND b.start_time<a.end_time`)
  assert.equal(overlaps.length, 0, 'overlapping reservations')
  for (const [type, table, column] of [['dock', 'docks', 'status'], ['crane', 'cranes', 'status'], ['vehicle', 'vehicles', 'status'], ['driver', 'drivers', 'current_status']]) {
    const orphans = await query(`SELECT t.id FROM ${table} t WHERE t.${column} IN (${type === 'dock' ? "'reserved','occupied'" : "'reserved','busy'"})
      AND NOT EXISTS (SELECT 1 FROM resource_reservations r WHERE r.resource_type=? AND r.resource_id=t.id AND r.status='active')`, [type])
    assert.deepEqual(orphans, [], `${type} held without a reservation`)
  }
  const [held] = await query("SELECT COALESCE(SUM(reserved_units),0) n FROM allocations WHERE allocation_status IN ('confirmed','needs_attention')")
  const [reserved] = await query('SELECT SUM(reserved_capacity) n FROM warehouses')
  assert.equal(Number(reserved.n), Number(held.n), 'warehouse reservations match allocations')
}

before(async () => {
  await createSchema()
  await createSchema() // setup must be safe to repeat
  await seedUsers()
  await seedOperationalData()
  await startMock()
  server = http.createServer(createApp())
  initSockets(server)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
  for (const role of ['admin', 'operator', 'viewer']) {
    const r = await api('POST', '/auth/login', { email: `${role}@portsync.demo`, password: 'portsync123' }, null)
    tokens[role] = r.body.token
  }
  socket = connect(base, { auth: { token: tokens.viewer }, transports: ['websocket'] })
  socket.onAny(event => received.push(event))
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject) })
})

after(async () => {
  socket?.close()
  server?.closeAllConnections()
  server?.close()
  await stopMock()
  await query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``)
  await pool.end()
})

test('seed data has the requested quantities and is consistent', async () => {
  const counts = {}
  for (const table of ['ships', 'docks', 'cranes', 'vehicles', 'drivers', 'warehouses', 'containers']) counts[table] = (await query(`SELECT COUNT(*) n FROM ${table}`))[0].n
  assert.deepEqual(counts, { ships: 10, docks: 8, cranes: 15, vehicles: 40, drivers: 45, warehouses: 5, containers: 500 })
  assert.equal((await ok('GET', '/analytics')).kpis.pendingContainers, 126)
  await assertConsistent()
})

test('authentication and roles are enforced', async () => {
  assert.equal((await api('GET', '/ships', null, null)).status, 401)
  assert.equal((await api('POST', '/ships', { name: 'X', cargo: 10 }, 'viewer')).status, 403)
  assert.equal((await api('POST', '/simulation/reset', {}, 'operator')).status, 403)
  assert.equal((await api('POST', '/auth/login', { email: 'admin@portsync.demo', password: 'wrong' }, null)).status, 401)
})

test('every read endpoint responds and bad input is rejected', async () => {
  for (const path of ['/health', '/auth/me', '/ships', '/ships/SHIP-001', '/docks', '/docks?shipId=SHIP-001', '/docks/D-01', '/fleet', '/fleet/drivers', '/containers', '/containers/CONT-1001', '/containers/BK-7001', '/containers/CONT-1001/history',
    '/warehouses', '/warehouses/W-01', '/allocation', '/allocation/AL-0001', '/dispatch', '/dispatch/DSP-201', '/analytics', '/alerts', '/events', '/dashboard', '/maintenance', '/simulation/state']) await ok('GET', path)
  assert.equal((await api('GET', '/ships/NOPE')).status, 404)
  assert.equal((await api('POST', '/ships', { name: '', cargo: -1 })).status, 400)
  assert.equal((await api('PATCH', '/ships/SHIP-001', { bogus: 1 })).status, 400)
  assert.equal((await api('POST', '/simulation/events', { type: 'constructor' })).status, 400)
})

test('register and update records', async () => {
  const created = await ok('POST', '/ships', { name: 'MV Test', cargo: '5', priority: 'High', eta: '23:30', containerCount: 5 })
  assert.equal((await ok('GET', `/containers?shipId=${created.id}`)).length, 5)
  assert.equal((await ok('PATCH', `/ships/${created.id}`, { priority: 'low' })).priority, 'low')
  await ok('POST', '/fleet/vehicles', { number: 'TR-99', type: 'Container truck', capacity: 40 })
  assert.equal((await api('POST', '/fleet/vehicles', { number: 'TR-99', type: 'Container truck', capacity: 40 })).status, 409)
  assert.equal((await ok('PATCH', '/fleet/vehicles/TR-99', { fuel: 50, location: 'Gate 1' })).fuel, 50)
  const driver = await ok('POST', '/fleet/drivers', { name: 'Test Driver', qualification: 'Heavy vehicle' })
  await ok('PATCH', `/fleet/drivers/${driver.id}`, { dutyHours: 2 })
  await ok('PATCH', '/fleet/cranes/CR-09', { health: 60 })
  await ok('POST', '/maintenance', { equipmentType: 'crane', equipmentId: 'CR-09', date: new Date().toISOString(), description: 'Inspection' })
  await ok('POST', '/containers', { cargoType: 'Textiles', weight: 10, destination: 'Pune Logistics Hub', shipId: created.id })
  assert.equal((await ok('POST', '/warehouses/W-03/reserve', { units: 100 })).reserved, 100)
  await ok('POST', '/warehouses/W-03/reserve', { units: -100 })
})

test('python service outage gives a clear error and creates nothing', async () => {
  await seedOperationalData()
  await stopMock()
  const count = async () => (await query('SELECT COUNT(*) n FROM allocations'))[0].n
  const earlier = await count()
  const r = await api('POST', '/allocation/optimize', { shipId: 'SHIP-001' })
  assert.equal(r.status, 503)
  assert.equal(r.body.code, 'INTELLIGENCE_UNAVAILABLE')
  assert.equal(await count(), earlier)
  await startMock()
})

test('optimize reserves nothing; concurrent confirms cannot double-book', async () => {
  await seedOperationalData()
  const a = await ok('POST', '/allocation/optimize', { shipId: 'SHIP-001' })
  const b = await ok('POST', '/allocation/optimize', { shipId: 'SHIP-003' })
  assert.equal(a.status, 'recommended')
  assert.deepEqual(a.assignments.craneIds, b.assignments.craneIds, 'both proposals compete for the same cranes')
  assert.equal((await ok('GET', `/docks/${a.assignments.dockId}`)).status, 'available')
  await assertConsistent()
  const results = await Promise.all([a, b].map(x => api('POST', '/allocation/confirm', { allocationId: x.allocationId })))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409], JSON.stringify(results.map(r => r.body)))
  const winner = results.find(r => r.status === 200).body
  assert.equal((await ok('GET', `/docks/${winner.assignments.dockId}`)).status, 'reserved')
  assert.equal((await api('POST', '/allocation/confirm', { allocationId: winner.id })).status, 409)
  await assertConsistent()
})

test('crane breakdown, re-optimization, arrival and completion', async () => {
  await seedOperationalData()
  const plan = await ok('POST', '/allocation/optimize', { shipId: 'SHIP-001' })
  await ok('POST', '/allocation/confirm', { allocationId: plan.id })
  const failed = plan.assignments.craneIds[0]
  const event = await ok('POST', '/simulation/events', { type: 'crane-breakdown', resourceId: failed })
  assert.deepEqual(event.affected.allocations, [plan.id])
  assert.ok((await ok('GET', '/alerts')).some(x => x.resourceId === plan.id))
  const revised = await ok('POST', '/allocation/optimize', { shipId: 'SHIP-001' })
  assert.ok(!revised.assignments.craneIds.includes(failed))
  await ok('POST', '/allocation/confirm', { allocationId: revised.id })
  assert.equal((await ok('GET', `/allocation/${plan.id}`)).status, 'cancelled')
  await assertConsistent()
  assert.equal((await ok('PATCH', '/ships/SHIP-001', { status: 'arrived' })).status, 'berthed')
  await tick()
  await assertConsistent()
  assert.equal((await ok('POST', `/allocation/${revised.id}/complete`)).status, 'completed')
  assert.equal((await ok('GET', '/ships/SHIP-001')).status, 'departed')
  assert.equal((await ok('GET', `/docks/${revised.assignments.dockId}`)).status, 'available')
  await assertConsistent()
})

test('cancel and reject allocations', async () => {
  await seedOperationalData()
  const first = await ok('POST', '/allocation/optimize', { shipId: 'SHIP-001' })
  assert.equal((await ok('POST', `/allocation/${first.id}/cancel`)).status, 'rejected')
  const second = await ok('POST', '/allocation/optimize', { shipId: 'SHIP-001' })
  await ok('POST', '/allocation/confirm', { allocationId: second.id })
  assert.equal((await ok('POST', `/allocation/${second.id}/cancel`)).status, 'cancelled')
  await assertConsistent()
})

test('incompatible docks, overflow and invalid transitions are rejected', async () => {
  await seedOperationalData()
  const big = await ok('POST', '/ships', { name: 'Too Big', cargo: 100, length: 440, draft: 20 })
  assert.equal((await api('POST', '/allocation/optimize', { shipId: big.id })).body.code, 'NO_FEASIBLE_RESOURCES')
  assert.equal((await api('POST', '/warehouses/W-02/reserve', { units: 5000 })).status, 409)
  assert.equal((await api('PATCH', '/containers/CONT-1001/status', { status: 'Delivered' })).status, 409)
  assert.equal((await api('PATCH', '/docks/D-01/status', { status: 'blocked' })).status, 409)
  assert.equal((await api('PATCH', '/fleet/vehicles/TR-01', { status: 'available' })).status, 409)
  assert.equal((await ok('PATCH', '/containers/CONT-1001/status', { status: 'Allocated' })).status, 'allocated')
})

test('road and rail dispatch lifecycle with gate pass', async () => {
  await seedOperationalData()
  const road = await ok('POST', '/dispatch', { mode: 'Road', destination: 'Mumbai ICD', containers: 3, departure: new Date(Date.now() + 3600000).toISOString() })
  assert.equal(road.containers, 3)
  assert.equal(new Set(road.assignments.map(a => a.vehicleId)).size, 3)
  const busy = road.assignments[0].vehicleId
  const [spare] = await query("SELECT container_number FROM containers WHERE status='warehouse' LIMIT 1")
  assert.equal((await api('POST', '/dispatch', { mode: 'road', containerId: spare.container_number, vehicleId: busy })).status, 409)
  await ok('PATCH', `/dispatch/${road.id}/status`, { status: 'loading' })
  assert.equal((await api('PATCH', `/dispatch/${road.id}/status`, { status: 'in transit' })).status, 409)
  // A breakdown before departure is replaced with another eligible vehicle.
  await ok('PATCH', `/fleet/vehicles/${busy}`, { status: 'maintenance' })
  const passed = await ok('POST', `/dispatch/${road.id}/gate-pass`)
  assert.equal(passed.gatePass, 'Generated')
  assert.ok(passed.assignments.every(a => a.vehicleId && a.vehicleId !== busy))
  await ok('PATCH', `/dispatch/${road.id}/status`, { status: 'in_transit' })
  await ok('PATCH', `/dispatch/${road.id}/status`, { status: 'delivered' })
  assert.equal((await ok('GET', `/containers/${road.containerIds[0]}`)).status, 'delivered')
  const rail = await ok('POST', '/dispatch', { mode: 'rail', destination: 'Delhi ICD', containers: 2 })
  await ok('PATCH', `/dispatch/${rail.id}/status`, { status: 'cancelled' })
  await assertConsistent()
})

test('every simulation event runs and reset restores the seed', async () => {
  await seedOperationalData()
  for (const type of ['ship_arrival', 'ship_delay', 'crane_breakdown', 'dock_block', 'truck_reduction', 'demand_surge', 'warehouse_fill', 'vehicle_move']) await ok('POST', '/simulation/events', { type })
  await ok('POST', '/simulation/events', { type: 'ship_arrival', shipId: 'SHIP-002' })
  await tick()
  await assertConsistent()
  await ok('POST', '/simulation/control', { action: 'start', speed: 5 })
  await ok('POST', '/simulation/control', { action: 'pause' })
  await ok('POST', '/simulation/run', { scenario: 'crane-breakdown' })
  assert.equal((await ok('POST', '/simulation/reset')).ships.length, 10)
})

test('socket events were broadcast', async () => {
  await new Promise(resolve => setTimeout(resolve, 300))
  for (const event of ['allocation_created', 'dock_allocated', 'ship_arrived', 'crane_status_changed', 'maintenance_alert', 'container_status_changed', 'warehouse_capacity_warning', 'dispatch_completed', 'vehicle_location_updated']) {
    assert.ok(received.includes(event), `missing socket event ${event}`)
  }
})
