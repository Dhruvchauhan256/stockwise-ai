const { applySecurityHeaders, applyCors } = require('./security');

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    const MAX_BODY_BYTES = 1024 * 1024; // 1 MB guard
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  applySecurityHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function handleApiError(res, err) {
  if (err && err.code === 'MISSING_AUTH_SECRET') {
    return sendJson(res, 500, { ok: false, error: 'Server authentication configuration error.' });
  }
  if (err && (err.message === 'Invalid JSON body' || err.message === 'Request payload too large')) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  console.error('API Error:', err?.code || err?.message || err);
  const isProd = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
  return sendJson(res, 500, {
    ok: false,
    error: isProd ? 'Internal server error' : (err?.message || 'Internal server error')
  });
}

module.exports = { readJsonBody, sendJson, handleApiError, applyCors };
