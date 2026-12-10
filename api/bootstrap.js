const { ensureSchemaAndSeed, loadFullState } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { getAuthenticatedDbUser, requireAuth, sanitizeUser, isDemoModeEnabled } = require('./_lib/security');

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const sql = await ensureSchemaAndSeed(false);
      const sessionUser = await getAuthenticatedDbUser(req, sql);

      if (!sessionUser) {
        const demoRows = !isDemoModeEnabled()
          ? []
          : await sql`SELECT id, name, email, role, status, note FROM users WHERE status = 'Active' ORDER BY id ASC LIMIT 3`;
        return sendJson(res, 200, {
          ok: true,
          connected: true,
          authenticated: false,
          demoUsers: demoRows.map(sanitizeUser)
        });
      }

      const state = await loadFullState(sql);
      return sendJson(res, 200, {
        ok: true,
        connected: true,
        authenticated: true,
        user: sessionUser,
        state
      });
    }

    if (req.method === 'POST') {
      const sql = await ensureSchemaAndSeed(false);
      const actor = await requireAuth(req, res, sql, ['admin']);
      if (!actor) return;

      const body = await readJsonBody(req);
      if (body.action === 'reset') {
        const resetSql = await ensureSchemaAndSeed(true);
        const state = await loadFullState(resetSql);
        return sendJson(res, 200, { ok: true, connected: true, state });
      }
      return sendJson(res, 400, { ok: false, error: 'Unsupported action' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
