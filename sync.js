// The Vault device sync: tracked items, watchlist stars and the gold goal follow your
// private key (the same one My Gold uses) to every device you link with a code.
window.AHSync = (() => {
  const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch (e) { return d } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) {} }, del(k) { try { localStorage.removeItem(k) } catch (e) {} } };
  const ok = k => typeof k === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(k);
  async function getJ(url, opt) { const r = await fetch(url, opt); let j; try { j = await r.json() } catch (e) { throw new Error('server error (' + r.status + ')') } if (!r.ok) { const er = new Error(j.error || ('server error ' + r.status)); er.status = r.status; throw er } return j }
  const post = (url, body) => getJ(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let timer = null;
  const S = {
    key() { const k = LS.get('ahg.mykey', null); return ok(k) ? k : null },
    setKey(k) { LS.set('ahg.mykey', k) },
    newKey() { const b = new Uint8Array(24); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') },
    ensureKey() { let k = S.key(); if (!k) { k = S.newKey(); S.setKey(k) } return k },
    local() { const d = { watch: LS.get('ahg.watch', []), goal: LS.get('ahg.goal', null) }; const t = LS.get('ahg.track', null); if (t) d.track = t; return d },
    at() { return LS.get('ahg.prefsAt', 0) },
    apply(j) {
      const d = j.data || {};
      if (Array.isArray(d.track)) LS.set('ahg.track', d.track);
      if (Array.isArray(d.watch)) LS.set('ahg.watch', d.watch);
      if ('goal' in d) { if (d.goal) LS.set('ahg.goal', d.goal); else LS.del('ahg.goal') }
      LS.set('ahg.prefsAt', j.at);
    },
    // Call after any change; saves to the server a moment later.
    touch() { LS.set('ahg.prefsAt', Date.now()); clearTimeout(timer); timer = setTimeout(() => S.push().catch(() => {}), 1200) },
    async push() {
      const k = S.key(); if (!k) return;
      const j = await post('/api/prefs', { key: k, data: S.local(), at: S.at() || Date.now() });
      if (j.stale) S.apply(j);
      return j;
    },
    // Fetch the saved settings. Returns true if this device's settings changed.
    async pull() {
      const k = S.key(); if (!k) return false;
      let j;
      try { j = await getJ('/api/prefs?key=' + encodeURIComponent(k)) }
      catch (e) { if (e.status === 404) { await S.push().catch(() => {}); return false } throw e }
      if (j.at > S.at()) { S.apply(j); return true }
      if (j.at < S.at()) await S.push().catch(() => {});
      return false;
    },
    // A 6-letter code another device can type to share this device's key.
    async makeCode() { const k = S.ensureKey(); if (!S.at()) LS.set('ahg.prefsAt', Date.now()); await S.push(); return (await post('/api/mygold', { key: k, pair: true })).code },
    // Accepts a 6-letter code or a pasted private link. Takes on the other device's settings.
    async useCode(raw) {
      raw = String(raw || '').trim();
      const m = raw.match(/#([A-Za-z0-9_-]{24,64})\s*$/);
      let k;
      if (m) k = m[1];
      else {
        const c = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (c.length !== 6) throw new Error('Type the 6-letter code from your other device.');
        k = (await getJ('/api/mygold?code=' + c)).key;
      }
      S.setKey(k); LS.set('ahg.prefsAt', 0);
      await S.pull();
      return k;
    },
  };
  return S;
})();
