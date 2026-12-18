// Shared server code: database, Blizzard API access and the hourly snapshot.
import { neon } from '@neondatabase/serverless';

export const REGION = (process.env.BLIZZARD_REGION || 'us').toLowerCase();
const API = `https://${REGION}.api.blizzard.com`;
const HISTORY_DAYS = 90;
const MAX_TRACKED = 2000;

export const hourNow = () => Math.floor(Date.now() / 36e5);

let _sql;
export function sql(...args) {
  if (!_sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error('No database connected. Add a Neon (Postgres) database to the project in Vercel → Storage.');
    _sql = neon(url);
  }
  return _sql(...args);
}

let _schema;
export function ensureSchema() {
  if (!_schema) {
    _schema = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS items (id int PRIMARY KEY, name text, cls text, sub text, ql text)`;
      await sql`CREATE TABLE IF NOT EXISTS latest (id int PRIMARY KEY, mp bigint, min bigint, tq bigint, n int, val bigint, depth jsonb, h int)`;
      await sql`CREATE TABLE IF NOT EXISTS tracked (id int PRIMARY KEY, hits int NOT NULL DEFAULT 1, added timestamptz NOT NULL DEFAULT now())`;
      await sql`CREATE TABLE IF NOT EXISTS hist (id int, h int, p bigint, q bigint, PRIMARY KEY (id, h))`;
      await sql`CREATE TABLE IF NOT EXISTS state (k text PRIMARY KEY, v text)`;
      await sql`CREATE TABLE IF NOT EXISTS searched (name text PRIMARY KEY)`;
      await sql`CREATE TABLE IF NOT EXISTS alerts (id int PRIMARY KEY, target bigint NOT NULL, below boolean NOT NULL DEFAULT false)`;
      await sql`CREATE TABLE IF NOT EXISTS pinged (id int, kind text, h int, p bigint, PRIMARY KEY (id, kind))`;
      await sql`CREATE TABLE IF NOT EXISTS tokenh (h int PRIMARY KEY, p bigint NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS mygold (key text PRIMARY KEY, data jsonb NOT NULL, updated timestamptz NOT NULL DEFAULT now())`;
      await sql`CREATE TABLE IF NOT EXISTS mypair (code text PRIMARY KEY, key text NOT NULL, exp timestamptz NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS prefs (key text PRIMARY KEY, data jsonb NOT NULL, at bigint NOT NULL)`;
      // Prices players saw live at the auction house through the in-game addon (newest per item).
      await sql`CREATE TABLE IF NOT EXISTS live (id int PRIMARY KEY, p bigint NOT NULL, q bigint NOT NULL, t bigint NOT NULL)`;
    })().catch(e => { _schema = null; throw e; });
  }
  return _schema;
}

// ---------- Blizzard ----------
let _tok = null;
async function token() {
  if (_tok && _tok.exp > Date.now() + 60_000) return _tok.v;
  const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
  if (!id || !secret) throw new Error('BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET are not set in the project settings.');
  const r = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error(`Blizzard login failed (${r.status}). Check the client ID and secret.`);
  const j = await r.json();
  _tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return _tok.v;
}

export async function blz(path) {
  const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + await token() } });
  if (!r.ok) throw new Error(`Blizzard API ${r.status} for ${path.split('?')[0]}`);
  return r.json();
}

const str = x => (typeof x === 'string' ? x : x?.en_US || '');

async function pool(arr, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, arr.length) }, async () => { while (i < arr.length) await fn(arr[i++]); }));
}

// Look up names for item ids, caching them in the items table.
export async function getMeta(ids) {
  ids = [...new Set(ids.map(Number).filter(Number.isFinite))];
  if (!ids.length) return {};
  const rows = await sql`SELECT id, name, cls, sub, ql FROM items WHERE id = ANY(${ids}::int[])`;
  const out = {};
  for (const r of rows) out[r.id] = r;
  const miss = ids.filter(id => !out[id]).slice(0, 60);
  const fresh = [];
  await pool(miss, 8, async id => {
    try {
      const j = await blz(`/data/wow/item/${id}?namespace=static-${REGION}&locale=en_US`);
      out[id] = { id, name: str(j.name) || `Item ${id}`, cls: str(j.item_class?.name), sub: str(j.item_subclass?.name), ql: j.quality?.type || 'COMMON' };
      fresh.push(out[id]);
    } catch { out[id] = { id, name: `Item ${id}`, cls: '', sub: '', ql: 'COMMON' }; }
  });
  if (fresh.length) await saveMeta(fresh);
  return out;
}

export async function saveMeta(list) {
  if (!list.length) return;
  await sql`INSERT INTO items SELECT * FROM jsonb_to_recordset(${JSON.stringify(list)}::jsonb)
    AS x(id int, name text, cls text, sub text, ql text)
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, cls = EXCLUDED.cls, sub = EXCLUDED.sub, ql = EXCLUDED.ql`;
}

// Reagent ranks (Tier 1/2/3) are separate items with the same name, and Blizzard's API
// doesn't say which is which. The cheaper rank is rank 1; with no prices to compare, the lower ID is.
// Returns { id: { rank, of } } for items that share their name with other ranks.
export async function getRanks(list) {
  const names = [...new Set(list.map(x => x?.name).filter(n => n && !/^Item \d+$/.test(n)))];
  if (!names.length) return {};
  const done = new Set((await sql`SELECT name FROM searched WHERE name = ANY(${names}::text[])`).map(r => r.name));
  const todo = names.filter(n => !done.has(n)).slice(0, 12);
  await pool(todo, 4, async n => {
    try {
      const j = await blz(`/data/wow/search/item?namespace=static-${REGION}&name.en_US=${encodeURIComponent(n)}&orderby=id&_pageSize=50`);
      const same = (j.results || []).map(r => r.data).filter(d => str(d.name) === n).map(d => ({
        id: d.id, name: n, cls: str(d.item_class?.name), sub: str(d.item_subclass?.name), ql: d.quality?.type || 'COMMON',
      }));
      await saveMeta(same);
      await sql`INSERT INTO searched (name) VALUES (${n}) ON CONFLICT DO NOTHING`;
    } catch { /* try again next time */ }
  });
  const sib = await sql`SELECT id, name, cls FROM items WHERE name = ANY(${names}::text[]) ORDER BY id`;
  const groups = {};
  for (const r of sib) (groups[r.name + '|' + (r.cls || '')] ||= []).push(r.id);
  // Higher ranks are always worth more, so when every rank is listed, order them by price.
  // Only fall back to item ID order when a rank has no listings to compare.
  const all = Object.values(groups).filter(g => g.length > 1 && g.length <= 5).flat();
  const px = {};
  if (all.length) for (const r of await sql`SELECT id, mp FROM latest WHERE id = ANY(${all}::int[])`) px[r.id] = Number(r.mp);
  const out = {};
  for (let ids of Object.values(groups)) {
    if (ids.length < 2 || ids.length > 5) continue;
    if (ids.every(id => px[id] > 0)) ids = [...ids].sort((a, b) => px[a] - px[b]);
    ids.forEach((id, i) => { out[id] = { rank: i + 1, of: ids.length }; });
  }
  return out;
}

// ---------- market maths ----------
function depth(l, mp) {
  const tq = l.reduce((s, x) => s + x[1], 0);
  let cum = 0, hi = l[l.length - 1][0];
  for (const [p, q] of l) { cum += q; if (cum >= tq * 0.9) { hi = p; break; } }
  const lo = l[0][0];
  hi = Math.min(hi, mp * 3);
  if (hi <= lo * 1.05) hi = lo * 1.2;
  const n = 20, st = (hi - lo) / n, b = Array.from({ length: n + 1 }, (_, i) => [Math.round(lo + st * i), 0]);
  for (const [p, q] of l) b[Math.min(n, Math.max(0, Math.floor((p - lo) / st)))][1] += q;
  return b;
}

// ---------- snapshot ----------
// Downloads the region's commodity auctions, stores the latest summary of every item
// and adds an hourly history point for every item anyone tracks.
export async function runSnapshot({ force = false } = {}) {
  await ensureSchema();
  const now = Date.now(), H = hourNow();
  const lock = await sql`INSERT INTO state (k, v) VALUES ('lock', ${String(now)})
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v WHERE state.v::bigint < ${now - 280_000} RETURNING k`;
  if (!lock.length) return { skipped: 'another snapshot is running' };
  try {
    if (!force) {
      const s = await sql`SELECT v FROM state WHERE k = 'snap_h'`;
      if (s.length && Number(s[0].v) >= H) return { skipped: 'already have this hour' };
    }
    const data = await blz(`/data/wow/auctions/commodities?namespace=dynamic-${REGION}&locale=en_US`);
    const by = new Map();
    for (const a of data.auctions || []) {
      const id = a.item.id;
      let e = by.get(id);
      if (!e) by.set(id, (e = []));
      e.push([a.unit_price, a.quantity]);
    }
    const rows = [];
    for (const [id, l] of by) {
      l.sort((a, b) => a[0] - b[0]);
      let tq = 0;
      for (const x of l) tq += x[1];
      // Price = average of the cheapest 5% of units, so one silly listing can't move it.
      const need = Math.max(1, tq * 0.05);
      let s = 0, qq = 0;
      for (const [p, q] of l) { const t = Math.min(q, need - qq); s += p * t; qq += t; if (qq >= need) break; }
      const mp = Math.round(s / qq);
      // Market value ignores listings above 3x the going price.
      let val = 0;
      for (const [p, q] of l) { if (p > mp * 3) break; val += p * q; }
      rows.push({ id, mp, min: l[0][0], tq, n: l.length, val: Math.round(val), depth: depth(l, mp), h: H });
    }
    for (let i = 0; i < rows.length; i += 1500) {
      await sql`INSERT INTO latest SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows.slice(i, i + 1500))}::jsonb)
        AS x(id int, mp bigint, min bigint, tq bigint, n int, val bigint, depth jsonb, h int)
        ON CONFLICT (id) DO UPDATE SET mp = EXCLUDED.mp, min = EXCLUDED.min, tq = EXCLUDED.tq, n = EXCLUDED.n,
          val = EXCLUDED.val, depth = EXCLUDED.depth, h = EXCLUDED.h`;
    }
    await sql`DELETE FROM latest WHERE h < ${H}`;
    await sql`INSERT INTO hist (id, h, p, q) SELECT l.id, l.h, l.mp, l.tq FROM latest l JOIN tracked t USING (id)
      ON CONFLICT (id, h) DO UPDATE SET p = EXCLUDED.p, q = EXCLUDED.q`;
    await sql`DELETE FROM hist WHERE h < ${H - HISTORY_DAYS * 24}`;
    try { await saveToken(H); } catch (e) { console.error('token price failed', e); }
    let alerts;
    try { alerts = await checkAlerts(H); } catch (e) { alerts = { error: String(e?.message || e) }; console.error('alerts failed', e); }
    await sql`INSERT INTO state (k, v) VALUES ('snap_h', ${String(H)}), ('snap_at', ${String(Date.now())})
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
    const result = { ok: true, items: rows.length, hour: H, alerts, at: Date.now() };
    await sql`INSERT INTO state (k, v) VALUES ('snap_result', ${JSON.stringify(result)}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
    return result;
  } finally {
    await sql`UPDATE state SET v = '0' WHERE k = 'lock'`;
  }
}

// ---------- Discord alerts ----------
const DROP_PCT = Number(process.env.DROP_PCT || 15);
// Supply alerts: units listed fall this % under, or rise this % over, the 6-hour average.
const SUPPLY_DROP_PCT = Number(process.env.SUPPLY_DROP_PCT || 40);
const SUPPLY_FLOOD_PCT = Number(process.env.SUPPLY_FLOOD_PCT || 100);
const SUPPLY_MIN_UNITS = Number(process.env.SUPPLY_MIN_UNITS || 500); // ignore thinly traded items
const SUPPLY_MAX_PINGS = 5; // per hour, biggest moves first

export function goldText(c) {
  c = Math.round(Number(c) || 0);
  const g = Math.floor(c / 1e4), s = Math.floor((c % 1e4) / 100), k = c % 100;
  if (g >= 100) return `${g.toLocaleString('en-US')}g`;
  if (g >= 1) return `${g}g ${s}s`;
  return `${s}s ${k}c`;
}

// The Discord webhook link, from DISCORD_WEBHOOK_URL or any variable whose name
// contains "discord" and "hook" (e.g. "discordhook"), as long as it holds a Discord link.
export function discordHook() {
  if (process.env.DISCORD_WEBHOOK_URL) return process.env.DISCORD_WEBHOOK_URL.trim();
  for (const [k, v] of Object.entries(process.env)) {
    if (/discord/i.test(k) && /hook/i.test(k) && /^https:\/\/([a-z]+\.)?discord(app)?\.com\/api\/webhooks\//i.test((v || '').trim())) return v.trim();
  }
  return null;
}

// Sends a batch of pings to Discord and remembers them so they aren't repeated.
export async function sendHits(hits, H) {
  const hook = discordHook();
  if (!hook) throw new Error('No Discord webhook is set (DISCORD_WEBHOOK_URL)');
  if (!hits.length) return 0;
  const meta = await getMeta(hits.map(h => h.id));
  const rk = await getRanks(Object.values(meta));
  const site = process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined);
  const embeds = hits.map(h => {
    const name = (meta[h.id]?.name || `Item ${h.id}`) + (rk[h.id] ? ` (Rank ${rk[h.id].rank})` : '');
    const units = n => Math.round(n).toLocaleString('en-US');
    const description = h.kind === 'target'
      ? `Under your target of **${goldText(h.target)}**. Now **${goldText(h.mp)}**.`
      : h.kind === 'sdrop'
        ? `Supply down **${h.move.toFixed(0)}%** from its 6-hour average: ${units(h.avgQ)} → **${units(h.tq)}** units. The price may climb. Now **${goldText(h.mp)}**.`
        : h.kind === 'sflood'
          ? `Supply up **${h.move.toFixed(0)}%** on its 6-hour average: ${units(h.avgQ)} → **${units(h.tq)}** units. The price may fall. Now **${goldText(h.mp)}**.`
          : `Down **${h.drop.toFixed(0)}%** from its 6-hour average: ${goldText(h.avg)} → **${goldText(h.mp)}**.`;
    return {
      title: name,
      url: site,
      color: { target: 0xf0b90b, drop: 0x0ecb81, sdrop: 0x3a8eff, sflood: 0xb54cff }[h.kind] || 0x0ecb81,
      description,
      fields: [
        { name: 'Lowest listing', value: goldText(h.min), inline: true },
        { name: 'Units listed', value: h.tq.toLocaleString('en-US'), inline: true },
      ],
      footer: { text: 'The Vault · price = average of the cheapest 5% of units' },
    };
  });
  for (let i = 0; i < embeds.length; i += 10) {
    const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'The Vault', embeds: embeds.slice(i, i + 10) }) });
    if (!r.ok) throw new Error(`Discord refused the message (${r.status}). Check the webhook link.`);
  }
  // Only remember pings once Discord accepted them.
  const pg = hits.map(h => ({ id: h.id, kind: h.kind, h: H, p: h.kind[0] === 's' ? h.tq : h.mp }));
  await sql`INSERT INTO pinged SELECT * FROM jsonb_to_recordset(${JSON.stringify(pg)}::jsonb) AS x(id int, kind text, h int, p bigint)
    ON CONFLICT (id, kind) DO UPDATE SET h = EXCLUDED.h, p = EXCLUDED.p`;
  return hits.length;
}

// A ping is repeated only after 6 hours, or sooner if the price fell another `extra` since the last one.
const fresh = (lp, H, price, extra) => !lp || lp.h <= H - 6 || price <= lp.p * (1 - extra);

// Called after each snapshot. Pings the Discord channel when a tracked item is under
// a target price someone set, or falls DROP_PCT% under its average for the last 6 hours.
export async function checkAlerts(H) {
  if (!discordHook()) return { skipped: 'No Discord webhook is set' };
  const hits = [];
  const pings = {};
  for (const r of await sql`SELECT id, kind, h, p FROM pinged`) pings[r.kind + r.id] = { h: r.h, p: Number(r.p) };

  // 1) Target prices: ping whenever this hour's price is under the target.
  for (const r of await sql`SELECT a.id, a.target, l.mp, l.min, l.tq FROM alerts a JOIN latest l USING (id)`) {
    const mp = Number(r.mp), t = Number(r.target);
    if (mp <= t && fresh(pings['target' + r.id], H, mp, 0.05)) hits.push({ kind: 'target', id: r.id, mp, min: Number(r.min), tq: Number(r.tq), target: t });
  }

  // 2) Sudden drops against the previous 6 hours.
  const pts = await sql`SELECT h.id, h.h, h.p, h.q FROM hist h JOIN tracked t USING (id) WHERE h.h >= ${H - 6} ORDER BY h.id, h.h`;
  const by = {};
  for (const r of pts) (by[r.id] ||= []).push([r.h, Number(r.p), Number(r.q)]);
  const L = Object.fromEntries((await sql`SELECT id, min, tq FROM latest WHERE id = ANY(${Object.keys(by).map(Number)}::int[])`).map(r => [r.id, r]));
  for (const [idS, list] of Object.entries(by)) {
    const id = Number(idS), cur = list.find(p => p[0] === H), prev = list.filter(p => p[0] < H);
    if (!cur || prev.length < 3 || !L[id]) continue;
    const avg = prev.reduce((s, p) => s + p[1], 0) / prev.length, drop = (1 - cur[1] / avg) * 100;
    if (drop < DROP_PCT || !fresh(pings['drop' + id], H, cur[1], 0.1)) continue;
    if (hits.some(x => x.id === id)) continue;
    hits.push({ kind: 'drop', id, mp: cur[1], avg, drop, min: Number(L[id].min), tq: Number(L[id].tq) });
  }

  // 3) Supply: units listed suddenly drop (price likely to climb) or flood (price likely to fall).
  const supply = [];
  for (const [idS, list] of Object.entries(by)) {
    const id = Number(idS), cur = list.find(p => p[0] === H), prev = list.filter(p => p[0] < H);
    if (!cur || prev.length < 3 || !L[id] || hits.some(x => x.id === id)) continue;
    const avgQ = prev.reduce((s, p) => s + p[2], 0) / prev.length;
    if (avgQ < SUPPLY_MIN_UNITS) continue;
    const ratio = cur[2] / avgQ;
    const kind = ratio <= 1 - SUPPLY_DROP_PCT / 100 ? 'sdrop' : ratio >= 1 + SUPPLY_FLOOD_PCT / 100 ? 'sflood' : null;
    if (!kind) continue;
    const lp = pings[kind + id];
    if (lp && lp.h > H - 6) continue;
    supply.push({ kind, id, mp: cur[1], tq: cur[2], avgQ, move: Math.abs(ratio - 1) * 100, size: Math.abs(Math.log(ratio)), min: Number(L[id].min) });
  }
  supply.sort((a, b) => b.size - a.size);
  hits.push(...supply.slice(0, SUPPLY_MAX_PINGS));
  return { sent: await sendHits(hits, H) };
}

// When someone saves a target that the price is already under, ping straight away.
export async function pingTargetNow(id, target) {
  const l = await sql`SELECT mp, min, tq FROM latest WHERE id = ${id}`;
  if (!l.length || Number(l[0].mp) > target || !discordHook()) return false;
  await sendHits([{ kind: 'target', id, mp: Number(l[0].mp), min: Number(l[0].min), tq: Number(l[0].tq), target }], hourNow());
  return true;
}

// ---------- WoW Token ----------
// Blizzard's token price (copper), saved once an hour alongside the commodity snapshot.
export async function saveToken(H = hourNow()) {
  const j = await blz(`/data/wow/token/index?namespace=dynamic-${REGION}&locale=en_US`);
  const p = Number(j.price);
  if (!(p > 0)) throw new Error('no token price');
  await sql`INSERT INTO tokenh (h, p) VALUES (${H}, ${p}) ON CONFLICT (h) DO UPDATE SET p = EXCLUDED.p`;
  return p;
}

// Token price history for the last `hours`, filling in this hour if the snapshot hasn't yet.
export async function tokenHistory(hours = 720) {
  const H = hourNow();
  let rows = await sql`SELECT h, p FROM tokenh WHERE h >= ${H - hours} ORDER BY h`;
  if (!rows.length || rows[rows.length - 1].h < H) {
    try { await saveToken(H); rows = await sql`SELECT h, p FROM tokenh WHERE h >= ${H - hours} ORDER BY h`; } catch { /* keep what we have */ }
  }
  return rows.map(r => [r.h, Number(r.p)]);
}

export async function lastSnapshot() {
  const r = await sql`SELECT k, v FROM state WHERE k IN ('snap_h', 'snap_at')`;
  const o = Object.fromEntries(r.map(x => [x.k, Number(x.v)]));
  return { h: o.snap_h || 0, at: o.snap_at || 0 };
}

export async function trackItem(id) {
  const cnt = await sql`SELECT count(*)::int AS c FROM tracked`;
  const exists = await sql`SELECT 1 FROM tracked WHERE id = ${id}`;
  if (!exists.length && cnt[0].c >= MAX_TRACKED) throw new Error('The site is already tracking the maximum number of items.');
  await sql`INSERT INTO tracked (id) VALUES (${id}) ON CONFLICT (id) DO UPDATE SET hits = tracked.hits + 1`;
  await sql`INSERT INTO hist (id, h, p, q) SELECT id, h, mp, tq FROM latest WHERE id = ${id} ON CONFLICT (id, h) DO NOTHING`;
}

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
export const fail = e => json({ error: String(e?.message || e) }, 500);
