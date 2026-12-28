"""smolback — a tiny stateful backend for small GH Pages toys.

Small, typed REST surface over SQLite. No raw SQL on the wire. CORS + Origin
locked to the allowed front-end origin(s). Hard 1 GiB cap on the DB.
"""
import os
import re
import sqlite3
import threading

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

import pm

DB_PATH = os.environ.get("SMOLBACK_DB", "/opt/smolback/data/smol.db")
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.environ.get("SMOLBACK_ORIGINS", "https://ziemghost.github.io").split(",")
    if o.strip()
]

PAGE_SIZE = 4096
MAX_PAGES = (1 * 1024 * 1024 * 1024) // PAGE_SIZE  # hard ~1 GiB ceiling
NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# Sane bounds for the Nikolas late-tracker (epoch milliseconds).
TS_MIN_MS = 1_000_000_000_000   # ~2001
TS_MAX_MS = 4_000_000_000_000   # ~2096
MAX_LATE_MS = 30 * 24 * 60 * 60 * 1000  # cap a single lateness at 30 days

_lock = threading.Lock()


def connect():
    con = sqlite3.connect(DB_PATH, timeout=5)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute(f"PRAGMA max_page_count={MAX_PAGES}")
    return con


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    con = connect()
    con.execute(
        "CREATE TABLE IF NOT EXISTS counters ("
        "  name TEXT PRIMARY KEY,"
        "  value INTEGER NOT NULL DEFAULT 0,"
        "  created_at TEXT"
        ")"
    )
    con.execute(
        "CREATE TABLE IF NOT EXISTS nikolas_late ("
        "  id INTEGER PRIMARY KEY AUTOINCREMENT,"
        "  expected_ms INTEGER NOT NULL,"
        "  arrived_ms INTEGER NOT NULL,"
        "  late_ms INTEGER NOT NULL,"
        "  created_at TEXT NOT NULL DEFAULT (datetime('now'))"
        ")"
    )
    con.execute(
        "CREATE TABLE IF NOT EXISTS counter_clicks ("
        "  id INTEGER PRIMARY KEY AUTOINCREMENT,"
        "  counter_name TEXT NOT NULL,"
        "  clicked_at TEXT NOT NULL"
        ")"
    )
    con.execute(
        "CREATE TABLE IF NOT EXISTS checklist ("
        "  name TEXT NOT NULL,"
        "  item TEXT NOT NULL,"
        "  checked INTEGER NOT NULL,"
        "  updated_at TEXT NOT NULL DEFAULT (datetime('now')),"
        "  PRIMARY KEY (name, item)"
        ")"
    )
    con.execute(
        "CREATE TABLE IF NOT EXISTS practice_log ("
        "  id TEXT PRIMARY KEY,"
        "  unit TEXT NOT NULL,"
        "  started_ms INTEGER NOT NULL,"
        "  ended_ms INTEGER NOT NULL,"
        "  created_at TEXT NOT NULL DEFAULT (datetime('now'))"
        ")"
    )
    con.commit()
    pm.init(con)
    con.close()


init_db()

app = FastAPI(title="smolback", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    max_age=86400,
)


def enforce_origin(request: Request):
    # Browsers always send Origin on cross-site requests; reject anything not
    # on the allowlist. (Spoofable by non-browsers — fine for small toys.)
    origin = request.headers.get("origin")
    if origin is not None and origin not in ALLOWED_ORIGINS:
        raise HTTPException(status_code=403, detail="origin not allowed")


pm.connect, pm.lock, pm.enforce_origin = connect, _lock, enforce_origin
app.include_router(pm.router)


def valid_name(name: str):
    if not NAME_RE.match(name):
        raise HTTPException(status_code=400, detail="name must match [A-Za-z0-9_-]{1,64}")


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/counter/{name}")
def get_counter(name: str, request: Request):
    enforce_origin(request)
    valid_name(name)
    with _lock:
        con = connect()
        row = con.execute("SELECT value FROM counters WHERE name = ?", (name,)).fetchone()
        con.close()
    return {"name": name, "value": row[0] if row else 0}


@app.post("/api/counter/{name}/add_one")
def add_one(name: str, request: Request):
    enforce_origin(request)
    valid_name(name)
    try:
        with _lock:
            con = connect()
            con.execute(
                "INSERT INTO counters(name, value, created_at) VALUES(?, 1, datetime('now')) "
                "ON CONFLICT(name) DO UPDATE SET value = value + 1",
                (name,),
            )
            con.execute(
                "INSERT INTO counter_clicks(counter_name, clicked_at) VALUES(?, datetime('now'))",
                (name,),
            )
            con.commit()
            value = con.execute(
                "SELECT value FROM counters WHERE name = ?", (name,)
            ).fetchone()[0]
            con.close()
    except sqlite3.OperationalError as e:
        if "full" in str(e).lower() or "max_page_count" in str(e).lower():
            raise HTTPException(status_code=507, detail="storage limit reached")
        raise
    return {"name": name, "value": value}


# ── Nikolas late-tracker ──────────────────────────────────────────────────
# Two-button toy: front-end records when Nikolas *should* have been there
# (expected_ms) and when he actually showed (arrived_ms); we store one row
# per incident and serve aggregate stats for the graph.

class LateLog(BaseModel):
    expected_ms: int
    arrived_ms: int


def _valid_ts(ms: int):
    if not isinstance(ms, int) or not (TS_MIN_MS <= ms <= TS_MAX_MS):
        raise HTTPException(status_code=400, detail="timestamp out of range")


def _nikolas_stats(con):
    rows = con.execute(
        "SELECT id, expected_ms, arrived_ms, late_ms FROM nikolas_late ORDER BY id"
    ).fetchall()
    events = [
        {"id": r[0], "expected_ms": r[1], "arrived_ms": r[2], "late_ms": r[3]}
        for r in rows
    ]
    count = len(events)
    total = sum(e["late_ms"] for e in events)
    worst = max((e["late_ms"] for e in events), default=0)
    return {
        "count": count,
        "total_wasted_ms": total,
        "avg_late_ms": (total / count) if count else 0,
        "worst_late_ms": worst,
        "events": events,
    }


@app.get("/api/nikolas/stats")
def nikolas_stats(request: Request):
    enforce_origin(request)
    with _lock:
        con = connect()
        stats = _nikolas_stats(con)
        con.close()
    return stats


@app.post("/api/nikolas/log")
def nikolas_log(body: LateLog, request: Request):
    enforce_origin(request)
    _valid_ts(body.expected_ms)
    _valid_ts(body.arrived_ms)
    late = body.arrived_ms - body.expected_ms
    if late < 0:
        late = 0
    if late > MAX_LATE_MS:
        raise HTTPException(status_code=400, detail="lateness implausibly large")
    try:
        with _lock:
            con = connect()
            con.execute(
                "INSERT INTO nikolas_late(expected_ms, arrived_ms, late_ms) VALUES(?,?,?)",
                (body.expected_ms, body.arrived_ms, late),
            )
            con.commit()
            stats = _nikolas_stats(con)
            con.close()
    except sqlite3.OperationalError as e:
        if "full" in str(e).lower() or "max_page_count" in str(e).lower():
            raise HTTPException(status_code=507, detail="storage limit reached")
        raise
    return {"logged_late_ms": late, **stats}


# ── Shared checklist ──────────────────────────────────────────────────────
# Synced tick state for small shared lists (e.g. shopping). Items are set one
# at a time so two phones ticking at once don't overwrite each other.

class CheckSet(BaseModel):
    item: str
    checked: bool


def _write(fn):
    try:
        with _lock:
            con = connect()
            fn(con)
            con.commit()
            con.close()
    except sqlite3.OperationalError as e:
        if "full" in str(e).lower() or "max_page_count" in str(e).lower():
            raise HTTPException(status_code=507, detail="storage limit reached")
        raise


@app.get("/api/checklist/{name}")
def checklist_get(name: str, request: Request):
    enforce_origin(request)
    valid_name(name)
    with _lock:
        con = connect()
        rows = con.execute("SELECT item, checked FROM checklist WHERE name = ?", (name,)).fetchall()
        con.close()
    return {"name": name, "checked": {i: bool(c) for i, c in rows}}


@app.post("/api/checklist/{name}/set")
def checklist_set(name: str, body: CheckSet, request: Request):
    enforce_origin(request)
    valid_name(name)
    valid_name(body.item)
    _write(lambda con: con.execute(
        "INSERT INTO checklist(name, item, checked) VALUES(?, ?, ?) "
        "ON CONFLICT(name, item) DO UPDATE SET checked = excluded.checked, updated_at = datetime('now')",
        (name, body.item, int(body.checked)),
    ))
    return {"ok": True}


@app.post("/api/checklist/{name}/clear")
def checklist_clear(name: str, request: Request):
    enforce_origin(request)
    valid_name(name)
    _write(lambda con: con.execute("DELETE FROM checklist WHERE name = ?", (name,)))
    return {"ok": True}


# ── Practice timer ────────────────────────────────────────────────────────
# One row per finished practice unit (251/ page). Bounded: rows older than two
# years go, and only the newest 5000 are kept.

PRACTICE_MAX_MS = 6 * 60 * 60 * 1000
PRACTICE_KEEP = 5000


class PracticeLog(BaseModel):
    id: str
    unit: str
    started_ms: int
    ended_ms: int


@app.post("/api/practice/log")
def practice_log(body: PracticeLog, request: Request):
    enforce_origin(request)
    valid_name(body.id)
    valid_name(body.unit)
    _valid_ts(body.started_ms)
    _valid_ts(body.ended_ms)
    if not 1000 <= body.ended_ms - body.started_ms <= PRACTICE_MAX_MS:
        raise HTTPException(status_code=400, detail="duration must be 1 s to 6 h")

    def write(con):
        # The page retries until it hears back, so a repeated id is not an error.
        con.execute(
            "INSERT OR IGNORE INTO practice_log(id, unit, started_ms, ended_ms) VALUES(?, ?, ?, ?)",
            (body.id, body.unit, body.started_ms, body.ended_ms),
        )
        con.execute("DELETE FROM practice_log WHERE created_at < datetime('now', '-2 years')")
        con.execute(
            "DELETE FROM practice_log WHERE rowid NOT IN "
            "(SELECT rowid FROM practice_log ORDER BY rowid DESC LIMIT ?)",
            (PRACTICE_KEEP,),
        )

    _write(write)
    return {"ok": True}


@app.get("/api/practice/log")
def practice_recent(request: Request, limit: int = 100):
    # Only readable on the box itself: Caddy adds X-Forwarded-For to everything
    # that comes from outside.
    if request.headers.get("x-forwarded-for") is not None:
        raise HTTPException(status_code=404, detail="Not Found")
    with _lock:
        con = connect()
        rows = con.execute(
            "SELECT unit, started_ms, ended_ms FROM practice_log ORDER BY started_ms DESC LIMIT ?",
            (max(1, min(limit, PRACTICE_KEEP)),),
        ).fetchall()
        con.close()
    return [
        {"unit": u, "started_ms": a, "seconds": round((b - a) / 1000)} for u, a, b in rows
    ]
