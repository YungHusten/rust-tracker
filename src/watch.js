'use strict';
// Beobachtungsliste: verfolgt, ob ausgewaehlte Spieler gerade spielen.
// Quellen: BattleMetrics (Spielerliste des Servers, braucht ein kostenpflichtiges
// API-Token) und Steam (oeffentlicher Profilstatus, braucht einen kostenlosen API-Schluessel).
const RUST_APPID = '252490';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const PLAYING = (s) => s === 'server' || s === 'rust';

// deps: { state, cfg, save, saveNow, getServer: () => 'ip:port'|null, getServerName: () => string|null, notify(title, text), fetch? , pollMs? }
function createWatch(deps) {
  const { state, cfg } = deps;
  const doFetch = deps.fetch || fetch;
  state.watch = Object.assign({ groups: [], players: [] }, state.watch);
  state.watchEvents = state.watchEvents || [];
  state.bmServers = state.bmServers || {};
  const live = new Map();   // Spieler-ID -> { state, since, detail, src }
  const src = { steam: { error: null, last: 0 }, bm: { error: null, last: 0, server: null } };
  let timer = null, running = false;
  const groupAllOff = new Map();

  async function getJson(url, headers) {
    const res = await doFetch(url, { headers: Object.assign({ Accept: 'application/json', 'User-Agent': 'rust-tracker' }, headers) });
    if (res.status === 401 || res.status === 403) { let d = ''; try { const j = await res.json(); d = (j.errors && j.errors[0] && j.errors[0].detail) || ''; } catch { /* kein JSON */ } throw new Error(d || 'Zugang abgelehnt (HTTP ' + res.status + ')'); }
    if (res.status === 429) throw new Error('Zu viele Anfragen – später erneut');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  // ---- Steam ----
  async function pollSteam(players) {
    const ids = [...new Set(players.map((p) => p.steamId).filter(Boolean))];
    const out = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const j = await getJson(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(cfg.steamKey)}&steamids=${ids.slice(i, i + 100).join(',')}`);
      for (const s of (j.response && j.response.players) || []) out.set(String(s.steamid), s);
    }
    return out;
  }
  function steamState(s, serverAddr) {
    if (!s) return { state: 'unknown', detail: 'Steam-Profil nicht gefunden' };
    if (String(s.gameid || '') === RUST_APPID) {
      const sameIp = s.gameserverip && serverAddr && s.gameserverip.split(':')[0] === serverAddr.split(':')[0];
      return { state: 'rust', detail: sameIp ? 'spielt Rust auf diesem Server' : s.gameserverip ? 'spielt Rust auf einem anderen Server' : 'spielt Rust' };
    }
    if (s.communityvisibilitystate !== 3) return { state: 'unknown', detail: 'Steam-Profil ist privat' };
    if (s.gameextrainfo) return { state: 'steam', detail: 'in Steam: ' + String(s.gameextrainfo).slice(0, 40) };
    return s.personastate > 0 ? { state: 'steam', detail: 'in Steam online, nicht in Rust' } : { state: 'offline', detail: 'offline' };
  }
  async function resolveSteam(input) {
    const m = /(7656\d{13})/.exec(input); if (m) return m[1];
    const v = /steamcommunity\.com\/id\/([^/?#\s]+)/i.exec(input);
    if (v && cfg.steamKey) {
      const j = await getJson(`https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(cfg.steamKey)}&vanityurl=${encodeURIComponent(v[1])}`);
      if (j.response && j.response.success === 1) return String(j.response.steamid);
      throw new Error('Steam-Profil nicht gefunden');
    }
    if (v) throw new Error('Für Profil-Links mit Namen zuerst den Steam-API-Schlüssel eintragen');
    return null;
  }

  // ---- BattleMetrics ----
  const bmHeaders = () => ({ Authorization: 'Bearer ' + cfg.bmToken });
  async function bmServerId(addr) {
    if (state.bmServers[addr]) return state.bmServers[addr];
    const [ip, port] = addr.split(':');
    const tries = [addr, deps.getServerName && deps.getServerName()].filter(Boolean);
    for (const q of tries) {
      const j = await getJson('https://api.battlemetrics.com/servers?filter[game]=rust&page[size]=25&filter[search]=' + encodeURIComponent(q), bmHeaders());
      const hit = (j.data || []).find((s) => s.attributes && s.attributes.ip === ip && String(s.attributes.port) === port);
      if (hit) { state.bmServers[addr] = String(hit.id); deps.save(); return state.bmServers[addr]; }
    }
    throw new Error('Server bei BattleMetrics nicht gefunden');
  }
  async function pollBm(addr) {
    const id = await bmServerId(addr);
    const j = await getJson(`https://api.battlemetrics.com/servers/${id}?include=player`, bmHeaders());
    const list = (j.included || []).filter((x) => x.type === 'player');
    src.bm.server = (j.data && j.data.attributes && j.data.attributes.name) || null;
    return { ids: new Set(list.map((p) => String(p.id))), names: new Map(list.map((p) => [String((p.attributes && p.attributes.name) || '').toLowerCase(), String(p.id)])), count: list.length };
  }

  // ---- Auswertung ----
  async function poll() {
    if (running) return; running = true;
    try {
      const players = state.watch.players;
      const addr = deps.getServer();
      let steam = null, bm = null;
      if (players.length && cfg.steamKey && players.some((p) => p.steamId)) { try { steam = await pollSteam(players); src.steam.error = null; src.steam.last = Date.now(); } catch (e) { src.steam.error = e.message; } }
      if (players.length && cfg.bmToken && addr) { try { bm = await pollBm(addr); src.bm.error = null; src.bm.last = Date.now(); } catch (e) { src.bm.error = e.message; } }
      else if (cfg.bmToken && !addr) src.bm.error = 'Server noch unbekannt – erst nach dem Verbinden im Spiel';
      const now = Date.now(); let changed = false;
      for (const p of players) {
        let next = { state: 'unknown', detail: 'keine Datenquelle', src: null };
        if (steam && p.steamId) next = Object.assign(steamState(steam.get(p.steamId), addr), { src: 'steam' });
        if (bm) {
          let on = p.bmId && bm.ids.has(p.bmId);
          if (!on) { const hit = bm.names.get(p.name.toLowerCase()); if (hit) { on = true; if (p.bmId !== hit) { p.bmId = hit; changed = true; } } }
          // BattleMetrics kennt die echte Spielerliste dieses Servers und hat deshalb Vorrang
          if (on) next = { state: 'server', detail: 'auf dem Server', src: 'bm' };
          else if (next.state !== 'rust') next = { state: next.state === 'steam' ? 'steam' : 'offline', detail: next.state === 'steam' ? next.detail : 'nicht auf dem Server', src: 'bm' };
          else next.detail = 'spielt Rust, aber nicht auf diesem Server';
        }
        const prev = live.get(p.id);
        if (!prev || prev.state !== next.state) {
          // Wechsel nur melden, wenn wir den vorherigen Zustand wirklich kannten
          if (prev && prev.state !== 'unknown' && next.state !== 'unknown' && PLAYING(prev.state) !== PLAYING(next.state)) {
            const ev = { kind: 'watch', ts: now, event: PLAYING(next.state) ? 'on' : 'off', name: p.name, pid: p.id };
            state.watchEvents.push(ev); changed = true;
            if (cfg.notify.watch !== false) deps.notify('Rust Beobachtung', p.name + (ev.event === 'on' ? ' spielt wieder' : ' ist offline gegangen'));
          }
          live.set(p.id, Object.assign({ since: prev ? now : null }, next));   // Beginn nur bekannt, wenn wir den Wechsel gesehen haben
        } else { prev.detail = next.detail; prev.src = next.src; }
      }
      // Gruppen: melden, wenn ab jetzt niemand mehr spielt
      for (const g of state.watch.groups) {
        const ps = players.filter((p) => p.group === g.id); if (!ps.length) continue;
        const known = ps.every((p) => (live.get(p.id) || {}).state && live.get(p.id).state !== 'unknown');
        const allOff = known && ps.every((p) => !PLAYING(live.get(p.id).state));
        const was = groupAllOff.get(g.id);
        if (was === false && allOff) { state.watchEvents.push({ kind: 'watch', ts: now, event: 'groupOff', name: g.name }); changed = true; if (cfg.notify.watch !== false) deps.notify('Rust Beobachtung', 'Gruppe ' + g.name + ': alle offline'); }
        if (known) groupAllOff.set(g.id, allOff);
      }
      for (const id of [...live.keys()]) if (!players.some((p) => p.id === id)) live.delete(id);
      if (changed) { if (state.watchEvents.length > 3000) state.watchEvents.splice(0, state.watchEvents.length - 3000); deps.save(); }
    } finally { running = false; }
  }

  async function action(b) {
    const w = state.watch; const name = (v) => String(v || '').trim().slice(0, 40);
    if (b.action === 'addGroup') { const n = name(b.name); if (!n) throw new Error('Name fehlt'); if (w.groups.length >= 20) throw new Error('Zu viele Gruppen'); const g = { id: uid(), name: n }; w.groups.push(g); deps.saveNow(); return g; }
    if (b.action === 'renameGroup') { const g = w.groups.find((x) => x.id === b.id); const n = name(b.name); if (!g || !n) throw new Error('ungültig'); g.name = n; deps.saveNow(); return g; }
    if (b.action === 'removeGroup') { w.groups = w.groups.filter((x) => x.id !== b.id); w.players = w.players.filter((p) => p.group !== b.id); groupAllOff.delete(b.id); deps.saveNow(); return { ok: true }; }
    if (b.action === 'removePlayer') { w.players = w.players.filter((p) => p.id !== b.id); deps.saveNow(); return { ok: true }; }
    if (b.action === 'movePlayer') { const p = w.players.find((x) => x.id === b.id); if (!p || !w.groups.some((g) => g.id === b.group)) throw new Error('ungültig'); p.group = b.group; deps.saveNow(); return p; }
    if (b.action === 'addPlayer') {
      if (w.players.length >= 100) throw new Error('Zu viele beobachtete Spieler');
      let group = w.groups.find((g) => g.id === b.group) || w.groups[0];
      if (!group) { group = { id: uid(), name: 'Nachbarn' }; w.groups.push(group); }
      const input = String(b.input || b.name || '').trim();
      let steamId = /^7656\d{13}$/.test(String(b.steamId || '')) ? String(b.steamId) : await resolveSteam(input);
      let n = name(b.name) || (steamId && /steamcommunity|^7656\d{13}$/.test(input) ? '' : name(input));
      if (!n && steamId && cfg.steamKey) { try { const s = (await pollSteam([{ steamId }])).get(steamId); if (s) n = name(s.personaname); } catch { /* Name bleibt leer */ } }
      if (!n) n = steamId ? 'Steam ' + steamId.slice(-6) : ''; if (!n) throw new Error('Name oder Steam-Profil angeben');
      const dup = w.players.find((p) => p.group === group.id && ((steamId && p.steamId === steamId) || p.name.toLowerCase() === n.toLowerCase()));
      if (dup) { if (steamId && !dup.steamId) { dup.steamId = steamId; deps.saveNow(); } return dup; }
      const p = { id: uid(), name: n, steamId: steamId || null, bmId: null, group: group.id, addedAt: Date.now() };
      w.players.push(p); deps.saveNow(); setTimeout(() => poll().catch(() => {}), 50); return p;
    }
    throw new Error('unbekannte Aktion');
  }

  function view() {
    const w = state.watch;
    return {
      groups: w.groups.map((g) => {
        const ps = w.players.filter((p) => p.group === g.id).map((p) => Object.assign({ id: p.id, name: p.name, steamId: p.steamId }, live.get(p.id) || { state: 'unknown', detail: 'wird geprüft …', since: null }));
        return { id: g.id, name: g.name, players: ps, playing: ps.filter((p) => PLAYING(p.state)).length, unknown: ps.filter((p) => p.state === 'unknown').length };
      }),
      sources: { steam: { enabled: !!cfg.steamKey, error: src.steam.error, last: src.steam.last }, bm: { enabled: !!cfg.bmToken, error: src.bm.error, last: src.bm.last, server: src.bm.server } },
    };
  }
  return {
    start() { timer = setInterval(() => poll().catch(() => {}), deps.pollMs || 60000); setTimeout(() => poll().catch(() => {}), 3000); },
    stop() { clearInterval(timer); },
    refresh() { return poll(); },
    action, view, events: () => state.watchEvents,
  };
}
module.exports = { createWatch };
