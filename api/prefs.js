// Settings that follow you between devices: tracked items, watchlist stars, gold goal.
// They sit under the same private key as My Gold.
// GET  /api/prefs?key=...            → { data, at }   (404 if nothing saved yet)
// POST /api/prefs {key, data, at}    → save (at = when the device changed it, ms).
//   Fields left out keep their saved value; goal: null removes the goal.
import { ensureSchema, sql, json, fail } from '../lib/core.js';

const ok = k => typeof k === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(k);

export async function GET(request) {
  try {
    await ensureSchema();
    const key = new URL(request.url).searchParams.get('key');
    if (!ok(key)) return json({ error: 'Bad key' }, 400);
    const r = await sql`SELECT data, at FROM prefs WHERE key = ${key}`;
    if (!r.length) return json({ error: 'Nothing saved yet' }, 404);
    return json({ data: r[0].data, at: Number(r[0].at) });
  } catch (e) { return fail(e); }
}

export async function POST(request) {
  try {
    await ensureSchema();
    const text = await request.text();
    if (text.length > 100_000) return json({ error: 'Too much data' }, 413);
    const { key, data, at } = JSON.parse(text || '{}');
    if (!ok(key)) return json({ error: 'Bad key' }, 400);
    if (!data || typeof data !== 'object') return json({ error: 'Bad data' }, 400);
    const clean = {};
    if (Array.isArray(data.track)) clean.track = [...new Set(data.track.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 200);
    if (Array.isArray(data.watch)) clean.watch = [...new Set(data.watch.map(String))].slice(0, 200);
    if (data.goal && typeof data.goal === 'object') {
      const g = Math.round(Number(data.goal.gold)), by = String(data.goal.by || '');
      if (g > 0 && /^\d{4}-\d{2}-\d{2}$/.test(by)) clean.goal = { gold: g, by };
    }
    if (data.goal === null) clean.goal = null;
    const t = Number(at) > 0 ? Math.round(Number(at)) : Date.now();
    // Keep whatever is newer, so an old device can't overwrite fresh changes.
    const r = await sql`INSERT INTO prefs (key, data, at) VALUES (${key}, ${JSON.stringify(clean)}::jsonb, ${t})
      ON CONFLICT (key) DO UPDATE SET data = prefs.data || EXCLUDED.data, at = EXCLUDED.at WHERE prefs.at <= EXCLUDED.at
      RETURNING at`;
    if (!r.length) {
      const cur = await sql`SELECT data, at FROM prefs WHERE key = ${key}`;
      return json({ ok: false, stale: true, data: cur[0].data, at: Number(cur[0].at) });
    }
    return json({ ok: true, at: t });
  } catch (e) { return fail(e); }
}
