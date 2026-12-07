'use strict';
// Start ohne Fenster (nur zum Testen): node cli.js [--data <ordner>] [--port <n>] [--log <pfad>] [--once]
const path = require('path');
const { createTracker } = require('./src/tracker');
const args = process.argv.slice(2);
const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const t = createTracker({ dataDir: val('--data') || path.join(__dirname, 'data'), publicDir: path.join(__dirname, 'public'), port: Number(val('--port')) || 3777, version: require('./package.json').version });
if (val('--log')) t.cfg.logPath = val('--log');
t.start().then((port) => {
  if (args.includes('--once')) { t.flush(); console.log(JSON.stringify(t.buildView(0).totals)); process.exit(0); }
  console.log('Rust Tracker läuft: http://localhost:' + port);
});
