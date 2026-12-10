const { ensureSchemaAndSeed } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError, applyCors } = require('./_lib/http');
const {
  hashPassword,
  verifyPassword,
  sanitizeUser,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  checkRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  isDemoModeEnabled,
  logAuditEvent
} = require('./_lib/security');

module.exports = async function handler(req, res) {
  try {
    if (!applyCors(req, res)) return;
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'DELETE') {
      const actor = await requireAuth(req, res, sql, ['admin']);
      if (!actor) return;

      const url = new URL(req.url, 'http://localhost');
      const body = await readJsonBody(req).catch(() => ({}));
      const id = Number(url.searchParams.get('id') || body.id);
      if (!id) {
        return sendJson(res, 400, { ok: false, error: 'User ID is required.' });
      }
      if (id === actor.id) {
        return sendJson(res, 400, { ok: false, error: 'Cannot delete the currently signed-in admin.' });
      }
      await sql`DELETE FROM users WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deletedId: id });
    }

    if (req.method === 'PUT') {
      const actor = await requireAuth(req, res, sql, ['admin']);
      if (!actor) return;

      const body = await readJsonBody(req);
      const id = Number(body.id);
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const role = String(body.role || 'staff');
      const status = String(body.status || 'Active');
      const password = String(body.password || '');

      if (!id || !name || !email) {
        return sendJson(res, 400, { ok: false, error: 'User ID, name, and email/username are required.' });
      }
      if (!['admin', 'manager', 'staff'].includes(role) || !['Active', 'Inactive'].includes(status)) {
        return sendJson(res, 400, { ok: false, error: 'Invalid role or status value.' });
      }
      if (password && password.length < 4) {
        return sendJson(res, 400, { ok: false, error: 'New password must be at least 4 characters.' });
      }
      const dup = await sql`SELECT id FROM users WHERE id <> ${id} AND LOWER(email) = ${email}`;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: 'Another user already uses that email/username.' });
      }

      if (password) {
        await sql`
          UPDATE users SET name = ${name}, email = ${email}, role = ${role}, status = ${status}, password = ${hashPassword(password)}, updated_at = NOW()
          WHERE id = ${id}
        `;
      } else {
        await sql`
          UPDATE users SET name = ${name}, email = ${email}, role = ${role}, status = ${status}, updated_at = NOW()
          WHERE id = ${id}
        `;
      }
      const updated = await sql`SELECT id, name, email, role, status, note FROM users WHERE id = ${id}`;
      if (!updated.length) {
        return sendJson(res, 404, { ok: false, error: 'User not found.' });
      }
      const user = sanitizeUser(updated[0]);
      if (actor.id === id) setSessionCookie(res, user);
      return sendJson(res, 200, { ok: true, user });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const body = await readJsonBody(req);
    const action = body.action;

    if (action === 'signout') {
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    if (action === 'demo') {
      if (!isDemoModeEnabled()) {
        return sendJson(res, 403, { ok: false, error: 'Demo login is disabled in production.' });
      }
      const userId = Number(body.userId);
      const rows = await sql`SELECT id, name, email, role, status, note FROM users WHERE id = ${userId} AND status = 'Active'`;
      if (!rows.length) {
        return sendJson(res, 404, { ok: false, error: 'Demo account not found or inactive.' });
      }
      const user = sanitizeUser(rows[0]);
      setSessionCookie(res, user);
      await logAuditEvent(sql, { req, user, action: 'demo_signin', targetType: 'user', targetId: user.id });
      return sendJson(res, 200, { ok: true, user });
    }

    if (action === 'signin') {
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        return sendJson(res, 400, { ok: false, error: 'Email and password are required.' });
      }

      const limit = await checkRateLimit(req, email, sql);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retrySec));
        return sendJson(res, 429, { ok: false, error: `Too many failed login attempts. Try again in ${limit.retrySec}s.` });
      }

      const rows = await sql`
        SELECT id, name, email, password, role, status, note
        FROM users
        WHERE LOWER(email) = ${email}
      `;
      if (!rows.length || !verifyPassword(password, rows[0].password)) {
        await recordFailedLogin(req, email, sql);
        await logAuditEvent(sql, { req, user: { email }, action: 'signin_failed', targetType: 'user', details: 'Invalid credentials' });
        return sendJson(res, 401, { ok: false, error: 'Invalid email or password.' });
      }
      if (rows[0].status !== 'Active') {
        return sendJson(res, 403, { ok: false, error: 'This account is inactive. Contact an Admin.' });
      }

      if (!String(rows[0].password || '').startsWith('$2')) {
        await sql`UPDATE users SET password = ${hashPassword(password)} WHERE id = ${rows[0].id}`;
      }

      await clearFailedLogins(req, email, sql);
      const user = sanitizeUser(rows[0]);
      setSessionCookie(res, user);
      await logAuditEvent(sql, { req, user, action: 'signin_success', targetType: 'user', targetId: user.id });
      return sendJson(res, 200, { ok: true, user });
    }

    if (action === 'signup') {
      const name = String(body.name || '').trim();
      const businessName = String(body.businessName || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!name || !email || !email.includes('@') || password.length < 6) {
        return sendJson(res, 400, { ok: false, error: 'Name, valid email, and password (min 6 chars) required.' });
      }

      const existing = await sql`SELECT id FROM users WHERE LOWER(email) = ${email}`;
      if (existing.length) {
        return sendJson(res, 409, { ok: false, error: 'An account with this email already exists.' });
      }

      // Security: Never allow unauthorized public registration as an Admin once an Admin exists
      const adminCount = await sql`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'`;
      if (Number(adminCount[0].cnt) > 0) {
        return sendJson(res, 403, {
          ok: false,
          error: 'Public Admin registration is disabled. Ask an existing Admin to invite your account.'
        });
      }

      const note = `Shop Owner (${businessName || 'StockWise AI'}) — Full access`;
      const insRes = await sql`
        INSERT INTO users (name, email, password, role, status, note)
        VALUES (${name}, ${email}, ${hashPassword(password)}, 'admin', 'Active', ${note})
        RETURNING id
      `;
      const inserted = await sql`SELECT id, name, email, role, status, note FROM users WHERE id = ${insRes.insertId}`;

      if (businessName) {
        await sql`
          INSERT INTO app_settings ("key", value) VALUES ('businessName', ${businessName})
          ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value
        `;
      }

      const user = sanitizeUser(inserted[0]);
      setSessionCookie(res, user);
      return sendJson(res, 201, { ok: true, user, businessName });
    }

    if (action === 'reset') {
      const actor = await requireAuth(req, res, sql);
      if (!actor) return;

      const id = Number(body.id || actor.id);
      if (actor.role !== 'admin' && actor.id !== id) {
        return sendJson(res, 403, { ok: false, error: 'You can only reset your own credentials.' });
      }

      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!name || !email || password.length < 4) {
        return sendJson(res, 400, { ok: false, error: 'Valid name, email, and password (min 4 chars) required.' });
      }

      const dup = await sql`SELECT id FROM users WHERE id <> ${id} AND LOWER(email) = ${email}`;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: 'Another account already uses that email/username.' });
      }

      await sql`
        UPDATE users SET name = ${name}, email = ${email}, password = ${hashPassword(password)}, updated_at = NOW()
        WHERE id = ${id}
      `;
      const updated = await sql`SELECT id, name, email, role, status, note FROM users WHERE id = ${id}`;
      if (!updated.length) {
        return sendJson(res, 404, { ok: false, error: 'User not found.' });
      }
      const user = sanitizeUser(updated[0]);
      if (actor.id === id) setSessionCookie(res, user);
      return sendJson(res, 200, { ok: true, user });
    }

    if (action === 'invite') {
      const actor = await requireAuth(req, res, sql, ['admin']);
      if (!actor) return;

      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const role = String(body.role || 'staff');
      if (!name || !email || !email.includes('@') || password.length < 4 || !['admin', 'manager', 'staff'].includes(role)) {
        return sendJson(res, 400, { ok: false, error: 'Valid name, email, role, and password (min 4 chars) required.' });
      }
      const noteMap = {
        admin: 'Full access',
        staff: 'Invited by Admin — Daily billing & receipts',
        manager: 'Invited by Admin — Forecasts & PO approvals'
      };

      const dup = await sql`SELECT id FROM users WHERE LOWER(email) = ${email}`;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: 'An account with this email already exists.' });
      }

      const insRes = await sql`
        INSERT INTO users (name, email, password, role, status, note)
        VALUES (${name}, ${email}, ${hashPassword(password)}, ${role}, 'Active', ${noteMap[role] || ''})
        RETURNING id
      `;
      const inserted = await sql`SELECT id, name, email, role, status, note FROM users WHERE id = ${insRes.insertId}`;
      return sendJson(res, 201, { ok: true, user: sanitizeUser(inserted[0]) });
    }

    return sendJson(res, 400, { ok: false, error: 'Unknown auth action.' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
