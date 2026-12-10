const { ensureSchemaAndSeed } = require('./_lib/db');
const { sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');
const { calculateReplenishmentRecommendation } = require('./_lib/replenishment');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);
    if (req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const actor = await requireAuth(req, res, sql);
    if (!actor) return;

    const url = new URL(req.url, 'http://localhost');
    const type = String(url.searchParams.get('type') || 'inventory').toLowerCase();
    const startDate = url.searchParams.get('startDate') || '';
    const endDate = url.searchParams.get('endDate') || '';

    const inRange = (dateStr) => {
      if (!dateStr) return true;
      const d = String(dateStr).slice(0, 10);
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    };

    if (type === 'inventory') {
      const products = await sql`SELECT * FROM products WHERE is_active = 1 ORDER BY name ASC`;
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Product Code', 'Product', 'Category', 'Stock', 'Reserved', 'Backorders', 'Cost Price (INR)', 'Selling Price (INR)', 'Stock Value (INR)', 'Status'],
        rows: products.map(p => ({
          sku: p.sku,
          name: p.name,
          category: p.category,
          stock: Number(p.stock),
          reserved: Number(p.reserved_stock || 0),
          backorders: Number(p.backorder_qty || 0),
          costPrice: Number(p.cost_price),
          sellingPrice: Number(p.selling_price),
          stockValue: Number((Number(p.stock) * Number(p.cost_price)).toFixed(2)),
          status: Number(p.stock) <= 0 ? 'Out of Stock' : p.status
        }))
      });
    }

    if (type === 'sales') {
      const sales = await sql`SELECT id, COALESCE(invoice_number, id) AS invoice_number, sale_date, user_name, payment_method, subtotal, discount_amount, tax_amount, total, profit FROM sales ORDER BY sale_date DESC, id DESC`;
      const filtered = sales.filter(s => inRange(s.sale_date));
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Invoice No.', 'Date', 'Cashier', 'Payment', 'Subtotal', 'Discount', 'Tax', 'Total Revenue', 'Gross Profit'],
        rows: filtered.map(s => ({
          invoiceNumber: s.invoice_number,
          date: String(s.sale_date).slice(0, 10),
          cashier: s.user_name,
          payment: s.payment_method || 'Cash',
          subtotal: Number(s.subtotal || s.total),
          discount: Number(s.discount_amount || 0),
          tax: Number(s.tax_amount || 0),
          total: Number(s.total),
          profit: Number(s.profit)
        }))
      });
    }

    if (type === 'profit') {
      const items = await sql`
        SELECT si.product_id, si.product_name, si.qty, si.unit_price, si.unit_cost, s.sale_date
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
      `;
      const filtered = items.filter(i => inRange(i.sale_date));
      const map = new Map();
      for (const i of filtered) {
        if (!map.has(i.product_id)) {
          map.set(i.product_id, { product: i.product_name, unitsSold: 0, revenue: 0, cogs: 0, profit: 0 });
        }
        const entry = map.get(i.product_id);
        const qty = Number(i.qty || 0);
        const rev = qty * Number(i.unit_price || 0);
        const cost = qty * Number(i.unit_cost || 0);
        entry.unitsSold += qty;
        entry.revenue += rev;
        entry.cogs += cost;
        entry.profit += (rev - cost);
      }
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Product', 'Units Sold', 'Revenue (INR)', 'COGS (INR)', 'Gross Profit (INR)', 'Margin (%)'],
        rows: Array.from(map.values()).map(r => ({
          product: r.product,
          unitsSold: r.unitsSold,
          revenue: Number(r.revenue.toFixed(2)),
          cogs: Number(r.cogs.toFixed(2)),
          profit: Number(r.profit.toFixed(2)),
          marginPct: r.revenue > 0 ? Number(((r.profit / r.revenue) * 100).toFixed(1)) : 0
        }))
      });
    }

    if (type === 'purchase') {
      const pos = await sql`
        SELECT COALESCE(po.po_number, po.id) AS po_number, po.po_date, p.sku AS product_code, p.name AS product_name, s.name AS supplier_name, po.qty, COALESCE(po.received_qty, 0) AS received_qty, po.unit_cost, po.status
        FROM purchase_orders po
        JOIN products p ON p.id = po.product_id
        JOIN suppliers s ON s.id = po.supplier_id
        ORDER BY po.po_date DESC, po.id DESC
      `;
      const filtered = pos.filter(po => inRange(po.po_date));
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Purchase No.', 'Date', 'Product Code', 'Product', 'Supplier', 'Ordered Qty', 'Received Qty', 'Unit Cost', 'Total Cost', 'Status'],
        rows: filtered.map(po => ({
          poNumber: po.po_number,
          date: String(po.po_date).slice(0, 10),
          productCode: po.product_code,
          product: po.product_name,
          supplier: po.supplier_name,
          qty: Number(po.qty),
          receivedQty: Number(po.received_qty),
          unitCost: Number(po.unit_cost),
          totalCost: Number((Number(po.qty) * Number(po.unit_cost)).toFixed(2)),
          status: po.status
        }))
      });
    }

    if (type === 'supplier') {
      const suppliers = await sql`
        SELECT COALESCE(s.supplier_code, s.id) AS supplier_code, s.name, s.city, s.lead_time, COALESCE(s.lead_time_std, 0) AS lead_time_std,
               COUNT(DISTINCT p.id) AS product_count,
               COUNT(DISTINCT po.id) AS po_count,
               COALESCE(SUM(po.qty * po.unit_cost), 0) AS total_spend
        FROM suppliers s
        LEFT JOIN products p ON p.supplier_id = s.id AND p.is_active = 1
        LEFT JOIN purchase_orders po ON po.supplier_id = s.id AND po.status <> 'Cancelled'
        WHERE s.is_active = 1
        GROUP BY s.id, s.supplier_code, s.name, s.city, s.lead_time, s.lead_time_std
        ORDER BY s.name ASC
      `;
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Supplier Code', 'Name', 'City', 'Lead Time (d)', 'Lead Time Std', 'Products', 'PO Count', 'Total Spend (INR)'],
        rows: suppliers.map(s => ({
          supplierCode: s.supplier_code,
          name: s.name,
          city: s.city,
          leadTime: Number(s.lead_time),
          leadTimeStd: Number(s.lead_time_std),
          products: Number(s.product_count),
          poCount: Number(s.po_count),
          totalSpend: Number(s.total_spend)
        }))
      });
    }

    if (type === 'transactions') {
      const txs = await sql`
        SELECT COALESCE(t.tx_number, t.id) AS tx_number, t.tx_date, p.sku AS product_code, p.name AS product_name, t.type, t.change_qty, COALESCE(t.previous_balance, 0) AS previous_balance, t.balance,
               COALESCE(s.invoice_number, po.po_number, sr.return_number, CASE WHEN t.type = 'Opening Balance' THEN p.sku ELSE t.ref END, t.ref) AS ref_display,
               t.actor, COALESCE(t.notes, '') AS notes
        FROM inventory_transactions t
        LEFT JOIN products p ON p.id = t.product_id
        LEFT JOIN sales s ON s.id = t.ref
        LEFT JOIN purchase_orders po ON po.id = t.ref
        LEFT JOIN sales_returns sr ON sr.id = t.ref
        ORDER BY t.created_at DESC, t.id DESC
      `;
      const filtered = txs.filter(t => inRange(t.tx_date));
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Transaction No.', 'Date', 'Product Code', 'Product', 'Type', 'Change', 'Prev Balance', 'New Balance', 'Reference', 'User', 'Notes'],
        rows: filtered.map(t => ({
          txNumber: t.tx_number,
          date: String(t.tx_date).slice(0, 10),
          productCode: t.product_code || '',
          product: t.product_name || '',
          type: t.type,
          change: Number(t.change_qty),
          prevBalance: Number(t.previous_balance),
          balance: Number(t.balance),
          ref: t.ref_display,
          actor: t.actor,
          notes: t.notes
        }))
      });
    }

    if (type === 'forecast') {
      const forecasts = await sql`
        SELECT f.id, p.sku AS product_code, p.name AS product_name, f.model_name, f.horizon_days, f.predicted_total, DATE_FORMAT(f.created_at, '%Y-%m-%d %H:%i') AS created_at
        FROM forecasts f
        JOIN products p ON p.id = f.product_id
        ORDER BY f.created_at DESC, f.id DESC
      `;
      const filtered = forecasts.filter(f => inRange(f.created_at));
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Forecast ID', 'Product Code', 'Product', 'Model', 'Horizon (Days)', 'Predicted Total Units', 'Generated At'],
        rows: filtered.map(f => ({
          id: f.id,
          productCode: f.product_code,
          product: f.product_name,
          model: f.model_name,
          horizonDays: Number(f.horizon_days),
          predictedTotal: Number(f.predicted_total),
          createdAt: f.created_at
        }))
      });
    }

    if (type === 'product_performance') {
      const [products, items, historyRows] = await Promise.all([
        sql`SELECT * FROM products WHERE is_active = 1 ORDER BY name ASC`,
        sql`
          SELECT si.product_id, si.qty, si.unit_price, si.unit_cost, DATE_FORMAT(s.sale_date, '%Y-%m-%d') AS sale_date
          FROM sale_items si
          JOIN sales s ON s.id = si.sale_id
        `,
        sql`SELECT product_id, DATE_FORMAT(sale_date, '%Y-%m-%d') AS sale_date, units_sold, revenue FROM daily_sales_history`
      ]);
      const perf = new Map(products.map(p => [p.id, {
        sku: p.sku,
        name: p.name,
        category: p.category,
        unitsSold: 0,
        revenue: 0,
        cogs: 0,
        profit: 0,
        stock: Number(p.stock),
        add: Number(p.avg_daily_demand || 0)
      }]));
      const filteredItems = items.filter(i => inRange(i.sale_date));
      if (filteredItems.length > 0) {
        for (const i of filteredItems) {
          const entry = perf.get(i.product_id);
          if (!entry) continue;
          const qty = Number(i.qty || 0);
          const rev = qty * Number(i.unit_price || 0);
          const cost = qty * Number(i.unit_cost || 0);
          entry.unitsSold += qty;
          entry.revenue += rev;
          entry.cogs += cost;
          entry.profit += (rev - cost);
        }
      } else {
        for (const h of historyRows.filter(x => inRange(x.sale_date))) {
          const entry = perf.get(h.product_id);
          const prod = products.find(p => p.id === h.product_id);
          if (!entry || !prod) continue;
          const u = Number(h.units_sold || 0);
          const rev = Number(h.revenue || 0) || u * Number(prod.selling_price || 0);
          const cost = u * Number(prod.cost_price || 0);
          entry.unitsSold += u;
          entry.revenue += rev;
          entry.cogs += cost;
          entry.profit += (rev - cost);
        }
      }
      const rows = Array.from(perf.values()).sort((a, b) => b.revenue - a.revenue).map(r => ({
        sku: r.sku,
        name: r.name,
        category: r.category,
        unitsSold: r.unitsSold,
        revenue: Number(r.revenue.toFixed(2)),
        cogs: Number(r.cogs.toFixed(2)),
        profit: Number(r.profit.toFixed(2)),
        marginPct: r.revenue > 0 ? Number(((r.profit / r.revenue) * 100).toFixed(1)) : 0,
        stock: r.stock,
        velocity: r.add
      }));
      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Product Code', 'Product', 'Category', 'Units Sold', 'Revenue (INR)', 'COGS (INR)', 'Gross Profit (INR)', 'Margin (%)', 'Current Stock', 'Velocity (u/day)'],
        rows
      });
    }

    if (type === 'low_stock') {
      const [products, suppliers, openPos, forecastRows, historyRows, settingsRows] = await Promise.all([
        sql`SELECT * FROM products WHERE is_active = 1 ORDER BY stock ASC, name ASC`,
        sql`SELECT id, name, lead_time, COALESCE(lead_time_std, 0) AS lead_time_std FROM suppliers WHERE is_active = 1`,
        sql`SELECT product_id, SUM(GREATEST(0, qty - COALESCE(received_qty, 0))) AS incoming_qty FROM purchase_orders WHERE status IN ('Pending', 'Partially Received') GROUP BY product_id`,
        sql`
          SELECT f.product_id, f.model_name, f.horizon_days, f.predicted_total, f.forecast_json
          FROM forecasts f
          INNER JOIN (SELECT product_id, MAX(id) AS max_id FROM forecasts GROUP BY product_id) latest
            ON f.id = latest.max_id
        `,
        sql`SELECT product_id, sale_date, units_sold FROM daily_sales_history ORDER BY sale_date ASC`,
        sql`SELECT value FROM app_settings WHERE \`key\` = 'reviewPeriodDays'`
      ]);
      const rp = Number(settingsRows[0]?.value || 7);
      const supMap = new Map(suppliers.map(s => [s.id, s]));
      const incMap = new Map(openPos.map(o => [o.product_id, Number(o.incoming_qty || 0)]));
      const fcMap = new Map(forecastRows.map(f => [f.product_id, f]));
      const histMap = new Map();
      for (const h of historyRows) {
        if (!histMap.has(h.product_id)) histMap.set(h.product_id, []);
        histMap.get(h.product_id).push(h);
      }

      const lowRows = products.map(p => calculateReplenishmentRecommendation({
        product: p,
        supplier: supMap.get(p.supplier_id) || null,
        confirmedIncomingQty: incMap.get(p.id) || 0,
        latestForecast: fcMap.get(p.id) || null,
        historyRows: histMap.get(p.id) || [],
        reviewPeriodDays: rp
      })).filter(r => r.needsReorder || r.availableStock <= 0);

      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Product Code', 'Product', 'Supplier', 'Current Stock', 'Incoming PO', 'ROP', 'Days Cover', 'Suggested Order', 'Est. Cost (INR)', 'Urgency'],
        rows: lowRows.map(r => ({
          sku: r.sku,
          product: r.productName,
          supplier: r.supplierName,
          stock: r.availableStock,
          incoming: r.confirmedIncomingQty,
          rop: r.rop,
          daysCover: r.daysCover,
          suggestedQty: r.suggestedQty,
          estimatedCost: r.estimatedCost,
          urgency: r.urgency
        }))
      });
    }

    if (type === 'replenishment') {
      const [products, suppliers, openPos, forecastRows, historyRows, settingsRows] = await Promise.all([
        sql`SELECT * FROM products WHERE is_active = 1 ORDER BY name ASC`,
        sql`SELECT id, name, lead_time, COALESCE(lead_time_std, 0) AS lead_time_std FROM suppliers WHERE is_active = 1`,
        sql`SELECT product_id, SUM(GREATEST(0, qty - COALESCE(received_qty, 0))) AS incoming_qty FROM purchase_orders WHERE status IN ('Pending', 'Partially Received') GROUP BY product_id`,
        sql`
          SELECT f.product_id, f.model_name, f.horizon_days, f.predicted_total, f.forecast_json
          FROM forecasts f
          INNER JOIN (SELECT product_id, MAX(id) AS max_id FROM forecasts GROUP BY product_id) latest
            ON f.id = latest.max_id
        `,
        sql`SELECT product_id, sale_date, units_sold FROM daily_sales_history ORDER BY sale_date ASC`,
        sql`SELECT value FROM app_settings WHERE \`key\` = 'reviewPeriodDays'`
      ]);
      const rp = Number(settingsRows[0]?.value || 7);
      const supMap = new Map(suppliers.map(s => [s.id, s]));
      const incMap = new Map(openPos.map(o => [o.product_id, Number(o.incoming_qty || 0)]));
      const fcMap = new Map(forecastRows.map(f => [f.product_id, f]));
      const histMap = new Map();
      for (const h of historyRows) {
        if (!histMap.has(h.product_id)) histMap.set(h.product_id, []);
        histMap.get(h.product_id).push(h);
      }

      const recs = products.map(p => calculateReplenishmentRecommendation({
        product: p,
        supplier: supMap.get(p.supplier_id) || null,
        confirmedIncomingQty: incMap.get(p.id) || 0,
        latestForecast: fcMap.get(p.id) || null,
        historyRows: histMap.get(p.id) || [],
        reviewPeriodDays: rp
      }));

      return sendJson(res, 200, {
        ok: true,
        type,
        columns: ['Product', 'Current Stock', 'Forecast Demand', 'Lead Time (d)', 'Safety Stock', 'ROP', 'Inv. Position', 'Target Stock', 'Suggested Qty', 'Est. Cost (INR)', 'Urgency'],
        rows: recs.map(r => ({
          product: r.productName,
          stock: r.availableStock,
          forecastDemand: r.forecastDemandProtection,
          leadTime: r.leadTime,
          safetyStock: r.safetyStock,
          rop: r.rop,
          invPosition: r.inventoryPosition,
          targetStock: r.targetStock,
          suggestedQty: r.suggestedQty,
          estimatedCost: r.estimatedCost,
          urgency: r.urgency
        }))
      });
    }

    return sendJson(res, 400, { ok: false, error: `Unsupported report type: ${type}` });
  } catch (err) {
    return handleApiError(res, err);
  }
};
