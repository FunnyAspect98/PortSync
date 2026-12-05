# PortSync API contracts

Base URL: `http://localhost:5000/api`. JSON in and out.

## Conventions

- **Auth:** send `Authorization: Bearer <token>` on everything except `GET /health` and `POST /auth/login`.
- **Roles:** `viewer` reads; `operator` also changes data; `admin` also creates users and resets the simulation.
- **IDs:** responses use public codes (`SHIP-001`, `D-01`, `CR-01`, `TR-01`, `DR-01`, `W-01`, `CONT-1001`, `AL-0001`, `DSP-201`). Path and body references accept the code or the numeric `dbId`. Containers also accept the booking reference.
- **Times:** `…At` fields are ISO 8601 UTC. `eta`, `actualArrival` and `departure` are `HH:MM` in the server's `TZ`. Inputs accept either; `HH:MM` means today.
- **Errors:** `{ "error": "readable message", "code": "CONFLICT", "details": [] }`.

| Status | Codes |
|---|---|
| 400 | `VALIDATION_ERROR` |
| 401 / 403 | `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `FORBIDDEN`, `RESET_DISABLED` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT`, `NO_FEASIBLE_RESOURCES` |
| 429 | `RATE_LIMITED` (failed sign-ins) |
| 502 | `INTELLIGENCE_ERROR`, `INVALID_RECOMMENDATION` |
| 503 | `INTELLIGENCE_UNAVAILABLE`, `INTELLIGENCE_TIMEOUT`, `DATABASE_UNAVAILABLE` |

## Authentication

| Method | Path | Body / notes |
|---|---|---|
| POST | `/auth/login` | `{email, password}` → `{token, user:{id,email,name,role}}` |
| GET | `/auth/me` | Current user |
| POST | `/auth/users` | admin. `{email, name, password (10+ chars), role}` |

Seeded accounts: `admin@portsync.demo`, `operator@portsync.demo`, `viewer@portsync.demo`; password is `SEED_PASSWORD` from `backend/.env`.

## Ships

| Method | Path | Body / notes |
|---|---|---|
| GET | `/ships?status=` | `approaching`, `arrived`, `berthed`, `departed` |
| POST | `/ships` | `{name, cargo, priority?, eta?, length?, beam?, draft?, destination?, shipCode?, containerCount?}`. Missing dimensions are estimated from cargo; `containerCount` generates a simulated manifest. |
| GET | `/ships/:id` | |
| PATCH | `/ships/:id` | Any ship field, or `{status:"arrived", actualArrival?}` / `{status:"departed"}`. Changing the ETA of an allocated ship moves its reserved slots. |

Ship response:

```json
{ "id": "SHIP-001", "dbId": 1, "name": "MV Ocean Star", "eta": "10:30", "etaAt": "2026-12-05T05:00:00.000Z",
  "delayMinutes": 0, "actualArrival": null, "cargo": 55, "priority": "high",
  "length": 300, "beam": 43, "draft": 12.5, "status": "approaching", "dock": null }
```

## Docks

| Method | Path | Notes |
|---|---|---|
| GET | `/docks?shipId=` | With `shipId`, adds `compatible` and `incompatibilities` |
| GET | `/docks/:id` | |
| PATCH | `/docks/:id/status` | `{status: "available" \| "maintenance" \| "blocked"}`. An occupied dock cannot be blocked. |

## Fleet, cranes, drivers, maintenance

| Method | Path | Body / notes |
|---|---|---|
| GET | `/fleet` | `{vehicles, drivers, cranes}` |
| GET / POST | `/fleet/vehicles` | POST `{number, type, capacity, fuel?, health?, location?}` |
| PATCH | `/fleet/vehicles/:id` | `{fuel?, health?, location?, capacity?, status?, maintenanceStatus?, driverId?}` |
| GET / POST | `/fleet/drivers` | POST `{name, qualification}` |
| PATCH | `/fleet/drivers/:id` | `{status?: "available"\|"off_duty", dutyHours?}` |
| GET | `/fleet/cranes` | |
| PATCH | `/fleet/cranes/:id` | `{status?, health?, operatingHours?}` |
| GET / POST | `/maintenance` | POST `{equipmentType, equipmentId, date, description}` |
| PATCH | `/maintenance/:id` | `{status}` |

Manual status is `available`, `maintenance` or `offline`. `reserved` and `busy` are set only by allocations and dispatches. Taking assigned equipment out of service releases it, marks the allocation `needs_attention` and raises a maintenance alert.

## Containers

| Method | Path | Body / notes |
|---|---|---|
| GET | `/containers?status=&shipId=&destination=&search=&limit=&offset=` | Includes `history` and `movements` |
| POST | `/containers` | `{cargoType, weight, destination, containerType?, priority?, shipId?, containerNumber?, booking?, location?}` |
| GET | `/containers/:id` | |
| GET | `/containers/:id/history` | `[{status, location, note, at}]` |
| PATCH | `/containers/:id/status` | `{status, warehouseId?, location?, note?}` |

Allowed moves:

| From | To |
|---|---|
| waiting queue | allocated |
| allocated | loading, waiting queue |
| loading | in transit, warehouse |
| in transit | warehouse, delivered |
| warehouse | loading, dispatch (only by creating a dispatch) |
| dispatch | in transit, warehouse |

## Warehouses

| Method | Path | Notes |
|---|---|---|
| GET | `/warehouses`, `/warehouses/:id` | `capacity`, `used`, `reserved`, `available`, `occupancy`; detail includes `containers` |
| POST | `/warehouses/:id/reserve` | `{units}` (TEU; negative releases a manual reservation). Overflow returns 409. |

## Allocation

| Method | Path | Body / notes |
|---|---|---|
| POST | `/allocation/optimize` | `{shipId}`. Calls Python, validates and stores a proposal. **Reserves nothing.** |
| POST | `/allocation/confirm` | `{allocationId}`. Operator approval; re-validates under row locks and reserves. |
| GET | `/allocation?status=`, `/allocation/:id` | |
| POST | `/allocation/:id/complete` | Unloading done: stores cargo, frees resources, ship departs |
| POST | `/allocation/:id/cancel` | Rejects a proposal or cancels a confirmed allocation |

```json
{ "id": "AL-0007", "allocationId": "AL-0007", "shipId": "SHIP-001", "shipName": "MV Ocean Star",
  "status": "recommended", "approved": false, "score": 92, "reasons": ["…"], "alternatives": ["D-04"],
  "assignments": { "dockId": "D-02", "craneIds": ["CR-10"], "vehicleIds": ["TR-17"], "driverIds": ["DR-22"], "warehouseId": "W-05" },
  "resources": { "Dock": "D-02", "Crane": "CR-10", "Vehicle": "TR-17", "Driver": "DR-22", "Warehouse": "W-05" },
  "estimatedStart": "…", "estimatedCompletion": "…", "eta": "1h 06m" }
```

To recover from a disruption, call `optimize` again for the same ship. Confirming the new proposal cancels the disrupted allocation in the same transaction.

## Dispatch

A dispatch is a consignment of one or more containers with a shared destination.

| Method | Path | Body / notes |
|---|---|---|
| GET | `/dispatch`, `/dispatch/:id` | |
| POST | `/dispatch` | `{mode:"road"\|"rail", destination, containers: 12, departure?}` or `{mode, containerId}` / `{mode, containerIds}`. Single-container road jobs may name `vehicleId`, `driverId`. |
| POST | `/dispatch/:id/gate-pass` | Issues the gate pass; replaces any road crew lost to breakdown or off-duty |
| PATCH | `/dispatch/:id/status` | `scheduled → loading → in_transit → delivered`; `cancelled` before departure. `in_transit` requires a gate pass. |

Only containers stored in a warehouse can be dispatched. Road dispatches take one eligible vehicle and driver per container (4-hour slot).

## Analytics, alerts, events

| Method | Path | Notes |
|---|---|---|
| GET | `/analytics` | `kpis`, `utilization`, `containers` by status, `turnaround`, `portHealthFormula` |
| GET | `/alerts` | Live conditions first, then recent warning and critical events |
| GET | `/events?limit=` | Operational history |
| GET | `/dashboard` | Everything in one response |

## Predictions (pass-through to Python)

`POST /predictions/ship-delay`, `/predictions/maintenance`, `/predictions/demand` forward the JSON body to `/predict/ship-delay`, `/predict/maintenance`, `/forecast/demand` and return the answer unchanged.

## Simulation

| Method | Path | Body / notes |
|---|---|---|
| POST | `/simulation/events` | `{type, resourceId?, minutes?, percent?, count?, location?}`. Changes live state. |
| POST | `/simulation/control` | `{action?: "start"\|"pause", speed?: 1\|2\|5}` |
| GET | `/simulation/state` | Engine status, KPIs, resources, alerts, events |
| POST | `/simulation/reset` | admin. Reloads seed data (needs `ALLOW_SIMULATION_RESET=true`) |
| POST | `/simulation/run` | `{scenario, parameters?}`. What-if analysis by Python on a snapshot; writes nothing. |

Event types (hyphens or underscores): `ship_arrival`, `ship_delay`, `crane_breakdown`, `dock_block`, `truck_reduction`, `demand_surge`, `warehouse_fill`, `vehicle_move`.

## Socket.IO

Connect to the API origin with `auth: { token }`. Every message is `{type, data, at}` and is sent only after the database commit.

`ship_arrived`, `ship_updated`, `dock_allocated`, `dock_status_changed`, `crane_status_changed`, `vehicle_location_updated`, `vehicle_status_changed`, `allocation_created`, `allocation_updated`, `container_status_changed`, `warehouse_capacity_warning`, `dispatch_created`, `dispatch_updated`, `dispatch_completed`, `maintenance_alert`, `simulation_event`, `simulation_reset`
