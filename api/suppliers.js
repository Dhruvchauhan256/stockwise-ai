const { ensureSchemaAndSeed, nextSequenceCode } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'GET') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager', 'staff'], false))) return;
      const url = new URL(req.url, 'http://localhost');
      const id = String(url.searchParams.get('id') || '').trim();
      if (!id) {
        return sendJson(res, 400, { ok: false, error: 'Supplier ID is required.' });
      }
      const supRows = await sql`SELECT * FROM suppliers WHERE id = ${id} AND is_active = 1`;
      if (!supRows.length) {
        return sendJson(res, 404, { ok: false, error: 'Supplier not found.' });
      }
      const [products, pos] = await Promise.all([
        sql`SELECT id, sku, name, category, stock, cost_price, selling_price FROM products WHERE supplier_id = ${id} AND is_active = 1 ORDER BY name ASC`,
        sql`SELECT id, product_id, qty, unit_cost, status, DATE_FORMAT(po_date, '%Y-%m-%d') AS po_date FROM purchase_orders WHERE supplier_id = ${id} ORDER BY created_at DESC`
      ]);
      const totalPos = pos.length;
      const receivedPos = pos.filter(po => po.status === 'Received').length;
      const totalSpend = pos.reduce((s, po) => s + Number(po.qty) * Number(po.unit_cost), 0);

      return sendJson(res, 200, {
        ok: true,
        supplier: {
          id: supRows[0].id,
          name: supRows[0].name,
          contact: supRows[0].contact,
          email: supRows[0].email,
          address: supRows[0].address || '',
          leadTime: Number(supRows[0].lead_time),
          city: supRows[0].city
        },
        products: products.map(p => ({
          id: p.id, sku: p.sku, name: p.name, category: p.category,
          stock: Number(p.stock), costPrice: Number(p.cost_price), sellingPrice: Number(p.selling_price)
        })),
        purchaseOrders: pos.map(po => ({
          id: po.id, productId: po.product_id, qty: Number(po.qty), unitCost: Number(po.unit_cost),
          status: po.status, date: po.po_date
        })),
        performance: {
          totalPos,
          receivedPos,
          fulfillmentRate: totalPos ? Math.round((receivedPos / totalPos) * 100) : 100,
          totalSpend
        }
      });
    }

    if (req.method === 'POST') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const body = await readJsonBody(req);
      const id = 'S' + Date.now().toString().slice(-5);
      const name = String(body.name || '').trim();
      const contact = String(body.contact || '').trim();
      const email = String(body.email || '').trim();
      const address = String(body.address || '').trim();
      const leadTime = Number(body.leadTime || 3);
      const city = String(body.city || '').trim();

      if (!name || !contact || !email || !city || !Number.isInteger(leadTime) || leadTime < 1) {
        return sendJson(res, 400, { ok: false, error: 'Valid supplier name, contact, email, city, and leadTime (>=1) are required.' });
      }

      const supplierCode = await sql.transaction(async tx => {
        const code = await nextSequenceCode(tx, 'supplier');
        await tx`
          INSERT INTO suppliers (id, supplier_code, name, contact, email, address, lead_time, city, is_active)
          VALUES (${id}, ${code}, ${name}, ${contact}, ${email}, ${address}, ${leadTime}, ${city}, 1)
        `;
        return code;
      });

      return sendJson(res, 201, {
        ok: true,
        supplier: { id, supplierCode, name, contact, email, address, leadTime, city }
      });
    }

    if (req.method === 'PUT') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const body = await readJsonBody(req);
      const id = String(body.id || '').trim();
      const name = String(body.name || '').trim();
      const contact = String(body.contact || '').trim();
      const email = String(body.email || '').trim();
      const address = String(body.address || '').trim();
      const leadTime = Number(body.leadTime || 3);
      const city = String(body.city || '').trim();

      if (!id || !name || !Number.isInteger(leadTime) || leadTime < 1) {
        return sendJson(res, 400, { ok: false, error: 'Valid supplier ID, name, and leadTime (>=1) are required.' });
      }

      await sql`
        UPDATE suppliers
        SET name = ${name}, contact = ${contact}, email = ${email}, address = ${address}, lead_time = ${leadTime}, city = ${city}, updated_at = NOW()
        WHERE id = ${id} AND is_active = 1
      `;
      const updated = await sql`SELECT * FROM suppliers WHERE id = ${id} AND is_active = 1`;
      if (!updated.length) {
        return sendJson(res, 404, { ok: false, error: 'Supplier not found.' });
      }
      const s = updated[0];
      return sendJson(res, 200, {
        ok: true,
        supplier: { id: s.id, name: s.name, contact: s.contact, email: s.email, address: s.address || '', leadTime: Number(s.lead_time), city: s.city }
      });
    }

    if (req.method === 'DELETE') {
      if (!(await requireAuth(req, res, sql, ['admin']))) return;
      const url = new URL(req.url, 'http://localhost');
      const body = await readJsonBody(req).catch(() => ({}));
      const id = String(url.searchParams.get('id') || body.id || '').trim();
      if (!id) {
        return sendJson(res, 400, { ok: false, error: 'Supplier ID is required.' });
      }
      const linked = await sql`SELECT COUNT(*) AS cnt FROM products WHERE supplier_id = ${id} AND is_active = 1`;
      if (Number(linked[0].cnt) > 0) {
        return sendJson(res, 400, { ok: false, error: `Cannot delete: ${linked[0].cnt} active product(s) are still linked to this supplier.` });
      }
      await sql`UPDATE suppliers SET is_active = 0, updated_at = NOW() WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deletedId: id });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
