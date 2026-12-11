"""PortSync AI engine (Role 3) - bare minimum.

Pure Python + scikit-learn. No web framework here, so it can be tested alone.
NOTE: the delay and maintenance models are trained on SYNTHETIC data generated from
assumed relationships. Their accuracy says nothing about real-world performance.
"""
import copy
import math
import warnings
from datetime import date, timedelta
from pathlib import Path

import joblib
import numpy as np
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

# ---------------------------------------------------------------- assumptions
CRANE_MOVES_PER_HOUR = 30      # containers/hour per crane at 100% health
TRUCK_CYCLE_MIN = 10           # minutes for one ship->yard->back trip
MIN_HEALTH = 40                # mandatory: below this, equipment is excluded
MIN_FUEL = 20                  # mandatory: below this, vehicle is excluded
MAX_DUTY_HOURS = 10            # mandatory: driver limit
CRANE_COST_PER_HOUR = 400
TRUCK_COST_PER_HOUR = 60
WAIT_COST_PER_HOUR = 800       # cost of a ship waiting at anchor
TRUCK_FUEL_L_PER_HOUR = 10     # diesel litres per working truck hour (assumption)
CO2_KG_PER_LITRE = 2.68        # kg CO2 per litre of diesel


# ---------------------------------------------------------------- sample data
def sample_state():
    """Consistent sample port: 3 docks, 6 cranes, 15 trucks, 15 drivers, 3 warehouses."""
    docks = [
        {"id": "D01", "max_length": 200, "max_draft": 10, "available": True, "maintenance": False},
        {"id": "D02", "max_length": 300, "max_draft": 14, "available": True, "maintenance": False},
        {"id": "D03", "max_length": 350, "max_draft": 16, "available": True, "maintenance": False},
    ]
    cranes = [
        {"id": f"C0{i}", "capacity_tons": 40 + 5 * i, "health": h, "available": True,
         "workload": w, "compatible_docks": []}
        for i, (h, w) in enumerate([(95, 10), (88, 20), (72, 40), (91, 0), (60, 30), (35, 0)], start=1)
    ]
    vehicles = [
        {"id": f"T{i:02d}", "capacity": 2, "fuel": 40 + (i * 7) % 60, "health": 60 + (i * 11) % 40,
         "available": i != 4, "distance_km": 0.5 + (i % 6) * 0.4}
        for i in range(1, 16)
    ]
    drivers = [
        {"id": f"DR{i:02d}", "available": i != 3, "duty_hours": (i * 3) % 9, "on_trip": False}
        for i in range(1, 16)
    ]
    warehouses = [
        {"id": "W01", "capacity": 500, "occupied": 200},
        {"id": "W02", "capacity": 400, "occupied": 360},
        {"id": "W03", "capacity": 600, "occupied": 100},
    ]
    return {"docks": docks, "cranes": cranes, "vehicles": vehicles,
            "drivers": drivers, "warehouses": warehouses}


# ---------------------------------------------------------------- allocation
SERVED = ("success", "degraded")   # degraded = fewer cranes/trucks than ideal, but workable

def _needs(ship):
    n_cranes = ship.get("cranes_needed") or min(3, max(1, math.ceil(ship["containers"] / 60)))
    n_trucks = ship.get("trucks_needed") or max(1, math.ceil(ship["containers"] / 24))
    return n_cranes, n_trucks


def _pick_dock(ship, docks, cranes=None, n_cranes=1):
    """Tightest-fitting dock, preferring docks that have enough healthy, compatible cranes."""
    ok = [d for d in docks if d["available"] and not d["maintenance"]
          and d["max_length"] >= ship["length"] and d["max_draft"] >= ship["draft"]]
    if not ok:
        return None, 0, "No available dock fits the ship's length/draft"
    note = "fits the ship (tightest fit)"
    if cranes is not None:
        def n_ok(d):
            return sum(1 for c in cranes if c["available"] and c["health"] >= MIN_HEALTH
                       and (not c.get("compatible_docks") or d["id"] in c["compatible_docks"]))
        crewed = [d for d in ok if n_ok(d) >= n_cranes]
        if crewed:
            ok, note = crewed, f"fits the ship and has {n_cranes}+ healthy compatible cranes"
        else:                       # nobody has enough cranes: take the dock with the most
            top = max(n_ok(d) for d in ok)
            ok = [d for d in ok if n_ok(d) == top]
            note = f"fits the ship and has the most usable cranes ({top}, fewer than the {n_cranes} ideal)"
    best = min(ok, key=lambda d: d["max_length"] - ship["length"])
    slack = (best["max_length"] - ship["length"]) / best["max_length"]
    score = round(100 - 100 * slack)
    return best, score, f"Dock {best['id']} is available, not under maintenance, and {note}"


def crane_score(c):
    """Health, free capacity and, when operating hours are known, estimated failure risk."""
    risk = crane_failure_risk(c)
    if risk is None:
        return round(0.5 * c["health"] + 0.3 * (100 - c["workload"]) + 0.2 * 100, 1)
    return round(0.4 * c["health"] + 0.3 * (100 - c["workload"]) + 0.1 * 100 + 0.2 * 100 * (1 - risk), 1)


def _pick_cranes(n, dock, cranes):
    ok = [c for c in cranes if c["available"] and c["health"] >= MIN_HEALTH
          and (not c.get("compatible_docks") or (dock and dock["id"] in c["compatible_docks"]))]
    for c in ok:
        c["_score"] = crane_score(c)
    ok.sort(key=lambda c: -c["_score"])
    return ok[:n]


def _pick_vehicles(n, containers, vehicles):
    ok = [v for v in vehicles if v["available"] and v["fuel"] >= MIN_FUEL and v["health"] >= MIN_HEALTH]
    max_d = max([v["distance_km"] for v in ok] + [1])
    avg_need = containers / max(n, 1)
    for v in ok:
        a = 100
        h, f = v["health"], v["fuel"]
        c = min(v["capacity"] / max(avg_need / 12, 1), 1) * 100   # capacity suitability
        d = 100 * (1 - v["distance_km"] / max_d)
        # Score = 0.30A + 0.25H + 0.20F + 0.15C + 0.10D  (from the assignment)
        v["_score"] = round(0.30 * a + 0.25 * h + 0.20 * f + 0.15 * c + 0.10 * d, 1)
    ok.sort(key=lambda v: -v["_score"])
    return ok[:n]


def _pick_drivers(n, drivers):
    ok = [d for d in drivers if d["available"] and not d["on_trip"] and d["duty_hours"] < MAX_DUTY_HOURS]
    for d in ok:
        d["_score"] = round(100 * (1 - d["duty_hours"] / MAX_DUTY_HOURS), 1)
    ok.sort(key=lambda d: -d["_score"])
    return ok[:n]


def _pick_warehouse(containers, warehouses):
    ok = [w for w in warehouses if w["capacity"] - w["occupied"] >= containers
          and (w["occupied"] + containers) / w["capacity"] <= 0.9]
    if not ok:
        return None
    return max(ok, key=lambda w: w["capacity"] - w["occupied"])


def estimate_minutes(ship, cranes, vehicles):
    crane_rate = sum(CRANE_MOVES_PER_HOUR * c["health"] / 100 for c in cranes)          # containers/h
    truck_rate = sum(v["capacity"] * 60 / TRUCK_CYCLE_MIN for v in vehicles)            # containers/h
    rate = min(crane_rate, truck_rate)
    return round(ship["containers"] / rate * 60) if rate > 0 else None


def allocate(ship, state):
    """Allocate resources for ONE ship. Works on whatever state it is given (no mutation)."""
    st = copy.deepcopy(state)
    n_cranes, n_trucks = _needs(ship)
    reasons, missing = [], []

    dock, dock_score, dock_reason = _pick_dock(ship, st["docks"], st["cranes"], n_cranes)
    reasons.append(dock_reason)
    if not dock:
        missing.append("dock")
    cranes = _pick_cranes(n_cranes, dock, st["cranes"])
    if len(cranes) < n_cranes:
        missing.append(f"cranes ({len(cranes)}/{n_cranes})")
    vehicles = _pick_vehicles(n_trucks, ship["containers"], st["vehicles"])
    if len(vehicles) < n_trucks:
        missing.append(f"vehicles ({len(vehicles)}/{n_trucks})")
    drivers = _pick_drivers(len(vehicles), st["drivers"])
    if len(drivers) < len(vehicles):
        vehicles = vehicles[:len(drivers)]
        missing.append(f"drivers ({len(drivers)}/{n_trucks})")
    wh = _pick_warehouse(ship["containers"], st["warehouses"])
    if not wh:
        missing.append("warehouse capacity")

    if cranes:
        reasons.append("Cranes " + ", ".join(c["id"] for c in cranes) +
                       f" selected: health >= {MIN_HEALTH}, available, lowest workload (scores "
                       + ", ".join(str(c["_score"]) for c in cranes) + ")")
    risky = [(c["id"], crane_failure_risk(c)) for c in cranes if crane_failure_risk(c) is not None]
    if risky:
        reasons.append("Estimated failure risk from health and operating hours: "
                       + ", ".join(f"{i} {round(r * 100)}%" for i, r in risky)
                       + ("" if _trained.get("maintenance") else " [synthetic model]"))
    if vehicles:
        reasons.append("Vehicles selected by 0.30*Avail+0.25*Health+0.20*Fuel+0.15*Capacity+0.10*Distance; "
                       f"all have fuel >= {MIN_FUEL}% and health >= {MIN_HEALTH} (scores "
                       + ", ".join(str(v["_score"]) for v in vehicles) + ")")
    if drivers:
        reasons.append(f"Drivers selected: available, not on a trip, duty hours < {MAX_DUTY_HOURS}, lowest hours first")
    if wh:
        reasons.append(f"Warehouse {wh['id']} has enough free space and stays under 90% after unloading")

    minutes = estimate_minutes(ship, cranes, vehicles) if cranes and vehicles else None
    scores = [dock_score] if dock else []
    scores += [c["_score"] for c in cranes] + [v["_score"] for v in vehicles] + [d["_score"] for d in drivers]
    if not missing:
        status = "success"
    elif dock and wh and cranes and vehicles and drivers:
        status = "degraded"      # enough to start work, but below the ideal resource count
    else:
        status = "partial" if dock else "failed"
    if missing:
        reasons.append("Shortfall: " + "; ".join(missing))
    if status == "degraded":
        reasons.append("Plan is degraded: fewer resources than ideal, so completion takes longer")
        fill = (len(cranes) / n_cranes + len(vehicles) / n_trucks) / 2
        scores = [x * (0.5 + 0.5 * min(fill, 1)) for x in scores]

    return {
        "status": status,
        "ship_id": ship["ship_id"],
        "recommended_dock": dock["id"] if dock else None,
        "recommended_cranes": [c["id"] for c in cranes],
        "recommended_vehicles": [v["id"] for v in vehicles],
        "recommended_drivers": [d["id"] for d in drivers],
        "recommended_warehouse": wh["id"] if wh else None,
        "estimated_completion_minutes": minutes,
        "allocation_score": round(sum(scores) / len(scores)) if scores else 0,
        "reasons": reasons,
        "method": "weighted scoring with mandatory-constraint filtering (greedy, NOT proven optimal)",
    }


def _reserve(state, alloc):
    """Mark resources of an allocation as used in the given (scenario) state."""
    for key, ids in (("docks", [alloc["recommended_dock"]]), ("cranes", alloc["recommended_cranes"]),
                     ("vehicles", alloc["recommended_vehicles"])):
        for r in state[key]:
            if r["id"] in ids:
                r["available"] = False
    for d in state["drivers"]:
        if d["id"] in alloc["recommended_drivers"]:
            d["available"] = False
    wh = next((w for w in state["warehouses"] if w["id"] == alloc["recommended_warehouse"]), None)
    if wh:
        wh["occupied"] += alloc["_containers"]


def allocate_many(ships, state, method="greedy"):
    """method='greedy': sequential allocation by priority (higher first).
    method='cpsat': joint OR-Tools CP-SAT model (falls back to greedy if ortools is missing).
    Ships that cannot be served wait until the earliest running job finishes."""
    if method == "cpsat":
        try:
            import optimizer
            return optimizer.solve_cpsat(ships, state)
        except (ImportError, OSError):
            res = allocate_many(ships, state, "greedy")
            for r in res:
                r["method"] += " (ortools not installed: CP-SAT unavailable, greedy used)"
            return res
    st = copy.deepcopy(state)
    results = []
    for ship in sorted(ships, key=lambda s: -s.get("priority", 1)):
        a = allocate(ship, st)
        a["_containers"] = ship["containers"]
        if a["status"] in SERVED:
            a["waiting_minutes"] = 0
            _reserve(st, a)
        else:
            running = [r["estimated_completion_minutes"] for r in results
                       if r["status"] in SERVED and r["estimated_completion_minutes"]]
            a["waiting_minutes"] = min(running) if running else None
            a["reasons"].append("Ship must wait for resources to be released" if running
                                else "No feasible allocation")
        results.append(a)
    return results


# ---------------------------------------------------------------- KPIs / simulation
def kpis(results, state):
    ok = [r for r in results if r["status"] in SERVED]
    def used(key, field):
        return len({i for r in ok for i in r[field]})
    docks_used = len({r["recommended_dock"] for r in ok})
    util = lambda u, total: round(100 * u / total, 1) if total else 0.0
    turnaround = [(r["waiting_minutes"] or 0) + (r["estimated_completion_minutes"] or 0)
                  for r in results if r["estimated_completion_minutes"] is not None]
    waits = [r["waiting_minutes"] or 0 for r in results if r["waiting_minutes"] is not None]
    cost = fuel = 0.0
    for r in results:
        h = (r["estimated_completion_minutes"] or 0) / 60
        cost += h * (len(r["recommended_cranes"]) * CRANE_COST_PER_HOUR
                     + len(r["recommended_vehicles"]) * TRUCK_COST_PER_HOUR)
        cost += (r["waiting_minutes"] or 0) / 60 * WAIT_COST_PER_HOUR
        fuel += h * len(r["recommended_vehicles"]) * TRUCK_FUEL_L_PER_HOUR
    # container-weighted waiting time
    cw = [(r.get("_containers", 0), r["waiting_minutes"] or 0) for r in results if r["waiting_minutes"] is not None]
    tot_c = sum(c for c, _ in cw)
    avg_container_wait = round(sum(c * w for c, w in cw) / tot_c, 1) if tot_c else None
    # idle equipment: cranes + vehicles that are available but unused, for the whole makespan
    makespan = max([r["estimated_completion_minutes"] for r in ok if r["estimated_completion_minutes"]] + [0])
    used_c = {i for r in ok for i in r["recommended_cranes"]}
    used_v = {i for r in ok for i in r["recommended_vehicles"]}
    idle_units = (sum(1 for c in state["cranes"] if c["available"] and c["id"] not in used_c)
                  + sum(1 for v in state["vehicles"] if v["available"] and v["id"] not in used_v))
    return {
        "avg_waiting_minutes": round(sum(waits) / len(waits), 1) if waits else 0,
        "avg_container_waiting_minutes": avg_container_wait,
        "avg_turnaround_minutes": round(sum(turnaround) / len(turnaround), 1) if turnaround else None,
        "ships_served_immediately": sum(1 for r in ok if not r["waiting_minutes"]),
        "ships_total": len(results),
        "utilization_pct": {
            "docks": util(docks_used, len(state["docks"])),
            "cranes": util(used("cranes", "recommended_cranes"), len(state["cranes"])),
            "vehicles": util(used("vehicles", "recommended_vehicles"), len(state["vehicles"])),
            "drivers": util(used("drivers", "recommended_drivers"), len(state["drivers"])),
        },
        "idle_equipment_minutes": round(idle_units * makespan),
        "fuel_consumption_litres": round(fuel, 1),
        "estimated_co2_kg": round(fuel * CO2_KG_PER_LITRE, 1),
        "estimated_cost": round(cost),
    }


def apply_scenario(state, ships, scenario):
    """Return (scenario_state, scenario_ships). Never touches the originals."""
    st, sh = copy.deepcopy(state), copy.deepcopy(ships)
    t, p = scenario["type"], scenario.get("params", {}) or {}
    if t == "crane_breakdown":
        for c in st["cranes"]:
            if c["id"] == p.get("crane_id"):
                c["available"] = False
    elif t == "dock_closure":
        for d in st["docks"]:
            if d["id"] == p.get("dock_id"):
                d["available"] = False
    elif t == "multiple_ships":
        sh += p.get("extra_ships", [])
    elif t == "reduced_vehicles":
        pct = p.get("percent", 30)
        avail = [v for v in st["vehicles"] if v["available"]]
        for v in avail[:round(len(avail) * pct / 100)]:
            v["available"] = False
    elif t == "low_fuel":
        for v in st["vehicles"]:
            v["fuel"] = round(v["fuel"] * p.get("fuel_factor", 0.3))
    elif t == "warehouse_90":
        for w in st["warehouses"]:
            w["occupied"] = round(w["capacity"] * 0.9)
    elif t == "increased_demand":
        for s in sh:
            f = 1 + p.get("percent", 50) / 100
            s["containers"] = round(s["containers"] * f)
            for k in ("cranes_needed", "trucks_needed"):     # explicit needs scale with demand
                if s.get(k):
                    s[k] = math.ceil(s[k] * f)
    else:
        raise ValueError(f"Unknown scenario type: {t}")
    return st, sh


SCENARIOS = ["crane_breakdown", "dock_closure", "multiple_ships", "reduced_vehicles",
             "low_fuel", "warehouse_90", "increased_demand"]


def simulate(state, ships, scenario, method="greedy"):
    before = allocate_many(ships, state, method)
    st2, ships2 = apply_scenario(state, ships, scenario)
    after = allocate_many(ships2, st2, method)
    kb, ka = kpis(before, state), kpis(after, st2)
    for r in before + after:
        r.pop("_containers", None)
    def turn(rs):
        return {r["ship_id"]: (r["waiting_minutes"] or 0) + r["estimated_completion_minutes"]
                for r in rs if r["estimated_completion_minutes"] is not None}
    tb, ta = turn(before), turn(after)
    common = [k for k in tb if k in ta]          # compare only ships present in both runs
    delay = round(sum(ta[k] - tb[k] for k in common) / len(common), 1) if common else None
    return {
        "status": "success",
        "scenario": scenario,
        "method": method,
        "note": "Simulated on a copy of the state; no real data was modified.",
        "original_allocation": before,
        "new_allocation": after,
        "kpis_before": kb,
        "kpis_after": ka,
        "delay_difference_minutes": delay,
        "cost_difference": ka["estimated_cost"] - kb["estimated_cost"],
    }


# ---------------------------------------------------------------- ML (synthetic data)
# Delay and maintenance use small regularised linear / logistic models: the synthetic data has smooth,
# monotonic relationships, and (unlike random forests) such models extrapolate sensibly, give calibrated
# probabilities, and do not memorise noise. Replace the generators below with real history when available.
SYNTHETIC_NOTE = ("Model trained on SYNTHETIC data for demonstration only; "
                  "outputs do not represent real-world accuracy.")
DELAY_HIGH_MIN = 45            # a delay above this many minutes counts as "delayed" for the probability
_models = {}

# Valid input ranges, shared with the API schemas in main.py
DELAY_LIMITS = {"eta_hour": (0, 23), "historical_delay_avg": (0, 240), "weather_score": (0, 10),
                "traffic_score": (0, 10), "priority": (1, 3), "day_of_week": (0, 6)}
MAINT_LIMITS = {"age_years": (0, 50), "operating_hours": (0, 100000), "temperature_c": (-20, 150),
                "vibration": (0, 10), "days_since_maintenance": (0, 3650), "health_score": (0, 100)}


def _check(d, limits):
    for key, (lo, hi) in limits.items():
        if key not in d or d[key] is None:
            raise ValueError(f"{key} is required")
        if not lo <= d[key] <= hi:
            raise ValueError(f"{key} must be between {lo} and {hi}")


def _maintenance_logit(X):
    """Assumed wear model: age, hours, heat, vibration and time since service raise risk; health lowers it."""
    z = (0.1 * X[:, 0] + X[:, 1] / 15000 + 0.04 * (X[:, 2] - 70) + 0.35 * X[:, 3]
         + X[:, 4] / 200 - 0.04 * X[:, 5])
    return 0.9 * (z - 4.5)


def _train():
    rng = np.random.default_rng(42)
    n = 4000
    # --- ship delay: [eta_hour, hist_delay_avg, weather(0-10), traffic(0-10), priority(1-3), day_of_week]
    # eta_hour and day_of_week are not drivers in the assumed relationship, so they are left out of the model.
    X = np.column_stack([rng.uniform(0, 120, n), rng.uniform(0, 10, n), rng.uniform(0, 10, n), rng.integers(1, 4, n)])
    y = np.clip(0.4 * X[:, 0] + 6 * X[:, 1] + 5 * X[:, 2] - 5 * X[:, 3] + rng.normal(0, 8, n), 0, None)
    reg = make_pipeline(StandardScaler(), Ridge(1.0)).fit(X, y)
    resid = y - reg.predict(X)
    _models["delay_reg"] = reg
    _models["delay_sigma"] = float(np.std(resid))
    _models["delay_clf"] = make_pipeline(StandardScaler(), LogisticRegression(C=10, max_iter=1000)).fit(
        X, (y > DELAY_HIGH_MIN).astype(int))

    # --- maintenance: [age_years, op_hours, temp_c, vibration, days_since_maint, health]
    X = np.column_stack([rng.uniform(0, 20, n), rng.uniform(0, 30000, n), rng.uniform(30, 110, n),
                         rng.uniform(0, 10, n), rng.uniform(0, 365, n), rng.uniform(20, 100, n)])
    p = 1 / (1 + np.exp(-_maintenance_logit(X)))
    labels = (rng.uniform(size=n) < p).astype(int)           # probabilistic labels, not a hard cut-off
    _models["maint"] = make_pipeline(StandardScaler(), LogisticRegression(C=10, max_iter=1000)).fit(X, labels)
    # Reduced model for equipment where only operating hours and health are recorded (age, temperature,
    # vibration and service history unknown): trained on the same population with those columns hidden.
    _models["maint_basic"] = make_pipeline(StandardScaler(), LogisticRegression(C=10, max_iter=1000)).fit(X[:, [1, 5]], labels)


_train()


def synthetic_sample(kind, n=1000, seed=7):
    """Rows drawn from the built-in assumptions, in the column order train.py uses (raw inputs, target).
    train.py mixes them in as a prior that real records gradually outweigh."""
    rng = np.random.default_rng(seed)
    if kind == "delay":
        X = np.column_stack([rng.integers(0, 24, n), rng.uniform(0, 120, n), rng.uniform(0, 10, n),
                             rng.uniform(0, 10, n), rng.integers(1, 4, n), rng.integers(0, 7, n)]).astype(float)
        y = np.clip(0.4 * X[:, 1] + 6 * X[:, 2] + 5 * X[:, 3] - 5 * X[:, 4] + rng.normal(0, 8, n), 0, None)
        return X, y
    X = np.column_stack([rng.uniform(0, 20, n), rng.uniform(0, 30000, n), rng.uniform(30, 110, n),
                         rng.uniform(0, 10, n), rng.uniform(0, 365, n), rng.uniform(20, 100, n)])
    y = (rng.uniform(size=n) < 1 / (1 + np.exp(-_maintenance_logit(X)))).astype(float)
    return (X[:, [1, 5]], y) if kind == "maintenance_basic" else (X, y)


# ---------------------------------------------------------------- models trained on your own records (train.py)
MODEL_DIR = Path(__file__).with_name("models")
MODEL_FORMAT = 1
_trained = {}


def load_trained(model_dir=None):
    """Use models/<task>.joblib written by train.py when present; otherwise the synthetic models stay in use."""
    _trained.clear()
    folder = Path(model_dir) if model_dir else MODEL_DIR
    expected = {"delay": list(DELAY_LIMITS), "maintenance": list(MAINT_LIMITS)}
    for kind, features in expected.items():
        path = folder / f"{kind}.joblib"
        if not path.exists():
            continue
        try:
            bundle = joblib.load(path)
        except Exception as e:                                   # a damaged file must not stop the service
            warnings.warn(f"Ignoring {path}: {e}")
            continue
        if bundle.get("format") != MODEL_FORMAT or bundle.get("features") != features:
            warnings.warn(f"Ignoring {path}: made by an incompatible train.py; retrain it")
            continue
        _trained[kind] = bundle


def model_info():
    """Which model answers each prediction, and how well it scored when it was trained."""
    info = {}
    for kind in ("delay", "maintenance"):
        b = _trained.get(kind)
        info[kind] = ({"source": "trained", "rows": b["rows"], "trained_at": b["trained_at"], "metrics": b["metrics"]}
                      if b else {"source": "synthetic", "note": SYNTHETIC_NOTE})
    return info


def _trained_note(b, score):
    return f"Model trained on {b['rows']} of your records ({b['trained_at']}); cross-validated {score}."


load_trained()


def _delay_features(d):
    return np.array([[d["historical_delay_avg"], d["weather_score"], d["traffic_score"], d["priority"]]])


def _risk_band(prob):
    return "low" if prob < 0.3 else "medium" if prob < 0.6 else "high"


def predict_delay(d):
    _check(d, DELAY_LIMITS)
    b = _trained.get("delay")
    if b:
        x = np.array([[d[f] for f in b["features"]]], float)
        minutes = max(0.0, float(b["reg"].predict(x)[0]))
        lo, hi = b["range_q"]
        if b["clf"] is not None:
            prob = float(b["clf"].predict_proba(x)[0][1])
        else:                                                    # share of past errors that would push it past the line
            prob = float(np.mean(minutes + b["residuals"] > DELAY_HIGH_MIN))
        m = b["metrics"]
        return {"status": "success", "model": "trained", "predicted_delay_minutes": round(minutes),
                "delay_range_minutes": [max(0, round(minutes + lo)), max(0, round(minutes + hi))],
                "delay_probability": round(prob, 2), "risk_category": _risk_band(prob),
                "note": _trained_note(b, f"error {m['mae']} min (always-median baseline {m['baseline_mae']} min)")
                        + f" The range covered {round(m['range_coverage'] * 100)}% of held-out delays."}
    x = _delay_features(d)
    minutes = max(0.0, float(_models["delay_reg"].predict(x)[0]))
    sigma = _models["delay_sigma"]
    prob = float(_models["delay_clf"].predict_proba(x)[0][1])
    return {"status": "success", "model": "synthetic", "predicted_delay_minutes": round(minutes),
            "delay_range_minutes": [max(0, round(minutes - 1.28 * sigma)), round(minutes + 1.28 * sigma)],
            "delay_probability": round(prob, 2), "risk_category": _risk_band(prob),
            "note": SYNTHETIC_NOTE + " The range is an 80% interval of the synthetic model's own error."}


def crane_failure_risk(c):
    """Failure risk from the two readings the port records (health, operating hours); None if hours are unknown."""
    hours = c.get("operating_hours")
    if hours is None:
        return None
    x = np.array([[min(max(float(hours), 0), 100000), min(max(float(c["health"]), 0), 100)]])
    b = _trained.get("maintenance")
    model = b["basic"] if b else _models["maint_basic"]
    return float(model.predict_proba(x)[0][1])


def predict_maintenance(d):
    _check(d, MAINT_LIMITS)
    x = np.array([[d["age_years"], d["operating_hours"], d["temperature_c"],
                   d["vibration"], d["days_since_maintenance"], d["health_score"]]])
    b = _trained.get("maintenance")
    risk = float((b["clf"] if b else _models["maint"]).predict_proba(x)[0][1])
    if risk >= 0.7:
        prio, rec = "high", "Inspect within 24 hours and avoid assigning to critical jobs"
    elif risk >= 0.4:
        prio, rec = "medium", "Schedule inspection within 7 days"
    else:
        prio, rec = "low", "Routine maintenance schedule is sufficient"
    if b:
        m = b["metrics"]
        note = _trained_note(b, f"Brier score {m['candidates'][m['chosen']]['brier']} (base-rate baseline {m['baseline_brier']})")
    else:
        note = SYNTHETIC_NOTE
    return {"status": "success", "model": "trained" if b else "synthetic", "equipment_id": d.get("equipment_id"),
            "failure_risk": round(risk, 2), "maintenance_priority": prio, "inspection_recommendation": rec, "note": note}


# ---------------------------------------------------------------- demand forecast
FORECAST_MIN_DAYS = 14
TREND_WINDOW = 28              # days used to fit the trend
TREND_DAMPING = 0.9            # a trend fades out instead of running away over the horizon
RANGE_Z = 1.75               # width of the ~80% range in fitted-error units (in-sample error is optimistic)
SPIKE_Z = 3.0                 # days further than this many robust spreads from the fit are ignored
SHRINK = 2.0                   # weekday factors are pulled toward 1 when few samples exist


def _forecast_series(days_idx, vals, weekdays, future_idx, future_weekdays):
    """Weekday profile x (linear level, damped trend), ignoring spike days. Returns (forecast, sigma)."""
    v = np.asarray(vals, float)
    idx = np.asarray(days_idx, float)
    wd = np.asarray(weekdays)
    gm = v.mean()
    if gm <= 0:
        return [0.0] * len(future_idx), 0.0

    def factors(keep):
        out = {}
        for w in range(7):
            sel = v[(wd == w) & keep]
            out[w] = (sel.sum() + SHRINK * gm) / (len(sel) + SHRINK) / gm if len(sel) else 1.0
        norm = float(np.mean(list(out.values())))
        return {w: f / norm for w, f in out.items()}

    recent = idx >= idx[-1] - (TREND_WINDOW - 1)
    keep = np.ones(len(v), bool)
    factor = factors(keep)
    for _ in range(2):                       # fit, drop days far from the fit (spikes, outages), refit
        f_hist = np.array([factor[w] for w in wd])
        deseason = v / f_hist
        use = recent & keep
        slope, intercept = np.polyfit(idx[use], deseason[use], 1) if use.sum() >= 7 else (0.0, deseason[keep].mean())
        resid = deseason - (intercept + slope * idx)
        spread = 1.4826 * float(np.median(abs(resid[recent] - np.median(resid[recent]))))
        keep = abs(resid) <= SPIKE_Z * max(spread, 1e-6)
        if keep.sum() < 10:
            keep = np.ones(len(v), bool)
        factor = factors(keep)
    f_hist = np.array([factor[w] for w in wd])
    deseason = v / f_hist
    last_week = (idx >= idx[-1] - 6) & keep
    level = float(deseason[last_week].mean()) if last_week.any() else float(deseason[-7:].mean())
    out = []
    for fi, fw in zip(future_idx, future_weekdays):
        h = int(fi - idx[-1])
        trend = slope * sum(TREND_DAMPING ** k for k in range(1, h + 1))
        out.append(max(0.0, (level + trend) * factor[fw]))
    fitted = (intercept + slope * idx) * f_hist
    use = recent & keep
    sigma = float(np.std((v - fitted)[use])) if use.sum() >= 7 else float(np.std((v - fitted)[keep]))
    return out, sigma


def forecast_demand(history, days=7):
    """history: list of {date:'YYYY-MM-DD', ships:int, containers:int}. Needs >= 14 distinct days."""
    rows = sorted(history, key=lambda r: r["date"])
    dates = [date.fromisoformat(r["date"]) for r in rows]
    if len(set(dates)) != len(dates):
        raise ValueError("History contains the same date more than once")
    if len(rows) < FORECAST_MIN_DAYS:
        raise ValueError(f"Provide at least {FORECAST_MIN_DAYS} days of history")
    if any(r["ships"] < 0 or r["containers"] < 0 for r in rows):
        raise ValueError("ships and containers cannot be negative")
    base = dates[0]
    idx = [(d - base).days for d in dates]
    weekdays = [d.weekday() for d in dates]
    future = [dates[-1] + timedelta(days=i) for i in range(1, days + 1)]
    f_idx = [(d - base).days for d in future]
    f_wd = [d.weekday() for d in future]
    ships, s_sig = _forecast_series(idx, [r["ships"] for r in rows], weekdays, f_idx, f_wd)
    conts, c_sig = _forecast_series(idx, [r["containers"] for r in rows], weekdays, f_idx, f_wd)
    forecast = []
    for d, s, c in zip(future, ships, conts):
        forecast.append({
            "date": d.isoformat(), "expected_ships": round(s, 1), "expected_containers": round(c),
            "ships_range": [max(0, round(s - RANGE_Z * s_sig, 1)), round(s + RANGE_Z * s_sig, 1)],
            "containers_range": [max(0, round(c - RANGE_Z * c_sig)), round(c + RANGE_Z * c_sig)],
            # simple heuristics (not learned): 1 crane per ~60 containers/day-shift, 1 truck per 24
            "est_cranes_needed": max(1, math.ceil(c / 60)), "est_trucks_needed": max(1, math.ceil(c / 24)),
        })
    return {"status": "success", "forecast": forecast,
            "note": "Weekday profile with a damped linear trend, fitted to the history you provided. Ranges are approx. 80% "
                    "intervals, calibrated by backtest on simulated series. Resource needs are simple heuristics."}
