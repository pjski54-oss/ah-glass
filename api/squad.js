// Squad dashboard API (shared by everyone with the site link).
// GET    /api/squad                 → { chars, weekStart, nextReset }  (refreshes stale characters first)
// POST   /api/squad {name, realm}   → adds a character (checked against Blizzard right away)
// DELETE /api/squad?id=realm/name   → removes one
import { ensureSchema, sql, json, fail } from '../lib/core.js';
import { ensureSquad, refreshSquad, listSquad, fetchChar, saveChar, charId, weekStart, weekNow, MAX_SQUAD } from '../lib/squad.js';

export async function GET() {
  try {
    await ensureSchema(); await ensureSquad();
    // If the hourly job missed a run, a visit catches up (a few at a time so the page stays quick).
    let refresh = null;
    try { refresh = await refreshSquad({ limit: 8 }); } catch (e) { refresh = { error: String(e.message || e) }; }
    return json({ chars: await listSquad(), weekStart: weekStart(), nextReset: weekStart(weekNow() + 1), refresh });
  } catch (e) { return fail(e); }
}

export async function POST(request) {
  try {
    await ensureSchema(); await ensureSquad();
    const { name, realm } = JSON.parse((await request.text()) || '{}');
    const nm = String(name || '').trim(), rl = String(realm || '').trim();
    if (!/^\p{L}{2,12}$/u.test(nm)) return json({ error: 'Type a character name (2–12 letters).' }, 400);
    if (rl.length < 2 || rl.length > 40) return json({ error: 'Type the realm name.' }, 400);
    const id = charId(nm, rl);
    const exists = await sql`SELECT 1 FROM squad WHERE id = ${id}`;
    const cnt = (await sql`SELECT count(*)::int AS c FROM squad`)[0].c;
    if (!exists.length && cnt >= MAX_SQUAD) return json({ error: `The squad is full (${MAX_SQUAD} characters).` }, 400);
    let d;
    try { d = await fetchChar(nm, rl); } catch (e) { return json({ error: e.message }, 404); }
    await saveChar(id, d);
    return json({ ok: true, id });
  } catch (e) { return fail(e); }
}

export async function DELETE(request) {
  try {
    await ensureSchema(); await ensureSquad();
    const id = new URL(request.url).searchParams.get('id') || '';
    await sql`DELETE FROM squad WHERE id = ${id}`;
    return json({ ok: true });
  } catch (e) { return fail(e); }
}
