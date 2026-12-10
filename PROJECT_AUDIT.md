# StockWise AI — Production Hardening & Audit Summary

## Identified Issues & Resolution Status
1. **[CRITICAL — FIXED] Sales Concurrency & Overselling (`api/sales.js`):** Moved stock validation inside `sql.transaction(...)` with sorted `SELECT ... FOR UPDATE` row locks and `affectedRows` verification.
2. **[CRITICAL — FIXED] Returns Concurrency & Unchecked Updates (`api/returns.js`, `api/_lib/db.js`):** Locked `sales` and `products` rows (`FOR UPDATE`) inside the transaction, verified `qty <= soldQty - alreadyReturned`, checked `affectedRows`, and ensured `sales_returns.processed_by` exists.
3. **[CRITICAL — FIXED] ML Data Leakage (`ml/features/engineering.py`, `ml/preprocessing/cleaner.py`, `ml/training/trainer.py`):** Removed `.bfill()` and global mean/IQR fitting across validation/test sets; replaced with training-prefix `fit_cleaner_stats`, causal expanding-mean fill, and walk-forward cold-start evaluation.
4. **[HIGH — FIXED] Process-Local Rate Limiting (`api/_lib/security.js`):** Replaced `Map`-based rate limiters with Neon PostgreSQL `rate_limits` table (`ON CONFLICT DO UPDATE`).
5. **[HIGH — FIXED] Demo Login Exposure (`api/auth.js`, `api/bootstrap.js`):** Gated passwordless `demo` sign-in and `demoUsers` behind `isDemoModeEnabled()` (disabled in production by default).
6. **[HIGH — FIXED] Ephemeral ML Storage (`ml/training/trainer.py`, `api/_lib/db.js`, `api/forecast.js`):** Added PostgreSQL `ml_artifacts` table storing serialized `joblib` bundles (`model_b64`) and metadata.
7. **[HIGH — FIXED] Outdated Config & Low-Stock Report SQL (`api/reports.js`, `.env.example`):** Standardized `.env.example` on `DATABASE_URL` and fixed `"key"` quoting in `low_stock` report queries.
8. **[MEDIUM — FIXED] Audit Logging (`api/_lib/db.js`, `api/_lib/security.js`):** Added `audit_logs` table recording auth events without exposing credentials.
9. **[MEDIUM — FIXED] Automated Tests & Frontend Hardening (`tests/integration.test.js`, `ml/tests/test_ml_pipeline.py`, `app.js`):** Added repeatable integration + ML unit tests, removed offline product-creation fallback, and fixed Plotly chart margins/axes.
