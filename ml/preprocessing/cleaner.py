from typing import Tuple, Dict, Any
import numpy as np
import pandas as pd


def fit_cleaner_stats(train_series: pd.DataFrame) -> Dict[str, float]:
    """Fit imputation median and IQR outlier upper bound strictly on training rows."""
    non_stockout = train_series.loc[
        (~train_series["is_stockout_period"]) & (train_series["units_sold"].notna()),
        "units_sold",
    ]
    fallback_median = float(non_stockout.median()) if len(non_stockout) else 0.0
    filled_train = train_series["units_sold"].ffill().fillna(fallback_median)
    q1 = float(filled_train.quantile(0.25)) if len(filled_train) else 0.0
    q3 = float(filled_train.quantile(0.75)) if len(filled_train) else 0.0
    iqr = max(float(q3 - q1), 1.0)
    upper_bound = float(q3 + 2.5 * iqr)
    return {"fallback_median": fallback_median, "upper_bound": upper_bound}


def preprocess_sales_series(df: pd.DataFrame, train_ratio: float = 0.70) -> Tuple[pd.DataFrame, Dict[str, Any]]:
    """
    Clean, validate, deduplicate, reindex missing dates, flag outliers,
    and identify stockout periods without treating stockouts as zero demand.
    Imputation medians and outlier bounds are fitted ONLY on the chronological training prefix.
    """
    if df.empty:
        return df.copy(), {"raw_rows": 0, "clean_rows": 0, "missing_dates_filled": 0, "stockout_days": 0, "outliers_clipped": 0}

    work = df.copy()
    raw_rows = len(work)

    # 1. Date conversion & validation
    work["sale_date"] = pd.to_datetime(work["sale_date"], errors="coerce")
    work = work.dropna(subset=["sale_date"])
    work["units_sold"] = pd.to_numeric(work["units_sold"], errors="coerce").fillna(0).clip(lower=0)
    work["revenue"] = pd.to_numeric(work["revenue"], errors="coerce").fillna(0).clip(lower=0)
    work["promo_flag"] = work["promo_flag"].astype(bool)
    work["stockout_flag"] = work["stockout_flag"].astype(bool)

    # 2. Duplicate detection & daily aggregation
    duplicates_count = int(work.duplicated(subset=["product_id", "sale_date"]).sum())
    work = (
        work.groupby(["product_id", "sale_date"], as_index=False)
        .agg({
            "units_sold": "sum",
            "revenue": "sum",
            "promo_flag": "max",
            "stockout_flag": "max",
            "data_source": "first",
        })
        .sort_values("sale_date")
        .reset_index(drop=True)
    )

    # 3. Complete daily time series (missing-date handling)
    full_dates = pd.date_range(start=work["sale_date"].min(), end=work["sale_date"].max(), freq="D")
    missing_dates_filled = int(len(full_dates) - len(work))
    product_id = str(work["product_id"].iloc[0])

    reindexed = pd.DataFrame({"sale_date": full_dates})
    reindexed["product_id"] = product_id
    merged = reindexed.merge(work, on=["product_id", "sale_date"], how="left")
    merged["promo_flag"] = merged["promo_flag"].fillna(False).astype(bool)
    merged["stockout_flag"] = merged["stockout_flag"].fillna(False).astype(bool)
    merged["data_source"] = merged["data_source"].fillna("actual")

    # 4. Stockout-period identification (causal streak)
    is_zero = merged["units_sold"].fillna(0) == 0
    zero_streak = is_zero.groupby((~is_zero).cumsum()).cumsum()
    inferred_stockout = (zero_streak >= 3) & (merged["units_sold"].notna())
    merged["is_stockout_period"] = merged["stockout_flag"] | inferred_stockout

    # Fit cleaner statistics strictly on the chronological training prefix (prevent val/test leakage)
    n_total = len(merged)
    train_end = max(1, int(n_total * train_ratio)) if n_total >= 14 else n_total
    stats = fit_cleaner_stats(merged.iloc[:train_end])
    fallback_median = stats["fallback_median"]
    upper_bound = stats["upper_bound"]

    # Fill missing dates strictly causally (forward-fill + past rolling median + train fallback)
    merged["units_sold"] = merged["units_sold"].ffill().fillna(fallback_median)
    merged.loc[merged["is_stockout_period"], "units_sold"] = np.nan
    past_roll_est = merged["units_sold"].shift(1).rolling(window=7, min_periods=1).median()
    merged["units_sold"] = merged["units_sold"].fillna(past_roll_est).fillna(fallback_median)
    merged["revenue"] = merged["revenue"].fillna(0.0)

    # 5. Outlier winsorization using training-only IQR upper bound
    outliers_clipped = int((merged["units_sold"] > upper_bound).sum())
    merged["units_sold"] = merged["units_sold"].clip(lower=0.0, upper=upper_bound)

    # Recompute calendar indicators cleanly
    merged["day_of_week"] = merged["sale_date"].dt.dayofweek
    merged["month"] = merged["sale_date"].dt.month
    merged["is_weekend"] = merged["day_of_week"].isin([5, 6]).astype(int)
    merged["promo_int"] = merged["promo_flag"].astype(int)

    summary = {
        "raw_rows": raw_rows,
        "clean_rows": len(merged),
        "duplicates_aggregated": duplicates_count,
        "missing_dates_filled": missing_dates_filled,
        "stockout_days_identified": int(merged["is_stockout_period"].sum()),
        "outliers_clipped": outliers_clipped,
        "actual_rows": int((merged["data_source"] == "actual").sum()),
        "synthetic_rows": int((merged["data_source"] == "synthetic").sum()),
    }
    return merged, summary
