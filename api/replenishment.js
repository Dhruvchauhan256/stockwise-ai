const { ensureSchemaAndSeed, nextSequenceCode } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');
const { calculateReplenishmentRecommendation } = require('./_lib/replenishment');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'GET') {
      const actor = await requireAuth(req, res, sql);
      if (!actor) return;

      const [products, suppliers, openPos, forecastRows, historyRows, settingsRows, decisionRows] = await Promise.all([
        sql`SELECT * FROM products WHERE is_active = 1 ORDER BY created_at DESC, id ASC`,
        sql`SELECT id, name, lead_time, COALESCE(lead_time_std, 0) AS lead_time_std FROM suppliers WHERE is_active = 1`,
        sql`
          SELECT product_id, SUM(GREATEST(0, qty - COALESCE(received_qty, 0))) AS incoming_qty
          FROM purchase_orders
          WHERE status IN ('Pending', 'Partially Received')
          GROUP BY product_id
        `,
        sql`
          SELECT f.product_id, f.model_name, f.horizon_days, f.predicted_total, f.forecast_json, f.created_at
          FROM forecasts f
          INNER JOIN (SELECT product_id, MAX(id) AS max_id FROM forecasts GROUP BY product_id) latest
            ON f.id = latest.max_id
        `,
        sql`
          SELECT product_id, sale_date, units_sold
          FROM daily_sales_history
          ORDER BY sale_date ASC
        `,
        sql`SELECT "key", value FROM app_settings WHERE "key" = 'reviewPeriodDays'`,
        sql`
          SELECT d.product_id, d.status, d.approved_qty, d.po_id, d.reason, d.decided_by, d.decided_at
          FROM replenishment_decisions d
          INNER JOIN (SELECT product_id, MAX(id) AS max_id FROM replenishment_decisions GROUP BY product_id) latest
            ON d.id = latest.max_id
        `
      ]);

      const reviewPeriodDays = Number(settingsRows[0]?.value || 7);
      const supplierMap = new Map(suppliers.map(s => [s.id, s]));
      const incomingMap = new Map(openPos.map(po => [po.product_id, Number(po.incoming_qty || 0)]));
      const forecastMap = new Map(forecastRows.map(f => [f.product_id, f]));
      const decisionMap = new Map(decisionRows.map(d => [d.product_id, d]));

      const historyMap = new Map();
      for (const h of historyRows) {
        if (!historyMap.has(h.product_id)) historyMap.set(h.product_id, []);
        historyMap.get(h.product_id).push(h);
      }

      const recommendations = products.map(product =>
        calculateReplenishmentRecommendation({
          product,
          supplier: supplierMap.get(product.supplier_id) || null,
          confirmedIncomingQty: incomingMap.get(product.id) || 0,
          latestForecast: forecastMap.get(product.id) || null,
          historyRows: historyMap.get(product.id) || [],
          reviewPeriodDays,
          latestDecision: decisionMap.get(product.id) || null
        })
      );

      // Sort by urgency: Critical -> High -> Medium -> OK
      const rank = { Critical: 0, High: 1, Medium: 2, OK: 3 };
      recommendations.sort((a, b) => (rank[a.urgency] ?? 4) - (rank[b.urgency] ?? 4) || b.suggestedQty - a.suggestedQty);

      const summary = {
        totalProducts: recommendations.length,
        criticalCount: recommendations.filter(r => r.urgency === 'Critical').length,
        highCount: recommendations.filter(r => r.urgency === 'High').length,
        reorderCount: recommendations.filter(r => r.needsReorder && r.suggestedQty > 0).length,
        totalSuggestedUnits: recommendations.reduce((s, r) => s + r.suggestedQty, 0),
        totalEstimatedCost: Number(recommendations.reduce((s, r) => s + r.estimatedCost, 0).toFixed(2)),
        reviewPeriodDays
      };

      return sendJson(res, 200, { ok: true, summary, recommendations });
    }

    if (req.method === 'POST') {
      const actor = await requireAuth(req, res, sql, ['admin', 'manager']);
      if (!actor) return;

      const body = await readJsonBody(req);
      const action = String(body.action || '').trim();

      if (action === 'update_policy') {
        if (body.reviewPeriodDays !== undefined) {
          const rp = Math.max(1, Math.min(60, Math.round(Number(body.reviewPeriodDays))));
          if (!Number.isFinite(rp)) {
            return sendJson(res, 400, { ok: false, error: 'Invalid reviewPeriodDays.' });
          }
          await sql`
            INSERT INTO app_settings ("key", value) VALUES ('reviewPeriodDays', ${String(rp)})
            ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value
          `;
        }
        if (body.productId) {
          const pid = String(body.productId).trim();
          const moq = body.moq !== undefined ? Math.max(1, Math.round(Number(body.moq))) : null;
          const packSize = body.packSize !== undefined ? Math.max(1, Math.round(Number(body.packSize))) : null;
          const reservedStock = body.reservedStock !== undefined ? Math.max(0, Math.round(Number(body.reservedStock))) : null;
          const backorderQty = body.backorderQty !== undefined ? Math.max(0, Math.round(Number(body.backorderQty))) : null;
          const serviceLevelZ = body.serviceLevelZ !== undefined ? Math.max(0.5, Math.min(3.5, Number(body.serviceLevelZ))) : null;

          await sql`
            UPDATE products
            SET moq = COALESCE(${moq}, moq),
                pack_size = COALESCE(${packSize}, pack_size),
                reserved_stock = COALESCE(${reservedStock}, reserved_stock),
                backorder_qty = COALESCE(${backorderQty}, backorder_qty),
                service_level_z = COALESCE(${serviceLevelZ}, service_level_z),
                updated_at = NOW()
            WHERE id = ${pid}
          `;
        }
        return sendJson(res, 200, { ok: true });
      }

      const productId = String(body.productId || '').trim();
      if (!productId) {
        return sendJson(res, 400, { ok: false, error: 'productId is required.' });
      }

      const prodRows = await sql`SELECT * FROM products WHERE id = ${productId} AND is_active = 1`;
      if (!prodRows.length) {
        return sendJson(res, 404, { ok: false, error: 'Product not found.' });
      }
      const product = prodRows[0];

      if (action === 'reject') {
        const suggestedQty = Math.max(0, Math.round(Number(body.suggestedQty || 0)));
        const reason = String(body.reason || 'Deferred by manager/admin').trim();
        await sql`
          INSERT INTO replenishment_decisions (product_id, suggested_qty, approved_qty, status, reason, decided_by)
          VALUES (${productId}, ${suggestedQty}, 0, 'Rejected', ${reason}, ${actor.name})
        `;
        return sendJson(res, 200, { ok: true, status: 'Rejected', productId });
      }

      if (action === 'approve') {
        const suggestedQty = Math.max(0, Math.round(Number(body.suggestedQty || 0)));
        const approvedQty = Math.round(Number(body.approvedQty ?? suggestedQty));
        const reason = String(body.reason || '').trim();

        if (!Number.isFinite(approvedQty) || approvedQty <= 0) {
          return sendJson(res, 400, { ok: false, error: 'Approved order quantity must be a positive integer.' });
        }

        const poId = `PO-${Date.now().toString().slice(-6)}`;
        const today = new Date().toISOString().slice(0, 10);
        const unitCost = Number(product.cost_price);

        const poNumber = await sql.transaction(async tx => {
          const num = await nextSequenceCode(tx, 'purchase_order');
          await tx`
            INSERT INTO purchase_orders (id, po_number, product_id, supplier_id, qty, received_qty, unit_cost, status, po_date, approved_by)
            VALUES (${poId}, ${num}, ${productId}, ${product.supplier_id}, ${approvedQty}, 0, ${unitCost}, 'Pending', ${today}, ${actor.id})
          `;
          await tx`
            INSERT INTO purchase_items (purchase_order_id, product_id, qty, unit_cost)
            VALUES (${poId}, ${productId}, ${approvedQty}, ${unitCost})
          `;
          await tx`
            INSERT INTO replenishment_decisions (product_id, suggested_qty, approved_qty, status, po_id, reason, decided_by)
            VALUES (${productId}, ${suggestedQty}, ${approvedQty}, 'Approved', ${poId}, ${reason}, ${actor.name})
          `;
          return num;
        });

        return sendJson(res, 201, {
          ok: true,
          status: 'Approved',
          poId,
          poNumber,
          productId,
          approvedQty,
          estimatedCost: Number((approvedQty * unitCost).toFixed(2))
        });
      }

      return sendJson(res, 400, { ok: false, error: 'Invalid replenishment action.' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
