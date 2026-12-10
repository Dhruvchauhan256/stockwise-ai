# StockWise AI — ML Forecasting Methodology

## 1. Pipeline Overview (`ml/`)
- **Data Loader (`ml/data/loader.py`):** Validates `product_id`, `sale_date`, `units_sold`, `revenue`, `promo_flag`, `day_of_week`, `is_weekend`, `data_source`, `stockout_flag`.
- **Causal Preprocessing (`ml/preprocessing/cleaner.py`):**
  - Deduplicates/aggregates daily rows and fills missing calendar dates.
  - `fit_cleaner_stats(train_series)` computes non-stockout median and IQR upper clipping bounds (`Q3 + 2.5 * IQR`) **strictly on the chronological training prefix** (`train_ratio = 0.70`) so validation/test data never leaks.
- **Leakage-Free Feature Engineering (`ml/features/engineering.py`):**
  - Features: `lag_1`, `lag_7`, `lag_14`, `roll_7`, `roll_30` (using `y.shift(1)`), `day_of_week`, `month`, `is_weekend`, `promo_int`, `trend_idx`.
  - Early missing lag values are filled strictly via causal `shifted.expanding(min_periods=1).mean()` (zero `.bfill()` or full-series mean).

## 2. Models, Validation & Horizons (`ml/training/trainer.py`)
- **Models Compared:** `MovingAverageBaseline(window=7)`, `RandomForestRegressor`, and `HistGradientBoostingRegressor`.
- **Splits & Metrics:** Chronological Train / Validation / Test split (`MAE`, `RMSE`, `WAPE`, `Forecast Bias`) plus 3-fold expanding-window `_walk_forward_validate`. Model selection uses **Validation RMSE only**.
- **Cold-Start (`<14` days):** Evaluated via causal one-step walk-forward (`walk_forward_cold_start (<14d)`), never in-sample training error.
- **Intermittent Demand:** Flags products with `>= 45%` zero-demand days and reports `zero_rate` + `nonzero_mean`.
- **Horizons & Uncertainty:** Supports `7`, `14`, and `30`-day recursive forecasts with 95% confidence intervals (`futUpper`, `futLower`).

## 3. Durable Model Persistence
- Trained `joblib` bundles (`model` + `clean_tail`) are serialized to base64 (`model_b64`) and stored alongside `metadata_json` in Neon PostgreSQL (`ml_artifacts`), enabling stateless serverless inference on Vercel via `/forecast`.
