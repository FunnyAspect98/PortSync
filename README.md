# PortSync

**A connected operations platform for container ports.** PortSync brings vessel scheduling, berth and equipment allocation, yard capacity, dispatch and analytics into one live dashboard, with an AI service that recommends allocations, runs what-if scenarios and predicts delays and equipment failures.

> PortSync is a prototype. All operational data is simulated, and the AI service is a heuristic and ML demonstration, not a certified optimizer. See [Limitations](#limitations).

---

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [AI service](#ai-service)
- [API overview](#api-overview)
- [Testing](#testing)
- [Deployment](#deployment)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)

## Features

- **Live operations dashboard** with real-time updates over Socket.IO.
- **Vessels and berths:** schedule arrivals, assign docks, track status and ETA changes.
- **Smart allocation:** recommends a dock, cranes, vehicles, drivers and warehouse for each ship. An operator reviews and confirms; double booking is prevented.
- **Fleet and equipment:** cranes, vehicles and drivers, with maintenance tracking.
- **Containers and warehouses:** container lifecycle and history, yard capacity and reservations.
- **Dispatch:** trip assignment and gate passes.
- **What-if simulation:** test crane breakdowns or vessel delays on a copy of the port state.
- **AI insights:** ship-delay and maintenance-risk prediction, and demand forecasting.
- **Analytics and alerts** across the port.
- **Role-based access** (admin, operator, viewer) with JWT authentication.

## Architecture

```
 Browser (React + TypeScript + Vite)
        │  REST + Socket.IO
        ▼
 API (Node.js, Express) ───────►  MySQL 8
        │
        │  HTTP
        ▼
 AI service (Python, FastAPI)
```

| Component | Folder | Stack |
|---|---|---|
| Web app | `frontend/` | React 18, TypeScript, Vite, Tailwind CSS, Recharts |
| API | `backend/` | Node.js 20+, Express, MySQL (`mysql2`), Socket.IO, Zod, JWT |
| AI service | `intelligence/` | Python, FastAPI, scikit-learn, OR-Tools |
| Documentation | `docs/` | [API contracts](docs/api-contracts.md), [database schema](docs/database-schema.md), [integration](docs/integration.md) |

## Quick start

**Prerequisites:** [Node.js 20+](https://nodejs.org), [MySQL 8](https://dev.mysql.com/downloads/installer/) (running), and optionally Python 3.10+ for the AI service.

```bash
git clone https://github.com/FunnyAspect98/PortSync.git
cd PortSync
npm run setup     # installs packages, asks for your MySQL password, creates and seeds the database
npm start         # starts the API (port 5000) and the web app (port 5173)
```

Open <http://localhost:5173>. The login form is pre-filled with the demo administrator, `admin@portsync.demo`. The password is the `SEED_PASSWORD` value in `backend/.env`.

| Demo account | Role |
|---|---|
| `admin@portsync.demo` | admin |
| `operator@portsync.demo` | operator |
| `viewer@portsync.demo` | viewer |

| Command | Description |
|---|---|
| `npm start` | Run the API and web app |
| `npm run db:reset` | Replace all operational data with fresh sample data |
| `npm test` | Run the backend integration tests |

### Run everything with Docker

```bash
cp .env.example .env        # set DB_PASSWORD, JWT_SECRET, SEED_PASSWORD
# set SEED_DEMO_DATA=1 in .env for the first run to load sample data
docker compose up -d --build
```

The web app is served on <http://localhost:8080> and the API on <http://localhost:5000>.

## Configuration

Backend settings live in `backend/.env` (see [`backend/.env.example`](backend/.env.example)).

| Variable | Purpose | Default |
|---|---|---|
| `NODE_ENV` | `production` enforces required secrets | `development` |
| `PORT` | API port | `5000` |
| `CLIENT_ORIGIN` | Allowed browser origin(s), comma-separated | `http://localhost:5173` |
| `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` | MySQL connection | local MySQL, `port_sync` |
| `DB_SSL` / `DB_SSL_VERIFY` | Use TLS for hosted databases | `false` / `true` |
| `JWT_SECRET` | Token signing key (required in production) | development-only value |
| `SEED_PASSWORD` | Password for demo accounts (required in production) | `portsync123` in development |
| `INTELLIGENCE_URL` | AI service address | `http://localhost:8000` |
| `INTELLIGENCE_TIMEOUT_MS` | AI request timeout | `15000` |
| `ALLOW_SIMULATION_RESET` | Enable the reset endpoint | `true` outside production |
| `TZ` | Timezone for `HH:MM` schedule times | `Asia/Kolkata` |

The web app reads `VITE_API_URL` (the API origin) at build time. See [`frontend/.env.example`](frontend/.env.example).

## AI service

The API calls a Python service for allocation, simulation and predictions. Start it before `npm start`:

```bash
cd intelligence
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --port 8000
```

Interactive docs are at <http://localhost:8000/docs>. If nothing is listening on the configured port, `npm start` launches a clearly labelled stand-in so the workflow can still be tried. Pass `npm start -- --no-stub` to disable it; the API then reports "service unavailable" instead of inventing a result.

You can train the delay and maintenance models on your own records with `train.py`. Endpoints, request schemas and training instructions are in [`intelligence/README.md`](intelligence/README.md).

## API overview

All routes are under `/api` and require a JWT (`Authorization: Bearer <token>`) except `/api/health` and `/api/auth/login`. Write operations require the operator role; user management and reset require admin.

| Area | Routes |
|---|---|
| Auth | `POST /auth/login`, `GET /auth/me`, `POST /auth/users` |
| Ships and docks | `/ships`, `/docks` |
| Fleet | `/fleet`, `/fleet/vehicles`, `/fleet/drivers`, `/fleet/cranes`, `/maintenance` |
| Containers and yard | `/containers`, `/warehouses` |
| Allocation | `POST /allocation/optimize`, `POST /allocation/confirm`, `/allocation/:id/complete`, `/allocation/:id/cancel` |
| Dispatch | `/dispatch`, `POST /dispatch/:id/gate-pass` |
| Insight | `/dashboard`, `/analytics`, `/alerts`, `/events`, `/predictions/*` |
| Simulation | `/simulation/events`, `/simulation/control`, `/simulation/run`, `/simulation/state` |

Full request and response formats: [`docs/api-contracts.md`](docs/api-contracts.md).

## Testing

```bash
npm test                                   # backend integration tests (needs MySQL)
cd intelligence && python -m pytest -q     # AI service tests
cd frontend && npx tsc -b                  # type check
```

Backend tests create and drop a separate `port_sync_test` database. A GitHub Actions workflow (`.github/workflows/ci.yml`) runs the frontend build and both test suites on every push.

## Deployment

**Docker Compose** runs MySQL, the API, the AI service and the web app together; see [Run everything with Docker](#run-everything-with-docker).

**Free hosting** is supported with:

| Part | Host | Configuration |
|---|---|---|
| Database | TiDB Cloud Starter (free, MySQL-compatible) or any MySQL 8 | set `DB_SSL=true` |
| API + AI service | [Render](https://render.com) | [`render.yaml`](render.yaml) blueprint |
| Web app | [Vercel](https://vercel.com) | root directory `frontend`, `VITE_API_URL` set to the API origin |

Notes for production:

- Set `NODE_ENV=production`, a long random `JWT_SECRET` and a strong `SEED_PASSWORD`.
- Set `CLIENT_ORIGIN` to the exact public URL of the web app.
- Run a single API instance. The simulation clock and Socket.IO broadcasts live in that process.
- Free tiers sleep when idle, so the first request can take up to a minute.

## Project structure

```
PortSync/
├── frontend/        React web app
├── backend/         Express API, MySQL schema and seed, tests
├── intelligence/    FastAPI AI service, models and tests
├── docs/            API contracts, database schema, integration notes
├── scripts/         setup and start helpers
├── docker-compose.yml
└── render.yaml
```

## Troubleshooting

| Message | Fix |
|---|---|
| Could not set up the database / Access denied | Start MySQL, correct `DB_PASSWORD` in `backend/.env`, run `npm run setup` again |
| Port 5000 or 5173 already in use | Close the other PortSync window or program using it |
| Application Control policy blocks a file | Windows security policy is blocking the Vite/Rollup build tool; use another machine or ask the policy owner |
| PowerShell says running scripts is disabled | Use `npm.cmd` instead of `npm`, or use Command Prompt |
| API returns "service unavailable" for allocation | Start the AI service, or check `INTELLIGENCE_URL` |

## Limitations

- All operational records are simulated.
- Allocation is a weighted-scoring heuristic over eligible resources and is not proven optimal. Joint batch allocation uses OR-Tools CP-SAT when available and falls back to a greedy method.
- The ML models are trained on synthetic data unless you train them on your own records. Cost, fuel and CO₂ figures use assumed constants.
- Some frontend charts (port activity, turnaround trend, fuel, emissions) are illustrative constants.

Do not present these outputs as measured results.
