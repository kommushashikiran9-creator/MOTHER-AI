// Mother Voice Assistant: Web Speech API (recognition + synthesis) with voice actions & text fallback
(function () {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition, synth = window.speechSynthesis;
  let rec = null, state = 'idle', cid = null, ui = {}, pendingSend = null, savedFriends = [];
  const LABEL = { idle: 'Tap the microphone and talk to me.', listening: '🎙️ Listening…', thinking: 'Thinking…', speaking: '🔊 Speaking…' };

  const SITES = {
    youtube: { name: 'YouTube', url: 'https://www.youtube.com', search: 'https://www.youtube.com/results?search_query=' },
    google: { name: 'Google', url: 'https://www.google.com', search: 'https://www.google.com/search?q=' },
    github: { name: 'GitHub', url: 'https://github.com', search: 'https://github.com/search?q=' },
    gmail: { name: 'Gmail', url: 'https://mail.google.com' },
    whatsapp: { name: 'WhatsApp', url: 'https://web.whatsapp.com' },
    instagram: { name: 'Instagram', url: 'https://www.instagram.com' },
    chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com' },
    maps: { name: 'Google Maps', url: 'https://maps.google.com', search: 'https://www.google.com/maps/search/' },
    'google maps': { name: 'Google Maps', url: 'https://maps.google.com', search: 'https://www.google.com/maps/search/' },
    spotify: { name: 'Spotify', url: 'https://open.spotify.com', search: 'https://open.spotify.com/search/' },
    wikipedia: { name: 'Wikipedia', url: 'https://en.wikipedia.org', search: 'https://en.wikipedia.org/wiki/Special:Search?search=' }
  };

  function normalizeSpeech(raw) {
    return raw.trim()
      .replace(/\bwhat'?s\s+app\b/gi, 'whatsapp')
      .replace(/\byou\s+tube\b/gi, 'youtube')
      .replace(/^(?:please\s+|can you\s+|could you\s+|mother\s+)/i, '')
      .trim();
  }

  function set(s, text) {
    state = s;
    if (!ui.status) return;
    ui.status.textContent = text || LABEL[s];
    ui.mic.classList.toggle('on', s === 'listening');
    ui.waves.classList.toggle('on', s === 'speaking');
    ui.stop.disabled = s !== 'speaking';
  }

  function addMsg(role, text, actions = []) {
    const d = document.createElement('div');
    d.className = 'bub' + (role === 'user' ? ' me' : '');
    const p = document.createElement('div');
    p.textContent = text;
    d.appendChild(p);
    if (actions.length) {
      const bar = document.createElement('div');
      bar.className = 'bub-actions';
      actions.forEach(a => {
        if (a.href) {
          const link = document.createElement('a');
          link.className = 'btn ghost sm';
          link.href = a.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = a.label;
          bar.appendChild(link);
        } else if (a.onClick) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn ghost sm';
          btn.textContent = a.label;
          btn.onclick = a.onClick;
          bar.appendChild(btn);
        }
      });
      d.appendChild(bar);
    }
    ui.log.appendChild(d);
    ui.log.scrollTop = ui.log.scrollHeight;
  }

  function speak(text) {
    if (!synth) return set('idle');
    synth.cancel();
    const parts = text.replace(/[*_`#]/g, '').match(/[^.!?\n]+[.!?]*/g) || [text], voices = synth.getVoices();
    const v = voices.find(x => /zira|samantha|aria|female|jenny/i.test(x.name) && /^en/i.test(x.lang)) || voices.find(x => /^en/i.test(x.lang));
    set('speaking');
    parts.forEach((p, i) => {
      const u = new SpeechSynthesisUtterance(p.trim());
      if (v) u.voice = v;
      u.rate = +(localStorage.getItem('vrate') || 1);
      u.pitch = +(localStorage.getItem('vpitch') || 1);
      if (i === parts.length - 1) {
        u.onend = () => state === 'speaking' && set('idle');
        u.onerror = () => set('idle');
      }
      synth.speak(u);
    });
  }

  function parseSendCommand(raw) {
    const t = normalizeSpeech(raw);

    // 1) "open whatsapp and send message to Rahul [saying] hi"
    let m = t.match(/^(?:open|launch|go to)\s+whatsapp\s+(?:and\s+)?(?:send(?:\s+(?:a\s+)?(?:message|msg))?|message)\s+to\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\- ]{1,40}?)\s*(?::|,|\bsaying\b|\bthat\b|\bmessage\b)?\s+(.+)$/i);
    if (m) return { recipient: m[1].trim(), message: m[2].trim(), channel: 'whatsapp' };

    // 2) "open whatsapp and send daddy to hi message"
    m = t.match(/^(?:open|launch|go to)\s+whatsapp\s+(?:and\s+)?(?:send|message)\s+(?:to\s+)?(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\- ]{1,40}?)\s+to\s+(.+?)\s+(?:message|msg)$/i);
    if (m) return { recipient: m[1].trim(), message: m[2].trim(), channel: 'whatsapp' };

    // 3) "open whatsapp and send hi to daddy"
    m = t.match(/^(?:open|launch|go to)\s+whatsapp\s+(?:and\s+)?(?:send(?:\s+(?:a\s+)?(?:message|msg))?)\s+(.+?)\s+to\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\- ]{1,40})$/i);
    if (m) return { recipient: m[2].trim(), message: m[1].trim(), channel: 'whatsapp' };

    // 4) "open whatsapp and send message hi" / "open whatsapp and send hi"
    m = t.match(/^(?:open|launch|go to)\s+whatsapp\s+(?:and\s+)?(?:send(?:\s+(?:a\s+)?(?:message|msg))?)\s*(?::|,)?\s*(.*)$/i);
    if (m) {
      const msg = m[1].trim();
      if (!msg) return { incomplete: 'who', channel: 'whatsapp' };
      return { recipient: '', message: msg, channel: 'whatsapp' };
    }

    if (/^(?:send\s+(?:a\s+)?(?:message|msg)\s+to\s+(?:a\s+|my\s+)?friend|send\s+to\s+(?:a\s+|my\s+)?friend|message\s+(?:a\s+|my\s+)?friend)$/i.test(t)) {
      return { incomplete: 'who', channel: null };
    }

    let ch = null;
    if (/^(?:send\s+)?whatsapp\b/i.test(t)) ch = 'whatsapp';
    else if (/^(?:send\s+)?email\b/i.test(t)) ch = 'email';

    // Standalone "send daddy to hi message"
    m = t.match(/^(?:send|whatsapp|message)\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\- ]{1,40}?)\s+to\s+(.+?)\s+(?:message|msg)$/i);
    if (m) return { recipient: m[1].trim(), message: m[2].trim(), channel: ch };

    const patterns = [
      /^(?:send\s+(?:a\s+)?(?:message|msg|whatsapp|email)\s+to|send\s+to)\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\- ]{1,40}?)\s*(?::|,|\bsaying\b|\bthat\b|\bmessage\b|\babout\b)\s+(.+)$/i,
      /^(?:message|text|whatsapp|email)\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\-]{1,40})\s+(.+)$/i,
      /^(?:tell)\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\-]{1,40})\s+(?:that\s+)?(.+)$/i,
      /^(?:send\s+(?:a\s+)?(?:message|msg|whatsapp|email)\s+to|send\s+to)\s+(?:my\s+friend\s+|friend\s+)?([a-zA-Z0-9_.@+\- ]{1,40})$/i
    ];
    for (let i = 0; i < patterns.length; i++) {
      m = t.match(patterns[i]);
      if (m) {
        const recipient = m[1].trim();
        const message = (m[2] || '').trim();
        if (!message) return { incomplete: 'what', recipient, channel: ch };
        return { recipient, message, channel: ch };
      }
    }
    return null;
  }

  function parseOpenCommand(raw) {
    const t = normalizeSpeech(raw);
    let m = t.match(/^(?:open|launch|go to|start)\s+youtube(?:\s+(?:and\s+)?(?:search|play|find)\s+(?:for\s+)?(.+))?$/i);
    if (m) {
      const q = (m[1] || '').trim();
      return { name: 'YouTube', url: q ? SITES.youtube.search + encodeURIComponent(q) : SITES.youtube.url, query: q };
    }
    m = t.match(/^(?:search|play)\s+(.+?)\s+on\s+youtube$/i) || t.match(/^search\s+youtube\s+(?:for\s+)?(.+)$/i);
    if (m) {
      const q = m[1].trim();
      return { name: 'YouTube', url: SITES.youtube.search + encodeURIComponent(q), query: q };
    }
    m = t.match(/^(?:open|launch|go to)\s+(google maps|youtube|google|github|gmail|whatsapp|instagram|chatgpt|maps|spotify|wikipedia)(?:\s+(?:and\s+)?search\s+(?:for\s+)?(.+))?$/i);
    if (m) {
      const site = SITES[m[1].toLowerCase()];
      const q = (m[2] || '').trim();
      return { name: site.name, url: q && site.search ? site.search + encodeURIComponent(q) : site.url, query: q };
    }
    m = t.match(/^(?:open|go to)\s+([a-z0-9.-]+\.[a-z]{2,})(?:\/.*)?$/i);
    if (m) {
      return { name: m[1], url: 'https://' + m[1], query: '' };
    }
    return null;
  }

  function buildDeliveryLinks(message, contact) {
    const text = encodeURIComponent(message);
    const digits = (contact || '').trim().replace(/[^\d]/g, '');
    const waUrl = digits.length >= 7
      ? `https://web.whatsapp.com/send?phone=${digits}&text=${text}`
      : `https://web.whatsapp.com/send?text=${text}`;
    const mailUrl = (contact || '').includes('@') ? `mailto:${encodeURIComponent(contact.trim())}?body=${text}` : `mailto:?body=${text}`;
    return { waUrl, mailUrl };
  }

  async function executeSend(recipient, message, channel) {
    const cleanRecipient = (recipient || '').trim();
    const cached = cleanRecipient
      ? savedFriends.find(f => f.name.toLowerCase() === cleanRecipient.toLowerCase())
      : null;
    const effChannel = channel || (cached && cached.channel) || 'whatsapp';
    const effContact = cached ? cached.contact : '';
    const { waUrl, mailUrl } = buildDeliveryLinks(message, effContact);

    let opened = false;
    if (effChannel === 'email') {
      const w = window.open(mailUrl, '_blank', 'noopener');
      opened = !!(w && !w.closed);
    } else {
      const w = window.open(waUrl, '_blank', 'noopener');
      opened = !!(w && !w.closed);
    }

    api('/api/friend-messages', {
      method: 'POST',
      body: { recipient: cleanRecipient || 'WhatsApp Contact', message, channel: effChannel }
    }).catch(() => {});

    const actions = [
      { label: '💬 Open WhatsApp', href: waUrl },
      { label: '✉️ Open Email', href: mailUrl },
      { label: '📋 Copy', onClick: () => { navigator.clipboard && navigator.clipboard.writeText(message); toast('Message copied'); } }
    ];

    const target = cleanRecipient ? ` to ${cleanRecipient}` : '';
    const reply = opened
      ? `Opening ${effChannel === 'email' ? 'Email' : 'WhatsApp'} with your message${target}: "${message}"`
      : `Prepared ${effChannel === 'email' ? 'Email' : 'WhatsApp'} with your message${target}: "${message}". Tap the button below if your browser blocked the popup.`;
    addMsg('model', reply, actions);
    speak(reply);
  }

  async function handle(text) {
    text = text.trim();
    if (!text) return set('idle');
    addMsg('user', text);

    if (pendingSend) {
      if (/^(?:cancel|stop|never ?mind|forget it)$/i.test(text)) {
        pendingSend = null;
        const msg = 'Okay, cancelled.';
        addMsg('model', msg);
        return speak(msg);
      }
      if (pendingSend.step === 'who') {
        pendingSend = { step: 'what', recipient: text.slice(0, 60), channel: pendingSend.channel };
        const msg = `What message would you like to send to ${pendingSend.recipient}?`;
        addMsg('model', msg);
        return speak(msg);
      }
      if (pendingSend.step === 'what') {
        const { recipient, channel } = pendingSend;
        pendingSend = null;
        return executeSend(recipient, text, channel);
      }
    }

    const sendCmd = parseSendCommand(text);
    if (sendCmd) {
      if (sendCmd.incomplete === 'who') {
        pendingSend = { step: 'who', channel: sendCmd.channel };
        const reply = sendCmd.channel === 'whatsapp'
          ? 'Who would you like to message on WhatsApp?'
          : 'Who would you like to send the message to?';
        addMsg('model', reply);
        return speak(reply);
      }
      if (sendCmd.incomplete === 'what') {
        pendingSend = { step: 'what', recipient: sendCmd.recipient, channel: sendCmd.channel };
        const reply = `What message would you like to send to ${sendCmd.recipient}?`;
        addMsg('model', reply);
        return speak(reply);
      }
      return executeSend(sendCmd.recipient, sendCmd.message, sendCmd.channel);
    }

    const openCmd = parseOpenCommand(text);
    if (openCmd) {
      const w = window.open(openCmd.url, '_blank', 'noopener');
      const blocked = !w || w.closed;
      const reply = blocked
        ? `I prepared ${openCmd.name}${openCmd.query ? ` for "${openCmd.query}"` : ''}. Click the button below if your browser blocked the popup.`
        : `Opening ${openCmd.name}${openCmd.query ? ` and searching for ${openCmd.query}` : ''}.`;
      addMsg('model', reply, [{ label: `🔗 Open ${openCmd.name}`, href: openCmd.url }]);
      return speak(reply);
    }

    set('thinking');
    try {
      const r = await api('/api/chat', { method: 'POST', body: { feature: 'voice', conversation_id: cid, message: text } });
      cid = r.conversation_id;
      addMsg('model', r.reply);
      speak(r.reply);
    } catch (e) {
      addMsg('model', e.message);
      set('idle', 'Something went wrong. Try again or type below.');
    }
  }

  function listen() {
    if (!SR) return toast('Speech recognition is not supported here. Use Chrome or Edge, or type below.');
    if (synth) synth.cancel();
    rec = new SR();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    let got = false;
    rec.onresult = e => { got = true; handle(e.results[0][0].transcript); };
    rec.onerror = e => {
      const m = {
        'not-allowed': 'Microphone access is blocked. Allow it in your browser settings, or type below.',
        'service-not-allowed': 'Microphone access is blocked.',
        'no-speech': "I didn't hear anything. Tap the mic and try again.",
        'audio-capture': 'No microphone found.',
        'network': 'Speech service needs an internet connection.'
      };
      got = true;
      set('idle', m[e.error] || 'Voice error. Try again or type below.');
    };
    rec.onend = () => { if (state === 'listening' && !got) set('idle'); };
    try { rec.start(); set('listening'); } catch (e) { set('idle'); }
  }

  window.voiceStop = () => {
    try { rec && rec.abort(); } catch (e) {}
    if (synth) synth.cancel();
    state = 'idle';
    pendingSend = null;
  };

  views.voice = async el => {
    el.innerHTML = `
      <div class="stack">
        <div class="card voice-card">
          <h2>🎙️ Mother Voice Assistant</h2>
          <p class="mut">${SR ? 'Voice works best in Chrome or Edge. Recognition uses your browser’s speech service.' : 'Your browser does not support speech recognition. Type your message below instead.'}</p>
          <button class="mic" id="mic" aria-label="Start or stop listening">🎙️</button>
          <div class="waves" id="wv"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <p id="st" aria-live="polite"></p>
          <p class="mut hint">Try saying: "Open YouTube", "Open WhatsApp and send message hi", or "Send message to Rahul hello"</p>
          <div class="row" style="justify-content:center">
            <button class="btn ghost sm" id="sp">⏹ Stop speaking</button>
            <button class="btn ghost sm" id="nw">New conversation</button>
          </div>
        </div>

        <div class="card stack-sm">
          <h3>Conversation</h3>
          <div class="msgs" id="lg"></div>
          <form id="tf" class="row">
            <input id="ti" style="flex:1" maxlength="1000" placeholder="Or type a command / message here…" autocomplete="off">
            <button class="btn">Send</button>
          </form>
        </div>
      </div>`;
    ui = { mic: $('#mic', el), waves: $('#wv', el), status: $('#st', el), stop: $('#sp', el), log: $('#lg', el) };
    ui.mic.onclick = () => state === 'listening' ? rec.stop() : state === 'idle' ? listen() : null;
    ui.stop.onclick = () => { if (synth) synth.cancel(); set('idle'); };
    $('#nw', el).onclick = () => { cid = null; pendingSend = null; ui.log.innerHTML = ''; set('idle'); };
    $('#tf', el).onsubmit = e => {
      e.preventDefault();
      const i = $('#ti', el);
      const t = i.value;
      i.value = '';
      if (state === 'idle') handle(t);
    };
    set('idle');
    api('/api/friends').then(f => { savedFriends = f; }).catch(() => {});
    const c = await api('/api/conversations?feature=voice');
    if (c.length) {
      cid = c[0].id;
      (await api('/api/conversations/' + cid)).forEach(m => addMsg(m.role, m.content));
    }
  };
})();
