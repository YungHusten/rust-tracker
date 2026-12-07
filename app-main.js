'use strict';
// App-Code (per Update austauschbar): Fenster, Tray, Anmeldefenster, Start des Trackers.
const { app, BrowserWindow, Tray, Menu, shell, ipcMain, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

exports.run = function run(ctx) {
  const { createTracker } = require('./src/tracker');
  const { createUpdater } = require('./src/updater');
  const HIDDEN = process.argv.includes('--hidden');
  const ICON = path.join(ctx.appDir, 'assets', 'icon.png');
  let tracker = null, win = null, tray = null, baseUrl = null, quitting = false;

  app.setAppUserModelId('de.rusttracker.app');
  app.on('second-instance', () => showWindow(true));
  app.whenReady().then(init).catch((e) => { console.error(e); app.quit(); });
  app.on('window-all-closed', () => { /* laeuft im Tray weiter */ });
  app.on('before-quit', () => { quitting = true; if (tracker) tracker.stop(); });

  // Einmalig: Daten des frueheren Skript-Trackers (%USERPROFILE%\RustTracker) uebernehmen.
  function migrateLegacy(dataDir) {
    const legacy = path.join(app.getPath('home'), 'RustTracker');
    if (fs.existsSync(path.join(dataDir, 'state.json')) || fs.existsSync(path.join(dataDir, 'rustplus.json')) || !fs.existsSync(path.join(legacy, 'server.js'))) return;
    const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(legacy, f), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      for (const f of ['state.json', 'map.jpg', 'map.json']) { const src = path.join(legacy, 'data', f); if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dataDir, f)); }
      const cfg = read('config.json'); if (cfg) fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ logPath: cfg.logPath, notify: cfg.notify, autoDeathMarkers: cfg.autoDeathMarkers }));
      const rc = read('rustplus.config.json'), srv = read('rustplus.server.json');
      if (rc && rc.rustplus_auth_token) {
        const creds = { fcm_credentials: rc.fcm_credentials, expo_push_token: rc.expo_push_token, authToken: rc.rustplus_auth_token, persistentIds: [], servers: {}, currentServer: null };
        if (srv && srv.relayId) { creds.servers[srv.relayId] = { id: srv.relayId, name: srv.name, playerId: String(srv.playerId), playerToken: String(srv.playerToken), pairedAt: Date.now() }; creds.currentServer = srv.relayId; }
        fs.writeFileSync(path.join(dataDir, 'rustplus.json'), JSON.stringify(creds));
      }
    } catch (e) { console.error('Übernahme der alten Daten fehlgeschlagen:', e.message); }
  }

  async function init() {
    const dataDir = ctx.userData;
    migrateLegacy(dataDir);
    const relaunch = () => { quitting = true; app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--hidden') }); app.quit(); };
    const updater = createUpdater({ boot: ctx.boot, userData: dataDir, version: ctx.version, openExternal: (url) => shell.openExternal(url), relaunch });
    tracker = createTracker({
      dataDir, publicDir: path.join(ctx.appDir, 'public'), port: 3777, version: ctx.version, updater,
      hooks: {
        steamLogin,
        getAutostart: () => app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin,
        setAutostart: (on) => app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] }),
        onRustStarted: () => { if (tracker.cfg.openWithRust) showWindow(false); },
      },
    });
    const port = await tracker.start();
    baseUrl = 'http://127.0.0.1:' + port;
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
    tray.setToolTip('Rust Tracker ' + ctx.version);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Rust Tracker öffnen', click: () => showWindow(true) },
      { label: 'Im Browser öffnen', click: () => shell.openExternal(baseUrl.replace('127.0.0.1', 'localhost')) },
      { type: 'separator' },
      { label: 'Beenden', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', () => showWindow(true));
    if (!HIDDEN) showWindow(true);
    ctx.markBootOk();   // Start hat geklappt - ein frisch eingespieltes Update gilt damit als gut
  }

  function showWindow(focus) {
    if (!baseUrl) return;
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); if (focus) { win.show(); win.focus(); } else win.showInactive(); return; }
    win = new BrowserWindow({
      width: 1440, height: 960, minWidth: 900, minHeight: 600, show: false, title: 'Rust Tracker', icon: ICON,
      backgroundColor: '#14110e', autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setMenu(null);
    win.loadURL(baseUrl);
    win.once('ready-to-show', () => { if (focus) win.show(); else win.showInactive(); });
    // Externe Links (Steam-Profile) im Standardbrowser oeffnen, nie im App-Fenster
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\/steamcommunity\.com\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(baseUrl)) e.preventDefault(); });
    // Schliessen blendet nur aus: der Tracker sammelt im Hintergrund weiter (Beenden ueber das Tray-Symbol)
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
    win.on('closed', () => { win = null; });
  }

  // Oeffnet die Rust+-Anmeldung (Steam) in einem eigenen Fenster und liefert das AuthToken.
  function steamLogin() {
    return new Promise((resolve, reject) => {
      let done = false;
      const lw = new BrowserWindow({
        width: 560, height: 820, title: 'Rust+ Anmeldung (Steam)', icon: ICON, autoHideMenuBar: true, parent: win && !win.isDestroyed() ? win : undefined,
        webPreferences: { preload: path.join(ctx.appDir, 'preload-login.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, partition: 'persist:rustplus-login' },
      });
      lw.setMenu(null);
      const finish = (err, token) => { if (done) return; done = true; ipcMain.removeListener('rustplus-auth', onAuth); if (!lw.isDestroyed()) lw.destroy(); err ? reject(err) : resolve(token); };
      const onAuth = (event, message) => {
        // Nur Nachrichten aus diesem Fenster und von der Rust+-Seite selbst annehmen
        if (event.sender !== lw.webContents) return;
        let host = ''; try { host = new URL(event.senderFrame.url).host; } catch { /* leer */ }
        if (host !== 'companion-rust.facepunch.com') return;
        try { const auth = JSON.parse(message); if (auth && auth.Token) finish(null, String(auth.Token)); } catch { /* ignorieren */ }
      };
      ipcMain.on('rustplus-auth', onAuth);
      lw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      lw.on('closed', () => finish(new Error('Anmeldung abgebrochen')));
      lw.loadURL('https://companion-rust.facepunch.com/login').catch((e) => finish(new Error('Anmeldeseite nicht erreichbar: ' + e.message)));
    });
  }
};
