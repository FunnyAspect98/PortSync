"""Translates between the Node backend's contract (docs/integration.md) and the engine's own shapes.

The backend sends camelCase records exactly as its database views produce them and expects camelCase
answers. engine.py works with snake_case dictionaries, so this module is the only place that knows both.

Assumptions (the backend data does not carry these values):
  * vehicle capacity is in tonnes; one container trip is estimated as 20 t per container
  * the backend's `cargo` is a container (TEU) count
"""
import math
from typing import Any, Dict, List

import engine

PRIORITY = {"high": 3, "medium": 2, "low": 1}
TONNES_PER_CONTAINER = 20

# Backend scenario ids (frontend uses hyphens) -> engine scenario types
SCENARIO_ALIASES = {s.replace("_", "-"): s for s in engine.SCENARIOS}


def _num(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def to_engine_ship(ship: Dict[str, Any]) -> Dict[str, Any]:
    cargo = int(_num(ship.get("cargo"), 0))
    if cargo <= 0:
        raise ValueError(f"Ship {ship.get('id')} has no valid cargo quantity: {ship.get('cargo')!r}")
    return {
        "ship_id": str(ship.get("id")),
        "containers": cargo,
        "length": _num(ship.get("length"), 200),
        "draft": _num(ship.get("draft"), 10),
        "priority": PRIORITY.get(str(ship.get("priority", "")).lower(), 2),
    }


def _docks(rows: List[Dict[str, Any]]):
    return [{"id": d["id"], "max_length": _num(d.get("maxShipLength", d.get("length"))),
             "max_draft": _num(d.get("draft")), "available": d.get("status", "available") == "available",
             "maintenance": d.get("status") == "maintenance"} for d in rows]


def _cranes(rows, available_only: bool):
    return [{"id": c["id"], "capacity_tons": _num(c.get("capacity"), 50), "health": _num(c.get("health"), 100),
             "available": True if available_only else c.get("status") == "available",
             "workload": 0, "compatible_docks": [],
             "operating_hours": _num(c["operatingHours"]) if c.get("operatingHours") is not None else None} for c in rows]


def _vehicles(rows, available_only: bool):
    return [{"id": v["id"], "capacity": max(1, round(_num(v.get("capacity"), 40) / TONNES_PER_CONTAINER)),
             "fuel": _num(v.get("fuel"), 100), "health": _num(v.get("health"), 100),
             "available": True if available_only else v.get("status") == "available",
             "distance_km": 1} for v in rows]


def _drivers(rows, available_only: bool):
    return [{"id": d["id"], "available": True if available_only else bool(d.get("availability", True)) and d.get("status") == "available",
             "duty_hours": _num(d.get("dutyHours")),
             "on_trip": False if available_only else d.get("status") == "busy"} for d in rows]


def _warehouses(rows):
    return [{"id": w["id"], "capacity": int(_num(w.get("capacity"))),
             "occupied": int(_num(w.get("used")) + _num(w.get("reserved")))} for w in rows]


def candidates_to_state(candidates: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Any]:
    """Candidates are already filtered by the backend, so every one is marked available."""
    return {"docks": _docks(candidates["docks"]), "cranes": _cranes(candidates["cranes"], True),
            "vehicles": _vehicles(candidates["vehicles"], True), "drivers": _drivers(candidates["drivers"], True),
            "warehouses": _warehouses(candidates["warehouses"])}


def snapshot_to_state(snapshot: Dict[str, Any]) -> Dict[str, Any]:
    """The live port snapshot from GET /simulation/state, with real availability flags."""
    return {"docks": _docks(snapshot.get("docks", [])), "cranes": _cranes(snapshot.get("cranes", []), False),
            "vehicles": _vehicles(snapshot.get("vehicles", []), False),
            "drivers": _drivers(snapshot.get("drivers", []), False),
            "warehouses": _warehouses(snapshot.get("warehouses", []))}


class NoFeasiblePlan(Exception):
    def __init__(self, reasons: List[str]):
        super().__init__("; ".join(reasons))
        self.reasons = reasons


def optimize(body: Dict[str, Any]) -> Dict[str, Any]:
    ship = to_engine_ship(body["ship"])
    state = candidates_to_state(body["candidates"])
    result = engine.allocate(ship, state)
    # The backend needs a complete, bookable plan: a dock, cranes and one driver per vehicle.
    if result["status"] not in engine.SERVED:
        raise NoFeasiblePlan(result["reasons"])
    minutes = result["estimated_completion_minutes"]
    fits = [d["id"] for d in state["docks"] if d["id"] != result["recommended_dock"]
            and d["max_length"] >= ship["length"] and d["max_draft"] >= ship["draft"]]
    reasons = list(result["reasons"])
    if result["status"] == "degraded":
        reasons.append("Fewer cranes or vehicles than ideal were available, so completion takes longer")
    return {
        "dockId": result["recommended_dock"],
        "craneIds": result["recommended_cranes"],
        "vehicleIds": result["recommended_vehicles"],
        "driverIds": result["recommended_drivers"],
        "warehouseId": result["recommended_warehouse"],
        "score": result["allocation_score"],
        "estimatedHours": max(round(minutes / 60, 2), 0.1),
        "reasons": reasons,
        "alternatives": fits,
    }


def simulate(body: Dict[str, Any]) -> Dict[str, Any]:
    """What-if on a copy of the live snapshot. Focuses on the vessels still waiting for a berth."""
    snapshot = body.get("state") or {}
    state = snapshot_to_state(snapshot)
    ships = [s for s in snapshot.get("ships", []) if s.get("status") == "approaching" and not s.get("dock")][:3]
    if not ships:
        raise ValueError("No approaching ship without a berth is available to simulate")
    eng_ships = [to_engine_ship(s) for s in ships]

    name = str(body.get("scenario", "")).strip().lower().replace(" ", "-")
    kind = SCENARIO_ALIASES.get(name, name.replace("-", "_"))
    params = dict(body.get("parameters") or {})
    baseline = engine.allocate(eng_ships[0], state)
    if kind == "crane_breakdown":
        params.setdefault("crane_id", params.pop("resourceId", None) or (baseline["recommended_cranes"] or [None])[0])
    elif kind == "dock_closure":
        params.setdefault("dock_id", params.pop("resourceId", None) or baseline["recommended_dock"])
    elif kind == "multiple_ships":
        params.setdefault("extra_ships", [
            {"ship_id": "SIM-1", "containers": 300, "length": 260, "draft": 12, "priority": 2},
            {"ship_id": "SIM-2", "containers": 200, "length": 230, "draft": 11, "priority": 1}])
    if kind == "crane_breakdown" and not params.get("crane_id"):
        raise ValueError("No crane is part of the baseline plan, so a crane breakdown cannot be simulated")
    if kind == "dock_closure" and not params.get("dock_id"):
        raise ValueError("No dock is part of the baseline plan, so a dock closure cannot be simulated")
    scenario = {"type": kind, "params": params}
    result = engine.simulate(state, eng_ships, scenario, "greedy")
    result["note"] += " Estimates use assumed rates and synthetic-data models; they are not measured results."
    return result
