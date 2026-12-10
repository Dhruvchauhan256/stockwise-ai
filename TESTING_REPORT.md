# StockWise AI — Automated Testing Report

## 1. Syntax & Build Verification
- **Command:** `npm run build`
- **Scope:** Syntax check (`node --check`) across `server.js`, `app.js`, and all `18` backend modules in `api/`.
- **Result:** Passed (`Build check passed`).

## 2. Backend & PostgreSQL Integration Suite
- **Command:** `npm test` (`tests/integration.test.js`)
- **Scope (Non-destructive; creates & cleans up temporary test records):**
  1. Unauthenticated `401` & `Staff` `403` RBAC checks
  2. Categories CRUD (`POST`, `GET`)
  3. Suppliers CRUD (`POST`, `GET`)
  4. Products CRUD (`P###` auto-code) & direct stock-edit `400` guard
  5. Purchase Order creation (no stock change) & atomic Goods Receipt (`PATCH` stock increase)
  6. Inventory manual stock adjustment (`201 Created`)
  7. Concurrent POS sales (`stock = 10`, two parallel `7`-unit sales → `[201, 400]`, stock `= 3`)
  8. Concurrent customer returns (`sold = 7`, two parallel `5`-unit returns → `[201, 400]`, stock `= 8`)
  9. Analytics, Replenishment, all `7` Reports (`sales`, `inventory`, `purchase`, `product_performance`, `low_stock`, `profit`, `forecast`), and Forecast API (`14`-day horizon)
- **Result:** Passed (`ALL PHASE 4 INTEGRATION TESTS PASSED`).

## 3. ML Pipeline Unit Tests
- **Command:** `./ml/.venv/Scripts/python.exe ml/tests/test_ml_pipeline.py`
- **Scope:** Future-leakage invariance (`day >= 36` mutation leaves `0..30` features identical), 3-fold walk-forward metrics, `7/14/30`-day horizons, and durable `model_b64` + `saved_meta` inference without disk cache.
- **Result:** Passed (`PASS: All ML pipeline unit tests passed`).
