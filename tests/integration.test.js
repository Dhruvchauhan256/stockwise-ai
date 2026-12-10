require('dotenv').config();
const assert = require('assert');

if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32) {
  process.env.AUTH_SECRET = 'integration-test-secret-key-min-32-chars';
}

const { ensureSchemaAndSeed } = require('../api/_lib/db');
const { signSessionToken } = require('../api/_lib/security');
const authHandler = require('../api/auth');
const categoriesHandler = require('../api/categories');
const suppliersHandler = require('../api/suppliers');
const productsHandler = require('../api/products');
const purchasesHandler = require('../api/purchases');
const salesHandler = require('../api/sales');
const returnsHandler = require('../api/returns');
const inventoryHandler = require('../api/inventory');
const analyticsHandler = require('../api/analytics');
const reportsHandler = require('../api/reports');
const replenishmentHandler = require('../api/replenishment');
const forecastHandler = require('../api/forecast');

function invoke(handler, { method = 'GET', url = '/api/test', headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const req = {
      method,
      url,
      headers: { host: 'localhost:8091', ...headers },
      socket: { remoteAddress: '127.0.0.88' },
      body
    };
    let statusCode = 200;
    const outHeaders = {};
    const res = {
      set statusCode(s) { statusCode = s; },
      get statusCode() { return statusCode; },
      setHeader(k, v) { outHeaders[String(k).toLowerCase()] = v; },
      end(payload) {
        let json = {};
        try { json = JSON.parse(payload); } catch (_) {}
        resolve({ status: statusCode, headers: outHeaders, json });
      }
    };
    handler(req, res);
  });
}

(async () => {
  const sql = await ensureSchemaAndSeed(false);
  const tag = Date.now().toString().slice(-6);
  const users = await sql`SELECT id, name, email, role FROM users WHERE status = 'Active'`;
  const admin = users.find(u => u.role === 'admin');
  const manager = users.find(u => u.role === 'manager');
  const staff = users.find(u => u.role === 'staff');
  assert.ok(admin && manager && staff, 'Expected active admin, manager, and staff accounts');

  const adminAuth = { authorization: `Bearer ${signSessionToken(admin)}` };
  const staffAuth = { authorization: `Bearer ${signSessionToken(staff)}` };

  let catId = null;
  let supId = null;
  let prodId = null;
  let poId = null;
  const saleIds = [];
  const retIds = [];

  try {
    // 1. Auth & RBAC
    const unauth = await invoke(analyticsHandler, { method: 'GET', url: '/api/analytics' });
    assert.strictEqual(unauth.status, 401);
    const staffDenied = await invoke(productsHandler, { method: 'POST', url: '/api/products', headers: staffAuth, body: { name: 'Denied' } });
    assert.strictEqual(staffDenied.status, 403);
    console.log('[PASS] Auth & RBAC');

    // 2. Categories CRUD
    const catRes = await invoke(categoriesHandler, {
      method: 'POST', url: '/api/categories', headers: adminAuth,
      body: { name: `TestCat-${tag}`, description: 'Integration test category' }
    });
    assert.strictEqual(catRes.status, 201);
    catId = catRes.json.category.id;
    const catList = await invoke(categoriesHandler, { method: 'GET', url: '/api/categories', headers: adminAuth });
    assert.strictEqual(catList.status, 200);
    assert.ok(catList.json.categories.some(c => c.id === catId));
    console.log('[PASS] Categories CRUD');

    // 3. Suppliers CRUD
    const supRes = await invoke(suppliersHandler, {
      method: 'POST', url: '/api/suppliers', headers: adminAuth,
      body: { name: `TestSup-${tag}`, contact: '9999999999', email: `sup${tag}@test.local`, leadTime: 3, city: 'Surat' }
    });
    assert.strictEqual(supRes.status, 201);
    supId = supRes.json.supplier.id;
    const supGet = await invoke(suppliersHandler, { method: 'GET', url: `/api/suppliers?id=${encodeURIComponent(supId)}`, headers: adminAuth });
    assert.strictEqual(supGet.status, 200);
    console.log('[PASS] Suppliers CRUD');

    // 4. Products CRUD & Direct Stock Edit Block
    const prodRes = await invoke(productsHandler, {
      method: 'POST', url: '/api/products', headers: adminAuth,
      body: { name: `TestProd-${tag}`, category: `TestCat-${tag}`, supplierId: supId, costPrice: 50, sellingPrice: 80, stock: 5 }
    });
    assert.strictEqual(prodRes.status, 201);
    prodId = prodRes.json.product.id;
    assert.ok(/^P\d{3,}$/.test(prodRes.json.product.sku), 'Product code must auto-generate P###');
    const directStockEdit = await invoke(productsHandler, {
      method: 'PUT', url: '/api/products', headers: adminAuth,
      body: { id: prodId, sku: prodRes.json.product.sku, name: `TestProd-${tag}`, category: `TestCat-${tag}`, supplierId: supId, costPrice: 50, sellingPrice: 80, stock: 999 }
    });
    assert.strictEqual(directStockEdit.status, 400, 'Direct stock edit via PUT /api/products must be rejected');
    console.log('[PASS] Products CRUD & Ledger Guard');

    // 5. Purchase Order -> Partial/Full Receipt
    const poRes = await invoke(purchasesHandler, {
      method: 'POST', url: '/api/purchases', headers: adminAuth,
      body: { productId: prodId, supplierId: supId, qty: 10, unitCost: 50 }
    });
    assert.strictEqual(poRes.status, 201);
    poId = poRes.json.po.id;
    let pRow = await sql`SELECT stock FROM products WHERE id = ${prodId}`;
    assert.strictEqual(Number(pRow[0].stock), 5, 'Creating PO must not increase stock');

    const recRes = await invoke(purchasesHandler, {
      method: 'PATCH', url: '/api/purchases', headers: adminAuth,
      body: { poId, action: 'receive', receiveQty: 10 }
    });
    assert.strictEqual(recRes.status, 200);
    pRow = await sql`SELECT stock FROM products WHERE id = ${prodId}`;
    assert.strictEqual(Number(pRow[0].stock), 15, 'Receiving PO must increase stock atomically');
    console.log('[PASS] Purchase Order & Stock Receipt');

    // 6. Stock Adjustment
    const adjRes = await invoke(inventoryHandler, {
      method: 'POST', url: '/api/inventory', headers: adminAuth,
      body: { productId: prodId, adjustmentType: 'Manual Adjustment', qtyChange: -5, notes: 'Audit count' }
    });
    assert.strictEqual(adjRes.status, 200);
    pRow = await sql`SELECT stock FROM products WHERE id = ${prodId}`;
    assert.strictEqual(Number(pRow[0].stock), 10);
    console.log('[PASS] Inventory Stock Adjustment');

    // 7. Concurrent Sales & Rollback (stock = 10; 2 parallel sales of 7 each -> [201, 400])
    const [s1, s2] = await Promise.all([
      invoke(salesHandler, { method: 'POST', url: '/api/sales', headers: staffAuth, body: { items: [{ productId: prodId, qty: 7 }], paymentMethod: 'Cash' } }),
      invoke(salesHandler, { method: 'POST', url: '/api/sales', headers: staffAuth, body: { items: [{ productId: prodId, qty: 7 }], paymentMethod: 'Cash' } })
    ]);
    if (s1.json?.sale?.id) saleIds.push(s1.json.sale.id);
    if (s2.json?.sale?.id) saleIds.push(s2.json.sale.id);
    assert.deepStrictEqual([s1.status, s2.status].sort(), [201, 400]);
    pRow = await sql`SELECT stock FROM products WHERE id = ${prodId}`;
    assert.strictEqual(Number(pRow[0].stock), 3);
    console.log('[PASS] Concurrent Sales & Oversell Prevention');

    // 8. Concurrent Returns (sold = 7; 2 parallel returns of 5 each -> [201, 400])
    const [r1, r2] = await Promise.all([
      invoke(returnsHandler, { method: 'POST', url: '/api/returns', headers: staffAuth, body: { saleId: saleIds[0], productId: prodId, qty: 5, reason: 'Damaged', condition: 'Restock' } }),
      invoke(returnsHandler, { method: 'POST', url: '/api/returns', headers: staffAuth, body: { saleId: saleIds[0], productId: prodId, qty: 5, reason: 'Damaged', condition: 'Restock' } })
    ]);
    if (r1.json?.returnRecord?.id) retIds.push(r1.json.returnRecord.id);
    if (r2.json?.returnRecord?.id) retIds.push(r2.json.returnRecord.id);
    assert.deepStrictEqual([r1.status, r2.status].sort(), [201, 400]);
    pRow = await sql`SELECT stock FROM products WHERE id = ${prodId}`;
    assert.strictEqual(Number(pRow[0].stock), 8);
    console.log('[PASS] Concurrent Returns & Over-Refund Prevention');

    // 9. Analytics, Replenishment, Reports, Forecast
    const anRes = await invoke(analyticsHandler, { method: 'GET', url: '/api/analytics', headers: adminAuth });
    assert.strictEqual(anRes.status, 200);
    const repRes = await invoke(replenishmentHandler, { method: 'GET', url: '/api/replenishment', headers: adminAuth });
    assert.strictEqual(repRes.status, 200);
    for (const rType of ['sales', 'inventory', 'purchase', 'product_performance', 'low_stock', 'profit', 'forecast']) {
      const rpt = await invoke(reportsHandler, { method: 'GET', url: `/api/reports?type=${rType}`, headers: adminAuth });
      assert.strictEqual(rpt.status, 200, `Report ${rType} failed`);
    }
    const fcRes = await invoke(forecastHandler, { method: 'GET', url: `/api/forecast?productId=${encodeURIComponent(prodId)}&horizon=14`, headers: adminAuth });
    assert.ok([200, 503].includes(fcRes.status), `Unexpected forecast status ${fcRes.status}`);
    console.log('[PASS] Analytics, Replenishment, All 7 Reports & Forecast API');
  } finally {
    for (const rid of retIds) {
      await sql`DELETE FROM inventory_transactions WHERE ref IN (SELECT return_number FROM sales_returns WHERE id = ${rid})`;
      await sql`DELETE FROM sales_returns WHERE id = ${rid}`;
    }
    for (const sid of saleIds) {
      await sql`DELETE FROM inventory_transactions WHERE ref IN (SELECT invoice_number FROM sales WHERE id = ${sid})`;
      await sql`DELETE FROM sale_items WHERE sale_id = ${sid}`;
      await sql`DELETE FROM sales WHERE id = ${sid}`;
    }
    if (poId) {
      await sql`DELETE FROM inventory_transactions WHERE ref IN (SELECT po_number FROM purchase_orders WHERE id = ${poId})`;
      await sql`DELETE FROM purchase_items WHERE purchase_order_id = ${poId}`;
      await sql`DELETE FROM purchase_orders WHERE id = ${poId}`;
    }
    if (prodId) {
      await sql`DELETE FROM inventory_transactions WHERE product_id = ${prodId}`;
      await sql`DELETE FROM forecasts WHERE product_id = ${prodId}`;
      await sql`DELETE FROM daily_sales_history WHERE product_id = ${prodId}`;
      await sql`DELETE FROM ml_artifacts WHERE product_id = ${prodId}`;
      await sql`DELETE FROM product_suppliers WHERE product_id = ${prodId}`;
      await sql`DELETE FROM products WHERE id = ${prodId}`;
    }
    if (supId) await sql`DELETE FROM suppliers WHERE id = ${supId}`;
    if (catId) await sql`DELETE FROM categories WHERE id = ${catId}`;
    await sql`DELETE FROM rate_limits WHERE rl_key LIKE '%127.0.0.88%'`;
    console.log('[CLEANUP] All integration test records removed cleanly');
  }
  console.log('ALL PHASE 4 INTEGRATION TESTS PASSED');
  process.exit(0);
})().catch((err) => {
  console.error('INTEGRATION_TEST_FAILED:', err);
  process.exit(1);
});
