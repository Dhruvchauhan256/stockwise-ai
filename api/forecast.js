const { ensureSchemaAndSeed, retrainBenchmarks, loadFullState } = require('./_lib/db');
const { sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

function getMlServiceUrl() {
  return (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
}

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'GET') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager', 'staff'], false))) return;
      const url = new URL(req.url, 'http://localhost');
      const productId = String(url.searchParams.get('productId') || '').trim();
      const horizon = Math.min(30, Math.max(1, Number(url.searchParams.get('horizon') || 7)));
      const model = String(url.searchParams.get('model') || 'auto');

      if (!productId) {
        return sendJson(res, 400, { ok: false, error: 'productId is required.' });
      }

      const series = await sql`
        SELECT product_id,
               TO_CHAR(sale_date, 'YYYY-MM-DD') AS sale_date,
               units_sold,
               revenue,
               promo_flag,
               day_of_week,
               is_weekend,
               COALESCE(data_source, 'actual') AS data_source,
               COALESCE(stockout_flag, 0) AS stockout_flag
        FROM daily_sales_history
        WHERE product_id = ${productId}
        ORDER BY sale_date ASC
      `;

      if (!series.length) {
        return sendJson(res, 400, {
          ok: false,
          error: `No historical sales records exist in Neon PostgreSQL for product ${productId}. Record sales or import history before forecasting.`
        });
      }

      const artifactRows = await sql`
        SELECT model_b64, metadata_json
        FROM ml_artifacts
        WHERE product_id = ${productId}
        LIMIT 1
      `;
      let savedMeta = null;
      let modelB64 = null;
      if (artifactRows.length) {
        modelB64 = artifactRows[0].model_b64;
        try { savedMeta = JSON.parse(artifactRows[0].metadata_json); } catch (_) {}
      }

      const mlUrl = `${getMlServiceUrl()}/forecast`;
      let mlRes;
      try {
        mlRes = await fetch(mlUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            product_id: productId,
            horizon,
            model,
            model_b64: modelB64,
            saved_meta: savedMeta,
            records: series.map(r => ({
              product_id: r.product_id,
              sale_date: r.sale_date,
              units_sold: Number(r.units_sold),
              revenue: Number(r.revenue || 0),
              promo_flag: Boolean(r.promo_flag),
              day_of_week: Number(r.day_of_week),
              is_weekend: Boolean(r.is_weekend),
              data_source: r.data_source || 'actual',
              stockout_flag: Boolean(r.stockout_flag)
            }))
          })
        });
      } catch (connErr) {
        return sendJson(res, 503, {
          ok: false,
          error: `Python ML Forecasting Service is unavailable (${getMlServiceUrl()}). Start FastAPI service to generate scikit-learn forecasts.`
        });
      }

      const mlData = await mlRes.json().catch(() => ({}));
      if (!mlRes.ok || !mlData.ok) {
        return sendJson(res, mlRes.status >= 400 ? mlRes.status : 502, {
          ok: false,
          error: mlData.detail || mlData.error || 'Python ML service failed to generate forecast.'
        });
      }

      const forecast = mlData.forecast;
      const predictedTotal = forecast.futY.reduce((a, b) => a + b, 0);

      await sql.transaction([
        sql`
          INSERT INTO forecasts (product_id, model_name, horizon_days, predicted_total, forecast_json)
          VALUES (${productId}, ${forecast.activeModel}, ${horizon}, ${predictedTotal}, ${JSON.stringify(forecast)})
        `,
        sql`
          UPDATE products
          SET model_used = ${forecast.activeModel},
              history_days = ${series.length},
              updated_at = NOW()
          WHERE id = ${productId}
        `
      ]);

      return sendJson(res, 200, { ok: true, productId, horizon, historyCount: series.length, forecast });
    }

    if (req.method === 'POST') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const result = await retrainBenchmarks(sql);
      if (!result || !result.ok) {
        return sendJson(res, 503, {
          ok: false,
          error: result?.error || 'Python ML service is unavailable for retraining.'
        });
      }
      const state = await loadFullState(sql);
      return sendJson(res, 200, {
        ok: true,
        trainedProducts: result.trainedProducts,
        modelBenchmarks: state.modelBenchmarks,
        products: state.products
      });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
