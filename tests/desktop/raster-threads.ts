// The desktop app's raster threads (--raster-threads), end to end: large
// draws into bitmaps are shared with Web Workers whose script the app's
// protocol serves and its policy lets run, as many as the machine suits or
// the switch says. None starts before a movie's first such draw, they end
// with the movie, and the pixels are the same with none, on SwiftShader by
// --software-gl too. A count that does not read stops the app.
// Skipped, saying why, where Electron was not downloaded
// (pnpm --filter @swf2es/desktop fetch-electron).
//
//   node tests/desktop/raster-threads.ts
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { missing } from "../../apps/desktop/src/launch/electron.ts";
import { bare } from "../player/cases/common.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import { type App, display, withApp } from "./app.ts";

const why = missing();
if (why) {
  console.log(`desktop raster threads test: skipped. ${why}`);
  process.exit(0);
}

const out = fileURLToPath(new URL("out/raster-threads/", import.meta.url));
const libraries = fileURLToPath(new URL("out/libraries/", import.meta.url));
mkdirSync(out, { recursive: true });
libraryAbcs(libraries);
const source = readFileSync(new URL("./RasterThreads.as", import.meta.url), "utf8");
const abc = compileScripts([{ name: "RasterThreads", source }], out).get("RasterThreads");
const movie = `${out}raster-threads.swf`;
writeFileSync(movie, bare(abc as Uint8Array, 1, "RasterThreads", 120, 100));

const settings = {
  ...(process.env.SWF2ES_PLAYERGLOBAL === "adobe"
    ? { playerglobal: `${libraries}playerglobal-adobe.abc` }
    : {}),
  recent: [],
};

/** The page's Web Workers that draw bands, as DevTools has them come and go. */
async function rasterWorkers(app: App): Promise<{ running: Set<string>; started: () => number }> {
  const running = new Set<string>();
  let started = 0;
  app.devtools.listeners.set("Target.attachedToTarget", ({ sessionId, targetInfo }) => {
    if (/\/web-raster-thread\.js$/.test((targetInfo as { url: string }).url)) {
      running.add(sessionId as string);
      started++;
    }
  });
  app.devtools.listeners.set("Target.detachedFromTarget", ({ sessionId }) => {
    running.delete(sessionId as string);
  });
  await app.devtools.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });

  return { running, started: () => started };
}

/** Has the page note whether the movie had played its quiet frames as the first thread started. */
const NOTE_START = `(async () => {
  const log = console.log;
  let quiet = false;
  console.log = (...args) => {
    quiet ||= args.join(" ").includes("raster: quiet");
    log.apply(console, args);
  };
  const { RenderView } = await import("@swf2es/player/scene");
  // The app sets them as its page starts.
  while (!RenderView.rasterThreads) {
    await new Promise((done) => setTimeout(done, 20));
  }

  const host = RenderView.rasterThreads;
  const start = host.start;
  host.start = (...args) => {
    globalThis.startedAfterQuiet ??= quiet;
    return start.apply(host, args);
  };
})()`;

const screen = await display();

/** The movie played with `args`: `count` workers drew for it, null for as many as suit the machine. */
async function plays(args: string[], count: number | null): Promise<string> {
  let hash = "";
  await withApp(screen.env, settings, args, async (app) => {
    const { stdout, evaluate, until, again } = app;
    const workers = await rasterWorkers(app);
    const cores = await evaluate<number>("navigator.hardwareConcurrency");
    const expected = count ?? Math.min(cores - 1, 3);
    if (expected > 0) {
      await evaluate(NOTE_START);
    }

    // Handed to the app once DevTools listens for its workers.
    assert.equal(await again([movie]), 0);
    await until("the draws", () => stdout.some((l) => l.startsWith("raster: drawn ")));
    hash = stdout.find((l) => l.startsWith("raster: drawn ")) as string;
    const { threads, bands } = await evaluate<{ threads: number; bands: number }>(`(() => {
      const { companion } = document.getElementById("player").player.scripting.drawer;
      return { threads: companion.threads, bands: companion.threadBands };
    })()`);
    assert.equal(threads, expected);
    assert.equal(workers.started(), expected);
    assert.equal(workers.running.size, expected);
    if (expected > 0) {
      assert.equal(await evaluate("globalThis.startedAfterQuiet"), true);
    }

    assert.equal(bands > 0, expected > 0, `${bands} bands drawn on ${expected} threads`);

    // They end with the movie.
    await evaluate(`document.getElementById("player").destroy()`);
    await until("the threads' end", () => workers.running.size === 0);
  });

  return hash;
}

try {
  const alone = await plays(["--raster-threads=0"], 0);
  assert.equal(await plays([], null), alone);
  assert.equal(await plays(["--raster-threads=5"], 5), alone);
  assert.equal(await plays(["--software-gl", "--raster-threads=2"], 2), alone);

  await withApp(screen.env, settings, [], async (app) => {
    for (const value of ["17", "-1", "many"]) {
      assert.equal(await app.again([`--raster-threads=${value}`, movie]), 2);
    }
  });
  console.log("desktop raster threads test: ok");
} finally {
  screen.stop();
}
