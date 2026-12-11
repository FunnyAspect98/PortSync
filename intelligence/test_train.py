"""Tests for training on your own records (train.py). Run: python test_train.py
Uses a temporary folder; never writes to intelligence/models/."""
import csv
import tempfile
import warnings
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

warnings.filterwarnings("ignore")
import engine  # noqa: E402
import main  # noqa: E402
import train  # noqa: E402

client = TestClient(main.app)
DELAY = dict(eta_hour=2, historical_delay_avg=30, weather_score=6, traffic_score=7, priority=2, day_of_week=6)
MAINT = dict(age_years=12, operating_hours=25000, temperature_c=100, vibration=8, days_since_maintenance=300, health_score=45)


def _tmp():
    return Path(tempfile.mkdtemp())


def _write(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        w.writerows(rows)
    return path


def test_csv_validation():
    d = _tmp()
    try:
        train.load_csv(_write(d / "a.csv", ["eta_hour", "weather_score"], [[1, 2]]), "delay")
        raise AssertionError("missing columns accepted")
    except train.TrainingError as e:
        assert "missing column" in str(e)
    small = train.write_example("delay", d / "small.csv", n=20)
    try:
        train.load_csv(small, "delay")
        raise AssertionError("too few rows accepted")
    except train.TrainingError as e:
        assert "at least" in str(e)
    # bad rows are skipped and counted, not trained on
    path = train.write_example("delay", d / "d.csv", n=150)
    with open(path, "a", newline="") as fh:
        csv.writer(fh).writerows([[30, 10, 5, 5, 2, 1, 20], [3, "n/a", 5, 5, 2, 1, 20], [3, 10, 5, 5, 2, 1, -4]])
    X, y, skipped = train.load_csv(path, "delay")
    assert skipped == 3 and len(y) == 150


def test_maintenance_needs_both_outcomes():
    d = _tmp()
    X, _ = train.make_example("maintenance", 200)
    rows = [list(r) + [0] for r in X]
    try:
        train.load_csv(_write(d / "m.csv", train.FEATURES["maintenance"] + ["failed"], rows), "maintenance")
        raise AssertionError("single-class data accepted")
    except train.TrainingError as e:
        assert "failed" in str(e)


def test_trained_models_are_used_and_reported():
    d = _tmp()
    try:
        for kind in ("delay", "maintenance"):
            X, y, _ = train.load_csv(train.write_example(kind, d / f"{kind}.csv", n=800), kind)
            bundle = train.train(kind, X, y)
            train.save(bundle, d)
            assert "using" in train.report(bundle)
        engine.load_trained(d)
        info = client.get("/models").json()
        assert info["delay"]["source"] == "trained" and info["maintenance"]["source"] == "trained"
        m = info["delay"]["metrics"]
        assert m["mae"] < m["baseline_mae"], m
        mm = info["maintenance"]["metrics"]
        assert mm["candidates"][mm["chosen"]]["brier"] < mm["baseline_brier"], mm

        r = client.post("/predict/ship-delay", json=DELAY).json()
        assert r["model"] == "trained" and "your records" in r["note"]
        lo, hi = r["delay_range_minutes"]
        assert lo <= r["predicted_delay_minutes"] <= hi and 0 <= r["delay_probability"] <= 1
        r = client.post("/predict/maintenance", json=MAINT).json()
        assert r["model"] == "trained" and 0 <= r["failure_risk"] <= 1
        assert engine.crane_failure_risk({"operating_hours": 30000, "health": 40}) > \
            engine.crane_failure_risk({"operating_hours": 1000, "health": 95})
    finally:
        engine.load_trained(_tmp())                          # back to the synthetic models for other tests


def test_trained_model_learns_what_synthetic_misses():
    """On data with a night-arrival effect, the trained model sees it; the synthetic one cannot."""
    d = _tmp()
    try:
        X, y = train.make_example("delay", 800, seed=3)
        train.save(train.train("delay", X, y), d)
        engine.load_trained(d)
        night = engine.predict_delay({**DELAY, "eta_hour": 2})["predicted_delay_minutes"]
        day = engine.predict_delay({**DELAY, "eta_hour": 12})["predicted_delay_minutes"]
        assert night - day >= 6, (night, day)
    finally:
        engine.load_trained(_tmp())
    assert engine.predict_delay({**DELAY, "eta_hour": 2})["model"] == "synthetic"


def test_bad_model_files_are_ignored():
    d = _tmp()
    (d / "delay.joblib").write_bytes(b"not a model")
    import joblib
    joblib.dump({"format": 999, "features": []}, d / "maintenance.joblib")
    engine.load_trained(d)
    try:
        assert engine.model_info()["delay"]["source"] == "synthetic"
        assert engine.model_info()["maintenance"]["source"] == "synthetic"
    finally:
        engine.load_trained(_tmp())


def test_cli_example_and_train():
    d = _tmp()
    out = d / "ex.csv"
    assert train.main(["train.py", "example", "maintenance", str(out)]) == 0 and out.exists()
    assert train.main(["train.py", "nonsense"]) == 2
    assert train.main(["train.py", "delay", str(d / "missing.csv")]) == 1


def test_small_data_trains_and_beats_builtin_when_patterns_differ():
    """35 records used to be refused (minimum was 100). Now they train, and on data with patterns the
    built-in model does not assume, the result predicts better than the built-in model."""
    X, y = train.make_example("delay", 35, seed=8)
    b = train.train("delay", X, y)
    assert not b["keep_builtin"]
    Xt, yt = train.make_example("delay", 2000, seed=99)
    builtin = np.clip(engine._models["delay_reg"].predict(Xt[:, [1, 2, 3, 4]]), 0, None)
    trained = np.clip(b["reg"].predict(Xt), 0, None)
    assert np.mean(np.abs(trained - yt)) < 0.8 * np.mean(np.abs(builtin - yt))


def test_builtin_is_kept_when_data_matches_it():
    """Records that follow the built-in assumptions give nothing to gain: training must not replace it."""
    X, y = engine.synthetic_sample("delay", n=60, seed=123)
    b = train.train("delay", X, y)
    assert b["metrics"]["chosen"] == "built-in synthetic model", b["metrics"]
    d = _tmp()
    path = d / "match.csv"
    _write(path, train.FEATURES["delay"] + ["actual_delay_minutes"], [list(r) + [t] for r, t in zip(X, y)])
    old = engine.MODEL_DIR
    engine.MODEL_DIR = d / "models"                          # make sure a real save could not touch models/
    try:
        assert train.main(["train.py", "delay", str(path)]) == 0
        assert (d / "models" / "delay.joblib").exists() == (not b["keep_builtin"])
    finally:
        engine.MODEL_DIR = old


def test_saved_bundle_with_builtin_parts_loads():
    from ml_models import Builtin
    d = _tmp()
    X, y = train.make_example("maintenance", 300, seed=4)
    b = train.train("maintenance", X, y)
    b["basic"] = Builtin("maintenance_basic", "clf")            # force one built-in part
    train.save(b, d)
    engine.load_trained(d)
    try:
        c = {"operating_hours": 20000, "health": 50}
        expected = float(engine._models["maint_basic"].predict_proba([[20000, 50]])[0][1])
        assert abs(engine.crane_failure_risk(c) - expected) < 1e-9
        assert engine.predict_maintenance(MAINT)["model"] == "trained"
    finally:
        engine.load_trained(_tmp())


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok ", name)
