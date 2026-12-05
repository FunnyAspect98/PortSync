# PortSync frontend API contract notes

The frontend keeps HTTP calls in `frontend/src/services/api.ts`. `VITE_API_URL` is the API origin (default `http://localhost:5000`). The UI currently adapts to the starter backend routes below and falls back to seeded in-memory demo data when a request is unavailable.

| Frontend capability | Starter backend route | Method | Notes for Person 2 |
|---|---|---:|---|
| Ships | `/api/ships` | GET, POST | POST accepts `name`, `cargo`, `priority`, `eta`. |
| Docks | `/api/docks` | GET | Include berth dimensions, status, ship and availability estimate. |
| Cranes | `/api/cranes` | GET | Exposed separately in the starter backend. |
| Fleet vehicles | `/api/vehicles` | GET | Recommended final group name is `/api/fleet`. |
| Drivers | `/api/drivers` | GET | Recommended to include duty-hour eligibility. |
| Containers | `/api/containers` | GET; `/:id` GET | Add `PATCH /api/containers/:id/status` to persist lifecycle updates. |
| Warehouses | `/api/warehouses` | GET | Include `capacity`, `used`, `occupancy`, zones and slots. |
| Dispatch | `/api/dispatches` | GET | Add `POST /api/dispatch` or standardize on `/api/dispatches`. |
| Allocation | `/api/allocations/recommend` | POST | Body: `{ "shipId": "SHIP-001" }`. Response should include `allocationId`, score, resources, reasons, alternatives and ETA. |
| Allocation approval | `/api/allocations/approve` | POST | Body: `{ "allocationId": "..." }`. Starter backend currently searches `allocation.id`, while its recommender returns `allocationId`; Person 2 should align these fields. |
| Simulation | `/api/simulations` | POST | Body: `{ "scenario": "crane-breakdown" }` or `ship-delay`. |
| Analytics | `/api/analytics` | GET | Return measured KPI data and clearly label predictions. |
| Alerts | `/api/alerts` | GET | Include severity, message, timestamp and affected resource. |
| Dashboard | `/api/dashboard` | GET | The frontend calculates its summary from the resource endpoints to keep the displayed counts consistent. |

## Socket.IO event contract

The frontend Socket.IO client connects to the same API origin and listens for:

- `port:update`
- `ship:update`
- `container:update`
- `resource:update`
- `alert:new`

Suggested event envelope: `{ "type": "ship:update", "data": { ...resource } }`. The frontend refreshes the resource collections when one of these events arrives. The starter backend currently does not create a Socket.IO server; Person 2 should add the server and emit events after committed state changes.

## API integration principle

The frontend must not implement the optimization algorithm. It displays the allocation service response and operator actions. Coordinate field names and status enums with Person 2 and Person 3 before connecting their final services.
