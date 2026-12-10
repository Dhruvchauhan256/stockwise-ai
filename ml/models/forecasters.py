import numpy as np
from sklearn.ensemble import RandomForestRegressor, HistGradientBoostingRegressor


class MovingAverageBaseline:
    """7-day shifted rolling average baseline model (also used for <14d cold-start)."""

    def __init__(self, window: int = 7):
        self.window = window
        self.fallback_mean = 0.0

    def fit(self, X, y):
        y_arr = np.asarray(y, dtype=float)
        self.fallback_mean = float(np.mean(y_arr[-self.window:])) if len(y_arr) else 0.0
        return self

    def predict(self, X):
        # X columns follow FEATURE_COLUMNS: index 3 is roll_7
        X_arr = np.asarray(X, dtype=float)
        if X_arr.ndim == 1:
            X_arr = X_arr.reshape(1, -1)
        roll_7 = X_arr[:, 3]
        preds = 0.65 * roll_7 + 0.35 * self.fallback_mean
        return np.clip(preds, 0.0, None)


def build_random_forest() -> RandomForestRegressor:
    return RandomForestRegressor(
        n_estimators=120,
        max_depth=8,
        min_samples_leaf=2,
        random_state=42,
        n_jobs=-1,
    )


def build_hist_gradient_boosting() -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        max_iter=150,
        learning_rate=0.08,
        max_depth=5,
        min_samples_leaf=4,
        random_state=42,
    )
