const { ensureSchemaAndSeed, nextSequenceCode } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

const ALLOWED_TYPES = ['Opening Balance', 'Customer Return', 'Damaged Stock', 'Manual Adjustment'];

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const actorUser = await requireAuth(req, res, sql, ['admin', 'manager', 'staff']);
    if (!actorUser) return;

    const body = await readJsonBody(req);
    const productId = String(body.productId || '').trim();
    const type = String(body.type || '').trim();
    const rawQty = Number(body.qty);
    const ref = String(body.ref || 'ADJ-' + Date.now().toString().slice(-5)).trim();
    const notes = String(body.notes || '').trim();

    if (!productId || !ALLOWED_TYPES.includes(type) || !Number.isInteger(rawQty) || rawQty === 0) {
      return sendJson(res, 400, { ok: false, error: 'Valid productId, movement type, and non-zero integer qty are required.' });
    }

    if (type === 'Damaged Stock' && actorUser.role === 'staff' && Math.abs(rawQty) > 50) {
      return sendJson(res, 403, { ok: false, error: 'Large write-offs (>50 units) require Manager or Admin approval.' });
    }

    const prodRows = await sql`SELECT id, sku, name, stock FROM products WHERE id = ${productId} AND is_active = 1`;
    if (!prodRows.length) {
      return sendJson(res, 404, { ok: false, error: 'Product not found.' });
    }

    const prevBalance = Number(prodRows[0].stock);
    let changeQty = rawQty;
    if (type === 'Damaged Stock') {
      changeQty = -Math.abs(rawQty);
    } else if (type === 'Customer Return' || type === 'Opening Balance') {
      changeQty = Math.abs(rawQty);
    }

    const newBalance = prevBalance + changeQty;
    if (newBalance < 0) {
      return sendJson(res, 400, { ok: false, error: `Cannot reduce stock below 0 (Current: ${prevBalance}, Change: ${changeQty}).` });
    }

    const txId = `TX-${Date.now().toString().slice(-6)}`;
    const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const actorLabel = `${actorUser.name} (${actorUser.role.toUpperCase()})`;
    const cleanRef = type === 'Opening Balance' ? prodRows[0].sku : ref;

    // Optimistic concurrency guard: WHERE id = productId AND stock = prevBalance
    const txNumber = await sql.transaction(async tx => {
      const num = await nextSequenceCode(tx, 'transaction');
      const upd = await tx`
        UPDATE products
        SET stock = ${newBalance}, updated_at = NOW()
        WHERE id = ${productId} AND stock = ${prevBalance}
      `;
      if (!upd.affectedRows) throw new Error('CONFLICT');
      await tx`
        INSERT INTO inventory_transactions (id, tx_number, tx_date, product_id, type, change_qty, previous_balance, balance, ref, actor, user_id, notes)
        VALUES (${txId}, ${num}, ${nowStr.slice(0, 10)}, ${productId}, ${type}, ${changeQty}, ${prevBalance}, ${newBalance}, ${cleanRef}, ${actorLabel}, ${actorUser.id}, ${notes})
      `;
      return num;
    }).catch(err => {
      if (err.message === 'CONFLICT') return null;
      throw err;
    });

    if (!txNumber) {
      return sendJson(res, 409, { ok: false, error: 'Concurrent stock update detected. Please refresh and try again.' });
    }

    return sendJson(res, 201, {
      ok: true,
      newStock: newBalance,
      transaction: {
        id: txId,
        txNumber,
        date: nowStr,
        productId,
        type,
        change: changeQty,
        previousBalance: prevBalance,
        balance: newBalance,
        ref: cleanRef,
        actor: actorLabel,
        notes
      }
    });
  } catch (err) {
    return handleApiError(res, err);
  }
};
