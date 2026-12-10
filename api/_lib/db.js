const { Pool } = require('@neondatabase/serverless');
const { hashPassword, sanitizeUser } = require('./security');

let pool = null;

function getPostgresConnectionString() {
  const url =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.NEON_DATABASE_URL ||
    '';
  if (!url) {
    throw new Error('DATABASE_URL (Neon PostgreSQL connection string) is not configured.');
  }
  return url;
}

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: getPostgresConnectionString(),
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });
  }
  return pool;
}

function buildSqlStatement(strings, values) {
  let text = '';
  const params = [];
  for (let i = 0; i < strings.length; i++) {
    text += strings[i];
    if (i < values.length) {
      params.push(values[i] === undefined ? null : values[i]);
      text += `$${params.length}`;
    }
  }
  return { text, params };
}

function formatPgResult(result) {
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  Object.defineProperty(rows, 'affectedRows', {
    value: typeof result?.rowCount === 'number' ? result.rowCount : rows.length,
    enumerable: false
  });
  if (rows[0] && rows[0].id !== undefined) {
    Object.defineProperty(rows, 'insertId', {
      value: rows[0].id,
      enumerable: false
    });
  }
  return rows;
}

function getSql() {
  const activePool = getPool();

  function sql(strings, ...values) {
    const stmt = buildSqlStatement(strings, values);
    let execPromise = null;
    const run = () => {
      if (!execPromise) {
        execPromise = activePool.query(stmt.text, stmt.params).then(formatPgResult);
      }
      return execPromise;
    };
    return {
      _stmt: stmt,
      then(resolve, reject) {
        return run().then(resolve, reject);
      },
      catch(reject) {
        return run().catch(reject);
      }
    };
  }

  sql.transaction = async function transaction(queriesOrFn) {
    const client = await activePool.connect();
    try {
      await client.query('BEGIN');
      if (typeof queriesOrFn === 'function') {
        const txSql = (strings, ...values) => {
          const stmt = buildSqlStatement(strings, values);
          return client.query(stmt.text, stmt.params).then(formatPgResult);
        };
        const out = await queriesOrFn(txSql);
        await client.query('COMMIT');
        return out;
      }
      const results = [];
      for (const q of queriesOrFn) {
        const stmt = q && q._stmt ? q._stmt : null;
        if (!stmt) throw new Error('Invalid query in transaction');
        const res = await client.query(stmt.text, stmt.params);
        results.push(formatPgResult(res));
      }
      await client.query('COMMIT');
      return results;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };

  return sql;
}

async function retrainBenchmarks(sql) {
  const products = await sql`SELECT id, avg_daily_demand FROM products WHERE is_active = 1`;
  const allHistory = await sql`
    SELECT product_id, TO_CHAR(sale_date, 'YYYY-MM-DD') AS sale_date, units_sold, revenue,
           day_of_week, is_weekend, promo_flag,
           COALESCE(data_source, 'actual') AS data_source,
           COALESCE(stockout_flag, 0) AS stockout_flag
    FROM daily_sales_history
    ORDER BY sale_date ASC
  `;

  const byProd = new Map();
  for (const row of allHistory) {
    if (!byProd.has(row.product_id)) byProd.set(row.product_id, []);
    byProd.get(row.product_id).push({
      product_id: row.product_id,
      sale_date: row.sale_date,
      units_sold: Number(row.units_sold),
      revenue: Number(row.revenue || 0),
      promo_flag: Boolean(row.promo_flag),
      day_of_week: Number(row.day_of_week),
      is_weekend: Boolean(row.is_weekend),
      data_source: row.data_source || 'actual',
      stockout_flag: Boolean(row.stockout_flag)
    });
  }

  const agg = {
    'Moving Average (Baseline)': { mae: [], rmse: [], wape: [], bias: [] },
    RandomForestRegressor: { mae: [], rmse: [], wape: [], bias: [] },
    HistGradientBoostingRegressor: { mae: [], rmse: [], wape: [], bias: [] }
  };

  const mlBase = (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
  let trainedProducts = 0;

  for (const p of products) {
    const series = byProd.get(p.id) || [];
    if (series.length < 3) continue;

    let mlRes;
    try {
      mlRes = await fetch(`${mlBase}/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: p.id, records: series })
      });
    } catch (err) {
      return { ok: false, error: `Python ML service unreachable at ${mlBase}` };
    }

    if (!mlRes.ok) continue;
    const data = await mlRes.json();
    const meta = data.metadata;
    trainedProducts++;

    if (meta && meta.model_b64) {
      const { model_b64: modelB64, ...metaClean } = meta;
      await sql`
        INSERT INTO ml_artifacts (product_id, model_version, model_name, model_b64, metadata_json, updated_at)
        VALUES (${p.id}, ${metaClean.model_version || 'v2.0-sklearn'}, ${metaClean.model_name}, ${modelB64}, ${JSON.stringify(metaClean)}, NOW())
        ON CONFLICT (product_id) DO UPDATE SET
          model_version = EXCLUDED.model_version,
          model_name = EXCLUDED.model_name,
          model_b64 = EXCLUDED.model_b64,
          metadata_json = EXCLUDED.metadata_json,
          updated_at = NOW()
      `;
    }

    const recent30 = series.slice(-30);
    const avgDemand = recent30.length
      ? Number((recent30.reduce((s, r) => s + Number(r.units_sold), 0) / recent30.length).toFixed(2))
      : Number(p.avg_daily_demand);

    await sql`
      UPDATE products
      SET avg_daily_demand = ${avgDemand},
          history_days = ${series.length},
          model_used = ${meta.model_name},
          updated_at = NOW()
      WHERE id = ${p.id}
    `;

    if (series.length >= 14 && Array.isArray(meta.test_metrics)) {
      for (const b of meta.test_metrics) {
        if (agg[b.model]) {
          agg[b.model].mae.push(Number(b.mae));
          agg[b.model].rmse.push(Number(b.rmse));
          agg[b.model].wape.push(Number(b.wape));
          agg[b.model].bias.push(Number(b.bias));
        }
      }
    }
  }

  if (trainedProducts === 0) {
    return { ok: true, trainedProducts: 0 };
  }

  const avg = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const rows = Object.entries(agg).map(([modelName, m]) => ({
    modelName,
    mae: Number(avg(m.mae).toFixed(2)),
    rmse: Number(avg(m.rmse).toFixed(2)),
    wape: `${avg(m.wape).toFixed(1)}%`,
    bias: `${avg(m.bias) >= 0 ? '+' : ''}${avg(m.bias).toFixed(1)}%`
  }));

  const sortedByRmse = rows.slice(1).sort((a, b) => a.rmse - b.rmse);
  const primaryModel = sortedByRmse[0]?.modelName || 'RandomForestRegressor';

  await sql`DELETE FROM model_versions`;

  for (const r of rows) {
    const status = r.modelName.includes('Moving Average')
      ? 'Baseline / Cold-Start'
      : (r.modelName === primaryModel ? 'Active Primary' : 'Active Challenger');

    await sql`
      INSERT INTO model_versions (model_name, mae, rmse, wape, bias, status, trained_rows, trained_at)
      VALUES (${r.modelName}, ${r.mae}, ${r.rmse}, ${r.wape}, ${r.bias}, ${status}, ${allHistory.length}, NOW())
      ON CONFLICT (model_name) DO UPDATE SET
        mae = EXCLUDED.mae,
        rmse = EXCLUDED.rmse,
        wape = EXCLUDED.wape,
        bias = EXCLUDED.bias,
        status = EXCLUDED.status,
        trained_rows = EXCLUDED.trained_rows,
        trained_at = NOW()
    `;
  }

  return { ok: true, trainedProducts };
}

async function ensureDefaultAppData(sql) {
  await sql`
    INSERT INTO app_settings ("key", value) VALUES
    ('businessName', 'StockWise AI'),
    ('reviewPeriodDays', '7')
    ON CONFLICT ("key") DO NOTHING
  `;

  const defaultUsers = [
    ['Dhruv (Owner)', 'dhruv@gmail.com', 'admin123', 'admin', 'Active', 'Shop Owner — Full access'],
    ['Neel (Manager)', 'neel@gmail.com', 'manager123', 'manager', 'Active', 'Inventory & Forecasting Manager'],
    ['Tirth (Staff)', 'tirth@gmail.com', 'staff123', 'staff', 'Active', 'POS Billing & Stock Receipts']
  ];
  for (const [name, email, pw, role, status, note] of defaultUsers) {
    await sql`
      INSERT INTO users (name, email, password, role, status, note)
      VALUES (${name}, ${email}, ${hashPassword(pw)}, ${role}, ${status}, ${note})
      ON CONFLICT (email) DO NOTHING
    `;
  }
}

let schemaInitialized = false;
async function ensureSchemaAndSeed(forceReset = false) {
  const sql = getSql();
  if (schemaInitialized && !forceReset) return sql;

  if (!forceReset) {
    try {
      const fastCheck = await sql`
        SELECT
          (SELECT COUNT(*)::int FROM document_sequences) AS seq_cnt,
          to_regclass('public.rate_limits') AS rl_tbl,
          to_regclass('public.audit_logs') AS al_tbl,
          to_regclass('public.ml_artifacts') AS ml_tbl
      `;
      if (Number(fastCheck[0]?.seq_cnt || 0) >= 6 && fastCheck[0]?.rl_tbl && fastCheck[0]?.al_tbl && fastCheck[0]?.ml_tbl) {
        schemaInitialized = true;
        return sql;
      }
    } catch (_) {
      // Table does not exist yet — proceed with full schema initialization
    }
  }

  // 1. users
  await sql`CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(191) NOT NULL,
    email VARCHAR(191) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    role VARCHAR(32) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'Active',
    note VARCHAR(255) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 2. categories
  await sql`CREATE TABLE IF NOT EXISTS categories (
    id SERIAL PRIMARY KEY,
    name VARCHAR(191) UNIQUE NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 3. suppliers
  await sql`CREATE TABLE IF NOT EXISTS suppliers (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(191) NOT NULL,
    contact VARCHAR(100) NOT NULL,
    email VARCHAR(191) NOT NULL,
    address VARCHAR(255) DEFAULT '',
    lead_time INT NOT NULL,
    lead_time_std DECIMAL(6,2) NOT NULL DEFAULT 0,
    city VARCHAR(120) NOT NULL,
    is_active SMALLINT NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 4. products
  await sql`CREATE TABLE IF NOT EXISTS products (
    id VARCHAR(64) PRIMARY KEY,
    sku VARCHAR(64) UNIQUE NOT NULL,
    name VARCHAR(191) NOT NULL,
    category VARCHAR(191) NOT NULL,
    category_id INT NULL REFERENCES categories(id),
    supplier_id VARCHAR(64) NOT NULL REFERENCES suppliers(id),
    selling_price DECIMAL(12,2) NOT NULL,
    cost_price DECIMAL(12,2) NOT NULL,
    stock INT NOT NULL DEFAULT 0,
    buffer_days INT NOT NULL DEFAULT 2,
    safety_stock INT NOT NULL DEFAULT 0,
    reorder_threshold INT NOT NULL DEFAULT 0,
    reserved_stock INT NOT NULL DEFAULT 0,
    backorder_qty INT NOT NULL DEFAULT 0,
    moq INT NOT NULL DEFAULT 1,
    pack_size INT NOT NULL DEFAULT 1,
    service_level_z DECIMAL(4,2) NOT NULL DEFAULT 1.65,
    description TEXT,
    status VARCHAR(32) NOT NULL DEFAULT 'Active',
    avg_daily_demand DECIMAL(10,2) NOT NULL DEFAULT 1,
    history_days INT NOT NULL DEFAULT 0,
    abc_class VARCHAR(4) NOT NULL DEFAULT 'C',
    days_since_last_sale INT NOT NULL DEFAULT 0,
    model_used VARCHAR(120) NOT NULL DEFAULT 'Moving Average (Cold-Start <14d)',
    is_active SMALLINT NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 5. product_suppliers
  await sql`CREATE TABLE IF NOT EXISTS product_suppliers (
    id SERIAL PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    supplier_id VARCHAR(64) NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
    supplier_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
    lead_time_days INT NOT NULL DEFAULT 3,
    is_primary SMALLINT NOT NULL DEFAULT 1,
    UNIQUE (product_id, supplier_id)
  )`;

  // 6. purchase_orders
  await sql`CREATE TABLE IF NOT EXISTS purchase_orders (
    id VARCHAR(64) PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    supplier_id VARCHAR(64) NOT NULL REFERENCES suppliers(id),
    qty INT NOT NULL,
    received_qty INT NOT NULL DEFAULT 0,
    unit_cost DECIMAL(12,2) NOT NULL,
    status VARCHAR(32) NOT NULL,
    po_date DATE NOT NULL,
    approved_by INT NULL REFERENCES users(id),
    idempotency_key VARCHAR(128) UNIQUE NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 7. purchase_items
  await sql`CREATE TABLE IF NOT EXISTS purchase_items (
    id SERIAL PRIMARY KEY,
    purchase_order_id VARCHAR(64) NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    qty INT NOT NULL,
    unit_cost DECIMAL(12,2) NOT NULL
  )`;

  // 8. sales
  await sql`CREATE TABLE IF NOT EXISTS sales (
    id VARCHAR(64) PRIMARY KEY,
    sale_date DATE NOT NULL,
    user_id INT NULL REFERENCES users(id),
    user_name VARCHAR(191) NOT NULL,
    subtotal DECIMAL(12,2) NOT NULL DEFAULT 0,
    discount_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
    discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    tax_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    payment_method VARCHAR(64) NOT NULL DEFAULT 'Cash',
    total DECIMAL(12,2) NOT NULL,
    profit DECIMAL(12,2) NOT NULL,
    idempotency_key VARCHAR(128) UNIQUE NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 9. sale_items
  await sql`CREATE TABLE IF NOT EXISTS sale_items (
    id SERIAL PRIMARY KEY,
    sale_id VARCHAR(64) NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    product_name VARCHAR(191) NOT NULL,
    qty INT NOT NULL,
    unit_price DECIMAL(12,2) NOT NULL,
    unit_cost DECIMAL(12,2) NOT NULL
  )`;

  // 10. sales_returns
  await sql`CREATE TABLE IF NOT EXISTS sales_returns (
    id VARCHAR(64) PRIMARY KEY,
    sale_id VARCHAR(64) NOT NULL REFERENCES sales(id),
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    qty INT NOT NULL,
    reason VARCHAR(255) NOT NULL,
    refund_amount DECIMAL(12,2) NOT NULL,
    refund_method VARCHAR(64) NOT NULL DEFAULT 'Cash',
    "condition" VARCHAR(32) NOT NULL DEFAULT 'Restock',
    processed_by INT NULL REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 11. inventory_transactions
  await sql`CREATE TABLE IF NOT EXISTS inventory_transactions (
    id VARCHAR(64) PRIMARY KEY,
    tx_date DATE NOT NULL,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id),
    type VARCHAR(64) NOT NULL,
    change_qty INT NOT NULL,
    previous_balance INT NOT NULL DEFAULT 0,
    balance INT NOT NULL,
    ref VARCHAR(128) NOT NULL,
    actor VARCHAR(191) NOT NULL,
    user_id INT NULL,
    notes VARCHAR(255) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 12. daily_sales_history
  await sql`CREATE TABLE IF NOT EXISTS daily_sales_history (
    id SERIAL PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    sale_date DATE NOT NULL,
    units_sold INT NOT NULL,
    revenue DECIMAL(12,2) NOT NULL DEFAULT 0,
    day_of_week INT NOT NULL,
    is_weekend SMALLINT NOT NULL DEFAULT 0,
    promo_flag SMALLINT NOT NULL DEFAULT 0,
    data_source VARCHAR(32) NOT NULL DEFAULT 'actual',
    stockout_flag SMALLINT NOT NULL DEFAULT 0,
    UNIQUE (product_id, sale_date)
  )`;

  // 13. forecasts
  await sql`CREATE TABLE IF NOT EXISTS forecasts (
    id SERIAL PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    model_name VARCHAR(120) NOT NULL,
    horizon_days INT NOT NULL,
    predicted_total DECIMAL(12,2) NOT NULL DEFAULT 0,
    forecast_json TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 14. replenishment_decisions
  await sql`CREATE TABLE IF NOT EXISTS replenishment_decisions (
    id SERIAL PRIMARY KEY,
    product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    suggested_qty INT NOT NULL DEFAULT 0,
    approved_qty INT NULL,
    status VARCHAR(32) NOT NULL,
    po_id VARCHAR(64) NULL REFERENCES purchase_orders(id) ON DELETE SET NULL,
    reason VARCHAR(255) DEFAULT '',
    decided_by VARCHAR(191) NOT NULL,
    decided_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 15. model_versions
  await sql`CREATE TABLE IF NOT EXISTS model_versions (
    id SERIAL PRIMARY KEY,
    model_name VARCHAR(120) UNIQUE NOT NULL,
    mae DECIMAL(8,2) NOT NULL DEFAULT 0,
    rmse DECIMAL(8,2) NOT NULL DEFAULT 0,
    wape VARCHAR(32) NOT NULL DEFAULT '0.0%',
    bias VARCHAR(32) NOT NULL DEFAULT '0.0%',
    status VARCHAR(64) NOT NULL DEFAULT 'Baseline / Cold-Start',
    trained_rows INT NOT NULL DEFAULT 0,
    trained_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  // 16. app_settings
  await sql`CREATE TABLE IF NOT EXISTS app_settings (
    "key" VARCHAR(120) PRIMARY KEY,
    value TEXT NOT NULL
  )`;

  // 17. document_sequences (concurrency-safe sequential numbering)
  await sql`CREATE TABLE IF NOT EXISTS document_sequences (
    doc_type VARCHAR(32) PRIMARY KEY,
    prefix VARCHAR(16) NOT NULL,
    last_number INT NOT NULL DEFAULT 0
  )`;

  // 18. rate_limits (shared PostgreSQL rate limiting across serverless instances)
  await sql`CREATE TABLE IF NOT EXISTS rate_limits (
    rl_key VARCHAR(255) PRIMARY KEY,
    count INT NOT NULL DEFAULT 1,
    window_start TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`;

  // 19. audit_logs (security & administrative audit trail)
  await sql`CREATE TABLE IF NOT EXISTS audit_logs (
    id SERIAL PRIMARY KEY,
    actor_id INT NULL,
    actor_email VARCHAR(191) DEFAULT '',
    actor_role VARCHAR(32) DEFAULT '',
    action VARCHAR(100) NOT NULL,
    target_type VARCHAR(64) DEFAULT '',
    target_id VARCHAR(128) DEFAULT '',
    ip_address VARCHAR(64) DEFAULT '',
    details TEXT DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;
  await getPool().query('CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC)');

  // 20. ml_artifacts (durable trained scikit-learn model persistence in PostgreSQL)
  await sql`CREATE TABLE IF NOT EXISTS ml_artifacts (
    product_id VARCHAR(64) PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    model_version VARCHAR(64) NOT NULL DEFAULT 'v2.0-sklearn',
    model_name VARCHAR(120) NOT NULL,
    model_b64 TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;

  await sql`
    INSERT INTO document_sequences (doc_type, prefix, last_number) VALUES
    ('product', 'P', 0),
    ('supplier', 'S', 0),
    ('purchase_order', 'PO', 0),
    ('sale', 'INV', 0),
    ('transaction', 'TX', 0),
    ('return', 'RET', 0)
    ON CONFLICT (doc_type) DO NOTHING
  `;

  // Add simple display-code columns without touching primary keys or foreign keys
  const colDefs = [
    ['products', 'legacy_sku', 'VARCHAR(64) NULL'],
    ['suppliers', 'supplier_code', 'VARCHAR(32) NULL'],
    ['purchase_orders', 'po_number', 'VARCHAR(32) NULL'],
    ['sales', 'invoice_number', 'VARCHAR(32) NULL'],
    ['inventory_transactions', 'tx_number', 'VARCHAR(32) NULL'],
    ['sales_returns', 'return_number', 'VARCHAR(32) NULL'],
    ['sales_returns', 'processed_by', 'INT NULL']
  ];
  for (const [tbl, col, def] of colDefs) {
    await getPool().query(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS ${col} ${def}`);
  }

  // Ensure UNIQUE constraints on display-code columns + performance indexes
  const uniqIndexes = [
    ['suppliers', 'uniq_supplier_code', 'supplier_code'],
    ['purchase_orders', 'uniq_po_number', 'po_number'],
    ['sales', 'uniq_invoice_number', 'invoice_number'],
    ['inventory_transactions', 'uniq_tx_number', 'tx_number'],
    ['sales_returns', 'uniq_return_number', 'return_number']
  ];
  for (const [tbl, idxName, col] of uniqIndexes) {
    await getPool().query(`CREATE UNIQUE INDEX IF NOT EXISTS ${idxName} ON ${tbl} (${col})`);
  }

  // Ensure performance indexes exist (idempotent in PostgreSQL)
  const indexes = [
    ['products', 'idx_products_cat', 'category_id'],
    ['products', 'idx_products_sup', 'supplier_id'],
    ['products', 'idx_products_active', 'is_active, status'],
    ['purchase_orders', 'idx_po_prod_status', 'product_id, status'],
    ['purchase_orders', 'idx_po_sup', 'supplier_id'],
    ['sales', 'idx_sales_date', 'sale_date'],
    ['sale_items', 'idx_sale_items_sale', 'sale_id'],
    ['sale_items', 'idx_sale_items_prod', 'product_id'],
    ['inventory_transactions', 'idx_inv_tx_prod_date', 'product_id, tx_date'],
    ['daily_sales_history', 'idx_dsh_prod_date', 'product_id, sale_date'],
    ['forecasts', 'idx_forecasts_prod_created', 'product_id, created_at'],
    ['replenishment_decisions', 'idx_rep_dec_prod', 'product_id, decided_at']
  ];
  for (const [tbl, idxName, cols] of indexes) {
    await getPool().query(`CREATE INDEX IF NOT EXISTS ${idxName} ON ${tbl} (${cols})`);
  }

  await ensureDefaultAppData(sql);
  await migrateSimpleNumbering(sql);
  schemaInitialized = true;
  return sql;
}

async function nextSequenceCode(txSql, docType) {
  const rows = await txSql`
    SELECT prefix, last_number FROM document_sequences WHERE doc_type = ${docType} FOR UPDATE
  `;
  if (!rows.length) {
    throw new Error(`Unknown document sequence type: ${docType}`);
  }
  const nextNum = Number(rows[0].last_number || 0) + 1;
  await txSql`
    UPDATE document_sequences SET last_number = ${nextNum} WHERE doc_type = ${docType}
  `;
  return `${rows[0].prefix}${String(nextNum).padStart(3, '0')}`;
}

async function migrateSimpleNumbering(sql) {
  const maxSuffix = (rows, col, prefix) => {
    let m = 0;
    const re = new RegExp(`^${prefix}([0-9]+)$`);
    for (const r of rows) {
      const match = String(r[col] || '').match(re);
      if (match) {
        const n = parseInt(match[1], 10);
        if (Number.isFinite(n) && n > m) m = n;
      }
    }
    return m;
  };

  // 1. Products: convert legacy SKUs -> P001, P002... preserving old code in legacy_sku
  const allProds = await sql`SELECT id, sku, legacy_sku FROM products ORDER BY created_at ASC, id ASC`;
  let prodMax = maxSuffix(allProds, 'sku', 'P');
  for (const p of allProds) {
    if (!/^P\d{3,}$/.test(String(p.sku || ''))) {
      prodMax++;
      const newCode = `P${String(prodMax).padStart(3, '0')}`;
      const oldCode = p.legacy_sku || p.sku;
      await sql`UPDATE products SET legacy_sku = ${oldCode}, sku = ${newCode} WHERE id = ${p.id}`;
    }
  }
  await sql`UPDATE document_sequences SET last_number = GREATEST(last_number, ${prodMax}) WHERE doc_type = 'product'`;

  // 2. Suppliers: backfill supplier_code -> S001, S002...
  const allSups = await sql`SELECT id, supplier_code FROM suppliers ORDER BY created_at ASC, id ASC`;
  let supMax = maxSuffix(allSups, 'supplier_code', 'S');
  for (const s of allSups) {
    if (!s.supplier_code) {
      supMax++;
      const code = `S${String(supMax).padStart(3, '0')}`;
      await sql`UPDATE suppliers SET supplier_code = ${code} WHERE id = ${s.id}`;
    }
  }
  await sql`UPDATE document_sequences SET last_number = GREATEST(last_number, ${supMax}) WHERE doc_type = 'supplier'`;

  // 3. Purchase Orders: backfill po_number -> PO001, PO002...
  const allPos = await sql`SELECT id, po_number FROM purchase_orders ORDER BY created_at ASC, id ASC`;
  let poMax = maxSuffix(allPos, 'po_number', 'PO');
  for (const po of allPos) {
    if (!po.po_number) {
      poMax++;
      const code = `PO${String(poMax).padStart(3, '0')}`;
      await sql`UPDATE purchase_orders SET po_number = ${code} WHERE id = ${po.id}`;
    }
  }
  await sql`UPDATE document_sequences SET last_number = GREATEST(last_number, ${poMax}) WHERE doc_type = 'purchase_order'`;

  // 4. Sales: backfill invoice_number -> INV001, INV002...
  const allSales = await sql`SELECT id, invoice_number FROM sales ORDER BY created_at ASC, id ASC`;
  let invMax = maxSuffix(allSales, 'invoice_number', 'INV');
  for (const s of allSales) {
    if (!s.invoice_number) {
      invMax++;
      const code = `INV${String(invMax).padStart(3, '0')}`;
      await sql`UPDATE sales SET invoice_number = ${code} WHERE id = ${s.id}`;
    }
  }
  await sql`UPDATE document_sequences SET last_number = GREATEST(last_number, ${invMax}) WHERE doc_type = 'sale'`;

  // 5. Sales Returns: backfill return_number -> RET001, RET002...
  const allRets = await sql`SELECT id, return_number FROM sales_returns ORDER BY created_at ASC, id ASC`;
  let retMax = maxSuffix(allRets, 'return_number', 'RET');
  for (const r of allRets) {
    if (!r.return_number) {
      retMax++;
      const code = `RET${String(retMax).padStart(3, '0')}`;
      await sql`UPDATE sales_returns SET return_number = ${code} WHERE id = ${r.id}`;
    }
  }
  await sql`UPDATE document_sequences SET last_number = GREATEST(last_number, ${retMax}) WHERE doc_type = 'return'`;

  // 6. Inventory Transactions: backfill tx_number -> TX001, TX002... & normalize ref to simple display codes
  const allTxs = await sql`SELECT id, tx_number, product_id, type, ref FROM inventory_transactions ORDER BY created_at ASC, id ASC`;
  let txMax = maxSuffix(allTxs, 'tx_number', 'TX');

  const prodCodeMap = new Map((await sql`SELECT id, sku, legacy_sku FROM products`).map(p => [p.id, p]));
  const poCodeMap = new Map((await sql`SELECT id, po_number FROM purchase_orders`).map(po => [po.id, po.po_number]));
  const saleCodeMap = new Map((await sql`SELECT id, invoice_number FROM sales`).map(s => [s.id, s.invoice_number]));
  const retCodeMap = new Map((await sql`SELECT id, return_number FROM sales_returns`).map(r => [r.id, r.return_number]));

  for (const tx of allTxs) {
    let nextRef = tx.ref;
    if (tx.type === 'Opening Balance') {
      const prod = prodCodeMap.get(tx.product_id);
      if (prod?.sku) nextRef = prod.sku;
    } else if (poCodeMap.has(tx.ref)) {
      nextRef = poCodeMap.get(tx.ref);
    } else if (saleCodeMap.has(tx.ref)) {
      nextRef = saleCodeMap.get(tx.ref);
    } else if (retCodeMap.has(tx.ref)) {
      nextRef = retCodeMap.get(tx.ref);
    }

    if (!tx.tx_number || nextRef !== tx.ref) {
      let code = tx.tx_number;
      if (!code) {
        txMax++;
        code = `TX${String(txMax).padStart(3, '0')}`;
      }
      await sql`UPDATE inventory_transactions SET tx_number = ${code}, ref = ${nextRef} WHERE id = ${tx.id}`;
    }
  }
  await sql`UPDATE document_sequences SET last_number = GREATEST(last_number, ${txMax}) WHERE doc_type = 'transaction'`;
}

async function loadFullState(sql) {
  const [settings, users, categories, suppliers, products, pos, salesRows, saleItems, returnsRows, txRows, benchmarks, monthlyRows] = await Promise.all([
    sql`SELECT "key", value FROM app_settings`,
    sql`SELECT id, name, email, role, status, note FROM users ORDER BY id ASC`,
    sql`
      SELECT c.id, c.name, c.description,
             COUNT(CASE WHEN p.is_active = 1 THEN p.id ELSE NULL END) AS product_count,
             COALESCE(SUM(CASE WHEN p.is_active = 1 THEN p.stock ELSE 0 END), 0) AS total_stock,
             COALESCE(SUM(CASE WHEN p.is_active = 1 THEN p.stock * p.cost_price ELSE 0 END), 0) AS stock_value
      FROM categories c
      LEFT JOIN products p ON p.category_id = c.id
      GROUP BY c.id, c.name, c.description
      ORDER BY c.name ASC
    `,
    sql`SELECT id, COALESCE(supplier_code, id) AS supplier_code, name, contact, email, COALESCE(address, '') AS address, lead_time, COALESCE(lead_time_std, 0) AS lead_time_std, city FROM suppliers WHERE is_active = 1 ORDER BY id ASC`,
    sql`SELECT * FROM products WHERE is_active = 1 ORDER BY created_at DESC, id ASC`,
    sql`SELECT id, COALESCE(po_number, id) AS po_number, product_id, supplier_id, qty, COALESCE(received_qty, 0) AS received_qty, unit_cost, status, TO_CHAR(po_date, 'YYYY-MM-DD') AS po_date FROM purchase_orders ORDER BY created_at DESC, id DESC`,
    sql`SELECT id, COALESCE(invoice_number, id) AS invoice_number, TO_CHAR(sale_date, 'YYYY-MM-DD') AS sale_date, user_name, COALESCE(subtotal, total) AS subtotal, COALESCE(discount_pct, 0) AS discount_pct, COALESCE(discount_amount, 0) AS discount_amount, COALESCE(tax_pct, 0) AS tax_pct, COALESCE(tax_amount, 0) AS tax_amount, COALESCE(payment_method, 'Cash') AS payment_method, total, profit FROM sales ORDER BY created_at DESC, id DESC`,
    sql`SELECT si.sale_id, si.product_id, COALESCE(p.sku, si.product_id) AS product_code, si.product_name, si.qty, si.unit_price, si.unit_cost FROM sale_items si LEFT JOIN products p ON p.id = si.product_id ORDER BY si.id ASC`,
    sql`SELECT r.id, COALESCE(r.return_number, r.id) AS return_number, r.sale_id, COALESCE(s.invoice_number, r.sale_id) AS invoice_number, r.product_id, COALESCE(p.sku, r.product_id) AS product_code, r.qty, r.reason, r.refund_amount, r.refund_method, r."condition", TO_CHAR(r.created_at, 'YYYY-MM-DD HH24:MI') AS ret_date FROM sales_returns r LEFT JOIN sales s ON s.id = r.sale_id LEFT JOIN products p ON p.id = r.product_id ORDER BY r.created_at DESC`,
    sql`
      SELECT t.id, COALESCE(t.tx_number, t.id) AS tx_number, TO_CHAR(t.tx_date, 'YYYY-MM-DD') AS tx_date,
             t.product_id, COALESCE(p.sku, t.product_id) AS product_code, t.type, t.change_qty,
             COALESCE(t.previous_balance, 0) AS previous_balance, t.balance,
             COALESCE(s.invoice_number, po.po_number, sr.return_number, CASE WHEN t.type = 'Opening Balance' THEN p.sku ELSE t.ref END, t.ref) AS ref_display,
             t.ref, t.actor, COALESCE(t.notes, '') AS notes
      FROM inventory_transactions t
      LEFT JOIN products p ON p.id = t.product_id
      LEFT JOIN sales s ON s.id = t.ref
      LEFT JOIN purchase_orders po ON po.id = t.ref
      LEFT JOIN sales_returns sr ON sr.id = t.ref
      ORDER BY t.created_at DESC, t.id DESC
    `,
    sql`SELECT model_name, mae, rmse, wape, bias, status FROM model_versions ORDER BY rmse ASC`,
    sql`
      SELECT TO_CHAR(sale_date, 'Mon') AS month_label,
             TO_CHAR(sale_date, 'YYYY-MM-01') AS month_sort,
             SUM(units_sold) AS total_units
      FROM daily_sales_history
      GROUP BY month_sort, month_label
      ORDER BY month_sort ASC
    `
  ]);

  const settingsMap = Object.fromEntries(settings.map(s => [s.key, s.value]));
  const itemsBySale = new Map();
  for (const item of saleItems) {
    if (!itemsBySale.has(item.sale_id)) itemsBySale.set(item.sale_id, []);
    itemsBySale.get(item.sale_id).push({
      productId: item.product_id,
      productCode: item.product_code,
      name: item.product_name,
      qty: Number(item.qty),
      unitPrice: Number(item.unit_price),
      unitCost: Number(item.unit_cost)
    });
  }

  return {
    businessName: settingsMap.businessName || 'StockWise AI',
    reviewPeriodDays: Number(settingsMap.reviewPeriodDays || 7),
    users: users.map(sanitizeUser),
    categories: categories.map(c => ({
      id: Number(c.id),
      name: c.name,
      description: c.description || '',
      productCount: Number(c.product_count || 0),
      totalStock: Number(c.total_stock || 0),
      stockValue: Number(c.stock_value || 0)
    })),
    suppliers: suppliers.map(s => ({
      id: s.id,
      supplierCode: s.supplier_code || s.id,
      name: s.name,
      contact: s.contact,
      email: s.email,
      address: s.address || '',
      leadTime: Number(s.lead_time),
      leadTimeStd: Number(s.lead_time_std || 0),
      city: s.city
    })),
    products: products.map(p => ({
      id: p.id,
      sku: p.sku,
      legacySku: p.legacy_sku || '',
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
      reservedStock: Number(p.reserved_stock || 0),
      backorderQty: Number(p.backorder_qty || 0),
      moq: Math.max(1, Number(p.moq || 1)),
      packSize: Math.max(1, Number(p.pack_size || 1)),
      serviceLevelZ: Number(p.service_level_z || 1.65),
      description: p.description || '',
      status: p.status || 'Active',
      avgDailyDemand: Number(p.avg_daily_demand),
      historyDays: Number(p.history_days),
      abcClass: p.abc_class,
      daysSinceLastSale: Number(p.days_since_last_sale),
      modelUsed: p.model_used,
      createdAt: p.created_at ? String(p.created_at).slice(0, 10) : '',
      updatedAt: p.updated_at ? String(p.updated_at).slice(0, 10) : ''
    })),
    purchaseOrders: pos.map(po => ({
      id: po.id,
      poNumber: po.po_number || po.id,
      productId: po.product_id,
      supplierId: po.supplier_id,
      qty: Number(po.qty),
      receivedQty: Number(po.received_qty || 0),
      unitCost: Number(po.unit_cost),
      status: po.status,
      date: po.po_date
    })),
    sales: salesRows.map(s => ({
      id: s.id,
      invoiceNumber: s.invoice_number || s.id,
      date: s.sale_date,
      user: s.user_name,
      subtotal: Number(s.subtotal || s.total),
      discountPct: Number(s.discount_pct || 0),
      discountAmount: Number(s.discount_amount || 0),
      taxPct: Number(s.tax_pct || 0),
      taxAmount: Number(s.tax_amount || 0),
      paymentMethod: s.payment_method || 'Cash',
      total: Number(s.total),
      profit: Number(s.profit),
      items: itemsBySale.get(s.id) || []
    })),
    returns: returnsRows.map(r => ({
      id: r.id,
      returnNumber: r.return_number || r.id,
      saleId: r.sale_id,
      invoiceNumber: r.invoice_number || r.sale_id,
      productId: r.product_id,
      productCode: r.product_code || r.product_id,
      qty: Number(r.qty),
      reason: r.reason,
      refundAmount: Number(r.refund_amount),
      refundMethod: r.refund_method,
      condition: r.condition,
      date: r.ret_date
    })),
    transactions: txRows.map(tx => ({
      id: tx.id,
      txNumber: tx.tx_number || tx.id,
      date: tx.tx_date,
      productId: tx.product_id,
      productCode: tx.product_code || tx.product_id,
      type: tx.type,
      change: Number(tx.change_qty),
      previousBalance: Number(tx.previous_balance || 0),
      balance: Number(tx.balance),
      ref: tx.ref_display || tx.ref,
      actor: tx.actor,
      notes: tx.notes || ''
    })),
    modelBenchmarks: benchmarks.map(b => ({
      model: b.model_name,
      mae: Number(b.mae),
      rmse: Number(b.rmse),
      wape: b.wape,
      bias: b.bias,
      status: b.status
    })),
    seasonalSeries: monthlyRows.map(m => ({
      month: m.month_label,
      units: Number(m.total_units)
    }))
  };
}

module.exports = {
  getSql,
  ensureSchemaAndSeed,
  retrainBenchmarks,
  loadFullState,
  nextSequenceCode
};
