# Integration guide

```
React frontend ──REST + Socket.IO──> Node/Express backend ──HTTP──> Python FastAPI (Person 3)
                                              │
                                              └── MySQL (written only by the backend)
```

## Person 3: Python service contract

The service in `intelligence/` implements this contract (`intelligence/adapter.py` maps it to the engine's own shapes). Its native `{ship, state}` request format on the same endpoints still works. Backend data has no ship-container sizes or per-trip vehicle capacity, so the adapter assumes `cargo` is a container count and 20 t per container; vehicle capacity is read as tonnes. `/simulate/scenario` accepts `{scenario, parameters, state}` where `scenario` is `crane-breakdown`, `dock-closure`, `multiple-ships`, `reduced-vehicles`, `low-fuel`, `warehouse-90` or `increased-demand`; it runs on the first three approaching ships without a berth. A plan the engine cannot complete returns HTTP 422 with the reasons.

Set `INTELLIGENCE_URL` in `backend/.env`. The backend calls:

`POST /optimize/resources`, `/predict/ship-delay`, `/predict/maintenance`, `/forecast/demand`, `/simulate/scenario`

### `POST /optimize/resources`

Request:

```json
{
  "ship": { "id": "SHIP-001", "cargo": 55, "priority": "high", "length": 300, "draft": 12.5, "etaAt": "…" },
  "candidates": {
    "docks": [{ "id": "D-02", "maxShipLength": 350, "draft": 15, "capacity": 1600, "location": "Central quay" }],
    "cranes": [{ "id": "CR-10", "health": 88, "capacity": 65, "type": "STS", "operatingHours": 4900 }],
    "vehicles": [{ "id": "TR-17", "capacity": 40, "fuel": 90, "health": 84, "location": "Yard B" }],
    "drivers": [{ "id": "DR-22", "dutyHours": 3.6, "qualification": "Heavy vehicle" }],
    "warehouses": [{ "id": "W-05", "available": 2160, "location": "Rail terminal" }]
  },
  "constraints": { "minCraneHealth": 70, "minVehicleHealth": 70, "minVehicleFuel": 40, "maxDutyHours": 10, "warehouseWarningPct": 90 },
  "window": { "start": "2026-12-05T06:00:00.000Z" },
  "replacing": null
}
```

Candidates are already filtered to eligible resources. `replacing` holds the disrupted allocation when re-planning.

Response:

```json
{
  "dockId": "D-02",
  "craneIds": ["CR-10"],
  "vehicleIds": ["TR-17"],
  "driverIds": ["DR-22"],
  "warehouseId": "W-05",
  "score": 91,
  "estimatedHours": 2.5,
  "reasons": ["D-02 fits the vessel", "CR-10 is the healthiest eligible crane"],
  "alternatives": ["D-04"]
}
```

- Required: `dockId`, `craneIds`, `vehicleIds`, `driverIds` (one driver per vehicle), and `estimatedHours` or `estimatedCompletion`.
- Optional: `warehouseId`, `score` (0–100), `reasons`, `alternatives`.
- The backend rejects any answer that breaks a hard constraint (`502 INVALID_RECOMMENDATION`).
- For `/simulate/scenario` the request is `{scenario, parameters, state}`; the response is returned to the caller unchanged, as are the three prediction endpoints.

### Development stand-in

Until the Python service exists, `npm run mock:intelligence` (in `backend/`) serves `/optimize/resources` on port 8000. It is **not an optimizer** and labels its answers `DEVELOPMENT STUB`. Do not use it in the final demonstration.

## Person 1: frontend

- `frontend/src/services/api.ts` is the only HTTP and Socket.IO client.
- Sign-in calls `/api/auth/login`. If the backend is unreachable, the app enters an offline demo with local mock data. While signed in to the backend, failed changes show the server's error and are never simulated locally.
- Not yet in the UI (APIs exist): allocation completion, marking ships arrived, prediction cards on AI Insights, measured analytics trends (the charts there are still illustrative constants).

## Allocation workflow

1. Frontend calls `POST /api/allocation/optimize`.
2. Backend loads ships, docks, cranes, vehicles, drivers and warehouses and filters to eligible ones.
3. Backend sends them to Python.
4. Python returns assignments.
5. Backend validates and stores a **proposal**. Nothing is reserved.
6. Operator approves with `POST /api/allocation/confirm`.
7. Backend locks the rows, re-validates and reserves everything in one transaction.
8. Socket events update the dashboard.

## Disruption demo

1. Register a ship, optimize, approve.
2. `POST /api/simulation/events {"type":"crane_breakdown","resourceId":"CR-10"}`.
3. The allocation becomes `needs_attention` and appears in alerts.
4. Optimize the same ship again and approve the revised plan.
5. Mark it arrived (`PATCH /api/ships/:id {"status":"arrived"}`), start the simulation, then complete the allocation.
6. Dispatch stored containers by road or rail.
