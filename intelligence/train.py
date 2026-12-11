"""Train the delay and maintenance models on your own records instead of the built-in synthetic data.

    python train.py delay        delays.csv
    python train.py maintenance  maintenance.csv
    python train.py example delay example_delays.csv      # write a SIMULATED example file to see the format

Columns (one row per record, header row required):
  delay        eta_hour, historical_delay_avg, weather_score, traffic_score, priority, day_of_week,
               actual_delay_minutes
  maintenance  age_years, operating_hours, temperature_c, vibration, days_since_maintenance, health_score,
               failed   (1 if the equipment failed within your follow-up window, otherwise 0)

For each task, linear, curved/interaction and boosted-tree models (each with and without the built-in
assumptions as a prior worth 100 rows) compete with the built-in model itself in repeated cross-validation.
The winner is refitted on all rows and saved to models/<task>.joblib with its scores. If nothing beats the
built-in model by more than the fold-to-fold noise, nothing is saved. The service loads it on its next start (GET /models shows what is in use).
Rows with missing or out-of-range values are skipped and counted in the report.
Only load .joblib files you produced yourself: they are pickles and can run code when loaded.
"""
import csv
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.model_selection import KFold, StratifiedKFold

import engine
from ml_models import Builtin, Model

MODEL_FORMAT = 1
MIN_ROWS = 30
MIN_PER_CLASS = 8
FOLDS = 5
PRIOR_ROWS = 100              # the built-in assumptions count as this many real rows when used as a prior
TARGET = {"delay": "actual_delay_minutes", "maintenance": "failed"}
FEATURES = {"delay": list(engine.DELAY_LIMITS), "maintenance": list(engine.MAINT_LIMITS)}
BASIC_FEATURES = ["operating_hours", "health_score"]          # what the port database records for cranes
# Direction constraints for the tree models: +1 = can only raise the prediction, -1 = only lower it, 0 = free.
# Only directions that are physically safe to assume are constrained.
MONOTONIC = {
    "delay": {"historical_delay_avg": 1, "weather_score": 1, "traffic_score": 1},
    "maintenance": {"age_years": 1, "operating_hours": 1, "vibration": 1, "days_since_maintenance": 1, "health_score": -1},
}


class TrainingError(ValueError):
    pass


# ---------------------------------------------------------------- data
def load_csv(path, kind):
    """Returns (X, y, skipped_rows). Raises TrainingError for a file that cannot be used."""
    if kind not in FEATURES:
        raise TrainingError(f"Unknown task {kind!r}; use 'delay' or 'maintenance'")
    needed = FEATURES[kind] + [TARGET[kind]]
    limits = engine.DELAY_LIMITS if kind == "delay" else engine.MAINT_LIMITS
    with open(path, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        missing = [c for c in needed if c not in (reader.fieldnames or [])]
        if missing:
            raise TrainingError(f"{path}: missing column(s) {', '.join(missing)}")
        X, y, skipped = [], [], 0
        for row in reader:
            try:
                values = [float(row[c]) for c in FEATURES[kind]]
                target = float(row[TARGET[kind]])
            except (TypeError, ValueError):
                skipped += 1
                continue
            in_range = all(lo <= v <= hi for v, (lo, hi) in zip(values, limits.values()))
            valid_target = target >= 0 and math.isfinite(target) if kind == "delay" else target in (0, 1)
            if not (in_range and valid_target):
                skipped += 1
                continue
            X.append(values)
            y.append(target)
    X, y = np.array(X, float), np.array(y, float)
    if len(y) < MIN_ROWS:
        raise TrainingError(f"Only {len(y)} usable rows ({skipped} skipped); at least {MIN_ROWS} are needed")
    if kind == "maintenance":
        pos = int(y.sum())
        if min(pos, len(y) - pos) < MIN_PER_CLASS:
            raise TrainingError(f"Need at least {MIN_PER_CLASS} failed and {MIN_PER_CLASS} non-failed records; got {pos} failed")
    return X, y, skipped


# ---------------------------------------------------------------- candidates and selection
def _candidates(kind, task, features):
    mono = [MONOTONIC["maintenance" if kind == "maintenance_basic" else kind].get(f, 0) for f in features]
    out = [lambda: Builtin(kind, task)]
    for family in ("linear", "rich", "trees"):
        for prior in (0, PRIOR_ROWS):
            out.append(lambda family=family, prior=prior: Model(kind, task, family, prior, mono))
    return out


def _select(kind, task, features, X, y, prior):
    """Repeated k-fold CV of every candidate on identical folds. Returns (fitted model, name, scores, oof)."""
    repeats = 3 if len(y) < 100 else 2 if len(y) < 300 else 1
    loss = (lambda t, p: float(np.mean(np.abs(t - np.clip(p, 0, None))))) if task == "reg" else brier_score_loss
    factories = _candidates(kind, task, features)
    fold_losses = [[] for _ in factories]
    oof = [np.zeros(len(y)) for _ in factories]
    for r in range(repeats):
        if task == "reg":
            splits = KFold(FOLDS, shuffle=True, random_state=r).split(X)
        else:
            k = min(FOLDS, int(min(y.sum(), len(y) - y.sum())))
            splits = StratifiedKFold(k, shuffle=True, random_state=r).split(X, y)
        for tr, te in splits:
            for i, make in enumerate(factories):
                m = make().fit(X[tr], y[tr], prior)
                p = m.predict(X[te]) if task == "reg" else m.predict_proba(X[te])[:, 1]
                fold_losses[i].append(loss(y[te], p))
                if r == 0:
                    oof[i][te] = p
    means = [float(np.mean(f)) for f in fold_losses]
    top = int(np.argmin(means))
    # One-standard-error rule against the winner's curse: with several candidates, the CV winner is often
    # just the luckiest. Candidates are listed simplest first (built-in, linear, ..., trees + prior), so take
    # the first whose fold-by-fold loss is within one standard error of the top scorer's.
    best = top
    for i in range(len(factories)):
        diff = np.array(fold_losses[i]) - np.array(fold_losses[top])
        if diff.mean() <= diff.std(ddof=1) / math.sqrt(len(diff)):
            best = i
            break
    names = [make().name for make in factories]
    scores = {}
    for i, name in enumerate(names):
        if task == "reg":
            scores[name] = round(means[i], 2)
        else:
            auc = roc_auc_score(y, oof[i]) if 0 < y.sum() < len(y) else float("nan")
            scores[name] = {"brier": round(means[i], 4), "auc": round(float(auc), 3)}
    model = factories[best]().fit(X, y, prior)
    return model, names[best], scores, oof[best]


def _classifier(kind, features, X, y):
    model, name, scores, _ = _select(kind, "clf", features, X, y, engine.synthetic_sample(kind))
    base = float(y.mean())
    return model, {"candidates": scores, "chosen": name, "base_rate": round(base, 3),
                   "baseline_brier": round(base * (1 - base), 4)}


# ---------------------------------------------------------------- training
def train(kind, X, y):
    """Returns a bundle ready for save(); all scores are out-of-fold. bundle['keep_builtin'] is True when
    the built-in synthetic model scored at least as well as anything trained on these records."""
    X, y = np.asarray(X, float), np.asarray(y, float)
    features = FEATURES[kind]
    bundle = {"format": MODEL_FORMAT, "kind": kind, "features": features, "rows": int(len(y)),
              "trained_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")}
    if kind == "delay":
        prior = engine.synthetic_sample("delay")
        reg, chosen, scores, oof = _select("delay", "reg", features, X, y, prior)
        pred = np.clip(oof, 0, None)
        resid = y - pred
        lo, hi = (float(q) for q in np.quantile(resid, [0.1, 0.9]))
        bundle.update(
            reg=reg,
            residuals=np.quantile(resid, np.linspace(0, 1, 201)),       # for range and delay probability
            range_q=(lo, hi),
            metrics={"mae_candidates": scores, "chosen": chosen, "mae": scores[chosen],
                     "baseline_mae": round(float(np.mean(np.abs(y - np.median(y)))), 2),
                     "range_coverage": round(float(np.mean((y >= pred + lo) & (y <= pred + hi))), 3)})
        labels = (y > engine.DELAY_HIGH_MIN).astype(float)
        if min(labels.sum(), len(labels) - labels.sum()) >= MIN_PER_CLASS:
            px, py = prior
            clf, m = _select_delay_clf(features, X, labels, (px, (py > engine.DELAY_HIGH_MIN).astype(float)))
            bundle["clf"] = clf
            bundle["metrics"]["probability"] = m
        else:
            bundle["clf"] = None                                         # fall back to the residual distribution
            bundle["metrics"]["probability"] = "too few delays over 45 min; estimated from prediction error instead"
        parts = [bundle["reg"]] + ([bundle["clf"]] if bundle["clf"] is not None else [])
    else:
        clf, m = _classifier("maintenance", features, X, y)
        idx = [features.index(f) for f in BASIC_FEATURES]
        basic, bm = _classifier("maintenance_basic", BASIC_FEATURES, X[:, idx], y)
        bundle.update(clf=clf, basic=basic, metrics={**m, "basic_model": bm})
        parts = [clf, basic]
    bundle["keep_builtin"] = all(isinstance(p, Builtin) for p in parts)
    return bundle


def _select_delay_clf(features, X, labels, prior):
    model, name, scores, _ = _select("delay", "clf", features, X, labels, prior)
    base = float(labels.mean())
    return model, {"candidates": scores, "chosen": name, "base_rate": round(base, 3),
                   "baseline_brier": round(base * (1 - base), 4)}


def save(bundle, model_dir=None):
    out = Path(model_dir or engine.MODEL_DIR)
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"{bundle['kind']}.joblib"
    joblib.dump(bundle, path)
    return path


def report(bundle, skipped=0):
    m = bundle["metrics"]
    lines = [f"{bundle['kind']}: {bundle['rows']} rows used, {skipped} skipped"]
    if bundle.get("keep_builtin"):
        lines.append("  The built-in model did at least as well as anything trained on these records; nothing will be saved.")
    if bundle["kind"] == "delay":
        lines.append(f"  minutes, cross-validated MAE: " + ", ".join(f"{k} {v}" for k, v in m["mae_candidates"].items())
                     + f" | always-median baseline {m['baseline_mae']} -> using {m['chosen']}")
        lines.append(f"  80% range covered {m['range_coverage'] * 100:.0f}% of held-out delays")
        p = m["probability"]
        if isinstance(p, dict):
            lines.append("  P(delay > 45 min), Brier (lower is better): " + ", ".join(
                f"{k} {v['brier']} (AUC {v['auc']})" for k, v in p["candidates"].items())
                + f" | baseline {p['baseline_brier']} -> using {p['chosen']}")
        else:
            lines.append(f"  P(delay > 45 min): {p}")
    else:
        for label, part in (("all six readings", m), ("health + hours only (used for crane choice)", m["basic_model"])):
            lines.append(f"  failure risk from {label}, Brier: " + ", ".join(
                f"{k} {v['brier']} (AUC {v['auc']})" for k, v in part["candidates"].items())
                + f" | baseline {part['baseline_brier']} -> using {part['chosen']}")
    return "\n".join(lines)


# ---------------------------------------------------------------- example data (SIMULATED)
def make_example(kind, n=1500, seed=1):
    """A simulated dataset with effects the built-in synthetic model does not assume (night arrivals,
    weekends, weather x traffic, a heat threshold). For trying the pipeline only; it is not real data."""
    rng = np.random.default_rng(seed)
    if kind == "delay":
        X = np.column_stack([rng.integers(0, 24, n), rng.uniform(0, 120, n), rng.uniform(0, 10, n),
                             rng.uniform(0, 10, n), rng.integers(1, 4, n), rng.integers(0, 7, n)])
        night = (X[:, 0] < 5) | (X[:, 0] > 21)
        weekend = X[:, 5] >= 5
        y = (0.35 * X[:, 1] + 3 * X[:, 2] + 0.5 * X[:, 2] * X[:, 3] + 14 * night + 9 * weekend - 4 * X[:, 4]
             + rng.normal(0, 9, n))
        return X, np.clip(y, 0, None).round(1)
    X = np.column_stack([rng.uniform(0, 25, n), rng.uniform(0, 40000, n), rng.uniform(30, 120, n),
                         rng.uniform(0, 10, n), rng.uniform(0, 500, n), rng.uniform(20, 100, n)])
    logit = (-8.0 + 0.06 * X[:, 0] + X[:, 1] / 20000 + 0.09 * np.clip(X[:, 2] - 90, 0, None)
             + 0.045 * X[:, 3] ** 2 + X[:, 4] / 250 + 0.05 * np.clip(60 - X[:, 5], 0, None))
    y = (rng.uniform(size=n) < 1 / (1 + np.exp(-logit))).astype(int)
    return X, y


def write_example(kind, path, n=1500, seed=1):
    X, y = make_example(kind, n, seed)
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(FEATURES[kind] + [TARGET[kind]])
        for row, target in zip(X, y):
            w.writerow([round(v, 2) for v in row] + [target])
    return path


def main(argv):
    if len(argv) == 4 and argv[1] == "example":
        print(f"Wrote SIMULATED example data to {write_example(argv[2], argv[3])}")
        return 0
    if len(argv) != 3:
        print(__doc__)
        return 2
    kind, path = argv[1], argv[2]
    try:
        X, y, skipped = load_csv(path, kind)
        bundle = train(kind, X, y)
    except (TrainingError, OSError) as e:
        print(f"Training failed: {e}")
        return 1
    print(report(bundle, skipped))
    if bundle["keep_builtin"]:
        return 0
    print(f"Saved {save(bundle)}. Restart the service to use it.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
