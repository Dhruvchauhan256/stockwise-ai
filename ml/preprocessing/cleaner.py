from typing import Tuple, Dict, Any
import numpy as np
import pandas as pd


def preprocess_sales_series(df: pd.DataFrame) -> Tuple[pd.DataFrame, Dict[str, Any]]:
    """
    Clean, validate, deduplicate, reindex missing dates, flag outliers,
    and identify stockout periods without treating stockouts as zero demand.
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

    # 4. Stockout-period identification:
    # Explicit stockout_flag OR >=3 consecutive zero-sale days after active history -> impute with rolling median
    # instead of treating stockout periods as zero customer demand.
    is_zero = merged["units_sold"].fillna(0) == 0
    zero_streak = is_zero.groupby((~is_zero).cumsum()).cumsum()
    inferred_stockout = (zero_streak >= 3) & (merged["units_sold"].notna())
    merged["is_stockout_period"] = merged["stockout_flag"] | inferred_stockout

    non_stockout_demand = merged.loc[~merged["is_stockout_period"] & merged["units_sold"].notna(), "units_sold"]
    fallback_median = float(non_stockout_demand.median()) if len(non_stockout_demand) else 0.0

    # Fill missing dates with forward/rolling mean (not blind 0)
    merged["units_sold"] = merged["units_sold"].ffill().fillna(fallback_median)
    merged.loc[merged["is_stockout_period"], "units_sold"] = np.nan
    roll_est = merged["units_sold"].rolling(window=7, min_periods=1).median()
    merged["units_sold"] = merged["units_sold"].fillna(roll_est).fillna(fallback_median)
    merged["revenue"] = merged["revenue"].fillna(0.0)

    # 5. Outlier investigation & gentle IQR upper winsorization
    q1 = merged["units_sold"].quantile(0.25)
    q3 = merged["units_sold"].quantile(0.75)
    iqr = max(float(q3 - q1), 1.0)
    upper_bound = float(q3 + 2.5 * iqr)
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
