// Squad dashboard: friends' characters side by side (item level, Mythic+ rating, weekly progress).
// Data comes from Blizzard's character profile API and Raider.IO's public API.
// Blizzard has no Great Vault endpoint, so vault slots are worked out from weekly key runs
// (Raider.IO) and raid boss kills since reset (Blizzard).
import { sql, blz, REGION, hourNow, discordHook } from './core.js';

export const MAX_SQUAD = 40;
const WEEK = 7 * 864e5;
// Weekly reset: US Tuesday 15:00 UTC, EU Wednesday 04:00 UTC (fixed in UTC all year).
const ANCHOR = REGION === 'eu' ? Date.UTC(2026, 0, 7, 4) : Date.UTC(2026, 0, 6, 15);
export const weekNow = (t = Date.now()) => Math.floor((t - ANCHOR) / WEEK);
export const weekStart = (w = weekNow()) => ANCHOR + w * WEEK;

const MPLUS_SLOTS = [1, 4, 8];
const RAID_SLOTS = [2, 4, 6];
export const slots = (n, steps) => steps.filter(s => n >= s).length;

let _schema;
export function ensureSquad() {
  if (!_schema) {
    _schema = sql`CREATE TABLE IF NOT EXISTS squad (
      id text PRIMARY KEY, name text NOT NULL, realm text NOT NULL, data jsonb,
      base jsonb, base_w int, best int, h int, added timestamptz NOT NULL DEFAULT now())`
      .catch(e => { _schema = null; throw e; });
  }
  return _schema;
}

export const realmSlug = r => String(r || '').trim().toLowerCase().replace(/['’]/g, '').replace(/[\s_]+/g, '-');
export const charId = (name, realm) => `${realmSlug(realm)}/${String(name || '').trim().toLowerCase()}`;

async function rio(name, realm) {
  const fields = 'mythic_plus_scores_by_season:current,mythic_plus_weekly_highest_level_runs,mythic_plus_best_runs';
  const u = `https://raider.io/api/v1/characters/profile?region=${REGION}&realm=${encodeURIComponent(realm)}&name=${encodeURIComponent(name)}&fields=${fields}`;
  const r = await fetch(u);
  if (!r.ok) return null; // not on Raider.IO yet (no keys) — not an error
  return r.json();
}

// Fetches a character's current stats. Throws a friendly error if Blizzard can't find it.
export async function fetchChar(name, realm) {
  const slug = realmSlug(realm), nm = encodeURIComponent(String(name).trim().toLowerCase());
  const base = `/profile/wow/character/${slug}/${nm}`;
  const q = `?namespace=profile-${REGION}&locale=en_US`;
  let p;
  try { p = await blz(base + q); }
  catch (e) {
    if (/ 404 /.test(String(e.message))) throw new Error(`Couldn't find ${name} on ${realm}. Check the spelling, and that they've logged in recently.`);
    throw e;
  }
  const since = weekStart();
  let raidKills = 0;
  try {
    const r = await blz(base + '/encounters/raids' + q);
    const killed = new Set();
    for (const ex of r.expansions || []) for (const ins of ex.instances || []) for (const m of ins.modes || [])
      for (const en of m.progress?.encounters || []) if (en.last_kill_timestamp >= since) killed.add(en.encounter?.id);
    raidKills = killed.size;
  } catch { /* no raid data: leave 0 */ }
  const ri = await rio(p.name, p.realm?.name || realm).catch(() => null);
  const weekly = (ri?.mythic_plus_weekly_highest_level_runs || []).filter(x => Date.parse(x.completed_at) >= since);
  const timedBest = (ri?.mythic_plus_best_runs || []).filter(x => x.num_keystone_upgrades > 0).reduce((m, x) => Math.max(m, x.mythic_level), 0);
  return {
    name: p.name,
    realm: p.realm?.name || realm,
    cls: p.character_class?.name || '',
    spec: p.active_spec?.name || '',
    lvl: p.level,
    ilvl: p.equipped_item_level || p.average_item_level || 0,
    io: Math.round(ri?.mythic_plus_scores_by_season?.[0]?.scores?.all || 0),
    keys: weekly.length,
    topKey: weekly.reduce((m, x) => Math.max(m, x.mythic_level), 0),
    raid: raidKills,
    timedBest,
    seen: p.last_login_timestamp || null,
    at: Date.now(),
  };
}

// Saves fresh stats. At the first refresh of a new week, last week's final numbers become the
// baseline for the ▲/▼ arrows. Returns a ping if they timed a higher key than their season best.
export async function saveChar(id, d) {
  const w = weekNow();
  const cur = (await sql`SELECT data, base, base_w, best FROM squad WHERE id = ${id}`)[0];
  let base = cur?.base, baseW = cur?.base_w;
  if (!cur || baseW !== w) { base = cur?.data || d; baseW = w; }
  const best = Math.max(cur?.best || 0, d.timedBest || 0);
  await sql`INSERT INTO squad (id, name, realm, data, base, base_w, best, h)
    VALUES (${id}, ${d.name}, ${d.realm}, ${JSON.stringify(d)}::jsonb, ${JSON.stringify(base)}::jsonb, ${baseW}, ${best}, ${hourNow()})
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, realm = EXCLUDED.realm, data = EXCLUDED.data,
      base = EXCLUDED.base, base_w = EXCLUDED.base_w, best = EXCLUDED.best, h = EXCLUDED.h`;
  if (cur && cur.best > 0 && d.timedBest > cur.best) return { name: d.name, cls: d.cls, from: cur.best, to: d.timedBest, io: d.io };
  return null;
}

export async function pool(arr, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, arr.length) }, async () => { while (i < arr.length) await fn(arr[i++]); }));
}

// Refreshes characters not updated this hour (or all, with force). Sends personal-best pings.
export async function refreshSquad({ force = false, limit = MAX_SQUAD } = {}) {
  await ensureSquad();
  const H = hourNow();
  const rows = (await sql`SELECT id, name, realm, h FROM squad ORDER BY h NULLS FIRST`)
    .filter(r => force || r.h == null || r.h < H || weekNow((r.h) * 36e5) !== weekNow()).slice(0, limit);
  const pbs = [], errors = [];
  await pool(rows, 4, async r => {
    try { const pb = await saveChar(r.id, await fetchChar(r.name, r.realm)); if (pb) pbs.push(pb); }
    catch (e) { errors.push(`${r.name}: ${e.message}`); }
  });
  if (pbs.length && discordHook()) {
    try { await postDiscord(pbs.map(p => ({ title: `🔑 New best key: ${p.name}`, color: classColor(p.cls), description: `Timed a **+${p.to}** (previous best +${p.from}). Rating now **${p.io.toLocaleString('en-US')}**.` }))); }
    catch (e) { errors.push('discord: ' + e.message); }
  }
  return { refreshed: rows.length, pbs: pbs.length, errors };
}

export async function listSquad() {
  await ensureSquad();
  const w = weekNow();
  const rows = await sql`SELECT id, data, base, base_w, best FROM squad WHERE data IS NOT NULL`;
  return rows.map(r => {
    const d = r.data, b = r.base_w === w ? r.base : d;
    return {
      id: r.id, ...d, best: Math.max(r.best || 0, d.timedBest || 0),
      mplusSlots: slots(d.keys, MPLUS_SLOTS), raidSlots: slots(d.raid, RAID_SLOTS),
      dIlvl: +(d.ilvl - (b?.ilvl ?? d.ilvl)).toFixed(1), dIo: d.io - (b?.io ?? d.io),
    };
  });
}

// ---------- Discord ----------
const CLASS_COLORS = {
  'Death Knight': 0xc41e3a, 'Demon Hunter': 0xa330c9, Druid: 0xff7c0a, Evoker: 0x33937f, Hunter: 0xaad372,
  Mage: 0x3fc7eb, Monk: 0x00ff98, Paladin: 0xf48cba, Priest: 0xffffff, Rogue: 0xfff468, Shaman: 0x0070dd,
  Warlock: 0x8788ee, Warrior: 0xc69b6d,
};
const classColor = c => CLASS_COLORS[c] ?? 0xf0b90b;

async function postDiscord(embeds) {
  const hook = discordHook();
  if (!hook) throw new Error('No Discord webhook is set');
  const site = process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '');
  for (let i = 0; i < embeds.length; i += 10) {
    const r = await fetch(hook, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'The Vault · Squad', embeds: embeds.slice(i, i + 10).map(e => ({ url: site ? site + '/squad.html' : undefined, ...e })) }),
    });
    if (!r.ok) throw new Error(`Discord refused the message (${r.status})`);
  }
}

// Weekly recap, posted Monday night before the US reset.
export function buildRecap(list) {
  if (!list.length) return null;
  const top = [...list].sort((a, b) => b.topKey - a.topKey)[0];
  const gain = [...list].sort((a, b) => b.dIlvl - a.dIlvl)[0];
  const ioUp = [...list].sort((a, b) => b.dIo - a.dIo)[0];
  const full = list.filter(c => c.keys >= 8).map(c => c.name);
  const raid = list.filter(c => c.raid >= 6).map(c => c.name);
  const none = list.filter(c => c.keys === 0 && c.raid === 0).map(c => c.name);
  const lines = [
    top.topKey ? `🏆 **Highest key:** ${top.name} — +${top.topKey}` : '🏆 **Highest key:** nobody ran a key this week',
    gain.dIlvl > 0 ? `⚔️ **Biggest gear jump:** ${gain.name} — +${gain.dIlvl} item level (now ${gain.ilvl})` : null,
    ioUp.dIo > 0 ? `📈 **Biggest rating gain:** ${ioUp.name} — +${ioUp.dIo.toLocaleString('en-US')} (now ${ioUp.io.toLocaleString('en-US')})` : null,
    `🎁 **Full M+ vault (8 keys):** ${full.length ? full.join(', ') : 'nobody yet'}`,
    raid.length ? `🐉 **Full raid vault (6 bosses):** ${raid.join(', ')}` : null,
    none.length ? `💤 **Vault still empty:** ${none.join(', ')} — reset is tomorrow morning!` : null,
  ].filter(Boolean);
  return { title: '📋 Squad weekly recap', color: 0xf0b90b, description: lines.join('\n'), footer: { text: 'Vault slots are worked out from Raider.IO keys and raid kills, so they may be off by one.' } };
}

export async function sendRecap() {
  await refreshSquad({ force: true });
  const e = buildRecap(await listSquad());
  if (!e) return { skipped: 'no characters' };
  await postDiscord([e]);
  return { sent: true };
}
