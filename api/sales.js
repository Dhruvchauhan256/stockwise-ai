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
    const items = Array.isArray(body.items) ? body.items : [];
    const discountPct = Number(body.discountPct ?? 0);
    const taxPct = Number(body.taxPct ?? 0);
    const paymentMethod = String(body.paymentMethod || 'Cash').trim();
    const idempotencyKey = body.idempotencyKey ? String(body.idempotencyKey).trim() : null;

    if (!items.length) {
      return sendJson(res, 400, { ok: false, error: 'Cart is empty.' });
    }
    if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 50) {
      return sendJson(res, 400, { ok: false, error: 'Discount must be between 0% and 50%.' });
    }
    if (discountPct > 10 && actorUser.role === 'staff') {
      return sendJson(res, 403, { ok: false, error: 'Discounts above 10% require Manager or Admin authorization.' });
    }
    if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 28) {
      return sendJson(res, 400, { ok: false, error: 'Tax must be between 0% and 28%.' });
    }

    const qtyByProd = new Map();
    for (const item of items) {
      const pid = String(item.productId || '').trim();
      const q = Number(item.qty);
      if (!pid || !Number.isInteger(q) || q <= 0) {
        return sendJson(res, 400, { ok: false, error: 'Each cart item must have a valid productId and integer qty > 0.' });
      }
      qtyByProd.set(pid, (qtyByProd.get(pid) || 0) + q);
    }

    const invId = `INV-${Date.now().toString().slice(-6)}`;
    const now = new Date();
    const nowStr = now.toISOString().slice(0, 16).replace('T', ' ');
    const dateOnly = now.toISOString().slice(0, 10);
    const dow = now.getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    const userName = `${actorUser.name} (${actorUser.role})`;
    const actorRole = actorUser.role.toUpperCase();

    let txSeq = Number(Date.now().toString().slice(-6));
    const newTransactions = [];
    const updatedStocks = {};

    let txResult;
    try {
      txResult = await sql.transaction(async tx => {
        if (idempotencyKey) {
          const dup = await tx`SELECT id FROM sales WHERE idempotency_key = ${idempotencyKey}`;
          if (dup.length) {
            const err = new Error(`Duplicate sale submission blocked (Invoice ${dup[0].id}).`);
            err.statusCode = 409;
            throw err;
          }
        }

        const dbProds = new Map();
        const sortedProductIds = Array.from(qtyByProd.keys()).sort();
        for (const productId of sortedProductIds) {
          const reqQty = qtyByProd.get(productId);
          const rows = await tx`
            SELECT id, name, stock, selling_price, cost_price
            FROM products
            WHERE id = ${productId} AND is_active = 1 AND status = 'Active'
            FOR UPDATE
          `;
          if (!rows.length) {
            const err = new Error(`Active product ${productId} not found.`);
            err.statusCode = 404;
            throw err;
          }
          if (Number(rows[0].stock) < reqQty) {
            const err = new Error(`Insufficient stock for ${rows[0].name} (Available: ${rows[0].stock}).`);
            err.statusCode = 400;
            throw err;
          }
          dbProds.set(productId, {
            id: rows[0].id,
            name: rows[0].name,
            stock: Number(rows[0].stock),
            sellingPrice: Number(rows[0].selling_price),
            costPrice: Number(rows[0].cost_price)
          });
        }

        let subtotal = 0;
        let totalCost = 0;
        const normalizedItems = items.map(item => {
          const p = dbProds.get(String(item.productId).trim());
          const q = Number(item.qty);
          subtotal += q * p.sellingPrice;
          totalCost += q * p.costPrice;
          return { productId: p.id, name: p.name, qty: q, unitPrice: p.sellingPrice, unitCost: p.costPrice };
        });

        const discountAmount = Number(((subtotal * discountPct) / 100).toFixed(2));
        const taxableAmount = subtotal - discountAmount;
        const taxAmount = Number(((taxableAmount * taxPct) / 100).toFixed(2));
        const total = Number((taxableAmount + taxAmount).toFixed(2));
        const profit = Number((taxableAmount - totalCost).toFixed(2));
        const runningStock = new Map(Array.from(dbProds.entries()).map(([id, p]) => [id, p.stock]));

        const invNum = await nextSequenceCode(tx, 'sale');
        await tx`
          INSERT INTO sales (
            id, invoice_number, sale_date, user_name, user_id, subtotal, discount_pct, discount_amount,
            tax_pct, tax_amount, payment_method, total, profit, idempotency_key
          ) VALUES (
            ${invId}, ${invNum}, ${dateOnly}, ${userName}, ${actorUser.id}, ${subtotal}, ${discountPct}, ${discountAmount},
            ${taxPct}, ${taxAmount}, ${paymentMethod}, ${total}, ${profit}, ${idempotencyKey}
          )
        `;

        for (const item of normalizedItems) {
          const prevBal = runningStock.get(item.productId);
          const newBal = prevBal - item.qty;
          runningStock.set(item.productId, newBal);
          updatedStocks[item.productId] = newBal;

          await tx`
            INSERT INTO sale_items (sale_id, product_id, product_name, qty, unit_price, unit_cost)
            VALUES (${invId}, ${item.productId}, ${item.name}, ${item.qty}, ${item.unitPrice}, ${item.unitCost})
          `;
          const prodUpd = await tx`
            UPDATE products
            SET stock = stock - ${item.qty}, days_since_last_sale = 0, updated_at = NOW()
            WHERE id = ${item.productId} AND stock >= ${item.qty}
          `;
          if (!prodUpd.affectedRows) {
            const err = new Error(`Concurrent stock conflict for ${item.name}. Please retry.`);
            err.statusCode = 409;
            throw err;
          }
          await tx`
            INSERT INTO daily_sales_history (product_id, sale_date, units_sold, revenue, promo_flag, day_of_week, is_weekend)
            VALUES (${item.productId}, ${dateOnly}, ${item.qty}, ${item.qty * item.unitPrice}, 0, ${dow}, ${isWeekend ? 1 : 0})
            ON CONFLICT (product_id, sale_date) DO UPDATE SET
              units_sold = daily_sales_history.units_sold + EXCLUDED.units_sold,
              revenue = daily_sales_history.revenue + EXCLUDED.revenue
          `;

          const txNumber = await nextSequenceCode(tx, 'transaction');
          const txId = `TX-${txSeq++}`;
          await tx`
            INSERT INTO inventory_transactions (id, tx_number, tx_date, product_id, type, change_qty, previous_balance, balance, ref, actor, user_id, notes)
            VALUES (${txId}, ${txNumber}, ${dateOnly}, ${item.productId}, 'Sale', ${-item.qty}, ${prevBal}, ${newBal}, ${invNum}, ${actorRole}, ${actorUser.id}, ${`POS ${paymentMethod} sale`})
          `;
          newTransactions.push({
            id: txId,
            txNumber,
            date: nowStr,
            productId: item.productId,
            type: 'Sale',
            change: -item.qty,
            previousBalance: prevBal,
            balance: newBal,
            ref: invNum,
            actor: actorRole,
            notes: `POS ${paymentMethod} sale`
          });
        }

        return { invoiceNumber: invNum, subtotal, discountAmount, taxAmount, total, profit, normalizedItems };
      });
    } catch (txErr) {
      if (txErr && txErr.statusCode) {
        return sendJson(res, txErr.statusCode, { ok: false, error: txErr.message });
      }
      throw txErr;
    }

    const { invoiceNumber, subtotal, discountAmount, taxAmount, total, profit, normalizedItems } = txResult;

    return sendJson(res, 201, {
      ok: true,
      sale: {
        id: invId,
        invoiceNumber,
        date: nowStr,
        user: userName,
        subtotal,
        discountPct,
        discountAmount,
        taxPct,
        taxAmount,
        paymentMethod,
        total,
        profit,
        items: normalizedItems
      },
      updatedStocks,
      transactions: newTransactions
    });
  } catch (err) {
    return handleApiError(res, err);
  }
};
