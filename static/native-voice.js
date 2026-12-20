/* Mother-AI native voice bridge.
   Runs only inside the Capacitor Android app. In a normal browser it does nothing.
   - Replaces webkitSpeechRecognition (unsupported in Android WebView) with the native recognizer.
   - Routes speechSynthesis.speak() to native text-to-speech. */
(function () {
  var cap = window.Capacitor;
  if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return;
  var P = cap.Plugins || {};
  var SR = P.SpeechRecognition || (cap.registerPlugin && cap.registerPlugin('SpeechRecognition'));
  var TTS = P.TextToSpeech || (cap.registerPlugin && cap.registerPlugin('TextToSpeech'));

  if (SR) {
    function NativeRecognition() {
      this.lang = 'en-US';
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this._l = {};
      this._active = false;
      this._handles = [];
      this._last = '';
      this._gotFinal = false;
    }
    var proto = NativeRecognition.prototype;
    proto.addEventListener = function (t, f) { (this._l[t] = this._l[t] || []).push(f); };
    proto.removeEventListener = function (t, f) { this._l[t] = (this._l[t] || []).filter(function (x) { return x !== f; }); };
    proto._emit = function (type, ev) {
      ev = ev || {}; ev.type = type; ev.target = this;
      var h = this['on' + type];
      if (typeof h === 'function') { try { h.call(this, ev); } catch (e) { console.error(e); } }
      (this._l[type] || []).slice().forEach(function (f) { try { f.call(this, ev); } catch (e) { console.error(e); } }, this);
    };
    proto._result = function (text, isFinal) {
      var alt = { transcript: text, confidence: 0.9 };
      var res = [alt]; res.isFinal = isFinal; res.item = function (i) { return this[i]; };
      var list = [res]; list.item = function (i) { return this[i]; };
      this._emit('result', { resultIndex: 0, results: list });
    };
    proto._cleanup = function () {
      this._handles.forEach(function (h) { try { h.remove(); } catch (e) {} });
      this._handles = [];
    };
    proto._finish = function () {
      this._cleanup();
      if (!this._gotFinal) {
        if (this._last) { this._gotFinal = true; this._result(this._last, true); }
        else if (!this._stopRequested) this._emit('error', { error: 'no-speech', message: 'No speech detected' });
      }
      this._active = false;
      this._emit('speechend'); this._emit('audioend'); this._emit('end');
    };
    proto.start = function () {
      var self = this;
      if (self._active) return;
      self._active = true; self._last = ''; self._gotFinal = false; self._stopRequested = false;
      SR.available().then(function (a) {
        if (!a || !a.available) throw { error: 'service-not-allowed', message: 'No speech recognition service. Install/enable the Google app.' };
        return SR.checkPermissions();
      }).then(function (p) {
        return p.speechRecognition === 'granted' ? p : SR.requestPermissions();
      }).then(function (p) {
        if (p.speechRecognition !== 'granted') throw { error: 'not-allowed', message: 'Microphone permission denied' };
        return Promise.all([
          SR.addListener('partialResults', function (d) {
            var t = d && d.matches && d.matches[0];
            if (!t) return;
            self._last = t;
            if (self.interimResults) self._result(t, false);
          }),
          SR.addListener('listeningState', function (d) {
            if (d && d.status === 'stopped' && self._active) self._finish();
          })
        ]);
      }).then(function (hs) {
        self._handles = hs;
        self._emit('start'); self._emit('audiostart'); self._emit('speechstart');
        return SR.start({ language: self.lang || 'en-US', maxResults: 1, partialResults: true, popup: false });
      }).catch(function (e) {
        self._cleanup(); self._active = false;
        self._emit('error', { error: (e && e.error) || 'audio-capture', message: (e && (e.message || e.error)) || String(e) });
        self._emit('end');
      });
    };
    proto.stop = function () {
      var self = this; self._stopRequested = true;
      if (!self._active) return;
      SR.stop().catch(function () {}).then(function () {
        if (self._active) setTimeout(function () { if (self._active) self._finish(); }, 400);
      });
    };
    proto.abort = function () { this._gotFinal = true; this.stop(); };

    window.SpeechRecognition = NativeRecognition;
    window.webkitSpeechRecognition = NativeRecognition;
  }

  if (TTS && window.speechSynthesis) {
    var synth = window.speechSynthesis;
    var origSpeak = synth.speak.bind(synth);
    var origCancel = synth.cancel.bind(synth);
    synth.speak = function (u) {
      TTS.speak({ text: u.text, lang: u.lang || 'en-US', rate: u.rate || 1, pitch: u.pitch || 1, volume: u.volume == null ? 1 : u.volume, category: 'playback', queueStrategy: 1 })
        .then(function () { if (u.onend) u.onend({ type: 'end' }); })
        .catch(function () { try { origSpeak(u); } catch (e) { if (u.onerror) u.onerror({ error: 'synthesis-failed' }); } });
      if (u.onstart) u.onstart({ type: 'start' });
    };
    synth.cancel = function () { try { TTS.stop(); } catch (e) {} try { origCancel(); } catch (e) {} };
  }
})();
