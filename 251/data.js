// A minor ii-V-i whose last chord turns into the ii of the major ii-V-I, in all 12 keys.
// Which of them show up on a given day is set in today.js.
const pair = (id, minor, major, roots) => ({ id, minor, major, roots: roots.split(" ") });
export const PAIRS = [
  pair("gm-f", "Gm", "F", "A D G G C F"),
  pair("cm-bb", "Cm", "Bb", "D G C C F Bb"),
  pair("fm-eb", "Fm", "Eb", "G C F F Bb Eb"),
  pair("bbm-ab", "Bbm", "Ab", "C F Bb Bb Eb Ab"),
  pair("ebm-db", "Ebm", "Db", "F Bb Eb Eb Ab Db"),
  pair("abm-gb", "Abm", "Gb", "Bb Eb Ab Ab Db Gb"),
  pair("csm-b", "C#m", "B", "D# G# C# C# F# B"),
  pair("fsm-e", "F#m", "E", "G# C# F# F# B E"),
  pair("bm-a", "Bm", "A", "C# F# B B E A"),
  pair("em-d", "Em", "D", "F# B E E A D"),
  pair("am-g", "Am", "G", "B E A A D G"),
  pair("dm-c", "Dm", "C", "E A D D G C"),
];

export const QUALITIES = ["m7b5", "7alt", "m7", "m7", "7", "maj7"];

const PC = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, Bb: 10, B: 11 };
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
