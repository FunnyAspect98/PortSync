#!/bin/sh
set -e
# Create schema and demo users (idempotent); load demo data only on first run.
node src/db/setup.js ${SEED_DEMO_DATA:+--seed}
exec node src/server.js
