import "@/styles/theme.css";
import { PAIRS, QUALITIES, noteAbove, voiceUnit } from "./data.js";
import { PAIR, STEPS } from "./today.js";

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
// new session and starts from step 1.
const AWAY_MS = 3600 * 1000;
const fresh = (pairId) => ({ pair: pairId, unit: 0, startedAt: Date.now(), seenAt: Date.now(), times: [] });
let state = load("251.state", null);
const known = (id) => PAIRS.some((p) => p.id === id);
const asked = new URLSearchParams(location.search).get("k");
const stale = () => !(Date.now() - state.seenAt < AWAY_MS);
if (!state || !known(state.pair) || !state.startedAt || state.unit >= STEPS.length || stale() || (known(asked) && asked !== state.pair)) {
  state = fresh(known(asked) ? asked : known(state?.pair) ? state.pair : PAIR);
}

let queue = load("251.queue", []);   // finished units not yet confirmed by the server
let sending = false;

const pair = () => PAIRS.find((p) => p.id === state.pair);
// The name a step's time is logged under; a step with a RH line is its own thing.
const label = (step) => step.shapes + (step.rh ? "_rh" : "");
const finished = () => state.unit >= STEPS.length;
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
function block(title, from, { shapes, rh }) {
  const voiced = voiceUnit(pair(), shapes), all = voiced.flat();
  let low = Math.min(...all), high = Math.max(...all);
  while (!isWhite(low)) low--;
  while (!isWhite(high)) high++;
  const cells = [0, 1, 2].map((k) => {
    const i = from + k, q = QUALITIES[i];
    const colour = /^\d/.test(q) ? "q" + q : q;
    return `<div class="${colour}"><div class="chord"><span class="root">${pair().roots[i]}</span><span class="quality">${q}</span></div>
      ${rh ? `<div class="rh">RH ${noteAbove(pair().roots[i], rh[i])}</div>` : ""}
      <div class="shape">shape ${shapes[i]}</div>${keyboard(voiced[i], low, high)}</div>`;
  }).join("");
  return `<section><h2>${title}</h2><div class="chords">${cells}</div></section>`;
}

function render() {
  save("251.state", state);
  $("keys").innerHTML = PAIRS.map((p) =>
    `<button data-id="${p.id}" class="${p.id === state.pair ? "active" : ""}">${p.minor} → ${p.major}</button>`).join("");
  $("restart").hidden = finished();
  if (finished()) {
    $("unit").innerHTML = `<div class="times">${state.times.map((t, i) => `<div>Step ${i + 1}: ${fmt(t)}</div>`).join("")}</div>`;
  } else {
    const step = STEPS[state.unit];
    $("unit").innerHTML = `<div class="step"><b>Step ${state.unit + 1} of ${STEPS.length}</b>
      <p>${step.text}</p><p>Done: ${step.done}</p></div>`
      + block(`Minor 251 in ${pair().minor}`, 0, step) + block(`Major 251 in ${pair().major}`, 3, step);
  }
  tick();
}

function tick() {
  if (!document.hidden) { state.seenAt = Date.now(); save("251.state", state); }
  const last = state.unit + 1 >= STEPS.length;
  $("main").textContent = finished() ? "Go again"
    : `${fmt(Date.now() - state.startedAt)}  ·  ${last ? "Finish" : "Next step"}`;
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
  const now = Date.now();
  if (finished()) {
    state = fresh(state.pair);
    $("status").textContent = "";
  } else {
    const ms = now - state.startedAt;
    if (ms >= 1000 && ms <= MAX_MS) {
      queue.push({ id: newId(), unit: `${state.pair}_${label(STEPS[state.unit])}`, started_ms: state.startedAt, ended_ms: now });
      queue = queue.slice(-200);
      save("251.queue", queue);
      $("status").textContent = "Saving…";
    } else {
      $("status").textContent = "Not saved: under a second or over 6 hours.";
    }
    state.times.push(ms);
    state.unit += 1;
    state.startedAt = now;   // the next unit starts straight away
    flush();
  }
  render();
});

$("restart").addEventListener("click", () => {
  state.startedAt = Date.now();
  $("status").textContent = "";
  render();
});

$("keys").addEventListener("click", (e) => {
  const id = e.target.dataset?.id;
  if (!id || id === state.pair) return;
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
