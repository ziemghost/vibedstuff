import "@/styles/theme.css";
import { PAIRS, UNITS, voiceUnit } from "./data.js";

const API = "https://46-62-200-155.sslip.io/api/practice/log";
const MAX_MS = 6 * 3600 * 1000;
const $ = (id) => document.getElementById(id);

const load = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const save = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
};

// startedAt is a wall-clock time, so a locked phone or a reload keeps counting.
let state = load("251.state", null);
if (!state || !PAIRS.some((p) => p.id === state.pair)) state = { pair: PAIRS[0].id, unit: 0, startedAt: null, times: [] };
const asked = new URLSearchParams(location.search).get("k");
if (!state.startedAt && !state.times.length && PAIRS.some((p) => p.id === asked)) state.pair = asked;

let queue = load("251.queue", []);   // finished units not yet confirmed by the server
let sending = false;

const pair = () => PAIRS.find((p) => p.id === state.pair);
const finished = () => state.unit >= UNITS.length;
const fmt = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// C3 to B4 covers every voicing here.
function keyboard(notes) {
  const LOW = 48, WHITE = [0, 2, 4, 5, 7, 9, 11];
  let white = "", black = "", x = 0;
  for (let n = LOW; n < LOW + 24; n++) {
    const on = notes.includes(n);
    if (WHITE.includes(n % 12)) {
      white += `<rect x="${x}" y="0" width="10" height="36" fill="${on ? "#e8590c" : "#f2f4f7"}" stroke="#14161a" stroke-width=".8"/>`;
      x += 10;
    } else {
      black += `<rect x="${x - 3}" y="0" width="6" height="22" fill="${on ? "#e8590c" : "#14161a"}" stroke="#14161a" stroke-width=".8"/>`;
    }
  }
  return `<svg viewBox="0 0 ${x} 36" aria-hidden="true">${white}${black}</svg>`;
}

function render() {
  save("251.state", state);
  const running = !!state.startedAt;
  $("tabs").innerHTML = PAIRS.map((p) =>
    `<button data-id="${p.id}" class="${p.id === state.pair ? "active" : ""}" ${running ? "disabled" : ""}>${p.label}</button>`).join("");
  $("cancel").hidden = !running;

  if (finished()) {
    $("unit").textContent = "Done";
    $("shapes").textContent = "";
    $("chords").innerHTML = "";
    $("timer").textContent = state.times.map((t, i) => `${UNITS[i]} ${fmt(t)}`).join("  ·  ");
    $("main").textContent = "Go again";
    return;
  }
  const shapes = UNITS[state.unit];
  $("unit").textContent = `Unit ${state.unit + 1} of ${UNITS.length}`;
  $("shapes").textContent = shapes;
  const voiced = voiceUnit(pair(), shapes);
  $("chords").innerHTML = pair().chords.map((c, i) => {
    const notes = c[shapes[i]];
    return `<div class="chord"><div><span class="name">${c.name}</span><span class="shape">${shapes[i]}</span></div>
      <div class="notes">${notes}</div>${keyboard(voiced[i])}</div>`;
  }).join("");
  $("main").textContent = !running ? "Start"
    : state.unit + 1 < UNITS.length ? "Done, next unit" : "Done, finish";
  tick();
}

function tick() {
  if (!finished()) $("timer").textContent = fmt(state.startedAt ? Date.now() - state.startedAt : 0);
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
    $("status").textContent = "Couldn't reach the server. The time is kept on this phone and will be sent later.";
  } finally {
    sending = false;
  }
}

$("main").addEventListener("click", () => {
  const now = Date.now();
  if (finished()) {
    state = { ...state, unit: 0, startedAt: null, times: [] };
    $("status").textContent = "";
  } else if (!state.startedAt) {
    state.startedAt = now;
    $("status").textContent = "";
  } else {
    const ms = now - state.startedAt;
    if (ms >= 1000 && ms <= MAX_MS) {
      queue.push({ id: newId(), unit: `${state.pair}_${UNITS[state.unit]}`, started_ms: state.startedAt, ended_ms: now });
      queue = queue.slice(-200);
      save("251.queue", queue);
      $("status").textContent = "Saving…";
    } else {
      $("status").textContent = "Not saved: under a second or over 6 hours.";
    }
    state.times.push(ms);
    state.unit += 1;
    state.startedAt = finished() ? null : now;   // the next unit starts straight away
    flush();
  }
  render();
});

$("cancel").addEventListener("click", () => {
  state.startedAt = null;
  $("status").textContent = "Cancelled, nothing saved for this unit.";
  render();
});

$("tabs").addEventListener("click", (e) => {
  const id = e.target.dataset?.id;
  if (!id || state.startedAt) return;
  state = { pair: id, unit: 0, startedAt: null, times: [] };
  $("status").textContent = "";
  render();
});

$("hide").checked = load("251.hide", false);
const applyHide = () => $("chords").classList.toggle("hide-notes", $("hide").checked);
$("hide").addEventListener("change", () => { save("251.hide", $("hide").checked); applyHide(); });

applyHide();
render();
flush();
setInterval(tick, 500);
window.addEventListener("online", flush);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { tick(); flush(); } });
