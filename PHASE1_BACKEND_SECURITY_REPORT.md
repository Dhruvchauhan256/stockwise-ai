# Phase 1 — Backend, MySQL Database & Security Report

## 1. MySQL Connection Pooling & Reliability (`api/_lib/db.js`)
- **Driver:** `mysql2/promise` exclusively (no PostgreSQL, Neon, or Prisma).
- **Pool Configuration:** `waitForConnections: true`, `connectionLimit: 10`, `queueLimit: 0`, `enableKeepAlive: true`, `keepAliveInitialDelay: 10000`, `connectTimeout: 10000`, `dateStrings: true`.
- **Parameterized Queries:** Tagged-template `sql` helper converts all interpolated values to `?` bound parameters for `pool.execute(...)`, preventing SQL injection.
- **Transactions:** `sql.transaction(...)` acquires a dedicated connection, runs `beginTransaction()`, executes all queries atomically, commits on success, and rolls back on any error.

## 2. Authentication & Role-Based Authorization (`api/_lib/security.js`, `api/auth.js`)
- **Password Hashing:** `bcryptjs` (`bcrypt.hashSync` with 10 salt rounds; `bcrypt.compareSync` verification, with seamless upgrade of any legacy `scrypt$` hashes on login).
- **JWT Sessions:** `jsonwebtoken` (`HS256`, 24-hour expiry) stored in `HttpOnly; SameSite=Lax` cookie (`sw_session`) and also supported via `Authorization: Bearer <token>`.
- **Active DB User Validation:** Every protected request re-verifies the user in MySQL (`status === 'Active'`).
- **RBAC:** Enforced on the backend via `requireAuth(req, res, sql, allowedRoles)`:
  - `admin`: Full access including user management, category/product/supplier deletes, inventory adjustments, reports, and forecasts.
  - `manager`: Analytics, forecasts, replenishment approvals, product/supplier/category management.
  - `staff`: POS billing, invoice generation, PO goods receipts, sales returns (blocked with `403` from admin/manager endpoints).

## 3. API Security, CORS, Rate Limiting & Headers (`api/_lib/security.js`, `api/_lib/http.js`)
- **CORS Protection:** `applyCors(req, res)` restricts cross-origin requests to same-origin, `CORS_ORIGINS`, or `*.vercel.app`, rejecting untrusted origins with `403`.
- **Security Headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `X-XSS-Protection: 1; mode=block`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy`, and `Strict-Transport-Security` (in production).
- **Rate Limiting:** Login brute-force protection (`5` attempts / 15 min per IP+email) and general API rate limiting (`240` req/min per IP).
- **CSRF Protection:** Double-submit `sw_csrf` cookie + `X-CSRF-Token` header + origin validation on state-changing cookie-authenticated requests.
- **Chatbot Removal:** Removed `/api/chat`, `api/chat.js`, `api/_lib/copilot.js`, `api/_lib/intent_model.js`, and all frontend chatbot UI/functions.
