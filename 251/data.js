// A minor ii-V-i whose last chord turns into the ii of the major ii-V-I.
export const PAIRS = [
  { id: "gm-f", minor: "Gm", major: "F", roots: ["A", "D", "G", "G", "C", "F"] },
  { id: "cm-bb", minor: "Cm", major: "Bb", roots: ["D", "G", "C", "C", "F", "Bb"] },
];

export const QUALITIES = ["m7b5", "7alt", "m7", "m7", "7", "maj7"];

// One unit = one rootless shape per chord (A from the 3rd, B from the 7th).
export const UNITS = ["ABAABA", "BABBAB"];
