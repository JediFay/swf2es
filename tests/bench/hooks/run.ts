// Times a method called in a loop from AS3 while another method of its
// class is hooked from the page (the scripting API's hook), against the
// same with no hook ever installed, and the hooked method's own calls: by
// a passthrough page hook, which converts its arguments and result, and by
// the runtime's hook alone (Runtime.hookMethod); then the same once the
// hook is removed. Each loop is called typed, which binds the call, and
// untyped, which goes through the inline cache; a method of another
// class, untyped; and a method's closure, read again and made anew, and
// the hooked method's, read and called.
//
//   node tests/bench/hooks/run.ts [--runs N, 7] [--before DIR]
//
// Each run is a node process of its own. With --before, a built checkout
// of an earlier tree (such as dev's, before hooks existed) runs in turn
// with this one, A, B, B, A, ...; where it has no hooks, it runs the same
// phases with none installed. Medians across runs, in nanoseconds a call.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** Calls of a loop: fewer through a page hook, whose calls cost far more. */
const CALLS = 4_000_000;
const PAGE_CALLS = 200_000;
/** Objects whose closure a loop makes, each one kept by the runtime's cache until collected. */
const CLOSURES = 200_000;
const REPEATS = 5;

type Times = Record<string, number>;
type MethodCall = { original(...args: unknown[]): unknown; args: unknown[] };

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "7" },
    before: { type: "string" },
    child: { type: "string" },
    abc: { type: "string" },
    libraries: { type: "string" },
  },
});

if (values.child) {
  const checkout = values.child;
  const load = (path: string) => import(join(checkout, path));
  const { createCodegen } = await load("packages/codegen/dist/index.js");
  const { Player } = await load("packages/player/dist/player.js");
  const { Scripting } = await load("packages/player/dist/scripting.js");
  const { movieControls } = await load("packages/web/dist/scripting.js");
  const { bare } = await import("../../player/cases.ts");
  const codegen = await createCodegen(
    await WebAssembly.compile(readFileSync(join(checkout, "packages/codegen/dist/codegen.wasm"))),
  );
  const scripting = new Scripting(codegen, { print() {}, realTime: null });
  await scripting.loadLibraries(
    (values.libraries as string).split(",").map((f) => new Uint8Array(readFileSync(f))),
  );
  const player = new Player(
    bare(new Uint8Array(readFileSync(values.abc as string)), 1, "HookBench"),
    scripting,
  );
  await player.start();
  const movie = movieControls(scripting, player.root);
  const Loops = movie.getClass("bench.Loops");
  const target = movie.create("bench.Target");
  const elsewhere = movie.create("bench.Elsewhere");

  /** The fastest of REPEATS runs of a loop, in nanoseconds a call. */
  const time = (loop: string, calls: number, receiver = target) => {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < REPEATS; i++) {
      const begin = performance.now();
      Loops[loop](receiver, calls);
      best = Math.min(best, performance.now() - begin);
    }

    return (best * 1e6) / calls;
  };
  const loops = (phase: string, hookedCalls: number, times: Times) => {
    for (const kind of ["Bound", "Untyped"]) {
      times[`${phase} other${kind}`] = time(`other${kind}`, CALLS);
      times[`${phase} hooked${kind}`] = time(`hooked${kind}`, hookedCalls);
    }

    times[`${phase} elsewhereUntyped`] = time("elsewhereUntyped", CALLS, elsewhere);
    times[`${phase} closureRead`] = time("closureRead", CALLS);
    times[`${phase} closureCall`] = time("closureCall", hookedCalls);
    times[`${phase} closureMade`] = time("closureMade", CLOSURES);
  };

  // A build without hooks runs the same phases unhooked, as a control for
  // what running after the others costs a loop.
  const hooks = typeof movie.hook === "function";
  Loops.warm(target, 100_000);
  Loops.elsewhereUntyped(elsewhere, 100_000);
  const times: Times = {};
  loops("none", CALLS, times);
  let unhook = hooks
    ? movie.hook("bench.Target", "hooked", (call: MethodCall) => call.original(...call.args))
    : () => {};
  loops("page", hooks ? PAGE_CALLS : CALLS, times);
  unhook();
  unhook = hooks
    ? scripting.rt.hookMethod(
        scripting.rt.classNamed("bench::Target", scripting.mainDomain),
        { static: false, kind: "method", name: "hooked", uri: null },
        (_self: unknown, args: unknown[], proceed: (args: unknown[]) => unknown) => proceed(args),
      )
    : () => {};
  loops("runtime", CALLS, times);
  unhook();
  loops("removed", CALLS, times);
  console.log(JSON.stringify(times));
  player.destroy();
  process.exit(0);
}

const { compiler } = await import("../../player/scripts.ts");
const { libraryFiles } = await import("../../player/libraries.ts");
const out = `${here}out`;
compiler(out)("HookBench", readFileSync(`${here}HookBench.as`, "utf8"));
const abc = `${out}/scripts/HookBench.abc`;
const libraries = libraryFiles().join(",");
const runs = Number(values.runs);
const builds: [string, string][] = [["branch", root]];
if (values.before) {
  builds.unshift(["before", resolve(values.before)]);
}

const results: Record<string, Times[]> = {};
for (let run = 0; run < runs; run++) {
  const order = run % 2 ? [...builds].reverse() : builds;
  for (const [name, checkout] of order) {
    const line = execFileSync(
      process.execPath,
      [fileURLToPath(import.meta.url), "--child", checkout, "--abc", abc, "--libraries", libraries],
      { encoding: "utf8" },
    );
    results[name] = [...(results[name] ?? []), JSON.parse(line.trim().split("\n").at(-1) ?? "{}")];
  }
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2;
};
const sections = Object.keys(results.branch[0]);
console.log(`${runs} runs, ns a call (median; each run the fastest of ${REPEATS})`);
for (const section of sections) {
  const parts = builds.map(([name]) => {
    const v = results[name].map((t) => t[section]).filter((x) => x !== undefined);
    return v.length
      ? `${name} ${median(v).toFixed(2)} (${Math.min(...v).toFixed(2)}–${Math.max(...v).toFixed(2)})`
      : "";
  });
  console.log(`${section.padEnd(22)} ${parts.filter(Boolean).join("  ")}`);
}
