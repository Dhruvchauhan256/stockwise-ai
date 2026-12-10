const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
if (fs.existsSync(path.join(__dirname, '.env.local'))) {
  dotenv.config({ path: path.join(__dirname, '.env.local') });
}
dotenv.config({ path: path.join(__dirname, '.env') });
const http = require('http');
const { applySecurityHeaders } = require('./api/_lib/security');

const PORT = Number(process.env.PORT || 8090);
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

const apiRoutes = {
  '/api/bootstrap': require('./api/bootstrap'),
  '/api/forecast': require('./api/forecast'),
  '/api/categories': require('./api/categories'),
  '/api/products': require('./api/products'),
  '/api/suppliers': require('./api/suppliers'),
  '/api/purchases': require('./api/purchases'),
  '/api/sales': require('./api/sales'),
  '/api/returns': require('./api/returns'),
  '/api/inventory': require('./api/inventory'),
  '/api/replenishment': require('./api/replenishment'),
  '/api/analytics': require('./api/analytics'),
  '/api/reports': require('./api/reports'),
  '/api/auth': require('./api/auth')
};

const STATIC_FILES = {
  '/': path.join(__dirname, 'index.html'),
  '/index.html': path.join(__dirname, 'index.html'),
  '/styles.css': path.join(__dirname, 'styles.css'),
  '/data.js': path.join(__dirname, 'data.js'),
  '/app.js': path.join(__dirname, 'app.js')
};

const requestHandler = async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (apiRoutes[urlPath]) {
    return apiRoutes[urlPath](req, res);
  }

  if (urlPath === '/robots.txt') {
    applySecurityHeaders(res);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.end('User-agent: *\nAllow: /\n');
    return;
  }

  let filePath = STATIC_FILES[urlPath];
  if (!filePath) {
    let relPath = urlPath.replace(/^\/+/, '');
    if (!relPath) relPath = 'index.html';
    filePath = path.join(ROOT, relPath);
  }

  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  applySecurityHeaders(res);
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', ext === '.html' ? 'no-store, no-cache, must-revalidate' : 'public, max-age=3600');
  fs.createReadStream(filePath).pipe(res);
};

const server = http.createServer(requestHandler);

if (require.main === module && !process.env.VERCEL) {
  server.listen(PORT, () => {
    console.log(`StockWise AI (Frontend + Neon API) running at http://localhost:${PORT}/`);
  });
}

module.exports = requestHandler;
