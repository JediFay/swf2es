// Local hardware acceptance runs. See docs/cpu-raster.md, "Trying the automatic drawer".
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { withPage } from "./chrome.ts";
import { libraryAbcs } from "./libraries.ts";

const args = process.argv.slice(2);
const gpu = !args.includes("--software");
const mode = args.includes("--gpu-only") ? "gpu" : "auto";
const frames = 100;
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const path = option("--movie");
const rate = Number(process.env.SWF2ES_CPU_THROTTLE ?? 1);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

if (path) {
  libraryAbcs();
  const swf = readFileSync(path).toString("base64");
  const enter = Number(option("--enter") ?? 0);
  assert(
    Number.isInteger(enter) && enter >= 0 && enter < frames,
    "Enter must fall within the replay",
  );
  const input = enter
    ? [
        ...Array.from({ length: enter - 1 }, () => ({ type: "Wait" })),
        { type: "KeyDown", key: "Enter" },
        { type: "Wait" },
        { type: "Wait" },
        { type: "KeyUp", key: "Enter" },
      ]
    : [];
  const capture = [1, 25, 50, 79, 82, 100];
  const options = { measure: true, frames, capture, input, apiVersion: "root", draw: true };
  await withPage(
    "runSwf",
    async (evaluate, send) => {
      const seed = await evaluate(`import("/runtime/random.js").then(({FlashRandom})=>{
      const seed=FlashRandom.prototype.seed;
      FlashRandom.prototype.seed=function(){return seed.call(this,1753201)};
    })`);
      assert.equal(seed.exception, null);
      type Heap = { usedSize: number; backingStorageSize: number };
      const before = await send<Heap>("Runtime.getHeapUsage");
      const { value, exception } = await evaluate<{
        error: string | null;
        gl: string;
        images: Record<string, string>;
        timing: { start: number; frames: number[] };
        drawer: { automatic?: unknown };
      }>(`runSwf(${JSON.stringify(swf)},${JSON.stringify(options)})`);
      assert.equal(exception, null);
      assert(value);
      assert.equal(value.error, null);
      const after = await send<Heap>("Runtime.getHeapUsage");
      const times = value.timing.frames;
      assert.equal(times.length, frames);
      const ordered = times.slice(1).sort((a, b) => a - b);
      const max = Math.max(...times);
      const hashes = Object.fromEntries(
        capture.map((n) => [n, hash(Buffer.from(value.images[n].split(",")[1], "base64"))]),
      );
      console.log(
        JSON.stringify({
          mode,
          rate,
          renderer: value.gl,
          start: value.timing.start,
          p95: ordered[Math.ceil(ordered.length * 0.95) - 1],
          max,
          frame: times.indexOf(max) + 1,
          heap: after.usedSize - before.usedSize,
          buffers: after.backingStorageSize - before.backingStorageSize,
          hashes,
          counts: value.drawer?.automatic,
        }),
      );
      const reference = option("--reference");
      if (reference) {
        const saved = JSON.parse(readFileSync(reference, "utf8"));
        assert.deepEqual(hashes, saved.hashes, "Captured frames differ from the reference");
      }
      const limit = option("--max-ms");
      if (limit) {
        assert(max < Number(limit), `Longest frame ${max} ms exceeded ${limit} ms`);
      }
    },
    gpu,
    {
      drawer: mode === "auto" ? mode : undefined,
      timeout: 300000,
      csp: "connect-src 'self' blob: data:; media-src 'self' blob: data:; img-src 'self' blob: data:;",
    },
  );
} else {
  // Alternate which mode starts. WebGL on the same device supplies the target.
  const times = { auto: [] as number[], gpu: [] as number[] };
  for (let round = 0; round < 3; round++) {
    for (const drawer of round % 2 ? (["auto", "gpu"] as const) : (["gpu", "auto"] as const)) {
      const flags = gpu ? ["--gpu", "--readback-add"] : [];
      const log = execFileSync(
        process.execPath,
        [
          "tests/player/bench.ts",
          "--json",
          "--frames",
          "65",
          "--readback",
          "500",
          "--readback-width",
          "512",
          "--drawer",
          drawer,
          ...flags,
        ],
        { encoding: "utf8" },
      );
      const result = JSON.parse(log.trim());
      console.log(
        JSON.stringify({
          drawer,
          rate,
          renderer: result.renderer,
          round,
          counts: result.counts,
          frame: result.frame,
        }),
      );
      times[drawer].push(result.frame.median);
    }
  }
  const median = (values: number[]) => values.sort((a, b) => a - b)[1];
  const auto = median(times.auto),
    webgl = median(times.gpu);
  // The Radeon snapshot should approach WebGL under 4x slowdown. Unthrottled
  // SwiftShader should retain a substantial advantage on the plain readback.
  const target = gpu ? 1.15 : 0.75;
  assert(auto <= webgl * target, `auto ${auto} ms, WebGL ${webgl} ms, target ${target}×`);
}
