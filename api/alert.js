// POST /api/alert {"id": 210796, "target": 80000}  → ping Discord when the price goes under 8g.
// POST /api/alert {"id": 210796, "target": null}   → remove the alert.
import { ensureSchema, sql, trackItem, json, fail } from '../lib/core.js';

export async function POST(request) {
  try {
    await ensureSchema();
    const { id, target } = await request.json().catch(() => ({}));
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return json({ error: 'Bad item id' }, 400);
    if (target == null) {
      await sql`DELETE FROM alerts WHERE id = ${n}`;
      return json({ ok: true, target: null });
    }
    const t = Math.round(Number(target));
    if (!Number.isFinite(t) || t <= 0 || t > 1e13) return json({ error: 'Bad price' }, 400);
    const known = await sql`SELECT 1 FROM latest WHERE id = ${n} UNION SELECT 1 FROM items WHERE id = ${n} LIMIT 1`;
    if (!known.length) return json({ error: 'Unknown item' }, 404);
    await trackItem(n);
    const cur = await sql`SELECT mp FROM latest WHERE id = ${n}`;
    // If it's already under the target, count it as already pinged so you only hear about new drops under it.
    const below = cur.length ? Number(cur[0].mp) <= t : false;
    await sql`INSERT INTO alerts (id, target, below) VALUES (${n}, ${t}, ${below})
      ON CONFLICT (id) DO UPDATE SET target = EXCLUDED.target, below = EXCLUDED.below`;
    return json({ ok: true, target: t, alreadyBelow: below });
  } catch (e) { return fail(e); }
}
