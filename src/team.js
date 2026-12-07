'use strict';
// Vergleicht zwei Team-Staende aus Rust+ und liefert die Ereignisse dazwischen.
function normalize(teamInfo) {
  return ((teamInfo && teamInfo.members) || []).map((m) => ({
    steamId: String(m.steamId), name: m.name || '?', isOnline: !!m.isOnline, isAlive: !!m.isAlive,
    deathTime: Number(m.deathTime) || 0, spawnTime: Number(m.spawnTime) || 0,
    x: Number(m.x) || 0, y: Number(m.y) || 0,
  }));
}
function diffTeam(prev, next, now) {
  const events = [];
  if (!prev) return events;
  const old = new Map(prev.map((m) => [m.steamId, m]));
  const ev = (event, m, ts) => events.push({ kind: 'team', event, ts: ts || now, steamId: m.steamId, name: m.name });
  for (const m of next) {
    const o = old.get(m.steamId);
    if (!o) { ev('joined', m); continue; }
    old.delete(m.steamId);
    if (!o.isOnline && m.isOnline) ev('online', m);
    if (o.isOnline && !m.isOnline) ev('offline', m);
    if (m.deathTime > o.deathTime) ev('death', m, m.deathTime * 1000);
    else if (o.isAlive && !m.isAlive) ev('death', m);
  }
  for (const o of old.values()) ev('left', o);
  return events;
}
module.exports = { normalize, diffTeam };
