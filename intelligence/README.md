# PortSync AI Service (Role 3)

Python/FastAPI service for resource allocation, what-if simulation and ML predictions.

## Run
```
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
python test_engine.py; python test_adapter.py; python test_ml.py; python test_train.py   # tests
```
Interactive docs: `http://localhost:8000/docs`. Ready-made request bodies: `GET /sample`.

## Files
| File | Purpose |
|---|---|
| `main.py` | FastAPI endpoints and request schemas (the API contract) |
| `engine.py` | Scoring allocation, simulation, KPIs, ML models |
| `optimizer.py` | OR-Tools CP-SAT joint allocation (needs `ortools`) |
| `adapter.py` | Maps the Node backend's contract to the engine |
| `train.py` | Trains the delay and maintenance models on your own CSV records |
| `ml_models.py` | Model families compared by `train.py` (also needed to load saved models) |
| `test_engine.py`, `test_adapter.py`, `test_ml.py`, `test_train.py` | Tests |

## Endpoints
| Method | Path | Purpose |
|---|---|---|
| GET | `/health`, `/sample` | Health check, sample request bodies |
| GET | `/models` | Which delay/maintenance model is in use (synthetic or trained) and its scores |
| POST | `/optimize/resources` | Allocate for ONE ship (weighted scoring) |
| POST | `/optimize/batch` | Allocate SEVERAL ships jointly (`method`: `cpsat` or `greedy`) |
| POST | `/simulate/scenario` | What-if scenario on a copy of the state |
| POST | `/predict/ship-delay` | Delay minutes, probability, risk |
| POST | `/predict/maintenance` | Failure risk, priority, recommendation |
| POST | `/forecast/demand` | Ship/container forecast (>= 14 days history) |

### Shared objects
```
Ship:      {ship_id, containers, length, draft, priority(1-3, 3=highest), cranes_needed?, trucks_needed?}
Dock:      {id, max_length, max_draft, available, maintenance}
Crane:     {id, capacity_tons, health(0-100), available, workload(0-100), compatible_docks[]}
Vehicle:   {id, capacity(containers/trip), fuel(%), health, available, distance_km}
Driver:    {id, available, duty_hours, on_trip}
Warehouse: {id, capacity, occupied}
PortState: {docks[], cranes[], vehicles[], drivers[], warehouses[]}
```
If `cranes_needed` / `trucks_needed` are omitted: cranes = ceil(containers/60) (1-3), trucks = ceil(containers/24).

### POST /optimize/resources
Request: `{"ship": Ship, "state": PortState}`
Response:
```
{"status": "success|partial|failed", "ship_id": "S001", "recommended_dock": "D02",
 "recommended_cranes": [...], "recommended_vehicles": [...], "recommended_drivers": [...],
 "recommended_warehouse": "W03", "estimated_completion_minutes": 129, "allocation_score": 91,
 "reasons": [...], "method": "..."}
```
`partial` = a dock was found but something else is short; `reasons` lists the shortfall.

### POST /optimize/batch
Request: `{"ships": [Ship], "state": PortState, "method": "cpsat"}` -> `{"allocations": [...]}`.
Same allocation object per ship, plus `waiting_minutes`. A ship that cannot be served has `status: "failed"`
and waits until the earliest running job finishes.

### POST /simulate/scenario
Request: `{"ships": [Ship], "state": PortState, "scenario": {"type": ..., "params": {...}}, "method": "greedy"}`

| type | params |
|---|---|
| `crane_breakdown` | `{"crane_id": "C02"}` |
| `dock_closure` | `{"dock_id": "D03"}` |
| `multiple_ships` | `{"extra_ships": [Ship, ...]}` |
| `reduced_vehicles` | `{"percent": 30}` |
| `low_fuel` | `{"fuel_factor": 0.3}` |
| `warehouse_90` | `{}` |
| `increased_demand` | `{"percent": 50}` |

Response: `original_allocation`, `new_allocation`, `kpis_before`, `kpis_after`, `delay_difference_minutes`,
`cost_difference`. The input state is never modified.

KPI fields: `avg_waiting_minutes`, `avg_container_waiting_minutes`, `avg_turnaround_minutes`,
`utilization_pct{docks,cranes,vehicles,drivers}`, `idle_equipment_minutes`, `fuel_consumption_litres`,
`estimated_co2_kg`, `estimated_cost`.

### POST /predict/ship-delay
`{eta_hour(0-23), historical_delay_avg(0-240 min), weather_score(0-10), traffic_score(0-10), priority(1-3), day_of_week(0-6)}`
-> `{predicted_delay_minutes, delay_range_minutes: [low, high], delay_probability, risk_category}`

Ridge regression for minutes and logistic regression for P(delay > 45 min) on the four drivers (history, weather,
traffic, priority). `eta_hour` and `day_of_week` are validated but not used: the assumed relationship does not
depend on them. The range is an 80% interval of the model's own error. Out-of-range inputs return HTTP 422.

### POST /predict/maintenance
`{equipment_id?, age_years(0-50), operating_hours(0-100000), temperature_c(-20..150), vibration(0-10), days_since_maintenance(0-3650), health_score(0-100)}`
-> `{failure_risk, maintenance_priority, inspection_recommendation}`

Logistic regression with probabilistic labels, so risks are graded rather than 0 or 1. Priority: `high` at risk >= 0.7,
`medium` at >= 0.4, otherwise `low`. On the synthetic population about 18% of equipment reaches medium or high.
A single mildly bad reading stays low; risk climbs when several factors combine. Out-of-range inputs return HTTP 422.

### POST /forecast/demand
`{"history": [{"date": "2026-11-01", "ships": 6, "containers": 420}, ... >=14 distinct days], "days_ahead": 7}`
-> `{"forecast": [{date, expected_ships, ships_range, expected_containers, containers_range, est_cranes_needed, est_trucks_needed}]}`

Weekday profile (shrunk toward 1 when data is thin) x recent level + a damped linear trend, fitted to the history you
send. Spike days (outages, surges) are detected and ignored when fitting, which cut error on spiky series by about 20%. Ranges are approximate 80% intervals. Backtests on simulated series: it matched the earlier random forest
on flat demand (within +-0.1 ships/day, slightly worse at 14 days) and cut ships/day error by 28-54% on trending demand
(+0.1 ships/day, 14-120 days of history; e.g. MAE 0.81 vs 1.78 at 60 days), with 78-92% range coverage. Gaps in dates are allowed; duplicate dates and negative counts are rejected.

## Training on your own records

Out of the box the delay and maintenance models learn from synthetic data. With real history they can learn
from that instead:

```
python train.py delay        delays.csv          # eta_hour, historical_delay_avg, weather_score, traffic_score,
                                                 # priority, day_of_week, actual_delay_minutes
python train.py maintenance  maintenance.csv     # age_years, operating_hours, temperature_c, vibration,
                                                 # days_since_maintenance, health_score, failed (0/1)
python train.py example delay example.csv        # writes a SIMULATED file to show the format
```

- Rows with missing or out-of-range values are skipped and counted. At least 30 usable rows are needed, and
  for maintenance at least 8 failures and 8 non-failures.
- Seven candidates compete on identical cross-validation folds (repeated 3x under 100 rows, 2x under 300):
  the built-in synthetic model itself; linear; linear with curves, cyclic time-of-day/day-of-week terms, a
  weekend flag and interactions; and boosted trees, each of the last three with and without the built-in
  assumptions as a prior worth 100 rows. The prior lets a few records correct the built-in model instead of
  starting from nothing; as records accumulate they outweigh it.
- Selection uses the one-standard-error rule: candidates are ranked simplest first (built-in model, linear,
  linear + prior, curves, curves + prior, trees, trees + prior) and the first one whose fold-by-fold score is
  within one standard error of the best is kept. A complex model has to win clearly, not by the luck of the
  folds. If the built-in model is kept, nothing is saved.
- Tree models only get direction constraints that are safe to assume (more weather, traffic or past delay
  cannot lower a delay; more age, hours, vibration or time since service cannot lower risk; better health cannot
  raise it). Tree probabilities are calibrated.
- The report prints every candidate's held-out score next to a naive baseline (always the median delay, or always
  the base failure rate), so you can see whether the model is worth using.
- The result is saved to `models/<task>.joblib` and used from the next service start. `GET /models` and the
  `model` and `note` fields of every prediction say which model answered and how it scored. Delete the file to
  go back to the synthetic model. A damaged or incompatible file is ignored with a warning.
- A trained maintenance model also replaces the health-and-hours risk used in crane selection.
- Measured on SIMULATED records whose patterns differ from the built-in assumptions (night arrivals, weekends,
  weather x traffic, a heat threshold), scored on a separate held-out set: delay error fell from 23.0 to 7.7 min
  (always-median baseline 20.1; the synthetic model was worse than that baseline), delay-probability Brier from
  0.260 to 0.090, failure-risk Brier from 0.160 to 0.086 (base-rate baseline 0.120). Most of the gain arrives by
  300-500 rows. These numbers show the pipeline works; accuracy on your port depends on your data.
- `.joblib` files are pickles: only load files you trained yourself. `models/` is not committed to git.

## Honest limitations
- **Until you train them on your own records, the delay and maintenance models use SYNTHETIC data** generated from assumed relationships, so they only
  reproduce those assumptions; their scores do not describe real-world accuracy. The forecast is fitted to the history
  you send, but the backtests above use simulated series, not real port data.
- **Estimates use assumed constants** (see top of `engine.py`): 30 moves/hour/crane, 10-minute truck cycle,
  cost rates, 10 L/h truck diesel, 2.68 kg CO2/L. Replace them with real values from Person 2.
- **`/optimize/resources` and `greedy` are heuristics**, not proven optimal.
- **CP-SAT is single time window**: it allocates all ships simultaneously, with no time-slot scheduling.
  Its `method` field says `OPTIMAL` only for its own objective and constraints, or "NOT proven optimal"
  if the 5 s time limit was hit.
- **Crane failure risk in allocation:** when a crane has `operating_hours`, its score includes an estimated failure risk 
  from a reduced model that sees only health and operating hours (age, temperature, vibration and service history are 
  unknown to the port data). On simulated crane pools it changed 15% of picks and lowered the modelled failure risk 
  of the chosen cranes by about 5-8%; health already filters most risky cranes. Synthetic data, so a mechanism demo, not a measured gain.
- Idle time and utilization are simple counts of unused resources, not a time-based simulation.
- Estimated completion is a rate estimate (limited by cranes or trucks), not a berth-time model; the brief asks
  to distinguish berth service time, crane handling time and turnaround, which this version does not.
