# PortSync — Smart Port Operations Platform

PortSync is a hackathon prototype for a connected port operations workspace. It brings vessel arrivals, berth availability, equipment, drivers, container movement, yard capacity, dispatch, analytics and a 2D digital twin into one frontend.

## Team boundaries

- **Person 1 — Frontend:** React + TypeScript + Vite, responsive UI, interactions, charts, theme, API client, Socket.IO client and SVG digital twin.
- **Person 2 — Backend:** Express APIs, database, authentication, event history and Socket.IO server.
- **Person 3 — Intelligence:** resource optimization, prediction and simulation services.

This ZIP is focused on Person 1's frontend. The existing `backend/` starter is retained as an integration target; its files are not changed by this frontend update. Add Person 3's `intelligence/` implementation separately under their ownership.

## Run the project

### Backend (starter API)

```bash
cd backend
npm install
npm run dev
```

API default: `http://localhost:5000`.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Open the Vite URL, normally `http://localhost:5173`.

Copy `frontend/.env.example` to `frontend/.env` if required and set `VITE_API_URL` to the backend origin, e.g. `http://localhost:5000`.

The frontend also starts in demo mode using seeded data if API requests are unavailable. Demo sign-in is a prototype-only UI gate; it is not secure authentication.

## Frontend capabilities

- Command Center with vessel, dock, fleet, container and port-health KPIs.
- Ship registration, vessel registry and ship detail view.
- Dock status, capacity and berth detail inspection.
- Smart allocation recommendation, score, explanation, alternatives and approval/rejection UI.
- Fleet, crane and driver registries with fuel and equipment-health indicators.
- Container lookup, detail view, movement history and lifecycle status control.
- Warehouse capacity monitoring and yard slot listing.
- Road/rail dispatch creation UI and dispatch register.
- Interactive schematic 2D digital twin with selectable dock/crane assets and animated ship/truck movement.
- What-if scenario interface for supported starter backend scenarios.
- Analytics, AI insight/alert views and CSV export.
- Global search (`Ctrl/Cmd + K`), notification panel, profile menu, responsive sidebar and Settings.
- Light/dark theme toggle in the top bar and Settings; preference persists in browser local storage.

## Integration notes

See `docs/api-contracts.md` and `docs/integration.md`. The frontend adapts to the current starter API route names. Person 2 should align the allocation approval identifier, add container status and dispatch write endpoints, and provide Socket.IO events. Person 3 should confirm the allocation and prediction response contracts.

## Data and demo caveats

All seeded operational records and charts are illustrative, not actual port statistics. The digital twin is a schematic SVG layout, not a geographic or engineering model. The current backend uses in-memory data and does not yet provide persistent database-backed operations or Socket.IO broadcasting. Do not present demo KPIs as verified real-world improvements.
