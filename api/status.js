// GET /api/status → is the site healthy? Shows whether a Discord webhook is set (never the link
// itself), the last hourly snapshot and its alert result, and every price alert with its last ping.
import { ensureSchema, sql, discordHook, getMeta, hourNow, json, fail, REGION } from '../lib/core.js';

export async function GET() {
  try {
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
