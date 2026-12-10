# StockWise AI — Deployment Guide

## 1. Prerequisites
- **Database:** Neon Serverless PostgreSQL (`DATABASE_URL` with `?sslmode=require`).
- **Node.js:** v20+ (`npm install`).
- **Python ML:** Python 3.11+ (`ml/requirements.txt`).

## 2. Required Environment Variables
| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | Neon PostgreSQL connection string (`postgresql://...?sslmode=require`) |
| `AUTH_SECRET` | Yes (Prod) | Random secret (>=32 characters) for `HS256` JWT session cookies |
| `ML_SERVICE_URL` | Auto on Vercel | Internal URL of FastAPI `ml` service (injected by `vercel.json` binding) |
| `DEMO_MODE` | No (`false` in prod) | Disabled by default in production; set `true` only for demo sandboxes |

## 3. Vercel Services Deployment (`vercel.json`)
`vercel.json` deploys two services in a single Vercel project:
- **`app`** (`root: "."`, `runtime: "node"`, `entrypoint: "server.js"`): Exposed publicly at `/(.*)` with `ML_SERVICE_URL` service binding to `ml`.
- **`ml`** (`root: "ml"`, `framework: "fastapi"`, `entrypoint: "api/main.py"`): Private internal service (no public rewrite).

### Steps
1. Merge `feat/production-hardening` into `main` and push to GitHub.
2. Import the repository on Vercel with **Application Preset: Services** (auto-detected from `vercel.json`).
3. Add `DATABASE_URL` and `AUTH_SECRET` in **Settings → Environment Variables** (do **not** manually set `ML_SERVICE_URL`).
4. Deploy and verify `/api/bootstrap`, sign-in, and `/api/forecast`.
