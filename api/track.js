// POST /api/track {"id": 210796} → the server starts saving hourly history for this item.
import { ensureSchema, sql, trackItem, json, fail } from '../lib/core.js';

export async function POST(request) {
  try {
    await ensureSchema();
    const { id } = await request.json().catch(() => ({}));
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return json({ error: 'Bad item id' }, 400);
    const known = await sql`SELECT 1 FROM latest WHERE id = ${n} UNION SELECT 1 FROM items WHERE id = ${n} LIMIT 1`;
    if (!known.length) return json({ error: 'Unknown item' }, 404);
    await trackItem(n);
    return json({ ok: true });
  } catch (e) { return fail(e); }
}
