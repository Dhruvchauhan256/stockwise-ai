# Deployment Guide — StockWise AI

## 1. Environment Variables
Set the following environment variables in production (never commit `.env` to Git):

| Variable | Required | Description |
|---|---|---|
| `MYSQL_URL` | Yes | Cloud MySQL connection string (`mysql://user:pass@host:port/db`) |
| `AUTH_SECRET` | Yes | Random secret (`>= 32` characters) for signing `HS256` JWT session cookies |
| `ML_SERVICE_URL` | Yes | Public/internal HTTPS URL of the deployed Python FastAPI ML service |

## 2. Deploy Cloud MySQL
1. Provision a Cloud MySQL database (e.g., TiDB Cloud, Aiven for MySQL, or Railway MySQL) and copy `MYSQL_URL`.
2. Schema migrations and `document_sequences` run idempotently on first request via `ensureSchemaAndSeed(false)` in `api/_lib/db.js`.

## 3. Deploy Python FastAPI ML Service (`ml/`)
Deploy `ml/Dockerfile` (or `ml/Procfile`) to **Render**, **Railway**, **Fly.io**, or **Google Cloud Run**:
- Build from repository root using `ml/Dockerfile` (exposes port `8001`).
- Verify `GET https://<ml-service-url>/health` returns `{"ok":true,"service":"stockwise-ml-fastapi","engine":"scikit-learn"}`.

## 4. Deploy Frontend & Node.js APIs on Vercel
1. Connect the repository to **Vercel** (`vercel.json` is preconfigured with 30s function timeouts and security headers).
2. Add `MYSQL_URL`, `AUTH_SECRET`, and `ML_SERVICE_URL` in **Vercel Project Settings -> Environment Variables**.
3. Deploy via `vercel --prod` (or Git push).
4. Open the deployed URL, sign in as Admin, and verify Dashboard, POS, Forecasting, Replenishment, Analytics, and Reports.
