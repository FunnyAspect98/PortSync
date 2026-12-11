"""Model families compared by train.py. In a module of their own so that engine.py can load saved models.

Every model takes the raw input columns in the order of engine.DELAY_LIMITS / engine.MAINT_LIMITS
(or BASIC_FEATURES for the crane model) and exposes predict / predict_proba like scikit-learn.

Families
  linear  regularised linear or logistic model on the raw readings
  rich    the same, plus cyclic time-of-day / day-of-week terms, a weekend flag, interactions and
          spline terms, so curved and combined effects can be learned without hard-coding them
  trees   gradient-boosted trees with safe direction constraints (probabilities calibrated)

prior_rows > 0 adds the built-in synthetic data as extra training rows whose total weight equals that
many real rows. With little data the model leans on the built-in assumptions; as real rows accumulate
they outweigh them. Builtin wraps the built-in synthetic model itself, so it can compete on equal terms.
"""
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.linear_model import LogisticRegression, RidgeCV
from sklearn.preprocessing import SplineTransformer, StandardScaler

ALPHAS = np.logspace(-2, 3, 12)


def design(kind, X):
    """Extra columns for the 'rich' and 'trees' families. Generic transformations, not fitted to one dataset."""
    X = np.asarray(X, float)
    if kind == "delay":            # eta_hour, historical_delay_avg, weather, traffic, priority, day_of_week
        hour, dow = X[:, 0], X[:, 5]
        extra = [np.sin(2 * np.pi * hour / 24), np.cos(2 * np.pi * hour / 24),
                 np.sin(2 * np.pi * dow / 7), np.cos(2 * np.pi * dow / 7), (dow >= 5).astype(float),
                 X[:, 2] * X[:, 3] / 10, X[:, 1] * X[:, 2] / 100, X[:, 1] * X[:, 3] / 100]
    elif kind == "maintenance":    # age, hours, temperature, vibration, days since service, health
        extra = [X[:, 0] * X[:, 1] / 1e5, X[:, 3] * (100 - X[:, 5]) / 100, X[:, 2] * X[:, 3] / 100]
    else:                          # basic crane model: hours, health
        extra = [X[:, 0] * (100 - X[:, 1]) / 1e6]
    return np.column_stack([X] + extra)


class Model:
    def __init__(self, kind, task, family, prior_rows=0, monotonic=None):
        self.kind, self.task, self.family, self.prior_rows = kind, task, family, prior_rows
        self.monotonic = monotonic or []

    @property
    def name(self):
        label = {"linear": "linear", "rich": "linear + curves/interactions", "trees": "boosted trees"}[self.family]
        return label + (f" + built-in prior ({self.prior_rows} rows)" if self.prior_rows else "")

    def _features(self, X, fit=False):
        if self.family == "linear":
            Z = np.asarray(X, float)
        else:
            Z = design(self.kind, X)
            if self.family == "rich":
                raw = np.asarray(X, float)
                if fit:
                    self.spline_ = SplineTransformer(n_knots=4, degree=3).fit(raw)
                Z = np.column_stack([Z, self.spline_.transform(raw)])
        if self.family != "trees":
            if fit:
                self.scaler_ = StandardScaler().fit(Z)
            Z = self.scaler_.transform(Z)
        return Z

    def fit(self, X, y, prior=None):
        X, y = np.asarray(X, float), np.asarray(y, float)
        w = np.ones(len(y))
        if self.prior_rows and prior is not None:
            Xp, yp = prior
            X, y = np.vstack([X, Xp]), np.concatenate([y, yp])
            w = np.concatenate([w, np.full(len(yp), self.prior_rows / len(yp))])
        Z = self._features(X, fit=True)
        if self.task == "reg":
            if self.family == "trees":
                cst = list(self.monotonic) + [0] * (Z.shape[1] - len(self.monotonic))
                self.model_ = HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_leaf_nodes=15,
                                                            l2_regularization=1.0, monotonic_cst=cst, random_state=0)
            else:
                self.model_ = RidgeCV(alphas=ALPHAS)
        else:
            y = y.astype(int)
            if self.family == "trees":
                cst = list(self.monotonic) + [0] * (Z.shape[1] - len(self.monotonic))
                trees = HistGradientBoostingClassifier(max_iter=150, learning_rate=0.05, max_leaf_nodes=15,
                                                       l2_regularization=1.0, monotonic_cst=cst, random_state=0)
                minority = int(min(y.sum(), len(y) - y.sum()))
                # Calibrate when each class can appear in every calibration fold; otherwise use the trees as they are.
                self.model_ = CalibratedClassifierCV(trees, method="sigmoid", cv=min(3, minority)) if minority >= 2 else trees
            else:
                self.model_ = LogisticRegression(C=0.5 if self.family == "rich" else 1.0, max_iter=3000)
        self.model_.fit(Z, y, sample_weight=w)
        return self

    def predict(self, X):
        return self.model_.predict(self._features(X))

    def predict_proba(self, X):
        return self.model_.predict_proba(self._features(X))


class Builtin:
    """The built-in synthetic model, behind the same interface (stateless: reads engine's models at call time)."""
    family, prior_rows = "builtin", 0

    def __init__(self, kind, task):
        self.kind, self.task = kind, task

    @property
    def name(self):
        return "built-in synthetic model"

    def fit(self, X, y, prior=None):
        return self

    def _engine(self):
        import engine
        return engine

    def predict(self, X):
        X = np.asarray(X, float)
        return np.clip(self._engine()._models["delay_reg"].predict(X[:, [1, 2, 3, 4]]), 0, None)

    def predict_proba(self, X):
        X, e = np.asarray(X, float), self._engine()
        if self.kind == "delay":
            return e._models["delay_clf"].predict_proba(X[:, [1, 2, 3, 4]])
        return e._models["maint" if self.kind == "maintenance" else "maint_basic"].predict_proba(X)
