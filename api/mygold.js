// Private "My Gold" storage. Each person's data sits under a long random key that only
// their own browser (and their private link) knows.
// GET  /api/mygold?key=...          → { data, updated }
// POST /api/mygold {key, data}      → save (data: null deletes it)
import { ensureSchema, sql, json, fail } from '../lib/core.js';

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
    const { key, data } = JSON.parse(text || '{}');
    if (!ok(key)) return json({ error: 'Bad key' }, 400);
    if (data == null) { await sql`DELETE FROM mygold WHERE key = ${key}`; return json({ ok: true, deleted: true }); }
    if (typeof data !== 'object' || data.v !== 1) return json({ error: 'Bad data' }, 400);
    await sql`INSERT INTO mygold (key, data, updated) VALUES (${key}, ${JSON.stringify(data)}::jsonb, now())
      ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated = now()`;
    return json({ ok: true });
  } catch (e) { return fail(e); }
}
