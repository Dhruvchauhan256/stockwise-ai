const { ensureSchemaAndSeed, nextSequenceCode } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const actorUser = await requireAuth(req, res, sql, ['admin', 'manager', 'staff']);
    if (!actorUser) return;

    const body = await readJsonBody(req);
    const saleId = String(body.saleId || '').trim();
    const productId = String(body.productId || '').trim();
    const qty = Number(body.qty);
    const reason = String(body.reason || '').trim();
    const refundMethod = String(body.refundMethod || 'Cash').trim();
    const condition = body.condition === 'Damaged' ? 'Damaged' : 'Restock';

    if (!saleId || !productId || !Number.isInteger(qty) || qty <= 0 || !reason) {
      return sendJson(res, 400, { ok: false, error: 'saleId, productId, positive integer qty, and reason are required.' });
    }

    const [saleRows, itemRows, prevRetRows, prodRows] = await Promise.all([
      sql`SELECT id, total, profit, discount_pct FROM sales WHERE id = ${saleId}`,
      sql`SELECT qty, unit_price, unit_cost FROM sale_items WHERE sale_id = ${saleId} AND product_id = ${productId}`,
      sql`SELECT COALESCE(SUM(qty), 0) AS returned_qty FROM sales_returns WHERE sale_id = ${saleId} AND product_id = ${productId}`,
      sql`SELECT id, stock FROM products WHERE id = ${productId}`
    ]);

    if (!saleRows.length || !itemRows.length || !prodRows.length) {
      return sendJson(res, 404, { ok: false, error: 'Sale invoice or line item not found.' });
    }

    const soldQty = itemRows.reduce((s, r) => s + Number(r.qty), 0);
    const alreadyReturned = Number(prevRetRows[0].returned_qty || 0);
    if (qty > soldQty - alreadyReturned) {
      return sendJson(res, 400, {
        ok: false,
        error: `Cannot return ${qty} units. Sold: ${soldQty}, Already returned: ${alreadyReturned}.`
      });
    }

    const unitPrice = Number(itemRows[0].unit_price);
    const unitCost = Number(itemRows[0].unit_cost);
    const discPct = Number(saleRows[0].discount_pct || 0);
    const effectiveUnitPrice = unitPrice * (1 - discPct / 100);
    const refundAmount = Number((qty * effectiveUnitPrice).toFixed(2));
    const profitAdjustment = Number((qty * (effectiveUnitPrice - unitCost)).toFixed(2));

    const retId = `RET-${Date.now().toString().slice(-6)}`;
    const txId = `TX-${Date.now().toString().slice(-6)}`;
    const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const actorRole = actorUser.role.toUpperCase();
    const prevStock = Number(prodRows[0].stock);
    const newStock = condition === 'Restock' ? prevStock + qty : prevStock;
    const txType = condition === 'Restock' ? 'Customer Return' : 'Damaged Stock';
    const txChange = condition === 'Restock' ? qty : 0;
    const txNotes = condition === 'Restock'
      ? `Customer return restocked (${reason})`
      : `Damaged customer return (${qty}u not restocked: ${reason})`;

    const { returnNumber, txNumber } = await sql.transaction(async tx => {
      const retNum = await nextSequenceCode(tx, 'return');
      const txNum = await nextSequenceCode(tx, 'transaction');
      await tx`
        INSERT INTO sales_returns (id, return_number, sale_id, product_id, qty, reason, refund_amount, refund_method, \`condition\`, processed_by)
        VALUES (${retId}, ${retNum}, ${saleId}, ${productId}, ${qty}, ${reason}, ${refundAmount}, ${refundMethod}, ${condition}, ${actorUser.id})
      `;
      await tx`
        UPDATE sales
        SET total = GREATEST(0, total - ${refundAmount}),
            profit = profit - ${profitAdjustment}
        WHERE id = ${saleId}
      `;
      await tx`
        INSERT INTO inventory_transactions (id, tx_number, tx_date, product_id, type, change_qty, previous_balance, balance, ref, actor, user_id, notes)
        VALUES (${txId}, ${txNum}, ${nowStr.slice(0, 10)}, ${productId}, ${txType}, ${txChange}, ${prevStock}, ${newStock}, ${retNum}, ${actorRole}, ${actorUser.id}, ${txNotes})
      `;
      if (condition === 'Restock') {
        await tx`UPDATE products SET stock = stock + ${qty}, updated_at = NOW() WHERE id = ${productId} AND stock = ${prevStock}`;
      }
      return { returnNumber: retNum, txNumber: txNum };
    });

    return sendJson(res, 201, {
      ok: true,
      returnRecord: {
        id: retId,
        returnNumber,
        saleId,
        productId,
        qty,
        reason,
        refundAmount,
        refundMethod,
        condition,
        date: nowStr
      },
      newStock,
      transaction: {
        id: txId,
        txNumber,
        date: nowStr,
        productId,
        type: txType,
        change: txChange,
        previousBalance: prevStock,
        balance: newStock,
        ref: returnNumber,
        actor: actorRole,
        notes: txNotes
      }
    });
  } catch (err) {
    return handleApiError(res, err);
  }
};
