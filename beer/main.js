// Beer Market: a prediction market for a handful of friends. Beers are the tokens.
// Your personal link (?k=...) is your login; it's kept in localStorage so the
// bare page works afterwards too. Backend: smolback /api/pm (server/pm.py).

const API = "https://46-62-200-155.sslip.io/api/pm";
const app = document.getElementById("app");

// ── key handling ──────────────────────────────────────────────────────────
function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
function load(k) { try { return localStorage.getItem(k); } catch { return null; } }
const urlKey = new URLSearchParams(location.search).get("k");
if (urlKey) store("beerKey", urlKey);
const KEY = urlKey || load("beerKey");

// ── state ─────────────────────────────────────────────────────────────────
let S = null;                     // server state
let tab = "markets";
let openId = parseHash();
let showResolved = false;
const form = {};                  // per-market UI state

function parseHash() { const m = location.hash.match(/^#m(\d+)$/); return m ? +m[1] : null; }
window.addEventListener("hashchange", () => { openId = parseHash(); tab = "markets"; render(); scrollToOpen(); });

// ── utils ─────────────────────────────────────────────────────────────────
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const beers = (x) => (Math.abs(x) < 0.005 ? "0" : x.toFixed(Math.abs(x) >= 100 ? 0 : 2).replace(/\.?0+$/, ""));
const pct = (p) => `${Math.round(p * 100)}%`;
const ago = (ms) => {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
const when = (ms) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

let toastT;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2600);
}

async function api(path, body) {
  const r = await fetch(API + path, {
    method: body ? "POST" : "GET",
    headers: { "X-PM-Key": KEY || "", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    let d = data.detail;
    if (Array.isArray(d)) d = d.map((x) => x.msg).join(", ");
    const e = new Error(d || `HTTP ${r.status}`); e.status = r.status; throw e;
  }
  return data;
}

// ── LMSR (mirrors server/pm.py, for live previews) ─────────────────────────
function cost(qy, qn, b) { const m = Math.max(qy, qn); return m + b * Math.log(Math.exp((qy - m) / b) + Math.exp((qn - m) / b)); }
function pYes(qy, qn, b) { return 1 / (1 + Math.exp((qn - qy) / b)); }
function sharesFor(qs, qo, b, spend) { const c = cost(qs, qo, b) + spend; return c + b * Math.log(1 - Math.exp((qo - c) / b)) - qs; }

function preview(m, f) {
  const yes = f.side === "YES";
  const qs = yes ? m.q_yes : m.q_no, qo = yes ? m.q_no : m.q_yes;
  if (f.mode === "buy") {
    const sh = sharesFor(qs, qo, m.b, f.amount);
    const nq = qs + sh;
    const p = yes ? pYes(nq, qo, m.b) : pYes(qo, nq, m.b);
    return { shares: sh, cost: f.amount, pAfter: p };
  }
  const nq = qs - f.amount;
  const refund = cost(yes ? qs : qo, yes ? qo : qs, m.b) - cost(yes ? nq : qo, yes ? qo : nq, m.b);
  const p = yes ? pYes(nq, qo, m.b) : pYes(qo, nq, m.b);
  return { shares: f.amount, cost: refund, pAfter: p };
}

// ── rendering ─────────────────────────────────────────────────────────────
function spark(hist, resolvedOutcome) {
  if (!hist || hist.length < 2) hist = [[0, 0.5], [1, 0.5]];
  // x = trade number, not time: a few quick trades shouldn't squash into one pixel.
  const pts = hist.map((h, i) => [i, h[1]]);
  const W = 300, H = 70, pad = 4;
  const x = (i) => (i / (pts.length - 1)) * W;
  const y = (p) => pad + (1 - p) * (H - 2 * pad);
  let d = `M0 ${y(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i][0]).toFixed(1)} V${y(pts[i][1]).toFixed(1)}`;
  d += ` H${W}`;
  const col = resolvedOutcome === "NO" ? "var(--no)" : resolvedOutcome === "NA" ? "var(--na)" : "var(--yes)";
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="YES chance over time">
    <line x1="0" x2="${W}" y1="${y(0.5)}" y2="${y(0.5)}" stroke="var(--line)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
    <path d="${d}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

function marketCard(m) {
  const open = openId === m.id;
  const mine = m.mine.yes > 1e-6 || m.mine.no > 1e-6;
  const status = m.status === "resolved"
    ? `<span class="tag ${m.outcome}">${m.outcome === "NA" ? "cancelled" : m.outcome}</span>`
    : !m.trading_open ? `<span class="tag closed">closed</span>` : "";
  const sub = [`by ${esc(m.creator)}`, ago(m.created_at)];
  if (m.closes_at && m.status === "open") sub.push(m.trading_open ? `closes ${when(m.closes_at)}` : `closed ${when(m.closes_at)}`);
  let html = `<div class="card" id="m${m.id}">
    <div class="mk" data-open="${m.id}">
      <div><div class="q">${esc(m.question)}${status}</div><div class="sub">${sub.join(" · ")}</div>
      ${mine ? `<div class="mine">You: ${m.mine.yes > 1e-6 ? `${beers(m.mine.yes)} YES` : ""}${m.mine.yes > 1e-6 && m.mine.no > 1e-6 ? " + " : ""}${m.mine.no > 1e-6 ? `${beers(m.mine.no)} NO` : ""}</div>` : ""}</div>
      <div class="pct">${pct(m.p_yes)}<small>chance YES</small></div>
      <div class="bar"><i style="width:${(m.p_yes * 100).toFixed(1)}%"></i></div>
    </div>`;
  if (open) html += detail(m);
  return html + `</div>`;
}

function detail(m) {
  const f = (form[m.id] ||= { mode: "buy", side: "YES", amount: Math.min(1, S.me.balance) || 0, sug: null, note: "" });
  let h = `<div class="detail">`;
  if (m.details) h += `<p>${esc(m.details)}</p>`;
  h += spark(m.history, m.status === "resolved" ? m.outcome : null);
  if (m.holders.length) {
    h += `<div class="holders">${m.holders.map((x) => `${esc(x.name)}: ${[x.yes > 1e-6 ? `${beers(x.yes)} YES` : "", x.no > 1e-6 ? `${beers(x.no)} NO` : ""].filter(Boolean).join(" + ")}`).join(" · ")}</div>`;
  }

  if (m.status === "resolved") {
    const won = m.outcome === "NA" ? m.mine.spent : m.outcome === "YES" ? m.mine.yes : m.mine.no;
    h += `<div class="lbl">Resolved ${m.resolved_at ? when(m.resolved_at) : ""}</div>`;
    if (m.mine.spent || won) h += `<div class="preview">You put in <b>${beers(m.mine.spent)}</b> 🍺 and got back <b>${beers(won)}</b> 🍺.</div>`;
    return h + `</div>`;
  }

  if (m.trading_open) {
    const held = f.side === "YES" ? m.mine.yes : m.mine.no;
    const max = f.mode === "buy" ? S.me.balance : held;
    if (f.amount > max) f.amount = +max.toFixed(2);
    const canSell = m.mine.yes > 1e-6 || m.mine.no > 1e-6;
    h += `<div class="lbl">${f.mode === "buy" ? "Bet" : "Sell"}</div>
      <div class="seg"><button class="YES ${f.side === "YES" ? "on" : ""}" data-side="YES" data-m="${m.id}">YES ${pct(m.p_yes)}</button>
      <button class="NO ${f.side === "NO" ? "on" : ""}" data-side="NO" data-m="${m.id}">NO ${pct(1 - m.p_yes)}</button></div>
      <div class="row"><input type="range" min="0" max="${Math.max(max, 0.01).toFixed(2)}" step="0.05" value="${f.amount}" data-amt="${m.id}" ${max <= 0 ? "disabled" : ""}>
      <input type="number" min="0" max="${max.toFixed(2)}" step="0.1" inputmode="decimal" value="${f.amount}" data-amtn="${m.id}" ${max <= 0 ? "disabled" : ""}></div>
      <div class="preview" id="pv${m.id}">${previewText(m, f, max)}</div>
      <button class="go" data-trade="${m.id}" ${f.amount > 0 && f.amount <= max + 1e-9 ? "" : "disabled"}>${f.mode === "buy" ? `Bet ${beers(f.amount)} 🍺 on ${f.side}` : `Sell ${beers(f.amount)} ${f.side}`}</button>
      ${canSell || f.mode === "sell" ? `<button class="toggle" data-mode="${m.id}">${f.mode === "buy" ? "Sell shares instead →" : "← Back to betting"}</button>` : ""}`;
  } else {
    h += `<div class="lbl">Trading closed, waiting for Matti to resolve</div>`;
  }

  h += `<div class="lbl">Know the answer?</div>
    <div class="seg3"><button class="YES ${f.sug === "YES" ? "on" : ""}" data-sug="YES" data-m="${m.id}">YES</button>
    <button class="NO ${f.sug === "NO" ? "on" : ""}" data-sug="NO" data-m="${m.id}">NO</button>
    <button class="NA ${f.sug === "NA" ? "on" : ""}" data-sug="NA" data-m="${m.id}">Cancel</button></div>
    ${f.sug ? `<div class="row"><input type="text" maxlength="500" placeholder="Proof / comment (optional)" value="${esc(f.note)}" data-note="${m.id}"></div>
    <button class="go ghost" data-suggest="${m.id}">Suggest ${f.sug === "NA" ? "cancelling" : f.sug} to Matti</button>` : ""}`;

  if (S.me.is_admin) {
    h += `<div class="admin"><div class="lbl" style="margin-top:0">Admin: resolve</div>
      <div class="seg3"><button class="YES on" data-resolve="YES" data-m="${m.id}">YES</button>
      <button class="NO on" data-resolve="NO" data-m="${m.id}">NO</button>
      <button class="NA on" data-resolve="NA" data-m="${m.id}">N/A</button></div></div>`;
  }
  return h + `</div>`;
}

function previewText(m, f, max) {
  if (max <= 0) return f.mode === "buy" ? "You're out of beer 🍺" : `You have no ${f.side} shares.`;
  if (!(f.amount > 0)) return "Pick an amount.";
  const r = preview(m, f);
  if (f.mode === "buy") {
    return `Get <b>${beers(r.shares)} ${f.side}</b> shares. If ${f.side} wins you get <b>${beers(r.shares)} 🍺</b> (+${beers(r.shares - r.cost)}). Moves YES to ${pct(r.pAfter)}.`;
  }
  return `Get <b>${beers(r.cost)} 🍺</b> back now. Moves YES to ${pct(r.pAfter)}.`;
}

function renderMarkets() {
  const open = S.markets.filter((m) => m.status === "open");
  const done = S.markets.filter((m) => m.status !== "open");
  if (!S.markets.length) return `<div class="empty">No markets yet.<br>Tap <b>New</b> and ask something.</div>`;
  let h = open.map(marketCard).join("") || `<div class="empty">Nothing open right now.</div>`;
  if (done.length) {
    h += `<button class="toggle" id="toggleResolved">${showResolved ? "Hide" : "Show"} ${done.length} resolved</button>`;
    if (showResolved) h += done.map(marketCard).join("");
  }
  return h;
}

function renderPeople() {
  const ppl = [...S.people].sort((a, b) => b.worth - a.worth);
  return `<div class="card people">${ppl.map((p, i) => `<div class="p"><div class="rank">${i === 0 ? "👑" : i + 1}</div>
    <div>${esc(p.name)}${p.name === S.me.name ? " (you)" : ""}</div>
    <div class="num">${beers(p.worth)} 🍺<small>${beers(p.balance)} in hand</small></div></div>`).join("")}</div>
    <p class="sub" style="text-align:center">Worth = beers in hand + open bets at today's odds. Everyone started with ${beers(S.start_balance)} 🍺.</p>`;
}

function renderNew() {
  return `<div class="card">
    <div class="lbl" style="margin-top:0">Question (yes / no)</div>
    <input type="text" id="nq" maxlength="200" placeholder="Will Nikolas be on time on Friday?">
    <div class="lbl">Details / how it resolves (optional)</div>
    <textarea id="nd" maxlength="2000" placeholder="On time = within 5 min of the agreed time."></textarea>
    <div class="lbl">Betting closes (optional)</div>
    <input type="datetime-local" id="nc">
    <button class="go" id="create" style="margin-top:16px">Create market</button>
    <p class="sub">Only Matti resolves markets. Anyone can suggest an answer from the market page.</p>
  </div>`;
}

function render() {
  if (!KEY) {
    app.innerHTML = `<div class="gate"><div class="big">🍺</div><h1>Beer Market</h1><p class="sub">You need your personal link to get in. Ask Matti.</p></div>`;
    return;
  }
  if (!S) { app.innerHTML = `<div class="gate"><div class="big">🍺</div><p class="sub">Pouring…</p></div>`; return; }
  const body = tab === "markets" ? renderMarkets() : tab === "people" ? renderPeople() : renderNew();
  app.innerHTML = `<header><div class="wrap"><div><h1>🍺 Beer Market</h1><div class="hi">Hi ${esc(S.me.name)}${S.me.is_admin ? " · admin" : ""}</div></div>
      <div class="bal">${beers(S.me.balance)} 🍺</div></div></header>
    <main class="wrap">${body}</main>
    <nav><div class="wrap">
      <button data-tab="markets" class="${tab === "markets" ? "on" : ""}">Markets</button>
      <button data-tab="people" class="${tab === "people" ? "on" : ""}">People</button>
      <button data-tab="new" class="${tab === "new" ? "on" : ""}">＋ New</button>
    </div></nav>`;
}

function scrollToOpen() {
  if (openId == null) return;
  requestAnimationFrame(() => document.getElementById(`m${openId}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

async function refresh() {
  try {
    S = await api("/state");
    if (openId != null && S.markets.some((m) => m.id === openId && m.status !== "open")) showResolved = true;
    render();
  } catch (e) {
    if (e.status === 401) { store("beerKey", null); app.innerHTML = `<div class="gate"><div class="big">🍺</div><h1>Link not recognised</h1><p class="sub">Ask Matti for your personal link.</p></div>`; return; }
    if (!S) app.innerHTML = `<div class="gate"><div class="big">😵</div><p class="sub">Couldn't reach the bar: ${esc(e.message)}</p><button onclick="location.reload()">Retry</button></div>`;
    else toast(`Offline? ${e.message}`);
  }
}

// ── events ────────────────────────────────────────────────────────────────
const market = (id) => S.markets.find((m) => m.id === +id);

app.addEventListener("click", async (ev) => {
  const t = ev.target.closest("button, [data-open]");
  if (!t) return;
  const d = t.dataset;
  if (d.tab) { tab = d.tab; render(); window.scrollTo(0, 0); return; }
  if (d.open) {
    openId = openId === +d.open ? null : +d.open;
    history.replaceState(null, "", openId ? `#m${openId}` : location.pathname + location.search);
    render(); return;
  }
  if (t.id === "toggleResolved") { showResolved = !showResolved; render(); return; }
  if (d.side) { form[d.m].side = d.side; render(); return; }
  if (d.mode) { const f = form[d.mode]; f.mode = f.mode === "buy" ? "sell" : "buy";
    const m = market(d.mode); if (f.mode === "sell" && m.mine[f.side.toLowerCase()] < 1e-6) f.side = m.mine.yes > 1e-6 ? "YES" : "NO";
    f.amount = f.mode === "sell" ? +m.mine[f.side.toLowerCase()].toFixed(2) : Math.min(1, S.me.balance); render(); return; }
  if (d.sug) { form[d.m].sug = form[d.m].sug === d.sug ? null : d.sug; render(); return; }

  if (d.trade) {
    const f = form[d.trade], m = market(d.trade);
    const max = f.mode === "buy" ? S.me.balance : m.mine[f.side.toLowerCase()];
    const amount = Math.min(f.amount, max);  // the server re-checks
    t.disabled = true;
    try {
      const r = await api(`/markets/${d.trade}/trade`, { side: f.side, action: f.mode, amount });
      toast(f.mode === "buy" ? `🍻 Got ${beers(r.shares)} ${f.side}` : `Sold for ${beers(-r.cost)} 🍺`);
      if (f.mode === "sell") f.mode = "buy";
      f.amount = 0;
      await refresh();
      f.amount = Math.min(1, S.me.balance); render();
    } catch (e) { toast(e.message); t.disabled = false; }
    return;
  }
  if (d.suggest) {
    const f = form[d.suggest];
    t.disabled = true;
    try {
      const r = await api(`/markets/${d.suggest}/suggest`, { outcome: f.sug, note: f.note || "" });
      toast(r.sent ? "📨 Sent to Matti" : "Saved (Matti will see it)");
      f.sug = null; f.note = ""; render();
    } catch (e) { toast(e.message); t.disabled = false; }
    return;
  }
  if (d.resolve) {
    const m = market(d.m);
    if (!confirm(`Resolve "${m.question}" as ${d.resolve}? This pays out and can't be undone.`)) return;
    try { await api(`/markets/${d.m}/resolve`, { outcome: d.resolve }); toast("Resolved ✅"); showResolved = true; await refresh(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (t.id === "create") {
    const q = document.getElementById("nq").value.trim();
    const details = document.getElementById("nd").value.trim();
    const c = document.getElementById("nc").value;
    if (q.length < 3) return toast("Write a question first");
    t.disabled = true;
    try {
      const r = await api("/markets", { question: q, details, closes_at: c ? new Date(c).getTime() : null });
      tab = "markets"; openId = r.id; history.replaceState(null, "", `#m${r.id}`);
      await refresh(); scrollToOpen(); toast("Market's open 🍺");
    } catch (e) { toast(e.message); t.disabled = false; }
  }
});

// Amount inputs update the preview in place (no full re-render, so the slider keeps focus).
app.addEventListener("input", (ev) => {
  const t = ev.target, d = t.dataset;
  if (d.note) { form[d.note].note = t.value; return; }
  const id = d.amt || d.amtn;
  if (!id) return;
  const f = form[id], m = market(id);
  const max = f.mode === "buy" ? S.me.balance : m.mine[f.side.toLowerCase()];
  let v = parseFloat(t.value); if (!(v >= 0)) v = 0; if (v > max) v = max;
  f.amount = Math.round(v * 100) / 100;
  const card = document.getElementById(`m${id}`);
  if (d.amt) card.querySelector("[data-amtn]").value = f.amount; else card.querySelector("[data-amt]").value = f.amount;
  card.querySelector(`#pv${id}`).innerHTML = previewText(m, f, max);
  const go = card.querySelector("[data-trade]");
  go.disabled = !(f.amount > 0);
  go.textContent = f.mode === "buy" ? `Bet ${beers(f.amount)} 🍺 on ${f.side}` : `Sell ${beers(f.amount)} ${f.side}`;
});

// Light polling so prices stay fresh; skip while someone is typing or sliding.
setInterval(() => {
  if (!KEY || document.hidden) return;
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA/.test(a.tagName)) return;
  refresh();
}, 20000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && KEY) refresh(); });

render();
if (KEY) refresh().then(scrollToOpen);
