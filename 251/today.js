// Today's practice, one screen per step: tapping Next goes through the whole day,
// so no step may ask for a restart or a repeat. This is the file to edit for a new day.
// shapes: one rootless LH shape per chord (A from the 3rd, B from the 7th).
// tag (optional): added to the name the time is logged under; untagged = one timed run.
// rh (optional): one RH note per chord, in semitones above that chord's root.
export const PAIR = "gm-f";
export const STEPS = [
  { shapes: "ABAABA", tag: "learn", text: "LH, all four notes together. Free time first, then one chord per bar at 60 bpm. Next when you get 3 clean loops without looking." },
  { shapes: "ABAABA", text: "Play it once, straight through." },
  { shapes: "BABBAB", tag: "learn", text: "Same loop, other shapes. Free time, then 60 bpm. Next when you get 3 clean loops without looking." },
  { shapes: "BABBAB", text: "Play it once, straight through." },
  { shapes: "ABAABA", tag: "rh", rh: [3, 10, 3, 3, 10, 4], text: "Add one long RH note per chord at 60 bpm, then vary its rhythm, about 5 min. Next when you get 2 loops without the LH stopping." },
];
