"""Beer market: a tiny prediction market for ~5 friends, beers as tokens.

- Each friend has a secret personal link (?k=<key>); the key is the login.
- Anyone can create a yes/no market. Only the admin (Matti) resolves.
- Prices come from an LMSR market maker (liquidity b), so there is always
  someone to trade with. A winning share pays 1 beer.
- "Suggest resolution" sends the admin a Telegram message.

Users are created out-of-band with server/pm_admin.py (no signup endpoint).
"""
import json
import math
import os
import secrets
import sqlite3
import time
import urllib.parse
import urllib.request

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field

START_BALANCE = 10.0  # beers each friend starts with
LIQUIDITY_B = 5.0     # LMSR b; house can lose at most b*ln2 ≈ 3.5 beers per market
MAX_TRADE = 1000.0

TG_TOKEN = os.environ.get("PM_TG_TOKEN", "")
TG_CHAT = os.environ.get("PM_TG_CHAT", "")
PAGE_URL = os.environ.get("PM_PAGE_URL", "https://ziemghost.github.io/vibedstuff/beer/")

router = APIRouter(prefix="/api/pm")

# Set by app.py so we share its connection helper, lock, and origin check.
connect = None
lock = None
enforce_origin = None


SCHEMA = """
CREATE TABLE IF NOT EXISTS pm_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  key TEXT NOT NULL UNIQUE,
  is_admin INTEGER NOT NULL DEFAULT 0,
  balance REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS pm_markets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  creator_id INTEGER NOT NULL REFERENCES pm_users(id),
  b REAL NOT NULL,
  q_yes REAL NOT NULL DEFAULT 0,
  q_no REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',      -- open | resolved
  outcome TEXT,                              -- YES | NO | NA
  closes_at INTEGER,                         -- epoch ms, optional (trading stops)
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS pm_positions (
  user_id INTEGER NOT NULL REFERENCES pm_users(id),
  market_id INTEGER NOT NULL REFERENCES pm_markets(id),
  yes REAL NOT NULL DEFAULT 0,
  no REAL NOT NULL DEFAULT 0,
  spent REAL NOT NULL DEFAULT 0,             -- net beers put in (for NA refunds)
  PRIMARY KEY (user_id, market_id)
);
CREATE TABLE IF NOT EXISTS pm_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  side TEXT NOT NULL,       -- YES | NO
  shares REAL NOT NULL,     -- + bought, - sold
  cost REAL NOT NULL,       -- + paid, - received
  p_yes_after REAL NOT NULL,
  ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pm_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL
);
"""


def init(con):
    con.executescript(SCHEMA)
    con.commit()


def now_ms():
    return int(time.time() * 1000)


# ── LMSR maths ────────────────────────────────────────────────────────────

def cost(qy, qn, b):
    m = max(qy, qn)
    return m + b * math.log(math.exp((qy - m) / b) + math.exp((qn - m) / b))


def p_yes(qy, qn, b):
    return 1.0 / (1.0 + math.exp((qn - qy) / b))


def shares_for_spend(q_side, q_other, b, spend):
    """Shares of `side` that `spend` beers buys."""
    c = cost(q_side, q_other, b) + spend
    # e^{c/b} = e^{q'/b} + e^{qo/b}  →  q' = c + b*ln(1 - e^{(qo-c)/b})
    new_q = c + b * math.log(1.0 - math.exp((q_other - c) / b))
    return new_q - q_side


# ── helpers ───────────────────────────────────────────────────────────────

def user_by_key(con, key):
    if not key or len(key) > 100:
        raise HTTPException(401, "missing or bad key")
    row = con.execute(
        "SELECT id, name, is_admin, balance FROM pm_users WHERE key = ?", (key,)
    ).fetchone()
    if not row:
        raise HTTPException(401, "unknown key")
    return {"id": row[0], "name": row[1], "is_admin": bool(row[2]), "balance": row[3]}


def market_row(con, mid):
    r = con.execute(
        "SELECT id, question, details, creator_id, b, q_yes, q_no, status, outcome,"
        " closes_at, created_at, resolved_at FROM pm_markets WHERE id = ?",
        (mid,),
    ).fetchone()
    if not r:
        raise HTTPException(404, "no such market")
    keys = ["id", "question", "details", "creator_id", "b", "q_yes", "q_no",
            "status", "outcome", "closes_at", "created_at", "resolved_at"]
    return dict(zip(keys, r))


def market_view(con, m, uid, names):
    pos = con.execute(
        "SELECT yes, no, spent FROM pm_positions WHERE user_id=? AND market_id=?",
        (uid, m["id"]),
    ).fetchone() or (0.0, 0.0, 0.0)
    holders = con.execute(
        "SELECT user_id, yes, no FROM pm_positions WHERE market_id=? AND (yes>1e-9 OR no>1e-9)",
        (m["id"],),
    ).fetchall()
    hist = con.execute(
        "SELECT ts, p_yes_after FROM pm_trades WHERE market_id=? ORDER BY id", (m["id"],)
    ).fetchall()
    return {
        "id": m["id"],
        "question": m["question"],
        "details": m["details"],
        "creator": names.get(m["creator_id"], "?"),
        "p_yes": p_yes(m["q_yes"], m["q_no"], m["b"]),
        "q_yes": m["q_yes"], "q_no": m["q_no"], "b": m["b"],
        "status": m["status"],
        "outcome": m["outcome"],
        "closes_at": m["closes_at"],
        "created_at": m["created_at"],
        "resolved_at": m["resolved_at"],
        "trading_open": m["status"] == "open" and not (m["closes_at"] and now_ms() > m["closes_at"]),
        "mine": {"yes": pos[0], "no": pos[1], "spent": pos[2]},
        "holders": [{"name": names.get(h[0], "?"), "yes": h[1], "no": h[2]} for h in holders],
        "history": [[m["created_at"], 0.5]] + [[t, p] for t, p in hist],
    }


def tg(text):
    if not (TG_TOKEN and TG_CHAT):
        return False
    data = urllib.parse.urlencode(
        {"chat_id": TG_CHAT, "text": text, "disable_web_page_preview": "true"}
    ).encode()
    try:
        urllib.request.urlopen(
            f"https://api.telegram.org/bot{TG_TOKEN}/sendMessage", data=data, timeout=8
        )
        return True
    except Exception:
        return False


def write(fn):
    """Run fn(con) under the lock in one transaction; map 'DB full' to 507."""
    try:
        with lock:
            con = connect()
            try:
                out = fn(con)
                con.commit()
                return out
            except Exception:
                con.rollback()
                raise
            finally:
                con.close()
    except sqlite3.OperationalError as e:
        if "full" in str(e).lower():
            raise HTTPException(507, "storage limit reached")
        raise


def read(fn):
    with lock:
        con = connect()
        try:
            return fn(con)
        finally:
            con.close()


# ── endpoints ─────────────────────────────────────────────────────────────

@router.get("/state")
def state(request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        users = con.execute("SELECT id, name, balance FROM pm_users ORDER BY name").fetchall()
        names = {u[0]: u[1] for u in users}
        # Net worth = balance + open positions valued at current price.
        worth = {u[0]: u[2] for u in users}
        ms = [market_row(con, r[0]) for r in con.execute(
            "SELECT id FROM pm_markets ORDER BY status='resolved', id DESC").fetchall()]
        for m in ms:
            if m["status"] != "open":
                continue
            p = p_yes(m["q_yes"], m["q_no"], m["b"])
            for uid, y, n in con.execute(
                "SELECT user_id, yes, no FROM pm_positions WHERE market_id=?", (m["id"],)
            ):
                worth[uid] = worth.get(uid, 0) + y * p + n * (1 - p)
        return {
            "me": me,
            "people": [{"name": u[1], "balance": u[2], "worth": worth[u[0]]} for u in users],
            "markets": [market_view(con, m, me["id"], names) for m in ms],
            "start_balance": START_BALANCE,
        }

    return read(go)


class NewMarket(BaseModel):
    question: str = Field(min_length=3, max_length=200)
    details: str = Field(default="", max_length=2000)
    closes_at: int | None = None


@router.post("/markets")
def create_market(body: NewMarket, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        if con.execute("SELECT COUNT(*) FROM pm_markets").fetchone()[0] >= 2000:
            raise HTTPException(507, "too many markets")
        if body.closes_at is not None and body.closes_at < now_ms():
            raise HTTPException(400, "close time is in the past")
        cur = con.execute(
            "INSERT INTO pm_markets(question, details, creator_id, b, closes_at, created_at)"
            " VALUES(?,?,?,?,?,?)",
            (body.question.strip(), body.details.strip(), me["id"], LIQUIDITY_B,
             body.closes_at, now_ms()),
        )
        return cur.lastrowid, me["name"]

    mid, who = write(go)
    tg(f"🍺 New market by {who}: {body.question.strip()}\n{PAGE_URL}#m{mid}")
    return {"id": mid}


class Trade(BaseModel):
    side: str = Field(pattern="^(YES|NO)$")
    action: str = Field(pattern="^(buy|sell)$")
    amount: float = Field(gt=0, le=MAX_TRADE)  # beers to spend (buy) / shares to sell (sell)


@router.post("/markets/{mid}/trade")
def trade(mid: int, body: Trade, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        m = market_row(con, mid)
        if m["status"] != "open" or (m["closes_at"] and now_ms() > m["closes_at"]):
            raise HTTPException(400, "trading is closed")
        pos = con.execute(
            "SELECT yes, no FROM pm_positions WHERE user_id=? AND market_id=?", (me["id"], mid)
        ).fetchone() or (0.0, 0.0)
        qy, qn, b = m["q_yes"], m["q_no"], m["b"]
        yes_side = body.side == "YES"
        if body.action == "buy":
            if body.amount > me["balance"] + 1e-9:
                raise HTTPException(400, "not enough beer")
            spend = min(body.amount, me["balance"])
            sh = shares_for_spend(qy if yes_side else qn, qn if yes_side else qy, b, spend)
            paid = spend
        else:
            held = pos[0] if yes_side else pos[1]
            if body.amount > held + 1e-9:
                raise HTTPException(400, "you don't hold that many shares")
            sh = -min(body.amount, held)
            nqy, nqn = (qy + sh, qn) if yes_side else (qy, qn + sh)
            paid = cost(nqy, nqn, b) - cost(qy, qn, b)  # negative = refund
        nqy, nqn = (qy + sh, qn) if yes_side else (qy, qn + sh)
        p_after = p_yes(nqy, nqn, b)
        con.execute("UPDATE pm_markets SET q_yes=?, q_no=? WHERE id=?", (nqy, nqn, mid))
        con.execute("UPDATE pm_users SET balance = balance - ? WHERE id=?", (paid, me["id"]))
        col = "yes" if yes_side else "no"
        con.execute(
            f"INSERT INTO pm_positions(user_id, market_id, {col}, spent) VALUES(?,?,?,?) "
            f"ON CONFLICT(user_id, market_id) DO UPDATE SET {col} = {col} + excluded.{col},"
            " spent = spent + excluded.spent",
            (me["id"], mid, sh, paid),
        )
        con.execute(
            "INSERT INTO pm_trades(market_id, user_id, side, shares, cost, p_yes_after, ts)"
            " VALUES(?,?,?,?,?,?,?)",
            (mid, me["id"], body.side, sh, paid, p_after, now_ms()),
        )
        return {"shares": sh, "cost": paid, "p_yes": p_after}

    return write(go)


class Suggest(BaseModel):
    outcome: str = Field(pattern="^(YES|NO|NA)$")
    note: str = Field(default="", max_length=500)


@router.post("/markets/{mid}/suggest")
def suggest(mid: int, body: Suggest, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        m = market_row(con, mid)
        if m["status"] != "open":
            raise HTTPException(400, "already resolved")
        recent = con.execute(
            "SELECT COUNT(*) FROM pm_suggestions WHERE user_id=? AND ts > ?",
            (me["id"], now_ms() - 3600_000),
        ).fetchone()[0]
        if recent >= 10:
            raise HTTPException(429, "easy there, max 10 suggestions an hour")
        con.execute(
            "INSERT INTO pm_suggestions(market_id, user_id, outcome, note, ts) VALUES(?,?,?,?,?)",
            (mid, me["id"], body.outcome, body.note.strip(), now_ms()),
        )
        return me["name"], m["question"]

    who, q = write(go)
    label = {"YES": "YES", "NO": "NO", "NA": "N/A (cancel, refund everyone)"}[body.outcome]
    note = f"\n“{body.note.strip()}”" if body.note.strip() else ""
    sent = tg(f"🍺 {who} suggests resolving market #{mid} as {label}\n{q}{note}\n{PAGE_URL}#m{mid}")
    return {"sent": sent}


class Resolve(BaseModel):
    outcome: str = Field(pattern="^(YES|NO|NA)$")


@router.post("/markets/{mid}/resolve")
def resolve(mid: int, body: Resolve, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        if not me["is_admin"]:
            raise HTTPException(403, "only the admin resolves")
        m = market_row(con, mid)
        if m["status"] != "open":
            raise HTTPException(400, "already resolved")
        payouts = []
        for uid, y, n, spent in con.execute(
            "SELECT user_id, yes, no, spent FROM pm_positions WHERE market_id=?", (mid,)
        ).fetchall():
            pay = {"YES": y, "NO": n, "NA": spent}[body.outcome]
            if abs(pay) > 1e-12:
                con.execute("UPDATE pm_users SET balance = balance + ? WHERE id=?", (pay, uid))
            payouts.append((uid, pay))
        con.execute(
            "UPDATE pm_markets SET status='resolved', outcome=?, resolved_at=? WHERE id=?",
            (body.outcome, now_ms(), mid),
        )
        return {"paid": len(payouts)}

    return write(go)


def new_key():
    return secrets.token_urlsafe(18)
