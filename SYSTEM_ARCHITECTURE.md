# System Architecture — StockWise AI

## High-Level Architecture
StockWise AI uses a three-tier architecture designed for Node.js hosting, **MySQL (`mysql2/promise`)**, and a dedicated Python FastAPI ML microservice:

```text
+---------------------------------------------------------------+
| Frontend SPA (index.html, styles.css, app.js)                 |
| Bootstrap 5 + Plotly.js + SheetJS (.xlsx) + jsPDF (.pdf)      |
+------------------------------+--------------------------------+
                               | HTTPS / JSON (HttpOnly Cookie + CSRF)
                               v
+---------------------------------------------------------------+
| Node.js API Layer (server.js + api/*.js)                      |
| - Security: scrypt, HMAC session, CSRF, RBAC, rate limiting   |
| - Business Logic: POS, POs, Returns, Replenishment, Analytics |
| - Sequential Numbering: document_sequences (FOR UPDATE)      |
+---------------+-------------------------------+---------------+
                |                               | HTTP JSON
                | SQL (mysql2/promise Pool)     v
                |               +-------------------------------+
                |               | Python ML Service (ml/api/)   |
                |               | FastAPI + Uvicorn             |
                |               | Pandas, NumPy, scikit-learn   |
                |               | Joblib saved models           |
                v               +-------------------------------+
+---------------------------------------------------------------+
| MySQL / MariaDB Database (InnoDB)                             |
| 17 tables (users, products, suppliers, sales, POs, ledger,    |
| daily_sales_history, forecasts, document_sequences, etc.)     |
+---------------------------------------------------------------+
```

## Key Architectural Principles
- **Transactional Integrity:** Multi-step operations (POS sales, PO goods receipts, returns, copilot PO approvals) execute inside `sql.transaction(...)` with `CHECK` constraints preventing negative stock.
- **No Fake Forecasts:** `api/forecast.js` delegates directly to `${ML_SERVICE_URL}`; if the ML service is unreachable or sales history is missing, an explicit error/unavailable state is returned.
- **Server-Side Authority:** Product prices, costs, supplier lead times, and user roles are always read from MySQL rather than trusting client payloads.
