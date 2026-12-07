'use strict';
// Nur zum Testen des Updaters ohne GitHub: liefert release/<version> wie die GitHub-API aus.
//   node tools/mock-release-server.js 1.1.1      danach App mit RT_UPDATE_API=http://127.0.0.1:3995/latest starten
const http = require('http'), fs = require('fs'), path = require('path');
const v = process.argv[2]; const rel = path.join(__dirname, '..', 'release', v);
http.createServer((q, r) => {
  if (q.url === '/latest') return r.end(JSON.stringify({ tag_name: 'v' + v, body: fs.readFileSync(path.join(rel, 'notes.txt'), 'utf8'), html_url: 'https://github.com/', assets: ['update.json.gz', 'update.sig'].map((n) => ({ name: n, browser_download_url: 'http://127.0.0.1:3995/' + n })) }));
  const f = path.join(rel, path.basename(q.url)); if (fs.existsSync(f)) return r.end(fs.readFileSync(f));
  r.statusCode = 404; r.end();
}).listen(3995, '127.0.0.1', () => console.log('Test-Release ' + v + ' auf http://127.0.0.1:3995/latest'));
