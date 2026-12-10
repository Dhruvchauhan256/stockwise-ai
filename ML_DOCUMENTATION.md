# Machine Learning Documentation — StockWise AI (`ml/`)

## Pipeline Overview
StockWise AI uses a dedicated Python 3.11+ (`FastAPI` + `scikit-learn` + `pandas` + `numpy` + `joblib`) demand forecasting microservice located in `ml/`.

### Directory Structure
- `ml/data/loader.py`: Schema validation and `actual` vs `synthetic` record tagging.
- `ml/preprocessing/cleaner.py`: Date normalization, duplicate date aggregation, continuous calendar reindexing, stockout-period identification & imputation (preventing stockouts from being treated as zero demand), and IQR outlier clipping.
- `ml/features/engineering.py`: Leakage-free shifted features (`lag_1`, `lag_7`, `lag_14`, `roll_7`, `roll_30`, `day_of_week`, `month`, `is_weekend`, `promo_int`, `trend_idx`).
- `ml/models/forecasters.py`:
  1. `MovingAverageBaseline`
  2. `RandomForestRegressor` (`scikit-learn`)
  3. `HistGradientBoostingRegressor` (`scikit-learn`)
- `ml/evaluation/metrics.py`: Chronological `70% / 15% / 15%` Train / Validation / Test split and `MAE`, `RMSE`, `WAPE`, `Forecast Bias` metrics.
- `ml/training/trainer.py`:
  - **Model Selection Rule:** Selects the best model strictly on **Validation RMSE** (never on the held-out Test set).
  - **Cold-Start Fallback:** Uses `MovingAverageBaseline` when fewer than 14 days of history exist.
  - **Persistence:** Saves trained model `.joblib` and `.meta.json` (model version, features, data range, validation/test metrics) in `ml/saved_models/`.
  - **Recursive Multi-Step Forecasting:** Generates 7-day and 30-day predictions with 95% confidence intervals derived from residual standard deviation.
