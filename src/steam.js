'use strict';
// Sucht die output_log.txt des Rust-Clients ueber die Steam-Bibliotheksordner.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function steamRoots() {
  const roots = new Set();
  if (process.platform === 'win32') {
    for (const key of ['HKCU\\Software\\Valve\\Steam', 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam']) {
      for (const val of ['SteamPath', 'InstallPath']) {
        try {
          const out = execFileSync('reg', ['query', key, '/v', val], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
          const m = /REG_SZ\s+(.+)/.exec(out); if (m) roots.add(path.normalize(m[1].trim()));
        } catch { /* Schluessel fehlt */ }
      }
    }
    roots.add('C:\\Program Files (x86)\\Steam');
  }
  return [...roots];
}
function libraries(root) {
  const libs = new Set([root]);
  try {
    const vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(path.normalize(m[1].replace(/\\\\/g, '\\')));
  } catch { /* keine Bibliotheksliste */ }
  return [...libs];
}
function findRustLog() {
  for (const root of steamRoots()) for (const lib of libraries(root)) {
    const dir = path.join(lib, 'steamapps', 'common', 'Rust');
    if (fs.existsSync(path.join(dir, 'RustClient.exe')) || fs.existsSync(path.join(dir, 'output_log.txt'))) return path.join(dir, 'output_log.txt');
  }
  return null;
}
module.exports = { findRustLog };
