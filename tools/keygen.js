'use strict';
// Einmalig: erzeugt das Schluesselpaar fuer signierte Updates.
// Der private Schluessel (keys/private.pem) bleibt auf diesem PC und darf nie
// weitergegeben oder ins Repo gelegt werden. Der oeffentliche wandert in die App.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '..');
const keyFile = path.join(root, 'keys', 'private.pem'), cfgFile = path.join(root, 'update-config.json');
const cfg = (() => { try { return JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { return {}; } })();
let priv;
if (fs.existsSync(keyFile)) { priv = crypto.createPrivateKey(fs.readFileSync(keyFile)); console.log('Vorhandenen Schlüssel verwendet.'); }
else {
  const kp = crypto.generateKeyPairSync('ed25519'); priv = kp.privateKey;
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log('Neuen Schlüssel erzeugt: keys/private.pem');
}
cfg.publicKey = crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' });
if (process.argv[2]) cfg.repo = process.argv[2];
fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
console.log('update-config.json aktualisiert (repo: ' + (cfg.repo || '-') + ').');
