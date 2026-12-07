'use strict';
// Sucht auf GitHub nach neuen Versionen, laedt das signierte Update-Paket und
// spielt es nach Rueckfrage ein. Die Pruefung der Signatur macht die Huelle (boot.js).
// opts: { boot, userData, version, openExternal, relaunch }
function createUpdater(opts) {
  const { boot } = opts;
  const repo = boot.config.repo || '';
  // Nur fuer Tests: andere Adresse statt GitHub. Pakete muessen trotzdem gueltig signiert sein.
  const api = process.env.RT_UPDATE_API || (repo ? `https://api.github.com/repos/${repo}/releases/latest` : '');
  const st = { current: opts.version, shell: boot.shellVersion, configured: !!api, checking: false, lastCheck: 0, latest: null, available: false, kind: null, notes: '', pageUrl: null, error: null, installing: false };
  let pending = null;   // { gz, sig } des geprueften Pakets

  async function get(url, binary) {
    const res = await fetch(url, { headers: { 'User-Agent': 'rust-tracker-updater', Accept: binary ? 'application/octet-stream' : 'application/vnd.github+json' }, redirect: 'follow' });
    if (res.status === 404) throw new Error('Noch keine Version veröffentlicht');
    if (!res.ok) throw new Error('Update-Server antwortet mit HTTP ' + res.status);
    return binary ? Buffer.from(await res.arrayBuffer()) : res.json();
  }
  async function check() {
    if (!api) { st.error = 'Keine Update-Quelle eingerichtet'; return st; }
    if (st.checking) return st;
    st.checking = true; st.error = null;
    try {
      const rel = await get(api);
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('Unbekanntes Versionsformat');
      st.latest = latest; st.lastCheck = Date.now(); st.notes = String(rel.body || '').slice(0, 2000); st.pageUrl = /^https:\/\/github\.com\//.test(rel.html_url || '') ? rel.html_url : null;
      if (boot.cmpVersion(latest, st.current) <= 0) { st.available = false; st.kind = null; pending = null; return st; }
      const asset = (name) => (rel.assets || []).find((a) => a.name === name);
      const a1 = asset('update.json.gz'), a2 = asset('update.sig');
      if (!a1 || !a2) { st.available = true; st.kind = 'full'; pending = null; return st; }
      const [gz, sig] = await Promise.all([get(a1.browser_download_url, true), get(a2.browser_download_url, true)]);
      const bundle = boot.openBundle(gz, sig);            // wirft bei falscher Signatur
      if (bundle.version !== latest) throw new Error('Paket passt nicht zur veröffentlichten Version');
      st.available = true;
      if (boot.cmpVersion(bundle.minShell || '0.0.0', boot.shellVersion) > 0) { st.kind = 'full'; pending = null; }
      else { st.kind = 'update'; pending = { gz, sig }; }
    } catch (e) { st.error = e.message; }
    finally { st.checking = false; }
    return st;
  }
  async function install() {
    if (st.installing) throw new Error('Installation läuft bereits');
    if (!pending) await check();
    if (!pending) throw new Error(st.error || (st.kind === 'full' ? 'Dieses Update gibt es nur als neue Vollversion' : 'Kein Update verfügbar'));
    st.installing = true;
    try { boot.installBundle(opts.userData, pending.gz, pending.sig); }
    catch (e) { st.installing = false; throw e; }
    setTimeout(() => opts.relaunch(), 800);                 // Antwort an die Oberflaeche noch ausliefern
    return st;
  }
  function openPage() { if (st.pageUrl) opts.openExternal(st.pageUrl); }
  let timer = null;
  function schedule(enabled) { clearInterval(timer); timer = null; if (enabled && api) { setTimeout(() => check(), 15000); timer = setInterval(() => check(), 6 * 3600 * 1000); } }
  return { status: () => st, check, install, openPage, schedule, stop: () => clearInterval(timer) };
}
module.exports = { createUpdater };
