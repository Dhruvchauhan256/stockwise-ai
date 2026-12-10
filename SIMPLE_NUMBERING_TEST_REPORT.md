# Simple Numbering Test Report — StockWise AI

## 1. Build Check
- **`npm run build`**: Passed (`node --check` on `server.js`, `app.js`, and all `api/*.js` & `api/_lib/*.js` files).

## 2. Automated Verification (`verify_simple_numbering.js` — 8/8 Passed)

| Test Case | Result | Observed Output |
|---|---|---|
| Existing Records Migration (PKs Preserved) | PASS | `Products=6` (`P001`..`P006`, `legacy_sku` preserved), `Suppliers=5` (`S001`..`S005`), `POs=1` (`PO001`), `Sales=1` (`INV001`), `Txs=6` (`TX001`..`TX006`) |
| Concurrent Product Creation (3 parallel POSTs) | PASS | Generated 3 distinct sequential codes `P007`, `P008`, `P009` with zero collisions |
| Duplicate Code Prevention | PASS | `POST /api/products` with duplicate `P007` returned `409` |
| Supplier Auto-Code | PASS | Created supplier with `S006` |
| Purchase Order & Receipt Codes | PASS | Created `PO002`; receipt created `TX010` with `ref=PO002` |
| Sales Invoice & Transaction Codes | PASS | Created `INV002`; stock deduction created `TX011` with `ref=INV002` |
| Customer Return & Transaction Codes | PASS | Created `RET001`; restock created `TX012` with `ref=RET001` |
| Bootstrap & Reports Display Codes | PASS | `/api/bootstrap` and `inventory`, `sales`, `purchase`, `supplier`, `transactions` reports returned simple display codes |

*(Temporary test rows were cleaned up and `document_sequences` counters were restored to match the real MySQL dataset.)*
