// SWFs whose script adds one more piece to a drawing on every frame, on
// the stage or as a mask: what growing-bench.ts times and growing-counts.ts
// counts the work of.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as w from "../swf-writer.ts";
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
