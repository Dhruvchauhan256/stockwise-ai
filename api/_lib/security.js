const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const COOKIE_NAME = 'sw_session';
const CSRF_COOKIE_NAME = 'sw_csrf';
const SESSION_TTL_SEC = 60 * 60 * 24; // 24 hours
const BCRYPT_ROUNDS = 10;

// In-memory rate limiters with automatic expiry pruning
const loginAttempts = new Map();
const apiRequests = new Map();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const API_WINDOW_MS = 60 * 1000;
const MAX_API_PER_MIN = 240;

function getSecret() {
  const isProd = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
  const envSecret = process.env.JWT_SECRET || process.env.AUTH_SECRET;
  if (envSecret && envSecret.length >= 32) {
    return envSecret;
  }
  if (isProd) {
    const err = new Error('AUTH_SECRET or JWT_SECRET (minimum 32 characters) must be configured in production.');
    err.code = 'MISSING_AUTH_SECRET';
    throw err;
  }
  const seed = process.env.DATABASE_URL || process.env.POSTGRES_URL || 'stockwise-local-dev-secret-change-me';
  return crypto.createHash('sha256').update(`sw-jwt-dev:${seed}`).digest('hex');
}

function hashPassword(plain) {
  const str = String(plain || '');
  if (str.startsWith('$2a$') || str.startsWith('$2b$') || str.startsWith('$2y$')) return str;
  return bcrypt.hashSync(str, BCRYPT_ROUNDS);
}

function verifyPassword(plain, stored) {
  const s = String(stored || '');
  const p = String(plain || '');
  if (s.startsWith('$2a$') || s.startsWith('$2b$') || s.startsWith('$2y$')) {
    return bcrypt.compareSync(p, s);
  }
  // Backward compatibility for legacy scrypt$ hashes
  if (s.startsWith('scrypt$')) {
    const parts = s.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    const derived = crypto.scryptSync(p, salt, 64);
    const expected = Buffer.from(hexHash, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }
  return false;
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: Number(u.id),
    name: u.name,
    email: u.email,
    role: u.role,
    status: u.status,
    note: u.note
  };
}

function signSessionToken(user) {
  const payload = {
    id: Number(user.id),
    email: user.email,
    name: user.name,
    role: user.role
  };
  return jwt.sign(payload, getSecret(), { expiresIn: SESSION_TTL_SEC, algorithm: 'HS256' });
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    const payload = jwt.verify(token, getSecret(), { algorithms: ['HS256'] });
    if (!payload || !payload.id) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function setSessionCookie(res, user) {
  const token = signSessionToken(user);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const isProd = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
  const secureFlag = isProd ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secureFlag}`,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secureFlag}`
  ]);
  return csrfToken;
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', [
    `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`,
    `${CSRF_COOKIE_NAME}=; Path=/; SameSite=Lax; Max-Age=0`
  ]);
}

function isAllowedOrigin(origin, host) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (host && parsed.host === host) return true;
    const allowList = (process.env.CORS_ORIGINS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (allowList.includes(origin)) return true;
    if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) return true;
    return false;
  } catch {
    return false;
  }
}

function applyCors(req, res) {
  applySecurityHeaders(res);
  const origin = req.headers?.origin;
  const host = req.headers?.host;
  if (origin) {
    if (!isAllowedOrigin(origin, host)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'CORS origin not allowed.' }));
      return false;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');
    res.setHeader('Vary', 'Origin');
  }
  if ((req.method || '').toUpperCase() === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return false;
  }
  return true;
}

function verifyCsrf(req) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  // Bearer JWT API clients are immune to cookie CSRF
  const authHeader = req.headers?.authorization || '';
  if (/^Bearer\s+\S+/i.test(authHeader)) return true;

  const origin = req.headers?.origin;
  const host = req.headers?.host;
  if (origin && !isAllowedOrigin(origin, host)) return false;

  const cookies = parseCookies(req);
  const cookieCsrf = cookies[CSRF_COOKIE_NAME];
  const headerCsrf = req.headers?.['x-csrf-token'];
  if (!cookieCsrf || !headerCsrf) return false;
  const a = Buffer.from(String(cookieCsrf));
  const b = Buffer.from(String(headerCsrf));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function getAuthenticatedDbUser(req, sql) {
  const authHeader = req.headers?.authorization || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const cookies = parseCookies(req);
  const token = bearerMatch ? bearerMatch[1].trim() : cookies[COOKIE_NAME];
  const payload = verifySessionToken(token);
  if (!payload || !payload.id) return null;

  const rows = await sql`
    SELECT id, name, email, role, status, note
    FROM users
    WHERE id = ${Number(payload.id)}
  `;
  if (!rows.length || rows[0].status !== 'Active') return null;
  return sanitizeUser(rows[0]);
}

async function requireAuth(req, res, sql, allowedRoles = null, checkCsrf = true) {
  applySecurityHeaders(res);
  if (!applyCors(req, res)) return null;

  const apiLimit = checkApiRateLimit(req);
  if (!apiLimit.allowed) {
    res.statusCode = 429;
    res.setHeader('Retry-After', String(apiLimit.retrySec));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'Too many requests. Please slow down.' }));
    return null;
  }

  const user = await getAuthenticatedDbUser(req, sql);
  if (!user) {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'Authentication required or account inactive. Please sign in.' }));
    return null;
  }
  if (checkCsrf && !verifyCsrf(req)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: 'CSRF validation failed.' }));
    return null;
  }
  if (Array.isArray(allowedRoles) && !allowedRoles.includes(user.role)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: `Forbidden: requires ${allowedRoles.join(' or ')} role.` }));
    return null;
  }
  return user;
}

function pruneAttempts() {
  const now = Date.now();
  for (const [k, v] of loginAttempts.entries()) {
    if (now - v.firstAt > WINDOW_MS) loginAttempts.delete(k);
  }
  for (const [k, v] of apiRequests.entries()) {
    if (now - v.firstAt > API_WINDOW_MS) apiRequests.delete(k);
  }
}

function getClientKey(req, email = '') {
  const ip = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'local';
  return `${ip}:${String(email).toLowerCase()}`;
}

function checkApiRateLimit(req) {
  pruneAttempts();
  const key = getClientKey(req, 'api');
  const now = Date.now();
  const cur = apiRequests.get(key);
  if (!cur || now - cur.firstAt > API_WINDOW_MS) {
    apiRequests.set(key, { count: 1, firstAt: now });
    return { allowed: true };
  }
  cur.count++;
  if (cur.count > MAX_API_PER_MIN) {
    const retrySec = Math.ceil((API_WINDOW_MS - (now - cur.firstAt)) / 1000);
    return { allowed: false, retrySec: Math.max(1, retrySec) };
  }
  return { allowed: true };
}

function checkRateLimit(req, email = '') {
  pruneAttempts();
  const key = getClientKey(req, email);
  const ipKey = getClientKey(req, '*');
  for (const k of [key, ipKey]) {
    const entry = loginAttempts.get(k);
    const limit = k === ipKey ? MAX_ATTEMPTS * 3 : MAX_ATTEMPTS;
    if (entry && entry.count >= limit) {
      const retrySec = Math.ceil((WINDOW_MS - (Date.now() - entry.firstAt)) / 1000);
      return { allowed: false, retrySec: Math.max(1, retrySec) };
    }
  }
  return { allowed: true };
}

function recordFailedLogin(req, email = '') {
  const now = Date.now();
  for (const k of [getClientKey(req, email), getClientKey(req, '*')]) {
    const cur = loginAttempts.get(k);
    if (!cur || now - cur.firstAt > WINDOW_MS) {
      loginAttempts.set(k, { count: 1, firstAt: now });
    } else {
      cur.count++;
    }
  }
}

function clearFailedLogins(req, email = '') {
  loginAttempts.delete(getClientKey(req, email));
}

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdn.plot.ly; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' https://cdn.jsdelivr.net https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self';"
  );
}

module.exports = {
  hashPassword,
  verifyPassword,
  sanitizeUser,
  signSessionToken,
  verifySessionToken,
  getAuthenticatedDbUser,
  setSessionCookie,
  clearSessionCookie,
  applyCors,
  verifyCsrf,
  requireAuth,
  checkRateLimit,
  checkApiRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  applySecurityHeaders
};
