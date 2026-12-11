"""Tests for the backend-contract adapter (docs/integration.md). Run: python test_adapter.py"""
from fastapi.testclient import TestClient

import main

client = TestClient(main.app)

BACKEND_REQUEST = {
    "ship": {"id": "SHIP-001", "cargo": 55, "priority": "high", "length": 300, "draft": 12.5, "etaAt": "2026-12-05T06:00:00.000Z"},
    "candidates": {
        "docks": [{"id": "D-02", "maxShipLength": 350, "length": 350, "draft": 15, "capacity": 1600, "location": "Central quay", "status": "available"},
                  {"id": "D-04", "maxShipLength": 320, "length": 320, "draft": 14, "capacity": 1200, "location": "North quay", "status": "available"}],
        "cranes": [{"id": "CR-10", "health": 88, "capacity": 65, "type": "STS"}, {"id": "CR-11", "health": 92, "capacity": 65, "type": "STS"}],
        "vehicles": [{"id": f"TR-{i}", "capacity": 40, "fuel": 90 - i, "health": 84} for i in range(10, 14)],
        "drivers": [{"id": f"DR-{i}", "dutyHours": 3.6 + i / 10, "qualification": "Heavy vehicle"} for i in range(20, 24)],
        "warehouses": [{"id": "W-05", "capacity": 3000, "used": 800, "reserved": 40, "available": 2160}],
    },
    "constraints": {"minCraneHealth": 70}, "window": {"start": "2026-12-05T06:00:00.000Z"}, "replacing": None,
}


def test_backend_optimize_contract():
    r = client.post("/optimize/resources", json=BACKEND_REQUEST)
    assert r.status_code == 200, r.text
    b = r.json()
    for key in ("dockId", "craneIds", "vehicleIds", "driverIds", "estimatedHours", "reasons"):
        assert key in b, key
    assert b["dockId"] in ("D-02", "D-04")
    assert len(b["driverIds"]) == len(b["vehicleIds"]) >= 1
    assert b["estimatedHours"] > 0
    assert 0 <= b["score"] <= 100


def test_no_feasible_plan_is_a_clean_error():
    body = {**BACKEND_REQUEST, "candidates": {**BACKEND_REQUEST["candidates"], "cranes": []}}
    r = client.post("/optimize/resources", json=body)
    assert r.status_code == 422, r.text


def test_native_contract_still_works():
    sample = client.get("/sample").json()
    r = client.post("/optimize/resources", json=sample["optimize_request"])
    assert r.status_code == 200 and r.json()["status"] in ("success", "degraded")


def test_backend_simulation_contract():
    c = BACKEND_REQUEST["candidates"]
    state = {"ships": [{**BACKEND_REQUEST["ship"], "status": "approaching", "dock": None}],
             "docks": c["docks"], "cranes": [{**x, "status": "available"} for x in c["cranes"]],
             "vehicles": [{**x, "status": "available"} for x in c["vehicles"]],
             "drivers": [{**x, "status": "available", "availability": True} for x in c["drivers"]],
             "warehouses": c["warehouses"]}
    r = client.post("/simulate/scenario", json={"scenario": "crane-breakdown", "parameters": {}, "state": state})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["kpis_before"] and b["kpis_after"] and "delay_difference_minutes" in b


def test_invalid_cargo_is_rejected():
    for cargo in ("abc", 0, None):
        r = client.post("/optimize/resources", json={**BACKEND_REQUEST, "ship": {**BACKEND_REQUEST["ship"], "cargo": cargo}})
        assert r.status_code == 400, (cargo, r.status_code)


def test_simulation_without_target_resource_is_rejected():
    state = {"ships": [{**BACKEND_REQUEST["ship"], "status": "approaching", "dock": None}], "docks": BACKEND_REQUEST["candidates"]["docks"],
             "cranes": [], "vehicles": [], "drivers": [], "warehouses": BACKEND_REQUEST["candidates"]["warehouses"]}
    r = client.post("/simulate/scenario", json={"scenario": "crane-breakdown", "state": state})
    assert r.status_code == 400, r.text


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok ", name)
