"""OR-Tools CP-SAT joint allocation for several ships at once.

Model scope (single time window, NOT a time-slotted schedule):
  - each ship gets exactly 1 dock, its required cranes/trucks/drivers and 1 warehouse, or nothing
  - every dock/crane/truck/driver serves at most one ship
  - crane must be compatible with the ship's dock (if the crane lists compatible docks)
  - warehouse stays at or below 90% occupancy
  - mandatory filters (health, fuel, duty hours, ship fits dock) are applied before modelling
Objective: serve as many ships as possible (higher priority weighs more), then maximize the
sum of resource scores. The result is "OPTIMAL" only for THIS objective and THESE constraints.
"""
import copy

from ortools.sat.python import cp_model

import engine

PRIORITY_WEIGHT = {1: 1, 2: 2, 3: 4}
SERVE_BONUS = 1_000_000


def solve_cpsat(ships, state, time_limit_s=5.0):
    st = copy.deepcopy(state)
    docks = [d for d in st["docks"] if d["available"] and not d["maintenance"]]
    cranes = [c for c in st["cranes"] if c["available"] and c["health"] >= engine.MIN_HEALTH]
    vehicles = [v for v in st["vehicles"] if v["available"] and v["fuel"] >= engine.MIN_FUEL
                and v["health"] >= engine.MIN_HEALTH]
    drivers = [d for d in st["drivers"] if d["available"] and not d["on_trip"]
               and d["duty_hours"] < engine.MAX_DUTY_HOURS]
    whs = st["warehouses"]

    m = cp_model.CpModel()
    S = range(len(ships))
    needs = [engine._needs(s) for s in ships]

    x, y, z, u, a = {}, {}, {}, {}, {}
    obj = []
    served = [m.NewBoolVar(f"served_{i}") for i in S]

    # ---- docks
    dock_score = {}
    for i in S:
        for d in docks:
            if d["max_length"] >= ships[i]["length"] and d["max_draft"] >= ships[i]["draft"]:
                x[i, d["id"]] = m.NewBoolVar(f"x_{i}_{d['id']}")
                slack = (d["max_length"] - ships[i]["length"]) / d["max_length"]
                dock_score[i, d["id"]] = round(100 - 100 * slack)
                obj.append(dock_score[i, d["id"]] * x[i, d["id"]])
        m.Add(sum(x[i, d["id"]] for d in docks if (i, d["id"]) in x) == served[i])
    for d in docks:
        m.Add(sum(x[i, d["id"]] for i in S if (i, d["id"]) in x) <= 1)

    # ---- cranes (all-or-nothing count, dock compatibility)
    for i in S:
        for c in cranes:
            y[i, c["id"]] = m.NewBoolVar(f"y_{i}_{c['id']}")
            obj.append(round(engine.crane_score(c)) * y[i, c["id"]])
            if c.get("compatible_docks"):
                m.Add(y[i, c["id"]] <= sum(x[i, d] for d in c["compatible_docks"] if (i, d) in x))
        m.Add(sum(y[i, c["id"]] for c in cranes) == needs[i][0] * served[i])
    for c in cranes:
        m.Add(sum(y[i, c["id"]] for i in S) <= 1)

    # ---- vehicles (score depends on the ship, so score per ship)
    for i in S:
        scored = engine._pick_vehicles(len(vehicles), ships[i]["containers"], copy.deepcopy(vehicles))
        sc = {v["id"]: v["_score"] for v in scored}
        for v in vehicles:
            z[i, v["id"]] = m.NewBoolVar(f"z_{i}_{v['id']}")
            obj.append(round(sc[v["id"]]) * z[i, v["id"]])
        m.Add(sum(z[i, v["id"]] for v in vehicles) == needs[i][1] * served[i])
    for v in vehicles:
        m.Add(sum(z[i, v["id"]] for i in S) <= 1)

    # ---- drivers (one per truck)
    for i in S:
        for r in drivers:
            u[i, r["id"]] = m.NewBoolVar(f"u_{i}_{r['id']}")
            obj.append(round(100 * (1 - r["duty_hours"] / engine.MAX_DUTY_HOURS)) * u[i, r["id"]])
        m.Add(sum(u[i, r["id"]] for r in drivers) == needs[i][1] * served[i])
    for r in drivers:
        m.Add(sum(u[i, r["id"]] for i in S) <= 1)

    # ---- warehouses
    for i in S:
        for w in whs:
            a[i, w["id"]] = m.NewBoolVar(f"a_{i}_{w['id']}")
        m.Add(sum(a[i, w["id"]] for w in whs) == served[i])
    for w in whs:
        limit = max(0, int(0.9 * w["capacity"]) - w["occupied"])
        m.Add(sum(ships[i]["containers"] * a[i, w["id"]] for i in S) <= limit)

    # ---- objective: serve ships first (priority weighted), then resource quality
    for i in S:
        obj.append(SERVE_BONUS * PRIORITY_WEIGHT.get(ships[i].get("priority", 1), 1) * served[i])
    m.Maximize(sum(obj))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_s
    solver.parameters.num_workers = 4
    status = solver.Solve(m)
    status_name = solver.StatusName(status)

    results = []
    for i in sorted(S, key=lambda k: -ships[k].get("priority", 1)):
        ship = ships[i]
        feasible = status in (cp_model.OPTIMAL, cp_model.FEASIBLE) and solver.Value(served[i])
        if not feasible:
            results.append({
                "status": "failed", "ship_id": ship["ship_id"], "recommended_dock": None,
                "recommended_cranes": [], "recommended_vehicles": [], "recommended_drivers": [],
                "recommended_warehouse": None, "estimated_completion_minutes": None,
                "allocation_score": 0, "waiting_minutes": None, "_containers": ship["containers"],
                "reasons": ["Could not be served together with the other ships under the constraints "
                            "(not enough compatible docks/cranes/trucks/drivers/warehouse space)"],
                "method": f"CP-SAT ({status_name})",
            })
            continue
        dock = next(d for d in docks if (i, d["id"]) in x and solver.Value(x[i, d["id"]]))
        cr = [c for c in cranes if solver.Value(y[i, c["id"]])]
        ve = [v for v in vehicles if solver.Value(z[i, v["id"]])]
        dr = [r for r in drivers if solver.Value(u[i, r["id"]])]
        wh = next(w for w in whs if solver.Value(a[i, w["id"]]))
        ve_scored = {v["id"]: v["_score"] for v in
                     engine._pick_vehicles(len(vehicles), ship["containers"], copy.deepcopy(vehicles))}
        scores = ([dock_score[i, dock["id"]]] + [engine.crane_score(c) for c in cr]
                  + [ve_scored[v["id"]] for v in ve]
                  + [100 * (1 - r["duty_hours"] / engine.MAX_DUTY_HOURS) for r in dr])
        results.append({
            "status": "success", "ship_id": ship["ship_id"], "recommended_dock": dock["id"],
            "recommended_cranes": [c["id"] for c in cr],
            "recommended_vehicles": [v["id"] for v in ve],
            "recommended_drivers": [r["id"] for r in dr],
            "recommended_warehouse": wh["id"],
            "estimated_completion_minutes": engine.estimate_minutes(ship, cr, ve),
            "allocation_score": round(sum(scores) / len(scores)),
            "waiting_minutes": 0, "_containers": ship["containers"],
            "reasons": [
                f"Dock {dock['id']} fits the ship and is free; no other ship uses it",
                "Cranes " + ", ".join(c["id"] for c in cr) + " are healthy, compatible with the dock and not used by any other ship",
                f"{len(ve)} vehicles chosen on health/fuel/capacity/distance score; none shared with another ship",
                f"{len(dr)} drivers chosen (available, under duty-hour limit, lowest hours preferred)",
                f"Warehouse {wh['id']} keeps occupancy at or below 90% after unloading",
                "Chosen jointly with the other ships, so resources are never double-booked",
            ],
            "method": f"CP-SAT ({status_name})" + ("" if status == cp_model.OPTIMAL else
                      " - time limit reached, solution is feasible but NOT proven optimal"),
        })

    done = [r["estimated_completion_minutes"] for r in results
            if r["status"] == "success" and r["estimated_completion_minutes"]]
    for r in results:
        if r["status"] == "failed":
            r["waiting_minutes"] = min(done) if done else None
    return results
