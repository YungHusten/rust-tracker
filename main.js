'use strict';
// Start der App (fest eingebaute Huelle). Laedt den eingebauten App-Code oder,
// falls vorhanden und geprueft, ein nachgeladenes Update.
const { app } = require('electron');
const path = require('path');
const boot = require('./boot');

if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  const userData = app.getPath('userData');
  // Nachgeladener Code liegt ausserhalb des Programmordners und soll die mitgelieferten Bibliotheken finden
  process.env.NODE_PATH = path.join(__dirname, 'node_modules') + (process.env.NODE_PATH ? path.delimiter + process.env.NODE_PATH : '');
  require('module').Module._initPaths();
  const builtin = { appDir: __dirname, version: boot.shellVersion };
  const overlay = boot.selectOverlay(userData);
  const ctx = (o) => ({ appDir: o.dir || o.appDir, version: o.version, shellVersion: boot.shellVersion, userData, boot, isUpdate: !!o.dir, markBootOk: () => boot.markBootOk(userData) });
  let started = false;
  if (overlay) {
    try { require(path.join(overlay.dir, 'app-main.js')).run(ctx(overlay)); started = true; }
    catch (e) { console.error('Update konnte nicht gestartet werden, nutze eingebaute Version:', e); boot.disableOverlay(userData, String(e && e.message || e)); }
  }
  if (!started) require('./app-main.js').run(ctx(builtin));
}
