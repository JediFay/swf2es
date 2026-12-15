// bench.ts --node: a scene played in node with the CPU drawer
// (@swf2es/player/cpu), on each count of threads asked for in turn, runs
// interleaved: the time of each BitmapData draw of a display object, of
// each frame, what the threads cost to start and hold, and what a shared
// draw posts to them (docs/cpu-raster.md, "Threads").
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import { Player, Scripting } from "@swf2es/player";
import { cpuDrawer } from "@swf2es/player/cpu";
import { nodeRasterThreads } from "@swf2es/player-hosts/node";
import { RasterPool } from "../../packages/native/dist/render/raster-pool.js";
import { libraryAbcs } from "./libraries.ts";
import { scriptingOptions } from "./play.ts";

export interface NodeBenchOptions {
  frames: number;
  warmup: number;
  /** The threads besides the caller's of each configuration, 0 for one thread alone. */
  threads: number[];
  runs: number;
  json: boolean;
  /** Whether to digest every draw's pixels, the warm-up's too. */
  digest: boolean;
}

/** One configuration's run: its draws' and frames' times, and what it cost. */
interface Run {
  draws: number[];
  frames: number[];
  /** From the drawer made to its threads loaded, ms. */
  startup: number;
  /** The process' resident memory after the warm-up, less before the player was made, bytes. */
  resident: number;
  /** The process' CPU time, every thread's, a measured frame, ms. */
  cpu: number;
  /** Per draw measured: bytes posted to the threads, ms posting them, bytes of textures copied to share. */
  posted: number;
  posting: number;
  textures: number;
  bands: number;
  /** The digest of every draw's pixels, in order, with options.digest. */
  digest: string;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor(sorted.length / 2)] as number) : 0;
};
const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] as number)
    : 0;
};

/** What the pool posts, counted: wrapped once, the counts read and reset by each run. */
const counts = { posted: 0, posting: 0, textures: 0 };
const pool = RasterPool.prototype as unknown as {
  post(...args: unknown[]): number;
  share(texture: { id: number; pixels: Uint8Array | null; width: number; height: number }): unknown;
  shared: Map<number, unknown>;
};
const post = pool.post;
pool.post = function (this: unknown, ...args: unknown[]) {
  const start = performance.now();
  const seq = post.apply(this, args);
  counts.posting += performance.now() - start;
  counts.posted += args[2] as number;
  return seq;
};
const share = pool.share;
pool.share = function (this: { shared: Map<number, unknown> }, texture) {
  const before = this.shared.get(texture.id);
  const copy = share.call(this, texture);
  if (copy !== before && texture.pixels) {
    counts.textures += texture.width * texture.height * 4;
  }

  return copy;
};

async function collect(): Promise<void> {
  if (!("gc" in globalThis)) {
    setFlagsFromString("--expose-gc");
    Object.assign(globalThis, { gc: runInNewContext("gc") });
  }

  (globalThis as unknown as { gc(): void }).gc();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

async function runOnce(
  swf: Uint8Array,
  codegen: WebAssembly.Module,
  threads: number,
  options: NodeBenchOptions,
): Promise<Run> {
  await collect();
  const before = process.memoryUsage().rss;
  const trace: string[] = [];
  const uncaught: unknown[] = [];
  const collections = { asked: false };
  const scripting: Scripting = new Scripting(await createCodegen(codegen), {
    ...scriptingOptions(swf, trace, uncaught, () => scripting, undefined, false, collections),
    realTime: null,
  });
  await scripting.loadLibraries(libraryAbcs());
  const started = performance.now();
  const drawer = cpuDrawer(threads ? { threads: nodeRasterThreads({ threads }) } : {});
  const loaded = await drawer.startThreads();
  const startup = performance.now() - started;
  if (loaded !== threads) {
    throw new Error(`${loaded} of ${threads} threads loaded`);
  }

  const draws: number[] = [];
  const hash = options.digest ? createHash("sha256") : null;
  const snapshot = drawer.snapshot.bind(drawer);
  drawer.snapshot = (...args) => {
    const start = performance.now();
    const pixels = snapshot(...args);
    draws.push(performance.now() - start);
    hash?.update(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    return pixels;
  };
  // Direct source over finishes the composition in the same call.
  // Time a declined one only once, when the caller takes its snapshot.
  const into = drawer.drawInto.bind(drawer);
  drawer.drawInto = (...args) => {
    const start = performance.now();
    if (!into(...args)) {
      return false;
    }
    draws.push(performance.now() - start);
    if (hash) {
      const [store, , , x, y, w, h] = args;
      const pixels = store.readable;
      for (let row = y; row < y + h; row++) {
        const first = row * store.width + x;
        hash.update(new Uint8Array(pixels.buffer, pixels.byteOffset + first * 4, w * 4));
      }
    }
    return true;
  };
  scripting.drawer = drawer;
  const player = new Player(swf, scripting, null);
  player.quality = "HIGH";
  await player.start();
  const frames: number[] = [];
  let resident = 0;
  let cpuBefore = process.cpuUsage();
  for (let frame = 0; frame < options.warmup + options.frames; frame++) {
    if (frame === options.warmup) {
      draws.length = 0;
      counts.posted = 0;
      counts.posting = 0;
      counts.textures = 0;
      resident = process.memoryUsage().rss - before;
      cpuBefore = process.cpuUsage();
    }

    const start = performance.now();
    player.tick();
    frames.push(performance.now() - start);
    // The threads' messages, and their exits, heard between frames as a host's loop hears them.
    await new Promise((resolve) => setImmediate(resolve));
  }

  if (uncaught.length) {
    throw uncaught[0];
  }

  const cpu = process.cpuUsage(cpuBefore);
  const measured = Math.max(1, draws.length);
  const run: Run = {
    draws,
    frames: frames.slice(options.warmup),
    startup,
    resident,
    cpu: (cpu.user + cpu.system) / 1000 / options.frames,
    posted: counts.posted / measured,
    posting: counts.posting / measured,
    textures: counts.textures / measured,
    bands: drawer.threadBands,
    digest: hash ? hash.digest("hex").slice(0, 16) : "",
  };
  player.destroy();
  drawer.destroy();
  return run;
}

/** `swf` played in node at each of `options.threads`, the results printed. */
export async function benchNode(swf: Uint8Array, options: NodeBenchOptions): Promise<void> {
  const codegen = await WebAssembly.compile(
    readFileSync(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const runs = new Map<number, Run[]>(options.threads.map((t) => [t, []]));
  for (let r = 0; r < options.runs; r++) {
    // Interleaved, every other run backwards, so that a machine's drift reaches each alike.
    const order = r % 2 === 0 ? options.threads : [...options.threads].reverse();
    for (const threads of order) {
      runs.get(threads)?.push(await runOnce(swf, codegen, threads, options));
    }
  }

  const alone = median(
    (runs.get(0) ?? runs.get(options.threads[0] as number) ?? []).flatMap((run) => run.draws),
  );
  const rows = options.threads.map((threads) => {
    const all = runs.get(threads) ?? [];
    const draws = all.flatMap((run) => run.draws);
    const medians = all.map((run) => median(run.draws));
    return {
      threads: threads + 1,
      drawMedian: median(draws),
      drawP90: quantile(draws, 0.9),
      runMedians: medians,
      frameMedian: median(all.flatMap((run) => run.frames)),
      cpuMs: median(all.map((run) => run.cpu)),
      speedup: alone / median(draws),
      startupMs: median(all.map((run) => run.startup)),
      residentMB: median(all.map((run) => run.resident)) / 2 ** 20,
      perThreadMB:
        threads === 0
          ? 0
          : (median(all.map((run) => run.resident)) -
              median((runs.get(0) ?? []).map((run) => run.resident))) /
            threads /
            2 ** 20,
      postedKB: median(all.map((run) => run.posted)) / 1024,
      postMs: median(all.map((run) => run.posting)),
      texturesKB: median(all.map((run) => run.textures)) / 1024,
      threadBands: median(all.map((run) => run.bands)),
      digests: [...new Set(all.map((run) => run.digest))],
    };
  });
  const digests = new Set(rows.flatMap((row) => row.digests));
  if (digests.size > 1) {
    process.exitCode = 1;
  }

  if (options.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  console.log(
    "threads  draw ms (p90)    per run           frame ms  CPU ms  speedup  start ms  resident MB  a thread MB  posted KB  post ms  textures KB",
  );
  for (const row of rows) {
    console.log(
      [
        String(row.threads).padStart(7),
        `${row.drawMedian.toFixed(2)} (${row.drawP90.toFixed(2)})`.padStart(16),
        row.runMedians
          .map((m) => m.toFixed(1))
          .join(" ")
          .padStart(17),
        row.frameMedian.toFixed(2).padStart(9),
        row.cpuMs.toFixed(1).padStart(7),
        `${row.speedup.toFixed(2)}x`.padStart(8),
        row.startupMs.toFixed(1).padStart(9),
        row.residentMB.toFixed(1).padStart(12),
        row.perThreadMB.toFixed(1).padStart(12),
        row.postedKB.toFixed(0).padStart(10),
        row.postMs.toFixed(3).padStart(8),
        row.texturesKB.toFixed(0).padStart(12),
      ].join(" "),
    );
  }

  if (options.digest) {
    console.log(`pixels' digest ${[...digests].join(" and ")}`);
    if (digests.size > 1) {
      console.log("the runs drew different pixels");
    }
  }
}
