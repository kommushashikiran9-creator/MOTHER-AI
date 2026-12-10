// Shared helpers, routing, theme, notifications
const $ = (s, r = document) => r.querySelector(s);
const views = {};
const csrf = document.querySelector('meta[name=csrf]').content;
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

async function api(url, opt = {}) {
  const o = { method: opt.method || 'GET', headers: { 'X-CSRF': csrf } };
  if (opt.body instanceof FormData) {
    o.body = opt.body;
  } else if (opt.body) {
    o.headers['Content-Type'] = 'application/json';
    o.body = JSON.stringify(opt.body);
  }
  let r;
  try { r = await fetch(url, o); } catch (e) { throw new Error('Network error. Is the server running?'); }
  if (r.status === 401) { location = '/login'; throw new Error('Please log in again.'); }
  let d = {};
  try { d = await r.json(); } catch (e) {}
  if (!r.ok) throw new Error(d.error || 'Something went wrong.');
  return d;
}

// Safe mini-markdown: everything is HTML-escaped first
function md(t) {
  return esc(t).split('```').map((p, i) => i % 2
    ? '<pre><code>' + p.replace(/^[\w+#-]*\n/, '') + '</code></pre>'
    : p.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>')).join('');
}

function toast(m) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = m;
  document.body.appendChild(t); setTimeout(() => t.remove(), 3500);
}

function setNotifs(s) {
  const n = [];
  if (s.tasks_total - s.tasks_done > 0) n.push(`You have ${s.tasks_total - s.tasks_done} task(s) left today.`);
  if (!s.goal) n.push('Set a study goal in your Profile.');
  if (!s.quizzes) n.push('Take your first quiz to check your progress.');
  $('#badge').textContent = n.length || '';
  $('#notifs').innerHTML = n.length ? n.map(x => `<p>🔔 ${esc(x)}</p>`).join('') : '<p class="mut">You are all caught up. 💜</p>';
}
function avatarMarkup(url, name, cls) {
  const initial = esc((name || 'U').trim().charAt(0).toUpperCase() || 'U');
  const inner = url ? `<img src="${esc(url)}" alt="${esc(name || 'Profile')}">` : initial;
  return `<span class="${cls}">${inner}</span>`;
}

function syncTopAvatar() {
  const el = $('#top-av');
  if (!el) return;
  const name = document.body.dataset.name || 'User', url = document.body.dataset.avatar || '';
  el.innerHTML = `${avatarMarkup(url, name, 'avatar-sm')}<span>${esc(name)}</span>`;
}

const refreshStats = () => api('/api/stats?day=' + today()).then(s => { setNotifs(s); return s; });

function route() {
  const v = (location.hash || '#home').slice(1), f = views[v] || views.home;
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.v === (views[v] ? v : 'home')));
  $('#side').classList.remove('open');
  if (window.voiceStop) voiceStop();
  const m = $('#view');
  m.innerHTML = '<div class="card"><span class="dots"><i></i><i></i><i></i></span> Loading…</div>';
  Promise.resolve(f(m)).catch(e => { m.innerHTML = '<div class="card err">' + esc(e.message) + '</div>'; });
}

window.addEventListener('hashchange', route);
window.addEventListener('load', () => {
  $('#menu').onclick = () => $('#side').classList.toggle('open');
  $('#bell').onclick = () => $('#notifs').classList.toggle('hide');
  $('#theme').onclick = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); };
  $('#logout').onclick = async () => { await api('/logout', { method: 'POST' }); location = '/'; };
  syncTopAvatar();
  refreshStats().catch(() => {});
  route();
});
