"""Run:  python test_engine.py   (or pytest). CP-SAT test is skipped if ortools is missing."""
import copy
import engine

SHIP = {"ship_id": "S001", "containers": 120, "length": 250, "draft": 12, "priority": 3}


def test_allocation_respects_constraints():
    st = engine.sample_state()
    r = engine.allocate(SHIP, st)
    assert r["status"] == "success"
    assert len(r["recommended_cranes"]) == 2 and len(r["recommended_vehicles"]) == 5
    assert len(r["recommended_drivers"]) == 5 and r["reasons"]
    assert "C06" not in r["recommended_cranes"]            # health 35 < 40
    assert "T04" not in r["recommended_vehicles"]          # unavailable
    assert "DR03" not in r["recommended_drivers"]          # unavailable
    assert r["recommended_dock"] != "D01"                  # too short for the ship


def test_simulation_does_not_modify_state():
    st = engine.sample_state()
    before = copy.deepcopy(st)
    for t, p in [("crane_breakdown", {"crane_id": "C04"}), ("dock_closure", {"dock_id": "D02"}),
                 ("reduced_vehicles", {"percent": 50}), ("low_fuel", {}), ("warehouse_90", {}),
                 ("increased_demand", {"percent": 100})]:
        r = engine.simulate(st, [SHIP], {"type": t, "params": p})
        assert r["status"] == "success" and "kpis_after" in r
    assert st == before


def test_crane_breakdown_reallocates():
    st = engine.sample_state()
    r = engine.simulate(st, [SHIP], {"type": "crane_breakdown", "params": {"crane_id": "C04"}})
    assert "C04" in r["original_allocation"][0]["recommended_cranes"]
    assert "C04" not in r["new_allocation"][0]["recommended_cranes"]


def test_multiple_ships_no_double_booking():
    st = engine.sample_state()
    ships = [SHIP, {"ship_id": "S002", "containers": 100, "length": 280, "draft": 13, "priority": 2}]
    res = engine.allocate_many(ships, st)
    used = [i for r in res if r["status"] == "success" for i in r["recommended_cranes"]]
    assert len(used) == len(set(used))


def test_kpis_have_fuel_and_carbon():
    st = engine.sample_state()
    k = engine.simulate(st, [SHIP], {"type": "low_fuel", "params": {}})["kpis_before"]
    assert k["fuel_consumption_litres"] > 0 and k["estimated_co2_kg"] > 0


def test_ml_models():
    d = engine.predict_delay({"eta_hour": 10, "historical_delay_avg": 60, "weather_score": 9,
                              "traffic_score": 8, "priority": 1, "day_of_week": 2})
    assert d["risk_category"] in ("low", "medium", "high")
    m = engine.predict_maintenance({"age_years": 15, "operating_hours": 25000, "temperature_c": 95,
                                    "vibration": 8, "days_since_maintenance": 300, "health_score": 35})
    assert m["maintenance_priority"] == "high"
    hist = [{"date": f"2026-11-{d:02d}", "ships": 5 + d % 7, "containers": 400 + 30 * (d % 7)} for d in range(1, 29)]
    assert len(engine.forecast_demand(hist, 3)["forecast"]) == 3


def test_cpsat_no_double_booking():
    try:
        import ortools  # noqa: F401
    except (ImportError, OSError):
        print("SKIPPED: ortools not installed or cannot load")
        return
    st = engine.sample_state()
    ships = [SHIP, {"ship_id": "S002", "containers": 100, "length": 280, "draft": 13, "priority": 2}]
    res = engine.allocate_many(ships, st, "cpsat")
    ok = [r for r in res if r["status"] == "success"]
    assert ok and all("CP-SAT" in r["method"] for r in res)
    for key in ("recommended_cranes", "recommended_vehicles", "recommended_drivers"):
        used = [i for r in ok for i in r[key]]
        assert len(used) == len(set(used))


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok ", name)
