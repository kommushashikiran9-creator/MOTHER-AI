// Dashboard views: home, chat features, notes, quiz, planner, profile, settings
const FEAT = {
  mother: { t: 'AI Mother Chat', i: '💜', d: 'Advice, guidance and a listening ear.', q: ['I feel unmotivated today', 'How do I build good habits?', 'Help me handle exam stress'] },
  tutor: { t: 'Study Tutor', i: '📚', d: 'Learn Python, Java, C, C++, HTML, CSS, JavaScript and SQL.', q: ['Explain Python loops simply', 'What is a pointer in C?', 'Give me 5 SQL practice questions'] },
  career: { t: 'Career Guidance', i: '🚀', d: 'Roadmaps, resumes, interviews and skills.', q: ['Roadmap to become a web developer', 'Write a resume summary for a fresher', 'Common Java interview questions'] },
  coding: { t: 'Coding Assistant', i: '💻', d: 'Generate, debug and explain code.', q: ['Explain binary search line by line', 'Reverse a linked list in Python', 'Why do I get IndexError?'] }
};

function chatView(key) {
  return el => {
    const F = FEAT[key];
    let cid = null, busy = false;
    el.innerHTML = `
      <div class="card">
        <div class="card-head">
          <h2>${F.i} ${F.t}</h2>
          <div class="row">
            <select id="hist" class="hist-select"></select>
            <button class="btn ghost sm" id="nw">New chat</button>
            <button class="btn ghost sm" id="del">Delete</button>
          </div>
        </div>
        <p class="mut chat-sub">${F.d}</p>
        <div class="msgs" id="ms"></div>
        <div class="chips">${F.q.map(x => `<button class="chip">${x}</button>`).join('')}</div>
        <form id="f" class="row">
          <input id="in" style="flex:1" maxlength="4000" placeholder="Type your message…" autocomplete="off">
          <button class="btn">Send</button>
        </form>
      </div>`;
    const ms = $('#ms', el), inp = $('#in', el), hist = $('#hist', el);
    const add = (r, h) => {
      const d = document.createElement('div');
      d.className = 'bub' + (r === 'user' ? ' me' : '');
      d.innerHTML = h;
      ms.appendChild(d);
      ms.scrollTop = ms.scrollHeight;
      return d;
    };
    const list = async () => {
      const c = await api('/api/conversations?feature=' + key);
      hist.innerHTML = '<option value="">Past chats…</option>' + c.map(x => `<option value="${x.id}">${esc(x.title)}</option>`).join('');
    };
    hist.onchange = async () => {
      if (!hist.value) return;
      try {
        const m = await api('/api/conversations/' + hist.value);
        cid = +hist.value;
        ms.innerHTML = '';
        m.forEach(x => add(x.role, x.role === 'user' ? esc(x.content) : md(x.content)));
      } catch (e) { toast(e.message); }
    };
    $('#nw', el).onclick = () => {
      cid = null;
      ms.innerHTML = '';
      hist.value = '';
      add('model', 'New chat started. What would you like to talk about?');
    };
    $('#del', el).onclick = async () => {
      if (!cid || !confirm('Delete this conversation?')) return;
      try {
        await api('/api/conversations/' + cid, { method: 'DELETE' });
        cid = null;
        ms.innerHTML = '';
        list();
      } catch (e) { toast(e.message); }
    };
    async function send(t) {
      if (!t || busy) return;
      busy = true;
      inp.value = '';
      add('user', esc(t));
      const l = add('model', '<span class="dots"><i></i><i></i><i></i></span>');
      try {
        const r = await api('/api/chat', { method: 'POST', body: { feature: key, conversation_id: cid, message: t } });
        l.innerHTML = md(r.reply);
        if (!cid) { cid = r.conversation_id; list(); }
      } catch (e) {
        l.classList.add('err');
        l.textContent = e.message;
      }
      busy = false;
      ms.scrollTop = ms.scrollHeight;
    }
    $('#f', el).onsubmit = e => { e.preventDefault(); send(inp.value.trim()); };
    el.querySelectorAll('.chip').forEach(b => b.onclick = () => send(b.textContent));
    add('model', `Hello ${esc(document.body.dataset.name)}! ${F.d} How can I help, dear?`);
    list().catch(() => {});
  };
}
['mother', 'tutor', 'career', 'coding'].forEach(k => views[k] = chatView(k));

views.home = async el => {
  const s = await refreshStats();
  const pct = s.tasks_total ? Math.round(100 * s.tasks_done / s.tasks_total) : 0;
  const cards = [
    ...Object.entries(FEAT).map(([k, f]) => [k, f.i, f.t, f.d]),
    ['notes', '📝', 'Notes Generator', 'Notes, summaries, exam questions.'],
    ['quiz', '🧠', 'Quiz Generator', 'Test yourself with scored quizzes.'],
    ['planner', '📅', 'Daily Planner', 'Plan tasks and track progress.'],
    ['voice', '🎙️', 'Voice Assistant', 'Talk to Mother out loud.']
  ];
  el.innerHTML = `
    <div class="stack">
      <div>
        <h1 style="font-size:2rem">Welcome back, ${esc(document.body.dataset.name)} 💜</h1>
        <p class="mut" style="margin-top:.3rem">Small steps every day. I'm proud of you.</p>
      </div>

      <div class="grid-3">
        <div class="card stat-card">
          <div>
            <div class="stat">${s.tasks_done}/${s.tasks_total}</div>
            <div class="mut">tasks done today</div>
          </div>
          <div class="bar2"><div style="width:${pct}%"></div></div>
        </div>
        <div class="card stat-card">
          <div>
            <div class="stat">${s.quizzes}</div>
            <div class="mut">quizzes taken${s.quiz_avg !== null ? ` · avg ${s.quiz_avg}%` : ''}</div>
          </div>
        </div>
        <div class="card stat-card">
          <div>
            <div class="stat">${s.notes}</div>
            <div class="mut">saved notes</div>
          </div>
        </div>
      </div>

      <div class="row">
        <a class="btn" href="#mother">Chat with Mother</a>
        <a class="btn ghost" href="#planner">Add a task</a>
        <a class="btn ghost" href="#voice">Talk to Mother</a>
      </div>

      <div class="grid">
        ${cards.map(c => `
          <a class="card feat-card" href="#${c[0]}">
            <span class="feat-icon">${c[1]}</span>
            <h3>${c[2]}</h3>
            <p class="mut">${c[3]}</p>
          </a>`).join('')}
      </div>

      <div class="card stack-sm">
        <h3>Recent activity</h3>
        ${s.recent.length ? s.recent.map(r => `<p>• ${esc(r)}</p>`).join('') : '<p class="mut">Nothing yet. Start a chat or add a task!</p>'}
      </div>
    </div>`;
};

views.notes = async el => {
  let gen = '';
  el.innerHTML = `
    <div class="stack">
      <div class="card stack-sm">
        <h2>📝 Smart Notes</h2>
        <div class="field">
          <label for="nt">Topic, or text to summarize</label>
          <textarea id="nt" rows="5" maxlength="6000"></textarea>
        </div>
        <div class="field">
          <label for="ns">Style</label>
          <select id="ns">
            <option value="short">Short notes</option>
            <option value="detailed">Detailed notes</option>
            <option value="summary">Summary of pasted text</option>
            <option value="exam">Important exam questions</option>
          </select>
        </div>
        <div><button class="btn" id="ng">Generate</button></div>
        <div id="np" class="out"></div>
      </div>

      <div class="card stack-sm">
        <h3>Saved notes</h3>
        <div id="nl" class="stack-sm"></div>
      </div>
    </div>`;
  const load = async () => {
    const n = await api('/api/notes');
    $('#nl', el).innerHTML = n.length
      ? n.map(x => `
        <details class="note-item">
          <summary>${esc(x.title)}</summary>
          <div class="out">${md(x.content)}</div>
          <div class="note-actions"><button class="btn red sm" data-d="${x.id}">Delete</button></div>
        </details>`).join('')
      : '<p class="mut">No saved notes yet.</p>';
    el.querySelectorAll('[data-d]').forEach(b => b.onclick = async () => {
      await api('/api/notes/' + b.dataset.d, { method: 'DELETE' });
      load();
    });
  };
  $('#ng', el).onclick = async e => {
    const b = e.target, t = $('#nt', el).value.trim();
    if (!t) return toast('Enter a topic or text first.');
    b.disabled = true;
    $('#np', el).innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
    try {
      gen = (await api('/api/notes/generate', { method: 'POST', body: { text: t, style: $('#ns', el).value } })).content;
      $('#np', el).innerHTML = `
        <div class="stack-sm">
          <div>${md(gen)}</div>
          <div class="row">
            <input id="tt" style="flex:1" maxlength="100" placeholder="Note title" value="${esc(t.slice(0, 50))}">
            <button class="btn" id="sv">Save note</button>
          </div>
        </div>`;
      $('#sv', el).onclick = async () => {
        try {
          await api('/api/notes', { method: 'POST', body: { title: $('#tt', el).value, content: gen } });
          toast('Note saved');
          load();
        } catch (e) { toast(e.message); }
      };
    } catch (err) {
      $('#np', el).innerHTML = `<span class="err">${esc(err.message)}</span>`;
    }
    b.disabled = false;
  };
  load();
};

views.quiz = el => {
  el.innerHTML = `
    <div class="card stack-sm">
      <h2>🧠 Quiz Generator</h2>
      <div class="field">
        <label for="qt">Topic</label>
        <input id="qt" maxlength="200" placeholder="e.g. Python lists">
      </div>
      <div class="row">
        <div class="field" style="flex:1;min-width:160px">
          <label for="qd">Difficulty</label>
          <select id="qd"><option>easy</option><option selected>medium</option><option>hard</option></select>
        </div>
        <div class="field" style="flex:1;min-width:160px">
          <label for="qc">Questions</label>
          <select id="qc"><option>3</option><option selected>5</option><option>10</option></select>
        </div>
      </div>
      <div><button class="btn" id="qg">Generate quiz</button></div>
      <div id="qa" class="out stack-sm"></div>
    </div>`;
  $('#qg', el).onclick = async e => {
    const b = e.target, topic = $('#qt', el).value.trim(), diff = $('#qd', el).value;
    if (!topic) return toast('Enter a topic first.');
    b.disabled = true;
    $('#qa', el).innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
    try {
      const { questions: Q } = await api('/api/quiz/generate', { method: 'POST', body: { topic, difficulty: diff, count: +$('#qc', el).value } });
      $('#qa', el).innerHTML = Q.map((q, i) => `
        <div class="card stack-sm">
          <b>${i + 1}. ${esc(q.q)}</b>
          <div>${q.options.map((o, j) => `<label class="opt"><input type="radio" name="q${i}" value="${j}"><span>${esc(o)}</span></label>`).join('')}</div>
          <div class="ex mut"></div>
        </div>`).join('') + `
        <div class="row">
          <button class="btn" id="qs">Submit answers</button>
          <h3 id="qr"></h3>
        </div>`;
      $('#qs', el).onclick = async sb => {
        let score = 0;
        Q.forEach((q, i) => {
          const card = $('#qa', el).children[i], pick = card.querySelector('input:checked');
          card.querySelectorAll('input').forEach(r => r.disabled = true);
          card.querySelectorAll('.opt')[q.answer].classList.add('ok');
          if (pick && +pick.value === q.answer) score++;
          else if (pick) pick.parentElement.classList.add('bad');
          card.querySelector('.ex').textContent = (pick ? '' : 'Not answered. ') + (q.explanation || '');
        });
        sb.target.disabled = true;
        $('#qr', el).textContent = `Score: ${score}/${Q.length} (${Math.round(100 * score / Q.length)}%)`;
        try {
          await api('/api/quiz/result', { method: 'POST', body: { topic, difficulty: diff, score, total: Q.length } });
        } catch (err) { toast(err.message); }
      };
    } catch (err) {
      $('#qa', el).innerHTML = `<span class="err">${esc(err.message)}</span>`;
    }
    b.disabled = false;
  };
};

views.planner = el => {
  const MSG = [
    [100, 'All done! I am so proud of you. 🎉'],
    [50, 'Over halfway. Keep going, you are doing great!'],
    [1, 'A good start. One task at a time.'],
    [0, 'A new day, a fresh start. Add your first task!']
  ];
  el.innerHTML = `
    <div class="card stack-sm">
      <div class="card-head">
        <h2>📅 Daily Planner</h2>
        <input type="date" id="pd" style="width:auto" value="${today()}">
      </div>
      <form id="pf" class="row">
        <input id="pt" style="flex:1" maxlength="200" placeholder="Add a task or study goal…" required>
        <button class="btn">Add</button>
      </form>
      <div class="bar2"><div id="pb" style="width:0"></div></div>
      <p id="pm" class="mut"></p>
      <div id="pl"></div>
    </div>`;
  const load = async () => {
    const t = await api('/api/tasks?day=' + $('#pd', el).value);
    const done = t.filter(x => x.done).length, pct = t.length ? Math.round(100 * done / t.length) : 0;
    $('#pb', el).style.width = pct + '%';
    $('#pm', el).textContent = `${done}/${t.length} complete · ` + MSG.find(m => pct >= m[0])[1];
    $('#pl', el).innerHTML = t.length
      ? t.map(x => `
        <div class="task ${x.done ? 'done' : ''}">
          <input type="checkbox" data-c="${x.id}" ${x.done ? 'checked' : ''}>
          <span>${esc(x.title)}</span>
          <button class="btn ghost sm" data-e="${x.id}">Edit</button>
          <button class="btn red sm" data-d="${x.id}">✕</button>
        </div>`).join('')
      : '<p class="mut">No tasks for this day.</p>';
    const run = (sel, fn) => el.querySelectorAll(sel).forEach(b => b.onclick = async () => {
      try { await fn(b); await load(); refreshStats(); } catch (e) { toast(e.message); }
    });
    run('[data-c]', b => api('/api/tasks/' + b.dataset.c, { method: 'PUT', body: { done: b.checked } }));
    run('[data-d]', b => api('/api/tasks/' + b.dataset.d, { method: 'DELETE' }));
    run('[data-e]', b => {
      const n = prompt('Edit task', b.previousElementSibling.textContent);
      return n && n.trim() ? api('/api/tasks/' + b.dataset.e, { method: 'PUT', body: { title: n } }) : null;
    });
  };
  $('#pd', el).onchange = load;
  $('#pf', el).onsubmit = async e => {
    e.preventDefault();
    try {
      await api('/api/tasks', { method: 'POST', body: { title: $('#pt', el).value, day: $('#pd', el).value } });
      $('#pt', el).value = '';
      await load();
      refreshStats();
    } catch (er) { toast(er.message); }
  };
  return load();
};

views.profile = async el => {
  const p = await api('/api/profile');
  document.body.dataset.name = p.name;
  document.body.dataset.avatar = p.avatar || '';
  syncTopAvatar();

  el.innerHTML = `
    <form class="card stack-sm" id="pf">
      <h2>👤 Your profile</h2>
      <div class="profile-photo">
        <div id="av-prev">${avatarMarkup(p.avatar, p.name, 'avatar-lg')}</div>
        <div class="avatar-meta">
          <div class="row">
            <input type="file" id="avf" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            <button type="button" class="btn ghost sm" id="av-up">${p.avatar ? 'Change photo' : 'Upload photo'}</button>
            <button type="button" class="btn red sm ${p.avatar ? '' : 'hide'}" id="av-del">Remove</button>
          </div>
          <span class="mut hint">PNG, JPG, GIF, or WEBP up to 2 MB</span>
        </div>
      </div>
      <div class="field">
        <label>Email</label>
        <input value="${esc(p.email)}" disabled>
      </div>
      <div class="field">
        <label for="n">Name</label>
        <input id="n" maxlength="60" value="${esc(p.name)}" required>
      </div>
      <div class="field">
        <label for="b">About you</label>
        <textarea id="b" maxlength="300" rows="3">${esc(p.bio)}</textarea>
      </div>
      <div class="field">
        <label for="g">Study goal (Mother will keep it in mind)</label>
        <input id="g" maxlength="200" value="${esc(p.goal)}">
      </div>
      <div><button class="btn">Save profile</button></div>
    </form>`;

  const setAvatarUI = url => {
    document.body.dataset.avatar = url || '';
    $('#av-prev', el).innerHTML = avatarMarkup(url, document.body.dataset.name, 'avatar-lg');
    $('#av-up', el).textContent = url ? 'Change photo' : 'Upload photo';
    $('#av-del', el).classList.toggle('hide', !url);
    syncTopAvatar();
  };

  $('#av-up', el).onclick = () => $('#avf', el).click();
  $('#avf', el).onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('avatar', file);
    $('#av-up', el).disabled = true;
    try {
      const r = await api('/api/profile/avatar', { method: 'POST', body: fd });
      setAvatarUI(r.avatar);
      toast('Profile photo updated');
    } catch (err) { toast(err.message); }
    e.target.value = '';
    $('#av-up', el).disabled = false;
  };
  $('#av-del', el).onclick = async () => {
    try {
      await api('/api/profile/avatar', { method: 'DELETE' });
      setAvatarUI('');
      toast('Profile photo removed');
    } catch (err) { toast(err.message); }
  };

  $('#pf', el).onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('/api/profile', { method: 'PUT', body: { name: $('#n', el).value, bio: $('#b', el).value, goal: $('#g', el).value } });
      document.body.dataset.name = r.name;
      setAvatarUI(r.avatar || '');
      toast('Profile saved');
      refreshStats();
    } catch (er) { toast(er.message); }
  };
};

views.settings = el => {
  const rate = localStorage.getItem('vrate') || 1, pitch = localStorage.getItem('vpitch') || 1;
  el.innerHTML = `
    <div class="card stack">
      <h2>⚙️ Settings</h2>
      <div class="stack-sm">
        <h3>Theme</h3>
        <div><button class="btn ghost" id="st">Switch light / dark</button></div>
      </div>
      <div class="stack-sm">
        <h3>Voice</h3>
        <div class="field">
          <label for="vr">Speaking speed</label>
          <input type="range" id="vr" min="0.6" max="1.4" step="0.1" value="${rate}">
        </div>
        <div class="field">
          <label for="vp">Voice pitch</label>
          <input type="range" id="vp" min="0.6" max="1.6" step="0.1" value="${pitch}">
        </div>
      </div>
      <div class="stack-sm">
        <h3>Your data</h3>
        <div class="row">
          <button class="btn ghost" id="ch">Clear all chat history</button>
          <button class="btn red" id="da">Delete my account</button>
        </div>
      </div>
    </div>`;
  $('#st', el).onclick = () => $('#theme').click();
  $('#vr', el).oninput = e => localStorage.setItem('vrate', e.target.value);
  $('#vp', el).oninput = e => localStorage.setItem('vpitch', e.target.value);
  $('#ch', el).onclick = async () => {
    if (confirm('Delete all chats and voice history?')) {
      try { await api('/api/history', { method: 'DELETE' }); toast('History cleared'); } catch (e) { toast(e.message); }
    }
  };
  $('#da', el).onclick = async () => {
    if (confirm('Permanently delete your account and all data?')) {
      try { await api('/api/account', { method: 'DELETE' }); location = '/'; } catch (e) { toast(e.message); }
    }
  };
};
