from datetime import date, timedelta
from ml.data.loader import load_sales_records
from ml.preprocessing.cleaner import preprocess_sales_series
from ml.features.engineering import engineer_features
from ml.training.trainer import (
    train_and_evaluate_product,
    generate_forecast,
    _artifact_path,
    _meta_path,
)


def test_no_future_leakage():
    base = date(2026, 1, 1)
    rec_a, rec_b = [], []
    for i in range(45):
        dt = base + timedelta(days=i)
        d, dow, wknd = dt.isoformat(), dt.weekday(), dt.weekday() >= 5
        u = float(10 + (i % 7))
        rec_a.append({"product_id": "P-T1", "sale_date": d, "units_sold": u, "revenue": u * 50, "promo_flag": False, "day_of_week": dow, "is_weekend": wknd})
        ub = 9999.0 if i >= 36 else u
        rec_b.append({"product_id": "P-T1", "sale_date": d, "units_sold": ub, "revenue": ub * 50, "promo_flag": False, "day_of_week": dow, "is_weekend": wknd})

    feat_a, _ = engineer_features(preprocess_sales_series(load_sales_records(rec_a))[0])
    feat_b, _ = engineer_features(preprocess_sales_series(load_sales_records(rec_b))[0])
    cols = ["lag_1", "lag_7", "lag_14", "roll_7", "roll_30"]
    assert feat_a.iloc[:30][cols].reset_index(drop=True).equals(feat_b.iloc[:30][cols].reset_index(drop=True))


def test_horizons_and_durable_bundle():
    base = date(2026, 1, 1)
    recs = []
    for i in range(50):
        dt = base + timedelta(days=i)
        recs.append({
            "product_id": "P-T2",
            "sale_date": dt.isoformat(),
            "units_sold": float(12 + (i % 6)),
            "revenue": 120.0,
            "promo_flag": False,
            "day_of_week": dt.weekday(),
            "is_weekend": dt.weekday() >= 5,
        })
    meta = train_and_evaluate_product("P-T2", recs)
    assert len(meta["walk_forward_metrics"]) == 3
    b64 = meta["model_b64"]
    saved_meta = {k: v for k, v in meta.items() if k != "model_b64"}
    _artifact_path("P-T2").unlink(missing_ok=True)
    _meta_path("P-T2").unlink(missing_ok=True)
    for h in (7, 14, 30):
        fc = generate_forecast("P-T2", recs, horizon=h, model_b64=b64, saved_meta=saved_meta)
        assert len(fc["futY"]) == h


if __name__ == "__main__":
    test_no_future_leakage()
    test_horizons_and_durable_bundle()
    print("PASS: All ML pipeline unit tests passed")
