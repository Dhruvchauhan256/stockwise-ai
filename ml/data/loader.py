from typing import List, Dict, Any
import pandas as pd

REQUIRED_COLUMNS = [
    "product_id",
    "sale_date",
    "units_sold",
    "revenue",
    "promo_flag",
    "day_of_week",
    "is_weekend",
]


def load_sales_records(records: List[Dict[str, Any]]) -> pd.DataFrame:
    """Validate and convert raw Neon PostgreSQL daily sales records into a DataFrame."""
    if not records:
        return pd.DataFrame(columns=REQUIRED_COLUMNS + ["data_source", "stockout_flag"])

    df = pd.DataFrame(records)
    for col in REQUIRED_COLUMNS:
        if col not in df.columns:
            raise ValueError(f"Missing required column '{col}' in sales history payload.")

    if "data_source" not in df.columns:
        df["data_source"] = "actual"
    if "stockout_flag" not in df.columns:
        df["stockout_flag"] = False

    return df
