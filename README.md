# PortSync — Smart Port Operations Platform

A hackathon prototype for connected port operations: vessels, berths, equipment, drivers, containers, yard capacity, dispatch, smart allocation, AI predictions and analytics.

| Folder | Owner | Contents |
|---|---|---|
| `frontend/` | Person 1 | React + TypeScript + Vite |
| `backend/` | Person 2 | Node.js, Express, MySQL (mysql2), Socket.IO, JWT |
| `intelligence/` | Person 3 | Python FastAPI allocation, what-if simulation and ML predictions |
| `docs/` | shared | [API contracts](docs/api-contracts.md), [database schema](docs/database-schema.md), [integration](docs/integration.md) |

## Quick start

**Install first:** [Node.js 20 or newer](https://nodejs.org) and [MySQL 8](https://dev.mysql.com/downloads/installer/) (note the root password you choose, and make sure the MySQL service is running).

```bash
git clone https://github.com/FunnyAspect98/PortSync.git
cd PortSync
npm run setup     # installs packages, asks for your MySQL password, creates and fills the database
npm start         # starts backend and website
```

Open <http://localhost:5173> and press **Enter PortSync** (the seeded demo account is pre-filled: `admin@portsync.demo`, password = `SEED_PASSWORD` in `backend/.env`). Press `Ctrl+C` to stop.

| Command | What it does |
|---|---|
| `npm start` | Backend on port 5000, website on port 5173 |
| `npm run db:reset` | Replaces all operational data with fresh sample data |
| `npm test` | Backend integration tests (creates and drops a `port_sync_test` database) |

### Optimization service

Allocation and what-if analysis come from Person 3's Python service in `intelligence/` (FastAPI, port 8000 by default, set `INTELLIGENCE_URL` to change it). Start it before `npm start`:

```bash
cd intelligence
python -m venv .venv
.venv\Scripts\activate     # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --port 8000
python test_engine.py && python test_adapter.py && python test_ml.py && python test_train.py   # optional
python train.py delay your_delays.csv          # optional: train on real records, see intelligence/README.md
```

If nothing is listening on that port, `npm start` starts a clearly labelled stand-in so the workflow can still be tried. The stand-in is not an optimizer; `npm start -- --no-stub` disables it, and the API then returns "service unavailable" rather than inventing a result. See [`intelligence/README.md`](intelligence/README.md) for the endpoints and [`docs/integration.md`](docs/integration.md) for the contract.

What the real service is, and is not: allocation is a weighted-scoring heuristic over the eligible resources (not proven optimal), the ML models are trained on synthetic data, and cost, fuel and CO2 figures use assumed constants. `OR-Tools` (joint CP-SAT) is optional; if it cannot load, batch requests fall back to greedy. Do not present these outputs as measured results.

### Troubleshooting

| Message | Fix |
|---|---|
| Could not set up the database / Access denied | Start MySQL; correct `DB_PASSWORD` in `backend/.env`; run `npm run setup` again |
| Port 5000 or 5173 is already in use | Close the earlier PortSync window or the other program using it |
| An Application Control policy has blocked this file | The computer's Windows security policy blocks the website build tool (Vite/Rollup). Use another computer or ask whoever manages the policy |
| PowerShell says running scripts is disabled | Use `npm.cmd` instead of `npm`, or run the commands in Command Prompt |

## Deployment

**Docker Compose** (MySQL + API):

```bash
DB_PASSWORD=... JWT_SECRET=... SEED_PASSWORD=... docker compose up --build
docker compose exec api npm run db:seed
```

**Render / Railway:** root directory `backend`, build `npm ci --omit=dev`, start `npm start`. Provision MySQL and set `NODE_ENV=production`, `DB_*`, `JWT_SECRET`, `SEED_PASSWORD`, `CLIENT_ORIGIN`, `INTELLIGENCE_URL`, `TZ`. Run `npm run db:seed` once.

**Frontend (Vercel):** root directory `frontend`, set `VITE_API_URL` to the API origin, and add a rewrite of all paths to `/index.html`.

Run one API instance: the simulation clock and Socket.IO broadcasts live in that process.

## Data caveats

All operational records are simulated. Some frontend charts (port activity, turnaround trend, fuel, emissions) are still illustrative constants, so do not present them as measured results.
