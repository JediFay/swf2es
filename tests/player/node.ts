// Play in node without a browser or GPU. The CPU drawer renders both
// BitmapData draws and stage captures. Compare against Flash's traces and
// PNGs with the browser runner's budgets (jobs.ts). A known gap must fail
// in the expected way, so it leaves the list as soon as it works.
//
// Cases are not torn down between them, as the page tears none down
// between the jobs of a document: each player is let go, its timers on
// the frame clock (realTime null), which nothing ticks once it is done,
// and process.exit ends the worker threads left.
//
//   node tests/player/node.ts [--threads N] [--canvas MODULE] [case...]
// With a host's canvas module, check the device-ink traces too.
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import { readSwf } from "@swf2es/format";
import {
  Avm1,
  airLibrary,
  canvasFonts,
  type FetchHost,
  Player,
  responseBytes,
  Scripting,
  type SocketHost,
} from "@swf2es/player";
import { type CpuDrawer, cpuDrawer } from "@swf2es/player/cpu";
import { RenderView } from "@swf2es/player/scene";
import { nodeRasterThreads, nodeWorkerHost } from "@swf2es/player-hosts/node";
import { cases } from "./cases.ts";
import { compareImages, decodePng } from "./image.ts";
import {
  buildJobs,
  type CaseJob,
  frameMismatch,
  frameReference,
  traced,
  traceLines,
  traceMismatch,
} from "./jobs.ts";
import { libraryAbcs } from "./libraries.ts";
import {
  avm1Options,
  type Collections,
  describe,
  playFrames,
  playsAvm1,
  playsAvm2,
  scriptingOptions,
} from "./play.ts";
import { contentType } from "./serve.ts";

// --threads N shares every draw with N threads besides the case's own, however small.
const { values, positionals: names } = parseArgs({
  options: { threads: { type: "string" }, canvas: { type: "string" } },
  allowPositionals: true,
});
const threads = Number(values.threads ?? 0);
if (!Number.isInteger(threads) || threads < 0) {
  throw new Error(`--threads takes a count of threads, not ${values.threads}`);
}

const deviceFonts = values.canvas
  ? canvasFonts((await import(values.canvas)).createCanvas)
  : undefined;
const SOUND =
  "waits for a sound's end: node has no audio host (browserAudioHost needs AudioContext), so the sound never ends";

const DEVICE_TEXT = "reads the ink of TextLine's device glyphs, which need a canvas in the host";

/** The traced cases node does not play as Chrome does, each with why. */
const NOT_IN_NODE: Record<string, string> = {
  "avm1-sound-lockroot": SOUND,
};
if (!deviceFonts) {
  for (const name of ["text-direction", "text-line", "text-line-reuse", "text-spacing"]) {
    NOT_IN_NODE[name] = DEVICE_TEXT;
  }
}

/** Frames that must report an unsupported command. Check the other frames of each case. */
const UNSUPPORTED: Record<string, number[]> = {
  // Perspective meshes.
  "draw-triangles": [1, 2],
  "draw-triangles-culling": [1, 2],
  // A 3D plane, even where one object among 2D ones uses it.
  "filtered-colors": [1, 2],
  "flip-zero-scale": [1],
  "three-d-layer": [1],
  "three-d-flip": [1, 2, 3, 4, 5, 6, 7],
  "three-d-scene": [1],
  "three-d-nested-turn": [1, 4],
  "three-d-blend-turn": [1, 3],
  "three-d-mixed": [1],
  "three-d-projection": [1],
  "three-d-mask": [1],
  "three-d-mask-moving": [1, 2, 4],
  "three-d-matrix-silent": [1, 3],
  "three-d-mask-handover": [1, 2, 3, 4],
  "three-d-filter-blend": [1],
  "three-d-matrix": [1],
  "three-d-bounds": [2],
  // Pixel Bender.
  "shader-filters": [3],
  "shader-blends": [3],
  "shader-fills": [3],
};

const out = fileURLToPath(new URL("./out/node/", import.meta.url));
let compared = 0;
let unsupported = 0;
let different = 0;

function capture(job: CaseJob, player: Player, drawer: CpuDrawer, frame: number): void {
  if (!job.capture.includes(frame)) {
    player.undrawn();
    return;
  }

  const before = drawer.unsupported;
  const refusals = drawer.refused;
  const image = drawer.render(player, { scale: job.shown ? job.zoom : 1 });
  if (drawer.refused !== refusals) {
    throw new Error(`frame ${frame}: refused`);
  }

  if (UNSUPPORTED[job.name]?.includes(frame)) {
    if (image || drawer.unsupported !== before + 1) {
      throw new Error(`frame ${frame}: expected an unsupported draw, check UNSUPPORTED`);
    }

    unsupported++;
    return;
  }

  if (!image) {
    throw new Error(`frame ${frame}: not drawn`);
  }

  // These two frames have device glyphs without ink. Their pixels still have to match.
  const noGlyphs = !deviceFonts && job.name === "filter-menu" && (frame === 3 || frame === 4);
  if (image.missingDeviceText !== noGlyphs || drawer.unsupported !== before + Number(noGlyphs)) {
    throw new Error(`frame ${frame}: unexpected device text count`);
  }

  const png = image.png();
  // The same SWF passes as blend-fills. Its duplicate asks for a WebGL
  // multisampled surface in addition to the grid that both hosts draw.
  // Pin the exact discrepancy of its edges, including any improvement.
  if (job.name === "blend-fills-antialias") {
    const expected = readFileSync(frameReference(job.name, frame));
    const d = compareImages(decodePng(png), decodePng(expected), job.tolerance);
    if (d.outliers === 280 && d.maxDifference === 76 && d.outliers > job.maxOutliers) {
      different++;
      return;
    }

    if (d.outliers <= job.maxOutliers) {
      throw new Error(`frame ${frame}: matches Flash, remove the multisampling exception`);
    }
  }

  const mismatch = frameMismatch(job, frame, png, out + job.name);
  if (mismatch) {
    throw new Error(mismatch);
  }

  compared++;
}

// A case's System.gc collects before the next frame (play.ts), as on the page, whose Chrome is
// launched with --expose-gc: the weak-listeners case traces what a collection took.
if (!("gc" in globalThis)) {
  setFlagsFromString("--expose-gc");
  Object.assign(globalThis, { gc: runInNewContext("gc") });
}

for (const name of [...Object.keys(NOT_IN_NODE), ...Object.keys(UNSUPPORTED), ...names]) {
  const c = cases.find((c) => c.name === name);
  if (!c || (!traced(c) && !c.capture.length) || (name in NOT_IN_NODE && !traced(c))) {
    throw new Error(`${name}: no such case with a trace or captures`);
  }

  if (UNSUPPORTED[name]?.some((frame) => !c.capture.includes(frame))) {
    throw new Error(`${name}: a frame in UNSUPPORTED is no longer captured`);
  }
}

// As run.ts: a known gap runs only when named.
const chosen = cases.filter((c) =>
  names.length ? names.includes(c.name) : (traced(c) || c.capture.length) && !c.gap,
);
const { jobs } = buildJobs(chosen);

// As the page has it under SWF2ES_CHECKED (chrome.ts): the player checks its own shortcuts too.
if (process.env.SWF2ES_CHECKED) {
  Scripting.checkRounds = true;
  Scripting.checkPicks = true;
  RenderView.checkSpans = true;
}

/** The threads every case's drawer draws on, with --threads: each drawer starts its own. */
const rasterThreads = nodeRasterThreads({ threads, minSamples: 0 });

const codegenWasm = await WebAssembly.compile(
  readFileSync(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const libraries = libraryAbcs();
/** How long a case may play, in ms, before it counts as a failure. */
const TIMEOUT = 60_000;

/**
 * A case's fetch: the files served beside its SWF, asked for at its disk's
 * root as Flash played it from disk, answered with their bytes as the
 * page's server serves them; anything else as a path that server has no
 * file for. Unlike the server's, its answers carry no cross-origin
 * isolation headers, which no case traces.
 */
function caseFetch(job: CaseJob): FetchHost {
  return async (request, _signal, progress) => {
    const url = new URL(request.url);
    let name: string | null = null;
    try {
      name = url.protocol === "file:" ? decodeURIComponent(url.pathname.slice(1)) : null;
    } catch {
      // A malformed escape, which the server answers as a bad request: no file either way.
    }

    const bytes = name === null ? undefined : job.files?.[name];
    if (name === null || !bytes) {
      return { status: 404, headers: [["content-type", "text/plain"]], local: false, bytes: null };
    }

    const headers: [string, string][] = [
      ["content-type", contentType(name)],
      ["content-length", String(bytes.length)],
    ];
    const response = new Response(bytes.slice(), { headers });
    const head = { status: 200, headers, local: false };
    return { ...head, bytes: await responseBytes(response, head, progress) };
  };
}

/** Sockets that never answer, as the page's are without a server's script. */
const silentSockets: SocketHost = { connect: () => ({ send() {}, close() {} }) };

/** The player a case plays and the drawer it draws with, for the caller to stop and destroy. */
interface Playing {
  player: Player | null;
  drawer: CpuDrawer | null;
}

let avm1Codegen: ReturnType<typeof createCodegen> | null = null;

/**
 * Play `job` in node, its traces into `trace`: what stopped it, if
 * anything. Its player and drawer go into `playing`, for the caller to stop
 * and let go of.
 */
async function play(job: CaseJob, trace: string[], playing: Playing): Promise<string | null> {
  const uncaught: unknown[] = [];
  const stop = () => {
    if (uncaught.length > 0) {
      throw uncaught[0];
    }
  };
  // As the page has it: Flash played the SWF from disk, beside its files.
  const fileName = job.url?.split("/").pop();
  const fileUrl = fileName === undefined ? undefined : `file:///${fileName}`;
  const collections: Collections = { asked: false };
  let scripting: Scripting | null = null;
  try {
    const swf = readSwf(job.swf);
    if (playsAvm2(swf)) {
      const s: Scripting = new Scripting(await createCodegen(codegenWasm), {
        ...scriptingOptions(
          job.swf,
          trace,
          uncaught,
          () => s,
          fileUrl,
          job.air ?? false,
          collections,
        ),
        air: job.air,
        deviceFonts,
        apiVersion: job.apiVersion,
        swfVersion: swf.header.version,
        realTime: null,
        fetch: caseFetch(job),
        workerHost: nodeWorkerHost({ codegen: codegenWasm }),
      });
      scripting = s;
      await s.loadLibraries(job.air ? [...libraries, airLibrary] : libraries);
    }

    let avm1: Avm1 | null = null;
    if (playsAvm1(swf)) {
      avm1Codegen ??= createCodegen(codegenWasm);
      avm1 = new Avm1(await avm1Codegen, {
        ...avm1Options(job.swf, trace, uncaught, fileName),
        deviceFonts,
        fetch: caseFetch(job),
        socket: silentSockets,
        navigate: null,
      });
    }

    const player = new Player(job.swf, scripting, avm1);
    playing.player = player;
    // Draws on the CPU, as a node host draws them: one drawer for AS3's and AVM1's, which the
    // caller destroys once the case is done, as the player's destroy leaves it to its host.
    const d = cpuDrawer(threads ? { threads: rasterThreads } : {});
    // Loaded before the case draws, so that its draws are shared from the first.
    if (threads && (await d.startThreads()) !== threads) {
      throw new Error(`fewer than ${threads} threads loaded`);
    }

    playing.drawer = d;
    if (scripting) {
      scripting.drawer = d;
    }

    if (avm1) {
      avm1.drawer = d;
    }

    player.quality = (job.quality ?? "high").toUpperCase();
    await player.start();
    stop();
    await playFrames(player, scripting, job.frames, stop, collections, (frame) => {
      capture(job, player, d, frame);
    });
    return null;
  } catch (e) {
    return describe(e, scripting);
  }
}

/** What `job` traced in node, and what stopped it: "timeout" if it played past TIMEOUT. */
async function playInTime(job: CaseJob): Promise<{ trace: string[]; error: string | null }> {
  const trace: string[] = [];
  const playing: Playing = { player: null, drawer: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), TIMEOUT);
  });
  const error = await Promise.race([play(job, trace, playing), timeout]);
  clearTimeout(timer);
  // One that timed out is stopped, to play no further; process.exit ends what it left.
  if (error === "timeout") {
    playing.player?.destroy();
  }

  // Its kernel's and tessellator's instances let go of, which nothing draws with any more.
  threadBands += playing.drawer?.threadBands ?? 0;
  playing.drawer?.destroy();

  return { trace: trace.slice(), error };
}

let failed = 0;
let passed = 0;
/** The bands the drawers' threads drew, with --threads. */
let threadBands = 0;
let listedFailed = 0;
for (const job of jobs) {
  if (job.capture.length) {
    rmSync(out + job.name, { recursive: true, force: true });
  }

  const { trace, error } = await playInTime(job);
  const problems: string[] = [];
  if (error) {
    problems.push(error);
  }

  const mismatch = traced(job) ? traceMismatch(traceLines(job.name), trace) : null;
  if (mismatch) {
    problems.push(mismatch);
  }

  const listed = job.name in NOT_IN_NODE;
  if (listed && problems.length === 0) {
    failed++;
    console.log(`FAIL ${job.name}: passes in node, take it off NOT_IN_NODE`);
  } else if (listed && error === "timeout") {
    failed++;
    console.log(`FAIL ${job.name}: timeout, though NOT_IN_NODE has it fail otherwise`);
  } else if (!listed && problems.length) {
    failed++;
    console.log(`FAIL ${job.name}\n  ${problems.join("\n  ")}`);
  } else if (listed) {
    listedFailed++;
  } else {
    passed++;
  }
}

const listed = jobs.filter((job) => job.name in NOT_IN_NODE).length;
console.log(
  `${passed} of ${jobs.length - listed} cases passed in node, ${listedFailed} of ${listed} traces differed as listed. ` +
    `${compared} frames matched Flash, ${unsupported} unsupported, ${different} differed as listed.` +
    (threads
      ? ` ${threadBands} bands drawn on the ${threads} threads besides each case's own.`
      : ""),
);
// Workers' threads and the player's timers may still hold the process.
process.exit(failed ? 1 : 0);
