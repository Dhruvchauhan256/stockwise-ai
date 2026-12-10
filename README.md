# StockWise AI — Inventory, Sales Forecasting & Replenishment System

StockWise AI is a full-stack retail inventory management, Point-of-Sale (POS), intelligent replenishment, analytics, and machine-learning demand forecasting platform built with **Node.js**, **MySQL (`mysql2/promise`)**, **Python FastAPI + scikit-learn**, **Bootstrap 5**, and **Plotly**.

## Core Modules
1. **Authentication & RBAC:** `bcryptjs` password hashing, `HS256` JWT `HttpOnly` session cookies (`sw_session`) & Bearer token support, CSRF protection, rate limiting, CORS allowlisting, and role enforcement (`admin`, `manager`, `staff`).
2. **Inventory & Supplier Management:** Categories, Products (`P001`...), Suppliers (`S001`...), and an atomic Inventory Transaction Ledger (`TX001`...).
3. **POS Billing, Purchases & Returns:** Multi-item cart, discounts, taxes, invoice generation (`INV001`...), Purchase Orders (`PO001`...), partial receipts, and customer returns (`RET001`...).
4. **Python ML Demand Forecasting (`ml/`):** Pandas/NumPy preprocessing, leakage-free lag/rolling/calendar features, chronological Train/Val/Test split, `MovingAverageBaseline`, `RandomForestRegressor`, `HistGradientBoostingRegressor`, cold-start fallback (`<14` days), and 7/30-day forecasts with 95% confidence intervals.
5. **Intelligent Replenishment Engine:** Statistical safety stock (with buffer fallback), Inventory Position, protection-period Target Stock, MOQ & pack-size rounding, and Manager/Admin approval workflow.
6. **Business Analytics & Reporting:** Live KPIs, Daily/Weekly/Monthly/Yearly sales trends, dynamic ABC Pareto, slow-moving & dead-stock detection, and downloadable reports exported to **CSV**, **Excel (`.xlsx`)**, and **PDF**.

## Quick Start (Local Development)
1. Configure `.env` from `.env.example` (`MYSQL_URL`, `AUTH_SECRET`, `ML_SERVICE_URL`).
2. Install Node dependencies & verify syntax:
   ```bash
   npm install
   npm run build
   ```
3. Create Python ML venv and start FastAPI service:
   ```bash
   py -m venv ml\.venv
   .\ml\.venv\Scripts\python.exe -m pip install -r ml\requirements.txt
   .\ml\.venv\Scripts\python.exe -m uvicorn ml.api.main:app --host 127.0.0.1 --port 8001
   ```
4. Start Node.js + Frontend server:
   ```bash
   node server.js
   ```
5. Open `http://localhost:8090` (or configured `PORT`).
