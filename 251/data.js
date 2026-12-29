// A minor ii-V-i whose last chord turns into the ii of the major ii-V-I.
export const PAIRS = [
  { id: "gm-f", minor: "Gm", major: "F", roots: ["A", "D", "G", "G", "C", "F"] },
  { id: "cm-bb", minor: "Cm", major: "Bb", roots: ["D", "G", "C", "C", "F", "Bb"] },
];

export const QUALITIES = ["m7b5", "7alt", "m7", "m7", "7", "maj7"];

const PC = { C: 0, D: 2, F: 5, G: 7, A: 9, Bb: 10 };
const NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
export const noteAbove = (root, semitones) => NAMES[(PC[root] + semitones) % 12];

// Semitones above the root, bottom to top. The m7b5 takes the root for the 9.
export const FORMULA = {
  m7b5: { A: [3, 6, 10, 0], B: [10, 0, 3, 6] },
  "7alt": { A: [4, 8, 10, 1], B: [10, 1, 4, 8] },
  m7: { A: [3, 7, 10, 2], B: [10, 2, 3, 7] },
  7: { A: [4, 9, 10, 2], B: [10, 2, 4, 9] },
  maj7: { A: [4, 7, 11, 2], B: [11, 2, 4, 7] },
};

// The six voicings of a unit as MIDI notes. Each chord takes the octave closest
// to the one before it, and the whole unit sits as low as it can from C3 up.
export function voiceUnit(pair, shapes) {
  const chords = [];
  pair.roots.forEach((root, i) => {
    const pcs = FORMULA[QUALITIES[i]][shapes[i]].map((n) => (PC[root] + n) % 12);
    const notes = [48 + pcs[0]];
    for (const pc of pcs.slice(1)) notes.push(notes.at(-1) + ((pc - notes.at(-1)) % 12 + 12) % 12);
    const prev = chords.at(-1)?.[0] ?? notes[0];
    const shift = -12 * Math.round((notes[0] - prev) / 12);
    chords.push(notes.map((n) => n + shift));
  });
  const up = 12 * Math.ceil((48 - Math.min(...chords.flat())) / 12);
  return chords.map((c) => c.map((n) => n + up));
}
