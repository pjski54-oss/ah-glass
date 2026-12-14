// GET /api/search?q=mycobloom  (or an item ID) → matching items and their current price.
// GET /api/search                → no query: the 30 items with the most separate listings right now (suggestions).
import { ensureSchema, sql, blz, getMeta, getRanks, saveMeta, json, fail, REGION } from '../lib/core.js';

const str = x => (typeof x === 'string' ? x : x?.en_US || '');

export async function GET(request) {
  try {
    await ensureSchema();
    const q = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 60);
    if (!q) {
      const rows = await sql`SELECT id, mp, n FROM latest ORDER BY n DESC LIMIT 30`;
      const meta = await getMeta(rows.map(r => r.id));
      const rk = await getRanks(Object.values(meta));
      return json({ items: rows.map(r => ({ id: r.id, name: meta[r.id]?.name, ql: meta[r.id]?.ql, rank: rk[r.id]?.rank || null, of: rk[r.id]?.of || null, mp: Number(r.mp), n: r.n, listed: true })) });
    }
    let found;
    if (/^\d+$/.test(q)) {
      const m = await getMeta([+q]);
      found = Object.values(m).map(r => ({ id: r.id, name: r.name, ql: r.ql }));
    } else {
      const j = await blz(`/data/wow/search/item?namespace=static-${REGION}&name.en_US=${encodeURIComponent(q)}&orderby=id:desc&_pageSize=100`);
      const list = (j.results || []).map(r => r.data).map(d => ({
        id: d.id, name: str(d.name) || `Item ${d.id}`, cls: str(d.item_class?.name), sub: str(d.item_subclass?.name), ql: d.quality?.type || 'COMMON',
      }));
      await saveMeta(list);
      found = list;
    }
    const ids = found.map(f => f.id);
    const live = ids.length ? await sql`SELECT id, mp, n FROM latest WHERE id = ANY(${ids}::int[])` : [];
    const L = Object.fromEntries(live.map(r => [r.id, r]));
    const rk = await getRanks(found.slice(0, 40));
    const items = found.map(f => ({ id: f.id, name: f.name, ql: f.ql, rank: rk[f.id]?.rank || null, of: rk[f.id]?.of || null, listed: !!L[f.id], mp: L[f.id] ? Number(L[f.id].mp) : null, n: L[f.id]?.n || 0 }))
      .sort((a, b) => b.n - a.n).slice(0, 40);
    return json({ items });
  } catch (e) { return fail(e); }
}
