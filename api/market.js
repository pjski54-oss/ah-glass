// GET /api/market?ids=1,2,3  → latest prices, listing walls and history for those items.
// GET /api/market?popular=1  → also returns the items people track most (a starting list for new visitors).
// GET /api/market?ids=1&hours=2160 → longer history (up to 90 days) for a few items, for the 90D chart.
import { ensureSchema, sql, getMeta, getRanks, tokenHistory, lastSnapshot, runSnapshot, hourNow, json, fail, REGION } from '../lib/core.js';

const N = v => (v == null ? null : Number(v));

export async function GET(request) {
  try {
    await ensureSchema();
    const u = new URL(request.url);
    let snap = await lastSnapshot();
    // Backup for the hourly schedule: if the data is over ~70 minutes old, refresh it now.
    if (Date.now() - snap.at > 70 * 60_000) {
      try { await runSnapshot(); } catch (e) { if (!snap.at) throw e; }
      snap = await lastSnapshot();
    }
    let ids = (u.searchParams.get('ids') || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 200);
    let popular = [];
    if (u.searchParams.get('popular')) {
      popular = (await sql`SELECT id FROM tracked ORDER BY hits DESC, added LIMIT 20`).map(r => r.id);
      if (!ids.length) ids = popular;
    }
    const H = hourNow();
    // Longer history only for a handful of items, to keep the response small.
    const hours = ids.length <= 3 ? Math.min(2160, Math.max(24, Number(u.searchParams.get('hours')) || 720)) : 720;
    const [latest, hist, meta] = await Promise.all([
      ids.length ? sql`SELECT * FROM latest WHERE id = ANY(${ids}::int[])` : [],
      ids.length ? sql`SELECT id, h, p, q FROM hist WHERE id = ANY(${ids}::int[]) AND h >= ${H - hours} ORDER BY id, h` : [],
      getMeta(ids),
    ]);
    const tg = ids.length ? Object.fromEntries((await sql`SELECT id, target FROM alerts WHERE id = ANY(${ids}::int[])`).map(r => [r.id, Number(r.target)])) : {};
    const rk = await getRanks(Object.values(meta));
    const L = Object.fromEntries(latest.map(r => [r.id, r]));
    const Hh = {};
    for (const r of hist) (Hh[r.id] ||= []).push([r.h, N(r.p), N(r.q)]);
    const items = ids.map(id => {
      const m = meta[id] || {}, l = L[id];
      return {
        id, name: m.name || `Item ${id}`, cls: m.cls || '', sub: m.sub || '', ql: m.ql || 'COMMON', rank: rk[id]?.rank || null, of: rk[id]?.of || null, target: tg[id] || null,
        listed: !!l, mp: N(l?.mp), min: N(l?.min), tq: N(l?.tq), n: N(l?.n), val: N(l?.val),
        depth: l?.depth || [], hist: Hh[id] || [],
      };
    });
    let token = [];
    try { token = await tokenHistory(hours); } catch { /* token is a bonus */ }
    return json({ region: REGION, updatedAt: snap.at, hour: snap.h, popular, items, token });
  } catch (e) { return fail(e); }
}
