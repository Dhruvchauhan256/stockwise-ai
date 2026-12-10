import base64
import io
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Any, List, Optional
import joblib
import numpy as np
import pandas as pd

try:
    from ml.data.loader import load_sales_records
    from ml.preprocessing.cleaner import preprocess_sales_series
    from ml.features.engineering import engineer_features, FEATURE_COLUMNS
    from ml.models.forecasters import (
        MovingAverageBaseline,
        build_random_forest,
        build_hist_gradient_boosting,
    )
    from ml.evaluation.metrics import compute_metrics, chronological_split
except ModuleNotFoundError:
    from data.loader import load_sales_records
    from preprocessing.cleaner import preprocess_sales_series
    from features.engineering import engineer_features, FEATURE_COLUMNS
    from models.forecasters import (
        MovingAverageBaseline,
        build_random_forest,
        build_hist_gradient_boosting,
    )
    from evaluation.metrics import compute_metrics, chronological_split

def _resolve_saved_dir() -> Path:
    default_dir = Path(__file__).resolve().parent.parent / "saved_models"
    if os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV") or os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
        tmp_dir = Path(tempfile.gettempdir()) / "stockwise_saved_models"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        return tmp_dir
    try:
        default_dir.mkdir(parents=True, exist_ok=True)
        probe = default_dir / ".write_probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return default_dir
    except OSError:
        tmp_dir = Path(tempfile.gettempdir()) / "stockwise_saved_models"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        return tmp_dir


SAVED_DIR = _resolve_saved_dir()
MODEL_VERSION = "v2.0-sklearn"


def _artifact_path(product_id: str) -> Path:
    safe_id = "".join(ch for ch in product_id if ch.isalnum() or ch in ("-", "_"))
    return SAVED_DIR / f"{safe_id}.joblib"


def _meta_path(product_id: str) -> Path:
    safe_id = "".join(ch for ch in product_id if ch.isalnum() or ch in ("-", "_"))
    return SAVED_DIR / f"{safe_id}.meta.json"


def _serialize_bundle(bundle: Dict[str, Any]) -> str:
    buf = io.BytesIO()
    joblib.dump(bundle, buf)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _deserialize_bundle(model_b64: str) -> Dict[str, Any]:
    raw = base64.b64decode(model_b64.encode("ascii"))
    return joblib.load(io.BytesIO(raw))


def _walk_forward_validate(feat_df: pd.DataFrame, feature_cols: List[str], builder, n_splits: int = 3) -> Dict[str, float]:
    """Expanding-window walk-forward out-of-sample evaluation on train+val data only."""
    n = len(feat_df)
    if n < 12:
        return {"mae": 0.0, "rmse": 0.0, "wape": 0.0, "bias": 0.0, "folds": 0}
    min_train = max(7, n // 2)
    step = max(2, (n - min_train) // max(1, n_splits))
    actuals, preds = [], []
    for start in range(min_train, n, step):
        end = min(n, start + step)
        tr = feat_df.iloc[:start]
        va = feat_df.iloc[start:end]
        if len(va) == 0:
            break
        mdl = builder().fit(tr[feature_cols], tr["units_sold"])
        p = mdl.predict(va[feature_cols])
        actuals.extend(va["units_sold"].astype(float).tolist())
        preds.extend([float(x) for x in p])
    if not actuals:
        return {"mae": 0.0, "rmse": 0.0, "wape": 0.0, "bias": 0.0, "folds": 0}
    m = compute_metrics(np.array(actuals), np.array(preds))
    m["folds"] = n_splits
    return m


def train_and_evaluate_product(product_id: str, records: List[Dict[str, Any]]) -> Dict[str, Any]:
    raw_df = load_sales_records(records)
    clean_df, prep_summary = preprocess_sales_series(raw_df)

    if clean_df.empty:
        raise ValueError(f"No valid historical sales records found for product '{product_id}'.")

    feat_df, feature_cols = engineer_features(clean_df)
    history_days = len(clean_df)
    is_cold_start = history_days < 14

    data_range = {
        "start_date": clean_df["sale_date"].min().strftime("%Y-%m-%d"),
        "end_date": clean_df["sale_date"].max().strftime("%Y-%m-%d"),
        "history_days": history_days,
    }

    trained_at = datetime.now(timezone.utc).isoformat()

    if is_cold_start:
        # Honest causal walk-forward evaluation for cold-start (<14d): never report in-sample error as test accuracy
        y_vals = feat_df["units_sold"].astype(float).tolist()
        if len(y_vals) >= 4:
            wf_actual = []
            wf_preds = []
            for t in range(2, len(y_vals)):
                hist_window = y_vals[max(0, t - 7):t]
                wf_preds.append(float(np.mean(hist_window)))
                wf_actual.append(float(y_vals[t]))
            metrics = compute_metrics(np.array(wf_actual), np.array(wf_preds))
        else:
            metrics = {"mae": 0.0, "rmse": 0.0, "wape": 0.0, "bias": 0.0}

        model = MovingAverageBaseline(window=7).fit(feat_df[feature_cols], feat_df["units_sold"])
        selected_name = "Moving Average (Cold-Start <14d)"
        val_benchmarks = [
            {
                "model": "Moving Average (Baseline)",
                **metrics,
                "split": "walk_forward_cold_start (<14d)",
                "status": "Active Primary (Cold-Start)",
            }
        ]
        test_benchmarks = val_benchmarks
        residual_rmse = max(1.0, metrics["rmse"])
    else:
        train_df, val_df, test_df = chronological_split(feat_df)
        X_train, y_train = train_df[feature_cols], train_df["units_sold"]
        X_val, y_val = val_df[feature_cols], val_df["units_sold"]
        X_test, y_test = test_df[feature_cols], test_df["units_sold"]

        candidates = [
            ("Moving Average (Baseline)", MovingAverageBaseline(window=7)),
            ("RandomForestRegressor", build_random_forest()),
            ("HistGradientBoostingRegressor", build_hist_gradient_boosting()),
        ]

        val_benchmarks = []
        test_benchmarks = []
        best_val_rmse = float("inf")
        selected_name = "Moving Average (Baseline)"

        for name, mdl in candidates:
            mdl.fit(X_train, y_train)
            val_preds = mdl.predict(X_val)
            val_m = compute_metrics(y_val, val_preds)

            test_preds = mdl.predict(X_test)
            test_m = compute_metrics(y_test, test_preds)

            val_benchmarks.append({"model": name, **val_m})
            test_benchmarks.append({"model": name, **test_m})

            # CRITICAL: Select best model ONLY using Validation RMSE (never Test set)
            if name != "Moving Average (Baseline)" and val_m["rmse"] < best_val_rmse:
                best_val_rmse = val_m["rmse"]
                selected_name = name

        # Also allow Moving Average if it beats ML models on validation
        ma_val = next(b for b in val_benchmarks if b["model"] == "Moving Average (Baseline)")
        if ma_val["rmse"] < best_val_rmse:
            selected_name = "Moving Average (Baseline)"

        # Refit selected & all models on full clean feature history for deployment
        builders = {
            "Moving Average (Baseline)": lambda: MovingAverageBaseline(window=7),
            "RandomForestRegressor": build_random_forest,
            "HistGradientBoostingRegressor": build_hist_gradient_boosting,
        }
        model = builders[selected_name]().fit(feat_df[feature_cols], feat_df["units_sold"])

        # Mark statuses on held-out Test benchmarks
        for tb in test_benchmarks:
            if tb["model"] == "Moving Average (Baseline)":
                tb["status"] = "Active Primary" if selected_name == tb["model"] else "Baseline / Cold-Start"
            elif tb["model"] == selected_name:
                tb["status"] = "Active Primary"
            else:
                tb["status"] = "Active Challenger"

        selected_test = next(b for b in test_benchmarks if b["model"] == selected_name)
        residual_rmse = max(0.8, selected_test["rmse"])

    # Walk-forward expanding-window validation on non-test prefix (when >=14d)
    wf_metrics = {}
    if not is_cold_start and len(feat_df) >= 14:
        train_val_end = max(12, int(len(feat_df) * 0.85))
        wf_df = feat_df.iloc[:train_val_end]
        wf_builders = {
            "Moving Average (Baseline)": lambda: MovingAverageBaseline(window=7),
            "RandomForestRegressor": build_random_forest,
            "HistGradientBoostingRegressor": build_hist_gradient_boosting,
        }
        wf_metrics = {
            name: _walk_forward_validate(wf_df, feature_cols, bldr, n_splits=3)
            for name, bldr in wf_builders.items()
        }

    # Intermittent demand diagnostics (Croston-style ADI & zero-demand ratio)
    zero_mask = clean_df["units_sold"].astype(float) <= 0.01
    zero_rate = float(zero_mask.mean()) if len(clean_df) else 0.0
    nonzero_vals = clean_df.loc[~zero_mask, "units_sold"].astype(float)
    is_intermittent = zero_rate >= 0.45
    intermittent_info = {
        "is_intermittent": is_intermittent,
        "zero_rate": round(zero_rate, 3),
        "nonzero_mean": round(float(nonzero_vals.mean()), 2) if len(nonzero_vals) else 0.0,
    }

    bundle = {"model": model, "clean_tail": clean_df.tail(60)}
    model_b64 = _serialize_bundle(bundle)

    metadata = {
        "product_id": product_id,
        "model_name": selected_name,
        "model_version": MODEL_VERSION,
        "training_date": trained_at,
        "features": feature_cols,
        "data_range": data_range,
        "preprocessing_summary": prep_summary,
        "validation_metrics": val_benchmarks,
        "test_metrics": test_benchmarks,
        "walk_forward_metrics": wf_metrics,
        "intermittent_demand": intermittent_info,
        "residual_rmse": residual_rmse,
        "is_cold_start": is_cold_start,
        "model_b64": model_b64,
    }

    joblib.dump(bundle, _artifact_path(product_id))
    meta_for_disk = {k: v for k, v in metadata.items() if k != "model_b64"}
    _meta_path(product_id).write_text(json.dumps(meta_for_disk, indent=2), encoding="utf-8")
    return metadata


def load_model_metadata(product_id: str) -> Optional[Dict[str, Any]]:
    mp = _meta_path(product_id)
    if not mp.exists():
        return None
    return json.loads(mp.read_text(encoding="utf-8"))


def generate_forecast(
    product_id: str,
    records: List[Dict[str, Any]],
    horizon: int = 7,
    requested_model: str = "auto",
    model_b64: Optional[str] = None,
    saved_meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    raw_df = load_sales_records(records)
    clean_df, prep_summary = preprocess_sales_series(raw_df)
    if clean_df.empty:
        raise ValueError(f"No historical sales data available for '{product_id}' to generate a forecast.")

    # Prefer durable PostgreSQL artifact if provided and up-to-date; otherwise train & return new artifact
    meta = saved_meta or load_model_metadata(product_id)
    trained_fresh = False
    if meta is None or meta["data_range"]["history_days"] != len(clean_df):
        meta = train_and_evaluate_product(product_id, records)
        model_b64 = meta.get("model_b64")
        trained_fresh = True

    feat_df, feature_cols = engineer_features(clean_df)
    is_cold_start = len(clean_df) < 14

    if is_cold_start or requested_model == "auto":
        active_model_name = meta["model_name"]
        if model_b64:
            bundle = _deserialize_bundle(model_b64)
        elif _artifact_path(product_id).exists():
            bundle = joblib.load(_artifact_path(product_id))
        else:
            meta = train_and_evaluate_product(product_id, records)
            model_b64 = meta.get("model_b64")
            trained_fresh = True
            bundle = _deserialize_bundle(model_b64) if model_b64 else joblib.load(_artifact_path(product_id))
        model = bundle["model"]
    else:
        # Train requested model variant on full history if user explicitly picked one in UI
        model_map = {
            "Random Forest": ("RandomForestRegressor", build_random_forest),
            "RandomForestRegressor": ("RandomForestRegressor", build_random_forest),
            "Gradient Boosting": ("HistGradientBoostingRegressor", build_hist_gradient_boosting),
            "HistGradientBoostingRegressor": ("HistGradientBoostingRegressor", build_hist_gradient_boosting),
            "Moving Average": ("MovingAverageBaseline", lambda: MovingAverageBaseline(window=7)),
        }
        chosen_key, builder = model_map.get(requested_model, (meta["model_name"], build_random_forest))
        active_model_name = chosen_key
        model = builder().fit(feat_df[feature_cols], feat_df["units_sold"])

    recent = clean_df.tail(14)
    hist_x = [d.strftime("%m-%d") for d in recent["sale_date"]]
    hist_y = [int(round(v)) for v in recent["units_sold"]]

    rolling_units = list(clean_df["units_sold"].astype(float).values)
    last_date = clean_df["sale_date"].max()
    total_hist_len = len(clean_df)
    rmse = float(meta.get("residual_rmse", 1.5))

    fut_x, fut_y, fut_upper, fut_lower = [], [], [], []
    for d in range(1, horizon + 1):
        next_date = last_date + pd.Timedelta(days=d)
        dow = int(next_date.dayofweek)
        month = int(next_date.month)
        is_weekend = 1 if dow in (5, 6) else 0
        lag_1 = rolling_units[-1]
        lag_7 = rolling_units[-7] if len(rolling_units) >= 7 else lag_1
        lag_14 = rolling_units[-14] if len(rolling_units) >= 14 else lag_7
        roll_7 = float(np.mean(rolling_units[-7:]))
        roll_30 = float(np.mean(rolling_units[-30:]))
        trend_idx = float(total_hist_len + d) / max(1.0, float(total_hist_len))

        row_X = np.array([[lag_1, lag_7, lag_14, roll_7, roll_30, dow, month, is_weekend, 0, trend_idx]])
        pred = float(np.clip(model.predict(row_X)[0], 0.0, None))
        rolling_units.append(pred)

        rounded = int(round(pred))
        # 95% confidence interval widening with forecast horizon
        margin = max(1, int(round(1.96 * rmse * np.sqrt(1.0 + d * 0.05))))
        fut_x.append(next_date.strftime("%m-%d"))
        fut_y.append(rounded)
        fut_upper.append(rounded + margin)
        fut_lower.append(max(0, rounded - margin))

    return {
        "activeModel": active_model_name,
        "modelVersion": meta["model_version"],
        "isColdStart": is_cold_start,
        "histX": hist_x,
        "histY": hist_y,
        "futX": fut_x,
        "futY": fut_y,
        "futUpper": fut_upper,
        "futLower": fut_lower,
        "residualStd": round(rmse, 2),
        "dataRange": meta["data_range"],
        "preprocessingSummary": prep_summary,
        "testMetrics": meta["test_metrics"],
        "validationMetrics": meta["validation_metrics"],
    }
