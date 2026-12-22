// SWFs whose script adds one more piece to a drawing on every frame, on
// the stage or as a mask: what growing-bench.ts times and growing-counts.ts
// counts the work of.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as w from "../swf-writer.ts";
import { benchPlayer } from "./chrome.ts";
import { compiler } from "./scripts.ts";

/** What a piece is (growing-bench.ts). */
export const GROWING_SHAPES = [
  "circles",
  "lined",
  "tiles",
  "turns",
  "strokes",
  "trail",
  "faint",
  "path",
  "one",
  "brush",
  "outline",
];

const source = readFileSync(new URL("./scripts/BenchGrowing.as.template", import.meta.url), "utf8");

/** A drawing of `shape`s on the "stage" or a "mask", `at` of them drawn before the first frame. */
export function growingSwf(shape: string, place: string, at: number): Uint8Array {
  assert.ok(GROWING_SHAPES.includes(shape), `no shape ${shape}`);
  assert.ok(place === "stage" || place === "mask", `no place ${place}`);
  assert.ok(Number.isInteger(at) && at >= 0, "a whole number of pieces");
  const name = `BenchGrowing${place}${shape}${at}`;
  const abc = compiler()(
    name,
    source.replaceAll("FIRST", String(at)).replaceAll("SHAPE", shape).replaceAll("PLACE", place),
  );
  return w.swf({
    width: 800,
    height: 600,
    frameRate: 60,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/**
 * The frames growingWork passes by, in which what the first drew is taken
 * apart, and those it counts, as many as it takes a layer to end (DRAWN_PIECES).
 */
const PASSED = 8;
const COUNTED = 32;

/** What a frame that draws one more piece has made anew, a mean over COUNTED frames. */
export interface GrowingWork {
  /** The contours the tessellator fills. */
  contours: number;
  /** The numbers the lines it strokes are made of: two a point, and what each line is. */
  lineNumbers: number;
  /** The bytes of geometry GL is sent, not those its buffers are made or grown with. */
  sentBytes: number;
}

/** The work of a frame that adds a `shape` to a drawing of `at` on the "stage" or a "mask". */
export async function growingWork(shape: string, place: string, at: number): Promise<GrowingWork> {
  const { error, meters } = await benchPlayer(
    growingSwf(shape, place, at),
    1 + PASSED + COUNTED,
    // On the page's frame clock, so that every run counts the same.
    { clock: true, metered: true },
  );
  assert.equal(error, null);
  const counted = meters.slice(PASSED);
  assert.equal(counted.length, COUNTED);
  const mean = (key: string) =>
    Math.round(counted.reduce((sum, reading) => sum + (reading[key] ?? 0), 0) / COUNTED);
  return {
    contours: mean("fillContours"),
    lineNumbers: mean("lineNumbers"),
    sentBytes: mean("sentBytes"),
  };
}
