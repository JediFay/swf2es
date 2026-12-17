import type { FrameStats, Swf2esPlayerElement } from "@swf2es/web";

// The web test's page (run.ts writes its HTML): <swf2es-player>s and Flash
// tags for replaceFlash, the page's functions the SWF calls, and what
// run.ts asks of them. What the players hold is counted where they reach
// the browser: codegen.wasm's fetches and compiles, the WebSockets a
// socket relay opens, the AudioContexts, and the codegen instances.

interface Counts {
  codegenFetches: number;
  codegenCompiles: number;
  libraryFetches: number;
  /** Relay WebSockets, AudioContexts and codegen instances not yet let go of. */
  openSockets: number;
  socketsMade: number;
  openAudio: number;
  audioMade: number;
}

const counts: Counts = {
  codegenFetches: 0,
  codegenCompiles: 0,
  libraryFetches: 0,
  openSockets: 0,
  socketsMade: 0,
  openAudio: 0,
  audioMade: 0,
};

const pageFetch = fetch.bind(globalThis);
globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("codegen.wasm")) {
    counts.codegenFetches++;
  }

  if (url.endsWith(".abc")) {
    counts.libraryFetches++;
  }

  return pageFetch(input, init);
};

const compileStreaming = WebAssembly.compileStreaming.bind(WebAssembly);
WebAssembly.compileStreaming = (source) => {
  counts.codegenCompiles++;
  return compileStreaming(source);
};

/** Each codegen instance's memory, held weakly: what is still alive after a collection was not let go. */
const memories: WeakRef<WebAssembly.Memory>[] = [];
const instantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = (async (module: WebAssembly.Module, imports?: WebAssembly.Imports) => {
  const instance = await instantiate(module, imports);
  const memory = instance.exports.memory;
  if (memory instanceof WebAssembly.Memory) {
    memories.push(new WeakRef(memory));
  }

  return instance;
}) as typeof WebAssembly.instantiate;

/**
 * The relay's WebSocket: it never connects, there being no relay, and it
 * lets go of its listeners as it closes, as a closed socket does.
 */
class RelaySocket extends EventTarget {
  binaryType = "blob";
  readyState = 0;
  private listening: [string, EventListenerOrEventListenerObject | null][] = [];

  readonly url: string;

  constructor(url: string) {
    super();
    this.url = url;
    counts.openSockets++;
    counts.socketsMade++;
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    this.listening.push([type, listener]);
    super.addEventListener(type, listener);
  }

  send(): void {}

  close(): void {
    if (this.readyState === 3) {
      return;
    }

    this.readyState = 3;
    counts.openSockets--;
    for (const [type, listener] of this.listening.splice(0)) {
      super.removeEventListener(type, listener);
    }
  }
}
(globalThis as { WebSocket: unknown }).WebSocket = RelaySocket;

/** The AudioContext made last, whose state tells whether the browser holds its sound. */
let lastAudio: AudioContext | null = null;
const PageAudio = globalThis.AudioContext;
globalThis.AudioContext = class extends PageAudio {
  private open = true;

  constructor(options?: AudioContextOptions) {
    super(options);
    counts.openAudio++;
    counts.audioMade++;
    lastAudio = this;
  }

  close(): Promise<void> {
    if (this.open) {
      this.open = false;
      counts.openAudio--;
    }

    return super.close();
  }
};

/** Each sound's start, as the state of its context then: a stream held starts once it runs. */
const sourceStarts: AudioContextState[] = [];
const sourceStart = AudioBufferSourceNode.prototype.start;
AudioBufferSourceNode.prototype.start = function (
  this: AudioBufferSourceNode,
  ...args: Parameters<AudioBufferSourceNode["start"]>
) {
  sourceStarts.push(this.context.state);
  return sourceStart.apply(this, args);
};

/** The Web Workers flash.system.Worker's host made, and those not yet terminated. */
const webWorkers = { made: 0, live: 0 };
const PageWorker = globalThis.Worker;
globalThis.Worker = class extends PageWorker {
  private live = true;

  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    webWorkers.made++;
    webWorkers.live++;
  }

  terminate(): void {
    if (this.live) {
      this.live = false;
      webWorkers.live--;
    }

    super.terminate();
  }
};

/** What the SWFs asked of the page: pageHello's arguments, and each report. */
const calls: {
  hello: unknown[][];
  reports: unknown[];
  captured: unknown[];
  avm1: unknown[][];
  loaded: unknown[][];
} = {
  hello: [],
  reports: [],
  captured: [],
  avm1: [],
  loaded: [],
};
const page = globalThis as unknown as Record<string, unknown>;
page.pageHello = (...args: unknown[]) => {
  calls.hello.push(args);
  return { got: args };
};
page.avm1Hello = (...args: unknown[]) => {
  calls.avm1.push(args);
  return { got: args };
};
page.loadedCall = (...args: unknown[]) => {
  calls.loaded.push(args);
  return `page saw ${args[0]}`;
};
page.pageCapture = (value: unknown) => {
  calls.captured.push(value);
};
page.report = (value: unknown) => {
  calls.reports.push(value);
};

// After the fakes: the element is defined, and the page's players start,
// as the package loads. The functions run.ts calls are there before it: a
// cold start of its many modules on a loaded machine is waited for by the
// checks, and a load that fails is their error, not a page that never ran.
const loading = import("@swf2es/web").then((web) => {
  web.configure({
    // The packages' own builtin and playerglobal, unless SWF2ES_PLAYERGLOBAL=adobe (chrome.ts).
    libraries: {
      playerglobal: new URLSearchParams(location.search).has("adobe")
        ? "/libraries/playerglobal-adobe.abc"
        : undefined,
    },
    socketProxy: [{ host: "example.test", port: 1234, proxyUrl: "ws://relay.invalid/" }],
  });
  return { web, replaced: web.replaceFlash() };
});
loading.catch(() => {});

type Player = Swf2esPlayerElement;
const players = () => [...document.querySelectorAll<Player>("swf2es-player")];

/**
 * A new element, made once the package has defined it. One made before is a plain element
 * until then, whose `ready` is undefined: an await of it waits for nothing, and a check that
 * starts then finds no SWF playing yet, its press heard by nothing.
 */
async function newPlayer(): Promise<Player> {
  await loading;
  return document.createElement("swf2es-player") as Player;
}

const frames = (n: number) =>
  new Promise<void>((done) => {
    const step = (left: number) =>
      left === 0 ? done() : requestAnimationFrame(() => step(left - 1));
    step(n);
  });

/** Each player once all have played or failed, with what the test checks of it. */
/** Once the package has loaded: null, else why not, its error's text. */
async function loaded(): Promise<string | null> {
  try {
    // Generous for a cold start on a loaded machine, but never for ever.
    await Promise.race([
      loading,
      new Promise((_, fail) =>
        setTimeout(() => fail(new Error("@swf2es/web did not load within 180 s")), 180_000),
      ),
    ]);
    return null;
  } catch (e) {
    return String(e);
  }
}

async function booted() {
  const failure = await loaded();
  if (failure !== null) {
    throw new Error(failure);
  }

  const outcomes = await Promise.all(
    players().map((p) =>
      p.ready.then(
        () => null,
        (e: unknown) => String(e),
      ),
    ),
  );
  await frames(3);
  return players().map((p, i) => {
    const canvas = p.shadowRoot?.querySelector("canvas");
    const box = p.getBoundingClientRect();
    return {
      id: p.id,
      error: outcomes[i],
      attributes: Object.fromEntries([...p.attributes].map((a) => [a.name, a.value])),
      rect: [box.left, box.top, box.width, box.height],
      canvas: canvas ? [canvas.width, canvas.height] : null,
      canvasCss: canvas ? [canvas.style.width, canvas.style.height] : null,
    };
  });
}

function element(id: string): Player & Record<string, (...args: unknown[]) => unknown> {
  return document.getElementById(id) as Player & Record<string, (...args: unknown[]) => unknown>;
}

/** The page's view of replaceFlash: what is left of the Flash tags, and what it made. */
async function replacement() {
  const { replaced } = await loading;
  return {
    replaced: replaced.map((p) => p.id),
    objects: document.querySelectorAll("object, embed").length,
    fallback: document.body.textContent?.includes("Get Flash Player") ?? false,
    players: players().length,
  };
}

/** ExternalInterface both ways, on the scripted SWF and the one the page forbids it. */
function externalInterface() {
  const movie = element("movie");
  const locked = element("locked");
  let failed = "";
  try {
    movie.fail();
  } catch (e) {
    failed = String(e);
  }

  return {
    // Dates as their JSON, which DevTools' values have no form for.
    calls: JSON.parse(JSON.stringify(calls)),
    echo: movie.echo([1, { a: "b" }, "x<y"]),
    add: movie.add(2, 3),
    failed,
    lockedCallbacks: ["echo", "add", "fail"].filter((name) => name in locked),
    // The SWF's callbacks of these names are refused: the element's own stay.
    shadowed: ["destroy", "getAttribute", "dispatchEvent", "then"].filter((name) =>
      Object.hasOwn(movie, name),
    ),
    attribute: movie.getAttribute("id"),
    // An object key written into JavaScript as code: never run.
    pwned: "swf2esPwned" in globalThis,
  };
}

/**
 * The scripted SWF's frames while the page gets no animation frames, as a
 * minimized or covered window gets none: those it played in a second, and
 * at what rate. The frames asked for meanwhile are given back after, so the
 * player draws again.
 */
async function playsUnframed() {
  const player = element("movie").player as unknown as {
    scripting: { frames: number };
    frameRate: number;
  };
  const frame = requestAnimationFrame;
  const asked: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = (callback) => {
    asked.push(callback);
    return 1;
  };
  try {
    // Past the last frame asked for before, and the time it takes to tell they stopped.
    await new Promise((done) => setTimeout(done, 600));
    const before = player.scripting.frames;
    await new Promise((done) => setTimeout(done, 1000));
    return { played: player.scripting.frames - before, rate: player.frameRate };
  } finally {
    globalThis.requestAnimationFrame = frame;
    for (const callback of asked.splice(0)) {
      requestAnimationFrame(callback);
    }
  }
}

/** Whether `movie`'s loop has a frame hook, by the element's test-only key. */
const hooked = (movie: Player) =>
  (movie as unknown as Record<symbol, boolean>)[Symbol.for("swf2es.frameHook")];

/**
 * The scripted SWF's frame listener: what it heard over a second, each call
 * copied, and whether every call gave the same object; then, unset, the
 * calls it heard after; and whether its loop had a hook with no listener
 * and with one.
 */
async function frameStats() {
  const movie = element("movie");
  const heard: FrameStats[] = [];
  let last: FrameStats | null = null;
  let same = true;
  movie.frameListener = (stats) => {
    same &&= last === null || last === stats;
    last = stats;
    heard.push({ ...stats });
  };
  await new Promise((done) => setTimeout(done, 1000));
  movie.frameListener = null;
  const told = heard.length;
  await frames(5);
  const after = heard.length - told;

  const off = hooked(movie);
  movie.frameListener = () => {};
  const on = hooked(movie);
  movie.frameListener = null;

  return {
    heard: heard.slice(0, told),
    same,
    after,
    rate: (movie.player as unknown as { frameRate: number }).frameRate,
    off,
    on,
    memory: movie.wasmMemory,
  };
}

/**
 * The scripted SWF's frame listener and its performance meter, one set and
 * unset with the other on, both ways round: for each step, the calls the
 * listener heard in it and the meter's fps after it, and whether the loop
 * had a hook after it.
 */
async function meterWithListener() {
  // A player of its own: the scripted SWF's is destroyed by the time this runs.
  const movie = await newPlayer();
  movie.setAttribute("src", "/web-test/embed.swf");
  movie.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10";
  document.body.append(movie);
  await movie.ready;
  let heard = 0;
  const listener = () => {
    heard++;
  };
  const fps = () => movie.shadowRoot?.querySelector("[data-figure=fps]")?.textContent ?? "";
  const steps: [string, number, string, boolean][] = [];
  const step = async (label: string) => {
    const before = heard;
    await new Promise((done) => setTimeout(done, 1300));
    steps.push([label, heard - before, fps(), hooked(movie)]);
  };
  try {
    movie.frameListener = listener;
    await step("listener");
    movie.performanceMeter = true;
    await step("both");
    movie.frameListener = null;
    await step("meter");
    movie.frameListener = listener;
    await step("both again");
    movie.performanceMeter = false;
    await step("listener again");
    movie.frameListener = null;
    await step("neither");
    return steps;
  } finally {
    movie.destroy();
    movie.remove();
  }
}

/**
 * A 120 fps SWF with the meter shown: its fps and shown figures, and what a
 * frame listener heard over the same time, the frames played, the calls a
 * second, and those calls that showed a frame they played.
 */
async function meterShown() {
  const movie = await newPlayer();
  movie.setAttribute("src", "/web-test/fast.swf");
  movie.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10";
  document.body.append(movie);
  await movie.ready;
  let played = 0;
  let calls = 0;
  let seen = 0;
  let from = 0;
  movie.frameListener = (stats) => {
    if (from === 0) {
      from = stats.time;
    }

    played += stats.frames;
    calls++;
    if (stats.shown && stats.frames > 0) {
      seen++;
    }
  };
  movie.performanceMeter = true;
  try {
    await new Promise((done) => setTimeout(done, 1600));
    const figure = (name: string) =>
      movie.shadowRoot?.querySelector(`[data-figure=${name}]`)?.textContent ?? "";
    const span = (performance.now() - from) / 1000;
    return { fps: figure("fps"), shown: figure("shown"), played, calls: calls / span, seen };
  } finally {
    movie.destroy();
    movie.remove();
  }
}

/** Destroy the scripted SWF: its callbacks leave the element, and its socket and audio close. */
async function destroyMovie() {
  const movie = element("movie");
  const player = movie.player;
  // A callback the page kept, and the element awaited: a `then` the SWF added was refused.
  const kept = movie.echo;
  const awaited = (await Promise.resolve(movie)) === movie;
  movie.destroy();
  return {
    kept: kept(1) === undefined,
    awaited,
    callbacks: ["echo", "add", "fail"].filter((name) => name in movie),
    player: movie.player === null,
    destroyed: player?.destroyed ?? false,
    counts: { ...counts },
  };
}

/**
 * A player loading through the embedder's fetch: the requests it was
 * asked, by purpose, and whether the SWF played. The fetch is taken away
 * again, so the other players keep the browser's.
 */
async function embedderFetch() {
  const { web } = await loading;
  const asked: [string, string | undefined][] = [];
  web.configure({
    fetch: async (request, signal) => {
      asked.push([new URL(request.url).pathname, request.purpose]);
      const response = await pageFetch(request.url, { signal });
      return {
        bytes: response.ok ? new Uint8Array(await response.arrayBuffer()) : null,
        status: response.status,
        headers: [],
      };
    },
  });
  const player = await newPlayer();
  document.body.append(player);
  let played = true;
  try {
    await player.load("/web-test/shapes.swf");
  } catch {
    played = false;
  } finally {
    web.configure({ fetch: undefined });
    player.remove();
  }

  return { asked, played };
}

/**
 * Open the AIR package the runner wrote and play it with two launch
 * arguments, until it exits or 20 s pass: what it traced and reported, the
 * code its exit gave, and whether a player is left. With `fresh`, what
 * AIR applications kept in IndexedDB is gone first, and its network is
 * allowed none; without, it has the network and the page's site as a
 * third argument.
 */
async function airRun(fresh = false) {
  const { web } = await loading;
  if (fresh) {
    for (const name of ["swf2es-air", "swf2es-air-items"]) {
      await new Promise((done) => {
        const deleting = indexedDB.deleteDatabase(name);
        deleting.onsuccess = deleting.onerror = deleting.onblocked = done;
      });
    }
  }

  const bytes = new Uint8Array(await (await pageFetch("/web-test/air-app.air")).arrayBuffer());
  const app = web.openAirApp(bytes);
  const traces: string[] = [];
  const errors: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => traces.push(args.join(" "));
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  const p = await newPlayer();
  if (fresh) {
    // No network: the application's own files are none of it, and still load.
    p.setAttribute("allownetworking", "none");
  }

  let exit: number | null = null;
  p.addEventListener("airexit", (e) => {
    exit = (e as CustomEvent<{ code: number }>).detail.code;
  });
  document.body.append(p);
  try {
    await p.loadAir(app, {
      arguments: ["one", "two words", ...(fresh ? [] : [location.origin])],
    });
    const start = performance.now();
    while (exit === null && errors.length === 0 && performance.now() - start < 20_000) {
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    console.log = log;
    console.error = error;
  }

  const playing = p.player !== null;
  p.destroy();
  p.remove();
  return { traces: traces.filter((t) => t.startsWith("air: ")), errors, exit, playing };
}

/**
 * Play the AIR SWF the runner served alone by its URL, as a page's
 * element plays any SWF, until it exits or 20 s pass: what it traced and
 * reported, and the code its exit gave.
 */
async function airAloneRun() {
  const traces: string[] = [];
  const errors: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => traces.push(args.join(" "));
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  const p = await newPlayer();
  let exit: number | null = null;
  p.addEventListener("airexit", (e) => {
    exit = (e as CustomEvent<{ code: number }>).detail.code;
  });
  document.body.append(p);
  try {
    await p.load("/web-test/air-alone.swf");
    const start = performance.now();
    while (exit === null && errors.length === 0 && performance.now() - start < 20_000) {
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    console.log = log;
    console.error = error;
    p.destroy();
    p.remove();
  }

  return { traces: traces.filter((t) => t.startsWith("alone: ")), errors, exit };
}

/**
 * Auto-promoted AIR bytes loads: two without base (memory-only storage and
 * default identity), one with autoAirWebSockets opted in, and air-alone.swf
 * loaded as bytes with an explicit base.
 */
async function autoAirDefaultsRun() {
  const { web } = await loading;
  const autoBytes = new Uint8Array(
    await (await pageFetch("/web-test/auto-air-test.swf")).arrayBuffer(),
  );
  const runAuto = async (allowWs: boolean) => {
    const beforeWs = web.configuration().autoAirWebSockets;
    web.configure({ autoAirWebSockets: allowWs });
    const traces: string[] = [];
    const errors: string[] = [];
    const { log, error } = console;
    console.log = (...args: unknown[]) => traces.push(args.join(" "));
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    const beforeSockets = counts.socketsMade;
    const p = await newPlayer();
    document.body.append(p);
    try {
      await p.load(autoBytes);
      await frames(3);
    } finally {
      console.log = log;
      console.error = error;
      p.destroy();
      p.remove();
      web.configure({ autoAirWebSockets: beforeWs });
    }

    return {
      traces: traces.filter((t) => t.startsWith("autoair: ")),
      errors,
      sockets: counts.socketsMade - beforeSockets,
    };
  };

  const first = await runAuto(false);
  const second = await runAuto(false);
  const withWs = await runAuto(true);

  const aloneBytes = new Uint8Array(
    await (await pageFetch("/web-test/air-alone.swf")).arrayBuffer(),
  );
  const traces: string[] = [];
  const errors: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => traces.push(args.join(" "));
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  let exit: number | null = null;
  const p = await newPlayer();
  p.setAttribute("base", "/web-test/air-alone.swf");
  p.addEventListener("airexit", (e) => {
    exit = (e as CustomEvent<{ code: number }>).detail.code;
  });
  document.body.append(p);
  try {
    await p.load(aloneBytes);
    const start = performance.now();
    while (exit === null && errors.length === 0 && performance.now() - start < 20_000) {
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    console.log = log;
    console.error = error;
    p.destroy();
    p.remove();
  }

  return {
    first,
    second,
    withWs,
    withBase: { traces: traces.filter((t) => t.startsWith("alone: ")), errors, exit },
  };
}

let autoAirFsPlayer: Player | null = null;
let autoAirFsTraces: string[] = [];
let autoAirFsRestoreLog: typeof console.log | null = null;

async function autoAirFullscreenStart() {
  autoAirFsTraces = [];
  autoAirFsRestoreLog = console.log;
  console.log = (...args: unknown[]) => autoAirFsTraces.push(args.join(" "));
  const p = await newPlayer();
  p.setAttribute("allowfullscreen", "false");
  p.style.cssText = "position: fixed; left: 0; top: 0; z-index: 1000";
  document.body.append(p);
  autoAirFsPlayer = p;
  await p.load("/web-test/auto-air-test.swf");
  await frames(2);
  const box = p.getBoundingClientRect();
  return [box.x, box.y];
}

function autoAirFullscreenEnd() {
  return {
    traces: autoAirFsTraces.filter((t) => t.startsWith("autoair: ")),
    fullscreen: document.fullscreenElement !== null,
  };
}

async function autoAirFullscreenCleanup() {
  if (autoAirFsRestoreLog) {
    console.log = autoAirFsRestoreLog;
    autoAirFsRestoreLog = null;
  }

  if (autoAirFsPlayer) {
    autoAirFsPlayer.destroy();
    autoAirFsPlayer.remove();
    autoAirFsPlayer = null;
  }

  if (document.fullscreenElement) {
    await document.exitFullscreen();
  }

  return true;
}

/**
 * Hostile width attributes cannot inject CSS rules, while valid CSS
 * expressions still size the host.
 */
async function sizingCssCheck() {
  const p = await newPlayer();
  p.setAttribute("width", "100px; background-color: rgb(255, 0, 0)");
  p.setAttribute("height", "80px} :host { background-color: rgb(255, 0, 0)");
  document.body.append(p);
  const hostileStyle = getComputedStyle(p);
  const hostile = {
    width: hostileStyle.width,
    height: hostileStyle.height,
    background: hostileStyle.backgroundColor,
    rules: p.shadowRoot?.querySelectorAll("style")[1]?.sheet?.cssRules.length ?? -1,
  };

  // Valid CSS expressions like calc() still work through CSSOM.
  p.setAttribute("width", "calc(100px + 20px)");
  p.setAttribute("height", "min(90px, 200px)");
  const validStyle = getComputedStyle(p);
  const valid = {
    width: validStyle.width,
    height: validStyle.height,
  };

  // An invalid CSS value without separators falls back to the default size
  // rather than keeping calc().
  p.setAttribute("width", "not-a-length");
  const fallbackWidth = getComputedStyle(p).width;

  p.destroy();
  p.remove();
  return { hostile, valid, fallbackWidth };
}

/** The shapes element playing `src` if given, then its quality attribute set while it plays: where it is drawn. */
async function requality(quality: string, src?: string) {
  const shapes = element("shapes");
  if (src) {
    shapes.setAttribute("src", src);
    await shapes.ready;
  }

  shapes.setAttribute("quality", quality);
  await frames(3);
  const r = shapes.getBoundingClientRect();
  return [r.x, r.y, r.width, r.height];
}

/** Pixels per CSS pixel and the scripted SWF's canvas after the page widens it. */
async function resize() {
  const movie = element("movie");
  movie.setAttribute("width", "320");
  await frames(3);
  const canvas = movie.shadowRoot?.querySelector("canvas");
  return {
    dpr: devicePixelRatio,
    canvas: canvas ? [canvas.width, canvas.height] : null,
    css: canvas ? [canvas.style.width, canvas.style.height] : null,
  };
}

/** watchFlash, then an <embed> the page adds and gives a src after: what it became. */
async function watched() {
  const stop = (await loading).web.watchFlash();
  const embed = document.createElement("embed");
  embed.id = "added";
  document.body.append(embed);
  await new Promise((done) => setTimeout(done, 0));
  // Not Flash until a script gives it its movie.
  const before = document.getElementById("added")?.localName;
  embed.setAttribute("src", "/web-test/shapes.swf");
  await new Promise((done) => setTimeout(done, 0));
  stop();
  const added = element("added");
  await added.ready;
  return { before, tag: added.localName, playing: added.player !== null };
}

/** Kept weakly: the players of the elements made and destroyed, which a collection must take. */
const gone: WeakRef<object>[] = [];
const textScenes: WeakRef<object>[] = [];

/** Make an element for the scripted SWF, play it a few frames, and take it away, `n` times. */
async function churn(n: number, source = "embed.swf") {
  for (let i = 0; i < n; i++) {
    const p = await newPlayer();
    p.setAttribute("src", `/web-test/${source}`);
    p.setAttribute("allowscriptaccess", "always");
    p.id = `churn${i}`;
    document.body.append(p);
    await p.ready;
    await frames(2);
    if (source === "text.swf") {
      // The renderer's view, which holds the runs of device text it drew.
      const scene = p.player?.scripting?.drawer as { textRuns: number } | null | undefined;
      if (!scene || !(scene.textRuns > 0)) {
        throw new Error("text scene did not draw");
      }

      textScenes.push(new WeakRef(scene));
    }

    if (p.player) {
      gone.push(new WeakRef(p.player));
    }

    p.remove();
    // Taken away, it destroys itself after the microtask that tells a move from a removal.
    await new Promise((done) => setTimeout(done, 0));
  }

  return { ...counts };
}

/** Players that compile their SWF, not take the modules earlier checks stored, made and destroyed: how many played. */
async function compileChurn(n: number) {
  const { web } = await loading;
  web.configure({ cache: false });
  let played = 0;
  try {
    for (let i = 0; i < n; i++) {
      const element = await newPlayer();
      document.body.append(element);
      try {
        await element.load("/web-test/scripted.swf");
        await frames(2);
        if (element.player?.scripting) {
          played++;
          gone.push(new WeakRef(element.player));
        }
      } finally {
        element.destroy();
        element.remove();
      }

      // Let the last animation callback and its promise leave the current task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    web.configure({ cache: true });
  }

  return played;
}

/**
 * Play `src` in an element with `attributes`, the page configured with
 * `workers` and `workerUrl`, until it traces `last`, reports an error or
 * `ms` pass, and take it away: its traces, its errors, and how many Web
 * Workers the page made meanwhile.
 */
async function workerRun(
  src: string,
  attributes: Record<string, string>,
  options: { workers?: boolean; workerUrl?: string },
  last: string,
  ms = 30_000,
) {
  const { web } = await loading;
  const { workers, workerUrl } = web.configuration();
  web.configure(options);
  const traces: string[] = [];
  const errors: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => traces.push(args.join(" "));
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  const made = webWorkers.made;
  const p = await newPlayer();
  for (const [name, value] of Object.entries(attributes)) {
    p.setAttribute(name, value);
  }

  p.setAttribute("src", src);
  try {
    document.body.append(p);
    await p.ready;
    const start = performance.now();
    while (!traces.includes(last) && errors.length === 0 && performance.now() - start < ms) {
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    console.log = log;
    console.error = error;
    p.destroy();
    p.remove();
    web.configure({ workers, workerUrl });
  }

  return { traces, errors, made: webWorkers.made - made };
}

/**
 * Make an element for the AVM1 SWF, play it until its actions stop its
 * root on frame 2, and take it away, `n` times; how many stopped there.
 */
async function avm1Churn(n: number) {
  let stopped = 0;
  for (let i = 0; i < n; i++) {
    const p = await newPlayer();
    p.setAttribute("src", "/web-test/avm1.swf");
    document.body.append(p);
    await p.ready;
    await frames(4);
    const player = p.player as { root: { currentFrame: number; playing: boolean } } | null;
    if (player) {
      stopped += player.root.currentFrame === 2 && !player.root.playing ? 1 : 0;
      gone.push(new WeakRef(player));
    }

    p.remove();
    await new Promise((done) => setTimeout(done, 0));
  }

  return stopped;
}

/**
 * An AVM1 SWF's calls to the page and the page's call into it, after the
 * same SWF under allowScriptAccess="never" (whether its callback came),
 * each element then taken away.
 */
async function avm1External() {
  const play = async (access: string | null) => {
    const p = await newPlayer();
    p.setAttribute("src", "/web-test/avm1-external.swf");
    if (access !== null) {
      p.setAttribute("allowscriptaccess", access);
    }

    document.body.append(p);
    await p.ready;
    await frames(2);
    return p;
  };
  const locked = await play("never");
  const never = "triple" in locked;
  locked.remove();
  const p = await play(null);
  const triple = (p as unknown as { triple(n: number): unknown }).triple(5);
  p.remove();
  return { calls: calls.avm1, triple, never };
}

/**
 * Bytes and blob: loads under allowscriptaccess default, always and explicit base,
 * plus SharedObject.getLocal(name, "/") on a bytes load without base, and an AS3
 * bytes load that loadBytes itself: what ExternalInterface.available traces in each.
 */
async function bytesAndBlobAccess() {
  const bytes = new Uint8Array(
    await (await pageFetch("/web-test/avm1-external.swf")).arrayBuffer(),
  );
  const runCase = async (
    source: Uint8Array | string,
    attrs: Record<string, string>,
  ): Promise<boolean> => {
    const p = await newPlayer();
    for (const [k, v] of Object.entries(attrs)) {
      p.setAttribute(k, v);
    }

    document.body.append(p);
    await p.load(source);
    await frames(2);
    const hasCallback = "triple" in p;
    p.destroy();
    p.remove();
    return hasCallback;
  };

  const blob = URL.createObjectURL(new Blob([bytes], { type: "application/x-shockwave-flash" }));
  let bytesDefault: boolean;
  let bytesAlways: boolean;
  let bytesWithBase: boolean;
  let blobDefault: boolean;
  let blobAlways: boolean;
  try {
    bytesDefault = await runCase(bytes, {});
    bytesAlways = await runCase(bytes, { allowscriptaccess: "always" });
    bytesWithBase = await runCase(bytes, { base: "/web-test/" });
    blobDefault = await runCase(blob, {});
    blobAlways = await runCase(blob, { allowscriptaccess: "always" });
  } finally {
    URL.revokeObjectURL(blob);
  }

  // SharedObject.getLocal(name, "/") on a bytes load without base still succeeds.
  const soBytes = new Uint8Array(
    await (await pageFetch("/web-test/bytes-shared-object.swf")).arrayBuffer(),
  );
  const traces: string[] = [];
  const errors: string[] = [];
  const { log, error } = console;
  console.log = (...args: unknown[]) => traces.push(args.join(" "));
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  const p = await newPlayer();
  document.body.append(p);
  try {
    await p.load(soBytes);
    await frames(2);
  } finally {
    console.log = log;
    console.error = error;
    p.destroy();
    p.remove();
  }

  const selfBytes = new Uint8Array(
    await (await pageFetch("/web-test/bytes-self-load.swf")).arrayBuffer(),
  );
  const selfLoad = async (attrs: Record<string, string>) => {
    const traced: string[] = [];
    const failed: string[] = [];
    const { log, error } = console;
    console.log = (...args: unknown[]) => traced.push(args.join(" "));
    console.error = (...args: unknown[]) => failed.push(args.join(" "));
    const p = await newPlayer();
    for (const [k, v] of Object.entries(attrs)) {
      p.setAttribute(k, v);
    }

    document.body.append(p);
    try {
      await p.load(selfBytes);
      // The child's content comes in a later frame than its loadBytes.
      for (let i = 0; i < 20 && traced.filter((t) => t.startsWith("bytes-self:")).length < 2; i++) {
        await frames(1);
      }
    } finally {
      console.log = log;
      console.error = error;
      p.destroy();
      p.remove();
    }

    return { traces: traced.filter((t) => t.startsWith("bytes-self:")), errors: failed };
  };

  return {
    bytesDefault,
    bytesAlways,
    bytesWithBase,
    blobDefault,
    blobAlways,
    soTraces: traces.filter((t) => t.startsWith("bytes-so:")),
    soErrors: errors,
    selfDefault: await selfLoad({}),
    selfAlways: await selfLoad({ allowscriptaccess: "always" }),
    selfWithBase: await selfLoad({ base: "/web-test/" }),
  };
}

/**
 * An AS3 host and the AS2 movie its Loader holds, each calling the page by
 * ExternalInterface and fscommand: what the page was given, by loadedCall,
 * its `<id>_DoFSCommand` and the element's fscommand events, and what each
 * one's callback gives back; then the element taken away.
 */
async function loadedExternal() {
  const p = await newPlayer();
  p.id = "loadedExternal";
  p.setAttribute("src", "/web-test/loaded-external.swf");
  p.setAttribute("allowscriptaccess", "always");
  const commands: unknown[][] = [];
  const events: unknown[] = [];
  page.loadedExternal_DoFSCommand = (command: unknown, args: unknown) => {
    commands.push([command, args]);
  };
  p.addEventListener("fscommand", (e) => events.push((e as CustomEvent).detail));
  document.body.append(p);
  await p.ready;
  // The movie's callback is there once the host's Loader has loaded it.
  for (let i = 0; i < 200 && typeof element("loadedExternal").childTriple !== "function"; i++) {
    await frames(1);
  }

  await frames(2);
  const movie = element("loadedExternal");
  const result = {
    calls: calls.loaded.splice(0),
    commands,
    events,
    double: movie.hostDouble(4),
    triple: movie.childTriple(5),
  };
  p.remove();
  delete page.loadedExternal_DoFSCommand;
  return result;
}

/**
 * What a SWF in a directory of its own, sub/, reports of what it loaded by
 * relative URLs, with the element's `attributes` (base, relativeurls) and
 * the page's configure({ relativeUrls: `configured` }), the page's URL
 * given the query and fragment `suffix` meanwhile, once `n` reports came
 * or a while passed.
 */
async function relativeLoads(
  src: string,
  attributes: Record<string, string>,
  n: number,
  configured?: "page" | "movie",
  suffix?: string,
) {
  const { web } = await loading;
  const before = web.configuration().relativeUrls;
  const address = location.href;
  web.configure({ relativeUrls: configured });
  if (suffix) {
    history.replaceState(history.state, "", suffix);
  }

  calls.reports.length = 0;
  const p = await newPlayer();
  p.setAttribute("src", src);
  for (const [name, value] of Object.entries(attributes)) {
    p.setAttribute(name, value);
  }

  try {
    document.body.append(p);
    await p.ready;
    for (let i = 0; i < 300 && calls.reports.length < n; i++) {
      await frames(1);
    }
  } finally {
    p.remove();
    web.configure({ relativeUrls: before });
    history.replaceState(history.state, "", address);
  }

  return calls.reports.splice(0);
}

/** What a collection left: players made and destroyed still alive, and codegen instances. */
function survivors() {
  return {
    players: gone.filter((ref) => ref.deref()).length,
    textScenes: textScenes.filter((ref) => ref.deref()).length,
    codegens: memories.filter((ref) => ref.deref()).length,
    counts: { ...counts },
  };
}

/** The IndexedDB databases the page has: the module cache's, once a player stored a module. */
async function databases() {
  return (await indexedDB.databases()).map((d) => d.name);
}

/** What the page last saw copied from a player, read as the copy event went by. */
let copied: string | null = null;
document.addEventListener("copy", (e) => {
  copied = e.clipboardData?.getData("text/plain") ?? null;
});

/** The clipboard SWF in an element of its own, and a textarea of the page's beside it: where each is. */
async function clipboardPlayer() {
  const p = await newPlayer();
  p.id = "clip";
  p.setAttribute("src", "/web-test/clipboard.swf");
  p.setAttribute("allowscriptaccess", "always");
  document.body.append(p);
  const seed = document.createElement("textarea");
  seed.id = "seed";
  document.body.append(seed);
  await p.ready;
  await frames(2);
  const box = p.getBoundingClientRect();
  return [box.left, box.top];
}

/** The page's textarea focused, holding `text` selected, for a copy into the clipboard or a paste from it. */
function seedFocus(text: string) {
  const seed = document.getElementById("seed") as HTMLTextAreaElement;
  seed.value = text;
  seed.focus();
  seed.select();
  return true;
}

/** The clipboard element focused, and in its SWF its field or its box. */
function clipFocus(target: "Field" | "Box") {
  const p = element("clip");
  p.focus();
  p[`focus${target}`]();
  return true;
}

/** What the SWF heard since last asked, its field's text, what was copied, and the textarea's value. */
function clipState() {
  const p = element("clip");
  const state = {
    log: p.takeLog(),
    text: p.text(),
    copied,
    seed: (document.getElementById("seed") as HTMLTextAreaElement).value,
  };
  copied = null;
  return state;
}

function clipDestroy() {
  element("clip").destroy();
  document.getElementById("seed")?.remove();
  return true;
}

/**
 * A player of `src`, an input field and a box or nothing to focus in it,
 * focused with its field: which element of its own has the page's focus a
 * frame or two later.
 */
async function imePlayer(src: string) {
  const p = await newPlayer();
  p.id = "ime";
  p.setAttribute("src", src);
  p.setAttribute("allowscriptaccess", "always");
  document.body.append(p);
  await p.ready;
  await frames(2);
  // A movie an AS3 Loader holds has its callbacks once it has loaded.
  for (let i = 0; i < 100 && typeof element("ime").focusField !== "function"; i++) {
    await frames(1);
  }

  p.focus();
  element("ime").focusField();
  await frames(2);
  return imeFocus();
}

/** The player's element with the page's focus: its own textarea, or itself. */
function imeFocus() {
  const p = element("ime");
  return document.activeElement === p ? (p.shadowRoot?.activeElement?.tagName ?? "HOST") : null;
}

/** The SWF's focus taken from its field: which element of the player's has the focus a frame or two later. */
async function imeBlur() {
  element("ime").blurField();
  await frames(2);
  return imeFocus();
}

function touchDestroy() {
  element("touch").destroy();
  // Gone from the page too: the next check makes a player of its own by the same id.
  element("touch").remove();
  document.getElementById("seed")?.remove();
  return true;
}

/** A player of the touch SWF, made once the test has given the page a touch screen; where its stage is. */
async function touchPlayer(src = "/web-test/touch.swf") {
  // A check that failed before its touchDestroy left its player, which
  // element("touch") would find before this one.
  if (document.getElementById("touch")) {
    touchDestroy();
  }

  const p = await newPlayer();
  p.id = "touch";
  p.setAttribute("src", src);
  p.setAttribute("allowscriptaccess", "always");
  document.body.append(p);
  const seed = document.createElement("textarea");
  seed.id = "seed";
  document.body.append(seed);
  await p.ready;
  await frames(2);
  const box = p.getBoundingClientRect();
  const style = getComputedStyle(p.shadowRoot?.querySelector("canvas") as Element);

  return [
    box.left,
    box.top,
    style.touchAction,
    style.getPropertyValue("-webkit-tap-highlight-color"),
  ];
}

/** What the touch SWF heard since last asked, after the frame that handles a posted move. */
async function touchLog() {
  await frames(2);
  return element("touch").takeLog();
}

/**
 * A player of the margins SWF in a box three times as wide as its stage
 * and twice its size, by `salign`; where the box is, and the stage's size.
 */
async function marginsPlayer(salign: string, src = "/web-test/margins.swf") {
  document.getElementById("margins")?.remove();
  const p = await newPlayer();
  p.id = "margins";
  p.setAttribute("src", src);
  p.setAttribute("allowscriptaccess", "always");
  p.setAttribute("width", "600");
  p.setAttribute("height", "200");
  p.setAttribute("salign", salign);
  // Over the page's other elements, in view, without moving them.
  p.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10";
  document.body.append(p);
  await p.ready;
  await frames(3);
  const box = p.getBoundingClientRect();
  return [box.left, box.top, ...(element("margins").stageSize() as number[])];
}

/** A player of `src` at the page's top left, over the other elements; where it is. */
async function scriptFreePlayer(src: string) {
  document.getElementById("script-free")?.remove();
  const p = await newPlayer();
  p.id = "script-free";
  p.setAttribute("src", src);
  p.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10";
  document.body.append(p);
  await p.ready;
  await frames(3);
  const box = p.getBoundingClientRect();
  return [box.left, box.top];
}

/**
 * A player of `src` at the page's top left, given the page's focus with no
 * press, as a Tab from the page would: where it is.
 */
async function focusPlayer(src: string) {
  document.getElementById("focus-rect")?.remove();
  const p = await newPlayer();
  p.id = "focus-rect";
  p.setAttribute("src", src);
  p.setAttribute("allowscriptaccess", "always");
  p.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10";
  document.body.append(p);
  await p.ready;
  await frames(3);
  p.focus();
  const box = p.getBoundingClientRect();
  return [box.left, box.top];
}

/** The unmute player's events and traces, from its load on. */
const unmuteEvents: string[] = [];
const unmuteTraces: string[] = [];
const pageLog = console.log;

/** A player of `src` with `attributes`, at the page's top left, once it plays: where it is. */
async function unmutePlayer(src: string, attributes: Record<string, string>) {
  const p = await newPlayer();
  p.id = "unmute";
  p.style.cssText = "position: fixed; left: 0; top: 0; z-index: 10";
  for (const [name, value] of Object.entries(attributes)) {
    p.setAttribute(name, value);
  }

  for (const type of ["audioblocked", "audiounblocked"]) {
    p.addEventListener(type, () => unmuteEvents.push(type));
  }

  console.log = (...args: unknown[]) => unmuteTraces.push(args.join(" "));
  p.setAttribute("src", src);
  document.body.append(p);
  await p.ready;
  const box = p.getBoundingClientRect();
  return [box.left, box.top];
}

/** The unmute player's events, traces and button, its context's state and the sounds started. */
function unmuteState() {
  const button = element("unmute").shadowRoot?.querySelector("button");
  const shown = button instanceof HTMLButtonElement && !button.hidden;
  const box = button?.getBoundingClientRect();
  return {
    events: [...unmuteEvents],
    traces: unmuteTraces.filter((t) => t.startsWith("unmute: ")),
    button:
      shown && box
        ? {
            label: button.getAttribute("aria-label"),
            text: button.textContent,
            focusable: button.tabIndex >= 0,
            center: [box.left + box.width / 2, box.top + box.height / 2],
          }
        : null,
    context: lastAudio?.state ?? null,
    starts: [...sourceStarts],
    focused: document.activeElement === element("unmute"),
  };
}

/** A player of the activation SWF, focused, and a textarea of the page's beside it. */
async function activationPlayer() {
  const p = await newPlayer();
  p.id = "activation";
  p.setAttribute("src", "/web-test/activation.swf");
  p.setAttribute("allowscriptaccess", "always");
  document.body.append(p);
  const seed = document.createElement("textarea");
  seed.id = "seed";
  document.body.append(seed);
  await p.ready;
  await frames(2);
  p.focus();
  return true;
}

const fillMemories: WeakRef<WebAssembly.Memory>[] = [];
let fillPlayer: Player | null = null;

/**
 * Fills drawn by the render module and its instances let go of with their playbacks, or, where the
 * page cannot compile the module, no playback and why: without compiling scripts or
 * decoding compressed data.
 */
async function fillRun(mode: "default" | "blocked" | "csp") {
  // The element defined before it is made.
  await loading;
  const Module = WebAssembly.Module;
  const Instance = WebAssembly.Instance;
  let compiles = 0;
  let instances = 0;
  WebAssembly.Module = new Proxy(Module, {
    construct(target, args) {
      compiles++;
      if (mode === "blocked") {
        throw new WebAssembly.CompileError("native compilation unavailable for this test");
      }

      return Reflect.construct(target, args);
    },
  });
  WebAssembly.Instance = new Proxy(Instance, {
    construct(target, args) {
      const instance = Reflect.construct(target, args) as WebAssembly.Instance;
      instances++;
      fillMemories.push(new WeakRef(instance.exports.memory as WebAssembly.Memory));
      return instance;
    },
  });
  let rect: [number, number, number, number] = [0, 0, 0, 0];
  let error: string | null = null;
  try {
    for (let i = 0; i < 3 && error === null; i++) {
      const p = await newPlayer();
      p.setAttribute("quality", "low");
      p.setAttribute("src", "/web-test/fills.swf");
      document.body.append(p);
      try {
        try {
          await p.ready;
        } catch (failure) {
          error = failure instanceof Error ? failure.message : String(failure);
          continue;
        }

        await frames(3);
        const canvas = p.shadowRoot?.querySelector("canvas");
        if (!canvas) {
          throw new Error("fill playback has no canvas");
        }

        const bounds = p.getBoundingClientRect();
        rect = [bounds.x, bounds.y, bounds.width, bounds.height];
        if (i === 2) {
          fillPlayer = p;
        }
      } finally {
        if (fillPlayer !== p) {
          p.destroy();
          p.remove();
        }
      }
    }
  } finally {
    WebAssembly.Module = Module;
    WebAssembly.Instance = Instance;
  }

  return {
    rect,
    compiles,
    instances,
    error,
  };
}

const bitmapMemories: WeakRef<WebAssembly.Memory>[] = [];
let bitmapPlayer: Player | null = null;

async function bitmapRun(mode: string, vm: string) {
  const { web } = await loading;
  web.configure({ cache: false });
  const Instance = WebAssembly.Instance;
  const log = console.log;
  const error = console.error;
  const traces: string[] = [];
  const errors: string[] = [];
  let calls = 0;
  let instances = 0;
  const trapped = new Set<string>();
  console.log = (...values) => traces.push(values.join(" "));
  console.error = (...values) => errors.push(values.join(" "));
  WebAssembly.Instance = new Proxy(Instance, {
    construct(target, args) {
      const instance = Reflect.construct(target, args) as WebAssembly.Instance;
      bitmapMemories.push(new WeakRef(instance.exports.memory as WebAssembly.Memory));
      // Every instance of the render module exports the kernels: the view's tessellator's too. An
      // instance counts as the bitmap kernel's once one of them runs in it.
      let filtering = false;
      const exports: Record<string, unknown> = { ...instance.exports };
      for (const name of ["convolve", "blurFilter", "layerFilter"]) {
        const kernel = instance.exports[name] as (...args: number[]) => number;
        exports[name] = (...params: number[]) => {
          calls++;
          if (!filtering) {
            filtering = true;
            instances++;
          }

          // The first call of each kind alone, which the player makes again in a new instance.
          if (mode === "trap" && !trapped.has(name)) {
            trapped.add(name);
            throw new WebAssembly.RuntimeError("test bitmap trap");
          }

          return kernel(...params);
        };
      }

      return { exports };
    },
  });
  let rect: [number, number, number, number] = [0, 0, 0, 0];
  try {
    for (let i = 0; i < 3; i++) {
      const p = await newPlayer();
      p.setAttribute("quality", "low");
      document.body.append(p);
      try {
        await p.load(`/web-test/native-bitmap-${vm}.swf`);
        await frames(3);
        const bounds = p.getBoundingClientRect();
        rect = [bounds.x, bounds.y, bounds.width, bounds.height];
        if (i === 2) {
          bitmapPlayer = p;
        }
      } finally {
        if (p !== bitmapPlayer) {
          p.destroy();
          p.remove();
        }
      }
    }
  } finally {
    console.log = log;
    console.error = error;
    WebAssembly.Instance = Instance;
  }

  return { traces: traces.slice(-1), errors, calls, instances, rect };
}

Object.assign(globalThis, {
  bitmapRun,
  bitmapDestroy: () => {
    bitmapPlayer?.destroy();
    bitmapPlayer?.remove();
    bitmapPlayer = null;
    return true;
  },
  bitmapSurvivors: () => bitmapMemories.filter((m) => m.deref()).length,
  fillRun,
  fillDestroy: () => {
    fillPlayer?.destroy();
    fillPlayer?.remove();
    fillPlayer = null;
    return true;
  },
  fillSurvivors: () => fillMemories.filter((m) => m.deref()).length,
  activationPlayer,
  /** The window's own focus or blur, which a headless page is never sent. */
  activationWindow: (type: string) => window.dispatchEvent(new Event(type)),
  /** The focus to the element, or to the page's textarea. */
  activationFocus: (own: boolean) => {
    (own ? element("activation") : (document.getElementById("seed") as HTMLElement)).focus();
    return true;
  },
  activationLog: () => element("activation").takeLog(),
  activationDestroy: () => {
    element("activation").destroy();
    element("activation").remove();
    document.getElementById("seed")?.remove();
    return true;
  },
  marginsPlayer,
  marginsLog: () => element("margins").takeLog(),
  marginsDestroy: () => {
    element("margins").destroy();
    element("margins").remove();
    return true;
  },
  frames,
  unmutePlayer,
  unmuteState,
  unmuteEvents: () => [...unmuteEvents],
  /** A click on the button by script, which no browser counts as the user's gesture. */
  unmuteScriptClick: () => {
    element("unmute").shadowRoot?.querySelector("button")?.click();
    return true;
  },
  unmuteDestroy: () => {
    element("unmute").destroy();
    element("unmute").remove();
    console.log = pageLog;
    return true;
  },
  scriptFreePlayer,
  scriptFreeCall: (name: string) => element("script-free")[name](),
  scriptFreeDestroy: () => {
    element("script-free").destroy();
    element("script-free").remove();
    return true;
  },
  focusPlayer,
  focusCall: (name: string, ...args: unknown[]) => element("focus-rect")[name](...args),
  focusCursor: () =>
    (element("focus-rect").shadowRoot?.querySelector("canvas") as HTMLCanvasElement | null)?.style
      .cursor ?? "",
  focusDestroy: () => {
    element("focus-rect").destroy();
    element("focus-rect").remove();
    return true;
  },
  touchPlayer,
  touchLog,
  touchCall: (name: string, ...args: unknown[]) => element("touch")[name](...args),
  touchSeed: () => (document.getElementById("seed") as HTMLTextAreaElement).value,
  touchDestroy,
  clipboardPlayer,
  seedFocus,
  clipFocus,
  clipState,
  clipDestroy,
  imePlayer,
  imeBlur,
  imeState: () => ({ log: element("ime").takeLog(), text: element("ime").text() }),
  imeScroll: () => element("ime").scrollState(),
  imeScrolls: () => element("ime").takeScrolls(),
  imeFill: (text: string, scroll: number) => {
    element("ime").fill(text, scroll);
    return true;
  },
  imeBox: () => {
    const box = element("ime").getBoundingClientRect();
    return [box.left, box.top];
  },
  imeFrames: async () => {
    await frames(2);
    return true;
  },
  imeDestroy: () => {
    element("ime").destroy();
    element("ime").remove();
    return true;
  },
  loaded,
  databases,
  booted,
  replacement,
  externalInterface,
  destroyMovie,
  playsUnframed,
  frameStats,
  meterWithListener,
  meterShown,
  resize,
  requality,
  embedderFetch,
  airRun,
  airAloneRun,
  autoAirDefaultsRun,
  autoAirFullscreenStart,
  autoAirFullscreenEnd,
  autoAirFullscreenCleanup,
  sizingCssCheck,
  watched,
  churn,
  compileChurn,
  avm1Churn,
  avm1External,
  bytesAndBlobAccess,
  loadedExternal,
  relativeLoads,
  survivors,
  workerRun,
  webWorkers: () => ({ ...webWorkers }),
  webCounts: () => ({ ...counts }),
});
