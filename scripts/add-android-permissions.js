// Adds microphone permissions to the Android manifest. Run after `npx cap add android`.
const fs = require('fs');
const path = 'android/app/src/main/AndroidManifest.xml';
if (!fs.existsSync(path)) { console.error('Not found: ' + path + '\nRun: npx cap add android'); process.exit(1); }
let xml = fs.readFileSync(path, 'utf8');
const perms = ['android.permission.INTERNET', 'android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'];
let added = [];
for (const p of perms) {
  if (!xml.includes('"' + p + '"')) { xml = xml.replace(/<\/manifest>/, '    <uses-permission android:name="' + p + '" />\n</manifest>'); added.push(p); }
}
if (!xml.includes('android.speech.RecognitionService')) {
  xml = xml.replace(/<\/manifest>/, '    <queries>\n        <intent><action android:name="android.speech.RecognitionService" /></intent>\n    </queries>\n</manifest>');
  added.push('queries: RecognitionService');
}
fs.writeFileSync(path, xml);
console.log(added.length ? 'Added: ' + added.join(', ') : 'Manifest already OK');
