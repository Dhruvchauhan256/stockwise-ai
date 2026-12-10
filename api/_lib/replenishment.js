function computeDemandStd(historyRows) {
  if (!Array.isArray(historyRows) || historyRows.length < 2) return 0;
  const vals = historyRows.map(r => Number(r.units_sold || 0));
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length - 1);
  return Math.sqrt(variance);
}

/**
 * Compute intelligent replenishment recommendation for a single product.
 * Integrates inventory, supplier lead time & variability, saved ML forecasts,
 * confirmed incoming POs, reservations, backorders, MOQ, and pack-size constraints.
 */
function calculateReplenishmentRecommendation({
  product,
  supplier,
  confirmedIncomingQty = 0,
  latestForecast = null,
  historyRows = [],
  reviewPeriodDays = 7,
  latestDecision = null
}) {
  const leadTime = Math.max(1, Number(supplier?.lead_time ?? supplier?.leadTime ?? 5));
  const leadTimeStd = Math.max(0, Number(supplier?.lead_time_std ?? supplier?.leadTimeStd ?? 0));
  const reviewPeriod = Math.max(1, Number(reviewPeriodDays || 7));
  const protectionPeriod = leadTime + reviewPeriod;

  const availableStock = Math.max(0, Number(product.stock || 0));
  const reservedStock = Math.max(0, Number(product.reserved_stock ?? product.reservedStock ?? 0));
  const backorderQty = Math.max(0, Number(product.backorder_qty ?? product.backorderQty ?? 0));
  const incomingStock = Math.max(0, Number(confirmedIncomingQty || 0));

  // Task 3: Inventory Position = Available + Confirmed Incoming - Reserved - Backorders
  const inventoryPosition = availableStock + incomingStock - reservedStock - backorderQty;

  // Determine demand rate: prefer latest saved ML forecast if available
  const histCount = historyRows.length || Number(product.history_days ?? product.historyDays ?? 0);
  const historicalAdd = Number(product.avg_daily_demand ?? product.avgDailyDemand ?? 0);

  let demandSource = 'Historical ADD';
  let forecastModel = null;
  let dailyDemand = historicalAdd;
  let forecastDemandProtection = Math.round(dailyDemand * protectionPeriod * 100) / 100;

  if (latestForecast && Number(latestForecast.horizon_days) > 0 && Number(latestForecast.predicted_total) >= 0) {
    forecastModel = latestForecast.model_name;
    const fcDaily = Number(latestForecast.predicted_total) / Number(latestForecast.horizon_days);
    dailyDemand = Number(fcDaily.toFixed(2));
    demandSource = `ML Forecast (${forecastModel})`;

    let parsedFutY = null;
    try {
      const parsed = JSON.parse(latestForecast.forecast_json || '{}');
      if (Array.isArray(parsed.futY) && parsed.futY.length > 0) parsedFutY = parsed.futY;
    } catch (_) {}

    if (parsedFutY && parsedFutY.length >= protectionPeriod) {
      forecastDemandProtection = Number(
        parsedFutY.slice(0, protectionPeriod).reduce((s, v) => s + Number(v || 0), 0).toFixed(2)
      );
    } else {
      forecastDemandProtection = Number((dailyDemand * protectionPeriod).toFixed(2));
    }
  }

  // Task 2: Safety Stock (Statistical variability when >=14d history, else configured buffer policy)
  const zScore = Math.max(0.5, Number(product.service_level_z ?? product.serviceLevelZ ?? 1.65));
  const demandStd = computeDemandStd(historyRows);
  const bufferDays = Math.max(0, Number(product.buffer_days ?? product.bufferDays ?? 2));
  const configuredSafetyStock = Math.max(0, Number(product.safety_stock ?? product.safetyStock ?? 0));

  let safetyStock = 0;
  let safetyStockPolicy = '';
  if (histCount >= 14 && demandStd > 0) {
    const combinedVar = leadTime * (demandStd ** 2) + (dailyDemand ** 2) * (leadTimeStd ** 2);
    safetyStock = Math.max(configuredSafetyStock, Math.ceil(zScore * Math.sqrt(Math.max(0, combinedVar))));
    safetyStockPolicy = `Statistical (z=${zScore}, σD=${demandStd.toFixed(2)}${leadTimeStd > 0 ? `, σL=${leadTimeStd}` : ''})`;
  } else {
    const bufferSs = Math.ceil(dailyDemand * bufferDays);
    safetyStock = Math.max(configuredSafetyStock, bufferSs);
    safetyStockPolicy = configuredSafetyStock > bufferSs
      ? 'Configured Fixed Buffer'
      : `Configured Buffer (${bufferDays}d × ADD)`;
  }

  // Task 1: Reorder Point = (Average Daily Demand × Supplier Lead Time) + Safety Stock
  const rop = Math.ceil(dailyDemand * leadTime + safetyStock);

  // Task 4: Target Stock = Protection Period Forecast Demand + Safety Stock
  const targetStock = Math.ceil(forecastDemandProtection + safetyStock);

  // Task 5: Order Quantity = max(0, Target Stock - Inventory Position), with MOQ & Pack-Size constraints
  const moq = Math.max(1, Number(product.moq ?? 1));
  const packSize = Math.max(1, Number(product.pack_size ?? product.packSize ?? 1));
  const needsReorder = inventoryPosition <= rop;
  const rawOrderQty = needsReorder ? Math.max(0, Math.ceil(targetStock - inventoryPosition)) : 0;

  let suggestedQty = 0;
  if (rawOrderQty > 0) {
    suggestedQty = Math.max(rawOrderQty, moq);
    if (packSize > 1) {
      suggestedQty = Math.ceil(suggestedQty / packSize) * packSize;
    }
  }

  const costPrice = Number(product.cost_price ?? product.costPrice ?? 0);
  const estimatedCost = Number((suggestedQty * costPrice).toFixed(2));
  const daysCover = dailyDemand > 0 ? Number((Math.max(0, availableStock - reservedStock - backorderQty) / dailyDemand).toFixed(1)) : 999;

  // Urgency classification
  let urgency = 'OK';
  if (availableStock <= 0 || backorderQty > 0 || (needsReorder && daysCover <= leadTime * 0.5)) {
    urgency = 'Critical';
  } else if (needsReorder && daysCover <= leadTime) {
    urgency = 'High';
  } else if (needsReorder) {
    urgency = 'Medium';
  }

  return {
    productId: product.id,
    sku: product.sku,
    productName: product.name,
    supplierId: supplier?.id || product.supplier_id,
    supplierName: supplier?.name || 'Unknown Supplier',
    leadTime,
    leadTimeStd,
    reviewPeriod,
    protectionPeriod,
    availableStock,
    confirmedIncomingQty: incomingStock,
    reservedStock,
    backorderQty,
    inventoryPosition,
    dailyDemand,
    demandSource,
    forecastModel,
    forecastDemandProtection,
    safetyStock,
    safetyStockPolicy,
    demandStd: Number(demandStd.toFixed(2)),
    zScore,
    rop,
    targetStock,
    moq,
    packSize,
    rawOrderQty,
    suggestedQty,
    unitCost: costPrice,
    estimatedCost,
    daysCover,
    needsReorder,
    urgency,
    latestDecision: latestDecision ? {
      status: latestDecision.status,
      approvedQty: latestDecision.approved_qty,
      poId: latestDecision.po_id,
      reason: latestDecision.reason,
      decidedBy: latestDecision.decided_by,
      decidedAt: latestDecision.decided_at
    } : null
  };
}

module.exports = {
  calculateReplenishmentRecommendation
};
