const { ensureSchemaAndSeed, nextSequenceCode } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'POST') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const body = await readJsonBody(req);
      const productId = String(body.productId || '').trim();
      const qty = Number(body.qty || 0);
      const supplierIdOverride = body.supplierId ? String(body.supplierId).trim() : null;
      const unitCostOverride = body.unitCost !== undefined && body.unitCost !== '' ? Number(body.unitCost) : null;
      const idempotencyKey = body.idempotencyKey ? String(body.idempotencyKey).trim() : null;

      if (!productId || !Number.isInteger(qty) || qty <= 0) {
        return sendJson(res, 400, { ok: false, error: 'Valid productId and integer qty > 0 required.' });
      }
      if (unitCostOverride !== null && (!Number.isFinite(unitCostOverride) || unitCostOverride < 0)) {
        return sendJson(res, 400, { ok: false, error: 'Unit cost must be >= 0.' });
      }
      if (idempotencyKey) {
        const dup = await sql`SELECT id FROM purchase_orders WHERE idempotency_key = ${idempotencyKey}`;
        if (dup.length) {
          return sendJson(res, 409, { ok: false, error: `Duplicate PO blocked (${dup[0].id}).` });
        }
      }

      const prodRows = await sql`SELECT id, supplier_id, cost_price FROM products WHERE id = ${productId} AND is_active = 1`;
      if (!prodRows.length) {
        return sendJson(res, 404, { ok: false, error: 'Product not found.' });
      }
      const prod = prodRows[0];
      const supplierId = supplierIdOverride || prod.supplier_id;
      const unitCost = unitCostOverride !== null ? unitCostOverride : Number(prod.cost_price);
      const poId = `PO-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;
      const today = new Date().toISOString().slice(0, 10);

      const poNumber = await sql.transaction(async tx => {
        const num = await nextSequenceCode(tx, 'purchase_order');
        await tx`
          INSERT INTO purchase_orders (id, po_number, product_id, supplier_id, qty, received_qty, unit_cost, status, po_date, idempotency_key)
          VALUES (${poId}, ${num}, ${prod.id}, ${supplierId}, ${qty}, 0, ${unitCost}, 'Pending', ${today}, ${idempotencyKey})
        `;
        await tx`
          INSERT INTO purchase_items (purchase_order_id, product_id, qty, unit_cost)
          VALUES (${poId}, ${prod.id}, ${qty}, ${unitCost})
        `;
        return num;
      });

      return sendJson(res, 201, {
        ok: true,
        po: {
          id: poId,
          poNumber,
          productId: prod.id,
          supplierId,
          qty,
          receivedQty: 0,
          unitCost,
          status: 'Pending',
          date: today
        }
      });
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const poId = String(body.poId || '').trim();
      const action = String(body.action || 'receive');

      if (!poId) {
        return sendJson(res, 400, { ok: false, error: 'PO ID is required.' });
      }

      if (action === 'approve') {
        const actorUser = await requireAuth(req, res, sql, ['admin', 'manager']);
        if (!actorUser) return;

        const updated = await sql`
          UPDATE purchase_orders
          SET status = 'Approved', approved_by = ${actorUser.id}
          WHERE id = ${poId} AND status = 'Pending'
        `;
        if (!updated.affectedRows) {
          return sendJson(res, 400, { ok: false, error: 'Pending PO not found.' });
        }
        return sendJson(res, 200, { ok: true, poId, status: 'Approved' });
      }

      if (action === 'cancel') {
        const actorUser = await requireAuth(req, res, sql, ['admin', 'manager']);
        if (!actorUser) return;
        const updated = await sql`
          UPDATE purchase_orders SET status = 'Cancelled'
          WHERE id = ${poId} AND status IN ('Pending', 'Approved') AND received_qty = 0
        `;
        if (!updated.affectedRows) {
          return sendJson(res, 400, { ok: false, error: 'Only unreceived Pending/Approved POs can be cancelled.' });
        }
        return sendJson(res, 200, { ok: true, poId, status: 'Cancelled' });
      }

      const actorUser = await requireAuth(req, res, sql, ['admin', 'manager', 'staff']);
      if (!actorUser) return;

      const poRows = await sql`SELECT * FROM purchase_orders WHERE id = ${poId}`;
      if (!poRows.length || !['Pending', 'Approved', 'Partially Received'].includes(poRows[0].status)) {
        return sendJson(res, 400, { ok: false, error: 'Receivable PO not found or already fully received.' });
      }
      const po = poRows[0];
      const prevReceived = Number(po.received_qty || 0);
      const remaining = Number(po.qty) - prevReceived;
      const receiveQty = body.receiveQty !== undefined ? Number(body.receiveQty) : remaining;

      if (!Number.isInteger(receiveQty) || receiveQty <= 0 || receiveQty > remaining) {
        return sendJson(res, 400, { ok: false, error: `Receive quantity must be between 1 and ${remaining}.` });
      }

      const prodRows = await sql`SELECT stock FROM products WHERE id = ${po.product_id}`;
      if (!prodRows.length) {
        return sendJson(res, 404, { ok: false, error: 'Linked product not found.' });
      }
      const prevBalance = Number(prodRows[0].stock);
      const expectedBalance = prevBalance + receiveQty;
      const newReceived = prevReceived + receiveQty;
      const nextStatus = newReceived >= Number(po.qty) ? 'Received' : 'Partially Received';
      const txId = `TX-${Date.now().toString().slice(-6)}`;
      const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const actorRole = actorUser.role.toUpperCase();
      const notes = nextStatus === 'Partially Received'
        ? `Partial PO receipt (${newReceived}/${po.qty})`
        : `Full PO receipt (${newReceived}/${po.qty})`;

      const poRef = po.po_number || poId;
      const txResult = await sql.transaction(async tx => {
        const txNumber = await nextSequenceCode(tx, 'transaction');
        const poUpd = await tx`
          UPDATE purchase_orders
          SET status = ${nextStatus}, received_qty = ${newReceived}
          WHERE id = ${poId} AND received_qty = ${prevReceived}
        `;
        const prodUpd = await tx`
          UPDATE products
          SET stock = stock + ${receiveQty}, updated_at = NOW()
          WHERE id = ${po.product_id} AND stock = ${prevBalance}
        `;
        if (!poUpd.affectedRows || !prodUpd.affectedRows) {
          throw new Error('CONFLICT');
        }
        await tx`
          INSERT INTO inventory_transactions (id, tx_number, tx_date, product_id, type, change_qty, previous_balance, balance, ref, actor, user_id, notes)
          VALUES (${txId}, ${txNumber}, ${nowStr.slice(0, 10)}, ${po.product_id}, 'Purchase Receipt', ${receiveQty}, ${prevBalance}, ${expectedBalance}, ${poRef}, ${actorRole}, ${actorUser.id}, ${notes})
        `;
        return txNumber;
      }).catch(err => {
        if (err.message === 'CONFLICT') return null;
        throw err;
      });

      if (!txResult) {
        return sendJson(res, 409, { ok: false, error: 'Duplicate or concurrent PO receipt detected.' });
      }

      return sendJson(res, 200, {
        ok: true,
        poId,
        poNumber: poRef,
        status: nextStatus,
        receivedQty: newReceived,
        productId: po.product_id,
        newStock: expectedBalance,
        transaction: {
          id: txId,
          txNumber: txResult,
          date: nowStr,
          productId: po.product_id,
          type: 'Purchase Receipt',
          change: receiveQty,
          previousBalance: prevBalance,
          balance: expectedBalance,
          ref: poRef,
          actor: actorRole,
          notes
        }
      });
    }

    if (req.method === 'DELETE') {
      if (!(await requireAuth(req, res, sql, ['admin']))) return;
      const url = new URL(req.url, 'http://localhost');
      const body = await readJsonBody(req).catch(() => ({}));
      const poId = String(url.searchParams.get('poId') || body.poId || '').trim();
      if (!poId) {
        return sendJson(res, 400, { ok: false, error: 'PO ID is required.' });
      }
      await sql`DELETE FROM purchase_orders WHERE id = ${poId} AND status IN ('Pending', 'Cancelled') AND received_qty = 0`;
      return sendJson(res, 200, { ok: true, deletedId: poId });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
