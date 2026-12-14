// Private "My Gold" storage. Each person's data sits under a long random key that only
// their own browser (and their private link) knows.
// GET  /api/mygold?key=...          → { data, updated }
// POST /api/mygold {key, data}      → save (data: null deletes it)
import { ensureSchema, sql, json, fail } from '../lib/core.js';

// Same merge as the My Gold page: keep every transaction ever seen, and every gold-log point.
const txKey = x => [x.k, x.i, x.q, x.p, x.pl, x.t].join('|');
function mergeData(old, neu) {
  if (!old || old.v !== 1) return neu;
  const seen = new Set(neu.tx.map(txKey));
  const tx = neu.tx.concat((old.tx || []).filter(x => !seen.has(txKey(x))));
  const logs = { ...(old.logs || {}) };
  for (const [k, l] of Object.entries(neu.logs || {})) {
    const m = new Map((logs[k] || []).map(p => [p[0], p]));
    for (const p of l) m.set(p[0], p);
    logs[k] = [...m.values()].sort((a, b) => a[0] - b[0]);
  }
  return { ...neu, tx, logs, chars: { ...(old.chars || {}), ...(neu.chars || {}) } };
}

const ok = k => typeof k === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(k);

export async function GET(request) {
  try {
    await ensureSchema();
    const key = new URL(request.url).searchParams.get('key');
    if (!ok(key)) return json({ error: 'Bad key' }, 400);
    const r = await sql`SELECT data, updated FROM mygold WHERE key = ${key}`;
    if (!r.length) return json({ error: 'Nothing uploaded yet' }, 404);
    return json({ data: r[0].data, updated: r[0].updated });
  } catch (e) { return fail(e); }
}

export async function POST(request) {
  try {
    await ensureSchema();
    const text = await request.text();
    if (text.length > 4_000_000) return json({ error: 'Too much data' }, 413);
    const body = JSON.parse(text || '{}');
    const { key, data } = body;
    if (!ok(key)) return json({ error: 'Bad key' }, 400);
    if (data == null) { await sql`DELETE FROM mygold WHERE key = ${key}`; return json({ ok: true, deleted: true }); }
    if (typeof data !== 'object' || data.v !== 1) return json({ error: 'Bad data' }, 400);
    let save = data;
    if (body.merge) {
      const old = await sql`SELECT data FROM mygold WHERE key = ${key}`;
      if (old.length) save = mergeData(old[0].data, data);
    }
    await sql`INSERT INTO mygold (key, data, updated) VALUES (${key}, ${JSON.stringify(save)}::jsonb, now())
      ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated = now()`;
    return json({ ok: true, sales: save.tx.filter(x => x.k === 'sold').length });
  } catch (e) { return fail(e); }
}
