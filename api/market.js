// GET /api/market?ids=1,2,3  → latest prices, listing walls and history for those items.
// GET /api/market?popular=1  → also returns the items people track most (a starting list for new visitors).
// GET /api/market?ids=1&hours=2160 → longer history (up to 90 days) for a few items, for the 90D chart.
// GET /api/market?addon=1    → every commodity's price in a compact form for the in-game addon (via the uploader),
//                              plus 24h change, 7-day average and usual best/worst UTC hour for tracked items.
// POST /api/market {live:[[id, price, qty, unixSeconds], ...]} → prices seen live at the AH through the addon.
import { ensureSchema, sql, getMeta, getRanks, tokenHistory, lastSnapshot, runSnapshot, hourNow, json, fail, REGION } from '../lib/core.js';

const N = v => (v == null ? null : Number(v));

export async function GET(request) {
  try {
    await ensureSchema();
    const u = new URL(request.url);
    if (u.searchParams.get('addon')) return await addonFeed();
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
    const lvRows = ids.length ? await sql`SELECT id, p, q, t FROM live WHERE id = ANY(${ids}::int[]) AND t > ${Math.floor(Date.now() / 1000) - 6 * 3600}` : [];
    const LV = Object.fromEntries(lvRows.map(r => [r.id, { p: Number(r.p), q: Number(r.q), t: Number(r.t) }]));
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
        depth: l?.depth || [], hist: Hh[id] || [], live: LV[id] || null,
      };
    });
    let token = [];
    try { token = await tokenHistory(hours); } catch { /* token is a bonus */ }
    return json({ region: REGION, updatedAt: snap.at, hour: snap.h, popular, items, token });
  } catch (e) { return fail(e); }
}

// ---------- in-game addon ----------
async function addonFeed() {
  const snap = await lastSnapshot();
  const H = snap.h || hourNow();
  const [latest, tr, live] = await Promise.all([
    sql`SELECT id, mp, tq FROM latest WHERE mp IS NOT NULL`,
    sql`SELECT id FROM tracked ORDER BY hits DESC, added LIMIT 600`,
    sql`SELECT id, p, q, t FROM live WHERE t > ${Math.floor(Date.now() / 1000) - 6 * 3600}`,
  ]);
  const ids = tr.map(r => r.id);
  const hist = ids.length ? await sql`SELECT id, h, p FROM hist WHERE id = ANY(${ids}::int[]) AND h > ${H - 168} ORDER BY id, h` : [];
  const by = {};
  for (const r of hist) (by[r.id] ||= []).push([r.h, Number(r.p)]);
  const extra = {};
  for (const [id, hs] of Object.entries(by)) {
    if (hs.length < 6) continue;
    const L = hs[hs.length - 1], d = hs.find(p => p[0] >= L[0] - 24);
    const avg = hs.reduce((s, p) => s + p[1], 0) / hs.length;
    const e = { a7: Math.round(avg) };
    if (d && d[0] <= L[0] - 20) e.c24 = Math.round((L[1] / d[1] - 1) * 1000) / 10;
    // Usual priciest / cheapest hour (UTC): each hour against the 24 hours around it.
    if (hs.length >= 100) {
      const m = new Map(hs), hr = new Array(24).fill(0), hn = new Array(24).fill(0);
      for (const [h, p] of hs) { let s = 0, n = 0; for (let k = h - 12; k <= h + 12; k++) { const v = m.get(k); if (v) { s += v; n++; } } if (n < 16) continue; const i = ((h % 24) + 24) % 24; hr[i] += p / (s / n) - 1; hn[i]++; }
      let hi = -1, lo = -1;
      for (let i = 0; i < 24; i++) { if (!hn[i]) continue; const v = hr[i] / hn[i]; if (hi < 0 || v > hr[hi] / hn[hi]) hi = i; if (lo < 0 || v < hr[lo] / hn[lo]) lo = i; }
      if (hi >= 0) { e.hiH = hi; e.loH = lo; e.spread = Math.round(((hr[hi] / hn[hi]) - (hr[lo] / hn[lo])) * 1000) / 10; }
    }
    extra[id] = e;
  }
  const lv = Object.fromEntries(live.map(r => [r.id, [Number(r.p), Number(r.q), Number(r.t)]]));
  const items = latest.map(r => {
    const o = [r.id, Number(r.mp), Number(r.tq)], e = extra[r.id], l = lv[r.id];
    if (e || l) o.push(e || 0);
    if (l) o.push(l);
    return o;
  });
  return new Response(JSON.stringify({ region: REGION, updatedAt: snap.at, hour: H, items }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' },
  });
}

export async function POST(request) {
  try {
    await ensureSchema();
    const text = await request.text();
    if (text.length > 200_000) return json({ error: 'Too much data' }, 413);
    const { live } = JSON.parse(text || '{}');
    if (!Array.isArray(live)) return json({ error: 'Expected {live: [...]}' }, 400);
    const now = Math.floor(Date.now() / 1000);
    const rows = live.slice(0, 1000).map(x => (Array.isArray(x) ? x.map(Number) : [])).filter(([id, p, q, t]) =>
      Number.isInteger(id) && id > 0 && p > 0 && p < 1e12 && q >= 0 && q < 1e9 && t > now - 6 * 3600 && t < now + 600);
    if (!rows.length) return json({ ok: true, saved: 0 });
    // Sanity check against the hourly price so one bad reading (or a prank) can't poison the shared data.
    const L = Object.fromEntries((await sql`SELECT id, mp FROM latest WHERE id = ANY(${rows.map(r => r[0])}::int[])`).map(r => [r.id, Number(r.mp)]));
    let saved = 0;
    for (const [id, p, q, t] of rows) {
      const mp = L[id];
      if (!mp || p < mp * 0.25 || p > mp * 4) continue;
      const r = await sql`INSERT INTO live (id, p, q, t) VALUES (${id}, ${Math.round(p)}, ${Math.round(q)}, ${Math.round(t)})
        ON CONFLICT (id) DO UPDATE SET p = EXCLUDED.p, q = EXCLUDED.q, t = EXCLUDED.t WHERE live.t < EXCLUDED.t RETURNING id`;
      saved += r.length;
    }
    return json({ ok: true, saved });
  } catch (e) { return fail(e); }
}
