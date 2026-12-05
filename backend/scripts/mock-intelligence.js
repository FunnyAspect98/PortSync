// DEVELOPMENT STAND-IN for Person 3's FastAPI service. It is NOT an optimizer: it picks
// the healthiest eligible candidates so the backend workflow can be run and tested.
// It only runs when started explicitly and labels every answer as a stub.
import http from 'node:http'
import { pathToFileURL } from 'node:url'

export function recommend({ ship, candidates }) {
  const best = (list, score, n) => [...list].sort((a, b) => score(b) - score(a)).slice(0, n)
  const dock = [...candidates.docks].sort((a, b) => a.maxShipLength - b.maxShipLength)[0]
  const cranes = best(candidates.cranes, c => c.health, ship.cargo > 40 ? 2 : 1)
  const crew = Math.min(3, candidates.vehicles.length, candidates.drivers.length)
  const vehicles = best(candidates.vehicles, v => v.health + v.fuel, crew)
  const drivers = best(candidates.drivers, d => -d.dutyHours, crew)
  const warehouse = best(candidates.warehouses, w => w.available, 1)[0]
  return {
    dockId: dock.id, craneIds: cranes.map(c => c.id), vehicleIds: vehicles.map(v => v.id), driverIds: drivers.map(d => d.id),
    warehouseId: warehouse.id, score: Math.round(cranes.reduce((sum, c) => sum + c.health, 0) / cranes.length),
    estimatedHours: Math.max(1, Math.round((ship.cargo / (cranes.length * 25)) * 10) / 10),
    reasons: ['DEVELOPMENT STUB: not an optimized result', `${dock.id} fits the vessel dimensions`, `${cranes.map(c => c.id).join(', ')}: healthiest eligible cranes`, `${warehouse.id} has the most free space`],
    alternatives: candidates.docks.filter(d => d.id !== dock.id).map(d => d.id),
  }
}

export function createMockServer() {
  return http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (req.method === 'POST' && req.url === '/optimize/resources') return send(200, recommend(JSON.parse(body)))
      if (req.method === 'POST' && req.url === '/simulate/scenario') return send(200, { stub: true, summary: 'DEVELOPMENT STUB: scenario analysis is provided by the Python service.' })
      send(501, { detail: 'DEVELOPMENT STUB: this endpoint is implemented by the Python service only' })
    })
  })
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_PORT || 8000)
  createMockServer().listen(port, () => console.log(`STUB intelligence service (not an optimizer) on http://localhost:${port}`))
}
