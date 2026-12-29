// Today's practice, one screen per step: tapping Next goes through the whole day.
// No instructions on the page, only what to play. This is the file to edit for a new day.
// shapes: one rootless LH shape per chord (A from the 3rd, B from the 7th).
// rh (optional): one RH note per chord, in semitones above that chord's root.
export const PAIR = "gm-f";
export const STEPS = [
  { shapes: "ABAABA" },
  { shapes: "BABBAB" },
  { shapes: "ABAABA", rh: [3, 10, 3, 3, 10, 4] },
];
