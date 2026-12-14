// Private "My Gold" storage. Each person's data sits under a long random key that only
// their own browser (and their private link) knows.
// GET  /api/mygold?key=...          → { data, updated }
// POST /api/mygold {key, data}      → save (data: null deletes it)
// POST /api/mygold {key, pair:true} → a 6-letter code, good for 10 minutes, to link a phone
// GET  /api/mygold?code=ABC234      → { key } for that code (works once)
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

const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const newCode = () => { const b = new Uint8Array(6); crypto.getRandomValues(b); return [...b].map(x => ABC[x % ABC.length]).join(''); };

const ok = k => typeof k === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(k);

export async function GET(request) {
  try {
    await ensureSchema();
    const q = new URL(request.url).searchParams;
    const code = q.get('code');
    if (code != null) {
      const c = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c.length !== 6) return json({ error: 'Codes are 6 letters and numbers' }, 400);
      await sql`DELETE FROM mypair WHERE exp < now()`;
      const r = await sql`DELETE FROM mypair WHERE code = ${c} RETURNING key`;
      if (!r.length) return json({ error: 'That code is wrong or has expired. Make a new one on your PC.' }, 404);
      return json({ key: r[0].key });
    }
    const key = q.get('key');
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
    if (body.pair) {
      const has = await sql`SELECT 1 FROM mygold WHERE key = ${key} UNION SELECT 1 FROM prefs WHERE key = ${key} LIMIT 1`;
      if (!has.length) return json({ error: 'Nothing saved for this device yet' }, 404);
      await sql`DELETE FROM mypair WHERE exp < now() OR key = ${key}`;
      const c = newCode();
      await sql`INSERT INTO mypair (code, key, exp) VALUES (${c}, ${key}, now() + interval '10 minutes')`;
      return json({ code: c });
    }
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
