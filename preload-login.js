'use strict';
// Laeuft nur im Anmeldefenster. Die Rust+-Anmeldeseite uebergibt das Ergebnis
// wie in der Handy-App an ReactNativeWebView.postMessage - das fangen wir ab.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ReactNativeWebView', {
  postMessage: (message) => ipcRenderer.send('rustplus-auth', String(message)),
});
