// GET /api/items?ids=1,2,3 → name, quality, rank and current price for up to 60 items (no history).
import { ensureSchema, sql, getMeta, getRanks, tokenHistory, json, fail } from '../lib/core.js';

export async function GET(request) {
  try {
    await ensureSchema();
    const ids = (new URL(request.url).searchParams.get('ids') || '').split(',').map(Number)
      .filter(n => Number.isInteger(n) && n > 0).slice(0, 60);
    let token = null;
    try { const t = await tokenHistory(2); token = t.length ? t[t.length - 1][1] : null; } catch { /* bonus */ }
    if (!ids.length) return json({ items: [], token });
    const meta = await getMeta(ids);
    const [rk, live] = await Promise.all([
      getRanks(Object.values(meta)),
      sql`SELECT id, mp FROM latest WHERE id = ANY(${ids}::int[])`,
    ]);
    const L = Object.fromEntries(live.map(r => [r.id, Number(r.mp)]));
    return json({ items: ids.map(id => ({
      id, name: meta[id]?.name || `Item ${id}`, ql: meta[id]?.ql || 'COMMON',
      rank: rk[id]?.rank || null, of: rk[id]?.of || null, mp: L[id] ?? null,
    })), token });
  } catch (e) { return fail(e); }
}
