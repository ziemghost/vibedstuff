// Beer Market: a prediction market for a handful of friends. Beers are the tokens.
// Markets are yes/no, multiple choice, or amount (a number range in brackets). Your personal link (?k=...) is your login; it's kept in localStorage so the
// bare page works afterwards too. Backend: smolback /api/pm (server/pm.py).

const API = "https://46-62-200-155.sslip.io/api/pm";
const app = document.getElementById("app");

// ── key handling ──────────────────────────────────────────────────────────
function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
function load(k) { try { return localStorage.getItem(k); } catch { return null; } }
// The first link opened in a browser is its identity for good (Matti: a shared link
// is fine, but people keep using their own id). Someone else's link opened here is
// ignored silently; we only pass it along so the server can tell Matti.
const urlKey = new URLSearchParams(location.search).get("k");
const storedKey = load("beerKey");
let KEY, SHARED = null;
if (storedKey && urlKey && urlKey !== storedKey) { KEY = storedKey; SHARED = urlKey; }
else { if (urlKey) store("beerKey", urlKey); KEY = urlKey || storedKey; }
// Random per-browser id (kept like a cookie) so the server can tell Matti when a
// personal link gets opened in someone else's browser.
let DEVICE = load("beerDevice");
if (!DEVICE) { DEVICE = (crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)); store("beerDevice", DEVICE); }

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
    headers: { "X-PM-Key": KEY || "", "X-PM-Device": DEVICE, ...(SHARED ? { "X-PM-Shared": SHARED } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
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
function lse(xs, b) { const m = Math.max(...xs); return m + b * Math.log(xs.reduce((s, x) => s + Math.exp((x - m) / b), 0)); }
function sharesFor(q, i, b, spend) {
  const c = lse(q, b) + spend, others = lse(q.filter((_, j) => j !== i), b);
  return c + b * Math.log(1 - Math.exp((others - c) / b)) - q[i];
}

// Displayed chance = share of the beers bet on each option (pot share), like the server.
function potShare(st, i) { const t = st.reduce((a, c) => a + Math.max(0, c), 0); return t > 1e-9 ? Math.max(0, st[i]) / t : 1 / st.length; }
function preview(m, f) {
  const q = [...m.q], st = [...(m.stakes || m.outcomes.map(() => 0))];
  if (f.mode === "buy") {
    const sh = sharesFor(q, f.pick, m.b, f.amount);
    st[f.pick] += f.amount;
    return { shares: sh, cost: f.amount, pAfter: potShare(st, f.pick) };
  }
  const before = lse(q, m.b);
  q[f.pick] -= f.amount;
  const cost = before - lse(q, m.b);
  st[f.pick] -= cost;
  return { shares: f.amount, cost, pAfter: potShare(st, f.pick) };
}

// ── rendering ─────────────────────────────────────────────────────────────
const COLORS = ["#4fc27a", "#e86a5a", "#f2a93b", "#5aa9e8", "#c07be8", "#e8d35a", "#5ae8d0", "#e85aa9", "#a9e85a", "#b3a28a"];
const isYN = (m) => m.outcomes.length === 2 && m.outcomes[0] === "Yes" && m.outcomes[1] === "No";
const color = (m, i) => (isYN(m) ? (i === 0 ? "var(--yes)" : "var(--no)") : COLORS[i % COLORS.length]);
const label = (m, o) => (o === "NA" ? "cancelled" : m.value != null ? fmtVal(m, m.value) : m.outcomes[+o]);
const buyRoom = () => S.me.balance + S.debt_limit;
const ordered = (m) => m.kind === "amount" || m.kind === "date";
const DAY = 86400000;
const fmtDate = (ms, year) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
const fmtVal = (m, v) => (m.kind === "date" ? fmtDate(v, true) : `${beers(v)}${m.unit ? " " + esc(m.unit) : ""}`);
// Market's expected value: bracket midpoints weighted by probability (edge brackets
// get a midpoint one half-step beyond their cut).
function bounds(m) {
  const c = m.cuts, n = c.length;
  const step = n > 1 ? (c[n - 1] - c[0]) / (n - 1) : (m.kind === "date" ? 7 * DAY : Math.abs(c[0]) || 1);
  return [[c[0] - step, c[0]], ...c.slice(1).map((x, i) => [c[i], x]), [c[n - 1], c[n - 1] + step]];
}
const fmtEst = (m, v) => (m.kind === "date" ? fmtDate(v) : `${beers(Math.round(v * 10) / 10)}${m.unit ? " " + esc(m.unit) : ""}`);
function avg(m) { return bounds(m).reduce((s, [a, b], i) => s + m.probs[i] * (a + b) / 2, 0); }
function median(m) {
  // Treat each bracket as uniform; walk the cumulative probability to 50%.
  const bs = bounds(m); let cum = 0;
  for (let i = 0; i < bs.length; i++) {
    const p = m.probs[i];
    if (cum + p >= 0.5) return bs[i][0] + ((0.5 - cum) / p) * (bs[i][1] - bs[i][0]);
    cum += p;
  }
  return bs[bs.length - 1][1];
}
const stats = (m) => `<div class="stats">median <b>~${fmtEst(m, median(m))}</b> · avg <b>~${fmtEst(m, avg(m))}</b></div>`;
const bracketOf = (m, v) => m.cuts.filter((c) => v >= c).length;
function histo(m) {
  const mx = Math.max(...m.probs);
  return `<div class="histo">${m.probs.map((p, i) => `<i title="${esc(m.outcomes[i])} ${pct(p)}" style="height:${Math.max(4, (p / mx) * 100).toFixed(0)}%;background:${color(m, i)}"></i>`).join("")}</div>
    <div class="hlab"><span>${esc(m.outcomes[0])}</span><span>${esc(m.outcomes[m.outcomes.length - 1])}</span></div>`;
}
const sharesTxt = (m, sh) => sh.map((x, i) => (x > 1e-6 ? `${beers(x)} ${esc(m.outcomes[i])}` : "")).filter(Boolean).join(" + ");

function spark(m) {
  let hist = m.history;
  if (hist.length < 2) hist = [hist[0], hist[0]];
  // x = trade number, not time: a few quick trades shouldn't squash into one pixel.
  const W = 300, H = 70, pad = 4;
  const x = (i) => (i / (hist.length - 1)) * W;
  const y = (p) => pad + (1 - p) * (H - 2 * pad);
  const lines = isYN(m) ? [0] : m.outcomes.map((_, i) => i);
  const won = m.status === "resolved" && m.outcome !== "NA" ? +m.outcome : null;
  const paths = lines.map((k) => {
    let d = `M0 ${y(hist[0][1][k])}`;
    for (let i = 1; i < hist.length; i++) d += ` H${x(i).toFixed(1)} V${y(hist[i][1][k]).toFixed(1)}`;
    d += ` H${W}`;
    const dim = won != null && won !== k && !isYN(m);
    const col = isYN(m) && m.status === "resolved" ? (m.outcome === "1" ? "var(--no)" : m.outcome === "NA" ? "var(--na)" : "var(--yes)") : color(m, k);
    return `<path d="${d}" fill="none" stroke="${col}" stroke-width="2" opacity="${dim ? 0.3 : 1}" vector-effect="non-scaling-stroke"/>`;
  }).join("");
  const mid = isYN(m) ? 0.5 : 1 / m.outcomes.length;
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="chances over time">
    <line x1="0" x2="${W}" y1="${y(mid)}" y2="${y(mid)}" stroke="var(--line)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>${paths}</svg>`;
}

function optionRows(m, limit) {
  const order = m.probs.map((p, i) => [p, i]);
  if (!ordered(m)) order.sort((a, b) => b[0] - a[0]);
  const shown = limit ? order.slice(0, limit) : order;
  let h = shown.map(([p, i]) => `<div class="opt"><span class="dot" style="background:${color(m, i)}"></span>
    <span class="ol">${esc(m.outcomes[i])}${m.status === "resolved" && m.outcome === String(i) ? " ✅" : ""}</span><span class="op">${pct(p)}</span>
    <span class="ob"><i style="width:${(p * 100).toFixed(1)}%;background:${color(m, i)}"></i></span></div>`).join("");
  if (limit && order.length > limit) h += `<div class="sub">+${order.length - limit} more</div>`;
  return `<div class="opts">${h}</div>`;
}

function marketCard(m) {
  const open = openId === m.id;
  const mine = m.mine.shares.some((x) => x > 1e-6);
  const status = m.status === "resolved"
    ? `<span class="tag ${m.outcome === "NA" ? "NA" : isYN(m) ? (m.outcome === "0" ? "YES" : "NO") : "YES"}">${esc(label(m, m.outcome))}</span>`
    : !m.trading_open ? `<span class="tag closed">closed</span>` : "";
  const sub = [`by ${esc(m.creator)}`, ago(m.created_at)];
  if (m.hidden_from.length) sub.push(`🤫 hidden from ${m.hidden_from.map(esc).join(", ")}`);
  if (m.closes_at && m.status === "open") sub.push(m.trading_open ? `closes ${when(m.closes_at)}` : `closed ${when(m.closes_at)}`);
  const head = `<div><div class="q">${esc(m.question)}${status}</div><div class="sub">${sub.join(" · ")}</div>
      ${mine ? `<div class="mine">You: ${beers(m.mine.spent)} 🍺 in · ${m.status === "resolved" ? "" : `worth ~${beers(payouts(m).reduce((s, x, i) => s + x * m.probs[i], 0))} 🍺 · `}on ${m.outcomes.map((o, i) => (m.mine.shares[i] > 1e-6 ? esc(o) : "")).filter(Boolean).join(", ")}</div>` : ""}</div>`;
  let html = `<div class="card" id="m${m.id}"><div class="mk" data-open="${m.id}">${head}`;
  html += isYN(m)
    ? `<div class="pct">${pct(m.probs[0])}<small>chance YES</small></div>
       <div class="bar"><i style="width:${(m.probs[0] * 100).toFixed(1)}%"></i></div>`
    : ordered(m)
      ? `${m.status === "resolved" && m.value != null ? `<div class="pct est">${fmtVal(m, m.value)}<small>actual</small></div>` : "<div></div>"}
         <div style="grid-column:1/-1">${histo(m)}${stats(m)}</div>`
      : `<div></div><div style="grid-column:1/-1">${optionRows(m, open ? 0 : 3)}</div>`;
  html += `</div>`;
  if (open) html += detail(m);
  return html + `</div>`;
}

function pickButtons(m, attr, selected, extraNA) {
  if (isYN(m)) {
    const cls = extraNA ? "seg3" : "seg";
    return `<div class="${cls}"><button class="YES ${selected === "0" ? "on" : ""}" ${attr}="0" data-m="${m.id}">YES${attr === "data-pick" ? " " + pct(m.probs[0]) : ""}</button>
      <button class="NO ${selected === "1" ? "on" : ""}" ${attr}="1" data-m="${m.id}">NO${attr === "data-pick" ? " " + pct(m.probs[1]) : ""}</button>
      ${extraNA ? `<button class="NA ${selected === "NA" ? "on" : ""}" ${attr}="NA" data-m="${m.id}">${extraNA}</button>` : ""}</div>`;
  }
  let h = m.outcomes.map((o, i) => `<button class="pick ${selected === String(i) ? "on" : ""}" ${attr}="${i}" data-m="${m.id}" style="--c:${color(m, i)}">
    <span class="dot" style="background:${color(m, i)}"></span>${esc(o)}${attr === "data-pick" ? `<span class="op">${pct(m.probs[i])}</span>` : ""}</button>`).join("");
  if (extraNA) h += `<button class="pick ${selected === "NA" ? "on" : ""}" ${attr}="NA" data-m="${m.id}" style="--c:var(--na)">${extraNA}</button>`;
  return `<div class="picks">${h}</div>`;
}

function detail(m) {
  const f = (form[m.id] ||= { mode: "buy", pick: 0, amount: 1, sug: null, note: "" });
  let h = `<div class="detail">`;
  if (m.details) h += `<p>${esc(m.details)}</p>`;
  h += spark(m);
  if (m.holders.length) h += `<div class="holders">${m.holders.map((x) => `${esc(x.name)}: ${sharesTxt(m, x.shares)}`).join(" · ")}</div>`;

  if (m.status === "resolved") {
    const w = +m.outcome, refund = m.outcome === "NA" || !(m.outstanding[w] > 1e-9);
    const won = refund ? m.mine.spent : (m.mine.shares[w] || 0) * m.pool / m.outstanding[w];
    h += `<div class="lbl">Resolved ${m.resolved_at ? when(m.resolved_at) : ""}: ${esc(label(m, m.outcome))}</div>`;
    if (m.mine.spent || won) h += `<div class="preview">You put in <b>${beers(m.mine.spent)}</b> 🍺 and got back <b>${beers(won)}</b> 🍺.</div>`;
    return h + `</div>`;
  }

  if (m.mine.shares.some((x) => x > 1e-6)) h += positionBox(m);

  if (m.trading_open) {
    const max = f.mode === "buy" ? buyRoom() : m.mine.shares[f.pick];
    if (f.amount > max) f.amount = Math.max(0, +max.toFixed(2));
    const canSell = m.mine.shares.some((x) => x > 1e-6);
    const chips = f.mode === "buy" ? [1, 2, 3] : [];
    const guess = m.kind === "amount" && f.mode === "buy"
      ? `<div class="row"><input type="number" step="${m.integer ? 1 : "any"}" inputmode="${m.integer ? "numeric" : "decimal"}" placeholder="Your guess${m.unit ? ` (${esc(m.unit)})` : ""}" data-guess="${m.id}" value="${esc(f.guess ?? "")}" style="width:100%;text-align:left"></div><div class="sub" style="margin:-4px 0 8px">…or tap a bracket</div>`
      : "";
    const canAdd = m.kind === "choice" && !isYN(m) && !m.exhaustive && f.mode === "buy" && m.outcomes.length < 10;
    const addOpt = canAdd ? `<div class="row addopt"><input type="text" maxlength="60" placeholder="Missing an answer? Add it" value="${esc(f.newopt || "")}" data-newopt="${m.id}">
      <button class="ghost" data-addoption="${m.id}">Add</button></div>` : "";
    h += `<div class="lbl">${f.mode === "buy" ? "Bet on" : "Sell"}</div>${guess}${pickButtons(m, "data-pick", String(f.pick))}${addOpt}
      <div class="row">${chips.map((c) => `<button class="chip ${f.amount === c ? "on" : ""}" data-chip="${c}" data-m="${m.id}" ${c > max + 1e-9 ? "disabled" : ""}>${c} 🍺</button>`).join("")}
      <input type="number" min="0" max="${Math.max(max, 0).toFixed(2)}" step="0.5" inputmode="decimal" value="${f.amount}" data-amtn="${m.id}" ${max <= 0 ? "disabled" : ""}></div>
      <div class="preview" id="pv${m.id}">${previewText(m, f, max)}</div>
      <button class="go" data-trade="${m.id}" ${f.amount > 0 && f.amount <= max + 1e-9 ? "" : "disabled"}>${goText(m, f)}</button>
      ${canSell || f.mode === "sell" ? `<button class="toggle" data-mode="${m.id}">${f.mode === "buy" ? "Sell shares instead →" : "← Back to betting"}</button>` : ""}`;
  } else {
    h += `<div class="lbl">Trading closed, waiting for Matti to resolve</div>`;
  }

  if (ordered(m)) {
    const inp = (attr) => m.kind === "date"
      ? `<input type="date" ${attr}="${m.id}" value="${esc(f[attr] || "")}">`
      : `<input type="number" step="${m.integer ? 1 : "any"}" inputmode="${m.integer ? "numeric" : "decimal"}" placeholder="${m.unit ? esc(m.unit) : "number"}" ${attr}="${m.id}" value="${esc(f[attr] || "")}">`;
    h += `<div class="lbl">Know the answer?</div><div class="row">${inp("data-sugv")}<button class="ghost" data-sugna="${m.id}">Cancel?</button></div>
      <div class="row"><input type="text" maxlength="500" placeholder="Proof / comment (optional)" value="${esc(f.note)}" data-note="${m.id}"></div>
      <button class="go ghost" data-suggest="${m.id}">Suggest to Matti</button>`;
    if (S.me.is_admin) {
      h += `<div class="admin"><div class="lbl" style="margin-top:0">Admin: resolve with the actual ${m.kind === "date" ? "date" : "number"}</div>
        <div class="row">${inp("data-resv")}<button class="go" style="width:auto;margin:0" data-resolvev="${m.id}">Resolve</button></div>
        <button class="toggle" data-resolve="NA" data-m="${m.id}">N/A, refund everyone</button></div>`;
    }
    return h + `</div>`;
  }

  h += `<div class="lbl">Know the answer?</div>${pickButtons(m, "data-sug", f.sug, "Cancel")}
    ${f.sug != null ? `<div class="row"><input type="text" maxlength="500" placeholder="Proof / comment (optional)" value="${esc(f.note)}" data-note="${m.id}"></div>
    <button class="go ghost" data-suggest="${m.id}">Suggest ${f.sug === "NA" ? "cancelling" : `“${esc(m.outcomes[+f.sug])}”`} to Matti</button>` : ""}`;

  if (S.me.is_admin) {
    h += `<div class="admin"><div class="lbl" style="margin-top:0">Admin: resolve as</div>${pickButtons(m, "data-resolve", null, "N/A")}</div>`;
  }
  return h + `</div>`;
}

function parseVal(m, raw) {
  if (raw == null || raw === "") return null;
  if (m.kind === "date") { const t = Date.parse(raw + "T12:00:00Z"); return isNaN(t) ? null : t; }
  const v = parseFloat(raw); return isFinite(v) ? v : null;
}

// What this person gets for each possible answer (mirrors pm.py resolve()).
function bracketMids(m) {
  const c = m.cuts, step = c.length > 1 ? (c[c.length - 1] - c[0]) / (c.length - 1) : Math.max(Math.abs(c[0]), 1);
  const lows = [c[0] - step, ...c], highs = [...c, c[c.length - 1] + step].map((h) => (m.integer ? h - 1 : h));
  return lows.map((lo, i) => (lo + highs[i]) / 2);
}
function payouts(m) {
  const sh = m.outcomes.map((_, i) => m.mine.shares[i] || 0);
  return m.outcomes.map((_, win) => {
    if (m.outstanding[win] > 1e-9) return sh[win] * m.pool / m.outstanding[win];
    if (ordered(m) && m.outstanding.some((o) => o > 1e-9)) {
      // Nobody on that bracket: weight each held bracket by D² − d² (d = distance from the
      // answer, taken as mid-bracket; D = furthest held bracket, which gets nothing).
      const mids = bracketMids(m), v = mids[win], held = (i) => m.outstanding[i] > 1e-9;
      const d2 = mids.map((x) => (x - v) ** 2), far = Math.max(...d2.filter((_, i) => held(i)));
      let w = d2.map((d, i) => (held(i) ? far - d : 0));
      let tot = m.outstanding.reduce((s, o, i) => s + o * w[i], 0);
      if (tot <= 1e-12) { w = m.outstanding.map((_, i) => (held(i) ? 1 : 0)); tot = m.outstanding.reduce((s, o, i) => s + o * w[i], 0); }
      return m.pool * sh.reduce((s, x, i) => s + x * w[i], 0) / tot;
    }
    return m.mine.spent;
  });
}
function positionBox(m) {
  const pay = payouts(m), ev = pay.reduce((s, x, i) => s + x * m.probs[i], 0);
  const rows = m.outcomes.map((o, i) => ({ o, i, pay: pay[i], held: m.mine.shares[i] || 0 }))
    .filter((r) => r.held > 1e-6 || ordered(m) || m.outcomes.length <= 4)
    .map((r) => `<div class="pr"><span class="dot" style="background:${color(m, r.i)}"></span><span>${esc(r.o)}${r.held > 1e-6 ? ` <small>${beers(r.held)} shares</small>` : ""}</span>
      <span class="${r.pay - m.mine.spent >= 0 ? "up" : "down"}">${beers(r.pay)} 🍺 <small>(${r.pay - m.mine.spent >= 0 ? "+" : ""}${beers(r.pay - m.mine.spent)})</small></span></div>`).join("");
  return `<div class="pos"><div class="lbl" style="margin-top:0">Your position</div>
    <div class="sub" style="margin:0 0 8px">You put in <b>${beers(m.mine.spent)} 🍺</b>. Worth about <b>${beers(ev)} 🍺</b> at today's odds. If it resolves as…</div>${rows}
    ${rows.length < m.outcomes.length ? `<div class="sub">anything else: ${beers(0)} 🍺 <small>(-${beers(m.mine.spent)})</small></div>` : ""}
    <div class="sub" style="margin-top:6px">Payouts move as others bet (winners split the pot).</div></div>`;
}

function goText(m, f) {
  const o = m.outcomes[f.pick];
  return f.mode === "buy" ? `Bet ${beers(f.amount)} 🍺 on ${o}` : `Sell ${beers(f.amount)} ${o}`;
}

function previewText(m, f, max) {
  const o = esc(m.outcomes[f.pick]);
  if (max <= 0) return f.mode === "buy" ? `You're at the ${beers(S.debt_limit)} 🍺 debt limit.` : `You have no ${o} shares.`;
  if (!(f.amount > 0)) return "Pick an amount.";
  const r = preview(m, f);
  let t;
  if (f.mode === "buy") {
    // Zero sum: if this wins, the pool is split over all shares on it.
    const pool = m.pool + f.amount, onIt = m.outstanding[f.pick] + r.shares;
    const mineAfter = m.mine.shares[f.pick] + r.shares, get = mineAfter * pool / onIt;
    t = `Get <b>${beers(r.shares)} ${o}</b> shares. If ${o} wins you'd get about <b>${beers(get)} 🍺</b> from the ${beers(pool)} 🍺 pot (it changes as others bet). Moves ${o} to ${pct(r.pAfter)}.`;
    const after = S.me.balance - f.amount;
    if (after < -1e-9) t += ` You'd owe <b>${beers(-after)} 🍺</b>.`;
  } else {
    t = `Get <b>${beers(r.cost)} 🍺</b> back now. Moves ${o} to ${pct(r.pAfter)}.`;
  }
  return t;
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
  if (!ppl.length) return `<div class="empty">Nobody has bet yet.<br>Place a bet to get on the board.</div>`;
  return `<div class="lbl" style="margin-top:4px">Leaderboard</div><div class="card people">${ppl.map((p, i) => `<div class="p"><div class="rank">${i === 0 ? "👑" : i + 1}</div>
    <div>${esc(p.name)}${p.name === S.me.name ? " (you)" : ""}</div>
    <div class="num ${p.worth < -1e-9 ? "neg" : ""}">${beers(p.worth)} 🍺<small>${beers(p.balance)} in hand</small></div></div>`).join("")}</div>
    <p class="sub" style="text-align:center">Markets are zero sum: winners split the pot. Only people who've bet are listed. Worth = beers in hand + open bets at today's odds. Everyone starts at ${beers(S.start_balance)} 🍺 and can go ${beers(S.debt_limit)} 🍺 into debt.</p>`;
}

const draft = { kind: "yn", options: ["", "", ""], brackets: "5", hide: [] };
// Date markets exist server-side but are left out of the UI (Matti: do dates as multiple choice).
const KINDS = [["yn", "Yes / No"], ["multi", "Multiple choice"], ["amount", "Amount"]];
const DPLACE = { yn: "Green means anything with a green shade, lime included.", multi: "The programme she actually enrols in; an offer alone doesn't count.", amount: "Counted from today to the day it happens, in whole weeks rounded up.", date: "The day she actually arrives." };
const PLACE = { yn: "Will Miko wear green today?", multi: "What master's will Marta do?", amount: "How many weeks until Coolhead happens?", date: "When will Margo finally visit?" };
function renderNew() {
  return `<div class="card">
    <div class="lbl" style="margin-top:0">Question</div>
    <input type="text" id="nq" maxlength="200" placeholder="${PLACE[draft.kind]}" value="${esc(draft.q || "")}">
    <div class="lbl">Kind</div>
    <div class="kinds">${KINDS.map(([k, l]) => `<button class="${draft.kind === k ? "on" : ""}" data-kind="${k}">${l}</button>`).join("")}</div>
    ${draft.kind === "amount" ? `<div class="lbl">Range</div><div class="row"><input type="number" step="any" inputmode="decimal" placeholder="from (e.g. 0)" data-dr="lo" value="${esc(draft.lo || "")}">
      <input type="number" step="any" inputmode="decimal" placeholder="to (e.g. 30)" data-dr="hi" value="${esc(draft.hi || "")}"></div>
      <div class="row"><input type="text" maxlength="20" placeholder="unit (e.g. weeks)" data-dr="unit" value="${esc(draft.unit || "")}">${bracketSel()}</div>
      <label class="check"><input type="checkbox" data-int="1" ${draft.integer ? "checked" : ""}> Whole numbers only (brackets like 0–4, 5–9, 10+)</label>` : ""}
    ${draft.kind === "date" ? `<div class="lbl">Range</div><div class="row"><input type="date" data-dr="dlo" value="${esc(draft.dlo || "")}"><input type="date" data-dr="dhi" value="${esc(draft.dhi || "")}"></div>
      <div class="row">${bracketSel()}</div>` : ""}
    ${(draft.kind === "amount" || draft.kind === "date") ? `<p class="sub">The range gets split into brackets; the first and last are open-ended. People bet on brackets, and Matti resolves with the actual ${draft.kind === "date" ? "date" : "number"}.</p>` : ""}
    ${draft.kind === "multi" ? `<div id="nopts">${draft.options.map((o, i) => `<div class="row"><input type="text" maxlength="60" placeholder="Option ${i + 1}" value="${esc(o)}" data-opt="${i}">
      ${draft.options.length > 2 ? `<button class="ghost" data-delopt="${i}" aria-label="remove">✕</button>` : ""}</div>`).join("")}
      ${draft.options.length < 10 ? `<button class="toggle" data-addopt="1">＋ Add option</button>` : ""}
      <label class="check"><input type="checkbox" data-exh="1" ${draft.exhaustive ? "checked" : ""}> Exhaustive list: bettors can't add answers</label></div>` : ""}
    <div class="lbl">Hide from (optional)</div>
    <div class="hidefrom">${S.hideable.map((n) => `<button class="chip ${draft.hide.includes(n) ? "on" : ""}" data-hide="${esc(n)}">${draft.hide.includes(n) ? "🤫 " : ""}${esc(n)}</button>`).join("")}</div>
    ${draft.hide.length ? `<p class="sub">${draft.hide.map(esc).join(", ")} won't see this market at all.</p>` : ""}
    <div class="lbl">Details / how it resolves (optional)</div>
    <textarea id="nd" maxlength="2000" placeholder="${DPLACE[draft.kind]}">${esc(draft.d || "")}</textarea>
    <div class="lbl">Betting closes (optional)</div>
    <input type="datetime-local" id="nc" value="${esc(draft.c || "")}">
    <button class="go" id="create" style="margin-top:16px">Create market</button>
    <p class="sub">Only Matti resolves markets. Anyone can suggest an answer from the market page.</p>
  </div>`;
}
function bracketSel() {
  return `<select data-dr="brackets" aria-label="brackets">${[3, 4, 5, 6, 7, 8].map((n) => `<option value="${n}" ${String(n) === draft.brackets ? "selected" : ""}>${n} brackets</option>`).join("")}</select>`;
}
function saveDraft() {
  const g = (id) => document.getElementById(id);
  if (g("nq")) { draft.q = g("nq").value; draft.d = g("nd").value; draft.c = g("nc").value; }
}

function render() {
  if (!KEY) {
    app.innerHTML = `<div class="gate"><div class="big">🍺</div><h1>Beer Market</h1><p class="sub">You need your personal link to get in. Ask Matti.</p></div>`;
    return;
  }
  if (!S) { app.innerHTML = `<div class="gate"><div class="big">🍺</div><p class="sub">Pouring…</p></div>`; return; }
  const body = tab === "markets" ? renderMarkets() : tab === "people" ? renderPeople() : renderNew();
  app.innerHTML = `<header><div class="wrap"><div><h1>🍺 Beer Market</h1><div class="hi">Hi ${esc(S.me.name)}${S.me.is_admin ? " · admin" : ""}</div></div>
      <div class="bal ${S.me.balance < -1e-9 ? "neg" : ""}">${beers(S.me.balance)} 🍺</div></div></header>
    <main class="wrap">${body}</main>
    <nav><div class="wrap">
      <button data-tab="markets" class="${tab === "markets" ? "on" : ""}">Markets</button>
      <button data-tab="people" class="${tab === "people" ? "on" : ""}">🏆 Leaders</button>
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
  if (d.tab) { saveDraft(); tab = d.tab; render(); window.scrollTo(0, 0); return; }
  if (d.open) {
    openId = openId === +d.open ? null : +d.open;
    history.replaceState(null, "", openId ? `#m${openId}` : location.pathname + location.search);
    render(); return;
  }
  if (t.id === "toggleResolved") { showResolved = !showResolved; render(); return; }
  if (d.kind) { saveDraft(); draft.kind = d.kind; render(); return; }
  if (d.hide) { saveDraft(); const i = draft.hide.indexOf(d.hide); i < 0 ? draft.hide.push(d.hide) : draft.hide.splice(i, 1); render(); return; }
  if (d.addopt) { saveDraft(); draft.options.push(""); render(); document.querySelector(`[data-opt="${draft.options.length - 1}"]`)?.focus(); return; }
  if (d.delopt) { saveDraft(); draft.options.splice(+d.delopt, 1); render(); return; }
  if (d.pick) {
    const f = form[d.m], m = market(d.m); f.pick = +d.pick;
    if (f.mode === "sell") f.amount = +m.mine.shares[f.pick].toFixed(2);
    render(); return;
  }
  if (d.chip) { form[d.m].amount = +d.chip; render(); return; }
  if (d.mode) {
    const f = form[d.mode], m = market(d.mode); f.mode = f.mode === "buy" ? "sell" : "buy";
    if (f.mode === "sell") {
      if (m.mine.shares[f.pick] < 1e-6) f.pick = m.mine.shares.findIndex((x) => x > 1e-6);
      f.amount = +m.mine.shares[f.pick].toFixed(2);
    } else f.amount = 1;
    render(); return;
  }
  if (d.sug) { const f = form[d.m]; f.sug = f.sug === d.sug ? null : d.sug; render(); return; }

  if (d.trade) {
    const f = form[d.trade], m = market(d.trade);
    const max = f.mode === "buy" ? buyRoom() : m.mine.shares[f.pick];
    const amount = Math.min(f.amount, max);  // the server re-checks
    t.disabled = true;
    try {
      const r = await api(`/markets/${d.trade}/trade`, { outcome: f.pick, action: f.mode, amount });
      toast(f.mode === "buy" ? `🍻 Got ${beers(r.shares)} ${m.outcomes[f.pick]}` : `Sold for ${beers(-r.cost)} 🍺`);
      if (f.mode === "sell") f.mode = "buy";
      f.amount = 1;
      await refresh();
    } catch (e) { toast(e.message); t.disabled = false; }
    return;
  }
  if (d.addoption) {
    const f = form[d.addoption], label = (f.newopt || "").trim();
    if (!label) return toast("Type the new answer first");
    t.disabled = true;
    try {
      const r = await api(`/markets/${d.addoption}/options`, { label });
      f.newopt = ""; f.pick = r.index; toast(`Added “${label}”`); await refresh();
    } catch (e) { toast(e.message); t.disabled = false; }
    return;
  }
  if (d.sugna) {
    const f = form[d.sugna];
    try { const r = await api(`/markets/${d.sugna}/suggest`, { outcome: "NA", note: f.note || "" }); toast(r.sent ? "📨 Suggested cancelling" : "Saved"); }
    catch (e) { toast(e.message); }
    return;
  }
  if (d.resolvev) {
    const m = market(d.resolvev), raw = form[d.resolvev]["data-resv"];
    const value = parseVal(m, raw);
    if (value == null) return toast(m.kind === "date" ? "Pick the date" : "Type the number");
    if (!confirm(`Resolve "${m.question}" at ${fmtVal(m, value)}? This pays out and can't be undone.`)) return;
    try { await api(`/markets/${d.resolvev}/resolve`, { value }); toast("Resolved ✅"); showResolved = true; await refresh(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (d.suggest) {
    const f = form[d.suggest], m = market(d.suggest);
    let body = { outcome: f.sug, note: f.note || "" };
    if (ordered(m)) {
      const value = parseVal(m, f["data-sugv"]);
      if (value == null) return toast(m.kind === "date" ? "Pick the date" : "Type the number");
      body = { value, note: f.note || "" };
    }
    t.disabled = true;
    try {
      const r = await api(`/markets/${d.suggest}/suggest`, body);
      toast(r.sent ? "📨 Sent to Matti" : "Saved (Matti will see it)");
      f.sug = null; f.note = ""; f["data-sugv"] = ""; render();
    } catch (e) { toast(e.message); t.disabled = false; }
    return;
  }
  if (d.resolve) {
    const m = market(d.m);
    const lab = d.resolve === "NA" ? "N/A (refund everyone)" : `“${m.outcomes[+d.resolve]}”`;
    if (!confirm(`Resolve "${m.question}" as ${lab}? This pays out and can't be undone.`)) return;
    try { await api(`/markets/${d.m}/resolve`, { outcome: d.resolve }); toast("Resolved ✅"); showResolved = true; await refresh(); }
    catch (e) { toast(e.message); }
    return;
  }
  if (t.id === "create") {
    saveDraft();
    const q = (draft.q || "").trim();
    if (q.length < 3) return toast("Write a question first");
    const body = { question: q, details: (draft.d || "").trim(), hide_from: draft.hide, closes_at: draft.c ? new Date(draft.c).getTime() : null };
    if (draft.kind === "multi") {
      body.options = draft.options.map((o) => o.trim()).filter(Boolean);
      body.exhaustive = !!draft.exhaustive;
      if (body.options.length < 2) return toast("Add at least 2 options");
    } else if (draft.kind === "amount") {
      const lo = parseFloat(draft.lo), hi = parseFloat(draft.hi);
      if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return toast("Give a range, from < to");
      Object.assign(body, { kind: "amount", lo, hi, unit: (draft.unit || "").trim(), brackets: +draft.brackets, integer: !!draft.integer });
    } else if (draft.kind === "date") {
      const lo = Date.parse(draft.dlo + "T00:00:00Z"), hi = Date.parse(draft.dhi + "T00:00:00Z");
      if (isNaN(lo) || isNaN(hi) || hi <= lo) return toast("Pick both dates, from before to");
      Object.assign(body, { kind: "date", lo, hi, brackets: +draft.brackets });
    }
    t.disabled = true;
    try {
      const r = await api("/markets", body);
      Object.assign(draft, { q: "", d: "", c: "", kind: "yn", options: ["", "", ""], lo: "", hi: "", unit: "", dlo: "", dhi: "", brackets: "5", hide: [], exhaustive: false, integer: false });
      tab = "markets"; openId = r.id; history.replaceState(null, "", `#m${r.id}`);
      await refresh(); scrollToOpen(); toast("Market's open 🍺");
    } catch (e) { toast(e.message); t.disabled = false; }
  }
});

// A typed guess picks its bracket (on change, so typing isn't interrupted).
app.addEventListener("change", (ev) => {
  const d = ev.target.dataset;
  if (!d.guess) return;
  const f = form[d.guess], m = market(d.guess), v = parseFloat(ev.target.value);
  f.guess = ev.target.value;
  if (isFinite(v)) { f.pick = bracketOf(m, v); render(); }
});

// Typing updates state/preview in place (no full re-render, so inputs keep focus).
app.addEventListener("input", (ev) => {
  const t = ev.target, d = t.dataset;
  if (d.note) { form[d.note].note = t.value; return; }
  if (d.opt) { draft.options[+d.opt] = t.value; return; }
  if (d.sugv) { form[d.sugv]["data-sugv"] = t.value; return; }
  if (d.newopt) { form[d.newopt].newopt = t.value; return; }
  if (d.resv) { form[d.resv]["data-resv"] = t.value; return; }
  if (d.dr) { draft[d.dr] = t.value; return; }
  if (d.exh) { draft.exhaustive = t.checked; return; }
  if (d.int) { draft.integer = t.checked; return; }
  const id = d.amtn;
  if (!id) return;
  const f = form[id], m = market(id);
  const max = f.mode === "buy" ? buyRoom() : m.mine.shares[f.pick];
  let v = parseFloat(t.value); if (!(v >= 0)) v = 0; if (v > max) v = max;
  f.amount = Math.round(v * 100) / 100;
  const card = document.getElementById(`m${id}`);
  card.querySelectorAll("[data-chip]").forEach((c) => c.classList.toggle("on", +c.dataset.chip === f.amount));
  card.querySelector(`#pv${id}`).innerHTML = previewText(m, f, max);
  const go = card.querySelector("[data-trade]");
  go.disabled = !(f.amount > 0);
  go.textContent = goText(m, f);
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
