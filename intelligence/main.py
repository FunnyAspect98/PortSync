"""PortSync AI service (Role 3). Run:  uvicorn main:app --reload --port 8000
Docs (auto-generated): http://localhost:8000/docs
"""
from typing import Any, Dict, List, Literal, Optional

from fastapi import Body, FastAPI, HTTPException
from pydantic import BaseModel, Field

import adapter
import engine

app = FastAPI(title="PortSync AI Service", version="0.1.0")


# ---------------------------------------------------------------- schemas
class Ship(BaseModel):
    ship_id: str
    containers: int = Field(gt=0)
    length: float = 200
    draft: float = 10
    priority: int = Field(default=1, ge=1, le=3)          # 3 = highest
    cranes_needed: Optional[int] = None                   # auto-computed if omitted
    trucks_needed: Optional[int] = None


class Dock(BaseModel):
    id: str
    max_length: float
    max_draft: float
    available: bool = True
    maintenance: bool = False


class Crane(BaseModel):
    id: str
    capacity_tons: float = 50
    health: float = 100
    available: bool = True
    workload: float = 0                                    # 0-100
    operating_hours: Optional[float] = Field(default=None, ge=0)   # enables the failure-risk term in crane scoring
    compatible_docks: List[str] = []                       # empty = compatible with all


class Vehicle(BaseModel):
    id: str
    capacity: int = 2                                      # containers per trip
    fuel: float = 100                                      # %
    health: float = 100
    available: bool = True
    distance_km: float = 1


class Driver(BaseModel):
    id: str
    available: bool = True
    duty_hours: float = 0
    on_trip: bool = False


class Warehouse(BaseModel):
    id: str
    capacity: int
    occupied: int = 0


class PortState(BaseModel):
    docks: List[Dock]
    cranes: List[Crane]
    vehicles: List[Vehicle]
    drivers: List[Driver]
    warehouses: List[Warehouse]


class OptimizeRequest(BaseModel):
    ship: Ship
    state: PortState


class BatchOptimizeRequest(BaseModel):
    ships: List[Ship]
    state: PortState
    method: Literal["greedy", "cpsat"] = "cpsat"           # cpsat needs `pip install ortools`


class ScenarioSpec(BaseModel):
    type: Literal["crane_breakdown", "dock_closure", "multiple_ships", "reduced_vehicles",
                  "low_fuel", "warehouse_90", "increased_demand"]
    # crane_breakdown: {"crane_id": "C02"} | dock_closure: {"dock_id": "D03"}
    # multiple_ships: {"extra_ships": [Ship, ...]} | reduced_vehicles: {"percent": 30}
    # low_fuel: {"fuel_factor": 0.3} | increased_demand: {"percent": 50}
    params: Dict[str, Any] = {}


class SimulateRequest(BaseModel):
    ships: List[Ship]
    state: PortState
    scenario: ScenarioSpec
    method: Literal["greedy", "cpsat"] = "greedy"


class DelayRequest(BaseModel):
    ship_id: Optional[str] = None
    eta_hour: int = Field(ge=0, le=23)
    historical_delay_avg: float = Field(default=0, ge=0, le=240)   # minutes
    weather_score: float = Field(default=0, ge=0, le=10)   # 0 calm .. 10 storm
    traffic_score: float = Field(default=0, ge=0, le=10)
    priority: int = Field(default=1, ge=1, le=3)
    day_of_week: int = Field(default=0, ge=0, le=6)


class MaintenanceRequest(BaseModel):
    equipment_id: Optional[str] = None
    age_years: float = Field(ge=0, le=50)
    operating_hours: float = Field(ge=0, le=100000)
    temperature_c: float = Field(ge=-20, le=150)
    vibration: float = Field(ge=0, le=10)                  # 0 smooth .. 10 severe
    days_since_maintenance: float = Field(ge=0, le=3650)
    health_score: float = Field(ge=0, le=100)


class DayRecord(BaseModel):
    date: str                                              # YYYY-MM-DD
    ships: int = Field(ge=0)
    containers: int = Field(ge=0)


class ForecastRequest(BaseModel):
    history: List[DayRecord]                               # >= 14 days
    days_ahead: int = Field(default=7, ge=1, le=30)


# ---------------------------------------------------------------- endpoints
@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/models")
def models():
    """Which delay and maintenance models are in use: built-in synthetic, or trained on your records with train.py."""
    return engine.model_info()


@app.get("/sample")
def sample():
    """Ready-made request bodies for testing / for the integrating team."""
    state = engine.sample_state()
    ship = {"ship_id": "S001", "containers": 120, "length": 250, "draft": 12, "priority": 3}
    return {
        "optimize_request": {"ship": ship, "state": state},
        "simulate_request": {
            "ships": [ship], "state": state,
            "scenario": {"type": "crane_breakdown", "params": {"crane_id": "C04"}},
        },
        "scenario_types": engine.SCENARIOS,
    }


@app.post("/optimize/resources")
def optimize(body: Dict[str, Any] = Body(...)):
    """Accepts the Node backend's contract (`candidates`, camelCase) or the native `{ship, state}` shape."""
    if "candidates" in body:
        try:
            return adapter.optimize(body)
        except adapter.NoFeasiblePlan as e:
            raise HTTPException(422, {"message": "No complete feasible allocation", "reasons": e.reasons})
        except (KeyError, TypeError, ValueError) as e:
            raise HTTPException(400, f"Malformed request: {e}")
    try:
        req = OptimizeRequest.model_validate(body)
    except ValueError as e:
        raise HTTPException(422, str(e))
    return engine.allocate(req.ship.model_dump(), req.state.model_dump())


@app.post("/optimize/batch")
def optimize_batch(req: BatchOptimizeRequest):
    """Allocate several ships at once (joint CP-SAT, or greedy by priority)."""
    results = engine.allocate_many([s.model_dump() for s in req.ships], req.state.model_dump(), req.method)
    for r in results:
        r.pop("_containers", None)
    return {"status": "success", "allocations": results}


@app.post("/simulate/scenario")
def simulate(body: Dict[str, Any] = Body(...)):
    """Accepts the Node backend's contract (`scenario` string + live `state` snapshot) or the native shape."""
    try:
        if isinstance(body.get("scenario"), str):
            return adapter.simulate(body)
        req = SimulateRequest.model_validate(body)
        return engine.simulate(req.state.model_dump(), [s.model_dump() for s in req.ships],
                               req.scenario.model_dump(), req.method)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/predict/ship-delay")
def ship_delay(req: DelayRequest):
    return engine.predict_delay(req.model_dump())


@app.post("/predict/maintenance")
def maintenance(req: MaintenanceRequest):
    return engine.predict_maintenance(req.model_dump())


@app.post("/forecast/demand")
def demand(req: ForecastRequest):
    try:
        return engine.forecast_demand([r.model_dump() for r in req.history], req.days_ahead)
    except ValueError as e:
        raise HTTPException(400, str(e))
