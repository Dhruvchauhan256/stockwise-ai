# Simple Numbering Implementation Report — StockWise AI

## 1. Numbering Format Implemented
- **Product Code:** `P001`, `P002`, `P003`... (`products.sku`, old codes preserved in `products.legacy_sku`)
- **Supplier Code:** `S001`, `S002`, `S003`... (`suppliers.supplier_code` `UNIQUE`)
- **Purchase Order:** `PO001`, `PO002`, `PO003`... (`purchase_orders.po_number` `UNIQUE`)
- **Sales Invoice:** `INV001`, `INV002`, `INV003`... (`sales.invoice_number` `UNIQUE`)
- **Stock Transaction:** `TX001`, `TX002`, `TX003`... (`inventory_transactions.tx_number` `UNIQUE`)
- **Customer Return:** `RET001`, `RET002`, `RET003`... (`sales_returns.return_number` `UNIQUE`)

## 2. Database Safety & Concurrency (`api/_lib/db.js`)
- **Zero Primary/Foreign Key Changes:** All existing `id` primary keys, foreign keys, relationships, and `idempotency_key` columns were left untouched.
- **Pre-Migration Backup:** Existing MySQL records were backed up prior to running `migrateSimpleNumbering(sql)`.
- **Idempotent Migration:** Existing records (`6` products, `5` suppliers, `1` PO, `1` sale, `6` transactions) were safely backfilled with sequential display codes, and `inventory_transactions.ref` was updated to reference `P001`..`P006`, `PO001`, `INV001`, or `RET001`.
- **Concurrency-Safe Generation:** `document_sequences` table + `nextSequenceCode(txSql, docType)` uses `SELECT ... FOR UPDATE` inside `sql.transaction(...)`, preventing duplicate numbers under concurrent requests.

## 3. Application & MySQL Cleanup
- **API Endpoints Updated:** `api/products.js`, `api/suppliers.js`, `api/purchases.js`, `api/sales.js`, `api/returns.js`, `api/inventory.js`, `api/replenishment.js`, `api/reports.js`, `api/analytics.js`.
- **Frontend & Sample Data Updated:** `data.js`, `index.html`, and `app.js` now use `Product Code`, `Purchase No.`, `Invoice No.`, `Transaction No.`, `Return No.`, and `Supplier Code`, displaying `P001`, `S001`, `PO001`, `INV001`, `TX001`, and `RET001` across all views and CSV/Excel/PDF exports.
- **Obsolete Neon/PostgreSQL Cleanup:** Removed `@neon/config`, `@neon/env`, `@neondatabase/serverless` from `package.json`, deleted `neon.ts`, and updated `app.js`, `README.md`, `SYSTEM_ARCHITECTURE.md`, and `DEPLOYMENT_GUIDE.md` to reference MySQL exclusively.
