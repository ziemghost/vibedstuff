// Checks every voicing against the chord formulas: node 251/check.mjs
import { PAIRS, UNITS, stack, voiceUnit } from "./data.js";
const PC = { C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, Gb: 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
// Semitones above the root, bottom to top.
const FORMULA = {
  m7b5: { A: [3, 6, 10, 0], B: [10, 0, 3, 6] },
  "7alt": { A: [4, 8, 10, 1], B: [10, 1, 4, 8] },
  m7: { A: [3, 7, 10, 2], B: [10, 2, 3, 7] },
  7: { A: [4, 9, 10, 2], B: [10, 2, 4, 9] },
  maj7: { A: [4, 7, 11, 2], B: [11, 2, 4, 7] },
};
let bad = 0;
for (const p of PAIRS) for (const c of p.chords) {
  const [, root, kind] = c.name.match(/^([A-G]b?)(.+)$/);
  for (const s of ["A", "B"]) {
    const m = stack(c[s], PC[c[s].split(" ")[0].replace("F#", "Gb")]);
    const got = m.map((n) => ((n - PC[root]) % 12 + 12) % 12);
    const ok = String(got) === String(FORMULA[kind][s]) && m.at(-1) - m[0] < 12;
    if (!ok) { bad++; console.log("BAD", p.id, c.name, s, c[s], got, m); }
  }
}
// Every unit must fit the C3-B4 keyboard and move by small steps.
for (const p of PAIRS) for (const u of UNITS) {
  const v = voiceUnit(p, u), all = v.flat();
  const jump = Math.max(...v.slice(1).map((c, i) => Math.max(...c.map((n, k) => Math.abs(n - v[i][k])))));
  const ok = Math.min(...all) >= 48 && Math.max(...all) <= 71 && jump <= 5;
  if (!ok) bad++;
  console.log(ok ? "ok " : "BAD", p.id, u, "lowest notes", v.map((c) => c[0]).join(" "), "biggest move", jump);
}
console.log(bad ? `${bad} bad` : "all voicings ok");
process.exit(bad ? 1 : 0);
