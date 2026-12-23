// A drawing that a script adds to on every frame and never clears, as a
// paint program, a trail, a graph or a scratch card does: a frame's time in
// Chrome from the first piece, and once it holds thousands. With built
// checkouts, in each of them in turn.
//
//   node tests/player/growing-bench.ts [<checkout> ...] [--shape circles,trail...]
//     [--as stage,mask] [--at 0,500,2000] [--frames 60] [--runs 3] [--gpu]
//
// --shape, one more of it a frame, all by default:
//   circles  a fill each, lined the same with a line, tiles a bitmap fill each
//   turns    rectangles wound one way and the other in turn, which cancel in a mask
//   strokes  a line style and a line of two segments each
//   trail    a segment on from the last by lineTo, faint the same half clear
//   path     the same by drawPath, whose lines a mask counts
//   one      circles in one fill, apart; brush the same over each other, as a brush's marks
//   outline  one fill's outline by lineTo
// --as mask masks a picture with it; --at is how many the first frame draws.
// Timings are for comparing, never a test's: growing-counts.ts holds the work.
import assert from "node:assert/strict";
import { basename, resolve } from "node:path";
import { benchPlayer } from "./chrome.ts";
import { GROWING_SHAPES, growingSwf } from "./growing.ts";

const args = process.argv.slice(2);
const checkouts: string[] = [];
while (args[0] && !args[0].startsWith("--")) {
  checkouts.push(resolve(args.shift() as string));
}

const value = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const shapes = value("shape", GROWING_SHAPES.join(",")).split(",");
const places = value("as", "stage,mask").split(",");
const starts = value("at", "0,500,2000").split(",").map(Number);
const frames = Number(value("frames", "60"));
const runs = Number(value("runs", "3"));

const PACKAGES = [
  ["player", "player"],
  ["native", "native"],
  ["format", "format"],
  ["render", "render"],
  ["codegen", "codegen"],
  ["context3d-backend", "context3d"],
  ["runtime", "runtime"],
];
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const roots = checkouts.length ? checkouts : [""];
let renderer = "";

/** A frame's ms and its tessellation's, medians of the runs' frames after the first. */
async function time(place: string, shape: string, at: number): Promise<Map<string, string>> {
  const swf = growingSwf(shape, place, at);
  const taken = new Map<string, { frame: number[]; tess: number[] }>();
  for (let run = 0; run < runs; run++) {
    for (const root of run % 2 ? [...roots].reverse() : roots) {
      const result = await benchPlayer(swf, frames, {
        gpu: args.includes("--gpu"),
        mounts: root
          ? PACKAGES.map(([prefix, name]) => [
              `/${prefix}/`,
              `${resolve(root, "packages", name, "dist")}/`,
            ])
          : undefined,
      });
      assert.equal(result.error, null);
      renderer = result.renderer;
      const all = taken.get(root) ?? { frame: [], tess: [] };
      all.frame.push(...result.tick.map((tick, i) => tick + result.draw[i] + result.gl[i]));
      all.tess.push(...result.tessellation);
      taken.set(root, all);
    }
  }

  return new Map(
    [...taken].map(([root, { frame, tess }]) => [
      root,
      `${median(frame).toFixed(2)} (${median(tess).toFixed(2)})`,
    ]),
  );
}

console.log(`one more a frame for ${frames} frames, on from each count: medians of ${runs} runs'`);
console.log("frames in ms, with the ticks and GL's finish, and of their fills' tessellation");
for (const place of places) {
  for (const shape of shapes) {
    const columns = [];
    for (const at of starts) {
      columns.push(await time(place, shape, at));
    }

    if (place === places[0] && shape === shapes[0]) {
      console.log(renderer);
      console.log(`${"".padEnd(36)}${starts.map((n) => String(n).padStart(18)).join("")}`);
    }

    for (const root of roots) {
      const label = `${place} ${shape}`.padEnd(16) + basename(root).padEnd(20);
      console.log(`${label}${columns.map((c) => (c.get(root) ?? "").padStart(18)).join("")}`);
    }
  }
}
