"""ML behaviour tests (synthetic-data models). Run: python test_ml.py"""
import warnings
from datetime import date, timedelta

import numpy as np
from fastapi.testclient import TestClient

warnings.filterwarnings("ignore")
import engine  # noqa: E402
import main  # noqa: E402

client = TestClient(main.app)
DELAY = dict(eta_hour=12, historical_delay_avg=20, weather_score=2, traffic_score=2, priority=2, day_of_week=2)
MAINT = dict(age_years=8, operating_hours=15000, temperature_c=80, vibration=5, days_since_maintenance=150, health_score=60)


def _inc(values, tol=0):
    return all(b >= a - tol for a, b in zip(values, values[1:]))


def test_delay_is_monotonic_in_its_drivers():
    for key, vals in [("weather_score", [0, 3, 6, 10]), ("traffic_score", [0, 4, 8, 10]), ("historical_delay_avg", [0, 40, 100, 200])]:
        out = [engine.predict_delay({**DELAY, key: v}) for v in vals]
        assert _inc([o["predicted_delay_minutes"] for o in out]), key
        assert _inc([o["delay_probability"] for o in out]), key
    assert _inc([engine.predict_delay({**DELAY, "priority": p})["predicted_delay_minutes"] for p in (3, 2, 1)])


def test_delay_ignores_non_drivers_and_extrapolates():
    assert len({engine.predict_delay({**DELAY, "eta_hour": h})["predicted_delay_minutes"] for h in range(24)}) == 1
    # true relationship is linear: 0.4*200 + 6*10 + 5*10 - 5*2 = 180 minutes before clipping noise
    assert engine.predict_delay({**DELAY, "historical_delay_avg": 200, "weather_score": 10, "traffic_score": 10})["predicted_delay_minutes"] > 150


def test_delay_range_brackets_estimate():
    r = engine.predict_delay(DELAY)
    lo, hi = r["delay_range_minutes"]
    assert 0 <= lo <= r["predicted_delay_minutes"] <= hi


def test_maintenance_is_monotonic_and_calibrated():
    for key, vals in [("vibration", [0, 4, 8, 10]), ("days_since_maintenance", [0, 100, 250, 400]), ("operating_hours", [0, 10000, 25000, 40000]),
                      ("temperature_c", [40, 70, 100, 130])]:
        risks = [engine.predict_maintenance({**MAINT, key: v})["failure_risk"] for v in vals]
        assert _inc(risks), (key, risks)
    healthy = engine.predict_maintenance(dict(age_years=1, operating_hours=500, temperature_c=50, vibration=1, days_since_maintenance=10, health_score=98))
    worn = engine.predict_maintenance(dict(age_years=19, operating_hours=29000, temperature_c=105, vibration=9.5, days_since_maintenance=360, health_score=25))
    assert healthy["maintenance_priority"] == "low" and worn["maintenance_priority"] == "high"
    rng = np.random.default_rng(5)
    n = 3000
    X = np.column_stack([rng.uniform(0, 20, n), rng.uniform(0, 30000, n), rng.uniform(30, 110, n), rng.uniform(0, 10, n),
                         rng.uniform(0, 365, n), rng.uniform(20, 100, n)])
    p = engine._models["maint"].predict_proba(X)[:, 1]
    assert 0.08 <= (p >= 0.4).mean() <= 0.30, "medium/high should be a minority, but reachable"
    assert (p >= 0.7).mean() < (p >= 0.4).mean()


def test_health_lowers_risk_when_it_rises():
    risks = [engine.predict_maintenance({**MAINT, "health_score": h})["failure_risk"] for h in (10, 40, 70, 100)]
    assert _inc(risks[::-1]), risks


def test_invalid_inputs_are_rejected():
    assert client.post("/predict/maintenance", json={**MAINT, "operating_hours": -100}).status_code == 422
    assert client.post("/predict/maintenance", json={**MAINT, "health_score": 500}).status_code == 422
    assert client.post("/predict/ship-delay", json={**DELAY, "historical_delay_avg": 9999}).status_code == 422
    for path, body in [("/predict/ship-delay", DELAY), ("/predict/maintenance", MAINT)]:
        assert client.post(path, json=body).status_code == 200


def _history(n, trend=0.0, seed=0):
    rng = np.random.default_rng(seed)
    d0, out = date(2026, 6, 1), []
    for i in range(n):
        d = d0 + timedelta(days=i)
        s = max(0, round(6 * [1.2, 1.0, 0.9, 0.9, 1.1, 1.4, 1.3][d.weekday()] + trend * i + rng.normal(0, 0.6)))
        out.append({"date": d.isoformat(), "ships": s, "containers": int(s * 70 + rng.normal(0, 25))})
    return out


def test_forecast_shape_and_ranges():
    f = engine.forecast_demand(_history(30), 7)["forecast"]
    assert len(f) == 7 and f[0]["date"] == (date(2026, 6, 1) + timedelta(days=30)).isoformat()
    for row in f:
        assert row["ships_range"][0] <= row["expected_ships"] <= row["ships_range"][1]
        assert row["containers_range"][0] <= row["expected_containers"] <= row["containers_range"][1]
        assert row["est_cranes_needed"] >= 1 and row["est_trucks_needed"] >= 1


def test_forecast_follows_weekday_pattern_and_trend():
    h = _history(56, seed=1)
    f = engine.forecast_demand(h, 7)["forecast"]
    by_day = {date.fromisoformat(r["date"]).weekday(): r["expected_ships"] for r in f}
    assert by_day[5] > by_day[2], "weekends (Sat) are busier than Wednesdays in the history"
    up = engine.forecast_demand(_history(40, trend=0.15, seed=2), 7)["forecast"]
    flat = engine.forecast_demand(_history(40, trend=0.0, seed=2), 7)["forecast"]
    assert sum(r["expected_ships"] for r in up) > sum(r["expected_ships"] for r in flat) + 5
    # damped: no runaway over a long horizon
    long = engine.forecast_demand(_history(40, trend=0.15, seed=2), 30)["forecast"]
    assert long[-1]["expected_ships"] < long[6]["expected_ships"] + 6


def test_forecast_beats_naive_on_trending_demand():
    wins, total = 0, 0
    for seed in range(8):
        full = _history(67, trend=0.1, seed=seed + 10)
        hist, test = full[:60], full[60:]
        truth = np.array([r["ships"] for r in test], float)
        pred = np.array([r["expected_ships"] for r in engine.forecast_demand(hist, 7)["forecast"]])
        naive = np.full(7, hist[-1]["ships"], float)
        wins += np.mean(abs(pred - truth)) < np.mean(abs(naive - truth))
        total += 1
    assert wins >= 6, f"model beat last-value only {wins}/{total}"


def test_forecast_input_validation():
    h = _history(20)
    assert client.post("/forecast/demand", json={"history": h[:10]}).status_code == 400
    assert client.post("/forecast/demand", json={"history": h + [h[-1]]}).status_code == 400      # duplicate date
    assert client.post("/forecast/demand", json={"history": [{**h[0], "ships": -3}] + h[1:]}).status_code == 422
    assert client.post("/forecast/demand", json={"history": h, "days_ahead": 5}).status_code == 200


def test_forecast_handles_gaps_and_zero_history():
    h = [r for i, r in enumerate(_history(45)) if i % 7 != 3]          # a missing weekday
    assert len(engine.forecast_demand(h, 5)["forecast"]) == 5
    zeros = [{"date": (date(2026, 6, 1) + timedelta(days=i)).isoformat(), "ships": 0, "containers": 0} for i in range(20)]
    assert all(r["expected_ships"] == 0 for r in engine.forecast_demand(zeros, 3)["forecast"])


def test_forecast_ignores_spike_days():
    errs_clean, errs_spiked = [], []
    for seed in range(10):
        clean = _history(45, seed=seed + 40)
        spiked = [dict(r) for r in clean]
        for i in (20, 33, 41):                                  # an outage day and two surge days
            spiked[i]["ships"] = 0 if i == 20 else spiked[i]["ships"] * 4
            spiked[i]["containers"] = spiked[i]["ships"] * 70
        truth = np.array([r["ships"] for r in _history(52, seed=seed + 40)[45:]], float)
        for hist, bucket in ((clean, errs_clean), (spiked, errs_spiked)):
            pred = np.array([r["expected_ships"] for r in engine.forecast_demand(hist, 7)["forecast"]])
            bucket.append(np.mean(abs(pred - truth)))
    assert np.mean(errs_spiked) < np.mean(errs_clean) + 0.35, (np.mean(errs_clean), np.mean(errs_spiked))


def test_crane_risk_term_prefers_lower_wear():
    low = {"id": "A", "health": 85, "workload": 10, "operating_hours": 1500, "available": True}
    high = {"id": "B", "health": 85, "workload": 10, "operating_hours": 28000, "available": True}
    assert engine.crane_failure_risk(low) < engine.crane_failure_risk(high)
    assert engine.crane_score(low) > engine.crane_score(high)
    no_hours = {k: v for k, v in low.items() if k != "operating_hours"}
    assert engine.crane_failure_risk(no_hours) is None
    assert engine.crane_score(no_hours) == round(0.5 * 85 + 0.3 * 90 + 20, 1)       # unchanged without hours


def test_allocation_uses_operating_hours_from_backend():
    from test_adapter import BACKEND_REQUEST
    cr = [{"id": "CR-OLD", "health": 90, "capacity": 65, "type": "STS", "operatingHours": 29000},
          {"id": "CR-NEW", "health": 90, "capacity": 65, "type": "STS", "operatingHours": 1200}]
    body = {**BACKEND_REQUEST, "ship": {**BACKEND_REQUEST["ship"], "cargo": 40},
            "candidates": {**BACKEND_REQUEST["candidates"], "cranes": cr}}
    r = client.post("/optimize/resources", json=body).json()
    assert r["craneIds"] == ["CR-NEW"], r
    assert any("failure risk" in x for x in r["reasons"])


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok ", name)
