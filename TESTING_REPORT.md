# Testing & Quality Assurance Report — StockWise AI

## 1. Build & Syntax Verification
- **`npm run build`**: Passed (`node --check` on `server.js`, `app.js`, all `api/*.js`, and all `api/_lib/*.js` files).

## 2. Automated End-to-End QA Suite (`verify_phase8.js` — 14/14 Passed)

| Category | Test Case | Result | Observed Details |
|---|---|---|---|
| Security | Unauthenticated API rejection | PASS | 10/10 private endpoints returned `401`; `/api/bootstrap` returned `authenticated: false` |
| Security | Auth login & password redaction | PASS | Admin, Manager, Staff authenticated; `password` omitted from responses |
| Security | RBAC enforcement | PASS | Staff blocked (`403`) from product creation and AI chat |
| Security | Secret redaction | PASS | No DB credentials or API keys in `/api/bootstrap` |
| Security | Inactive user invalidation | PASS | Deactivated Staff session rejected (`401` on `/api/analytics`, `authenticated: false` on `/api/bootstrap`) |
| Functional | Category, Supplier & Product CRUD | PASS | Created, persisted in Neon Postgres, and cleaned up cleanly |
| Functional & DB | PO -> Stock Receipt -> Duplicate Prevention | PASS | PO creation kept stock at `10`; receipt increased stock `10 -> 30`; duplicate receipt returned `400` |
| Functional & DB | POS Billing, Tax & Negative Stock Prevention | PASS | Over-stock sale rejected (`400`); taxed sale created invoice & deducted stock `30 -> 25` |
| Functional & DB | Sales Return & Ledger Consistency | PASS | Restock return updated stock `25 -> 27` |
| ML Pipeline | Cold-Start, 3-Model Evaluation, 7d & 30d Forecasts | PASS | `<14d` triggered `Moving Average (Baseline)`; `>=35d` trained & evaluated all 3 models; 30d forecast returned 30 points |
| Functional | Replenishment, Analytics, Reports & Copilot | PASS | All 4 endpoints returned `200 OK` |
| DB Integrity | Negative stock & duplicate invoices | PASS | 0 negative inventory rows; 0 duplicate invoices |

## 3. Additional Phase-Specific Verification Runs
- **Phase 4 (`verify_phase4.js`):** Verified `GET /health`, `400` on empty history (no fake forecasts), 45-day training with `stockout_flag=true`, `RandomForestRegressor` selection (`RMSE 0.931`, `MAE 0.766`, `WAPE 5.16%`), and Neon `model_versions` / `forecasts` persistence.
- **Phase 5 (`verify_phase5.js`):** Verified buffer vs. statistical safety stock, MOQ/pack-size rounding, cancelled PO exclusion, reserved/backorder deductions, Staff `403`, and Manager PO approval/rejection audit log.
- **Phase 6 (`verify_phase6.js`):** Verified dynamic ABC calculation, slow-moving detection, date-filtered `/api/analytics`, and all 8 `/api/reports` endpoints.
- **Phase 7 (`verify_phase7.js`):** Verified arbitrary SQL blocking (`Action Blocked`), explicit confirmation before PO creation (`awaiting_po_approval`), and authenticated chat history `GET`/`DELETE`.

## 4. Known Limitations & Notes
- **Windows `scikit-learn` Wheel:** `scikit-learn 1.10.0` for Python 3.14 was blocked by Windows Application Control on `_cyutility.cp314-win_amd64.pyd`; `ml/requirements.txt` pins `scikit-learn>=1.5.0,<=1.8.0` (`1.8.0` verified working).
- **UI Responsiveness:** `index.html` and `styles.css` use Bootstrap 5 responsive grids and media queries; visual browser screenshot inspection across viewports was not run in this automated CLI suite.
- **Two-Service Deployment:** Vercel hosts the static frontend and Node.js `api/` functions, while the Python `ml/` FastAPI service must be hosted on a Python/Docker container platform (Render, Railway, Fly.io, or Cloud Run) and connected via `ML_SERVICE_URL`.
