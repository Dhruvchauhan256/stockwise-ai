# StockWise AI — Inventory, Sales Analytics & ML Demand Forecasting System

StockWise AI is a full-stack retail inventory management, Point-of-Sale (POS), intelligent replenishment, business analytics, and machine-learning demand forecasting platform built with **Node.js**, **Neon Serverless PostgreSQL (`@neondatabase/serverless`)**, **Python FastAPI + scikit-learn**, **Bootstrap 5**, and **Plotly.js**.

## Core Modules
1. **Authentication, RBAC & Security:** `bcryptjs` password hashing, `HS256` JWT `HttpOnly` session cookies (`sw_session`) & Bearer token support, CSRF token verification (`sw_csrf`), PostgreSQL-backed shared rate limiting (`rate_limits`), security `audit_logs`, production demo-mode gating, CORS allowlisting, and backend role enforcement (`admin`, `manager`, `staff`).
2. **Inventory, Categories & Suppliers:** Categories, Products (`P001`...), Suppliers (`S001`...), and an atomic Inventory Transaction Ledger (`TX001`...).
3. **POS Billing, Purchases & Returns:** Row-locked (`SELECT ... FOR UPDATE`) atomic POS checkout (`INV001`...), discounts/taxes, printable invoices, Purchase Orders (`PO001`...) with partial/full receipts, and concurrency-safe customer returns (`RET001`...).
4. **Python ML Demand Forecasting (`ml/`):**
   - Strictly causal preprocessing & feature engineering (training-only IQR/median fitting, no `.bfill()` or future leakage).
   - Chronological Train/Val/Test split + 3-fold expanding-window walk-forward validation.
   - `MovingAverageBaseline`, `RandomForestRegressor`, and `HistGradientBoostingRegressor`.
   - Intermittent-demand diagnostics, causal cold-start (`<14d`) walk-forward evaluation, `7`, `14`, and `30`-day horizons with 95% confidence intervals, and durable PostgreSQL artifact persistence (`ml_artifacts`).
5. **Intelligent Replenishment Engine:** Statistical safety stock (with buffer fallback), Inventory Position, protection-period Target Stock, MOQ & pack-size rounding, and Manager/Admin approval workflow.
6. **Business Analytics & Reporting:** Live KPIs, Daily/Weekly/Monthly/Yearly trends, dynamic ABC Pareto, slow-moving & dead-stock detection, and exports to **CSV**, **Excel (`.xlsx`)**, and **PDF**.

## Environment Variables (`.env`)
Copy `.env.example` to `.env`:
- `DATABASE_URL` — Neon Serverless PostgreSQL connection string (`postgresql://...?sslmode=require`)
- `AUTH_SECRET` — Strong random secret (minimum 32 characters) for JWT signing
- `ML_SERVICE_URL` — FastAPI ML service URL (`http://127.0.0.1:8001` locally; auto-injected by Vercel Services binding in production)
- `DEMO_MODE` — Set `false` (default in production) to disable passwordless demo sign-in

## Quick Start (Local Development)
1. Install Node dependencies & verify syntax:
   ```bash
   npm install
   npm run build
   ```
2. Create Python ML virtual environment & start FastAPI service:
   ```bash
   py -m venv ml/.venv
   ./ml/.venv/Scripts/python.exe -m pip install -r ml/requirements.txt
   ./ml/.venv/Scripts/python.exe -m uvicorn ml.api.main:app --host 127.0.0.1 --port 8001
   ```
3. Start Node.js + Frontend server:
   ```bash
   node server.js
   ```
4. Run automated tests:
   ```bash
   npm test
   ./ml/.venv/Scripts/python.exe ml/tests/test_ml_pipeline.py
   ```

## Deployment (Vercel Services)
`vercel.json` configures two coupled services in one Vercel project:
- `app` (`root: "."`, `runtime: "node"`, `entrypoint: "server.js"`): Public at `/(.*)` with internal binding `ML_SERVICE_URL` → `ml`.
- `ml` (`root: "ml"`, `framework: "fastapi"`, `entrypoint: "api/main.py"`): Private internal ML service.
