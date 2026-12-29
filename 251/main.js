import "@/styles/theme.css";
import { PAIRS as ALL, QUALITIES, voiceUnit } from "./data.js";
import { RECALL, TABS, UNITS } from "./today.js";

const PAIRS = TABS.map((id) => ALL.find((p) => p.id === id));

const API = "https://46-62-200-155.sslip.io/api/practice/log";
const MAX_MS = 6 * 3600 * 1000;
const $ = (id) => document.getElementById(id);

const load = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const save = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
};

// The timer runs from the moment the page opens. startedAt is a wall-clock time,
// so a locked phone or a quick reload keeps counting; after an hour away it is a
// new session and starts from unit 1.
const AWAY_MS = 3600 * 1000;
const fresh = (pairId) => ({ pair: pairId, unit: 0, startedAt: Date.now(), seenAt: Date.now() });
let state = load("251.state", null);
const known = (id) => PAIRS.some((p) => p.id === id);
const asked = new URLSearchParams(location.search).get("k");
const stale = () => !(Date.now() - state.seenAt < AWAY_MS);
if (!state || !known(state.pair) || !state.startedAt || state.unit >= UNITS.length || stale() || (known(asked) && asked !== state.pair)) {
  state = fresh(known(asked) ? asked : TABS[0]);
}
// ?k= only picks the tab on arrival; left in the URL, a reload would jump back to it.
if (asked) history.replaceState(null, "", location.pathname);

let queue = load("251.queue", []);   // finished units not yet confirmed by the server
let sending = false;

const pair = () => PAIRS.find((p) => p.id === state.pair);
const isLast = () => state.pair === PAIRS.at(-1).id && state.unit === UNITS.length - 1;
const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// Every keyboard in a unit covers the same range, so hand movement is visible.
const isWhite = (n) => [0, 2, 4, 5, 7, 9, 11].includes(n % 12);
function keyboard(notes, low, high) {
  let white = "", black = "", x = 0;
  for (let n = low; n <= high; n++) {
    const on = notes.includes(n) ? " on" : "";
    if (isWhite(n)) { white += `<rect class="w${on}" x="${x}" width="10" height="46"/>`; x += 10; }
    else black += `<rect class="b${on}" x="${x - 3.2}" width="6.4" height="28"/>`;
  }
  return `<svg viewBox="-.5 -.5 ${x + 1} 47" role="img" aria-label="Keys to play">${white}${black}</svg>`;
}

// Shapes are always shown in the word "shape", so shape A never reads as the chord A.
// A pair that has been shown before only gives away the keys of the first chord; the rest is recall.
function block(title, from, shapes) {
  const voiced = voiceUnit(pair(), shapes), all = voiced.flat();
  let low = Math.min(...all), high = Math.max(...all);
  while (!isWhite(low)) low--;
  while (!isWhite(high)) high++;
  const cells = [0, 1, 2].map((k) => {
    const i = from + k, q = QUALITIES[i];
    const colour = /^\d/.test(q) ? "q" + q : q;
    return `<div class="${colour}"><div class="chord"><span class="root">${pair().roots[i]}</span><span class="quality">${q}</span></div>
      <div class="shape">shape ${shapes[i]}</div>${i === 0 || !RECALL.includes(state.pair) ? keyboard(voiced[i], low, high) : ""}</div>`;
  }).join("");
  return `<section><h2>${title}</h2><div class="chords">${cells}</div></section>`;
}

function render() {
  save("251.state", state);
  $("keys").innerHTML = PAIRS.map((p) =>
    `<button data-id="${p.id}" class="${p.id === state.pair ? "active" : ""}">${p.minor} → ${p.major}</button>`).join("");
  const shapes = UNITS[state.unit];
  $("unit").innerHTML = block(`Minor 251 in ${pair().minor}`, 0, shapes) + block(`Major 251 in ${pair().major}`, 3, shapes);
  tick();
}

function tick() {
  $("main").disabled = $("restart").hidden = !!state.done;
  if (state.done) { $("main").textContent = "Done"; return; }
  if (!document.hidden) { state.seenAt = Date.now(); save("251.state", state); }
  $("main").textContent = `${fmt(Date.now() - state.startedAt)}  ·  ${isLast() ? "Finish" : "Next unit"}`;
}

const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function flush() {
  if (sending || !queue.length) return;
  sending = true;
  try {
    while (queue.length) {
      const r = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(queue[0]),
      });
      // 4xx will never succeed on a retry, so drop it instead of blocking the rest.
      if (!r.ok && (r.status >= 500 || r.status === 429)) throw new Error(`HTTP ${r.status}`);
      queue.shift();
      save("251.queue", queue);
      $("status").textContent = r.ok ? "Time saved" : `Server refused that time (HTTP ${r.status})`;
    }
  } catch {
    $("status").textContent = "Offline, will save later";
  } finally {
    sending = false;
  }
}

$("main").addEventListener("click", () => {
  const now = Date.now(), ms = now - state.startedAt;
  if (ms >= 1000 && ms <= MAX_MS) {
    queue.push({ id: newId(), unit: `${state.pair}_${UNITS[state.unit]}`, started_ms: state.startedAt, ended_ms: now });
    queue = queue.slice(-200);
    save("251.queue", queue);
    $("status").textContent = "Saving…";
  } else {
    $("status").textContent = "Not saved: under a second or over 6 hours.";
  }
  // The next unit starts straight away. After a tab's last unit comes the next tab; after the last tab, stop.
  if (isLast()) {
    state.done = true;
  } else {
    state.unit += 1;
    if (state.unit >= UNITS.length) {
      state.unit = 0;
      state.pair = PAIRS[PAIRS.indexOf(pair()) + 1].id;
    }
    state.startedAt = now;
  }
  flush();
  render();
});

$("restart").addEventListener("click", () => {
  state.startedAt = Date.now();
  $("status").textContent = "";
  render();
});

$("keys").addEventListener("click", (e) => {
  const id = e.target.dataset?.id;
  if (!id || (id === state.pair && !state.done)) return;
  state = fresh(id);
  $("status").textContent = "";
  render();
});

render();
flush();
setInterval(tick, 500);
window.addEventListener("online", flush);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (stale()) state = fresh(state.pair);
  render();
  flush();
});
