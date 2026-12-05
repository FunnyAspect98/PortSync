# PortSync — Smart Port Operations Platform

A hackathon prototype for connected port operations: vessels, berths, equipment, drivers, containers, yard capacity, dispatch, analytics and a 2D digital twin.

| Folder | Owner | Contents |
|---|---|---|
| `frontend/` | Person 1 | React + TypeScript + Vite |
| `backend/` | Person 2 | Node.js, Express, MySQL (mysql2), Socket.IO, JWT |
| `intelligence/` | Person 3 | Python FastAPI optimization and prediction (not yet implemented) |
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

Allocation recommendations come from Person 3's Python service at `INTELLIGENCE_URL` (default `http://localhost:8000`). **It is not part of this project yet.** If nothing is listening there, `npm start` also starts a clearly labelled stand-in so the workflow can be tried. The stand-in is not an ML model or optimizer. Run the real service first, or point `INTELLIGENCE_URL` at it, and it is used instead. `npm start -- --no-stub` disables the stand-in; the API then returns "service unavailable" rather than inventing a result.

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

All operational records are simulated. The digital twin is a schematic layout. Some frontend charts (port activity, turnaround trend, fuel, emissions) are still illustrative constants, so do not present them as measured results.
