// GET /api/suggest → the 30 items with the most separate listings right now.
import { ensureSchema, sql, getMeta, json, fail } from '../lib/core.js';

export async function GET() {
  try {
    await ensureSchema();
    const rows = await sql`SELECT id, mp, n FROM latest ORDER BY n DESC LIMIT 30`;
    const meta = await getMeta(rows.map(r => r.id));
    return json({ items: rows.map(r => ({ id: r.id, name: meta[r.id]?.name, ql: meta[r.id]?.ql, mp: Number(r.mp), n: r.n, listed: true })) });
  } catch (e) { return fail(e); }
}
