// Today's practice, one screen per step. This is the file to edit for a new day.
// shapes: one rootless LH shape per chord (A from the 3rd, B from the 7th).
// rh (optional): one RH note per chord, in semitones above that chord's root.
export const PAIR = "gm-f";
export const STEPS = [
  {
    shapes: "ABAABA",
    text: "LH, all four notes together. Free time first, then one chord per bar at 60 bpm.",
    done: "3 clean loops without looking at the screen. Then restart the timer and play it once more.",
  },
  {
    shapes: "BABBAB",
    text: "Same loop, other shapes. Free time, then one chord per bar at 60 bpm.",
    done: "3 clean loops without looking. Then restart the timer and play it once more.",
  },
  {
    shapes: "ABAABA",
    rh: [3, 10, 3, 3, 10, 4],
    text: "Add one long RH note per chord, about 5 min at 60 bpm. Then vary its rhythm while the LH stays steady.",
    done: "2 loops without the LH stopping.",
  },
];
