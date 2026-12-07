'use strict';
// Teil der fest eingebauten Huelle (nicht per Update austauschbar).
// Prueft Update-Pakete (Ed25519-Signatur) und entscheidet beim Start, ob der
// eingebaute App-Code oder ein nachgeladenes Update aus %APPDATA% laeuft.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const shellDir = __dirname;
const shellVersion = require('./package.json').version;
const config = (() => { try { return JSON.parse(fs.readFileSync(path.join(shellDir, 'update-config.json'), 'utf8')); } catch { return {}; } })();
// Nur diese Dateien darf ein Update enthalten - keine Pfade ausserhalb des Update-Ordners.
const ALLOWED = /^(app-main\.js|preload-login\.js|package\.json|LIESMICH\.txt|(src|public|assets)\/[A-Za-z0-9._-]+)$/;

const parseV = (v) => String(v || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
function cmpVersion(a, b) { const x = parseV(a), y = parseV(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1; } return 0; }
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Prueft Signatur und Inhalt eines Pakets. Wirft bei jedem Fehler.
function openBundle(gz, sig) {
  if (!config.publicKey) throw new Error('In dieser App ist kein Update-Schlüssel hinterlegt');
  const ok = crypto.verify(null, gz, crypto.createPublicKey(config.publicKey), sig);
  if (!ok) throw new Error('Signatur des Updates ist ungültig');
  const bundle = JSON.parse(zlib.gunzipSync(gz, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8'));
  if (!bundle || typeof bundle.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(bundle.version) || typeof bundle.files !== 'object') throw new Error('Update-Paket hat ein unbekanntes Format');
  for (const name of Object.keys(bundle.files)) if (!ALLOWED.test(name)) throw new Error('Update enthält eine unerlaubte Datei: ' + name);
  if (!bundle.files['app-main.js']) throw new Error('Update ist unvollständig');
  return bundle;
}
// Schreibt die Dateien eines geprueften Pakets (nur geaenderte) in den Zielordner.
function extract(bundle, dir) {
  for (const [name, b64] of Object.entries(bundle.files)) {
    const target = path.join(dir, ...name.split('/'));
    const data = Buffer.from(b64, 'base64');
    let same = false; try { same = fs.readFileSync(target).equals(data); } catch { /* fehlt */ }
    if (!same) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data); }
  }
}
const updatesDir = (userData) => path.join(userData, 'updates');

// Legt ein geprueftes Paket ab und merkt es als aktuelle Version vor.
function installBundle(userData, gz, sig) {
  const bundle = openBundle(gz, sig);
  if (cmpVersion(bundle.minShell || '0.0.0', shellVersion) > 0) throw new Error('Dieses Update braucht die neue Vollversion der App');
  const dir = path.join(updatesDir(userData), bundle.version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'bundle.gz'), gz); fs.writeFileSync(path.join(dir, 'bundle.sig'), sig);
  extract(bundle, path.join(dir, 'app'));
  fs.writeFileSync(path.join(updatesDir(userData), 'current.json'), JSON.stringify({ version: bundle.version, attempts: 0 }));
  return bundle.version;
}
// Beim Start: liefert { dir, version } des zu ladenden Updates oder null fuer den eingebauten Code.
function selectOverlay(userData) {
  const curFile = path.join(updatesDir(userData), 'current.json');
  const cur = readJson(curFile);
  if (!cur || !cur.version || cur.disabled) return null;
  try {
    if (cmpVersion(cur.version, shellVersion) <= 0) return null;          // Huelle ist schon neuer
    if ((cur.attempts || 0) >= 2) throw new Error('Update startete zweimal nicht');
    const dir = path.join(updatesDir(userData), cur.version);
    const bundle = openBundle(fs.readFileSync(path.join(dir, 'bundle.gz')), fs.readFileSync(path.join(dir, 'bundle.sig')));
    if (bundle.version !== cur.version || cmpVersion(bundle.minShell || '0.0.0', shellVersion) > 0) throw new Error('Update passt nicht zu dieser App');
    extract(bundle, path.join(dir, 'app'));                                 // stellt veraenderte Dateien wieder her
    fs.writeFileSync(curFile, JSON.stringify(Object.assign({}, cur, { attempts: (cur.attempts || 0) + 1 })));
    return { dir: path.join(dir, 'app'), version: cur.version };
  } catch (e) {
    try { fs.writeFileSync(curFile, JSON.stringify(Object.assign({}, cur, { disabled: true, error: e.message }))); } catch { /* egal */ }
    return null;
  }
}
// Vom App-Code aufgerufen, sobald der Start geklappt hat.
function markBootOk(userData) { const f = path.join(updatesDir(userData), 'current.json'); const cur = readJson(f); if (cur && cur.attempts) { cur.attempts = 0; try { fs.writeFileSync(f, JSON.stringify(cur)); } catch { /* egal */ } } }
function disableOverlay(userData, reason) { const f = path.join(updatesDir(userData), 'current.json'); const cur = readJson(f); if (cur) { cur.disabled = true; cur.error = reason; try { fs.writeFileSync(f, JSON.stringify(cur)); } catch { /* egal */ } } }

module.exports = { shellDir, shellVersion, config, cmpVersion, openBundle, installBundle, selectOverlay, markBootOk, disableOverlay };
