// GET /api/status?realm=area-52 → that realm's live status: { name, slug, up, status, population, queue }
// GET /api/status?realms=1      → every US realm's name and slug, for the realm picker
// GET /api/status → is the site healthy? Shows whether a Discord webhook is set (never the link
// itself), the last hourly snapshot and its alert result, and every price alert with its last ping.
import { ensureSchema, sql, discordHook, getMeta, hourNow, json, fail, REGION, blz } from '../lib/core.js';

const loc = x => (typeof x === 'string' ? x : x?.en_US || '');
const cached = (j, secs) => new Response(JSON.stringify(j), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, s-maxage=${secs}, stale-while-revalidate=${secs}` } });

async function realmStatus(slug) {
  slug = String(slug).toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!slug) return json({ error: 'Pick a realm' }, 400);
  let r;
  try { r = await blz(`/data/wow/realm/${slug}?namespace=dynamic-${REGION}&locale=en_US`); }
  catch (e) { return json({ error: `Couldn't find the realm "${slug}"` }, 404); }
  const href = r.connected_realm?.href || '';
  const path = href.replace(/^https?:\/\/[^/]+/, '');
  const c = path ? await blz(path.includes('locale=') ? path : path + '&locale=en_US') : {};
  const type = c.status?.type || null;
  return cached({ name: loc(r.name), slug: r.slug, up: type ? type === 'UP' : null, status: loc(c.status?.name) || null,
    population: loc(c.population?.name) || null, queue: !!c.has_queue, at: Date.now() }, 60);
}

async function realmList() {
  const j = await blz(`/data/wow/realm/index?namespace=dynamic-${REGION}&locale=en_US`);
  const realms = (j.realms || []).map(r => ({ name: loc(r.name), slug: r.slug })).sort((a, b) => a.name.localeCompare(b.name));
  return cached({ realms }, 86400);
}

export async function GET(request) {
  try {
    const q = new URL(request.url).searchParams;
    if (q.get('realm')) return await realmStatus(q.get('realm'));
    if (q.get('realms')) return await realmList();
    await ensureSchema();
    const st = Object.fromEntries((await sql`SELECT k, v FROM state WHERE k IN ('snap_h', 'snap_at', 'snap_result')`).map(r => [r.k, r.v]));
    const alerts = await sql`SELECT a.id, a.target, l.mp, p.h AS ping_h FROM alerts a
      LEFT JOIN latest l USING (id) LEFT JOIN pinged p ON p.id = a.id AND p.kind = 'target' ORDER BY a.id`;
    const meta = await getMeta(alerts.map(a => a.id));
    const H = hourNow();
    let last = null;
    try { last = JSON.parse(st.snap_result || 'null'); } catch {}
    return json({
      region: REGION,
      discordWebhookSet: !!discordHook(),
      blizzardKeySet: !!(process.env.BLIZZARD_CLIENT_ID && process.env.BLIZZARD_CLIENT_SECRET),
      lastSnapshot: st.snap_at ? new Date(Number(st.snap_at)).toISOString() : null,
      minutesSinceSnapshot: st.snap_at ? Math.round((Date.now() - Number(st.snap_at)) / 6e4) : null,
      lastSnapshotResult: last,
      alerts: alerts.map(a => ({
        id: a.id, name: meta[a.id]?.name, target: Number(a.target), price: a.mp == null ? null : Number(a.mp),
        underTarget: a.mp != null && Number(a.mp) <= Number(a.target),
        lastPingHoursAgo: a.ping_h == null ? null : H - a.ping_h,
      })),
    });
  } catch (e) { return fail(e); }
}
