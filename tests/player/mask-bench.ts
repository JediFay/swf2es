// A mask that a script adds to on every frame and never clears, as a
// scratch card or a brush that reveals a picture does: a frame's time as it
// grows, in Chrome. With built checkouts, in each of them in turn.
//
//   node tests/player/mask-bench.ts [<checkout> ...] [--shape circles,turns,lines,one]
//     [--pieces 2000] [--runs 2] [--gpu]
//
// --shape: circles, a fill each, all wound one way; turns, rectangles wound
// one way and the other in turn, which cancel where they overlap; lines,
// drawPath's, a segment on from the last; one, circles in one fill, which
// libtess2 fills together on any build: --pieces 200 is enough of them.
// Timings are for comparing, never a test's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import * as w from "../swf-writer.ts";
import { benchPlayer } from "./chrome.ts";
import { compiler } from "./scripts.ts";

const args = process.argv.slice(2);
const checkouts: string[] = [];
while (args[0] && !args[0].startsWith("--")) {
  checkouts.push(resolve(args.shift() as string));
}

const value = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const shapes = value("shape", "circles").split(",");
const pieces = Number(value("pieces", "2000"));
const runs = Number(value("runs", "2"));
assert.ok(Number.isInteger(pieces) && pieces >= 50, "--pieces takes an integer from 50");
const source = readFileSync(new URL("./scripts/BenchMask.as.template", import.meta.url), "utf8");

function maskSwf(shape: string): Uint8Array {
  assert.ok(["circles", "turns", "lines", "one"].includes(shape), `--shape ${shape}`);
  const name = `BenchMask${pieces}${shape}`;
  const abc = compiler()(
    name,
    source.replaceAll("COUNT", String(pieces)).replaceAll("SHAPE", shape),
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

const PACKAGES = [
  ["player", "player"],
  ["native", "native"],
  ["format", "format"],
  ["render", "render"],
  ["codegen", "codegen"],
  ["context3d-backend", "context3d"],
  ["runtime", "runtime"],
];
/** The pieces drawn up to which each column's frames go. */
const ends = [50, 200, 500, 1000, 2000, 4000, 8000].filter((n) => n < pieces).concat(pieces);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

for (const shape of shapes) {
  const swf = maskSwf(shape);
  const roots = checkouts.length ? checkouts : [""];
  const taken = new Map<string, { frame: number[]; tess: number[] }[]>();
  let renderer = "";
  for (let run = 0; run < runs; run++) {
    for (const root of run % 2 ? [...roots].reverse() : roots) {
      const result = await benchPlayer(swf, pieces, {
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
      const frame = result.tick.map((tick, i) => tick + result.draw[i] + result.gl[i]);
      taken.set(root, [...(taken.get(root) ?? []), { frame, tess: result.tessellation }]);
    }
  }

  console.log(`${shape}, a mask of ${pieces} drawn one a frame: a frame's ms, its tessellation's`);
  console.log(`${renderer}, the medians of ${runs} runs' frames up to each count`);
  console.log(`${"".padEnd(20)}${ends.map((n) => String(n).padStart(16)).join("")}`);
  for (const [root, all] of taken) {
    const columns = ends.map((end, i) => {
      const from = i ? ends[i - 1] : 0;
      const of = (key: "frame" | "tess") =>
        median(all.flatMap((run) => run[key].slice(from, end))).toFixed(2);
      return `${of("frame")} (${of("tess")})`.padStart(16);
    });
    console.log(`${(root ? basename(root) : "").padEnd(20)}${columns.join("")}`);
  }
}
