const fs = require('fs');
const path = require('path');
const { ensureSchemaAndSeed } = require('./_lib/db');
const { sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');
const { calculateReplenishmentRecommendation } = require('./_lib/replenishment');

function loadSavedModelMeta(productId) {
  try {
    const metaPath = path.join(__dirname, '..', 'ml', 'saved_models', `${productId}.meta.json`);
    if (fs.existsSync(metaPath)) {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    }
  } catch (_) {}
  return null;
}

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);
    if (req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const actor = await requireAuth(req, res, sql);
    if (!actor) return;

    const url = new URL(req.url, 'http://localhost');
    const startDate = url.searchParams.get('startDate') || '';
    const endDate = url.searchParams.get('endDate') || '';

    const [
      products,
      suppliers,
      openPos,
      allPos,
      txRows,
      salesRows,
      saleItems,
      historyRows,
      forecastRows,
      modelVersions,
      settingsRows
    ] = await Promise.all([
      sql`SELECT * FROM products WHERE is_active = 1 ORDER BY created_at DESC, id ASC`,
      sql`SELECT id, name, lead_time, COALESCE(lead_time_std, 0) AS lead_time_std FROM suppliers WHERE is_active = 1`,
      sql`
        SELECT product_id, SUM(GREATEST(0, qty - COALESCE(received_qty, 0))) AS incoming_qty
        FROM purchase_orders
        WHERE status IN ('Pending', 'Partially Received')
        GROUP BY product_id
      `,
      sql`SELECT id, status, qty, unit_cost, DATE_FORMAT(po_date, '%Y-%m-%d') AS po_date FROM purchase_orders`,
      sql`SELECT COALESCE(t.tx_number, t.id) AS id, DATE_FORMAT(t.tx_date, '%Y-%m-%d') AS tx_date, t.product_id, t.type, t.change_qty, t.balance, COALESCE(s.invoice_number, po.po_number, sr.return_number, CASE WHEN t.type = 'Opening Balance' THEN p.sku ELSE t.ref END, t.ref) AS ref, t.actor FROM inventory_transactions t LEFT JOIN products p ON p.id = t.product_id LEFT JOIN sales s ON s.id = t.ref LEFT JOIN purchase_orders po ON po.id = t.ref LEFT JOIN sales_returns sr ON sr.id = t.ref ORDER BY t.created_at DESC, t.id DESC LIMIT 100`,
      sql`SELECT id, DATE_FORMAT(sale_date, '%Y-%m-%d') AS sale_date, total, profit, created_at FROM sales ORDER BY sale_date ASC, id ASC`,
      sql`
        SELECT si.sale_id, si.product_id, si.product_name, si.qty, si.unit_price, si.unit_cost, DATE_FORMAT(s.sale_date, '%Y-%m-%d') AS sale_date
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
        ORDER BY s.sale_date ASC
      `,
      sql`SELECT product_id, DATE_FORMAT(sale_date, '%Y-%m-%d') AS sale_date, units_sold, revenue, is_weekend, promo_flag FROM daily_sales_history ORDER BY sale_date ASC`,
      sql`
        SELECT f.product_id, f.model_name, f.horizon_days, f.predicted_total, f.forecast_json, f.created_at
        FROM forecasts f
        INNER JOIN (SELECT product_id, MAX(id) AS max_id FROM forecasts GROUP BY product_id) latest
          ON f.id = latest.max_id
      `,
      sql`SELECT model_name, mae, rmse, wape, bias, status, trained_rows, trained_at FROM model_versions ORDER BY rmse ASC`,
      sql`SELECT \`key\`, value FROM app_settings WHERE \`key\` = 'reviewPeriodDays'`
    ]);

    const inRange = (dateStr) => {
      if (!dateStr) return true;
      const d = String(dateStr).slice(0, 10);
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    };

    const filteredSales = salesRows.filter(s => inRange(s.sale_date));
    const filteredSaleItems = saleItems.filter(si => inRange(si.sale_date));
    const filteredHistory = historyRows.filter(h => inRange(h.sale_date));

    const reviewPeriodDays = Number(settingsRows[0]?.value || 7);
    const supplierMap = new Map(suppliers.map(s => [s.id, s]));
    const incomingMap = new Map(openPos.map(po => [po.product_id, Number(po.incoming_qty || 0)]));
    const forecastMap = new Map(forecastRows.map(f => [f.product_id, f]));
    const historyByProd = new Map();
    for (const h of historyRows) {
      if (!historyByProd.has(h.product_id)) historyByProd.set(h.product_id, []);
      historyByProd.get(h.product_id).push(h);
    }

    // MODULE 1: Business Dashboard KPIs
    const todayStr = new Date().toISOString().slice(0, 10);
    const monthPrefix = todayStr.slice(0, 7);

    const todaySalesList = salesRows.filter(s => String(s.sale_date).slice(0, 10) === todayStr);
    const monthSalesList = salesRows.filter(s => String(s.sale_date).slice(0, 7) === monthPrefix);

    const repList = products.map(p =>
      calculateReplenishmentRecommendation({
        product: p,
        supplier: supplierMap.get(p.supplier_id) || null,
        confirmedIncomingQty: incomingMap.get(p.id) || 0,
        latestForecast: forecastMap.get(p.id) || null,
        historyRows: historyByProd.get(p.id) || [],
        reviewPeriodDays
      })
    );

    const validPos = allPos.filter(po => po.status !== 'Cancelled' && inRange(po.po_date));
    const totalOrders = filteredSales.length;
    const totalRev = Number(filteredSales.reduce((s, x) => s + Number(x.total || 0), 0).toFixed(2));
    const dashboard = {
      totalProducts: products.length,
      totalInventoryUnits: products.reduce((s, p) => s + Number(p.stock || 0), 0),
      inventoryValuationCost: Number(products.reduce((s, p) => s + Number(p.stock || 0) * Number(p.cost_price || 0), 0).toFixed(2)),
      inventoryValuationRetail: Number(products.reduce((s, p) => s + Number(p.stock || 0) * Number(p.selling_price || 0), 0).toFixed(2)),
      todaySales: Number(todaySalesList.reduce((s, x) => s + Number(x.total || 0), 0).toFixed(2)),
      todayProfit: Number(todaySalesList.reduce((s, x) => s + Number(x.profit || 0), 0).toFixed(2)),
      monthlySales: Number(monthSalesList.reduce((s, x) => s + Number(x.total || 0), 0).toFixed(2)),
      totalRevenue: totalRev,
      grossProfit: Number(filteredSales.reduce((s, x) => s + Number(x.profit || 0), 0).toFixed(2)),
      averageOrderValue: totalOrders > 0 ? Number((totalRev / totalOrders).toFixed(2)) : 0,
      totalPurchasesCount: validPos.length,
      totalPurchasesSpend: Number(validPos.reduce((s, po) => s + Number(po.qty || 0) * Number(po.unit_cost || 0), 0).toFixed(2)),
      lowStockProducts: repList.filter(r => r.needsReorder && r.availableStock > 0).length,
      outOfStockProducts: products.filter(p => Number(p.stock || 0) <= 0).length,
      pendingPurchaseOrders: allPos.filter(po => po.status === 'Pending' || po.status === 'Partially Received').length
    };

    // MODULE 2: Sales Analytics
    const dailyMap = new Map();
    const weeklyMap = new Map();
    const monthlyMap = new Map();
    const yearlyMap = new Map();

    const getIsoWeek = (dStr) => {
      const d = new Date(dStr + 'T00:00:00Z');
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
      return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
    };

    for (const s of filteredSales) {
      const d = String(s.sale_date).slice(0, 10);
      const m = d.slice(0, 7);
      const y = d.slice(0, 4);
      const w = getIsoWeek(d);
      const rev = Number(s.total || 0);
      const prof = Number(s.profit || 0);

      for (const [map, key] of [[dailyMap, d], [weeklyMap, w], [monthlyMap, m], [yearlyMap, y]]) {
        if (!map.has(key)) map.set(key, { period: key, revenue: 0, profit: 0, units: 0, orders: 0 });
        const entry = map.get(key);
        entry.revenue += rev;
        entry.profit += prof;
        entry.orders += 1;
      }
    }
    for (const si of filteredSaleItems) {
      const d = String(si.sale_date).slice(0, 10);
      const qty = Number(si.qty || 0);
      for (const [map, key] of [[dailyMap, d], [weeklyMap, getIsoWeek(d)], [monthlyMap, d.slice(0, 7)], [yearlyMap, d.slice(0, 4)]]) {
        if (map.has(key)) map.get(key).units += qty;
      }
    }

    const toArr = (map) => Array.from(map.values()).sort((a, b) => a.period.localeCompare(b.period)).map(x => ({
      ...x,
      revenue: Number(x.revenue.toFixed(2)),
      profit: Number(x.profit.toFixed(2))
    }));

    // Product performance from actual sale_items (+ fallback to daily_sales_history when sale_items is empty)
    const prodPerfMap = new Map(products.map(p => [p.id, {
      productId: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category,
      unitsSold: 0,
      revenue: 0,
      cogs: 0,
      profit: 0
    }]));

    for (const si of filteredSaleItems) {
      const entry = prodPerfMap.get(si.product_id);
      if (!entry) continue;
      const qty = Number(si.qty || 0);
      const rev = qty * Number(si.unit_price || 0);
      const cost = qty * Number(si.unit_cost || 0);
      entry.unitsSold += qty;
      entry.revenue += rev;
      entry.cogs += cost;
      entry.profit += (rev - cost);
    }

    // If no POS sale_items exist in range, use daily_sales_history actuals for consumption value
    const hasSaleItems = filteredSaleItems.length > 0;
    if (!hasSaleItems && filteredHistory.length > 0) {
      for (const h of filteredHistory) {
        const entry = prodPerfMap.get(h.product_id);
        const prod = products.find(p => p.id === h.product_id);
        if (!entry || !prod) continue;
        const units = Number(h.units_sold || 0);
        const rev = Number(h.revenue || 0) || units * Number(prod.selling_price || 0);
        const cost = units * Number(prod.cost_price || 0);
        entry.unitsSold += units;
        entry.revenue += rev;
        entry.cogs += cost;
        entry.profit += (rev - cost);
      }
    }

    const prodPerfList = Array.from(prodPerfMap.values()).map(x => ({
      ...x,
      revenue: Number(x.revenue.toFixed(2)),
      cogs: Number(x.cogs.toFixed(2)),
      profit: Number(x.profit.toFixed(2)),
      marginPct: x.revenue > 0 ? Number(((x.profit / x.revenue) * 100).toFixed(1)) : 0
    }));

    const topSellingProducts = [...prodPerfList].sort((a, b) => b.revenue - a.revenue).slice(0, 5);
    const lowPerformingProducts = [...prodPerfList].sort((a, b) => a.revenue - b.revenue).slice(0, 5);

    const catSalesMap = new Map();
    for (const p of prodPerfList) {
      if (!catSalesMap.has(p.category)) catSalesMap.set(p.category, { category: p.category, revenue: 0, profit: 0, unitsSold: 0 });
      const c = catSalesMap.get(p.category);
      c.revenue += p.revenue;
      c.profit += p.profit;
      c.unitsSold += p.unitsSold;
    }
    const categorySales = Array.from(catSalesMap.values()).map(c => ({
      ...c,
      revenue: Number(c.revenue.toFixed(2)),
      profit: Number(c.profit.toFixed(2))
    })).sort((a, b) => b.revenue - a.revenue);

    const salesAnalytics = {
      averageOrderValue: dashboard.averageOrderValue,
      daily: toArr(dailyMap),
      weekly: toArr(weeklyMap),
      monthly: toArr(monthlyMap),
      yearly: toArr(yearlyMap),
      topSellingProducts,
      lowPerformingProducts,
      categorySales,
      grossProfitAnalysis: [...prodPerfList].sort((a, b) => b.profit - a.profit)
    };

    // MODULE 3: ABC Analysis (computed strictly from historical sales/consumption value)
    const sortedAbc = [...prodPerfList].sort((a, b) => b.revenue - a.revenue);
    const totalConsumptionValue = sortedAbc.reduce((s, p) => s + p.revenue, 0);
    let runningSum = 0;
    const abcItems = sortedAbc.map((p, idx) => {
      runningSum += p.revenue;
      const sharePct = totalConsumptionValue > 0 ? (p.revenue / totalConsumptionValue) * 100 : 0;
      const cumPct = totalConsumptionValue > 0 ? (runningSum / totalConsumptionValue) * 100 : 0;
      let abcClass = 'C';
      if (totalConsumptionValue > 0 && p.revenue > 0) {
        if (idx === 0 || cumPct <= 80) abcClass = 'A';
        else if (cumPct <= 95) abcClass = 'B';
        else abcClass = 'C';
      }
      return {
        productId: p.productId,
        sku: p.sku,
        name: p.name,
        revenue: p.revenue,
        unitsSold: p.unitsSold,
        contributionPct: Number(sharePct.toFixed(2)),
        cumulativePct: Number(cumPct.toFixed(2)),
        abcClass
      };
    });

    const abcSummary = ['A', 'B', 'C'].map(cls => {
      const items = abcItems.filter(i => i.abcClass === cls);
      return {
        abcClass: cls,
        productCount: items.length,
        revenue: Number(items.reduce((s, i) => s + i.revenue, 0).toFixed(2)),
        contributionPct: Number(items.reduce((s, i) => s + i.contributionPct, 0).toFixed(1))
      };
    });

    // MODULE 4: Slow-Moving Inventory
    const lastSaleByProd = new Map();
    for (const si of saleItems) {
      const d = String(si.sale_date).slice(0, 10);
      if (!lastSaleByProd.has(si.product_id) || d > lastSaleByProd.get(si.product_id)) {
        lastSaleByProd.set(si.product_id, d);
      }
    }
    const slowMoving = products.map(p => {
      const stock = Number(p.stock || 0);
      const cost = Number(p.cost_price || 0);
      const add = Number(p.avg_daily_demand || 0);
      const tiedUpValue = Number((stock * cost).toFixed(2));
      const daysSince = Number(p.days_since_last_sale || 0);
      const rep = repList.find(r => r.productId === p.id);
      const excessUnits = rep ? Math.max(0, stock - rep.targetStock) : 0;
      const isLowVelocity = add < 1;
      const noRecentSales = daysSince > 30;
      const isExcess = excessUnits > 0 && stock > 0;
      const flagged = stock > 0 && (isLowVelocity || noRecentSales || isExcess);
      const reasons = [];
      if (noRecentSales) reasons.push(`No sale in ${daysSince}d`);
      if (isLowVelocity) reasons.push(`Low velocity (${add}/d)`);
      if (isExcess) reasons.push(`Excess (+${excessUnits} above target)`);

      return {
        productId: p.id,
        sku: p.sku,
        name: p.name,
        stock,
        tiedUpValue,
        daysSinceLastSale: daysSince,
        avgDailyDemand: add,
        excessUnits,
        reasons: reasons.join(' • '),
        flagged
      };
    }).filter(x => x.flagged).sort((a, b) => b.tiedUpValue - a.tiedUpValue);

    const fastMoving = [...prodPerfList]
      .filter(p => p.unitsSold > 0)
      .sort((a, b) => b.unitsSold - a.unitsSold)
      .slice(0, 5);

    const deadStock = products.filter(p => {
      const stock = Number(p.stock || 0);
      const daysSince = Number(p.days_since_last_sale || 0);
      const add = Number(p.avg_daily_demand || 0);
      const perf = prodPerfMap.get(p.id);
      return stock > 0 && (daysSince >= 60 || (add <= 0.5 && (!perf || perf.unitsSold === 0)));
    }).map(p => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      stock: Number(p.stock),
      tiedUpValue: Number((Number(p.stock) * Number(p.cost_price)).toFixed(2)),
      daysSinceLastSale: Number(p.days_since_last_sale || 0)
    }));

    const txTrendMap = new Map();
    const filteredTx = txRows.filter(t => inRange(t.tx_date));
    for (const t of filteredTx) {
      const d = String(t.tx_date).slice(0, 10);
      if (!txTrendMap.has(d)) txTrendMap.set(d, { date: d, stockIn: 0, stockOut: 0 });
      const ch = Number(t.change_qty || 0);
      if (ch > 0) txTrendMap.get(d).stockIn += ch;
      else if (ch < 0) txTrendMap.get(d).stockOut += Math.abs(ch);
    }
    const stockInOutTrend = Array.from(txTrendMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    const movementHistory = filteredTx.slice(0, 20).map(t => ({
      id: t.id,
      date: t.tx_date,
      productId: t.product_id,
      productName: products.find(p => p.id === t.product_id)?.name || t.product_id,
      type: t.type,
      changeQty: Number(t.change_qty),
      balance: Number(t.balance),
      ref: t.ref,
      actor: t.actor
    }));

    // MODULE 5: Seasonal Analytics (Strictly DB-driven, no fabricated seasonal curves)
    const monthHistMap = new Map();
    let weekendUnits = 0, weekendDays = 0, weekdayUnits = 0, weekdayDays = 0;
    const distinctMonths = new Set();

    for (const h of filteredHistory) {
      const d = String(h.sale_date).slice(0, 10);
      const ym = d.slice(0, 7);
      distinctMonths.add(ym);
      const units = Number(h.units_sold || 0);
      monthHistMap.set(ym, (monthHistMap.get(ym) || 0) + units);
      if (h.is_weekend) {
        weekendUnits += units;
        weekendDays += 1;
      } else {
        weekdayUnits += units;
        weekdayDays += 1;
      }
    }

    const monthlyTrend = Array.from(monthHistMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, units]) => ({ month, units }));

    const festivalMonths = monthlyTrend.filter(m => m.month.endsWith('-10') || m.month.endsWith('-11'));
    const seasonalAnalytics = {
      hasSufficientData: filteredHistory.length >= 14,
      hasMultiMonthData: distinctMonths.size >= 2,
      totalHistoryDays: filteredHistory.length,
      monthlyTrend,
      weekendAvgUnits: weekendDays > 0 ? Number((weekendUnits / weekendDays).toFixed(2)) : null,
      weekdayAvgUnits: weekdayDays > 0 ? Number((weekdayUnits / weekdayDays).toFixed(2)) : null,
      festivalPatternNote: distinctMonths.size >= 2 && festivalMonths.length > 0
        ? `Festival window (Oct–Nov) recorded ${festivalMonths.reduce((s, m) => s + m.units, 0)} units across ${festivalMonths.length} month(s).`
        : 'Insufficient multi-month festival history in database to detect festival-specific seasonality.'
    };

    // MODULE 6: Forecast Analytics (Actual vs Predicted + Model Metrics + Version + Training Date)
    const actualVsPredicted = forecastRows.map(f => {
      const prod = products.find(p => p.id === f.product_id);
      const meta = loadSavedModelMeta(f.product_id);
      let parsed = {};
      try { parsed = JSON.parse(f.forecast_json || '{}'); } catch (_) {}
      const recentHist = (historyByProd.get(f.product_id) || []).slice(-Number(f.horizon_days || 7));
      const actualRecentTotal = recentHist.reduce((s, r) => s + Number(r.units_sold || 0), 0);

      return {
        productId: f.product_id,
        productName: prod?.name || f.product_id,
        modelName: f.model_name,
        modelVersion: meta?.model_version || 'v1',
        trainedAt: meta?.trained_at || f.created_at,
        horizonDays: Number(f.horizon_days),
        predictedTotal: Number(f.predicted_total),
        actualRecentTotal,
        histX: parsed.histX || [],
        histY: parsed.histY || [],
        futX: parsed.futX || [],
        futY: parsed.futY || []
      };
    });

    const insufficientHistoryProducts = products
      .filter(p => (historyByProd.get(p.id)?.length || Number(p.history_days || 0)) < 14)
      .map(p => ({
        productId: p.id,
        sku: p.sku,
        name: p.name,
        historyDays: historyByProd.get(p.id)?.length || Number(p.history_days || 0)
      }));

    const forecastAnalytics = {
      modelComparison: modelVersions.map(m => ({
        modelName: m.model_name,
        mae: Number(m.mae),
        rmse: Number(m.rmse),
        wape: m.wape,
        bias: m.bias,
        status: m.status,
        trainedRows: Number(m.trained_rows || 0),
        trainedAt: m.trained_at
      })),
      actualVsPredicted,
      insufficientHistoryProducts
    };

    return sendJson(res, 200, {
      ok: true,
      dateFilter: { startDate, endDate },
      dashboard,
      salesAnalytics,
      abcAnalysis: { totalConsumptionValue: Number(totalConsumptionValue.toFixed(2)), summary: abcSummary, items: abcItems },
      slowMoving,
      inventoryAnalytics: {
        fastMoving,
        deadStock,
        stockInOutTrend,
        movementHistory
      },
      seasonalAnalytics,
      forecastAnalytics
    });
  } catch (err) {
    return handleApiError(res, err);
  }
};
