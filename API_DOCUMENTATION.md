# API Documentation — StockWise AI

All private endpoints require a valid signed `sw_session` cookie (and CSRF `Origin`/`Referer`/`X-CSRF-Token` validation on state-changing requests).

## Node.js Backend Endpoints (`api/`)

| Endpoint | Methods | Roles | Description |
|---|---|---|---|
| `/api/auth` | `GET, POST, PUT, DELETE` | Public (`signin`/`signup`), Auth (`signout`/`reset`), `admin` (user CRUD) | Session management, user invitation, activation/deactivation |
| `/api/bootstrap` | `GET` | Public probe / Auth full state | Returns `{ authenticated: false }` when signed out; full store state when authenticated |
| `/api/categories` | `POST, PUT, DELETE` | `admin`, `manager` (`DELETE`: `admin`) | Category CRUD with in-use protection |
| `/api/products` | `POST, PUT, DELETE` | `admin`, `manager` | Product CRUD; stock edits disallowed without ledger adjustment |
| `/api/suppliers` | `POST, PUT, DELETE` | `admin`, `manager` | Supplier CRUD with lead-time & variability fields |
| `/api/inventory` | `POST` | `admin`, `manager` | Records manual adjustments, damaged stock, and opening balances in ledger |
| `/api/purchases` | `POST, PATCH, DELETE` | `POST/DELETE`: `admin, manager`; `PATCH receive`: all auth | Create PO (`Pending`), approve, partial/full receive, or cancel |
| `/api/sales` | `POST` | Auth (`admin, manager, staff`) | Atomic POS sale, invoice creation, stock deduction, ledger entry |
| `/api/returns` | `POST` | Auth (`admin, manager, staff`) | Customer return (`Restock` or `Damaged`) + refund + ledger update |
| `/api/forecast` | `GET, POST` | Auth (`POST`: `admin, manager`) | `GET` generates 7/14/30d ML forecast via Python service; `POST` retrains all models |
| `/api/replenishment` | `GET, POST` | Auth (`POST`: `admin, manager`) | Computes ROP, Safety Stock, Inv Position, Target Stock; approves/rejects POs |
| `/api/analytics` | `GET` | Auth | Dashboard KPIs, sales trends, computed ABC, slow-moving, seasonal & forecast analytics |
| `/api/reports` | `GET` | Auth | Returns columns & rows for 8 date-filtered reports (`inventory`, `sales`, `profit`, `purchase`, `supplier`, `transactions`, `forecast`, `replenishment`) |
| `/api/chat` | `GET, POST, DELETE` | `GET`: Auth; `POST/DELETE`: `admin, manager` | Grounded AI Copilot with explicit confirmation for PO & product creation |

## Python FastAPI ML Service (`ml/api/main.py`)

| Endpoint | Method | Description |
|---|---|---|
| `/health` | `GET` | Service health & engine check (`scikit-learn`) |
| `/train` | `POST` | Preprocesses sales series, trains & evaluates 3 models, saves best model via `joblib` |
| `/forecast` | `POST` | Generates 7/14/30-day predictions + 95% CI + preprocessing & test metrics |
| `/evaluate/{product_id}` | `GET` | Returns saved validation and test metrics (`MAE`, `RMSE`, `WAPE`, `Bias`) |
| `/model-info/{product_id}` | `GET` | Returns saved model metadata, version, feature list, and training date range |
