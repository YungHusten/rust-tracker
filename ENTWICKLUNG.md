# Rust Tracker – Pflege und Updates

## Aufbau
- `main.js`, `boot.js`, `update-config.json`, `node_modules` und Electron sind die **Hülle** (die .exe). Sie ändert sich nur mit einer neuen Vollversion (Zip).
- `app-main.js`, `preload-login.js`, `src/`, `public/`, `assets/` sind der **App-Code**. Er kann per Update nachgeladen werden; die Apps legen ihn unter `%APPDATA%\Rust Tracker\updates\<version>` ab.
- Updates sind mit dem privaten Schlüssel `keys/private.pem` signiert. Die App nimmt nur Pakete an, deren Signatur zum eingebauten öffentlichen Schlüssel passt. **`keys/` nie weitergeben und nicht ins Repo legen** (steht in `.gitignore`). Geht der Schlüssel verloren, können bestehende Installationen keine Updates mehr annehmen und brauchen eine neue Vollversion.

## Neue Version veröffentlichen
1. Code ändern, in `package.json` die `version` erhöhen (z. B. 1.1.0 → 1.1.1).
2. Kleine Änderung am App-Code: `node tools/publish.js "Was ist neu"`
3. Änderung an der Hülle (main.js, boot.js, neue Bibliothek, neues Electron): zusätzlich `minShell` in `package.json` auf die neue Version setzen und `node tools/publish.js "Was ist neu" --full`. Bestehende Apps zeigen dann „Neue Vollversion“ mit Link zur Download-Seite.

Die Apps suchen beim Start und alle 6 Stunden auf GitHub nach der neuesten Version und fragen vor dem Installieren nach.

## Testen ohne GitHub
`node tools/release.js "Test"` baut das Paket nach `release/<version>`, `node tools/mock-release-server.js <version>` liefert es lokal aus; App mit der Umgebungsvariable `RT_UPDATE_API=http://127.0.0.1:3995/latest` starten.

## Startet ein Update nicht
Die App zählt Startversuche. Schlägt der Start eines Updates zweimal fehl, läuft wieder die eingebaute Version. Von Hand zurücksetzen: Ordner `%APPDATA%\Rust Tracker\updates` löschen.
