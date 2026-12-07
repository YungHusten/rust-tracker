'use strict';
// Kern des Rust Trackers: liest die output_log.txt des Rust-Clients mit (nur
// lesend), haelt ueber Rust+ Team, Karte und Events aktuell und stellt alles
// als lokales Dashboard bereit. Kein Eingriff ins Spiel.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { StringDecoder } = require('string_decoder');
const teamLib = require('./team');
const { notify } = require('./notify');
const { findRustLog } = require('./steam');
const { createWatch } = require('./watch');

const TS_RE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\|0x[0-9a-fA-F]+\|(.*)$/;
const PLAYER_RE = /^player_(\d+)$/;
const MARKER_TYPES = ['enemy', 'home', 'loot', 'danger', 'note', 'death'];
const EVENT_TYPES = { 4: 'Chinook', CH47: 'Chinook', 5: 'Cargo', CargoShip: 'Cargo', 6: 'Crate', Crate: 'Crate', 8: 'Heli', PatrolHelicopter: 'Heli', 9: 'Händler', TravellingVendor: 'Händler' };
// Event-Timer: Schluessel je Rust+-Markertyp und Anzeigenamen
const EVENT_KEYS = { Chinook: 'chinook', Cargo: 'cargo', Heli: 'heli', 'Händler': 'vendor' };
const TIMER_LABELS = { cargo: 'Cargo', heli: 'Heli', chinook: 'Chinook', vendor: 'Händler', oil_small: 'Oil Rig (klein)', oil_large: 'Oil Rig (groß)' };
const OIL_RADIUS = 600;            // ein neuer Chinook so nah am Oil Rig = Rig wurde ausgeloest
const CRATE_MS = 15 * 60 * 1000;   // Standardzeit, bis die gesperrte Kiste aufgeht
const TEAM_TEXT = { online: 'ist online gekommen', offline: 'ist offline gegangen', death: 'ist gestorben', joined: 'ist dem Team beigetreten', left: 'hat das Team verlassen' };
const DEFAULT_NOTIFY = { toast: true, sound: false, speech: false, volume: 80, online: true, offline: false, death: true, watch: true };

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, obj) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, file); }

// opts: { dataDir, publicDir, port, version, hooks: { steamLogin, getAutostart, setAutostart, onRustStarted } }
function createTracker(opts) {
  const DATA = opts.dataDir;
  const hooks = opts.hooks || {};
  const F = { config: path.join(DATA, 'config.json'), state: path.join(DATA, 'state.json'), creds: path.join(DATA, 'rustplus.json'), mapJpg: path.join(DATA, 'map.jpg'), mapMeta: path.join(DATA, 'map.json') };
  fs.mkdirSync(DATA, { recursive: true });

  // ---------- Einstellungen und Zustand ----------
  const cfg = Object.assign({ logPath: null, pollMs: 1000, autoDeathMarkers: true, openWithRust: false, checkUpdates: true }, readJson(F.config, {}));
  // Geschaetzte Minuten bis ein Event wiederkommt (nur Anzeige, einstellbar)
  cfg.eventRespawn = Object.assign({ oil_small: 30, oil_large: 30, cargo: null, heli: null }, cfg.eventRespawn);
  const updater = opts.updater || null;
  cfg.notify = Object.assign({}, DEFAULT_NOTIFY, cfg.notify);
  const saveConfig = () => writeJson(F.config, cfg);
  if (!cfg.logPath) { cfg.logPath = findRustLog(); if (cfg.logPath) saveConfig(); }

  const state = Object.assign({ me: null, deaths: [], hits: [], identities: {}, notes: {}, teamEvents: [], markers: [], events: [] }, readJson(F.state, {}));
  let saveTimer = null;
  const saveNow = () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } try { writeJson(F.state, state); } catch (e) { console.error('Speichern fehlgeschlagen:', e.message); } };
  const save = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 500); };

  // Rust+-Zugangsdaten: { fcm_credentials, expo_push_token, authToken, persistentIds, servers: { id: {...} }, currentServer }
  let creds = Object.assign({ persistentIds: [], servers: {}, currentServer: null }, readJson(F.creds, {}));
  const saveCreds = () => writeJson(F.creds, creds);

  const status = { logExists: false, logSize: 0, lastGrowth: 0, sessionStart: null, server: null, lastCombatlog: null, error: null };
  const rp = { enabled: false, connected: false, error: null, serverName: null, authExp: null, team: [], lastUpdate: 0, playerId: null, map: null, events: [] };

  // ---------- Log-Auswertung ----------
  function handleRecord(rec) {
    const head = rec.head;
    if (status.sessionStart === null) status.sessionStart = rec.ts;
    let m;
    if ((m = /^SteamID: (\d{17}) \((.*)\)$/.exec(head))) { state.me = { steamId: m[1], name: m[2] }; save(); return; }
    if ((m = /^Connecting: (\S+)/.exec(head))) { status.server = m[1]; return; }
    if ((m = /^You died: killed by (.*)$/.exec(head))) { addDeath(rec.ts, m[1].trim()); return; }
    if (/^time\s+attacker\s+target\s/.test(head)) addCombatlog(rec.ts, head, rec.lines);
  }

  function addDeath(ts, cause) {
    if (state.deaths.some((d) => d.ts === ts)) return;
    const d = { ts, server: status.server || 'unbekannt' };
    const m = /^(.*) \((7656\d{13})\)$/.exec(cause);
    if (m) { d.type = 'player'; d.name = m[1]; d.steamId = m[2]; }
    else if (/^suicide$/i.test(cause)) { d.type = 'suicide'; d.name = 'Suizid'; }
    else { d.type = 'other'; d.name = cause; }
    state.deaths.push(d);
    state.deaths.sort((a, b) => a.ts - b.ts);
    // Live-Tod: eigene Position aus Rust+ als Kartenmarker merken
    if (cfg.autoDeathMarkers && d.type !== 'suicide' && Math.abs(Date.now() - ts) < 20000 && rp.map) {
      const me = rp.team.find((x) => x.steamId === rp.playerId);
      if (me && (me.x || me.y)) addMarker({ x: me.x, y: me.y, type: 'death', label: d.type === 'player' ? 'Getötet von ' + d.name : d.name, ts });
    }
    link(); save();
  }

  function addCombatlog(ts, header, lines) {
    status.lastCombatlog = ts;
    const cols = []; const re = /\S+/g; let m;
    while ((m = re.exec(header))) cols.push({ name: m[0], start: m.index });
    const server = status.server || 'unbekannt';
    let changed = false;
    for (const line of lines) {
      if (!/^\d+(?:\.\d+)?s\s/.test(line)) break;
      const row = {};
      cols.forEach((c, i) => { row[c.name] = line.slice(c.start, i + 1 < cols.length ? cols[i + 1].start : line.length).trim(); });
      const attacker = row.attacker, target = row.target;
      if (!((attacker === 'you' && PLAYER_RE.test(target)) || (target === 'you' && attacker !== 'you'))) continue;
      const hit = {
        ts: Math.round(ts - parseFloat(row.time) * 1000), server, attacker, target, weapon: row.weapon, ammo: row.ammo, area: row.area,
        distance: parseFloat(row.distance) || 0, oldHp: parseFloat(row.old_hp) || 0, newHp: parseFloat(row.new_hp) || 0, info: row.info || '',
      };
      const dup = state.hits.some((h) => Math.abs(h.ts - hit.ts) < 3000 && h.server === server && h.attacker === hit.attacker && h.target === hit.target &&
        h.weapon === hit.weapon && h.oldHp === hit.oldHp && h.newHp === hit.newHp && h.area === hit.area && h.info === hit.info);
      if (dup) continue;
      state.hits.push(hit); changed = true;
    }
    if (changed) { state.hits.sort((a, b) => a.ts - b.ts); link(); save(); }
  }

  // Verknuepft Tode mit der passenden "killed"-Zeile der Combatlog und lernt
  // dabei, welche player_<ID> zu welchem Namen gehoert.
  function link() {
    for (const d of state.deaths) {
      if (d.hit || d.type === 'suicide') continue;
      const h = state.hits.find((x) => x.target === 'you' && x.info === 'killed' && x.server === d.server && Math.abs(x.ts - d.ts) < 4000);
      if (!h) continue;
      d.hit = { attacker: h.attacker, weapon: h.weapon, ammo: h.ammo, area: h.area, distance: h.distance };
      const pm = PLAYER_RE.exec(h.attacker);
      if (pm && d.steamId) (state.identities[d.server] = state.identities[d.server] || {})[pm[1]] = { steamId: d.steamId, name: d.name };
    }
  }

  // ---------- Logdatei mitlesen ----------
  let offset = 0, leftover = '', decoder = new StringDecoder('utf8'), pending = null, headSig = null, firstPoll = true, pollTimer = null;
  function resetTail() { offset = 0; leftover = ''; decoder = new StringDecoder('utf8'); pending = null; headSig = null; status.sessionStart = null; status.server = null; status.lastCombatlog = null; }
  function flushPending() { if (pending) { const r = pending; pending = null; try { handleRecord(r); } catch (e) { console.error('Auswertung:', e.message); } } }
  function feed(text) {
    const lines = (leftover + text).split(/\r?\n/);
    leftover = lines.pop();
    for (const line of lines) {
      const m = TS_RE.exec(line);
      if (m) { flushPending(); pending = { ts: Date.parse(m[1]), head: m[2], lines: [] }; }
      else if (pending) pending.lines.push(line);
    }
  }
  function poll() {
    if (!cfg.logPath) { status.logExists = false; return; }
    let fd;
    const existed = status.logExists;
    try {
      const st = fs.statSync(cfg.logPath);
      status.logExists = true; status.logSize = st.size; status.error = null;
      fd = fs.openSync(cfg.logPath, 'r');
      const sigBuf = Buffer.alloc(48);
      const n = fs.readSync(fd, sigBuf, 0, 48, 0);
      const sig = sigBuf.toString('latin1', 0, n);
      let newSession = false;
      if (st.size < offset || (headSig !== null && n === 48 && sig !== headSig)) { resetTail(); newSession = true; }
      if (!existed && !firstPoll) newSession = true;
      if (n === 48) headSig = sig;
      // Rust schreibt die Datei bei jedem Start neu: neue Sitzung = Rust wurde gestartet
      if (newSession && hooks.onRustStarted) { try { hooks.onRustStarted(); } catch { /* egal */ } }
      while (st.size > offset) {
        const buf = Buffer.alloc(Math.min(st.size - offset, 8 * 1024 * 1024));
        const got = fs.readSync(fd, buf, 0, buf.length, offset);
        if (got <= 0) break;
        offset += got; status.lastGrowth = Date.now();
        feed(decoder.write(buf.subarray(0, got)));
      }
      if (pending && Date.now() - status.lastGrowth > 1500) flushPending();
    } catch (e) {
      if (e.code === 'ENOENT') status.logExists = false; else status.error = e.message;
    } finally { firstPoll = false; if (fd !== undefined) try { fs.closeSync(fd); } catch { /* egal */ } }
  }
  function setLogPath(p) { cfg.logPath = p || null; saveConfig(); resetTail(); status.logExists = false; firstPoll = true; poll(); }

  // ---------- Beobachtungsliste ----------
  const watch = createWatch({
    state, cfg, save, saveNow, pollMs: opts.watchPollMs, fetch: opts.fetch,
    getServer: () => status.server, getServerName: () => rp.serverName,
    notify: (title, text) => notify(title, text, cfg.notify),
  });

  // ---------- Kartenmarker ----------
  function addMarker(m) {
    if (!rp.map) return null;
    const marker = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), mapKey: rp.map.key, x: m.x, y: m.y, type: m.type, label: (m.label || '').trim().slice(0, 60), ts: m.ts || Date.now() };
    state.markers.push(marker); saveNow(); return marker;
  }

  // ---------- Rust+ ----------
  const { RustPlusClient } = require('./rp-client');
  const reg = require('./rp-register');
  let conn = null;       // laufende Rust+-Verbindung
  let listener = null;   // FCM-Listener fuer Pairing-Nachrichten
  let loginBusy = false;

  function stopRustPlus() {
    if (conn) { conn.stopped = true; clearInterval(conn.teamTimer); clearInterval(conn.evTimer); clearTimeout(conn.retry); if (conn.client) conn.client.close(); conn = null; }
    Object.assign(rp, { enabled: false, connected: false, error: null, serverName: null, team: [], map: null, events: [], playerId: null });
  }
  function startRustPlus() {
    stopRustPlus();
    const srv = creds.servers[creds.currentServer];
    const info = creds.authToken ? reg.tokenInfo(creds.authToken) : null;
    rp.authExp = info ? info.exp : null;
    if (!srv) return;
    if (!creds.authToken && !(srv.ip && srv.port)) return;
    const c = conn = { stopped: false, client: null, teamTimer: null, evTimer: null, retry: null, prev: null, seenIds: null };
    Object.assign(rp, { enabled: true, serverName: srv.name, playerId: String(srv.playerId) });

    const applyTeam = (teamInfo) => {
      const next = teamLib.normalize(teamInfo);
      const events = teamLib.diffTeam(c.prev, next, Date.now());
      c.prev = next; rp.team = next; rp.lastUpdate = Date.now();
      for (const ev of events) {
        if (state.teamEvents.some((x) => x.steamId === ev.steamId && x.event === ev.event && Math.abs(x.ts - ev.ts) < 3000)) continue;
        state.teamEvents.push(ev);
        const wanted = cfg.notify[ev.event] !== undefined ? cfg.notify[ev.event] : true;
        if (ev.steamId !== rp.playerId && wanted) notify('Rust Team', ev.name + ' ' + TEAM_TEXT[ev.event], cfg.notify);
      }
      if (events.length) { if (state.teamEvents.length > 2000) state.teamEvents.splice(0, state.teamEvents.length - 2000); save(); }
    };
    const pollTeam = () => c.client.request({ getTeamInfo: {} }).then((r) => { if (c.stopped) return; rp.error = null; if (r.teamInfo) applyTeam(r.teamInfo); }).catch((e) => { if (!c.stopped) rp.error = e.message; });
    // Fuehrt Buch, wann Events auftauchen und verschwinden (nur solange die App laeuft).
    const trackEvents = (markers) => {
      if (!rp.map) return;                               // ohne Karte kein Bezug zum Wipe
      const now = Date.now(), mapKey = rp.map.key, first = c.seenIds === null;
      const open = (key) => state.events.find((e) => e.key === key && e.mapKey === mapKey && e.end === null);
      const present = new Set(markers.map((m) => EVENT_KEYS[EVENT_TYPES[m.type]]).filter(Boolean));
      let changed = false;
      for (const key of Object.values(EVENT_KEYS)) {
        const o = open(key);
        // approx: Beginn bzw. Ende lag vor dem Start der App und ist nur geschaetzt
        if (present.has(key) && !o) { state.events.push({ key, mapKey, start: now, end: null, approx: first }); changed = true; }
        if (!present.has(key) && o) { o.end = now; if (first) o.approxEnd = true; changed = true; }
      }
      // Oil Rig: ein neu auftauchender Chinook in der Naehe eines Rigs bringt die schweren Scientists
      const ids = new Set(markers.filter((m) => EVENT_TYPES[m.type] === 'Chinook').map((m) => String(m.id)));
      if (!first) for (const m of markers) {
        if (EVENT_TYPES[m.type] !== 'Chinook' || c.seenIds.has(String(m.id))) continue;
        for (const mon of rp.map.monuments) {
          const key = mon.token === 'oil_rig_small' ? 'oil_small' : mon.token === 'large_oil_rig' ? 'oil_large' : null;
          if (key && Math.hypot(m.x - mon.x, m.y - mon.y) <= OIL_RADIUS) { state.events.push({ key, mapKey, start: now, end: now }); changed = true; }
        }
      }
      c.seenIds = ids;
      if (changed) { if (state.events.length > 1000) state.events.splice(0, state.events.length - 1000); save(); }
    };
    const pollEvents = () => c.client.request({ getMapMarkers: {} }).then((r) => {
      if (c.stopped) return;
      const markers = ((r.mapMarkers && r.mapMarkers.markers) || []).filter((m) => EVENT_TYPES[m.type]);
      rp.events = markers.map((m) => ({ name: EVENT_TYPES[m.type], x: m.x, y: m.y }));
      trackEvents(markers);
    }).catch(() => { /* naechster Versuch */ });
    const loadMap = async () => {
      const info2 = (await c.client.request({ getInfo: {} })).info;
      if (c.stopped) return;
      const key = srv.id + ':' + info2.wipeTime;
      const cached = readJson(F.mapMeta, null);
      if (cached && cached.key === key && fs.existsSync(F.mapJpg)) { rp.map = cached; return; }
      const map = (await c.client.request({ getMap: {} }, 60000)).map;
      if (c.stopped) return;
      fs.writeFileSync(F.mapJpg, Buffer.from(map.jpgImage));
      const meta = { key, mapSize: info2.mapSize, wipeTime: info2.wipeTime, width: map.width, height: map.height, oceanMargin: map.oceanMargin, monuments: (map.monuments || []).map((m) => ({ token: m.token, x: m.x, y: m.y })) };
      writeJson(F.mapMeta, meta); rp.map = meta;
    };
    const connect = () => {
      if (c.stopped) return;
      const client = c.client = new RustPlusClient({ id: srv.id, ip: srv.ip, port: srv.port, playerId: srv.playerId, playerToken: srv.playerToken, authToken: creds.authToken });
      client.on('connected', () => {
        rp.connected = true; rp.error = null;
        pollTeam(); c.teamTimer = setInterval(pollTeam, 5000);
        c.seenIds = null;
        loadMap().then(pollEvents, pollEvents); c.evTimer = setInterval(pollEvents, opts.eventPollMs || 10000);
      });
      client.on('error', (e) => { rp.error = /\b40[13]\b/.test(e.message) ? 'Anmeldung abgelaufen oder abgelehnt – bitte in den Einstellungen neu anmelden' : e.message; });
      client.on('broadcast', (b) => { if (b.teamChanged && b.teamChanged.teamInfo) applyTeam(b.teamChanged.teamInfo); });
      client.on('disconnected', () => { rp.connected = false; clearInterval(c.teamTimer); clearInterval(c.evTimer); if (!c.stopped) c.retry = setTimeout(connect, 15000); });
      client.connect();
    };
    connect();
  }

  function onPairing(body, persistentId) {
    if (persistentId && !creds.persistentIds.includes(persistentId)) { creds.persistentIds.push(persistentId); if (creds.persistentIds.length > 200) creds.persistentIds.splice(0, creds.persistentIds.length - 200); }
    if (!body || body.type !== 'server' || !body.id || !/^-?\d+$/.test(String(body.playerToken)) || !/^\d{17}$/.test(String(body.playerId))) { saveCreds(); return; }
    const port = Number(body.port);
    creds.servers[body.id] = {
      id: String(body.id), name: String(body.name || 'Server').slice(0, 120), playerId: String(body.playerId), playerToken: String(body.playerToken),
      ip: body.ip && port > 0 && port < 65536 ? String(body.ip) : undefined, port: body.ip && port > 0 && port < 65536 ? port : undefined, pairedAt: Date.now(),
    };
    creds.currentServer = String(body.id);
    saveCreds(); startRustPlus();
  }
  function startListener() {
    if (listener) { try { listener.destroy(); } catch { /* egal */ } listener = null; }
    if (creds.fcm_credentials) listener = reg.listen(creds, creds.persistentIds, onPairing);
  }
  async function login() {
    if (!hooks.steamLogin) throw new Error('Anmeldung ist nur in der App möglich');
    if (loginBusy) throw new Error('Anmeldung läuft bereits');
    loginBusy = true;
    try {
      const authToken = await hooks.steamLogin();
      const info = reg.tokenInfo(authToken);
      if (!info) throw new Error('Unerwartete Antwort der Rust+-Anmeldung');
      // Anderer Steam-Account als bisher: alte Server-Pairings gehoeren nicht dazu
      const old = creds.authToken ? reg.tokenInfo(creds.authToken) : null;
      if (old && old.steamId !== info.steamId) { creds.servers = {}; creds.currentServer = null; }
      creds = Object.assign(creds, await reg.completeLogin(creds, authToken));
      saveCreds(); startListener(); startRustPlus();
    } finally { loginBusy = false; }
  }
  function logout() {
    stopRustPlus();
    if (listener) { try { listener.destroy(); } catch { /* egal */ } listener = null; }
    creds = { persistentIds: [], servers: {}, currentServer: null }; saveCreds(); rp.authExp = null;
  }

  // ---------- Auswertung fuers Dashboard ----------
  function buildView(since) {
    const deaths = state.deaths.filter((d) => d.ts >= since);
    const hits = state.hits.filter((h) => h.ts >= since);
    const opps = new Map();
    const keyFor = (server, entity) => { const id = (state.identities[server] || {})[entity]; return id ? 's:' + id.steamId : 'e:' + server + '#' + entity; };
    const opp = (key) => {
      let o = opps.get(key);
      if (!o) { o = { key, name: null, steamId: null, entities: [], server: null, killedMe: 0, myKills: 0, dmgDealt: 0, dmgTaken: 0, hitsDealt: 0, hitsTaken: 0, lastTs: 0, note: state.notes[key] || '' }; opps.set(key, o); }
      return o;
    };
    const display = (o) => o.name || o.note || ('player_' + o.entities[0]);

    for (const d of deaths) {
      if (d.type !== 'player') continue;
      const o = opp('s:' + d.steamId);
      o.name = d.name; o.steamId = d.steamId; o.server = d.server; o.killedMe++; o.lastTs = Math.max(o.lastTs, d.ts);
    }
    for (const h of hits) {
      const dealt = h.attacker === 'you';
      const pm = PLAYER_RE.exec(dealt ? h.target : h.attacker);
      if (!pm) continue;
      const key = keyFor(h.server, pm[1]);
      const o = opp(key);
      if (key.startsWith('s:')) { const id = state.identities[h.server][pm[1]]; o.name = o.name || id.name; o.steamId = id.steamId; }
      if (!o.entities.includes(pm[1])) o.entities.push(pm[1]);
      o.server = h.server; o.lastTs = Math.max(o.lastTs, h.ts);
      const dmg = h.info === 'killed' ? h.oldHp : Math.max(0, h.oldHp - h.newHp);
      if (dealt) { o.dmgDealt += dmg; o.hitsDealt++; if (h.info === 'killed') o.myKills++; }
      else { o.dmgTaken += dmg; o.hitsTaken++; }
    }

    const feedItems = [];
    for (const d of deaths) {
      const item = { kind: 'death', ts: d.ts, type: d.type, name: d.name, steamId: d.steamId || null, hit: d.hit || null, assists: [] };
      if (d.type !== 'suicide') {
        const killerEnt = d.hit ? d.hit.attacker : null;
        const seen = new Set();
        for (const h of hits) {
          if (h.target !== 'you' || h.server !== d.server || h.ts > d.ts + 4000 || h.ts < d.ts - 30000) continue;
          if (h.attacker === killerEnt || seen.has(h.attacker)) continue;
          seen.add(h.attacker);
          const pm = PLAYER_RE.exec(h.attacker);
          item.assists.push(pm ? display(opps.get(keyFor(h.server, pm[1]))) : h.attacker);
        }
      }
      feedItems.push(item);
    }
    for (const h of hits) {
      if (h.attacker !== 'you' || h.info !== 'killed') continue;
      const pm = PLAYER_RE.exec(h.target);
      const o = opps.get(keyFor(h.server, pm[1]));
      feedItems.push({ kind: 'kill', ts: h.ts, name: display(o), known: !!o.name, steamId: o.steamId, hit: { weapon: h.weapon, ammo: h.ammo, area: h.area, distance: h.distance } });
    }
    for (const t of state.teamEvents) if (t.ts >= since) feedItems.push(t);
    for (const t of watch.events()) if (t.ts >= since) feedItems.push(t);
    const mapKey = rp.map ? rp.map.key : null;
    for (const e of state.events) if (e.mapKey === mapKey && e.start >= since && !e.approx) feedItems.push({ kind: 'event', ts: e.start, key: e.key, name: TIMER_LABELS[e.key] });
    feedItems.sort((a, b) => b.ts - a.ts);

    const pvpDeaths = deaths.filter((d) => d.type === 'player').length;
    const kills = feedItems.filter((f) => f.kind === 'kill').length;
    const players = [...opps.values()].sort((a, b) => b.lastTs - a.lastTs).map((o) => Object.assign({}, o, { dmgDealt: Math.round(o.dmgDealt), dmgTaken: Math.round(o.dmgTaken) }));
    return {
      now: Date.now(), me: state.me,
      status: Object.assign({ logPath: cfg.logPath }, status),
      totals: { pvpDeaths, otherDeaths: deaths.length - pvpDeaths, kills, knownPlayers: players.filter((p) => p.name).length, players: players.length },
      feed: feedItems.slice(0, 200), players, rustplus: rp,
      markers: rp.map ? state.markers.filter((m) => m.mapKey === rp.map.key) : [],
      timers: timersView(),
      watch: watch.view(),
      update: updater ? (({ current, latest, available, kind, notes, installing }) => ({ current, latest, available, kind, notes, installing }))(updater.status()) : null,
      setup: { needsLog: !status.logExists, needsLogin: !creds.authToken, needsPairing: !!creds.authToken && !creds.currentServer },
    };
  }
  function timersView() {
    if (!rp.map) return [];
    const has = (token) => rp.map.monuments.some((m) => m.token === token);
    const keys = ['cargo', 'heli', 'chinook', 'vendor']; if (has('oil_rig_small')) keys.push('oil_small'); if (has('large_oil_rig')) keys.push('oil_large');
    return keys.map((key) => {
      const list = state.events.filter((e) => e.key === key && e.mapKey === rp.map.key);
      const last = list[list.length - 1] || null;
      const oil = key.startsWith('oil_');
      const t = { key, label: TIMER_LABELS[key], oil, active: !!last && last.end === null, start: last ? last.start : null, end: last ? last.end : null, approx: !!(last && last.approx), approxEnd: !!(last && last.approxEnd), count: list.length, respawnMin: cfg.eventRespawn[key] || null };
      if (oil && last) t.crateOpenAt = last.start + CRATE_MS;
      return t;
    });
  }
  function settingsView() {
    const info = creds.authToken ? reg.tokenInfo(creds.authToken) : null;
    const srv = creds.servers[creds.currentServer];
    return {
      version: opts.version || '', inApp: !!hooks.steamLogin,
      logPath: cfg.logPath, logExists: status.logExists,
      notify: cfg.notify, autoDeathMarkers: cfg.autoDeathMarkers, openWithRust: cfg.openWithRust, checkUpdates: cfg.checkUpdates, eventRespawn: cfg.eventRespawn,
      hasSteamKey: !!cfg.steamKey, hasBmToken: !!cfg.bmToken, watchSources: watch.view().sources,
      update: updater ? updater.status() : null,
      autostart: hooks.getAutostart ? !!hooks.getAutostart() : null,
      rustplus: { loggedIn: !!creds.authToken, steamId: info ? info.steamId : null, authExp: info ? info.exp : null, loginBusy, server: srv ? { name: srv.name, pairedAt: srv.pairedAt } : null, connected: rp.connected, error: rp.error },
    };
  }

  // ---------- Webserver ----------
  const send = (res, code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  const sendJson = (res, obj, code) => send(res, code || 200, 'application/json; charset=utf-8', JSON.stringify(obj));
  const readBody = (req, res, cb) => {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, 'text/plain', 'JSON erwartet');
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 8192) req.destroy(); });
    req.on('end', () => { let b; try { b = JSON.parse(body || '{}'); } catch { return send(res, 400, 'text/plain', 'Ungültige Anfrage'); } Promise.resolve().then(() => cb(b)).catch((e) => sendJson(res, { error: e.message || 'Fehler' }, 400)); });
  };
  const server = http.createServer((req, res) => {
    // Nur lokale Aufrufe: schuetzt vor fremden Webseiten, die per DNS-Trick auf den Port zeigen
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return send(res, 403, 'text/plain', 'Nur lokal');
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    if (req.method === 'GET') {
      if (p === '/') return fs.readFile(path.join(opts.publicDir, 'index.html'), (e, b) => e ? send(res, 500, 'text/plain', 'index.html fehlt') : send(res, 200, 'text/html; charset=utf-8', b));
      if (p === '/api/state') { const q = url.searchParams.get('since'); return sendJson(res, buildView(q === 'session' ? (status.sessionStart || 0) : (Number(q) || 0))); }
      if (p === '/api/settings') return sendJson(res, settingsView());
      if (p === '/api/map.jpg') return fs.readFile(F.mapJpg, (e, b) => e ? send(res, 404, 'text/plain', 'Keine Karte') : send(res, 200, 'image/jpeg', b));
      return send(res, 404, 'text/plain', 'Nicht gefunden');
    }
    if (req.method !== 'POST') return send(res, 405, 'text/plain', 'Nicht erlaubt');
    if (p === '/api/note') return readBody(req, res, (b) => {
      if (typeof b.key !== 'string' || typeof b.note !== 'string') throw new Error('ungültig');
      const t = b.note.trim().slice(0, 80);
      if (t) state.notes[b.key] = t; else delete state.notes[b.key];
      saveNow(); sendJson(res, { ok: true });
    });
    if (p === '/api/marker') return readBody(req, res, (b) => {
      if (b.action === 'delete') { state.markers = state.markers.filter((m) => m.id !== b.id); saveNow(); return sendJson(res, { ok: true }); }
      if (b.action === 'update') {
        const m = state.markers.find((x) => x.id === b.id); if (!m) throw new Error('unbekannt');
        if (typeof b.label === 'string') m.label = b.label.trim().slice(0, 60);
        if (MARKER_TYPES.includes(b.type)) m.type = b.type;
        if (Number.isFinite(b.x) && Number.isFinite(b.y) && rp.map) { const lim2 = rp.map.mapSize + 1000; if (b.x < -1000 || b.y < -1000 || b.x > lim2 || b.y > lim2) throw new Error('außerhalb der Karte'); m.x = b.x; m.y = b.y; }
        saveNow(); return sendJson(res, m);
      }
      if (!rp.map || !MARKER_TYPES.includes(b.type) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) throw new Error('ungültig');
      const lim = rp.map.mapSize + 1000;
      if (b.x < -1000 || b.y < -1000 || b.x > lim || b.y > lim) throw new Error('außerhalb der Karte');
      sendJson(res, addMarker({ x: b.x, y: b.y, type: b.type, label: typeof b.label === 'string' ? b.label : '' }));
    });
    if (p === '/api/settings') return readBody(req, res, (b) => {
      if (typeof b.logPath === 'string') { const lp = b.logPath.trim().replace(/^"|"$/g, ''); if (lp && !/output_log\.txt$/i.test(lp)) throw new Error('Bitte den Pfad zur output_log.txt angeben'); setLogPath(lp); }
      if (b.detectLog) { const found = findRustLog(); if (!found) throw new Error('Rust wurde in keiner Steam-Bibliothek gefunden'); setLogPath(found); }
      if (b.notify && typeof b.notify === 'object') { for (const k of ['toast', 'sound', 'speech', 'online', 'offline', 'death', 'watch']) if (typeof b.notify[k] === 'boolean') cfg.notify[k] = b.notify[k]; if (Number.isFinite(b.notify.volume)) cfg.notify.volume = Math.max(0, Math.min(100, b.notify.volume)); }
      if (typeof b.autoDeathMarkers === 'boolean') cfg.autoDeathMarkers = b.autoDeathMarkers;
      if (b.eventRespawn && typeof b.eventRespawn === 'object') for (const k of ['oil_small', 'oil_large', 'cargo', 'heli']) if (k in b.eventRespawn) { const n = Number(b.eventRespawn[k]); cfg.eventRespawn[k] = Number.isFinite(n) && n > 0 && n <= 1440 ? Math.round(n) : null; }
      // Zugangsschluessel werden nur gespeichert, nie wieder ausgegeben
      let keysChanged = false;
      if (typeof b.steamKey === 'string') { const k = b.steamKey.trim(); if (k && !/^[0-9A-Fa-f]{32}$/.test(k)) throw new Error('Der Steam-API-Schlüssel hat 32 Zeichen (0-9, A-F)'); cfg.steamKey = k || null; keysChanged = true; }
      if (typeof b.bmToken === 'string') { const k = b.bmToken.trim(); if (k.length > 2000 || /\s/.test(k)) throw new Error('Ungültiges BattleMetrics-Token'); cfg.bmToken = k || null; keysChanged = true; }
      if (keysChanged) setTimeout(() => watch.refresh().catch(() => {}), 50);
      if (typeof b.checkUpdates === 'boolean') { cfg.checkUpdates = b.checkUpdates; if (updater) updater.schedule(b.checkUpdates); }
      if (typeof b.openWithRust === 'boolean') { cfg.openWithRust = b.openWithRust; if (hooks.setAutostart) hooks.setAutostart(b.openWithRust); }
      saveConfig(); sendJson(res, settingsView());
    });
    if (p === '/api/notify-test') return readBody(req, res, () => { notify('Rust Team', 'Test: So klingt eine Team-Meldung', cfg.notify); sendJson(res, { ok: true }); });
    if (p === '/api/watch') return readBody(req, res, async (b) => { const r = await watch.action(b); sendJson(res, r); });
    if (p === '/api/update/check') return readBody(req, res, async () => { if (!updater) throw new Error('Updates gibt es nur in der App'); await updater.check(); sendJson(res, settingsView()); });
    if (p === '/api/update/install') return readBody(req, res, async () => { if (!updater) throw new Error('Updates gibt es nur in der App'); saveNow(); await updater.install(); sendJson(res, { ok: true, restarting: true }); });
    if (p === '/api/update/open') return readBody(req, res, () => { if (updater) updater.openPage(); sendJson(res, { ok: true }); });
    if (p === '/api/rustplus/login') return readBody(req, res, async () => { await login(); sendJson(res, settingsView()); });
    if (p === '/api/rustplus/logout') return readBody(req, res, () => { logout(); sendJson(res, settingsView()); });
    send(res, 404, 'text/plain', 'Nicht gefunden');
  });

  return {
    cfg, state, status, rp,
    // Startet Logleser, Rust+ und den Webserver. Liefert den tatsaechlichen Port.
    start() {
      link(); poll();
      pollTimer = setInterval(poll, cfg.pollMs);
      startListener(); startRustPlus();
      if (updater) updater.schedule(cfg.checkUpdates);
      watch.start();
      return new Promise((resolve, reject) => {
        const tryListen = (port, fallback) => {
          server.once('error', (e) => { if (e.code === 'EADDRINUSE' && fallback) tryListen(0, false); else reject(e); });
          server.listen(port, '127.0.0.1', () => resolve(server.address().port));
        };
        tryListen(opts.port || 3777, true);
      });
    },
    stop() { watch.stop(); if (updater) updater.stop(); clearInterval(pollTimer); flushPending(); saveNow(); stopRustPlus(); if (listener) { try { listener.destroy(); } catch { /* egal */ } } server.close(); },
    flush() { flushPending(); },
    buildView, settingsView, watch,
  };
}
module.exports = { createTracker };
