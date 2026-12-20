# MOTHER AI: run it in VS Code on Windows 11

1. Install Python 3.10+ from python.org (tick "Add Python to PATH"). Open this folder in VS Code (File > Open Folder).
2. Open a terminal (Ctrl+`) and run:
   ```
   python -m venv venv
   venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   copy .env.example .env
   ```
   If PowerShell blocks activation, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, then retry.
3. Get a free key at https://aistudio.google.com/apikey and paste it into `.env` as `GEMINI_API_KEY=...`. Also set `SECRET_KEY` to any long random text. If a model name is rejected, change `GEMINI_MODEL` in `.env`.
4. Start the server: `python app.py` then open http://127.0.0.1:5000
5. Register an account. The dashboard opens with all 8 features.

## Testing voice
Use Chrome or Edge on http://127.0.0.1:5000 (localhost is allowed to use the mic). Open **Voice**, click the microphone, allow access, and speak.
Mother replies aloud, with animated waves while speaking. If the mic is blocked or unsupported, type in the box instead.

## Notes
- Password reset: no email service is set up, so the reset link prints in the terminal running `python app.py`.
- Chrome sends voice audio to Google's speech service for recognition.
- This runs locally with Flask's built-in server. Do not expose it publicly without a production server, HTTPS and `Secure` cookies.

## Android app (APK) with working microphone
The APK is a Capacitor wrapper around https://mother-ai.vercel.app/. Android WebView does not support
the browser speech API, so `static/native-voice.js` (injected automatically by `app.py`) and the native branch in `static/js/voice.js` swaps in the
native recognizer and native text-to-speech when running inside the app. In Chrome/Edge nothing changes.

1. Deploy these files to Vercel first (the app loads the live site): `git add . && git commit -m "native voice" && git push`
2. In the project folder:
   ```
   npm install
   npx cap add android        (first time only)
   npm run android:perms
   npx cap sync android
   npx cap open android
   ```
3. In Android Studio build the APK. **Uninstall the old app from the phone first**, then install the new one.
4. Open Voice, tap the mic, tap **Allow** on the microphone prompt.
The phone needs the Google app enabled (Android's recognizer uses it) and internet access.
