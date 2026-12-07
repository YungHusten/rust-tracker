'use strict';
// Windows-Benachrichtigung + Ton. Texte gehen als Umgebungsvariablen an
// PowerShell, damit Spielernamen nie als Befehl interpretiert werden.
const { execFile } = require('child_process');
const PS = [
  "if ($env:RT_SOUND -eq '1') { try { [System.Media.SystemSounds]::Exclamation.Play(); Start-Sleep -Milliseconds 700 } catch {} }",
  "if ($env:RT_SPEECH -eq '1') { try { Add-Type -AssemblyName System.Speech; $sp = New-Object System.Speech.Synthesis.SpeechSynthesizer; try { $sp.SelectVoiceByHints('NotSet', 'NotSet', 0, [System.Globalization.CultureInfo]'de-DE') } catch {}; $sp.Volume = [int]$env:RT_VOLUME; $sp.Speak($env:RT_TEXT) } catch {} }",
  "if ($env:RT_TOAST -eq '1') {",
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
  "$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$n = $x.GetElementsByTagName('text')",
  "$n.Item(0).AppendChild($x.CreateTextNode($env:RT_TITLE)) | Out-Null",
  "$n.Item(1).AppendChild($x.CreateTextNode($env:RT_TEXT)) | Out-Null",
  "$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))",
  "}",
].join('\n');
function notify(title, text, opts) {
  if (process.platform !== 'win32') return;
  const o = Object.assign({ toast: true, sound: true, speech: true, volume: 80 }, opts);
  if (!o.toast && !o.sound && !o.speech) return;
  const env = Object.assign({}, process.env, { RT_TITLE: String(title), RT_TEXT: String(text), RT_TOAST: o.toast ? '1' : '0', RT_SOUND: o.sound ? '1' : '0', RT_SPEECH: o.speech ? '1' : '0', RT_VOLUME: String(Math.max(0, Math.min(100, Number(o.volume) || 80))) });
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { env, windowsHide: true }, (e) => { if (e) console.error('Benachrichtigung fehlgeschlagen:', e.message); });
}
module.exports = { notify };
