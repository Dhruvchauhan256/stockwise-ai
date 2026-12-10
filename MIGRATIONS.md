# StockWise AI — Database Migrations & Schema Documentation

## Overview
All migrations in [api/_lib/db.js](file:///C:/Users/DHRUV%20HARISH%20CHAUHAN/.gemini/antigravity/scratch/stockwise-ai-ui/api/_lib/db.js) (`runSafeMigrations`) are **idempotent and non-destructive**. Existing records are preserved on every startup or deployment.

## 15-Table Production Schema

1. **`users`** — Accounts (`admin`, `manager`, `staff`), `Active`/`Inactive` status, `scrypt` password hashes, timestamps.
2. **`categories`** — Normalized product categories (`id`, `name UNIQUE`, `description`).
3. **`suppliers`** — Vendor directory (`id`, `name`, `contact`, `email`, `lead_time >= 1`, `city`, `is_active`).
4. **`products`** — Catalog (`id`, `sku UNIQUE`, `category_id FK`, `supplier_id FK`, price/stock `CHECK >= 0`, `abc_class IN ('A','B','C')`, `is_active` soft-delete).
5. **`product_suppliers`** — Many-to-many supplier mapping (`UNIQUE(product_id, supplier_id)`).
6. **`purchase_orders`** — PO lifecycle (`Pending`, `Approved`, `Received`, `Cancelled`) with `approved_by FK -> users(id)`.
7. **`purchase_items`** — Line items for each purchase order (`purchase_order_id FK CASCADE`, `product_id FK`).
8. **`sales`** — POS invoices (`id`, `sale_date`, `user_id FK -> users(id)`, `total >= 0`, `profit`).
9. **`sale_items`** — Historical price/cost snapshots (`sale_id FK CASCADE`, `product_id FK`, `qty > 0`).
10. **`inventory_transactions`** — Audit ledger (`Sale`, `Purchase Receipt`, `Return`, `Adjustment`, `balance >= 0`).
11. **`daily_sales_history`** — Time-series training table (`UNIQUE(product_id, sale_date)`).
12. **`forecasts`** — Persisted ML forecast runs (`product_id FK`, `model_name`, `horizon_days`, `predicted_total`, `forecast_json`).
13. **`model_versions`** — Evaluated ML model metrics (`model_name UNIQUE`, `mae`, `rmse`, `wape`, `bias`, `status`, `trained_rows`).
14. **`app_settings`** — Key-value store configuration (`businessName`, `reviewPeriodDays`).
15. **`chat_messages`** — Persisted AI copilot history (`role IN ('user','assistant')`, `content_html`, `chart_json`).

## Safe Backfills & Non-Destructive Upgrades
* Legacy `transactions` rows are copied into `inventory_transactions` using `INSERT ... ON CONFLICT (id) DO NOTHING`.
* Legacy `model_benchmarks` rows are copied into `model_versions` using `INSERT ... ON CONFLICT (model_name) DO NOTHING`.
* Distinct `products.category` values are backfilled into `categories` and linked via `products.category_id`.
* Existing `products` ↔ `suppliers` links are backfilled into `product_suppliers`.
* Existing `purchase_orders` are backfilled into `purchase_items`.
* Any legacy plaintext `users.password` rows are automatically upgraded in-place to salted `scrypt$` hashes.

## Atomic Transactions
* `POST /api/sales` executes invoice creation, `sale_items` insertion, `products.stock` deduction, `daily_sales_history` upsert, and `inventory_transactions` logging inside a single `sql.transaction([...])`.
* `POST /api/purchases` (`purchase_orders` + `purchase_items`) and `PATCH /api/purchases` (`receive`: `purchase_orders` + `products.stock` + `inventory_transactions`) execute inside `sql.transaction([...])`.
