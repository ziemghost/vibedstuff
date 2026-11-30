"""Beer market: a tiny prediction market for ~5 friends, beers as tokens.

- Each friend has a secret personal link (?k=<key>); the key is the login.
- Anyone can create a market: yes/no, multiple choice (2-10 options), or an
  amount / date (a number or date range split into brackets; resolved by
  entering the actual number or date).
  Only the admin (Matti) resolves.
- Everyone starts at 0 beers and may go up to DEBT_LIMIT beers into debt.
- Prices come from an LMSR market maker (liquidity b), so there is always
  someone to trade with. Markets are zero sum: at resolution the pool (net beers
  bettors put in) is split over the winning shares, so the house never wins or loses.
- "Suggest resolution" sends the admin a Telegram message.
- A creator can hide a market from some people (pm_hidden); for them it doesn't exist.
  The admin can't be hidden from, since they resolve.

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

START_BALANCE = 0.0   # everyone starts at zero beers ...
DEBT_LIMIT = 10.0     # ... and may go this far into debt (Matti: "up to 10 beers")
LIQUIDITY_B = 5.0     # LMSR b; house can lose at most b*ln(N) beers per market
MAX_TRADE = 1000.0
MAX_OPTIONS = 10

TG_TOKEN = os.environ.get("PM_TG_TOKEN", "")
TG_CHAT = os.environ.get("PM_TG_CHAT", "")
PAGE_URL = os.environ.get("PM_PAGE_URL", "https://ziemghost.github.io/vibedstuff/beer/")

router = APIRouter(prefix="/api/pm")

# Set by app.py so we share its connection helper, lock, and origin check.
connect = None
lock = None
enforce_origin = None


# Markets have N outcomes (yes/no is just ["Yes", "No"]). Per-outcome vectors are
# stored as JSON lists: pm_markets.q (LMSR quantities), pm_positions.shares.
# outcome = winning index as text, or 'NA' (cancelled, everyone refunded).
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
  kind TEXT NOT NULL DEFAULT 'choice',       -- choice (yes/no or options) | amount | date
  outcomes TEXT NOT NULL,                    -- JSON list of option labels
  cuts TEXT,                                 -- amount/date: JSON bracket boundaries (date: epoch ms, UTC midnight)
  unit TEXT NOT NULL DEFAULT '',             -- amount: e.g. "min"
  value REAL,                                -- amount/date: the actual number / epoch ms it resolved at
  exhaustive INTEGER NOT NULL DEFAULT 0,     -- multiple choice: 1 = bettors can't add options
  integer INTEGER NOT NULL DEFAULT 0,        -- amount: whole-number brackets and answers
  q TEXT NOT NULL,                           -- JSON list of LMSR quantities
  status TEXT NOT NULL DEFAULT 'open',      -- open | resolved
  outcome TEXT,                              -- winning index ('0', '1', ...) | 'NA'
  closes_at INTEGER,                         -- epoch ms, optional (trading stops)
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS pm_positions (
  user_id INTEGER NOT NULL REFERENCES pm_users(id),
  market_id INTEGER NOT NULL REFERENCES pm_markets(id),
  shares TEXT NOT NULL,                      -- JSON list, one entry per outcome
  spent REAL NOT NULL DEFAULT 0,             -- net beers put in (for NA refunds)
  PRIMARY KEY (user_id, market_id)
);
CREATE TABLE IF NOT EXISTS pm_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,     -- outcome index traded
  shares REAL NOT NULL,     -- + bought, - sold
  cost REAL NOT NULL,       -- + paid, - received
  probs_after TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pm_hidden (       -- market is invisible to these users
  market_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (market_id, user_id)
);
CREATE TABLE IF NOT EXISTS pm_devices (       -- browsers each personal link was opened in
  user_id INTEGER NOT NULL,
  device TEXT NOT NULL,                      -- random id the page keeps in localStorage
  ua TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (user_id, device)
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
    # One-time migration from the first yes/no-only schema (2026-11-29). That
    # version never held a market, so its market tables are simply rebuilt.
    cols = [r[1] for r in con.execute("PRAGMA table_info(pm_markets)")]
    if "q_yes" in cols:
        if con.execute("SELECT COUNT(*) FROM pm_markets").fetchone()[0]:
            raise RuntimeError("old pm_markets has data; migrate by hand")
        con.executescript("DROP TABLE pm_suggestions; DROP TABLE pm_trades;"
                          " DROP TABLE pm_positions; DROP TABLE pm_markets;")
    con.executescript(SCHEMA)
    cols = [r[1] for r in con.execute("PRAGMA table_info(pm_markets)")]
    for col, decl in [("kind", "TEXT NOT NULL DEFAULT 'choice'"), ("cuts", "TEXT"),
                      ("unit", "TEXT NOT NULL DEFAULT ''"), ("value", "REAL"),
                      ("exhaustive", "INTEGER NOT NULL DEFAULT 0"),
                      ("integer", "INTEGER NOT NULL DEFAULT 0")]:
        if col not in cols:
            con.execute(f"ALTER TABLE pm_markets ADD COLUMN {col} {decl}")
    con.commit()


def now_ms():
    return int(time.time() * 1000)


# ── LMSR maths ────────────────────────────────────────────────────────────

def lse(xs, b):
    """b * ln(sum(exp(x/b)))"""
    m = max(xs)
    return m + b * math.log(sum(math.exp((x - m) / b) for x in xs))


def cost(q, b):
    return lse(q, b)


def probs(q, b):
    m = max(q)
    e = [math.exp((x - m) / b) for x in q]
    s = sum(e)
    return [x / s for x in e]


def shares_for_spend(q, i, b, spend):
    """Shares of outcome i that `spend` beers buys."""
    c = cost(q, b) + spend
    others = lse([x for j, x in enumerate(q) if j != i], b)
    # e^{c/b} = e^{q_i'/b} + Σ_{j≠i} e^{q_j/b}  →  q_i' = c + b·ln(1 − e^{(others−c)/b})
    return c + b * math.log(1.0 - math.exp((others - c) / b)) - q[i]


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
        "SELECT id, question, details, creator_id, b, outcomes, q, status, outcome,"
        " closes_at, created_at, resolved_at, kind, cuts, unit, value, exhaustive, integer FROM pm_markets WHERE id = ?",
        (mid,),
    ).fetchone()
    if not r:
        raise HTTPException(404, "no such market")
    keys = ["id", "question", "details", "creator_id", "b", "outcomes", "q",
            "status", "outcome", "closes_at", "created_at", "resolved_at",
            "kind", "cuts", "unit", "value", "exhaustive", "integer"]
    m = dict(zip(keys, r))
    m["outcomes"] = json.loads(m["outcomes"])
    m["cuts"] = json.loads(m["cuts"]) if m["cuts"] else None
    m["q"] = json.loads(m["q"])
    return m


def hidden_ids(con, mid):
    return {r[0] for r in con.execute("SELECT user_id FROM pm_hidden WHERE market_id=?", (mid,))}


def visible_market(con, mid, uid):
    """market_row, but a market hidden from this user doesn't exist for them."""
    m = market_row(con, mid)
    if uid in hidden_ids(con, mid):
        raise HTTPException(404, "no such market")
    return m


def position(con, uid, m):
    r = con.execute(
        "SELECT shares, spent FROM pm_positions WHERE user_id=? AND market_id=?", (uid, m["id"])
    ).fetchone()
    n = len(m["outcomes"])
    if not r:
        return [0.0] * n, 0.0
    sh = json.loads(r[0])
    return sh + [0.0] * (n - len(sh)), r[1]   # options added after this bet


def fmt_num(x):
    return f"{x:g}" if abs(x) >= 1000 or x == int(x) else f"{x:.2f}".rstrip("0").rstrip(".")


def int_brackets(lo, hi, n):
    """Whole-number brackets: cut k is the first value of bracket k. Labels are
    inclusive ('6–11', '7'); the first and last are open-ended ('5 or less', '24+')."""
    lo, hi = math.floor(lo), math.ceil(hi)
    if hi - lo < n:
        raise HTTPException(400, f"pick a range wider than {n} or fewer brackets")
    cuts = sorted({lo + round((hi - lo) * k / n) for k in range(1, n)})
    labels = [f"{cuts[0] - 1} or less"]
    labels += [str(a) if b - a == 1 else f"{a}–{b - 1}" for a, b in zip(cuts, cuts[1:])]
    labels.append(f"{cuts[-1]}+")
    return [float(c) for c in cuts], labels


def amount_brackets(lo, hi, n):
    """n equal brackets over [lo, hi]; the first and last are open-ended.
    Returns (cuts, labels): cuts are the n-1 inner boundaries."""
    step = (hi - lo) / n
    cuts = [lo + step * k for k in range(1, n)]
    if all(abs(c - round(c)) < 1e-9 for c in cuts):
        cuts = [float(round(c)) for c in cuts]
    else:
        cuts = [round(c, 2) for c in cuts]
    labels = [f"under {fmt_num(cuts[0])}"]
    labels += [f"{fmt_num(a)}–{fmt_num(b)}" for a, b in zip(cuts, cuts[1:])]
    labels.append(f"{fmt_num(cuts[-1])}+")
    return cuts, labels


DAY_MS = 86_400_000


def date_brackets(lo_ms, hi_ms, n):
    """n brackets over [lo, hi] in whole days (UTC); first/last open-ended.
    Labels are inclusive day ranges: 'before 5 Dec', '5–11 Dec', '19 Dec or later'."""
    lo_d, hi_d = lo_ms // DAY_MS, hi_ms // DAY_MS
    span = hi_d - lo_d
    if span < n:
        raise HTTPException(400, f"pick a range of at least {n} days or fewer brackets")
    cuts_d = sorted({lo_d + round(span * k / n) for k in range(1, n)})
    day = lambda d: time.strftime("%-d %b", time.gmtime(d * 86400))
    labels = [f"before {day(cuts_d[0])}"]
    for a, b in zip(cuts_d, cuts_d[1:]):
        labels.append(day(a) if b - a == 1 else f"{day(a)} – {day(b - 1)}")
    labels.append(f"{day(cuts_d[-1])} or later")
    return [float(d * DAY_MS) for d in cuts_d], labels


def bracket_of(cuts, v):
    """Index of the bracket holding v (a value equal to a cut goes up)."""
    return sum(1 for c in cuts if v >= c)


def outcome_label(m, o):
    return "N/A (cancel, refund everyone)" if o == "NA" else m["outcomes"][int(o)]


def resolve_target(m, outcome, value):
    """amount markets resolve by a number; choice markets by index/NA."""
    if m["kind"] in ("amount", "date") and outcome != "NA":
        if value is None or not math.isfinite(value):
            raise HTTPException(400, "give the actual number")
        if m["integer"] and value != int(value):
            raise HTTPException(400, "this market takes whole numbers")
        return str(bracket_of(m["cuts"], value)), value
    return parse_outcome(m, outcome), None


def parse_outcome(m, o, allow_na=True):
    if o == "NA" and allow_na:
        return "NA"
    try:
        i = int(o)
    except (TypeError, ValueError):
        raise HTTPException(400, "bad outcome")
    if not 0 <= i < len(m["outcomes"]):
        raise HTTPException(400, "bad outcome")
    return str(i)


def pool_stats(con, m):
    """Zero-sum accounting (Matti 2026-11-30: markets are zero sum). pool = net beers
    bettors put in; outstanding[i] = shares held on outcome i. At resolution the whole
    pool is split over winning shares, so each pays pool/outstanding[win] instead of 1."""
    n = len(m["outcomes"])
    pool, out = 0.0, [0.0] * n
    for sh, spent in con.execute(
        "SELECT shares, spent FROM pm_positions WHERE market_id=?", (m["id"],)
    ):
        pool += spent
        for i, x in enumerate(json.loads(sh)):
            out[i] += x
    return pool, out


def stakes(con, m):
    """Net beers bet on each option (buys minus sell refunds), from the trade log."""
    st = [0.0] * len(m["outcomes"])
    for idx, c in con.execute("SELECT idx, cost FROM pm_trades WHERE market_id=?", (m["id"],)):
        if idx < len(st):
            st[idx] += c
    return [max(0.0, x) for x in st]


def pot_probs(st):
    """Displayed chance = each option's share of the beers bet (Matti 2026-11-30: an
    option nobody bet on shows 0%). Before any bet every option gets an equal share."""
    tot = sum(st)
    return [x / tot for x in st] if tot > 1e-9 else [1.0 / len(st)] * len(st)


def bracket_mids(m):
    """Midpoint of each amount/date bracket; the open-ended edge brackets get one
    bracket-width of room. Integer brackets use their inclusive value range."""
    c = m["cuts"]
    step = (c[-1] - c[0]) / (len(c) - 1) if len(c) > 1 else max(abs(c[0]), 1.0)
    lows = [c[0] - step] + c
    highs = c + [c[-1] + step]
    if m["integer"]:
        highs = [h - 1 for h in highs]
    return [(lo + hi) / 2 for lo, hi in zip(lows, highs)]


def payout(m, pool, out, sh, spent, win, value=None):
    """What one position gets when the market resolves (zero sum: the pool is shared).
    - cancelled (win None): stake back
    - someone holds the winning answer: those holders split the pool by shares
    - amount market, nobody on the answer's bracket: the pool goes to the holders,
      each bracket weighted by D^2 - d^2, where d is its distance from the answer
      (to the bracket midpoint) and D the distance of the furthest held bracket, so
      the furthest gets nothing (Matti 2026-11-30). If all held brackets are equally
      far (e.g. only one), they share by shares.
    - otherwise nobody can be paid: stake back"""
    sh = sh + [0.0] * (len(out) - len(sh))
    if win is None:
        return spent
    if out[win] > 1e-9:
        return sh[win] * pool / out[win]
    if m["kind"] in ("amount", "date") and any(o > 1e-9 for o in out):
        v = bracket_mids(m)[win] if value is None else value
        d2 = [(mid - v) ** 2 for mid in bracket_mids(m)]
        far = max(d for d, o in zip(d2, out) if o > 1e-9)
        w = [far - d if o > 1e-9 else 0.0 for d, o in zip(d2, out)]
        total = sum(o * wi for o, wi in zip(out, w))
        if total <= 1e-12:   # all held brackets equally far
            w = [1.0 if o > 1e-9 else 0.0 for o in out]
            total = sum(o * wi for o, wi in zip(out, w))
        return pool * sum(x * wi for x, wi in zip(sh, w)) / total
    return spent


def market_view(con, m, uid, names):
    mine, spent = position(con, uid, m)
    holders = []
    for h_uid, sh in con.execute(
        "SELECT user_id, shares FROM pm_positions WHERE market_id=?", (m["id"],)
    ):
        sh = json.loads(sh)
        if any(x > 1e-9 for x in sh):
            holders.append({"name": names.get(h_uid, "?"), "shares": sh})
    n = len(m["outcomes"])
    hist, run = [[m["created_at"], [1.0 / n] * n]], [0.0] * n
    for t, idx, c in con.execute(
            "SELECT ts, idx, cost FROM pm_trades WHERE market_id=? ORDER BY id", (m["id"],)):
        if idx < n:
            run[idx] += c
        hist.append([t, pot_probs([max(0.0, x) for x in run])])
    st = stakes(con, m)
    return {
        "id": m["id"],
        "question": m["question"],
        "details": m["details"],
        "creator": names.get(m["creator_id"], "?"),
        "kind": m["kind"], "cuts": m["cuts"], "unit": m["unit"], "value": m["value"],
        "exhaustive": bool(m["exhaustive"]), "integer": bool(m["integer"]),
        "hidden_from": sorted(names.get(u, "?") for u in hidden_ids(con, m["id"])),
        "outcomes": m["outcomes"],
        "probs": pot_probs(st), "stakes": st,
        "q": m["q"], "b": m["b"],
        "status": m["status"],
        "outcome": m["outcome"],
        "closes_at": m["closes_at"],
        "created_at": m["created_at"],
        "resolved_at": m["resolved_at"],
        "trading_open": m["status"] == "open" and not (m["closes_at"] and now_ms() > m["closes_at"]),
        "mine": {"shares": mine, "spent": spent},
        "pool": pool_stats(con, m)[0], "outstanding": pool_stats(con, m)[1],
        "holders": holders,
        "history": hist,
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

def short_ua(ua):
    ua = ua or ""
    dev = next((d for d in ("iPhone", "iPad", "Android", "Mac", "Windows", "Linux") if d in ua), "?")
    br = next((b for b in ("Edg", "Firefox", "SamsungBrowser", "Chrome", "Safari") if b in ua), "?")
    return f"{dev} / {'Edge' if br == 'Edg' else br}"


def track_device(request, key, device, stayed_as=None):
    """Link-sharing detector (Matti: links must not be passed on). Each browser keeps
    a random id; we alert him when a browser already tied to one person opens
    someone else's link. One person on several devices is fine (Matti: doesn't matter)."""
    if not device or len(device) > 64:
        return
    ua = (request.headers.get("user-agent") or "")[:300]
    ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()[:64]

    def go(con):
        me = user_by_key(con, key)
        t = now_ms()
        known = con.execute("SELECT 1 FROM pm_devices WHERE user_id=? AND device=?",
                            (me["id"], device)).fetchone()
        if known:
            con.execute("UPDATE pm_devices SET last_seen=?, ip=?, ua=? WHERE user_id=? AND device=?",
                        (t, ip, ua, me["id"], device))
            return None
        others = [r[0] for r in con.execute(
            "SELECT DISTINCT u.name FROM pm_devices d JOIN pm_users u ON u.id=d.user_id"
            " WHERE d.device=? AND d.user_id<>?", (device, me["id"]))]
        con.execute("INSERT INTO pm_devices(user_id, device, ua, ip, first_seen, last_seen)"
                    " VALUES(?,?,?,?,?,?)", (me["id"], device, ua, ip, t, t))
        where = f"{short_ua(ua)}, IP {ip or '?'}"
        if others:
            stay = ""
            if stayed_as:
                r = con.execute("SELECT name FROM pm_users WHERE key=?", (stayed_as,)).fetchone()
                stay = f" They stay logged in as {r[0]}." if r else ""
            return (f"⚠️ Beer Market: {me['name']}'s link was opened in the same browser as "
                    f"{' and '.join(o + chr(39) + 's' for o in others)} ({where}). Shared link?{stay}")
        return None

    msg = write(go)
    if msg:
        tg(msg)


@router.get("/state")
def state(request: Request, x_pm_key: str = Header(None), x_pm_device: str = Header(None),
          x_pm_shared: str = Header(None)):
    enforce_origin(request)
    track_device(request, x_pm_key, x_pm_device)
    if x_pm_shared and x_pm_shared != x_pm_key:
        # Someone else's link opened in this browser; the page stays as its owner.
        # Recording it against the link's owner triggers the one-time alert to Matti.
        try:
            track_device(request, x_pm_shared, x_pm_device, stayed_as=x_pm_key)
        except HTTPException:
            pass

    def go(con):
        me = user_by_key(con, x_pm_key)
        users = con.execute("SELECT id, name, balance FROM pm_users ORDER BY name").fetchall()
        names = {u[0]: u[1] for u in users}
        traders = {r[0] for r in con.execute("SELECT DISTINCT user_id FROM pm_trades")}
        # Net worth = balance + open positions valued at the displayed (pot-share) odds.
        worth = {u[0]: u[2] for u in users}
        ms = [market_row(con, r[0]) for r in con.execute(
            "SELECT id FROM pm_markets WHERE id NOT IN"
            " (SELECT market_id FROM pm_hidden WHERE user_id=?)"
            " ORDER BY status='resolved', id DESC", (me["id"],)).fetchall()]
        for m in ms:
            if m["status"] != "open":
                continue
            # Expected payout at today's odds, using the same rules as resolve()
            # (amount markets assume the answer lands mid-bracket).
            p = pot_probs(stakes(con, m))
            pool, out = pool_stats(con, m)
            for uid, sh, spent in con.execute(
                "SELECT user_id, shares, spent FROM pm_positions WHERE market_id=?", (m["id"],)
            ):
                sh = json.loads(sh)
                ev = sum(pi * payout(m, pool, out, sh, spent, i) for i, pi in enumerate(p))
                worth[uid] = worth.get(uid, 0) + ev
        return {
            "me": me,
            # Leaderboard only lists people who have placed at least one bet.
            "people": [{"name": u[1], "balance": u[2], "worth": worth[u[0]]} for u in users
                       if u[0] in traders],
            "markets": [market_view(con, m, me["id"], names) for m in ms],
            # Everyone who can be hidden from a new market (not you, not the admin).
            "hideable": [u[1] for u in con.execute(
                "SELECT id, name FROM pm_users WHERE is_admin=0 AND id<>? ORDER BY name", (me["id"],))],
            "start_balance": START_BALANCE,
            "debt_limit": DEBT_LIMIT,
        }

    return read(go)


class NewMarket(BaseModel):
    question: str = Field(min_length=3, max_length=200)
    details: str = Field(default="", max_length=2000)
    options: list[str] = Field(default_factory=list, max_length=MAX_OPTIONS)  # empty = yes/no
    kind: str = Field(default="choice", pattern="^(choice|amount|date)$")
    lo: float | None = None          # amount: range start (date: epoch ms)
    hi: float | None = None          # amount: range end (date: epoch ms)
    brackets: int = Field(default=5, ge=2, le=MAX_OPTIONS)
    unit: str = Field(default="", max_length=20)
    hide_from: list[str] = Field(default_factory=list, max_length=50)  # names who won't see it
    exhaustive: bool = False         # multiple choice: the options can't be extended
    integer: bool = False            # amount: whole-number brackets
    closes_at: int | None = None


@router.post("/markets")
def create_market(body: NewMarket, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)
    cuts = None
    if body.kind in ("amount", "date"):
        if body.lo is None or body.hi is None or not (math.isfinite(body.lo) and math.isfinite(body.hi)):
            raise HTTPException(400, "give a range")
        if body.hi <= body.lo:
            raise HTTPException(400, "range end must be above the start")
        if body.kind == "date":
            cuts, opts = date_brackets(int(body.lo), int(body.hi), body.brackets)
        elif body.integer:
            cuts, opts = int_brackets(body.lo, body.hi, body.brackets)
        else:
            cuts, opts = amount_brackets(body.lo, body.hi, body.brackets)
    else:
        opts = [o.strip() for o in body.options if o.strip()]
        if not opts:
            opts = ["Yes", "No"]
    if len(opts) < 2:
        raise HTTPException(400, "need at least 2 options")
    if any(len(o) > 60 for o in opts):
        raise HTTPException(400, "options are max 60 characters")
    if len({o.lower() for o in opts}) != len(opts):
        raise HTTPException(400, "options must be different")

    def go(con):
        me = user_by_key(con, x_pm_key)
        if con.execute("SELECT COUNT(*) FROM pm_markets").fetchone()[0] >= 2000:
            raise HTTPException(507, "too many markets")
        if body.closes_at is not None and body.closes_at < now_ms():
            raise HTTPException(400, "close time is in the past")
        hide = set()
        for name in body.hide_from:
            r = con.execute("SELECT id, is_admin FROM pm_users WHERE name=?", (name,)).fetchone()
            if not r:
                raise HTTPException(400, f"unknown person: {name}")
            if r[1]:
                raise HTTPException(400, "the admin resolves markets, so can't be hidden from them")
            if r[0] != me["id"]:
                hide.add(r[0])
        cur = con.execute(
            "INSERT INTO pm_markets(question, details, creator_id, b, kind, outcomes, cuts, unit,"
            " q, closes_at, created_at, exhaustive, integer) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (body.question.strip(), body.details.strip(), me["id"], LIQUIDITY_B, body.kind,
             json.dumps(opts, ensure_ascii=False), json.dumps(cuts) if cuts else None,
             body.unit.strip() if body.kind == "amount" else "", json.dumps([0.0] * len(opts)),
             body.closes_at, now_ms(), int(body.exhaustive),
             int(body.integer and body.kind == "amount")),
        )
        for uid in hide:
            con.execute("INSERT INTO pm_hidden(market_id, user_id) VALUES(?,?)", (cur.lastrowid, uid))
        return cur.lastrowid, me["name"]

    mid, who = write(go)
    if body.kind == "date":
        extra = "\nDate: " + " / ".join(opts)
    elif cuts:
        extra = f"\nAmount ({body.unit.strip() or 'number'}): " + " / ".join(opts)
    else:
        extra = "" if opts == ["Yes", "No"] else "\nOptions: " + " / ".join(opts)
    if body.hide_from:
        extra += "\n🤫 Hidden from: " + ", ".join(sorted(set(body.hide_from)))
    tg(f"🍺 New market by {who}: {body.question.strip()}{extra}\n{PAGE_URL}#m{mid}")
    return {"id": mid}


class Trade(BaseModel):
    outcome: int = Field(ge=0, lt=MAX_OPTIONS)
    action: str = Field(pattern="^(buy|sell)$")
    amount: float = Field(gt=0, le=MAX_TRADE)  # beers to spend (buy) / shares to sell (sell)


@router.post("/markets/{mid}/trade")
def trade(mid: int, body: Trade, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        m = visible_market(con, mid, me["id"])
        if m["status"] != "open" or (m["closes_at"] and now_ms() > m["closes_at"]):
            raise HTTPException(400, "trading is closed")
        i = int(parse_outcome(m, body.outcome, allow_na=False))
        shares, spent = position(con, me["id"], m)
        q, b = m["q"], m["b"]
        if body.action == "buy":
            room = me["balance"] + DEBT_LIMIT
            if body.amount > room + 1e-9:
                raise HTTPException(400, f"that would put you over {DEBT_LIMIT:g} beers of debt")
            paid = min(body.amount, room)
            sh = shares_for_spend(q, i, b, paid)
        else:
            if body.amount > shares[i] + 1e-9:
                raise HTTPException(400, "you don't hold that many shares")
            sh = -min(body.amount, shares[i])
            nq = list(q); nq[i] += sh
            paid = cost(nq, b) - cost(q, b)  # negative = refund
        nq = list(q); nq[i] += sh
        shares[i] += sh
        p_after = probs(nq, b)
        con.execute("UPDATE pm_markets SET q=? WHERE id=?", (json.dumps(nq), mid))
        con.execute("UPDATE pm_users SET balance = balance - ? WHERE id=?", (paid, me["id"]))
        con.execute(
            "INSERT INTO pm_positions(user_id, market_id, shares, spent) VALUES(?,?,?,?) "
            "ON CONFLICT(user_id, market_id) DO UPDATE SET shares=excluded.shares, spent=excluded.spent",
            (me["id"], mid, json.dumps(shares), spent + paid),
        )
        con.execute(
            "INSERT INTO pm_trades(market_id, user_id, idx, shares, cost, probs_after, ts)"
            " VALUES(?,?,?,?,?,?,?)",
            (mid, me["id"], i, sh, paid, json.dumps(p_after), now_ms()),
        )
        return {"shares": sh, "cost": paid, "probs": pot_probs(stakes(con, m))}

    return write(go)


class NewOption(BaseModel):
    label: str = Field(min_length=1, max_length=60)


@router.post("/markets/{mid}/options")
def add_option(mid: int, body: NewOption, request: Request, x_pm_key: str = Header(None)):
    """Bettors can add an answer to a multiple-choice market. The new option is
    priced like the current least likely one; the other prices shrink to make room
    (the house pays for it: worst-case loss grows from b·ln N to b·ln(N+1))."""
    enforce_origin(request)
    label = body.label.strip()

    def go(con):
        me = user_by_key(con, x_pm_key)
        m = visible_market(con, mid, me["id"])
        if m["kind"] != "choice" or m["outcomes"] == ["Yes", "No"]:
            raise HTTPException(400, "only multiple-choice markets take new options")
        if m["exhaustive"]:
            raise HTTPException(400, "this market's options are fixed")
        if m["status"] != "open" or (m["closes_at"] and now_ms() > m["closes_at"]):
            raise HTTPException(400, "trading is closed")
        if not label:
            raise HTTPException(400, "empty option")
        if len(m["outcomes"]) >= MAX_OPTIONS:
            raise HTTPException(400, f"max {MAX_OPTIONS} options")
        if label.lower() in (o.lower() for o in m["outcomes"]):
            raise HTTPException(400, "that option already exists")
        q = m["q"] + [min(m["q"])]
        outs = m["outcomes"] + [label]
        con.execute("UPDATE pm_markets SET outcomes=?, q=? WHERE id=?",
                    (json.dumps(outs, ensure_ascii=False), json.dumps(q), mid))
        return me["name"], m["question"], len(outs) - 1

    who, question, idx = write(go)
    tg(f"🍺 {who} added option “{label}” to market #{mid}: {question}\n{PAGE_URL}#m{mid}")
    return {"index": idx}


class Suggest(BaseModel):
    outcome: str = Field(default="", max_length=4)   # option index as text, or "NA"
    value: float | None = None                         # amount markets: the number
    note: str = Field(default="", max_length=500)


@router.post("/markets/{mid}/suggest")
def suggest(mid: int, body: Suggest, request: Request, x_pm_key: str = Header(None)):
    enforce_origin(request)

    def go(con):
        me = user_by_key(con, x_pm_key)
        m = visible_market(con, mid, me["id"])
        if m["status"] != "open":
            raise HTTPException(400, "already resolved")
        o, v = resolve_target(m, body.outcome, body.value)
        recent = con.execute(
            "SELECT COUNT(*) FROM pm_suggestions WHERE user_id=? AND ts > ?",
            (me["id"], now_ms() - 3600_000),
        ).fetchone()[0]
        if recent >= 10:
            raise HTTPException(429, "easy there, max 10 suggestions an hour")
        con.execute(
            "INSERT INTO pm_suggestions(market_id, user_id, outcome, note, ts) VALUES(?,?,?,?,?)",
            (mid, me["id"], o if v is None else f"{o}={v!r}", body.note.strip(), now_ms()),
        )
        return me["name"], m, o, v

    who, m, o, v = write(go)
    if v is None:
        lab = outcome_label(m, o)
    elif m["kind"] == "date":
        lab = time.strftime("%-d %b %Y", time.gmtime(v / 1000))
    else:
        lab = f"{fmt_num(v)} {m['unit']}".strip()
    note = f"\n“{body.note.strip()}”" if body.note.strip() else ""
    sent = tg(f"🍺 {who} suggests resolving market #{mid} as {lab}\n"
              f"{m['question']}{note}\n{PAGE_URL}#m{mid}")
    return {"sent": sent}


class Resolve(BaseModel):
    outcome: str = Field(default="", max_length=4)   # winning option index as text, or "NA"
    value: float | None = None                         # amount markets: the actual number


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
        o, v = resolve_target(m, body.outcome, body.value)
        paid = 0
        pool, out = pool_stats(con, m)
        win = None if o == "NA" else int(o)
        for uid, sh, spent in con.execute(
            "SELECT user_id, shares, spent FROM pm_positions WHERE market_id=?", (mid,)
        ).fetchall():
            pay = payout(m, pool, out, json.loads(sh), spent, win, v)
            if abs(pay) > 1e-12:
                con.execute("UPDATE pm_users SET balance = balance + ? WHERE id=?", (pay, uid))
                paid += 1
        con.execute(
            "UPDATE pm_markets SET status='resolved', outcome=?, value=?, resolved_at=? WHERE id=?",
            (o, v, now_ms(), mid),
        )
        return {"paid": paid}

    return write(go)


def new_key():
    return secrets.token_urlsafe(18)
