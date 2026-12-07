'use strict';
// Veroeffentlicht die aktuelle Version (package.json) auf GitHub:
//   node tools/publish.js "Was ist neu"            -> nur Update-Paket (kleine Aenderung am App-Code)
//   node tools/publish.js "Was ist neu" --full     -> zusaetzlich neue exe bauen und als Zip anhaengen
// Voraussetzung: GitHub CLI (gh) installiert und angemeldet (gh auth login).
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'update-config.json'), 'utf8'));
const args = process.argv.slice(2); const full = args.includes('--full');
// Text der Aenderungen: als Argument oder mit --notes-file=<datei> (fuer mehrere Zeilen)
const nf = args.find((a) => a.startsWith('--notes-file='));
const notes = (nf ? fs.readFileSync(path.resolve(root, nf.slice(13)), 'utf8').trim() : args.find((a) => !a.startsWith('--'))) || 'Version ' + pkg.version;
// gh liegt nach frischer Installation evtl. noch nicht im PATH der laufenden Konsole
const GH_DEFAULT = 'C:\\Program Files\\GitHub CLI\\gh.exe';
const GH = fs.existsSync(GH_DEFAULT) ? GH_DEFAULT : 'gh';
const run = (cmd, a, o) => execFileSync(cmd, a, Object.assign({ cwd: root, stdio: 'inherit', shell: process.platform === 'win32' && /\.cmd$/.test(cmd) }, o));
const out = (cmd, a) => { try { return execFileSync(cmd, a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
if (!cfg.repo || !cfg.publicKey) { console.error('update-config.json unvollständig - zuerst: node tools/keygen.js <besitzer>/<repo>'); process.exit(1); }
if (out(GH, ['auth', 'status']) === null) { console.error('GitHub CLI ist nicht angemeldet - zuerst: gh auth login'); process.exit(1); }
const tag = 'v' + pkg.version;
if (out(GH, ['release', 'view', tag, '--repo', cfg.repo]) !== null) { console.error(`Version ${pkg.version} ist schon veröffentlicht - zuerst die Version in package.json erhöhen.`); process.exit(1); }

// 1. Quellcode sichern
if (!fs.existsSync(path.join(root, '.git'))) run('git', ['init', '-b', 'main']);
if (!out('git', ['config', 'user.name'])) { const owner = cfg.repo.split('/')[0]; run('git', ['config', 'user.name', owner]); run('git', ['config', 'user.email', owner + '@users.noreply.github.com']); }
if (out(GH, ['repo', 'view', cfg.repo]) === null) run(GH, ['repo', 'create', cfg.repo, '--public', '--description', 'Rust Tracker: Killfeed, Gegnerliste, Team-Status und Karte']);
if (!out('git', ['remote', 'get-url', 'origin'])) run('git', ['remote', 'add', 'origin', `https://github.com/${cfg.repo}.git`]);
run('git', ['add', '-A']);
if (out('git', ['status', '--porcelain'])) run('git', ['commit', '-m', `Version ${pkg.version}: ${notes.split('\n')[0]}`]);
run(GH, ['auth', 'setup-git']);
run('git', ['push', '-u', 'origin', 'HEAD:main']);

// 2. Update-Paket (und bei --full die exe) bauen
run('node', ['tools/release.js', notes]);
const rel = path.join('release', pkg.version);
const assets = [path.join(rel, 'update.json.gz'), path.join(rel, 'update.sig')];
if (full) {
  const dir = 'Rust Tracker-win32-x64', zip = `Rust-Tracker-${pkg.version}.zip`;
  // Eine schon gebaute Zip dieser Version wird wiederverwendet (--rebuild erzwingt den Neubau;
  // dafuer muss die laufende App aus dist beendet sein, sonst ist die exe gesperrt).
  if (!fs.existsSync(path.join(root, 'dist', zip)) || args.includes('--rebuild')) {
    run('npm.cmd', ['run', 'package']);
    fs.copyFileSync(path.join(root, 'LIESMICH.txt'), path.join(root, 'dist', dir, 'LIESMICH.txt'));
    if (fs.existsSync(path.join(root, 'dist', zip))) fs.unlinkSync(path.join(root, 'dist', zip));
    run('tar', ['-a', '-c', '-f', zip, dir], { cwd: path.join(root, 'dist') });
  }
  assets.push(path.join('dist', zip));
}
// Ohne neue Zip: fuer Neuinstallationen auf die letzte Vollversion verweisen
if (!full) {
  try {
    const rels = JSON.parse(out(GH, ['api', `repos/${cfg.repo}/releases?per_page=30`]) || '[]');
    const withZip = rels.find((r) => (r.assets || []).some((x) => /\.zip$/.test(x.name)));
    if (withZip) fs.appendFileSync(path.join(root, rel, 'notes.txt'), `\nNeuinstallation: die Zip von ${withZip.html_url} laden; die App bietet dieses Update danach selbst an.\n`);
  } catch { /* Hinweis ist optional */ }
}
// 3. Release anlegen - ab jetzt finden die Apps das Update
run(GH, ['release', 'create', tag, ...assets, '--repo', cfg.repo, '--title', 'Rust Tracker ' + pkg.version, '--notes-file', path.join(rel, 'notes.txt')]);
console.log(`\nFertig: https://github.com/${cfg.repo}/releases/tag/${tag}`);
