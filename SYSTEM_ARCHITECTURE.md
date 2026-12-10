# StockWise AI — System Architecture & Database ER Diagram

## 1. High-Level Architecture
1. **Frontend (`index.html`, `styles.css`, `app.js`, `data.js`):** Responsive Bootstrap 5 SPA with lazy-loaded Plotly.js, SheetJS (`xlsx`), and `jsPDF` exports.
2. **Backend API (`server.js`, `api/*.js`, `api/_lib/`):** Node.js HTTP handlers with `bcryptjs`, `HS256` JWT `HttpOnly` cookies, CSRF protection, PostgreSQL-backed rate limiting (`rate_limits`), security `audit_logs`, and `SELECT ... FOR UPDATE` transactions.
3. **Database (`Neon Serverless PostgreSQL` via `@neondatabase/serverless`):** 20 tables managing users, catalog, purchases, POS sales, returns, ledger, forecasting history, durable `ml_artifacts`, rate limits, and audit logs.
4. **ML Microservice (`ml/`):** Python FastAPI + `scikit-learn` (`MovingAverageBaseline`, `RandomForestRegressor`, `HistGradientBoostingRegressor`) with causal preprocessing, walk-forward validation, intermittent-demand detection, and `7/14/30`-day forecasts.

## 2. Database Entity-Relationship (ER) Diagram
```mermaid
erDiagram
    users ||--o{ sales : records
    users ||--o{ purchase_orders : approves
    users ||--o{ sales_returns : processes
    categories ||--o{ products : groups
    suppliers ||--o{ products : supplies
    suppliers ||--o{ purchase_orders : fulfills
    products ||--o{ product_suppliers : links
    suppliers ||--o{ product_suppliers : links
    products ||--o{ purchase_orders : ordered_in
    purchase_orders ||--o{ purchase_items : contains
    sales ||--o{ sale_items : contains
    products ||--o{ sale_items : sold_in
    sales ||--o{ sales_returns : refunded_by
    products ||--o{ sales_returns : returned_item
    products ||--o{ inventory_transactions : tracks
    products ||--o{ daily_sales_history : aggregates
    products ||--o{ forecasts : predicts
    products ||--|| ml_artifacts : persists_model
    products ||--o{ replenishment_decisions : recommends
```
