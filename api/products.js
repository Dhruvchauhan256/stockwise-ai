const { ensureSchemaAndSeed, nextSequenceCode } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

function mapProduct(p) {
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    category: p.category,
    categoryId: p.category_id ? Number(p.category_id) : null,
    supplierId: p.supplier_id,
    sellingPrice: Number(p.selling_price),
    costPrice: Number(p.cost_price),
    stock: Number(p.stock),
    bufferDays: Number(p.buffer_days),
    safetyStock: Number(p.safety_stock || 0),
    reorderThreshold: Number(p.reorder_threshold || 0),
    description: p.description || '',
    status: p.status || 'Active',
    avgDailyDemand: Number(p.avg_daily_demand),
    historyDays: Number(p.history_days),
    abcClass: p.abc_class,
    daysSinceLastSale: Number(p.days_since_last_sale),
    modelUsed: p.model_used,
    createdAt: p.created_at ? new Date(p.created_at).toISOString().slice(0, 10) : '',
    updatedAt: p.updated_at ? new Date(p.updated_at).toISOString().slice(0, 10) : ''
  };
}

async function generateNextProductCode(sql) {
  const rows = await sql`SELECT sku FROM products WHERE sku REGEXP '^P[0-9]+$'`;
  let maxNum = 0;
  for (const r of rows) {
    const n = parseInt(String(r.sku).slice(1), 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  let nextNum = maxNum + 1;
  while (true) {
    const candidate = `P${String(nextNum).padStart(3, '0')}`;
    const exists = await sql`SELECT id FROM products WHERE LOWER(sku) = ${candidate.toLowerCase()}`;
    if (!exists.length) return candidate;
    nextNum++;
  }
}

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'POST') {
      const actorUser = await requireAuth(req, res, sql, ['admin', 'manager']);
      if (!actorUser) return;
      const body = await readJsonBody(req);
      const id = String(body.id || ('P' + Date.now().toString().slice(-6))).trim();
      const requestedSku = String(body.sku || '').trim();
      const name = String(body.name || '').trim();
      const category = String(body.category || 'Groceries').trim();
      const supplierId = String(body.supplierId || '').trim();
      const costPrice = Number(body.costPrice);
      const sellingPrice = Number(body.sellingPrice);
      const stock = Number(body.stock ?? 0);
      const bufferDays = Number(body.bufferDays ?? 2);
      const safetyStock = Number(body.safetyStock ?? Math.round(3.0 * bufferDays));
      const description = String(body.description || '').trim();

      if (!name || !supplierId || !Number.isFinite(costPrice) || costPrice < 0 || !Number.isFinite(sellingPrice) || sellingPrice < 0 || !Number.isInteger(stock) || stock < 0) {
        return sendJson(res, 400, { ok: false, error: 'Valid name, supplier, prices (>=0), and integer stock (>=0) are required.' });
      }

      if (requestedSku) {
        const dupSku = await sql`SELECT id FROM products WHERE LOWER(sku) = ${requestedSku.toLowerCase()}`;
        if (dupSku.length) {
          return sendJson(res, 409, { ok: false, error: `Product code "${requestedSku}" already exists.` });
        }
      }

      const supRows = await sql`SELECT id, lead_time FROM suppliers WHERE id = ${supplierId} AND is_active = 1`;
      if (!supRows.length) {
        return sendJson(res, 400, { ok: false, error: 'Selected supplier does not exist.' });
      }

      const reorderThreshold = Number(body.reorderThreshold ?? Math.round(3.0 * Number(supRows[0].lead_time) + safetyStock));

      await sql`INSERT INTO categories (name) VALUES (${category}) ON CONFLICT (name) DO NOTHING`;
      const catRows = await sql`SELECT id FROM categories WHERE name = ${category}`;
      const categoryId = catRows[0].id;

      let openingTx = null;
      let assignedSku = requestedSku;
      await sql.transaction(async tx => {
        if (!assignedSku) {
          assignedSku = await nextSequenceCode(tx, 'product');
        }
        await tx`
          INSERT INTO products (
            id, sku, name, category, category_id, supplier_id, selling_price, cost_price, stock,
            buffer_days, safety_stock, reorder_threshold, description, status,
            avg_daily_demand, history_days, abc_class, days_since_last_sale, model_used, is_active
          ) VALUES (
            ${id}, ${assignedSku}, ${name}, ${category}, ${categoryId}, ${supplierId}, ${sellingPrice}, ${costPrice}, ${stock},
            ${bufferDays}, ${safetyStock}, ${reorderThreshold}, ${description}, 'Active',
            3.0, 0, 'C', 0, 'Moving Average (Cold-Start <14d)', 1
          )
        `;
        await tx`
          INSERT INTO product_suppliers (product_id, supplier_id, supplier_cost, lead_time_days, is_primary)
          VALUES (${id}, ${supplierId}, ${costPrice}, ${Number(supRows[0].lead_time)}, 1)
          ON CONFLICT (product_id, supplier_id) DO UPDATE SET supplier_cost = EXCLUDED.supplier_cost
        `;

        if (stock > 0) {
          const txNumber = await nextSequenceCode(tx, 'transaction');
          const txId = `TX-${Date.now().toString().slice(-6)}`;
          const nowStr = new Date().toISOString().slice(0, 10);
          const actorLabel = `${actorUser.name} (${actorUser.role.toUpperCase()})`;
          await tx`
            INSERT INTO inventory_transactions (id, tx_number, tx_date, product_id, type, change_qty, previous_balance, balance, ref, actor, user_id, notes)
            VALUES (${txId}, ${txNumber}, ${nowStr}, ${id}, 'Opening Balance', ${stock}, 0, ${stock}, ${assignedSku}, ${actorLabel}, ${actorUser.id}, 'Initial stock on product creation')
          `;
          openingTx = {
            id: txId, txNumber, date: nowStr, productId: id, productCode: assignedSku, type: 'Opening Balance',
            change: stock, previousBalance: 0, balance: stock, ref: assignedSku, actor: actorLabel,
            notes: 'Initial stock on product creation'
          };
        }
      });

      const created = await sql`SELECT * FROM products WHERE id = ${id}`;

      return sendJson(res, 201, {
        ok: true,
        product: mapProduct(created[0]),
        transaction: openingTx
      });
    }

    if (req.method === 'PUT') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const body = await readJsonBody(req);
      const id = String(body.id || '').trim();
      const sku = String(body.sku || '').trim();
      const name = String(body.name || '').trim();
      const category = String(body.category || 'Groceries').trim();
      const supplierId = String(body.supplierId || '').trim();
      const costPrice = Number(body.costPrice);
      const sellingPrice = Number(body.sellingPrice);
      const bufferDays = Number(body.bufferDays ?? 2);
      const safetyStock = Number(body.safetyStock ?? 0);
      const reorderThreshold = Number(body.reorderThreshold ?? 0);
      const description = String(body.description || '').trim();
      const status = body.status === 'Inactive' ? 'Inactive' : 'Active';

      if (!id || !sku || !name || !supplierId || !Number.isFinite(costPrice) || costPrice < 0 || !Number.isFinite(sellingPrice) || sellingPrice < 0) {
        return sendJson(res, 400, { ok: false, error: 'Valid product ID, SKU, name, supplier, and prices are required.' });
      }

      const existing = await sql`SELECT * FROM products WHERE id = ${id} AND is_active = 1`;
      if (!existing.length) {
        return sendJson(res, 404, { ok: false, error: 'Product not found.' });
      }

      // Enforce authoritative ledger: disallow direct stock edits via product update
      if (body.stock !== undefined && Number(body.stock) !== Number(existing[0].stock)) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Direct stock changes are not permitted. Use Inventory Adjustment to record a stock movement.'
        });
      }

      const dupSku = await sql`SELECT id FROM products WHERE id <> ${id} AND LOWER(sku) = ${sku.toLowerCase()}`;
      if (dupSku.length) {
        return sendJson(res, 409, { ok: false, error: `Another product already uses SKU "${sku}".` });
      }

      await sql`INSERT INTO categories (name) VALUES (${category}) ON CONFLICT (name) DO NOTHING`;
      const catRows = await sql`SELECT id FROM categories WHERE name = ${category}`;
      const categoryId = catRows[0].id;

      await sql`
        UPDATE products
        SET sku = ${sku}, name = ${name}, category = ${category}, category_id = ${categoryId},
            supplier_id = ${supplierId}, cost_price = ${costPrice}, selling_price = ${sellingPrice},
            buffer_days = ${bufferDays}, safety_stock = ${safetyStock}, reorder_threshold = ${reorderThreshold},
            description = ${description}, status = ${status}, updated_at = NOW()
        WHERE id = ${id} AND is_active = 1
      `;
      const updated = await sql`SELECT * FROM products WHERE id = ${id} AND is_active = 1`;
      return sendJson(res, 200, { ok: true, product: mapProduct(updated[0]) });
    }

    if (req.method === 'PATCH') {
      if (!(await requireAuth(req, res, sql, ['admin']))) return;
      const body = await readJsonBody(req);
      const id = String(body.id || '').trim();
      const status = body.status === 'Inactive' ? 'Inactive' : 'Active';
      if (!id) {
        return sendJson(res, 400, { ok: false, error: 'Product ID is required.' });
      }
      await sql`
        UPDATE products SET status = ${status}, updated_at = NOW()
        WHERE id = ${id} AND is_active = 1
      `;
      const updated = await sql`SELECT * FROM products WHERE id = ${id} AND is_active = 1`;
      if (!updated.length) {
        return sendJson(res, 404, { ok: false, error: 'Product not found.' });
      }
      return sendJson(res, 200, { ok: true, product: mapProduct(updated[0]) });
    }

    if (req.method === 'DELETE') {
      if (!(await requireAuth(req, res, sql, ['admin']))) return;
      const url = new URL(req.url, 'http://localhost');
      const body = await readJsonBody(req).catch(() => ({}));
      const id = String(url.searchParams.get('id') || body.id || '').trim();
      if (!id) {
        return sendJson(res, 400, { ok: false, error: 'Product ID is required.' });
      }

      const resDel = await sql`UPDATE products SET is_active = 0, status = 'Inactive', updated_at = NOW() WHERE id = ${id}`;
      if (!resDel.affectedRows) {
        return sendJson(res, 404, { ok: false, error: 'Product not found.' });
      }
      return sendJson(res, 200, { ok: true, deletedId: id });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
