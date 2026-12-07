'use strict';
// Rust+-Anmeldung ohne Kommandozeile: FCM-Registrierung, Expo-Push-Token,
// Registrierung bei der Rust-Companion-API und Empfang der Pairing-Nachrichten.
// Ablauf und Konstanten wie im CLI von rustplus.js (fcm-register / fcm-listen).
const crypto = require('crypto');
const AndroidFCM = require('@liamcottle/push-receiver/src/android/fcm');
const PushReceiverClient = require('@liamcottle/push-receiver/src/client');

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${new URL(url).host} antwortet mit HTTP ${res.status}`);
  try { return JSON.parse(text); } catch { return {}; }
}
async function registerFcm() {
  return AndroidFCM.register('AIzaSyB5y2y-Tzqb4-I4Qnlsh_9naYv_TD8pCvY', 'rust-companion-app', '976529667804',
    '1:976529667804:android:d6f1ddeb4403b338fea619', 'com.facepunch.rust.companion', 'E28D05345FB78A7A1A63D70F4A302DBF426CA5AD');
}
async function getExpoPushToken(fcmToken) {
  const r = await postJson('https://exp.host/--/api/v2/push/getExpoPushToken', {
    type: 'fcm', deviceId: crypto.randomUUID(), development: false, appId: 'com.facepunch.rust.companion',
    deviceToken: fcmToken, projectId: '49451aca-a822-41e6-ad59-955718d0ff9c',
  });
  if (!r.data || !r.data.expoPushToken) throw new Error('Kein Expo-Push-Token erhalten');
  return r.data.expoPushToken;
}
function registerCompanion(authToken, expoPushToken) {
  return postJson('https://companion-rust.facepunch.com:443/api/push/register', { AuthToken: authToken, DeviceId: 'rustplus.js', PushKind: 3, PushToken: expoPushToken });
}
// creds: bisherige Zugangsdaten (oder {}); authToken: frisch aus der Steam-Anmeldung.
async function completeLogin(creds, authToken) {
  const out = Object.assign({}, creds);
  if (!out.fcm_credentials) out.fcm_credentials = await registerFcm();
  if (!out.expo_push_token) out.expo_push_token = await getExpoPushToken(out.fcm_credentials.fcm.token);
  await registerCompanion(authToken, out.expo_push_token);
  out.authToken = authToken;
  return out;
}
function tokenInfo(authToken) {
  try { const p = JSON.parse(Buffer.from(String(authToken).split('.')[0], 'base64').toString()); return { steamId: String(p.steamId), exp: p.exp * 1000 }; } catch { return null; }
}
// Lauscht auf Pairing-Nachrichten. onPairing(body, persistentId) erhaelt das geparste JSON.
function listen(creds, persistentIds, onPairing) {
  const client = new PushReceiverClient(creds.fcm_credentials.gcm.androidId, creds.fcm_credentials.gcm.securityToken, persistentIds || []);
  client.on('ON_DATA_RECEIVED', (data) => {
    try {
      const entry = (data.appData || []).find((a) => a.key === 'body');
      if (!entry) return;
      onPairing(JSON.parse(entry.value), data.persistentId);
    } catch { /* unbekanntes Format ignorieren */ }
  });
  client.on('error', () => { /* Bibliothek verbindet selbst neu */ });
  client.connect().catch(() => { /* wird wiederholt */ });
  return client;
}
module.exports = { completeLogin, tokenInfo, listen };
