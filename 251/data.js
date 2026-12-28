// Rootless ii-V-i into ii-V-I. A = built up from the 3rd, B = from the 7th.
// Notes are listed bottom to top. To add a key pair, add an entry to PAIRS.
export const PAIRS = [
  {
    id: "gm-bb", label: "Gm → Bb",
    chords: [
      { name: "Am7b5",  A: "C Eb G A",   B: "G A C Eb" },
      { name: "D7alt",  A: "F# Bb C Eb", B: "C Eb F# Bb" },
      { name: "Gm7",    A: "Bb D F A",   B: "F A Bb D" },
      { name: "Cm7",    A: "Eb G Bb D",  B: "Bb D Eb G" },
      { name: "F7",     A: "A D Eb G",   B: "Eb G A D" },
      { name: "Bbmaj7", A: "D F A C",    B: "A C D F" },
    ],
  },
  {
    id: "cm-db", label: "Cm → Db",
    chords: [
      { name: "Dm7b5",  A: "F Ab C D",   B: "C D F Ab" },
      { name: "G7alt",  A: "B Eb F Ab",  B: "F Ab B Eb" },
      { name: "Cm7",    A: "Eb G Bb D",  B: "Bb D Eb G" },
      { name: "Ebm7",   A: "Gb Bb Db F", B: "Db F Gb Bb" },
      { name: "Ab7",    A: "C F Gb Bb",  B: "Gb Bb C F" },
      { name: "Dbmaj7", A: "F Ab C Eb",  B: "C Eb F Ab" },
    ],
  },
];

// One unit = one shape per chord across the six chords.
export const UNITS = ["ABABAB", "BABABA"];

const PC = { C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };

// One voicing from its lowest note up.
export function stack(text, low) {
  const out = [low];
  for (const n of text.split(" ").slice(1)) out.push(out.at(-1) + ((PC[n] - out.at(-1)) % 12 + 12) % 12);
  return out;
}

// All six voicings of a unit as MIDI notes. Each chord takes the octave closest
// to the one before it, and the whole unit sits as low as it can from C3 up.
export function voiceUnit(pair, shapes) {
  const texts = pair.chords.map((c, i) => c[shapes[i]]);
  const lows = [];
  for (const t of texts) {
    let n = 48 + PC[t.split(" ")[0]];
    if (lows.length) {
      while (n - lows.at(-1) > 6) n -= 12;
      while (lows.at(-1) - n > 6) n += 12;
    }
    lows.push(n);
  }
  while (Math.min(...lows) < 48) lows.forEach((_, i) => { lows[i] += 12; });
  return texts.map((t, i) => stack(t, lows[i]));
}
