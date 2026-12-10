from typing import List, Tuple
import numpy as np
import pandas as pd

FEATURE_COLUMNS: List[str] = [
    "lag_1",
    "lag_7",
    "lag_14",
    "roll_7",
    "roll_30",
    "day_of_week",
    "month",
    "is_weekend",
    "promo_int",
    "trend_idx",
]


def engineer_features(df: pd.DataFrame) -> Tuple[pd.DataFrame, List[str]]:
    """
    Create strictly leakage-free time-series features (all lags and rolling averages
    use shifted values so target y at time t never leaks into features at time t).
    """
    work = df.sort_values("sale_date").reset_index(drop=True).copy()
    y = work["units_sold"].astype(float)

    work["lag_1"] = y.shift(1)
    work["lag_7"] = y.shift(7)
    work["lag_14"] = y.shift(14)

    shifted = y.shift(1)
    work["roll_7"] = shifted.rolling(window=7, min_periods=1).mean()
    work["roll_30"] = shifted.rolling(window=30, min_periods=1).mean()

    work["day_of_week"] = work["sale_date"].dt.dayofweek.astype(int)
    work["month"] = work["sale_date"].dt.month.astype(int)
    work["is_weekend"] = work["day_of_week"].isin([5, 6]).astype(int)
    work["promo_int"] = work["promo_flag"].astype(int)
    work["trend_idx"] = np.arange(len(work), dtype=float) / max(1, len(work))

    # Strictly causal (past-only) fill: never use bfill() or full-series y.mean()
    # Drop row 0 (no lag_1 exists) and fill remaining early lags using only past expanding mean
    work = work.iloc[1:].copy() if len(work) > 1 else work.copy()
    past_only_mean = shifted.expanding(min_periods=1).mean().loc[work.index].fillna(0.0)
    for col in ["lag_1", "lag_7", "lag_14", "roll_7", "roll_30"]:
        work[col] = work[col].fillna(past_only_mean)

    return work, FEATURE_COLUMNS
