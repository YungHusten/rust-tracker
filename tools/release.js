'use strict';
// Baut das signierte Update-Paket der aktuellen Version (package.json):
//   release/<version>/update.json.gz + update.sig + notes.txt
// Aufruf: node tools/release.js "Was ist neu"
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const keyFile = path.join(root, 'keys', 'private.pem');
if (!fs.existsSync(keyFile)) { console.error('keys/private.pem fehlt - zuerst: node tools/keygen.js'); process.exit(1); }
const files = {};
const add = (rel) => { files[rel] = fs.readFileSync(path.join(root, ...rel.split('/'))).toString('base64'); };
for (const f of ['app-main.js', 'preload-login.js', 'package.json', 'LIESMICH.txt']) add(f);
for (const dir of ['src', 'public', 'assets']) for (const f of fs.readdirSync(path.join(root, dir)).sort()) add(dir + '/' + f);
// minShell: aelteste Programmversion (exe), auf der dieses Update laeuft. Nur erhoehen,
// wenn sich main.js, boot.js, die Bibliotheken oder Electron geaendert haben.
const bundle = { version: pkg.version, minShell: pkg.minShell || '1.1.0', created: new Date().toISOString(), files };
const gz = zlib.gzipSync(Buffer.from(JSON.stringify(bundle)), { level: 9 });
const sig = crypto.sign(null, gz, crypto.createPrivateKey(fs.readFileSync(keyFile)));
const out = path.join(root, 'release', pkg.version);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'update.json.gz'), gz);
fs.writeFileSync(path.join(out, 'update.sig'), sig);
fs.writeFileSync(path.join(out, 'notes.txt'), (process.argv[2] || 'Version ' + pkg.version) + '\n');
// Gegenprobe mit dem oeffentlichen Schluessel der App
const boot = require('../boot');
boot.openBundle(gz, sig);
console.log(`Update ${pkg.version} gebaut: ${Object.keys(files).length} Dateien, ${(gz.length / 1024).toFixed(0)} KB, Signatur geprüft -> release/${pkg.version}`);
