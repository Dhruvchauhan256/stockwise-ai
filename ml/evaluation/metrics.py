from typing import Dict, Tuple
import numpy as np
import pandas as pd


def compute_metrics(y_true, y_pred) -> Dict[str, float]:
    """Compute MAE, RMSE, WAPE (%), and Forecast Bias (%) on actual vs predicted arrays."""
    yt = np.asarray(y_true, dtype=float)
    yp = np.clip(np.asarray(y_pred, dtype=float), 0.0, None)
    if len(yt) == 0:
        return {"mae": 0.0, "rmse": 0.0, "wape": 0.0, "bias": 0.0}

    errors = yp - yt
    mae = float(np.mean(np.abs(errors)))
    rmse = float(np.sqrt(np.mean(errors ** 2)))
    sum_actual = float(np.sum(yt))
    wape = float((np.sum(np.abs(errors)) / sum_actual) * 100.0) if sum_actual > 0 else 0.0
    bias = float((np.sum(errors) / sum_actual) * 100.0) if sum_actual > 0 else 0.0

    return {
        "mae": round(mae, 3),
        "rmse": round(rmse, 3),
        "wape": round(wape, 2),
        "bias": round(bias, 2),
    }


def chronological_split(df: pd.DataFrame) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """
    Strictly chronological 70% Train / 15% Validation / 15% Test split.
    Model selection uses ONLY Validation; final reporting uses ONLY Test.
    """
    n = len(df)
    if n < 10:
        return df.copy(), df.copy(), df.copy()

    train_end = max(5, int(n * 0.70))
    val_end = max(train_end + 2, int(n * 0.85))
    if val_end >= n:
        val_end = n - 1

    train_df = df.iloc[:train_end].copy()
    val_df = df.iloc[train_end:val_end].copy()
    test_df = df.iloc[val_end:].copy()
    return train_df, val_df, test_df
