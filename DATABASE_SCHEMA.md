# Database Schema — StockWise AI (Neon PostgreSQL)

All tables are managed idempotently in `api/_lib/db.js` (`ensureSchemaAndSeed`).

| Table | Purpose | Key Columns & Constraints |
|---|---|---|
| `users` | Auth & RBAC accounts | `id`, `name`, `email` (UNIQUE), `password` (scrypt), `role` (`admin`/`manager`/`staff`), `status` (`Active`/`Inactive`) |
| `categories` | Product categories | `id` (SERIAL PK), `name` (UNIQUE), `description` |
| `suppliers` | Supplier master & lead times | `id` PK, `name`, `contact`, `email`, `city`, `lead_time` (>=1), `lead_time_std` |
| `products` | SKU master & replenishment params | `id` PK, `sku` (UNIQUE), `category_id` FK, `supplier_id` FK, `selling_price`, `cost_price`, `stock` (>=0), `reserved_stock`, `backorder_qty`, `moq`, `pack_size`, `service_level_z`, `safety_stock`, `reorder_threshold` |
| `product_suppliers` | Product-supplier mapping | `product_id` FK, `supplier_id` FK, `supplier_cost`, `lead_time_days`, `is_primary` |
| `purchase_orders` | Procurement orders | `id` PK, `product_id` FK, `supplier_id` FK, `qty` (>0), `received_qty` (>=0), `unit_cost`, `status` (`Pending`/`Approved`/`Partially Received`/`Received`/`Cancelled`), `approved_by` FK |
| `purchase_items` | Line items for POs | `purchase_order_id` FK, `product_id` FK, `qty`, `unit_cost` |
| `sales` | POS invoice headers | `id` PK, `sale_date`, `user_id` FK, `subtotal`, `discount_pct`, `tax_pct`, `total`, `profit`, `idempotency_key` (UNIQUE) |
| `sale_items` | POS invoice line items | `sale_id` FK, `product_id` FK, `qty`, `unit_price`, `unit_cost` |
| `sales_returns` | Customer returns & refunds | `id` PK, `sale_id` FK, `product_id` FK, `qty`, `condition` (`Restock`/`Damaged`), `refund_amount` |
| `inventory_transactions` | Authoritative stock ledger | `id` PK, `tx_date`, `product_id` FK, `type`, `change_qty`, `previous_balance`, `balance`, `ref`, `actor` |
| `daily_sales_history` | Daily time series for ML | `product_id` FK, `sale_date`, `units_sold`, `revenue`, `day_of_week`, `is_weekend`, `promo_flag`, `data_source`, `stockout_flag` |
| `forecasts` | Saved ML forecasts | `id` PK, `product_id` FK, `model_name`, `horizon_days`, `predicted_total`, `forecast_json` |
| `model_versions` | Measured model evaluation metrics | `model_name` (UNIQUE), `mae`, `rmse`, `wape`, `bias`, `status`, `trained_rows`, `trained_at` |
| `replenishment_decisions` | Manager/Admin PO approvals & rejections | `id` PK, `product_id` FK, `suggested_qty`, `approved_qty`, `status` (`Approved`/`Rejected`), `po_id` FK, `reason`, `decided_by` |
| `app_settings` | System configuration | `key` PK, `value` (e.g. `businessName`, `reviewPeriodDays`) |
| `chat_messages` | Persisted AI Copilot conversation | `id` PK, `role`, `content_html`, `chart_json` |
