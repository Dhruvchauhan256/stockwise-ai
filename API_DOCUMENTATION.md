# StockWise AI — API Documentation

All private endpoints require a valid `HttpOnly` `sw_session` cookie (with `X-CSRF-Token` on state-changing methods) or `Authorization: Bearer <jwt>` header, and enforce backend RBAC + PostgreSQL rate limiting (`240 req/min`).

| Endpoint | Methods | Roles | Description |
|---|---|---|---|
| `/api/bootstrap` | `GET`, `POST` | Public (`GET` unauth) / `admin` (`POST`) | Hydrates authenticated workspace state or returns `demoUsers` when `DEMO_MODE` is enabled. |
| `/api/auth` | `POST`, `PUT`, `DELETE` | Public (`signin`/`signup`/`signout`), `admin` (`invite`/`PUT`/`DELETE`) | `bcryptjs` + JWT auth, credential reset, user management, shared `rate_limits` (`429` after 5 failed attempts), `audit_logs`. |
| `/api/categories` | `GET`, `POST`, `PUT`, `DELETE` | `admin`, `manager`, `staff` (`GET`); `admin`, `manager` (`POST`/`PUT`/`DELETE`) | Category CRUD with product/stock rollups. |
| `/api/products` | `GET`, `POST`, `PUT`, `DELETE` | `admin`, `manager`, `staff` (`GET`); `admin`, `manager` (`POST`/`PUT`); `admin` (`DELETE`) | Product CRUD with automatic `P###` code generation and ledger-enforced stock guard. |
| `/api/suppliers` | `GET`, `POST`, `PUT`, `DELETE` | `admin`, `manager`, `staff` (`GET`); `admin`, `manager` (`POST`/`PUT`); `admin` (`DELETE`) | Supplier directory, lead times, and PO history. |
| `/api/purchases` | `POST`, `PATCH`, `DELETE` | `admin`, `manager`, `staff` (`PATCH` receive); `admin`, `manager` (`POST`/`PATCH` cancel); `admin` (`DELETE`) | PO creation (`PO###`), atomic goods receipt, and cancellation. |
| `/api/sales` | `POST` | `admin`, `manager`, `staff` | Row-locked (`FOR UPDATE`) atomic POS checkout (`INV###`), stock deduction, `daily_sales_history`, and `TX###` ledger. |
| `/api/returns` | `POST` | `admin`, `manager`, `staff` | Row-locked (`FOR UPDATE`) atomic customer returns (`RET###`), `Restock`/`Damaged` handling, and over-return prevention. |
| `/api/inventory` | `POST` | `admin`, `manager`, `staff` | Atomic stock adjustments (`TX###`) with negative-stock prevention. |
| `/api/forecast` | `GET`, `POST` | `admin`, `manager`, `staff` (`GET`); `admin`, `manager` (`POST`) | `7/14/30`-day Scikit-learn forecasts using durable `ml_artifacts` + full retraining. |
| `/api/replenishment` | `GET`, `POST` | `admin`, `manager`, `staff` (`GET`); `admin`, `manager` (`POST`) | Reorder Point, Inventory Position, Target Stock, and PO approval/rejection. |
| `/api/analytics` | `GET` | `admin`, `manager`, `staff` | Dynamic KPIs, sales trends, ABC Pareto, slow-moving stock, and model metrics. |
| `/api/reports` | `GET` | `admin`, `manager`, `staff` | Live reports (`sales`, `inventory`, `purchase`, `product_performance`, `low_stock`, `profit`, `forecast`) with date filters. |
