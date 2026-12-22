// Plays SWFs in swf2es's player in headless Chrome, over the DevTools
// protocol, and gives back the frames asked for as PNGs. Chrome's software
// WebGL (SwiftShader) draws them, so the result does not depend on the
// machine's GPU. The browser is the Chrome for Testing build that the root's
// playwright-core pins, so that what the tests draw moves only with that
// version; SWF2ES_CHROME names another.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { GeometryTally } from "./census.ts";
import type { DrawChecks } from "./check-drawer.ts";
import { serve } from "./serve.ts";

export interface PlayerJob {
  swf: Uint8Array;
  frames: number;
  capture: number[];
  quality?: "low" | "medium" | "high" | "best";
  /** The SWF's URL on the served page, for what it loads by relative URL; the player's default otherwise. */
  url?: string;
  /** How much larger than its size a host shows the stage (page.ts); 1 by default. */
  zoom?: number;
  /** Drawn multisampled, as a host's renderer made with `antialias: true` draws (page.ts). */
  antialias?: boolean;
  /** The stage shown at the zoom, its frames that size, rather than drawn back to its size (page.ts). */
  shown?: boolean;
  /** Ruffle's recorded input, played after each frame (replay.ts). */
  input?: unknown[];
  /** The window the input was recorded in, in its pixels, the stage shown whole (replay.ts). */
  viewport?: { width: number; height: number };
  /**
   * Its AVM1 getURL's pages, loads and connections traced as Ruffle's test
   * navigator logs them, for a test with log_fetch.
   */
  logFetch?: boolean;
  /** What the server of each socket it connects does, as Ruffle's socket.json has it (page.ts). */
  socket?: unknown[];
  /** Played as AIR plays it, AIR's API defined (Scripting's `air`). */
  air?: boolean;
  /**
   * The API version it runs at (Scripting's `apiVersion`): the latest by
   * default; "root", its own SWF version's, as Flash runs everything at its
   * root's; or another SWF version's (run.ts pins its cases to the oracle's
   * harness's).
   */
  apiVersion?: "latest" | "root" | number;
  /**
   * Every frame drawn, as a host draws it, at the stage's size and no
   * larger, and waited for: a benchmark's frames then take their drawing's
   * time as Flash's do (players.ts). A frame captured is drawn so too.
   */
  draw?: boolean;
  /** getTimer and timers by the wall clock, as a benchmark times itself, not by the frames. */
  realTime?: boolean;
  /**
   * Its SharedObjects kept in memory from these files, by key, rather than
   * in the page's localStorage, and what they come to given back in the
   * result's `storage`; "previous" for those the job before it ended with,
   * as a SWF played again finds what it saved (corpus/run.ts's two runs).
   */
  storage?: Record<string, Uint8Array> | "previous";
  /** The time zone its dates are in, by IANA name, rather than the machine's. */
  timezone?: string;
  /**
   * Played as Flash Player's debug projector logs (page.ts): AVM1's
   * warnings among the traces, and an AS3 error nothing caught written
   * into them, the run playing on, as the corpus's references were recorded.
   */
  debugLog?: boolean;
}

/** How to run jobs: a time each job's scripts may take, a listener for each result, and more directories to serve. */
export interface RunOptions {
  timeout?: number;
  onResult?: (index: number, result: PlayerResult) => void;
  mounts?: [string, string][];
  /** Let Chrome use the machine's GPU, as the bench's --gpu does; software GL otherwise. */
  gpu?: boolean;
  /** The page's Content-Security-Policy, if it is to have one. */
  csp?: string;
  /** The served page to open, by its path: page.ts's by default. */
  page?: string;
  /** Whether the page is cross-origin isolated, as it is by default (serve.ts). */
  isolated?: boolean;
  /** More switches for Chrome. */
  args?: string[];
  /**
   * What draws BitmapData's draws of display objects (page.ts's ?drawer):
   * the CPU drawer, both draws compared, or the WebGL view choosing per
   * draw. The stage's WebGL view by default.
   */
  drawer?: "cpu" | "check" | "auto";
  /** Threads the CPU's or automatic drawer draws every draw's bands on besides the page's (page.ts's ?threads). */
  threads?: number;
}

const QUALITIES = ["low", "medium", "high", "best"];

/**
 * What BitmapData's draws of display objects came to (check-drawer.ts):
 * how many, and under the `drawer` option's check how they compared, each
 * mismatch's pixels as premultiplied RGBA bytes.
 */
export type DrawerResult = DrawChecks<Uint8Array>;

export interface PlayerResult {
  images: Map<number, Uint8Array>;
  /** What the SWF's scripts traced, a line each. */
  trace: string[];
  /** What drew: the GL renderer's name. */
  gl: string;
  /** What BitmapData's draws came to; null where the page drew none, having stopped first. */
  drawer: DrawerResult | null;
  /** What stopped the player, if anything. */
  error: string | null;
  /** The SharedObjects' files after the run, by key, for a job given `storage`; null otherwise. */
  storage: Record<string, Uint8Array> | null;
}

/** What a call to the page answers when the page's renderer died before answering. */
const CRASHED = "the page crashed";

export class DevTools {
  private id = 0;
  /** Why no call will be answered any more, once the socket has closed. */
  private closed: string | null = null;
  private readonly pending = new Map<
    number,
    (message: { result?: unknown; error?: { message: string } }) => void
  >();

  private readonly socket: WebSocket;
  /** What listens for each event, by its method. */
  readonly listeners = new Map<string, (params: Record<string, unknown>) => void>();

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      // A dead renderer answers nothing it was asked; a fresh document may be asked again.
      if (message.method === "Inspector.targetCrashed") {
        this.failAll(CRASHED);
        return;
      }

      if (message.method) {
        this.listeners.get(message.method)?.(message.params);
        return;
      }

      this.pending.get(message.id)?.(message);
      this.pending.delete(message.id);
    });
    socket.addEventListener("close", () => {
      this.closed = "the DevTools connection closed";
      this.failAll(this.closed);
    });
  }

  send<T>(method: string, params: object = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(this.closed));
    }

    const id = ++this.id;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) =>
      this.pending.set(id, (m) => (m.error ? fail(new Error(m.error.message)) : ok(m.result as T))),
    );
  }

  private failAll(message: string): void {
    for (const answer of this.pending.values()) {
      answer({ error: { message } });
    }

    this.pending.clear();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The browser this process launches, once found. */
let executable: string | undefined;

/** Whether its version has been printed, which the run's log then shows once. */
let announced = false;

/** The version of the Chromium playwright-core pins, as the browsers.json beside its package.json has it. */
function pinnedVersion(): string | undefined {
  try {
    const manifest = join(
      dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")),
      "browsers.json",
    );
    const { browsers } = JSON.parse(readFileSync(manifest, "utf8")) as {
      browsers: { name: string; browserVersion?: string }[];
    };
    return browsers.find((b) => b.name === "chromium")?.browserVersion;
  } catch {
    return undefined;
  }
}

/** Warns when SWF2ES_CHROME is not the pinned build: not Chrome, or Chrome of another version. */
function checkNamed(named: string): void {
  // chrome.exe opens a window for --version rather than printing it.
  if (process.platform === "win32") {
    return;
  }

  let version = "";
  try {
    version = execFileSync(named, ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
  } catch {
    // The launch says what is wrong with it.
  }

  if (!version) {
    return;
  }

  const pinned = pinnedVersion();
  if (!version.startsWith("Google Chrome")) {
    console.error(
      `warning: SWF2ES_CHROME is ${version}, not Google Chrome; the references and draw counts are from the pinned Chrome for Testing${pinned ? ` ${pinned}` : ""}`,
    );
  } else if (pinned && version.match(/\d+(?:\.\d+)+/)?.[0] !== pinned) {
    console.error(
      `warning: SWF2ES_CHROME is ${version}, the pinned build is ${pinned}; results may differ`,
    );
  }
}

/**
 * The Chrome for Testing build playwright-core pins, or SWF2ES_CHROME. The
 * references and draw counts are that build's, and another Chromium, or
 * Chrome of another version, may draw other pixels (one that adds noise
 * to canvases against fingerprinting failed over a hundred cases), so none
 * stands in for a missing build, and one SWF2ES_CHROME names that is not the
 * pinned build is warned about.
 */
async function browser(): Promise<string> {
  if (executable) {
    return executable;
  }

  const named = process.env.SWF2ES_CHROME;
  if (named) {
    checkNamed(named);
    executable = named;
    return named;
  }

  const { chromium } = await import("playwright-core");
  const path = chromium.executablePath();
  if (!existsSync(path)) {
    throw new Error(
      `the tests' Chrome for Testing is not installed (no ${path}): run \`pnpm exec playwright-core install --no-shell chromium\`, or name a browser in SWF2ES_CHROME`,
    );
  }

  executable = path;
  return path;
}

/** What `Runtime.evaluate` gives: the value, or what threw. */
interface Evaluated<T> {
  value?: T;
  exception: string | null;
}

/**
 * One headless Chrome on the served page, for `run` to evaluate expressions
 * in once `ready` names a function the page has defined; `fresh` loads the
 * page again, as a new document, and waits for it the same way.
 */
export async function withPage<T>(
  ready: string,
  run: (
    evaluate: <R>(expression: string) => Promise<Evaluated<R>>,
    send: <R>(method: string, params?: object) => Promise<R>,
    fresh: () => Promise<void>,
    listen: (method: string, listener: (params: Record<string, unknown>) => void) => void,
  ) => Promise<T>,
  gpu = false,
  options: RunOptions = {},
): Promise<T> {
  const { timeout, mounts, csp, page = "", isolated = true, args = [], drawer, threads } = options;
  const path = await browser();
  const { server, url } = await serve(mounts, csp, isolated);
  const profile = mkdtempSync(join(tmpdir(), "swf2es-chrome-"));
  let chrome: ChildProcess | null = null;
  try {
    chrome = spawn(
      path,
      [
        "--headless=new",
        "--no-sandbox",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        // Software GL draws the same on any machine; a GPU draws as a user's
        // would. Headless Chrome reaches one here through ANGLE's Vulkan back
        // end (its GL back end gave no WebGL at all); SWF2ES_GPU_FLAGS can
        // name another. The bench prints which renderer drew either way.
        ...(gpu
          ? (process.env.SWF2ES_GPU_FLAGS ?? "--ignore-gpu-blocklist --use-angle=vulkan").split(" ")
          : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]),
        "--no-first-run",
        ...args,
        "about:blank",
      ],
      // The user's locale, flash.globalization's default, as the Flash oracle's: Chrome on
      // Linux takes it from the environment, not --lang.
      {
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, LANGUAGE: "en_US", LANG: "en_US.UTF-8" },
      },
    );
    // What Chrome says and whether it is still there, for when it gives no port.
    let stderr = "";
    chrome.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    let exited: string | null = null;
    chrome.on("exit", (code, signal) => {
      exited = `exit ${code ?? signal}`;
    });
    chrome.on("error", (e) => {
      exited = e.message;
    });

    // Chrome writes the port it chose into the profile; a CI runner's cold
    // start has taken more than 10 s, so wait up to a minute, or until it dies.
    let port = "";
    for (let i = 0; i < 600 && !port && !exited; i++) {
      await sleep(100);
      try {
        port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
      } catch {
        // Not yet.
      }
    }

    if (!port) {
      throw new Error(
        `Chrome gave no DevTools port (${exited ?? "still running after 60 s"})${stderr ? `:\n${stderr.trim()}` : ""}`,
      );
    }

    const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    const target = targets.find((t) => t.type === "page");
    if (!target) {
      throw new Error("Chrome has no page");
    }

    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((open) => socket.addEventListener("open", open));
    const devtools = new DevTools(socket);
    const rate = Number(process.env.SWF2ES_CPU_THROTTLE ?? 1);
    if (!Number.isFinite(rate) || rate < 1) {
      throw new Error("SWF2ES_CPU_THROTTLE must be a finite CPU slowdown of at least 1");
    }
    if (rate > 1) {
      await devtools.send("Emulation.setCPUThrottlingRate", { rate });
    }
    await devtools.send("Page.enable");
    await devtools.send("Runtime.enable");
    // Each run's log says which browser drew, on stderr, apart from what a test prints.
    if (!announced) {
      announced = true;
      const { product } = await devtools.send<{ product: string }>("Browser.getVersion");
      console.error(`${product} (${path})`);
    }

    // Navigating answers once the new document has replaced the old, and
    // brings a crashed page back in a new renderer.
    const fresh = async () => {
      // The checked build's tests have the player check its own shortcuts
      // too, SWF2ES_PLAYERGLOBAL=adobe plays on Flash Player's playerglobal, and the drawer
      // option draws BitmapData's draws on the CPU (page.ts).
      const flags = [
        ...(process.env.SWF2ES_CHECKED ? ["checked"] : []),
        ...(process.env.SWF2ES_PLAYERGLOBAL === "adobe" ? ["adobe"] : []),
        ...(drawer ? [`drawer=${drawer}`] : []),
        ...(threads ? [`threads=${threads}`] : []),
      ];
      await devtools.send("Page.navigate", {
        url: `${url}${page}${flags.length ? `?${flags.join("&")}` : ""}`,
      });
      // The page loads its modules unbundled: on a loaded machine that has
      // taken more than 10 s, so wait up to a minute, and fail rather than
      // run every job of the document against a page without the function.
      for (let i = 0; i < 600; i++) {
        const { result } = await devtools.send<{ result: { value: boolean } }>("Runtime.evaluate", {
          expression: `typeof ${ready} === 'function'`,
          returnByValue: true,
        });
        if (result.value) {
          return;
        }

        await sleep(100);
      }

      throw new Error(`the page did not define ${ready} within 60 s`);
    };
    await fresh();

    try {
      return await run(
        async <R>(expression: string) => {
          const { result, exceptionDetails } = await devtools.send<{
            result: { value?: R };
            exceptionDetails?: { text: string; exception?: { description?: string } };
          }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout });
          // The text alone is only ever "Uncaught"; the error itself is in the exception.
          const exception = exceptionDetails
            ? (exceptionDetails.exception?.description ?? exceptionDetails.text)
            : null;
          return { value: result.value, exception };
        },
        (method, params) => devtools.send(method, params),
        fresh,
        (method, listener) => devtools.listeners.set(method, listener),
      );
    } finally {
      socket.close();
    }
  } finally {
    chrome?.kill("SIGKILL");
    server.close();
    // Chrome may still be writing its profile as it dies: a few tries.
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * Jobs one document runs before the next gets a fresh one, so that what
 * jobs leave behind in a document cannot add up over a whole run: when
 * the player imported each job's code as modules, which a document keeps
 * while it lives, some 5 MB a corpus test ran the renderer out of heap
 * after about 400 of them. leak.ts checks that a job leaves little now.
 */
const JOBS_PER_DOCUMENT = 100;

/** How long past its timeout a job may go unanswered before its page is given up on. */
const GRACE = 10_000;

/** What a job's evaluation rejects with when it is still unanswered past its timeout and GRACE. */
const UNANSWERED = "no answer";

/** `answer`, or a rejection with `late` once `ms` pass without one. */
function within<T>(answer: Promise<T>, ms: number, late: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(late)), ms);
  });
  return Promise.race([answer, expired]).finally(() => clearTimeout(timer));
}

/** What the page answers of its draws, each mismatch's pixels in base64, as DrawerResult. */
function drawerResult({ mismatches, ...counts }: DrawChecks<string>): DrawerResult {
  const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));

  return {
    ...counts,
    mismatches: mismatches.map(({ gpu, cpu, ...m }) => ({
      ...m,
      ...(gpu && cpu ? { gpu: bytes(gpu), cpu: bytes(cpu) } : {}),
    })),
  };
}

/**
 * Run each job in the player, in one browser. With a timeout, in ms, a
 * job's script that runs longer is stopped, its error "timeout", and the
 * jobs after it run on, as they do after a job whose page crashed (its
 * error the crash's), each in a fresh document; `onResult` hears each as
 * it comes.
 */
export function runPlayer(jobs: PlayerJob[], options: RunOptions = {}): Promise<PlayerResult[]> {
  return withPage(
    "runSwf",
    async (evaluate, send, fresh) => {
      const results: PlayerResult[] = [];
      let run = 0;
      let zone = "";
      // A document a job crashed or left running is of no use to the next.
      let stale = false;
      for (const [index, job] of jobs.entries()) {
        if (stale || run === JOBS_PER_DOCUMENT) {
          await fresh();
          run = 0;
          stale = false;
        }

        run++;
        // An empty id gives the machine's zone back.
        const timezone = job.timezone ?? "";
        if (timezone !== zone) {
          await send("Emulation.setTimezoneOverride", { timezoneId: timezone });
          zone = timezone;
        }

        const storage =
          job.storage === "previous" ? (results[index - 1]?.storage ?? {}) : job.storage;
        let value:
          | {
              images: Record<string, string>;
              trace: string[];
              gl: string;
              drawer: DrawChecks<string> | null;
              error: string | null;
              storage: Record<string, string> | null;
            }
          | undefined;
        let exception: string | null = null;
        const begun = performance.now();
        try {
          const answer = evaluate<NonNullable<typeof value>>(
            `runSwf(${JSON.stringify(Buffer.from(job.swf).toString("base64"))}, ${JSON.stringify({
              frames: job.frames,
              capture: job.capture,
              quality: QUALITIES.indexOf(job.quality ?? "high"),
              url: job.url,
              zoom: job.zoom,
              antialias: job.antialias,
              shown: job.shown,
              input: job.input,
              viewport: job.viewport,
              logFetch: job.logFetch,
              socket: job.socket,
              air: job.air,
              apiVersion: job.apiVersion,
              draw: job.draw,
              realTime: job.realTime,
              storage: storage ? base64s(storage) : undefined,
              debugLog: job.debugLog,
            })})`,
          );
          // The timeout stops a script that runs on, not one awaiting what never comes.
          ({ value, exception } = await (options.timeout
            ? within(answer, options.timeout + GRACE, UNANSWERED)
            : answer));
        } catch (e) {
          // A job stopped at the timeout makes the protocol answer with an
          // error ("Internal error"), not a result; so does one whose page
          // crashed or that went unanswered, and the next gets a fresh
          // document. Any other error is the browser's or the protocol's,
          // and stops the run.
          const message = e instanceof Error ? e.message : String(e);
          if (message === CRASHED) {
            exception = CRASHED;
            stale = true;
          } else if (message === UNANSWERED) {
            // A script that loops forever in a later task, as a frame's AVM1
            // code without Flash's script timeout can, holds the page past
            // the evaluation's timeout: stopping it lets the page navigate.
            await send("Runtime.terminateExecution");
            exception = "timed out";
            stale = true;
          } else if (!options.timeout || performance.now() - begun < options.timeout) {
            throw e;
          } else {
            exception = "timed out";
          }
        }

        const images = new Map<number, Uint8Array>();
        for (const [frame, dataUrl] of Object.entries(value?.images ?? {})) {
          images.set(Number(frame), new Uint8Array(Buffer.from(dataUrl.split(",")[1], "base64")));
        }

        const error =
          value?.error ?? (exception?.includes("timed out") ? "timeout" : exception) ?? null;
        const result = {
          images,
          trace: value?.trace ?? [],
          gl: value?.gl ?? "unknown",
          drawer: value?.drawer ? drawerResult(value.drawer) : null,
          error,
          storage: value?.storage ? bytesOf(value.storage) : storage ? {} : null,
        };
        results.push(result);
        options.onResult?.(index, result);
      }

      return results;
    },
    options.gpu ?? false,
    // V8's collector at hand, for a SWF's System.gc (page.ts, collect).
    { ...options, args: ["--js-flags=--expose-gc", ...(options.args ?? [])] },
  );
}

function base64s(files: Record<string, Uint8Array>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files).map(([key, bytes]) => [key, Buffer.from(bytes).toString("base64")]),
  );
}

function bytesOf(files: Record<string, string>): Record<string, Uint8Array> {
  return Object.fromEntries(
    Object.entries(files).map(([key, text]) => [key, new Uint8Array(Buffer.from(text, "base64"))]),
  );
}

/**
 * What timing a SWF in the player gave: each frame's tick, draw (the walk
 * of the display list, planning and GL calls) and GL's finish, in ms, the
 * first frame's load and draw, and which GL renderer drew.
 */
export interface BenchResult {
  counts: Record<string, number>;
  /** Each frame's draw calls, state changes, uploads and readbacks (page.ts, meter). */
  meters: Record<string, number>[];
  /** Each frame's renderer census, with `census` (page.ts, installCensus; census.ts). */
  census: Record<string, number>[];
  /** Bytes allocated in the frames' tick and render, sampled, with `allocs`. */
  allocated: number;
  heap: [number, number];
  /**
   * What the page held after the frames and a full collection, the renderer still alive: the JS
   * heap, and the backing stores of its array buffers (typed arrays' data), in bytes.
   */
  retained: { heap: number; buffers: number };
  tick: number[];
  draw: number[];
  gl: number[];
  /** The draw's part spent tessellating fills. */
  tessellation: number[];
  idle: number[];
  first: number;
  renderer: string;
  error: string | null;
  /** The CPU copies of geometries the view held after the frames (census.ts, GeometryTally). */
  geometry?: GeometryTally;
  morphs?: {
    requests: number[];
    misses: number[];
    cached: number;
    pathNumbers: number;
  };
}

/** WEBGL_multi_draw hidden from the page, which then draws as where there is none, as in Firefox. */
const HIDE_MULTI_DRAW = `{
  const getExtension = WebGL2RenderingContext.prototype.getExtension;
  WebGL2RenderingContext.prototype.getExtension = function (name) {
    return name === "WEBGL_multi_draw" ? null : getExtension.call(this, name);
  };
}`;

/** How benchPlayer plays: see page.ts's benchSwf, and bench.ts's options of the same names. */
export interface BenchOptions {
  drawer?: "cpu" | "auto";
  /** Threads the drawer draws its large draws on besides the page's. */
  threads?: number;
  /** Let Chrome use the machine's GPU; software GL otherwise. */
  gpu?: boolean;
  /** Renders after each frame with no tick between. */
  idleRenders?: number;
  /** Sprites to add and take off, -1 for none, every `toggleEvery` frames. */
  toggle?: number;
  toggleEvery?: number;
  /** Drawn multisampled. */
  antialias?: boolean;
  /** Sample the heap, keeping the profile at `profilePath` if given. */
  allocs?: boolean;
  profilePath?: string;
  /** Milliseconds to wait after each frame. */
  pace?: number;
  /** Sample the frames after the warm-up in Chrome's profiler, written here. */
  cpuProfilePath?: string;
  /** Wait for the GPU every so many frames. */
  finishEvery?: number;
  /** The mouse held still over the stage's middle. */
  hover?: boolean;
  /** A heap snapshot of what the frames left, written here. */
  snapshotPath?: string;
  /** The page's clock moves a frame's time a tick and no more. */
  clock?: boolean;
  /** Each frame's GL calls counted (meters). */
  metered?: boolean;
  /** Count morph cache activity; with metered, count fill and line kernel calls too. */
  morphMetrics?: boolean;
  /** Each frame's renderer census taken (census). */
  census?: boolean;
  /** Alternate built modules for comparisons while keeping the same harness. */
  mounts?: [string, string][];
  /**
   * False hides WEBGL_multi_draw from the page, so that the renderer draws
   * as it does where there is none, as in Firefox.
   */
  multiDraw?: boolean;
}

/** A node of a sampled heap profile: what was allocated under a call, and the calls under it. */
interface SampledNode {
  callFrame: { functionName: string };
  selfSize: number;
  children: SampledNode[];
}

/**
 * What a bench's frames allocated: the samples under the frame loop's
 * tick and render, not the player's start, which compiles.
 */
function framesAllocated(head: SampledNode): number {
  const frameCalls = new Set(["tick", "render"]);
  const sum = (node: SampledNode, inBench: boolean, inFrame: boolean): number => {
    const name = node.callFrame.functionName;
    const bench = inBench || name === "benchSwf";
    const frame = inFrame || (bench && frameCalls.has(name));
    let bytes = frame ? node.selfSize : 0;
    for (const child of node.children) {
      bytes += sum(child, bench, frame);
    }

    return bytes;
  };

  return sum(head, false, false);
}

/**
 * Play `swf` for `frames` frames in the player, timing each; see page.ts's
 * benchSwf. `gpu` lets Chrome use one. With `allocs`, `profilePath` keeps
 * the sampled heap profile, as a .heapprofile DevTools opens. `pace` waits
 * that many milliseconds after each frame. With `clock`, the page's clock
 * moves only a frame's time a tick, for counts that must not depend on how
 * fast the machine draws (draw-counts.ts).
 */
export function benchPlayer(
  swf: Uint8Array,
  frames: number,
  options: BenchOptions = {},
): Promise<BenchResult> {
  const {
    gpu = false,
    idleRenders = 0,
    toggle = -1,
    antialias = false,
    toggleEvery = 1,
    allocs = false,
    profilePath,
    pace = 0,
    cpuProfilePath,
    finishEvery = 1,
    hover = false,
    snapshotPath,
    clock = false,
    metered = false,
    morphMetrics = false,
    census = false,
    mounts,
    multiDraw = true,
  } = options;
  return withPage(
    "benchSwf",
    async (evaluate, send, _fresh, listen) => {
      if (!multiDraw) {
        await evaluate(HIDE_MULTI_DRAW);
      }

      if (morphMetrics && metered) {
        await evaluate(`globalThis.benchNativeCalls = { layer: 0, lineBuild: 0 };
          WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
            construct(target, args) {
              const instance = Reflect.construct(target, args);
              const exports = { ...instance.exports };
              for (const name of ['layer', 'lineBuild']) {
                const original = exports[name];
                if (typeof original === 'function') {
                  exports[name] = (...args) => { benchNativeCalls[name]++; return original(...args); };
                }
              }
              return new Proxy(instance, { get(target, name) { return name === 'exports' ? exports : Reflect.get(target, name, target); } });
            }
          });`);
      }

      if (cpuProfilePath) {
        await send("Profiler.enable");
        await send("Profiler.setSamplingInterval", { interval: 100 });
        listen("Profiler.consoleProfileFinished", (params) =>
          writeFileSync(cpuProfilePath, JSON.stringify(params.profile)),
        );
      }

      if (allocs) {
        await send("HeapProfiler.enable");
        await send("HeapProfiler.startSampling", {
          samplingInterval: 4096,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
      }

      const answer = evaluate<BenchResult>(
        `benchSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${frames}, ${idleRenders}, ${toggle}, ${antialias}, ${toggleEvery}, ${pace}, ${!!cpuProfilePath}, ${finishEvery}, ${hover}, true, ${clock}, ${metered}, ${morphMetrics}, ${census})`,
      );
      // The page waits, renderer alive, once its frames are done, for what they left to be measured.
      let retained = { heap: 0, buffers: 0 };
      let settled = false;
      void answer.finally(() => {
        settled = true;
      });
      while (!settled) {
        const held = await evaluate<boolean>("globalThis.benchHeld === true");
        if (held.value) {
          // Twice: what the first collection's finalizers let go goes in the second.
          await send("HeapProfiler.collectGarbage");
          await send("HeapProfiler.collectGarbage");
          const usage = await send<{ usedSize: number; backingStorageSize?: number }>(
            "Runtime.getHeapUsage",
          );
          retained = { heap: usage.usedSize, buffers: usage.backingStorageSize ?? 0 };
          if (snapshotPath) {
            // Chunk by chunk: a crowded scene's snapshot is longer than a string may be.
            writeFileSync(snapshotPath, "");
            listen("HeapProfiler.addHeapSnapshotChunk", (params) =>
              appendFileSync(snapshotPath, String(params.chunk)),
            );
            await send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
          }

          await evaluate("globalThis.benchRelease()");
          break;
        }

        await sleep(50);
      }

      const { value, exception } = await answer;
      if (value) {
        value.retained = retained;
      }

      if (value && allocs) {
        const { profile } = await send<{ profile: { head: SampledNode } }>(
          "HeapProfiler.stopSampling",
        );
        value.allocated = framesAllocated(profile.head);
        if (profilePath) {
          writeFileSync(profilePath, JSON.stringify(profile));
        }
      }

      return (
        value ?? {
          counts: {},
          meters: [],
          census: [],
          allocated: 0,
          heap: [0, 0],
          retained: { heap: 0, buffers: 0 },
          tick: [],
          draw: [],
          gl: [],
          tessellation: [],
          idle: [],
          first: 0,
          renderer: "",
          error: exception ?? "no result",
        }
      );
    },
    gpu,
    { mounts, drawer: options.drawer, threads: options.threads },
  );
}

/** What page.ts's playSwf measured: see there. */
export interface PlayResult {
  steps: {
    at: number;
    begun: number;
    frames: number;
    played: number;
    advance: number;
    draw: number;
    gl: number;
    work: Record<string, number>;
  }[];
  first: number;
  renderer: number;
  frameRate: number;
  frameCount: number;
  samples: number;
  startup: Record<string, number>;
  links: { step: number; ms: number }[];
  gpu: string;
  parallel: boolean;
  census: Record<string, number>[];
  displayBytes: number;
  drawerCounts?: Record<string, number>;
  error: string | null;
}

/**
 * Play `swf` in real time for `frames` of its frames (0: all) in Chrome, as
 * the web element does, at `resolution` canvas pixels a stage pixel (page.ts's
 * playSwf). Its sound plays with no gesture asked for, as after a user's click.
 */
export function playPlayer(
  swf: Uint8Array,
  frames: number,
  options: {
    gpu?: boolean;
    resolution?: number;
    mounts?: [string, string][];
    /** Sample the whole play in Chrome's profiler, written here. */
    cpuProfilePath?: string;
    /** Each frame drawn's renderer census taken (page.ts, installCensus). */
    census?: boolean;
    /** False hides WEBGL_multi_draw, as BenchOptions.multiDraw. */
    multiDraw?: boolean;
    drawer?: "cpu" | "auto";
    threads?: number;
    /** The renderer's bitmapResolution (RenderViewOptions'). */
    bitmapResolution?: "stage" | "display";
    /** No wait for the GPU after each frame drawn. */
    pipelined?: boolean;
  } = {},
): Promise<PlayResult> {
  const {
    gpu = false,
    resolution = 1,
    mounts,
    cpuProfilePath,
    census = false,
    multiDraw = true,
    bitmapResolution = "stage",
    pipelined = false,
  } = options;
  return withPage(
    "playSwf",
    async (evaluate, send, _fresh, listen) => {
      if (!multiDraw) {
        await evaluate(HIDE_MULTI_DRAW);
      }

      let written: Promise<void> | null = null;
      if (cpuProfilePath) {
        await send("Profiler.enable");
        await send("Profiler.setSamplingInterval", { interval: 250 });
        written = new Promise((done) =>
          listen("Profiler.consoleProfileFinished", (params) => {
            writeFileSync(cpuProfilePath, JSON.stringify(params.profile));
            done();
          }),
        );
      }

      const { value, exception } = await evaluate<PlayResult>(
        `playSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${frames}, ${resolution}, ${!!cpuProfilePath}, ${census}, "${bitmapResolution}", ${pipelined})`,
      );
      if (value && !value.error && written) {
        await written;
      }

      return (
        value ?? {
          steps: [],
          first: 0,
          renderer: 0,
          frameRate: 0,
          frameCount: 0,
          samples: 0,
          startup: {},
          links: [],
          gpu: "",
          parallel: false,
          census: [],
          displayBytes: 0,
          error: exception ?? "no result",
        }
      );
    },
    gpu,
    {
      mounts,
      drawer: options.drawer,
      threads: options.threads,
      args: ["--autoplay-policy=no-user-gesture-required"],
    },
  );
}

/** What page.ts's moduleCacheSwf found of the IndexedDB module cache. */
export interface CacheCheck {
  loads: { trace: string[]; compiled: number; error: string | null }[];
  kept: string[];
  oversized: boolean;
  reopened: boolean;
  deleted: boolean;
  afterVersionChange: boolean;
  retried: boolean;
}

/** Check the IndexedDB module cache in Chrome with `swf` (see page.ts's moduleCacheSwf). */
export function checkModuleCache(swf: Uint8Array): Promise<CacheCheck> {
  return withPage("moduleCacheSwf", async (evaluate) => {
    const { value, exception } = await evaluate<CacheCheck>(
      `moduleCacheSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))})`,
    );
    if (!value) {
      throw new Error(exception ?? "no answer");
    }

    return value;
  });
}

/** What page.ts's precompiledSwf found: see there. */
export interface PrecompiledRun {
  trace: string[];
  compiled: number;
  evalRefused: boolean;
  image: string | null;
  error: string | null;
}

/**
 * Play `swf` in Chrome from the modules the swf2es command wrote into
 * `dir`, imported or evaluated, on a page with Content-Security-Policy
 * `csp` if given (see page.ts's precompiledSwf).
 */
export function playPrecompiled(
  swf: Uint8Array,
  dir: string,
  importModules: boolean,
  frames: number,
  csp?: string,
): Promise<PrecompiledRun> {
  const run = (evaluate: <R>(expression: string) => Promise<Evaluated<R>>) =>
    evaluate<PrecompiledRun>(
      `precompiledSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, "/aot/manifest.json", ${importModules}, ${frames})`,
    );
  return withPage(
    "precompiledSwf",
    async (evaluate) => {
      const { value, exception } = await run(evaluate);
      if (!value) {
        throw new Error(exception ?? "no answer");
      }

      return value;
    },
    false,
    { mounts: [["/aot/", dir]], csp },
  );
}

/**
 * Play the AVM1 SWF `main` of `dir` in Chrome, `dir` served at /aot1/, from
 * the modules the swf2es command wrote into each of `modules`' folders of
 * `dir`, imported or evaluated, or compiled as it runs with none, on a
 * page with Content-Security-Policy `csp` if given (see page.ts's
 * precompiledAvm1Swf).
 */
export function playAvm1Precompiled(
  dir: string,
  main: string,
  modules: string[],
  importModules: boolean,
  frames: number,
  csp?: string,
): Promise<PrecompiledRun> {
  const manifests = modules.map((m) => `/aot1/${m}/manifest.json`);
  return withPage(
    "precompiledAvm1Swf",
    async (evaluate) => {
      const { value, exception } = await evaluate<PrecompiledRun>(
        `precompiledAvm1Swf(${JSON.stringify(`/aot1/${main}`)}, ${JSON.stringify(manifests)}, ${importModules}, ${frames})`,
      );
      if (!value) {
        throw new Error(exception ?? "no answer");
      }

      return value;
    },
    false,
    { mounts: [["/aot1/", dir]], csp },
  );
}

/** What a renderer's context holds, as gl-objects.ts counts it on the page. */
export interface GlObjects {
  textures: number;
  framebuffers: number;
  /** The bytes of the textures not deleted. */
  bytes: number;
  /** Deleted textures a framebuffer keeps, and their bytes. */
  held: number;
  heldBytes: number;
}

/** A page for leak.ts: a SWF opened and played in steps, a job run whole, and the heap measured between. */
export interface SteppedPage {
  /**
   * Start a SWF at `url` on the page, letting go of any opened before;
   * what stopped it, if anything. `cached` gives its player the page's
   * IndexedDB module cache, which every such player shares. `shows`
   * gives it a renderer that draws each frame at twice the stage and shows
   * bitmaps at that resolution or the stage's (RenderViewOptions'
   * `bitmapResolution`).
   */
  open(
    swf: Uint8Array,
    url: string,
    cached?: boolean,
    shows?: "stage" | "display",
  ): Promise<string | null>;
  /**
   * Play the opened SWF until it has traced `lines` lines or played `frames` frames; `display`,
   * the texture its bitmaps hold at display resolution then, and `objects`, what its renderer's
   * context holds.
   */
  step(
    lines: number,
    frames: number,
  ): Promise<{
    lines: number;
    codegen: number;
    live: number;
    display: number;
    objects: GlObjects | null;
    error: string | null;
  }>;
  /** Play a SWF for a frame, as runPlayer does a job; what stopped it, if anything. */
  run(swf: Uint8Array, url: string): Promise<string | null>;
  /** What the opened SWF has traced, a line each. */
  trace(): Promise<string[]>;
  /** Let go of the SWF opened. */
  close(): Promise<void>;
  /** The JS heap in use after a full collection, in bytes. */
  heap(): Promise<number>;
  /** How many WebAssembly memories the page holds, after a full collection. */
  memories(): Promise<number>;
  /** A heap snapshot written to `path`, for DevTools' Memory panel to open. */
  snapshot(path: string): Promise<void>;
}

export function withSteppedPage<T>(
  run: (page: SteppedPage) => Promise<T>,
  options: RunOptions = {},
): Promise<T> {
  return withPage(
    "stepSwf",
    async (evaluate, send, _fresh, listen) => {
      const answer = async <R>(expression: string): Promise<R> => {
        const { value, exception } = await evaluate<R>(expression);
        if (exception !== null || value === undefined) {
          throw new Error(exception ?? "no answer");
        }

        return value;
      };
      const base64 = (swf: Uint8Array) => JSON.stringify(Buffer.from(swf).toString("base64"));
      return run({
        open: (swf, url, cached = false, shows) =>
          answer(
            `openSwf(${base64(swf)}, ${JSON.stringify(url)}, ${cached}, ${JSON.stringify(shows ?? null)})`,
          ),
        step: (lines, frames) => answer(`stepSwf(${lines}, ${frames})`),
        trace: () => answer("traceSwf()"),
        close: async () => {
          await answer("closeSwf()");
        },
        run: async (swf, url) =>
          (
            await answer<{ error: string | null }>(
              `runSwf(${base64(swf)}, ${JSON.stringify({ frames: 1, url })})`,
            )
          ).error,
        heap: async () => {
          // Twice: what the first collection's finalizers let go goes in the second.
          await send("HeapProfiler.collectGarbage");
          await send("HeapProfiler.collectGarbage");
          return (await send<{ usedSize: number }>("Runtime.getHeapUsage")).usedSize;
        },
        memories: async () => {
          await send("HeapProfiler.collectGarbage");
          await send("HeapProfiler.collectGarbage");
          const prototype = await send<{ result: { objectId: string } }>("Runtime.evaluate", {
            expression: "WebAssembly.Memory.prototype",
          });
          const { objects } = await send<{ objects: { objectId: string } }>(
            "Runtime.queryObjects",
            { prototypeObjectId: prototype.result.objectId },
          );
          const { result } = await send<{ result: { value: number } }>("Runtime.callFunctionOn", {
            objectId: objects.objectId,
            functionDeclaration: "function () { return this.length; }",
            returnByValue: true,
          });
          await send("Runtime.releaseObject", { objectId: objects.objectId });
          await send("Runtime.releaseObject", { objectId: prototype.result.objectId });
          return result.value;
        },
        snapshot: async (path) => {
          const chunks: string[] = [];
          listen("HeapProfiler.addHeapSnapshotChunk", (params) =>
            chunks.push(String(params.chunk)),
          );
          await send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
          writeFileSync(path, chunks.join(""));
        },
      });
    },
    options.gpu,
    options,
  );
}

/** Play a SWF with no scripts in the page's resizeSwf, a frame for each [width, height, resolution]; what threw, if anything. */
export function playResized(
  swf: Uint8Array,
  sizes: [number, number, number][],
): Promise<string | null> {
  return withPage("resizeSwf", async (evaluate) => {
    const { value, exception } = await evaluate<string | null>(
      `resizeSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${JSON.stringify(sizes)})`,
    );
    return exception ?? value ?? null;
  });
}

/** Play a SWF with no AS3 in the page's redrawSwf for `frames` frames; the geometries its view keeps. */
export function playRedrawn(swf: Uint8Array, frames: number): Promise<number> {
  return withPage("redrawSwf", async (evaluate) => {
    const { value, exception } = await evaluate<number>(
      `redrawSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${frames})`,
    );
    if (exception !== null || value === undefined) {
      throw new Error(exception ?? "redrawSwf gave nothing");
    }

    return value;
  });
}

/** Play a SWF with no scripts in the page's contextLossPlanSwf, in two renderers, one losing its context as `plan` says. */
export function playLosingContextPlan(swf: Uint8Array, plan: string): Promise<string | null> {
  return withPage("contextLossPlanSwf", async (evaluate) => {
    const { value, exception } = await evaluate<string | null>(
      `contextLossPlanSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${JSON.stringify(plan)})`,
    );
    return exception ?? value ?? null;
  });
}

/** Play a SWF with no scripts in the page's contextLostAtStartSwf, one renderer made on a lost context. */
export function playLostAtStart(swf: Uint8Array, frames: number): Promise<string | null> {
  return withPage("contextLostAtStartSwf", async (evaluate) => {
    const { value, exception } = await evaluate<string | null>(
      `contextLostAtStartSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${frames})`,
    );
    return exception ?? value ?? null;
  });
}

/** Play a SWF with no scripts in the page's shaderFaultSwf, a filter pass failing on a live context. */
export function playShaderFault(swf: Uint8Array): Promise<string | null> {
  return withPage("shaderFaultSwf", async (evaluate) => {
    const { value, exception } = await evaluate<string | null>(
      `shaderFaultSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))})`,
    );
    return exception ?? value ?? null;
  });
}

/** Play a SWF with no scripts in the page's contextLossSwf: what differs after a lost context, or threw. */
export function playLosingContext(
  swf: Uint8Array,
  frames: number,
  turned = false,
): Promise<string | null> {
  return withPage("contextLossSwf", async (evaluate) => {
    const { value, exception } = await evaluate<string | null>(
      `contextLossSwf(${JSON.stringify(Buffer.from(swf).toString("base64"))}, ${frames}, ${turned})`,
    );
    return exception ?? value ?? null;
  });
}
