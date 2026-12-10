# StockWise AI — Comprehensive Project Audit (`PROJECT_AUDIT.md`)

**Audit Date:** 2026-12-10  
**Project Root:** `C:\Users\DHRUV HARISH CHAUHAN\.gemini\antigravity\scratch\stockwise-ai-ui`  
**Stack:** HTML5, CSS3, Vanilla JavaScript (ES6+), Bootstrap 5.3.3, Plotly.js 2.35.2, Node.js Serverless APIs, Neon Serverless PostgreSQL (`@neondatabase/serverless`), Google Gemini (`gemini-3.5-flash-lite`)

---

## 1. Existing Architecture

* **Frontend (`index.html`, `styles.css`, `app.js`, `data.js`):**
  * Single-Page Application (SPA) using Bootstrap 5 + Plotly.js loaded via CDN.
  * `app.js` manages client state (`state`, `saleCart`, `currentView`, `dbConnected`), renders 11 views, and communicates with `/api/*` using `fetch` with `credentials: 'same-origin'`.
  * `data.js` holds `INITIAL_STATE` used only as a local fallback if the backend is offline or `DATABASE_URL` is missing.
* **Local Development Server (`server.js`) & Legacy (`server.ps1`):**
  * `server.js` loads `.env.local` / `.env`, serves static files with security headers, and routes `/api/*` to the exact same handler modules used by Vercel Serverless Functions.
  * `server.ps1` is a legacy PowerShell static HTTP server (no `/api/*` routing) that can conflict if left running on port `8090`.
* **Backend (`api/*.js` & `api/_lib/*.js`):**
  * `api/bootstrap.js`, `api/auth.js`, `api/products.js`, `api/suppliers.js`, `api/purchases.js`, `api/sales.js`, `api/forecast.js`, `api/chat.js`.
  * Shared libraries: `api/_lib/db.js` (Neon schema, seeding, state loader), `api/_lib/security.js` (`scrypt`, HMAC-SHA256 cookies, RBAC, rate limiting, CSP/security headers), `api/_lib/forecast.js` (ML engine), `api/_lib/copilot.js` (Gemini + deterministic copilot), `api/_lib/intent_model.js` (Naive Bayes classifier), `api/_lib/http.js` (JSON/header helpers).
* **Database & Deployment (`neon.ts`, `vercel.json`, `package.json`):**
  * Neon Serverless PostgreSQL via HTTP (`neon(url)`).
  * `vercel.json` sets `maxDuration: 30` for `bootstrap.js`, `forecast.js`, and `chat.js`, plus HTTP security headers.

---

## 2. Existing Features & Implementation Status

### Navigation, Views & Modals (`index.html`)
| View ID | Sidebar Label | Roles (`data-roles`) | Status |
|---|---|---|---|
| `view-dashboard` | Dashboard & Alerts | `admin,staff,manager` | **Partial** — KPIs & Low-Stock table live; Forecast chart uses hardcoded array |
| `view-products` | Products & Categories | `admin,staff,manager` | **Complete** — Search, category filter, Add (`#addProductModal`), Edit (`#editProductModal`), Delete |
| `view-suppliers` | Suppliers | `admin,manager` | **Complete** — Cards, Add (`#addSupplierModal`), Edit (`#editSupplierModal`), Delete |
| `view-purchases` | Purchases & Stock Receipts | `admin,staff,manager` | **Complete** — Create PO (`#createPoModal`), Receive Stock, Cancel/Delete Pending PO |
| `view-sales` | Sales, Billing & Stock Deduction | `admin,staff` | **Complete** — POS cart, stock check, atomic-intent deduction, invoice history |
| `view-transactions` | Inventory Transaction Ledger | `admin,staff,manager` | **Complete** — Filter by type (`Sale`, `Purchase Receipt`, `Return`) |
| `view-forecasting` | AI Demand Forecasting | `admin,manager` | **Complete** — Calls `/api/forecast`, Plotly CI bands, model benchmark comparison |
| `view-replenishment` | Replenishment Engine | `admin,manager` | **Complete** — Protection-period ROP, Target Stock, 1-click `Approve & Create PO` |
| `view-analytics` | ABC & Seasonal Analytics | `admin,manager` | **Partial** — Seasonal chart live if DB has history; ABC & Inventory Health computed client-side |
| `view-reports` | Reports & Exports | `admin,manager` | **Complete** — CSV downloads (Inventory, Sales, Benchmarks) + `window.print()` |
| `view-users` | Users & Role Management | `admin` | **Complete** — Invite (`#addUserModal`), Edit (`#editUserModal` incl. password), Delete |
| `authOverlay` | Sign In / Sign Up / Reset | Public | **Partial** — Sign In, Demo Login, Sign Up work; Reset Login tab requires existing session on backend |

*(Note: `#view-chat` / Ask StockWise AI was removed from `index.html` and `app.js`, though `api/chat.js`, `api/_lib/copilot.js`, and `api/_lib/intent_model.js` still exist on the backend.)*

---

## 3. PostgreSQL Database Schema (`api/_lib/db.js`)

| Table | Key Columns & Constraints | Relationships |
|---|---|---|
| `app_settings` | `key TEXT PK`, `value TEXT` | Stores `businessName`, `reviewPeriodDays` |
| `users` | `id BIGSERIAL PK`, `name`, `email UNIQUE`, `password` (`scrypt$...`), `role`, `status`, `note` | Referenced logically by invoices/actions |
| `suppliers` | `id TEXT PK`, `name`, `contact`, `email`, `lead_time INT`, `city` | Parent of `products`, `purchase_orders` |
| `products` | `id TEXT PK`, `sku UNIQUE`, `name`, `category`, `supplier_id FK`, `selling_price`, `cost_price`, `stock`, `buffer_days`, `avg_daily_demand`, `history_days`, `abc_class`, `days_since_last_sale`, `model_used` | References `suppliers(id)` |
| `daily_sales_history` | `id SERIAL PK`, `product_id FK (CASCADE)`, `sale_date DATE`, `units_sold`, `revenue`, `promo_flag`, `day_of_week`, `is_weekend`, `UNIQUE(product_id, sale_date)` | References `products(id)` |
| `purchase_orders` | `id TEXT PK`, `product_id FK`, `supplier_id FK`, `qty`, `unit_cost`, `status`, `po_date`, `created_at` | References `products(id)`, `suppliers(id)` |
| `sales` | `id TEXT PK`, `sale_date`, `user_name`, `total`, `profit`, `created_at` | Parent of `sale_items` |
| `sale_items` | `id SERIAL PK`, `sale_id FK (CASCADE)`, `product_id FK`, `product_name`, `qty`, `unit_price`, `unit_cost` | References `sales(id)`, `products(id)` |
| `transactions` | `id TEXT PK`, `tx_date`, `product_id FK`, `type`, `change_qty`, `balance`, `ref`, `actor`, `created_at` | References `products(id)` |
| `model_benchmarks` | `model_name TEXT PK`, `mae`, `rmse`, `wape`, `bias`, `status`, `trained_at` | Global ML evaluation metrics |
| `chat_messages` | `id SERIAL PK`, `role`, `content_html`, `chart_json`, `created_at` | Persisted chat history |

---

## 4. API Endpoint Documentation

| Endpoint | Methods | Auth / Roles | Database Operations |
|---|---|---|---|
| `/api/bootstrap` | `GET`, `POST` | `GET`: Public (returns `demoUsers` only if unauth; full state if auth)<br>`POST` (`reset`): `admin` | Ensures schema, upgrades plaintext passwords, loads all tables or truncates & re-seeds |
| `/api/auth` | `POST`, `PUT`, `DELETE` | `signin`/`signup`/`demo`/`signout`: Public<br>`reset`: Auth (`self` or `admin`)<br>`invite`/`PUT`/`DELETE`: `admin` | Authenticates via `scrypt`, issues `sw_session` cookie, manages `users` & `app_settings` |
| `/api/products` | `POST`, `PUT`, `DELETE` | `POST`/`PUT`: `admin, manager`<br>`DELETE`: `admin` | Inserts/updates `products`; `DELETE` hard-deletes dependent `sale_items`, `transactions`, `purchase_orders`, then `products` |
| `/api/suppliers` | `POST`, `PUT`, `DELETE` | `POST`/`PUT`: `admin, manager`<br>`DELETE`: `admin` | Inserts/updates `suppliers`; blocks delete if linked `products` exist |
| `/api/purchases` | `POST`, `PATCH`, `DELETE` | `POST`: `admin, manager`<br>`PATCH`: `admin, manager, staff`<br>`DELETE`: `admin` | Creates Pending PO; receives PO (increments `products.stock` + logs `transactions`); deletes PO |
| `/api/sales` | `POST` | `admin, manager, staff` | Validates stock, inserts `sales` & `sale_items`, deducts `products.stock`, upserts `daily_sales_history`, inserts `transactions` |
| `/api/forecast` | `GET`, `POST` | `GET`: `admin, manager, staff`<br>`POST`: `admin, manager` | `GET`: queries `daily_sales_history` & runs `forecastProduct`; `POST`: retrains all models & updates `model_benchmarks` |
| `/api/chat` | `POST`, `DELETE` | **UNPROTECTED (Bug/Vulnerability)** | Executes AI copilot queries (including `POST` product/PO creation & `TRUNCATE chat_messages`), calls Gemini API |

---

## 5. Mock Data, Hardcoded Values & Approximations

1. **Dashboard Forecast Chart (`app.js:887-889`):** `dashboardForecastChart` renders hardcoded arrays (`[62, 68, 59, 74, 71, 89, 82]` and `[64, 66, 63, 72, 73, 86, 84]`) instead of querying real `daily_sales_history` / ML predictions.
2. **Dashboard "Today's Revenue" (`app.js:859-860`):** Sums `state.sales` across *all* dates rather than filtering to today's date.
3. **Analytics Fallback (`app.js:1443-1444`):** Falls back to hardcoded `['Jul'..'Dec']` `[1850..2410]` when `state.seasonalSeries` is empty.
4. **Offline Fallback (`data.js`):** Contains `INITIAL_STATE` mock dataset with legacy plaintext demo strings (only used when API is unreachable).
5. **New Product Default Velocity (`api/products.js` & `app.js`):** New products default to `avgDailyDemand = 3.0`, `bufferDays = 2`, `abcClass = 'C'` until sales history accumulates.

---

## 6. Critical Bugs & Database Consistency Issues

1. **Non-Atomic Multi-Step Writes (`api/sales.js`, `api/purchases.js`):**
   * `neon()` executes each `await sql\`...\`` over HTTP in auto-commit mode. If an error occurs midway through `completeSale` or `receivePo`, earlier `UPDATE products` stock changes are **not rolled back**, causing inventory/ledger drift. Needs `sql.transaction([...])`.
2. **Hard Delete of Products Breaks Historical Invoices (`api/products.js`):**
   * `DELETE /api/products` deletes rows from `sale_items` and `transactions` before deleting `products`, leaving parent `sales` invoices with `total`/`profit` that no longer match `sale_items`. Should use soft-delete (`is_active = FALSE`) instead.
3. **Unauthenticated Login-Screen "Reset Login" Tab (`app.js` vs `api/auth.js`):**
   * `POST /api/auth` (`action: 'reset'`) requires `requireAuth()`, so clicking **Reset Login** while signed out fails with `401`.
4. **UI Role Mismatch (`app.js`):**
   * `renderProducts()` and `renderPurchases()` render Edit/Delete buttons for `staff` even though the backend rejects them with `403`.
5. **Hardcoded `PO-2026-` Prefix (`api/purchases.js`):**
   * PO IDs hardcode `2026` instead of `new Date().getFullYear()`.
6. **Stale `avg_daily_demand` / `abc_class` After Live Sales:**
   * `POST /api/sales` updates `daily_sales_history`, but does not recompute `avg_daily_demand` or `abc_class` until `POST /api/forecast` is manually triggered.

---

## 7. Security Vulnerabilities

1. **`/api/chat` Has No Authentication or RBAC (CRITICAL):**
   * `api/chat.js` does not call `requireAuth()`. Any unauthenticated caller can:
     * `DELETE /api/chat` to wipe `chat_messages`,
     * `POST /api/chat` to consume `GEMINI_API_KEY` quota, read store data via Gemini prompt context, or trigger `auto_reorder` / `executeApproveProduct` writes.
   * **Fix:** Either add `requireAuth(req, res, ['admin', 'manager'])` or remove `api/chat.js` if chat is permanently retired.
2. **In-Memory Rate Limiter on Serverless (`api/_lib/security.js`):**
   * `loginAttempts` is stored in a per-instance `Map`, which resets on Vercel cold starts and is not shared across concurrent serverless lambdas.
3. **Demo Login Enabled by Default (`DEMO_MODE !== 'false'`):**
   * Allows passwordless 1-click login unless `DEMO_MODE="false"` is explicitly configured in production env vars.
4. **CSP `'unsafe-inline'` (`api/_lib/security.js`):**
   * Inline `onclick="..."` handlers in `index.html` require `'unsafe-inline'` in `script-src`.
5. **Role Switcher Dropdown in Topbar (`index.html`):**
   * Triggers `requestRoleSwitch()` which signs the user out, though the UI could clarify that it's a role-switch sign-out rather than instant impersonation.

---

## 8. Forecasting Algorithm Audit (`api/_lib/forecast.js`)

* **Implementation Type:** **Genuine, pure-JavaScript ML implementations** (no external Python/C++ dependencies, serverless-safe):
  * **Feature Engineering (`buildFeatureRows`):** 10 features (`day_of_week`, `is_weekend`, `promo_flag`, `lag1`, `lag7`, `lag14`, `roll7`, `roll30`, `momentum`, `trendIdx`).
  * **Moving Average:** Blends 60% `roll7` + 40% recent window mean. Used automatically for `<14 days` cold-start SKUs.
  * **Random Forest Regressor:** 28 bootstrap-sampled decision trees (`maxDepth = 3`, ~72% feature subsampling, deterministic PRNG).
  * **Gradient Boosting (XGBoost-style):** 36 sequential residual regression trees (`maxDepth = 3`, learning rate `0.16`).
  * **Evaluation:** Walk-forward holdout split (last 14 days or 15% of history) computing real **MAE, RMSE, WAPE, and Bias**, selecting lowest RMSE as primary.
* **Limitations:**
  * Future recursive steps hardcode `promo_flag = 0` and do not incorporate holiday calendars.
  * No hyperparameter tuning or `POST /api/forecast` UI button in `view-forecasting` to trigger full-catalog retraining on demand.

---

## 9. Missing Modules vs. Professional Inventory & Forecasting App

1. **Atomic Database Transactions** (`sql.transaction`) for POS sales and PO receipts.
2. **Sales Return / Credit Note & Stock Adjustment** UI (Return / Damage / Audit count adjustment — `transactions.type = 'Return'` exists in seed data but has no UI).
3. **Soft-Delete / Product Archival** (`is_active` flag) to preserve historical invoice & ledger integrity.
4. **CSV / Excel Bulk Import** for Products and Historical Daily Sales (`daily_sales_history`).
5. **Real-Time Dashboard Forecast & Date-Filtered KPIs** (today's revenue vs. 7-day/30-day revenue).
6. **Supplier PO Email / PDF Export & Partial PO Receiving**.
7. **Low-Stock Email / Webhook Alerts & Automated Retraining Trigger**.

---

## 10. Dependencies, Build & Environment Audit

* **`package.json`:** Minimal and clean (`@neondatabase/serverless`, `dotenv`, `@neon/config`, `@neon/env`). `"build"` runs `node --check` across all 16 JS files.
* **Environment Variables:** `DATABASE_URL` (or `POSTGRES_URL` / `NEON_DATABASE_URL`), `GEMINI_API_KEY`, optional `AUTH_SECRET`, `DEMO_MODE`, `PORT`. Properly excluded via `.gitignore` (`.env`, `.env.local`, `.vercel`, `node_modules/`).
* **`vercel.json`:** Configures 30s timeouts and security headers.

---

## 11. Module Dependencies & Recommended Development Sequence

### Module Dependency Graph
```text
security.js ──▶ http.js ──▶ All API Routes
     │                           │
     ▼                           ▼
   db.js ◀──────────────── forecast.js
     │
     ▼
Neon PostgreSQL ◀── app.js (Frontend Views & Modals)
```

### Recommended Development Sequence
1. **Phase 1 — Security & Integrity Fixes (Immediate):**
   * Protect or retire `/api/chat` (`requireAuth`).
   * Wrap `api/sales.js` and `api/purchases.js` writes in `sql.transaction()`.
   * Switch `DELETE /api/products` to soft-delete (`is_active`) and hide `admin`/`manager`-only buttons from `staff` in `app.js`.
2. **Phase 2 — Live Dashboard & Operational Completeness:**
   * Replace hardcoded `dashboardForecastChart` data with live Neon `daily_sales_history` + ML predictions; filter "Today's Revenue" by date.
   * Add **Sales Return / Stock Adjustment** modal and **Retrain All Models** button in `view-forecasting`.
3. **Phase 3 — Data Ingestion & Production Polish:**
   * Add CSV upload for `products` and `daily_sales_history`.
   * Remove legacy `server.ps1` and set `AUTH_SECRET` + `DEMO_MODE="false"` for Vercel deployment.
