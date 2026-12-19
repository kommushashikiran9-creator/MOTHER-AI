from flask import g, has_request_context
import os
import sqlite3
import tempfile

from dotenv import load_dotenv

load_dotenv(override=True)
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATABASE_URL = (os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL") or "").strip()
USE_PG = DATABASE_URL.startswith(("postgres://", "postgresql://"))

if USE_PG:
    import psycopg
    from psycopg.rows import dict_row

    IntegrityError = (sqlite3.IntegrityError, psycopg.IntegrityError)
else:
    psycopg = None
    dict_row = None
    IntegrityError = (sqlite3.IntegrityError,)

DB_PATH = (
    os.path.join(tempfile.gettempdir(), "mother_ai.db")
    if os.getenv("VERCEL")
    else os.path.join(BASE_DIR, "database", "mother_ai.db")
)

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, bio TEXT DEFAULT '', goal TEXT DEFAULT '', avatar TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS conversations(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature TEXT NOT NULL, title TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, conv_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, day TEXT NOT NULL, done INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS quiz_results(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic TEXT, difficulty TEXT, score INTEGER, total INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS resets(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires REAL, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS friends(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, contact TEXT DEFAULT '', channel TEXT DEFAULT 'inapp', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS friend_messages(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_name TEXT NOT NULL, contact TEXT DEFAULT '', message TEXT NOT NULL, channel TEXT DEFAULT 'inapp',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
"""

PG_SCHEMA = """
CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, bio TEXT DEFAULT '', goal TEXT DEFAULT '', avatar TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS conversations(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feature TEXT NOT NULL, title TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS messages(id SERIAL PRIMARY KEY, conv_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS notes(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tasks(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, day TEXT NOT NULL, done INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS quiz_results(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic TEXT, difficulty TEXT, score INTEGER, total INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS resets(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires DOUBLE PRECISION, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS friends(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, contact TEXT DEFAULT '', channel TEXT DEFAULT 'inapp', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS friend_messages(id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_name TEXT NOT NULL, contact TEXT DEFAULT '', message TEXT NOT NULL, channel TEXT DEFAULT 'inapp',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
"""

SERIAL_TABLES = ("users", "conversations", "messages", "notes", "tasks", "quiz_results", "friends", "friend_messages")


def _pg_sql(sql):
    """Translate '?' placeholders to psycopg '%s' placeholders."""
    return sql.replace("?", "%s")


def _connect():
    if USE_PG:
        return psycopg.connect(DATABASE_URL, row_factory=dict_row, autocommit=True)
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def get_db():
    if USE_PG and has_request_context():
        db = g.get("_db")
        if db is None or db.closed:
            db = g._db = _connect()
        return db
    return _connect()


def _release(db):
    # Keep the connection open for the rest of the request on Postgres
    if not (USE_PG and has_request_context()):
        db.close()


def q(sql, args=(), one=False):
    db = get_db()
    try:
        if USE_PG:
            with db.cursor() as cur:
                cur.execute(_pg_sql(sql), args)
                rows = cur.fetchall()
        else:
            rows = [dict(r) for r in db.execute(sql, args).fetchall()]
        return (rows[0] if rows else None) if one else rows
    finally:
        _release(db)


def x(sql, args=()):
    db = get_db()
    try:
        if USE_PG:
            pg_sql = _pg_sql(sql)
            returning_id = (
                pg_sql.lstrip().upper().startswith("INSERT ")
                and "RETURNING" not in pg_sql.upper()
                and any(f"INTO {t}" in pg_sql for t in SERIAL_TABLES)
            )
            if returning_id:
                pg_sql += " RETURNING id"
            with db.cursor() as cur:
                cur.execute(pg_sql, args)
                last = cur.fetchone()["id"] if returning_id else None
            db.commit()
            return last
        cur = db.execute(sql, args)
        db.commit()
        return cur.lastrowid
    finally:
        _release(db)


def init_db():
    if USE_PG:
        conn = get_db()
        try:
            with conn.cursor() as cur:
                for stmt in PG_SCHEMA.strip().split(";"):
                    s = stmt.strip()
                    if s:
                        cur.execute(s)
                cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT DEFAULT ''")
            conn.commit()
        finally:
            conn.close()
        return

    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = get_db()
    try:
        try:
            conn.execute("PRAGMA journal_mode=WAL")
        except sqlite3.OperationalError:
            pass
        conn.executescript(SQLITE_SCHEMA)
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "avatar" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN avatar TEXT DEFAULT ''")
        conn.commit()
    finally:
        conn.close()
