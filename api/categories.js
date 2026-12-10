const { ensureSchemaAndSeed } = require('./_lib/db');
const { readJsonBody, sendJson, handleApiError } = require('./_lib/http');
const { requireAuth } = require('./_lib/security');

module.exports = async function handler(req, res) {
  try {
    const sql = await ensureSchemaAndSeed(false);

    if (req.method === 'GET') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager', 'staff'], false))) return;
      const rows = await sql`
        SELECT c.id, c.name, c.description,
               COUNT(CASE WHEN p.is_active = 1 THEN p.id ELSE NULL END) AS product_count,
               COALESCE(SUM(CASE WHEN p.is_active = 1 THEN p.stock ELSE 0 END), 0) AS total_stock,
               COALESCE(SUM(CASE WHEN p.is_active = 1 THEN p.stock * p.cost_price ELSE 0 END), 0) AS stock_value
        FROM categories c
        LEFT JOIN products p ON p.category_id = c.id
        GROUP BY c.id, c.name, c.description
        ORDER BY c.name ASC
      `;
      return sendJson(res, 200, {
        ok: true,
        categories: rows.map(c => ({
          id: Number(c.id),
          name: c.name,
          description: c.description || '',
          productCount: Number(c.product_count || 0),
          totalStock: Number(c.total_stock || 0),
          stockValue: Number(c.stock_value || 0)
        }))
      });
    }

    if (req.method === 'POST') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const description = String(body.description || '').trim();
      if (!name) {
        return sendJson(res, 400, { ok: false, error: 'Category name is required.' });
      }
      const dup = await sql`SELECT id FROM categories WHERE LOWER(name) = ${name.toLowerCase()}`;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: 'Category already exists.' });
      }
      const insRes = await sql`
        INSERT INTO categories (name, description) VALUES (${name}, ${description})
        RETURNING id
      `;
      const inserted = await sql`SELECT id, name, description FROM categories WHERE id = ${insRes.insertId}`;
      return sendJson(res, 201, {
        ok: true,
        category: {
          id: Number(inserted[0].id),
          name: inserted[0].name,
          description: inserted[0].description || '',
          productCount: 0,
          totalStock: 0,
          stockValue: 0
        }
      });
    }

    if (req.method === 'PUT') {
      if (!(await requireAuth(req, res, sql, ['admin', 'manager']))) return;
      const body = await readJsonBody(req);
      const id = Number(body.id);
      const name = String(body.name || '').trim();
      const description = String(body.description || '').trim();
      if (!id || !name) {
        return sendJson(res, 400, { ok: false, error: 'Category ID and name are required.' });
      }
      const dup = await sql`SELECT id FROM categories WHERE id <> ${id} AND LOWER(name) = ${name.toLowerCase()}`;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: 'Another category already uses that name.' });
      }
      await sql.transaction([
        sql`UPDATE categories SET name = ${name}, description = ${description}, updated_at = NOW() WHERE id = ${id}`,
        sql`UPDATE products SET category = ${name}, updated_at = NOW() WHERE category_id = ${id}`
      ]);
      return sendJson(res, 200, { ok: true, category: { id, name, description } });
    }

    if (req.method === 'DELETE') {
      if (!(await requireAuth(req, res, sql, ['admin']))) return;
      const url = new URL(req.url, 'http://localhost');
      const body = await readJsonBody(req).catch(() => ({}));
      const id = Number(url.searchParams.get('id') || body.id);
      if (!id) {
        return sendJson(res, 400, { ok: false, error: 'Category ID is required.' });
      }
      const used = await sql`SELECT COUNT(*) AS cnt FROM products WHERE category_id = ${id} AND is_active = 1`;
      if (Number(used[0].cnt) > 0) {
        return sendJson(res, 400, { ok: false, error: `Cannot delete: ${used[0].cnt} active product(s) belong to this category.` });
      }
      await sql`DELETE FROM categories WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deletedId: id });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    return handleApiError(res, err);
  }
};
