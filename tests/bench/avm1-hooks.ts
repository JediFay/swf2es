// What the page's hook on one ActionScript 2 function costs the code it is
// not on, and its own calls: loops of a function's, a method's and an
// inherited method's calls, of `new` and of members read and set, timed in
// AVM1 code that has warmed up, before a hook, with another function of
// the same objects hooked and called, and with that hook removed. Fresh
// node processes, each case in turn. No rendering.
//
//   node tests/bench/avm1-hooks.ts [runs, 7] [--before DIR]
//
// Medians across runs, in nanoseconds an iteration. With --before, a built
// checkout of an earlier tree runs the unhooked case in turn with this one.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { flashAssembler, script } from "../avm1-script.ts";
import * as w from "../swf-writer.ts";

const here = fileURLToPath(new URL("../../", import.meta.url));

/** Iterations of a loop: fewer of the hooked function's own, whose calls cost far more. */
const LOOPS = 100_000;
const HOOKED = 20_000;
/** Times each loop runs, the first ones warming it up; the fastest of the rest counts. */
const ROUNDS = 10;
const WARM = 5;

const PHASES = ["function", "method", "inherited", "construct", "get", "set", "other"] as const;
type Phase = (typeof PHASES)[number];

const SOURCE = `
  _global.Base = function() { this.n = 0; };
  Base.prototype.add = function(v) { this.n += v; return this.n; };
  Base.prototype.other = function(v) { return v; };
  _global.Sub = function() { this.n = 0; };
  Sub.prototype = new Base();
  Sub.prototype.own = function(v) { this.n += v; return this.n; };
  var o = new Sub(); var clip = _root.createEmptyMovieClip("c", 1); clip.n = 0;
  function free(v) { return v; }
  function function_(k) { for (; k > 0; k--) { free(k); } }
  function method(k) { var t = o; for (; k > 0; k--) { t.own(1); } }
  function inherited(k) { var t = o; for (; k > 0; k--) { t.add(1); } }
  function construct(k) { for (; k > 0; k--) { new Base(); } }
  function get(k) { var t = o; var c = clip; var s = 0; for (; k > 0; k--) { s += t.n + c.n; } }
  function set(k) { var t = o; var c = clip; for (; k > 0; k--) { t.n = k; c.n = k; } }
  function other(k) { var t = o; for (; k > 0; k--) { t.other(k); } }`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { before: { type: "string" }, child: { type: "string" }, state: { type: "string" } },
});

if (values.child !== undefined) {
  const built = (path: string) =>
    pathToFileURL(join(values.child as string, "packages", path)).href;
  const { createCodegen } = (await import(
    built("codegen/dist/index.js")
  )) as typeof import("../../packages/codegen/dist/index.js");
  const { Avm1 } = (await import(
    built("player/dist/avm1/avm1.js")
  )) as typeof import("../../packages/player/dist/avm1/avm1.js");
  const { Player } = (await import(
    built("player/dist/player.js")
  )) as typeof import("../../packages/player/dist/player.js");
  const { avm1Controls } = (await import(
    built("web/dist/avm1-scripting.js")
  )) as typeof import("../../packages/web/dist/avm1-scripting.js");
  const wasm = readFileSync(join(values.child, "packages/codegen/dist/codegen.wasm"));
  const avm1 = new Avm1(await createCodegen(await WebAssembly.compile(wasm)), { realTime: null });
  const swf = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [
      w.doAction([...script(SOURCE, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, null, avm1);
  await player.start();
  const movie = avm1Controls(avm1, player.stage);
  const root = movie.root as unknown as Record<string, (loops: number) => void>;
  const times: Partial<Record<Phase, number>> = {};
  // Every loop warm before the hook, as a page's hook comes to a movie that plays.
  const measure = () => {
    for (const phase of PHASES) {
      const loops = phase === "other" ? HOOKED : LOOPS;
      const name = phase === "function" ? "function_" : phase;
      let best = Number.POSITIVE_INFINITY;
      for (let round = 0; round < ROUNDS; round++) {
        const start = performance.now();
        root[name](loops);
        const time = performance.now() - start;
        if (round >= WARM) {
          best = Math.min(best, time);
        }
      }

      times[phase] = (best * 1e6) / loops;
    }
  };

  measure();
  if (values.state !== "none") {
    const off = movie.hook(root.o, "other", (call) => call.original(...call.args));
    measure();
    if (values.state === "removed") {
      off();
      measure();
    }
  } else {
    measure();
  }

  console.log(JSON.stringify(times));
  process.exit(0);
}

const runs = Number(positionals[0] ?? 7);
const cases = [
  ...(values.before ? [{ label: "before", checkout: resolve(values.before), state: "none" }] : []),
  { label: "no hook", checkout: here, state: "none" },
  { label: "hooked", checkout: here, state: "hooked" },
  { label: "removed", checkout: here, state: "removed" },
];
const results = new Map(cases.map(({ label }) => [label, [] as Record<Phase, number>[]]));
for (let run = 0; run < runs; run++) {
  // Each run in the other order than the last.
  for (const { label, checkout, state } of run % 2 ? [...cases].reverse() : cases) {
    const args = [fileURLToPath(import.meta.url), "--child", checkout, "--state", state];
    const out = execFileSync(process.execPath, args, { encoding: "utf8" });
    results.get(label)?.push(JSON.parse(out));
  }
}

const median = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1];
console.log(`median of ${runs} runs, ns an iteration; "other" is the hooked function`);
console.log(["", ...cases.map((c) => c.label)].map((s) => s.padStart(10)).join(""));
for (const phase of PHASES) {
  const row = cases.map(({ label }) =>
    median((results.get(label) ?? []).map((r) => r[phase])).toFixed(1),
  );
  console.log([phase, ...row].map((s) => s.padStart(10)).join(""));
}
