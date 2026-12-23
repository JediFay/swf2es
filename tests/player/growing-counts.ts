// What one more piece costs a drawing of 2,000 that a script adds to on
// every frame: the contours tessellated, the lines stroked and the bytes
// sent to GL, each held to a small number, so that no change has a drawing
// made anew whole for each thing drawn into it. Work, not time, so that a
// slow CI runner counts the same. What does go through all of itself is not
// held here: one long line, or one outline, drawn on by lineTo.
//
//   node tests/player/growing-counts.ts [shape...]
import assert from "node:assert/strict";
import { type GrowingWork, growingWork } from "./growing.ts";

/** Each shape's most on the stage and as a mask, a little over what it was when written. */
const MOST: Record<string, Record<string, GrowingWork>> = {
  circles: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 42_000 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 42_000 },
  },
  lined: {
    stage: { contours: 2, lineNumbers: 160, sentBytes: 12_000 },
    mask: { contours: 2, lineNumbers: 0, sentBytes: 5_000 },
  },
  tiles: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 2_000 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 2_000 },
  },
  turns: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 2_000 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 2_000 },
  },
  strokes: { stage: { contours: 0, lineNumbers: 420, sentBytes: 11_000 } },
  path: { mask: { contours: 18, lineNumbers: 0, sentBytes: 15_000 } },
  one: {
    stage: { contours: 18, lineNumbers: 0, sentBytes: 23_000 },
    mask: { contours: 18, lineNumbers: 0, sentBytes: 23_000 },
  },
  // On the stage each circle takes away from those it is over, so all are filled together.
  brush: { mask: { contours: 18, lineNumbers: 0, sentBytes: 42_000 } },
};

const wanted = process.argv.slice(2);
assert.ok(wanted.every((shape) => shape in MOST));
const over: string[] = [];
for (const [shape, places] of Object.entries(MOST)) {
  if (wanted.length > 0 && !wanted.includes(shape)) {
    continue;
  }

  for (const [place, most] of Object.entries(places)) {
    const work = await growingWork(shape, place, 2000);
    const { contours, lineNumbers, sentBytes } = work;
    console.log(
      `growing-counts: one more of ${shape}, ${place}: ${contours} contours, ${lineNumbers} numbers of lines, ${sentBytes} bytes sent`,
    );
    for (const key of ["contours", "lineNumbers", "sentBytes"] as const) {
      if (work[key] > most[key]) {
        over.push(`${shape}, ${place}: ${key} ${work[key]}, at most ${most[key]}`);
      }
    }
  }
}

assert.deepEqual(over, []);
