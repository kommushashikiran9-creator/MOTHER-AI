import base64
import collections
import functools
import hashlib
import json
import os
import re
import secrets
import time
from datetime import date
from urllib.parse import urlencode

import requests
from dotenv import load_dotenv
from flask import Flask, abort, g, jsonify, redirect, render_template, request, session, url_for
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv(override=True)
from database import IntegrityError, init_db, q, x  # noqa: E402

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
IS_VERCEL = bool(os.getenv("VERCEL"))
app = Flask(
    __name__,
    template_folder=os.path.join(BASE_DIR, "templates"),
    static_folder=os.path.join(BASE_DIR, "static"),
)
app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1, x_host=1)
app.secret_key = os.getenv("SECRET_KEY") or secrets.token_hex(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=IS_VERCEL,
    PERMANENT_SESSION_LIFETIME=7 * 86400,
)
@app.teardown_appcontext
def close_db(exc):
    db = g.pop("_db", None)
    if db is not None:
        db.close()


NATIVE_VOICE_TAG = '<script src="/static/native-voice.js?v=2"></script>'


@app.after_request
def add_native_voice(resp):
    """Inject the Android-app voice bridge into every HTML page and allow mic use."""
    resp.headers.setdefault("Permissions-Policy", "microphone=(self), camera=()")
    if resp.status_code == 200 and resp.mimetype == "text/html" and not resp.direct_passthrough:
        html = resp.get_data(as_text=True)
        if "native-voice.js" not in html:
            new = re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + NATIVE_VOICE_TAG, html, count=1, flags=re.I)
            if new != html:
                resp.set_data(new)
    return resp
API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
FALLBACK_MODELS = ("gemini-3-flash-preview", "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.5-flash")
NO_THINK_MODELS = {"gemini-3-flash-preview"}
HTTP = requests.Session()
if API_KEY:
    HTTP.headers.update({"x-goog-api-key": API_KEY, "Connection": "keep-alive"})
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
AVATAR_DIR = os.path.join(app.root_path, "static", "images", "avatars")
AVATAR_PREFIX = "/static/images/avatars/"
MAX_AVATAR_BYTES = 2 * 1024 * 1024

BASE = ("You are MOTHER AI, a warm, wise, caring virtual mother who guides her son. Be encouraging, respectful and honest. "
        "You are an AI and not a replacement for real family, teachers or professionals. If the user seems in serious distress or danger, "
        "respond with care and encourage them to reach a trusted adult, local emergency number or a helpline. ")
PROMPTS = {
    "mother": BASE + "Give supportive, practical life advice and answer general questions.",
    "tutor": BASE + "Act as a patient teacher of Python, Java, C, C++, HTML, CSS, JavaScript and SQL. Use beginner-friendly language, "
             "short definitions, small example programs in code blocks, step-by-step explanations, and practice questions when asked.",
    "career": BASE + "Act as a career counsellor: suggest career paths, learning roadmaps, resume help, interview questions, skills and courses.",
    "coding": BASE + "Act as a coding mentor: write correct code in code blocks, debug errors, explain code line by line, solve DSA problems "
              "with optimized solutions and time/space complexity. Do not claim to have run the code.",
    "voice": BASE + "You are speaking aloud. Reply in 1-4 short spoken sentences of plain text: no markdown, no lists, no code blocks, no emojis.",
}


class AIError(Exception):
    pass


def _gemini_error_msg(r, model_name):
    """Build an accurate user-facing error message from a failed Gemini response."""
    msg = ""
    try:
        msg = r.json().get("error", {}).get("message", "")
    except ValueError:
        pass
    if r.status_code in (401, 403) or (r.status_code == 400 and "api key" in msg.lower()):
        return "Invalid Gemini API key. Check GEMINI_API_KEY in your .env file."
    if r.status_code == 404:
        return f"Gemini model '{model_name}' was not found. Check GEMINI_MODEL in your .env file."
    if r.status_code == 429:
        return "Gemini rate limit reached. Wait a moment and try again."
    if r.status_code == 503:
        return "Gemini is currently experiencing high demand. Please try again in a moment."
    return f"Gemini error {r.status_code}: {msg}" if msg else f"Gemini error {r.status_code}."


def gemini(system, contents, json_mode=False):
    if not API_KEY:
        raise AIError("Gemini API key is not set. Add GEMINI_API_KEY to your .env file and restart the server.")
    base_body = {"system_instruction": {"parts": [{"text": system}]}, "contents": contents}

    models = list(dict.fromkeys([MODEL, *FALLBACK_MODELS]))
    r = None
    last_model = MODEL
    timed_out = False
    for idx, model_name in enumerate(models):
        last_model = model_name
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
        body = dict(base_body)
        gen_cfg = {}
        if json_mode:
            gen_cfg["responseMimeType"] = "application/json"
        if model_name in NO_THINK_MODELS:
            gen_cfg["thinkingConfig"] = {"thinkingBudget": 0}
        if gen_cfg:
            body["generationConfig"] = gen_cfg

        try:
            r = HTTP.post(url, json=body, timeout=(5, 18))
        except requests.Timeout:
            timed_out = True
            if idx < len(models) - 1:
                continue
            raise AIError("Gemini took too long to respond. Please try again.")
        except requests.RequestException:
            if idx < len(models) - 1:
                continue
            raise AIError("Could not reach Gemini. Check your internet connection.")

        if r.status_code == 200:
            try:
                return r.json()["candidates"][0]["content"]["parts"][0]["text"]
            except (KeyError, IndexError, ValueError):
                raise AIError("Gemini returned no answer (it may have been blocked). Try rephrasing.")

        # Switch immediately to the next fallback model on transient errors or unavailable model
        if r.status_code in (404, 429, 500, 503) and idx < len(models) - 1:
            continue
        break

    if r is None:
        raise AIError("Gemini took too long to respond. Please try again." if timed_out else "Could not reach Gemini.")
    raise AIError(_gemini_error_msg(r, last_model))


def clean(v, n):
    return str(v or "").strip()[:n]


hits = collections.defaultdict(list)


def limited(key, n=20):
    now = time.time()
    hits[key] = [t for t in hits[key] if now - t < 60]
    if len(hits[key]) >= n:
        return True
    hits[key].append(now)
    return False


def login_required(f):
    @functools.wraps(f)
    def wrapper(*a, **k):
        uid = session.get("uid")
        if not uid or not q("SELECT id FROM users WHERE id=?", (uid,), one=True):
            session.clear()
            if request.path.startswith("/api/"):
                return jsonify(error="Please log in again."), 401
            return redirect(url_for("login"))
        return f(*a, **k)
    return wrapper


@app.before_request
def csrf():
    if "csrf" not in session:
        session["csrf"] = secrets.token_hex(16)
    if request.method in ("POST", "PUT", "DELETE"):
        t = request.headers.get("X-CSRF") or request.form.get("csrf") or ""
        if not secrets.compare_digest(t, session["csrf"]):
            if request.path.startswith("/api/"):
                return jsonify(error="Session expired. Refresh the page."), 400
            abort(400)


@app.context_processor
def inject():
    return {"csrf": session.get("csrf", "")}


# ---------- pages & auth ----------
@app.route("/")
def index():
    return render_template("index.html")


@app.route("/register", methods=["GET", "POST"])
def register():
    err = None
    if request.method == "POST":
        name, email, pw = clean(request.form.get("name"), 60), clean(request.form.get("email"), 120).lower(), request.form.get("password", "")
        if not name or not EMAIL.match(email):
            err = "Enter your name and a valid email address."
        elif len(pw) < 8:
            err = "Password must be at least 8 characters."
        else:
            try:
                uid = x("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)", (name, email, generate_password_hash(pw)))
                session.clear()
                session["uid"] = uid
                session.permanent = True
                return redirect(url_for("dashboard"))
            except IntegrityError:
                err = "That email is already registered."
    return render_template("register.html", error=err)


@app.route("/login", methods=["GET", "POST"])
def login():
    err = session.pop("auth_err", None)
    if request.method == "POST":
        if limited("ip" + str(request.remote_addr), 10):
            return render_template("login.html", mode="login", error="Too many attempts. Wait a minute."), 429
        u = q("SELECT * FROM users WHERE email=?", (clean(request.form.get("email"), 120).lower(),), one=True)
        if u and check_password_hash(u["password_hash"], request.form.get("password", "")):
            session.clear()
            session["uid"] = u["id"]
            session.permanent = True
            return redirect(url_for("dashboard"))
        err = "Incorrect email or password."
    return render_template("login.html", mode="login", error=err)


OAUTH_PROVIDERS = {
    "google": {
        "label": "Google",
        "id_env": "GOOGLE_CLIENT_ID",
        "secret_env": "GOOGLE_CLIENT_SECRET",
        "auth_url": "https://accounts.google.com/o/oauth2/v2/auth",
        "token_url": "https://oauth2.googleapis.com/token",
        "scope": "openid email profile",
        "userinfo_url": "https://openidconnect.googleapis.com/v1/userinfo",
    },
    "github": {
        "label": "GitHub",
        "id_env": "GITHUB_CLIENT_ID",
        "secret_env": "GITHUB_CLIENT_SECRET",
        "auth_url": "https://github.com/login/oauth/authorize",
        "token_url": "https://github.com/login/oauth/access_token",
        "scope": "read:user user:email",
        "userinfo_url": "https://api.github.com/user",
    },
    "microsoft": {
        "label": "Microsoft",
        "id_env": "MICROSOFT_CLIENT_ID",
        "secret_env": "MICROSOFT_CLIENT_SECRET",
        "auth_url": "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        "token_url": "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        "scope": "openid email profile User.Read",
        "userinfo_url": "https://graph.microsoft.com/oidc/userinfo",
    },
}


def _oauth_fail(msg):
    session["auth_err"] = msg
    return redirect(url_for("login"))


def _fetch_oauth_profile(provider, cfg, token):
    """Fetch (email, name, avatar_url) from an OAuth provider."""
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    u_resp = requests.get(cfg["userinfo_url"], headers=headers, timeout=15)
    if u_resp.status_code != 200:
        return None, None, ""
    info = u_resp.json()
    avatar_url = ""
    if provider == "google":
        if info.get("email_verified") is False:
            return None, None, ""
        email = (info.get("email") or "").strip().lower()
        name = clean(info.get("name") or email.split("@")[0], 60)
        pic = info.get("picture") or ""
        if pic.startswith("https://"):
            avatar_url = pic
        return email, name, avatar_url
    if provider == "github":
        email = ""
        e_resp = requests.get("https://api.github.com/user/emails", headers=headers, timeout=15)
        if e_resp.status_code == 200:
            emails = e_resp.json() or []
            picked = next((e for e in emails if e.get("primary") and e.get("verified")), None) or next(
                (e for e in emails if e.get("verified")), None
            )
            if picked:
                email = (picked.get("email") or "").strip().lower()
        if not email:
            email = (info.get("email") or "").strip().lower()
        name = clean(info.get("name") or info.get("login") or email.split("@")[0], 60)
        pic = info.get("avatar_url") or ""
        if pic.startswith("https://"):
            avatar_url = pic
        return email, name, avatar_url
    email = (info.get("email") or info.get("preferred_username") or "").strip().lower()
    name = clean(info.get("name") or email.split("@")[0], 60)
    return email, name, ""


@app.route("/auth/<provider>")
def oauth_start(provider):
    cfg = OAUTH_PROVIDERS.get(provider)
    if not cfg:
        abort(404)
    cid = os.getenv(cfg["id_env"], "").strip()
    csec = os.getenv(cfg["secret_env"], "").strip()
    if not cid or not csec:
        return _oauth_fail(f"{cfg['label']} sign-in is not configured yet. Add {cfg['id_env']} and {cfg['secret_env']} to your environment variables.")
    state = secrets.token_urlsafe(24)
    session["oauth_state"] = state
    session["oauth_provider"] = provider
    params = {
        "client_id": cid,
        "redirect_uri": url_for("oauth_callback", provider=provider, _external=True),
        "response_type": "code",
        "scope": cfg["scope"],
        "state": state,
    }
    if provider == "google":
        params["prompt"] = "select_account"
    return redirect(f"{cfg['auth_url']}?{urlencode(params)}")


@app.route("/auth/<provider>/callback")
def oauth_callback(provider):
    cfg = OAUTH_PROVIDERS.get(provider)
    if not cfg:
        abort(404)
    if request.args.get("error"):
        return _oauth_fail(f"{cfg['label']} sign-in was cancelled or denied.")
    state = request.args.get("state", "")
    expected = session.pop("oauth_state", None)
    expected_prov = session.pop("oauth_provider", None)
    if not state or not expected or not secrets.compare_digest(state, expected) or expected_prov != provider:
        return _oauth_fail("Invalid sign-in session. Please try again.")
    code = request.args.get("code", "")
    cid = os.getenv(cfg["id_env"], "").strip()
    csec = os.getenv(cfg["secret_env"], "").strip()
    if not code or not cid or not csec:
        return _oauth_fail(f"{cfg['label']} sign-in could not be completed.")

    try:
        tok_resp = requests.post(
            cfg["token_url"],
            headers={"Accept": "application/json"},
            data={
                "client_id": cid,
                "client_secret": csec,
                "code": code,
                "redirect_uri": url_for("oauth_callback", provider=provider, _external=True),
                "grant_type": "authorization_code",
            },
            timeout=15,
        )
        token = tok_resp.json().get("access_token") if tok_resp.status_code == 200 else None
        if not token:
            return _oauth_fail(f"Could not verify {cfg['label']} token. Please try again.")
        email, name, avatar_url = _fetch_oauth_profile(provider, cfg, token)
    except requests.RequestException:
        return _oauth_fail(f"Could not reach {cfg['label']}. Please try again.")

    if not email or not EMAIL.match(email):
        return _oauth_fail(f"No verified email address was returned by {cfg['label']}.")

    u = q("SELECT id,avatar FROM users WHERE email=?", (email,), one=True)
    if u:
        uid = u["id"]
        if avatar_url and not u["avatar"]:
            x("UPDATE users SET avatar=? WHERE id=?", (avatar_url, uid))
    else:
        pw_hash = generate_password_hash(secrets.token_urlsafe(32))
        uid = x("INSERT INTO users(name,email,password_hash,avatar) VALUES(?,?,?,?)", (name or "User", email, pw_hash, avatar_url))

    session.clear()
    session["uid"] = uid
    session.permanent = True
    return redirect(url_for("dashboard"))


@app.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify(ok=True)


@app.route("/forgot", methods=["GET", "POST"])
def forgot():
    msg = None
    if request.method == "POST":
        u = q("SELECT id,email FROM users WHERE email=?", (clean(request.form.get("email"), 120).lower(),), one=True)
        if u:
            tok = secrets.token_urlsafe(32)
            x("INSERT INTO resets(token_hash,user_id,expires) VALUES(?,?,?)", (hashlib.sha256(tok.encode()).hexdigest(), u["id"], time.time() + 1800))
            print(f"\n[PASSWORD RESET] Link for {u['email']}: {request.host_url}reset/{tok}\n", flush=True)
        msg = "If that email is registered, a reset link was printed in the server terminal (no email service is configured)."
    return render_template("login.html", mode="forgot", message=msg)


@app.route("/reset/<tok>", methods=["GET", "POST"])
def reset(tok):
    h = hashlib.sha256(tok.encode()).hexdigest()
    r = q("SELECT * FROM resets WHERE token_hash=? AND used=0 AND expires>?", (h, time.time()), one=True)
    if not r:
        return render_template("login.html", mode="login", error="This reset link is invalid or expired."), 400
    if request.method == "POST":
        pw = request.form.get("password", "")
        if len(pw) < 8:
            return render_template("login.html", mode="reset", error="Password must be at least 8 characters.")
        x("UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(pw), r["user_id"]))
        x("UPDATE resets SET used=1 WHERE token_hash=?", (h,))
        return render_template("login.html", mode="login", message="Password updated. Please log in.")
    return render_template("login.html", mode="reset")


@app.route("/dashboard")
@login_required
def dashboard():
    return render_template("dashboard.html", user=q("SELECT name,email,avatar FROM users WHERE id=?", (session["uid"],), one=True))


# ---------- AI chat ----------
@app.route("/api/chat", methods=["POST"])
@login_required
def chat():
    d, uid = request.get_json(silent=True) or {}, session["uid"]
    feat, msg, cid = d.get("feature"), clean(d.get("message"), 4000), d.get("conversation_id")
    if feat not in PROMPTS or not msg:
        return jsonify(error="Please type a message."), 400
    if limited(uid):
        return jsonify(error="Too many requests. Wait a minute and try again."), 429
    hist = []
    if cid:
        if not q("SELECT id FROM conversations WHERE id=? AND user_id=? AND feature=?", (cid, uid, feat), one=True):
            return jsonify(error="Conversation not found."), 404
        hist = q("SELECT role,content FROM messages WHERE conv_id=? ORDER BY id DESC LIMIT 12", (cid,))[::-1]
    contents = [{"role": m["role"], "parts": [{"text": m["content"]}]} for m in hist] + [{"role": "user", "parts": [{"text": msg}]}]
    u = q("SELECT name,goal FROM users WHERE id=?", (uid,), one=True)
    ctx = f" The user's name is {u['name']}." + (f" Their goal: {u['goal']}." if u["goal"] else "")
    try:
        reply = gemini(PROMPTS[feat] + ctx, contents)
    except AIError as e:
        return jsonify(error=str(e)), 502
    if not cid:
        cid = x("INSERT INTO conversations(user_id,feature,title) VALUES(?,?,?)", (uid, feat, msg[:50]))
    x("INSERT INTO messages(conv_id,role,content) VALUES(?,?,?)", (cid, "user", msg))
    x("INSERT INTO messages(conv_id,role,content) VALUES(?,?,?)", (cid, "model", reply))
    return jsonify(reply=reply, conversation_id=cid)


@app.route("/api/conversations")
@login_required
def conv_list():
    return jsonify(q("SELECT id,title FROM conversations WHERE user_id=? AND feature=? ORDER BY id DESC LIMIT 30",
                     (session["uid"], request.args.get("feature", ""))))


@app.route("/api/conversations/<int:cid>", methods=["GET", "DELETE"])
@login_required
def conv_one(cid):
    if not q("SELECT id FROM conversations WHERE id=? AND user_id=?", (cid, session["uid"]), one=True):
        return jsonify(error="Conversation not found."), 404
    if request.method == "DELETE":
        x("DELETE FROM conversations WHERE id=?", (cid,))
        return jsonify(ok=True)
    return jsonify(q("SELECT role,content FROM messages WHERE conv_id=? ORDER BY id", (cid,)))


# ---------- notes ----------
STYLES = {"short": "concise bullet-point notes", "detailed": "detailed, well-organized notes with headings and examples",
          "summary": "a clear summary of the following text", "exam": "15 important examination questions with brief model answers"}


@app.route("/api/notes/generate", methods=["POST"])
@login_required
def notes_gen():
    d = request.get_json(silent=True) or {}
    text, style = clean(d.get("text"), 6000), d.get("style")
    if not text or style not in STYLES:
        return jsonify(error="Enter a topic or text and choose a style."), 400
    if limited(session["uid"]):
        return jsonify(error="Too many requests. Wait a minute."), 429
    try:
        return jsonify(content=gemini(BASE, [{"role": "user", "parts": [{"text": f"Write {STYLES[style]} for: {text}"}]}]))
    except AIError as e:
        return jsonify(error=str(e)), 502


@app.route("/api/notes", methods=["GET", "POST"])
@login_required
def notes():
    uid = session["uid"]
    if request.method == "POST":
        d = request.get_json(silent=True) or {}
        title, content = clean(d.get("title"), 100), clean(d.get("content"), 20000)
        if not title or not content:
            return jsonify(error="A title and content are required."), 400
        return jsonify(id=x("INSERT INTO notes(user_id,title,content) VALUES(?,?,?)", (uid, title, content)))
    return jsonify(q("SELECT id,title,content FROM notes WHERE user_id=? ORDER BY id DESC", (uid,)))


@app.route("/api/notes/<int:nid>", methods=["DELETE"])
@login_required
def note_del(nid):
    x("DELETE FROM notes WHERE id=? AND user_id=?", (nid, session["uid"]))
    return jsonify(ok=True)


# ---------- quiz ----------
def valid_quiz(data):
    return isinstance(data, list) and data and all(
        isinstance(i, dict) and isinstance(i.get("q"), str) and isinstance(i.get("options"), list) and len(i["options"]) == 4
        and isinstance(i.get("answer"), int) and 0 <= i["answer"] <= 3 for i in data)


@app.route("/api/quiz/generate", methods=["POST"])
@login_required
def quiz_gen():
    d = request.get_json(silent=True) or {}
    topic, diff = clean(d.get("topic"), 200), d.get("difficulty")
    try:
        n = max(3, min(10, int(d.get("count", 5))))
    except (TypeError, ValueError):
        n = 5
    if not topic or diff not in ("easy", "medium", "hard"):
        return jsonify(error="Enter a topic and choose a difficulty."), 400
    if limited(session["uid"]):
        return jsonify(error="Too many requests. Wait a minute."), 429
    prompt = (f'Create {n} {diff} multiple-choice questions about "{topic}". Return ONLY a JSON array like '
              '[{"q":"question","options":["a","b","c","d"],"answer":0,"explanation":"why"}] with exactly 4 options and answer as the 0-based index.')
    for _ in range(2):
        try:
            data = json.loads(gemini(BASE, [{"role": "user", "parts": [{"text": prompt}]}], json_mode=True))
        except AIError as e:
            return jsonify(error=str(e)), 502
        except ValueError:
            continue
        if valid_quiz(data):
            return jsonify(questions=data)
    return jsonify(error="The AI returned an unreadable quiz. Please try again."), 502


@app.route("/api/quiz/result", methods=["POST"])
@login_required
def quiz_result():
    d = request.get_json(silent=True) or {}
    try:
        score, total = int(d.get("score")), int(d.get("total"))
    except (TypeError, ValueError):
        return jsonify(error="Invalid result."), 400
    if not (0 <= score <= total <= 10):
        return jsonify(error="Invalid result."), 400
    x("INSERT INTO quiz_results(user_id,topic,difficulty,score,total) VALUES(?,?,?,?,?)",
      (session["uid"], clean(d.get("topic"), 200), clean(d.get("difficulty"), 10), score, total))
    return jsonify(ok=True)


# ---------- planner ----------
def valid_day(s):
    try:
        return date.fromisoformat(s).isoformat()
    except (TypeError, ValueError):
        return None


@app.route("/api/tasks", methods=["GET", "POST"])
@login_required
def tasks():
    uid = session["uid"]
    if request.method == "POST":
        d = request.get_json(silent=True) or {}
        title, day = clean(d.get("title"), 200), valid_day(d.get("day"))
        if not title or not day:
            return jsonify(error="Enter a task and a valid date."), 400
        return jsonify(id=x("INSERT INTO tasks(user_id,title,day) VALUES(?,?,?)", (uid, title, day)))
    day = valid_day(request.args.get("day"))
    if not day:
        return jsonify(error="Invalid date."), 400
    return jsonify(q("SELECT id,title,done FROM tasks WHERE user_id=? AND day=? ORDER BY id", (uid, day)))


@app.route("/api/tasks/<int:tid>", methods=["PUT", "DELETE"])
@login_required
def task_one(tid):
    uid = session["uid"]
    if request.method == "DELETE":
        x("DELETE FROM tasks WHERE id=? AND user_id=?", (tid, uid))
        return jsonify(ok=True)
    d = request.get_json(silent=True) or {}
    if "done" in d:
        x("UPDATE tasks SET done=? WHERE id=? AND user_id=?", (1 if d["done"] else 0, tid, uid))
    if clean(d.get("title"), 200):
        x("UPDATE tasks SET title=? WHERE id=? AND user_id=?", (clean(d["title"], 200), tid, uid))
    return jsonify(ok=True)


# ---------- stats, profile, settings ----------
@app.route("/api/stats")
@login_required
def stats():
    uid, day = session["uid"], valid_day(request.args.get("day")) or date.today().isoformat()
    t = q("SELECT COUNT(*) total, COALESCE(SUM(done),0) done FROM tasks WHERE user_id=? AND day=?", (uid, day), one=True)
    qz = q("SELECT COUNT(*) n, COALESCE(SUM(score),0) s, COALESCE(SUM(total),0) t FROM quiz_results WHERE user_id=?", (uid,), one=True)
    recent = q("""SELECT text FROM (
        SELECT 'Chat: '||title AS text, created_at FROM conversations WHERE user_id=?
        UNION ALL SELECT 'Note: '||title, created_at FROM notes WHERE user_id=?
        UNION ALL SELECT 'Quiz: '||topic||' ('||CAST(score AS TEXT)||'/'||CAST(total AS TEXT)||')', created_at FROM quiz_results WHERE user_id=?) AS activity
        ORDER BY created_at DESC LIMIT 6""", (uid, uid, uid))
    return jsonify(tasks_total=t["total"], tasks_done=t["done"], quizzes=qz["n"], quiz_avg=round(100 * qz["s"] / qz["t"]) if qz["t"] else None,
                   notes=q("SELECT COUNT(*) n FROM notes WHERE user_id=?", (uid,), one=True)["n"],
                   goal=q("SELECT goal FROM users WHERE id=?", (uid,), one=True)["goal"], recent=[r["text"] for r in recent])


def detect_image_ext(data):
    """Return a safe image extension if data matches PNG, JPEG, GIF, or WEBP."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def remove_avatar_file(avatar_url):
    """Delete a stored user avatar file if it lives inside AVATAR_DIR."""
    if not avatar_url or not avatar_url.startswith(AVATAR_PREFIX):
        return
    name = os.path.basename(avatar_url)
    path = os.path.join(AVATAR_DIR, name)
    if os.path.isfile(path):
        try:
            os.remove(path)
        except OSError:
            pass


@app.route("/api/profile", methods=["GET", "PUT"])
@login_required
def profile():
    uid = session["uid"]
    if request.method == "PUT":
        d = request.get_json(silent=True) or {}
        name = clean(d.get("name"), 60)
        if not name:
            return jsonify(error="Name cannot be empty."), 400
        x("UPDATE users SET name=?,bio=?,goal=? WHERE id=?", (name, clean(d.get("bio"), 300), clean(d.get("goal"), 200), uid))
    return jsonify(q("SELECT name,email,bio,goal,avatar FROM users WHERE id=?", (uid,), one=True))


@app.route("/api/profile/avatar", methods=["POST", "DELETE"])
@login_required
def profile_avatar():
    uid = session["uid"]
    u = q("SELECT avatar FROM users WHERE id=?", (uid,), one=True)
    if request.method == "DELETE":
        if u and u["avatar"]:
            remove_avatar_file(u["avatar"])
            x("UPDATE users SET avatar='' WHERE id=?", (uid,))
        return jsonify(avatar="")

    f = request.files.get("avatar")
    if not f or not f.filename:
        return jsonify(error="Choose an image file first."), 400
    data = f.read(MAX_AVATAR_BYTES + 1)
    if not data:
        return jsonify(error="Uploaded file is empty."), 400
    if len(data) > MAX_AVATAR_BYTES:
        return jsonify(error="Image must be 2 MB or smaller."), 400
    ext = detect_image_ext(data)
    if not ext:
        return jsonify(error="Only PNG, JPG, GIF, or WEBP images are supported."), 400

    if IS_VERCEL:
        mime = "jpeg" if ext == "jpg" else ext
        avatar_url = f"data:image/{mime};base64,{base64.b64encode(data).decode('ascii')}"
    else:
        os.makedirs(AVATAR_DIR, exist_ok=True)
        filename = f"{uid}_{secrets.token_hex(8)}.{ext}"
        with open(os.path.join(AVATAR_DIR, filename), "wb") as out:
            out.write(data)
        if u and u["avatar"]:
            remove_avatar_file(u["avatar"])
        avatar_url = AVATAR_PREFIX + filename
    x("UPDATE users SET avatar=? WHERE id=?", (avatar_url, uid))
    return jsonify(avatar=avatar_url)


@app.route("/api/friends", methods=["GET", "POST"])
@login_required
def friends():
    uid = session["uid"]
    if request.method == "POST":
        d = request.get_json(silent=True) or {}
        name = clean(d.get("name"), 60)
        contact = clean(d.get("contact"), 120)
        channel = d.get("channel") if d.get("channel") in ("inapp", "whatsapp", "email") else "inapp"
        if not name:
            return jsonify(error="Enter your friend's name."), 400
        fid = x("INSERT INTO friends(user_id,name,contact,channel) VALUES(?,?,?,?)", (uid, name, contact, channel))
        return jsonify(id=fid, name=name, contact=contact, channel=channel)
    return jsonify(q("SELECT id,name,contact,channel FROM friends WHERE user_id=? ORDER BY LOWER(name)", (uid,)))


@app.route("/api/friends/<int:fid>", methods=["DELETE"])
@login_required
def friend_del(fid):
    x("DELETE FROM friends WHERE id=? AND user_id=?", (fid, session["uid"]))
    return jsonify(ok=True)


@app.route("/api/friend-messages", methods=["GET", "POST"])
@login_required
def friend_messages():
    uid = session["uid"]
    if request.method == "POST":
        d = request.get_json(silent=True) or {}
        recipient = clean(d.get("recipient"), 60)
        msg = clean(d.get("message"), 1000)
        if not recipient or not msg:
            return jsonify(error="Enter both a friend name and a message."), 400
        match = q("SELECT name,contact,channel FROM friends WHERE user_id=? AND LOWER(name)=LOWER(?)", (uid, recipient), one=True)
        contact = clean(d.get("contact"), 120) or (match["contact"] if match else "")
        req_ch = d.get("channel")
        channel = req_ch if req_ch in ("inapp", "whatsapp", "email") else (match["channel"] if match else "inapp")
        rname = match["name"] if match else recipient
        mid = x("INSERT INTO friend_messages(user_id,recipient_name,contact,message,channel) VALUES(?,?,?,?,?)",
                (uid, rname, contact, msg, channel))
        return jsonify(id=mid, recipient_name=rname, contact=contact, message=msg, channel=channel)

    me = q("SELECT email FROM users WHERE id=?", (uid,), one=True)
    my_email = (me["email"] if me else "").lower()
    sent = q("""SELECT id, recipient_name, contact, message, channel, created_at, 'sent' AS direction, '' AS sender_name
                FROM friend_messages WHERE user_id=? ORDER BY id DESC LIMIT 20""", (uid,))
    inbox = q("""SELECT fm.id, fm.recipient_name, fm.contact, fm.message, fm.channel, fm.created_at, 'received' AS direction, u.name AS sender_name
                 FROM friend_messages fm JOIN users u ON u.id = fm.user_id
                 WHERE LOWER(fm.contact)=? AND fm.user_id!=? ORDER BY fm.id DESC LIMIT 20""", (my_email, uid)) if my_email else []
    combined = sorted(sent + inbox, key=lambda r: (r["created_at"], r["id"]), reverse=True)[:25]
    return jsonify(combined)


@app.route("/api/history", methods=["DELETE"])
@login_required
def clear_history():
    x("DELETE FROM conversations WHERE user_id=?", (session["uid"],))
    return jsonify(ok=True)


@app.route("/api/account", methods=["DELETE"])
@login_required
def delete_account():
    uid = session["uid"]
    u = q("SELECT avatar FROM users WHERE id=?", (uid,), one=True)
    if u and u["avatar"]:
        remove_avatar_file(u["avatar"])
    x("DELETE FROM users WHERE id=?", (uid,))
    session.clear()
    return jsonify(ok=True)


if os.getenv("SKIP_INIT_DB") != "1":
    init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)