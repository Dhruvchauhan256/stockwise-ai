# MySQL Database Documentation — StockWise AI

## 1. Engine & Driver
- **Database:** MySQL / MariaDB (`InnoDB`, `utf8mb4` charset)
- **Driver:** `mysql2/promise` (`api/_lib/db.js`)
- **Connection Env Vars:** `MYSQL_URL` or `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`

## 2. Schema & Foreign Keys
1. `users` (`id` PK, `email` UNIQUE, `password` bcrypt, `role`, `status`)
2. `categories` (`id` PK, `name` UNIQUE, `description`)
3. `suppliers` (`id` PK, `name`, `contact`, `email`, `lead_time`, `lead_time_std`, `city`, `is_active`)
4. `products` (`id` PK, `sku` UNIQUE, `category_id` FK -> `categories(id)`, `supplier_id` FK -> `suppliers(id)`, `selling_price`, `cost_price`, `stock`, `reserved_stock`, `backorder_qty`, `moq`, `pack_size`, `service_level_z`, `safety_stock`, `reorder_threshold`, `is_active`)
5. `product_suppliers` (`product_id` FK, `supplier_id` FK, UNIQUE `(product_id, supplier_id)`)
6. `purchase_orders` (`id` PK, `product_id` FK, `supplier_id` FK, `approved_by` FK -> `users(id)`, `qty`, `received_qty`, `unit_cost`, `status`, `po_date`, `idempotency_key` UNIQUE)
7. `purchase_items` (`id` PK, `purchase_order_id` FK -> `purchase_orders(id)`, `product_id` FK)
8. `sales` (`id` PK, `sale_date`, `user_id` FK -> `users(id)`, `subtotal`, `discount_pct`, `tax_pct`, `total`, `profit`, `idempotency_key` UNIQUE)
9. `sale_items` (`id` PK, `sale_id` FK -> `sales(id)`, `product_id` FK)
10. `sales_returns` (`id` PK, `sale_id` FK, `product_id` FK, `processed_by` FK)
11. `inventory_transactions` (`id` PK, `tx_date`, `product_id` FK, `type`, `change_qty`, `previous_balance`, `balance`, `ref`, `actor`, `user_id`)
12. `daily_sales_history` (`id` PK, `product_id` FK, `sale_date`, UNIQUE `(product_id, sale_date)`, `units_sold`, `revenue`, `is_weekend`, `promo_flag`, `data_source`, `stockout_flag`)
13. `forecasts` (`id` PK, `product_id` FK, `model_name`, `horizon_days`, `predicted_total`, `forecast_json`)
14. `replenishment_decisions` (`id` PK, `product_id` FK, `po_id` FK, `status`, `decided_by`)
15. `model_versions` (`id` PK, `model_name` UNIQUE, `mae`, `rmse`, `wape`, `bias`, `status`, `trained_rows`)
16. `app_settings` (`key` PK, `value`)

## 3. Verified Performance Indexes (`information_schema.statistics`)
- `idx_products_cat` on `products(category_id)`
- `idx_products_sup` on `products(supplier_id)`
- `idx_products_active` on `products(is_active, status)`
- `idx_po_prod_status` on `purchase_orders(product_id, status)`
- `idx_po_sup` on `purchase_orders(supplier_id)`
- `idx_sales_date` on `sales(sale_date)`
- `idx_sale_items_sale` on `sale_items(sale_id)`
- `idx_sale_items_prod` on `sale_items(product_id)`
- `idx_inv_tx_prod_date` on `inventory_transactions(product_id, tx_date)`
- `idx_dsh_prod_date` on `daily_sales_history(product_id, sale_date)`
- `idx_forecasts_prod_created` on `forecasts(product_id, created_at)`
- `idx_rep_dec_prod` on `replenishment_decisions(product_id, decided_at)`
