'use strict';
// Minimaler Rust+-Client. Seit der Rust+-Umstellung (Nov 2026) laeuft die
// Verbindung ueber das Facepunch-Relay: wss://companion-rust.facepunch.com/socket/<server id>,
// Anmeldung per Rust+-AuthToken als WebSocket-Subprotokoll. Liefert ein Pairing
// noch ip/port, wird direkt verbunden. Nachrichtenformat: rustplus.proto aus rustplus.js.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const libDir = path.dirname(require.resolve('@liamcottle/rustplus.js'));
const req = (m) => require(require.resolve(m, { paths: [libDir] }));
const WebSocket = req('ws');
const protobuf = req('protobufjs');
// Die Proto-Datei der Bibliothek ist aelter als der Server: fehlende Pflichtfelder
// wuerden das Dekodieren abbrechen, deshalb alle Felder als optional lesen.
const protoSrc = fs.readFileSync(path.join(libDir, 'rustplus.proto'), 'utf8').replace(/\brequired\b/g, 'optional');
const root = protobuf.parse(protoSrc, { keepCase: false }).root;
const AppRequest = root.lookupType('rustplus.AppRequest');
const AppMessage = root.lookupType('rustplus.AppMessage');
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class RustPlusClient extends EventEmitter {
  // o: { id, ip?, port?, playerId, playerToken, authToken }
  constructor(o) { super(); this.o = o; this.seq = 0; this.cbs = new Map(); this.ws = null; }
  connect() {
    const direct = this.o.ip && this.o.port;
    const ws = this.ws = direct
      ? new WebSocket(`ws://${this.o.ip}:${this.o.port}`, { handshakeTimeout: 10000 })
      : new WebSocket(`wss://companion-rust.facepunch.com/socket/${this.o.id}?v=${Date.now()}`, ['rustplus.auth.v1', b64url(this.o.authToken || '')], { origin: 'https://app.playrust.com', handshakeTimeout: 10000 });
    ws.on('open', () => this.emit('connected'));
    ws.on('error', (e) => this.emit('error', e));
    ws.on('close', (code) => { for (const cb of this.cbs.values()) { clearTimeout(cb.timer); cb.reject(new Error('Verbindung getrennt')); } this.cbs.clear(); this.emit('disconnected', code); });
    ws.on('message', (data) => {
      let msg; try { msg = AppMessage.toObject(AppMessage.decode(data), { longs: String, enums: String, defaults: false }); } catch (e) { return this.emit('error', e); }
      if (msg.response && this.cbs.has(msg.response.seq)) { const cb = this.cbs.get(msg.response.seq); this.cbs.delete(msg.response.seq); clearTimeout(cb.timer); return msg.response.error ? cb.reject(new Error(msg.response.error.error)) : cb.resolve(msg.response); }
      if (msg.broadcast) this.emit('broadcast', msg.broadcast);
    });
  }
  request(data, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return reject(new Error('Nicht verbunden'));
      const seq = ++this.seq;
      const timer = setTimeout(() => { this.cbs.delete(seq); reject(new Error('Zeitüberschreitung')); }, timeoutMs);
      this.cbs.set(seq, { resolve, reject, timer });
      const msg = AppRequest.fromObject(Object.assign({ seq, playerId: this.o.playerId, playerToken: this.o.playerToken }, data));
      this.ws.send(AppRequest.encode(msg).finish());
    });
  }
  close() { this.removeAllListeners(); try { this.ws && this.ws.terminate(); } catch { /* egal */ } }
}
module.exports = { RustPlusClient };
