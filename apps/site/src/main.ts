// The demo site's page: one <swf2es-player> and what a person trying a SWF
// wants around it. A SWF comes from a file read in the browser, never
// uploaded, from a URL fetched here (where its server allows another
// origin to), from ?swf=, or from the demos the build made. Its traces and
// errors reach the page's console, which the panel shows.
import { isAs3, readSwf, readSwfHeader } from "@swf2es/format";
import {
  type AirApp,
  configure,
  filtersGreyOutFiles,
  openAirApp,
  type Swf2esPlayerElement,
} from "@swf2es/web";
import { HANDOFF_QUERY, takeFile } from "./handoff.js";
import { isolate } from "./isolation.js";
import { bindFullscreen } from "./presentation.js";
import { bindRenderSwitches, type RenderChoices, renderConfiguration } from "./render-switches.js";
import { reportUrl, type SwfFacts } from "./report.js";
import { bindMeter } from "./stats.js";

interface DemoEntry {
  file: string;
  title: string;
  description: string;
  source: string;
  bytes: number;
}

// On the first visit the page loads again, cross-origin isolated, rather than play twice.
if (!(await isolate())) {
  await new Promise<never>(() => {});
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const player = byId<Swf2esPlayerElement>("player");
const stage = byId<HTMLElement>("stage");
const empty = byId<HTMLElement>("empty");
const ask = byId<HTMLElement>("ask");
const askFile = byId<HTMLElement>("ask-file");
const askHost = byId<HTMLElement>("ask-host");
const askPlay = byId<HTMLButtonElement>("ask-play");
const status = byId<HTMLElement>("status");
const loading = byId<HTMLElement>("loading");
const loadingLabel = byId<HTMLElement>("loading-label");
const loadingProgress = byId<HTMLProgressElement>("loading-progress");
const fileInput = byId<HTMLInputElement>("file");
// iOS's and iPadOS's pickers grey out every file of a type they don't know, .swf among them,
// when the input names any: there it takes any file, and playFile says when one is no SWF.
if (filtersGreyOutFiles(navigator)) {
  fileInput.removeAttribute("accept");
}
const urlForm = byId<HTMLFormElement>("url-form");
const urlInput = byId<HTMLInputElement>("url");
const demoList = byId<HTMLElement>("demos");
const quality = byId<HTMLSelectElement>("quality");
const scale = byId<HTMLSelectElement>("scale");
// Stage3D and Sharp Bitmaps take effect as a SWF loads, so changing either restarts it; Smooth
// Animation takes effect as the player draws its next frames.
const switches = bindRenderSwitches((choice) => {
  if (choice === "interpolate") {
    configure({ interpolate: switches.choices().interpolate });
  } else {
    restart();
  }
});
const reload = byId<HTMLButtonElement>("reload");
const close = byId<HTMLButtonElement>("close");
const fullscreen = byId<HTMLButtonElement>("fullscreen");
const facts = byId<HTMLElement>("facts");
const log = byId<HTMLElement>("log");
const traceLogging = byId<HTMLInputElement>("trace-logging");
const clearLog = byId<HTMLButtonElement>("clear-log");
const copyLog = byId<HTMLButtonElement>("copy-log");
const report = byId<HTMLAnchorElement>("report");
const build = document.querySelector<HTMLElement>("[data-build]")?.dataset.build ?? "unknown";
/**
 * The site's root, which this script is served under (app/main.js): what
 * the page names by a relative URL, a demo or ?swf=, is there, wherever
 * the page itself is.
 */
const SITE = new URL("../", import.meta.url).href;

configure({
  build: build === "unknown" ? undefined : build,
  // A SWF from elsewhere, not this page's: its relative URLs against its own.
  relativeUrls: "movie",
  interpolate: switches.choices().interpolate,
  // The page shows its own loading state, which says what loads.
  loadingScreen: false,
});

// --- The console panel --------------------------------------------------

type Kind = "trace" | "warn" | "error" | "info";
const MAX_LINES = 2000;
let pending: [Kind, string][] = [];
let flushing = false;
const errors: string[] = [];

/** A line for the panel, drawn with the others of its animation frame: a SWF may trace thousands a second. */
function write(kind: Kind, text: string): void {
  pending.push([kind, text]);
  if (kind === "error") {
    errors.push(text);
    if (errors.length > 20) {
      errors.shift();
    }
  }

  if (!flushing) {
    flushing = true;
    requestAnimationFrame(flush);
  }
}

function flush(): void {
  flushing = false;
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
  const lines = pending.slice(-MAX_LINES);
  pending = [];
  const fragment = document.createDocumentFragment();
  for (const [kind, text] of lines) {
    const line = document.createElement("div");
    line.className = kind;
    line.textContent = text;
    fragment.append(line);
  }

  log.append(fragment);
  while (log.childElementCount > MAX_LINES) {
    log.firstElementChild?.remove();
  }

  if (atEnd) {
    log.scrollTop = log.scrollHeight;
  }
}

const text = (args: unknown[]) =>
  args.map((a) => (a instanceof Error ? (a.stack ?? String(a)) : String(a))).join(" ");

// trace() reaches the console's log, uncaught errors its error: the element's defaults.
for (const [method, kind] of [
  ["log", "trace"],
  ["info", "info"],
  ["warn", "warn"],
  ["error", "error"],
] as const) {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) => {
    original(...args);
    if (kind !== "trace" || traceLogging.checked) {
      write(kind, text(args));
    }
  };
}

window.addEventListener("error", (e) => write("error", text([e.error ?? e.message])));
window.addEventListener("unhandledrejection", (e) => write("error", text([e.reason])));

clearLog.addEventListener("click", () => {
  log.replaceChildren();
  errors.length = 0;
});

copyLog.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(log.innerText);
    showStatus("Console copied.");
  } catch {
    showStatus("The browser did not let the page copy.");
  }
});

// --- Loading ------------------------------------------------------------

/** What the report says a local file came from, and never more. */
const LOCAL = "a local file";
/** Local files' names, and the URLs the page gave them, which the report leaves out of the errors. */
const localNames = new Set<string>();

/** What plays, to play again or report on. */
let current: {
  bytes: Uint8Array;
  name: string;
  facts: SwfFacts;
  base: string | null;
  /** The switches it was loaded with. */
  choices: RenderChoices;
  /** The AIR application `bytes` is the content SWF of; null for a SWF. */
  air: AirApp | null;
} | null = null;
let loadGeneration = 0;
let inputGeneration = 0;
let downloadAbort: AbortController | null = null;

/** A new input or Close also interrupts a fetch waiting for headers or its next chunk. */
function cancelInput(): number {
  downloadAbort?.abort();
  downloadAbort = null;

  return ++inputGeneration;
}

bindMeter(player, byId("meter-toggle"));

function showStatus(message: string, isError = false): void {
  status.textContent = message;
  status.classList.toggle("error", isError);
}

/**
 * The stage's loading state, over the player until its first frame: what
 * loads, and how much of it has, from 0 to 1, where that is known. The
 * status line says the same to a screen reader, once a step, not each
 * percent.
 */
function showLoading(label: string, fraction: number | null = null): void {
  loading.hidden = false;
  loadingLabel.textContent = label;
  // Hidden by the page's failure message (play.astro), where an early error preceded the start.
  loadingProgress.hidden = false;
  if (fraction === null) {
    loadingProgress.removeAttribute("value");
  } else {
    loadingProgress.value = fraction;
  }
}

function hideLoading(): void {
  loading.hidden = true;
}

function describe(bytes: Uint8Array, origin: string): SwfFacts {
  const header = readSwfHeader(bytes);
  const swf = readSwf(bytes);
  return {
    origin,
    version: header.version,
    compression: header.compression,
    avm: isAs3(swf) ? "AVM2" : "AVM1",
    bytes: bytes.length,
    width: Math.round((swf.frameSize.xMax - swf.frameSize.xMin) / 20),
    height: Math.round((swf.frameSize.yMax - swf.frameSize.yMin) / 20),
    frameRate: Math.round(swf.frameRate * 100) / 100,
    frameCount: swf.frameCount,
  };
}

function showFacts(name: string, f: SwfFacts): void {
  const rows: [string, string][] = [
    ["File", name],
    ["ActionScript", f.avm === "AVM2" ? "3 (AVM2)" : "1/2 (AVM1)"],
    ["SWF version", String(f.version)],
    [
      "Size",
      `${(f.bytes / 1024).toFixed(1)} KB${f.compression === "none" ? "" : `, ${f.compression}`}`,
    ],
    ["Stage", `${f.width} × ${f.height}`],
    ["Frames", `${f.frameCount} at ${f.frameRate} fps`],
  ];
  facts.replaceChildren(
    ...rows.flatMap(([term, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

/**
 * Play `bytes`, read from `name`; `base` is the URL it came from, which its
 * own loads resolve against. With `air`, `bytes` is that application's
 * content SWF, and the application plays.
 */
async function play(
  bytes: Uint8Array,
  name: string,
  origin: string,
  base: string | null,
  air: AirApp | null = null,
) {
  const input = cancelInput();
  let f: SwfFacts;
  try {
    f = describe(bytes, origin);
  } catch (error) {
    hideLoading();
    showStatus(`${name} is not a SWF: ${error instanceof Error ? error.message : error}`, true);
    return;
  }

  const generation = ++loadGeneration;
  const choices = switches.choices();
  current = {
    bytes,
    name,
    facts: f,
    base,
    choices,
    air,
  };
  close.disabled = false;
  ask.hidden = true;
  showFacts(name, f);
  stage.classList.remove("authored");
  // An AIR application's window is the size its descriptor gives, where it gives one.
  stage.style.setProperty("--w", String(air?.descriptor.width ?? (f.width || 550)));
  stage.style.setProperty("--h", String(air?.descriptor.height ?? (f.height || 400)));
  empty.hidden = true;
  player.hidden = false;
  if (base) {
    player.setAttribute("base", base);
  } else {
    player.removeAttribute("base");
  }

  write(
    "info",
    `Loading ${name} (${air ? `AIR application ${air.descriptor.id}, ` : ""}${f.avm}, SWF ${f.version})`,
  );
  // What is left before the first frame: the compiler and renderer the first SWF loads, and
  // the SWF's own code compiled.
  showStatus(`Starting ${name}…`);
  showLoading(`Starting ${name}…`);
  try {
    // Stage3D's backend, the browser build's own, loads only as a SWF asks for a context.
    configure(renderConfiguration(choices));
    await (air ? player.loadAir(air) : player.load(bytes));
    if (generation !== loadGeneration) {
      return;
    }

    if (input === inputGeneration) {
      hideLoading();
      showStatus(`Playing ${name}.`);
      player.focus();
    }
  } catch (error) {
    if (generation !== loadGeneration) {
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    // The errors go into the report, which never names a local file.
    write("error", `${origin === LOCAL ? "The SWF" : name} did not play: ${message}`);
    if (input === inputGeneration) {
      hideLoading();
      showStatus(`${name} did not play: ${message}`, true);
    }
  }

  reload.disabled = false;
  close.disabled = false;
}

async function playFile(file: File): Promise<void> {
  const generation = cancelInput();
  hideLoading();
  history.replaceState(null, "", location.pathname);
  urlInput.value = "";
  // Read whole only once its first bytes say it's a SWF or an AIR package: where the picker
  // takes any file (iOS), it may be a video of gigabytes.
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (generation !== inputGeneration) {
    return;
  }

  if (isZip(head)) {
    await playAirFile(file, generation);
    return;
  }

  try {
    readSwfHeader(head);
  } catch (error) {
    showStatus(
      `${file.name} is not a SWF: ${error instanceof Error ? error.message : error}`,
      true,
    );
    return;
  }

  // Read here, in the browser: the file goes nowhere else.
  // Its own URL under the site, by its name, so that its shared objects are
  // its own and not every local file's; nothing is there to load from it.
  const base = new URL(`local/${encodeURIComponent(file.name)}`, SITE).href;
  localNames.add(file.name).add(encodeURIComponent(file.name)).add(base);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (generation === inputGeneration) {
    await play(bytes, file.name, LOCAL, base);
  }
}

/** Whether `head`, a file's first bytes, starts a ZIP archive, as an AIR package is. */
function isZip(head: Uint8Array): boolean {
  return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

/** Play the AIR application in `file`, an AIR package (.air) or a ZIP of its folder. */
async function playAirFile(file: File, generation: number): Promise<void> {
  let app: AirApp;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (generation !== inputGeneration) {
      return;
    }

    app = openAirApp(bytes);
  } catch (error) {
    if (generation !== inputGeneration) {
      return;
    }

    showStatus(
      `${file.name} is not an AIR application: ${error instanceof Error ? error.message : error}`,
      true,
    );
    return;
  }

  const base = new URL(`local/${encodeURIComponent(file.name)}`, SITE).href;
  localNames.add(file.name).add(encodeURIComponent(file.name)).add(base);
  await play(app.read(app.descriptor.content) as Uint8Array, file.name, LOCAL, base, app);
}

/** `url` resolved against the page, or null, said why, for one the page does not load. */
function swfUrl(url: string): URL | null {
  let absolute: URL;
  try {
    absolute = new URL(url, SITE);
  } catch {
    showStatus(`Not a URL: ${url}`, true);
    return null;
  }

  // Only what fetch can take from a server: a data: URL in a shared link
  // would play its bytes and name, and the others fail as if refused.
  if (absolute.protocol !== "https:" && absolute.protocol !== "http:") {
    showStatus(`Only http: and https: URLs load, not ${absolute.protocol}`, true);
    return null;
  }

  return absolute;
}

/** The file name a URL ends in, or its host. */
function fileName(url: URL): string {
  const last = url.pathname.split("/").pop() || url.host;
  try {
    return decodeURIComponent(last);
  } catch {
    // A malformed escape: the name as it is written.
    return last;
  }
}

/** A size in bytes as the loading state gives it. */
const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The response body, with progress as it arrives; aborting its fetch interrupts the read. */
async function download(
  response: Response,
  name: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    return new Uint8Array(await response.arrayBuffer());
  }

  // The length of what was sent, which a compressed body's bytes as read outgrow.
  const total = Number(response.headers.get("content-length")) || 0;
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    signal.throwIfAborted();
    chunks.push(read.value);
    received += read.value.length;
    if (total > 0) {
      const fraction = Math.min(received / total, 0.99);
      showLoading(`Loading ${name}… ${Math.floor(fraction * 100)}%`, fraction);
    } else {
      showLoading(`Loading ${name}… ${size(received)}`);
    }
  }

  const bytes = new Uint8Array(received);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }

  return bytes;
}

async function playUrl(url: string, origin?: string): Promise<void> {
  const absolute = swfUrl(url);
  if (!absolute) {
    return;
  }

  const name = fileName(absolute);
  // Downloading a replacement must not discard an existing player's startup completion.
  const generation = cancelInput();
  const current = () => generation === inputGeneration;
  const controller = new AbortController();
  downloadAbort = controller;
  close.disabled = false;
  showStatus(`Loading ${absolute.href}…`);
  showLoading(`Loading ${name}…`);
  let bytes: Uint8Array;
  let finalUrl = absolute.href;
  try {
    const response = await fetch(absolute.href, { signal: controller.signal });
    if (!response.ok) {
      controller.abort();
      if (current()) {
        hideLoading();
        showStatus(`${absolute.href}: the server answered ${response.status}.`, true);
      }
      return;
    }

    bytes = await download(response, name, controller.signal);
    finalUrl = response.url || finalUrl;
  } catch {
    if (!current()) {
      return;
    }

    hideLoading();
    const crossOrigin = absolute.origin !== location.origin;
    const why = crossOrigin
      ? "Its server may not allow other sites to load it (CORS), or it may be unreachable."
      : "It may be unreachable.";
    write("error", `Could not fetch ${absolute.href}. ${why}`);
    showStatus(`Could not fetch ${absolute.href}. ${why}`, true);
    return;
  } finally {
    if (downloadAbort === controller) {
      downloadAbort = null;
      close.disabled = !!player.hidden;
    }
  }

  if (current()) {
    await play(bytes, name, origin ?? absolute.href, finalUrl);
  }
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) {
    void playFile(file);
  }

  fileInput.value = "";
});

urlForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (url) {
    history.replaceState(null, "", `?swf=${encodeURIComponent(url)}`);
    void playUrl(url);
  }
});

// Anywhere on the page takes a dropped file.
let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (e.dataTransfer?.types.includes("Files")) {
    dragDepth++;
    document.body.classList.add("dragging");
  }
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    document.body.classList.remove("dragging");
  }
});
document.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }
});
document.addEventListener("drop", (e) => {
  dragDepth = 0;
  document.body.classList.remove("dragging");
  const file = e.dataTransfer?.files[0];
  if (file) {
    e.preventDefault();
    void playFile(file);
  }
});

// --- Controls -----------------------------------------------------------

// The site's search opens on Ctrl or Cmd+K, listening on the window. A key pressed in the
// player is the SWF's, which has had it by the time it bubbles here: it goes no further.
stage.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.stopPropagation();
  }
});

quality.addEventListener("change", () => player.setAttribute("quality", quality.value));
scale.addEventListener("change", () => player.setAttribute("scale", scale.value));
// A SWF that asks for noScale is shown at its own size, as a page embedding it at that size
// shows it, not stretched across the box with the rest left empty.
player.addEventListener("stagelayout", (e) => {
  const { scaleMode } = (e as CustomEvent<{ scaleMode: string }>).detail;
  stage.classList.toggle("authored", scaleMode === "noScale");
});

function restart(): void {
  if (current && !player.hidden) {
    void play(current.bytes, current.name, current.facts.origin, current.base, current.air);
  }
}

reload.addEventListener("click", restart);

close.addEventListener("click", () => {
  cancelInput();
  loadGeneration++;
  hideLoading();
  player.destroy();
  player.hidden = true;
  empty.hidden = false;
  reload.disabled = true;
  close.disabled = true;
  showStatus("Closed.");
});

bindFullscreen(
  stage,
  player,
  fullscreen,
  // Composed where the SWF made a context: its Stage3D layers' canvases beside the stage's.
  () => !player.hidden && (player.shadowRoot?.querySelectorAll("canvas").length ?? 0) > 1,
  () => showStatus("Full screen was refused.", true),
);

/** What WebGL the player's canvas draws with, for the report. */
function renderer(): string {
  const canvas = player.shadowRoot?.querySelector("canvas");
  const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
  if (!gl) {
    return "unknown";
  }

  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  return `${gl instanceof WebGL2RenderingContext ? "WebGL 2" : "WebGL 1"}, ${name}`;
}

/** `text` without local files' names, longest first, so a URL goes before the name in it. */
function scrub(text: string): string {
  let scrubbed = text;
  for (const name of [...localNames].sort((a, b) => b.length - a.length)) {
    scrubbed = scrubbed.split(name).join("<a local file>");
  }

  return scrubbed;
}

/** The link is made as it is followed, with what is known then. */
function updateReport(): void {
  report.href = reportUrl({
    build,
    userAgent: navigator.userAgent,
    renderer: current ? renderer() : "none yet",
    quality: quality.value,
    scale: scale.value,
    stage3D: (current?.choices ?? switches.choices()).stage3D,
    sharpBitmaps: (current?.choices ?? switches.choices()).sharpBitmaps,
    interpolate: switches.choices().interpolate,
    swf: current?.facts ?? null,
    errors: errors.map(scrub),
  });
}

for (const event of ["pointerdown", "focus", "click"]) {
  report.addEventListener(event, updateReport);
}

// --- Demos and ?swf= ----------------------------------------------------

async function listDemos(): Promise<void> {
  try {
    const demos = (await (await fetch(new URL("demos/demos.json", SITE))).json()) as DemoEntry[];
    for (const demo of demos) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = demo.title;
      button.addEventListener("click", () => {
        history.replaceState(null, "", `?swf=${encodeURIComponent(`demos/${demo.file}`)}`);
        urlInput.value = "";
        void playUrl(`demos/${demo.file}`, `the demo ${demo.file}`);
      });
      const about = document.createElement("span");
      about.textContent = ` ${demo.description} `;
      const source = document.createElement("a");
      source.href = demo.source;
      source.textContent = "Source";
      // The SWF itself, to keep or to play elsewhere.
      const download = document.createElement("a");
      download.href = new URL(`demos/${demo.file}`, SITE).href;
      download.download = demo.file;
      download.textContent = "Download";
      about.append(source, " · ", download);
      item.append(button, about);
      demoList.append(item);
    }
  } catch {
    demoList.textContent = "The demos did not load.";
  }
}

void listDemos();
// The player's code is here: until a SWF loads, the stage asks for one. The page's watch for
// its failure to load (play.astro) is over.
(globalThis as { swf2esPlayerReady?: boolean }).swf2esPlayerReady = true;
hideLoading();
empty.hidden = false;
showStatus("");
const query = new URLSearchParams(location.search);
const asked = query.get("swf");
// A file the home page took, by its drop zone or its picker: its own choice, so it plays at once.
if (`open=${query.get("open")}` === HANDOFF_QUERY) {
  history.replaceState(null, "", location.pathname + location.hash);
  void takeFile()
    .then((file) => {
      if (file) {
        return playFile(file);
      }

      showStatus("The file you chose on the home page is gone: open it again here.", true);
    })
    .catch((error: unknown) => {
      showStatus(`Could not open the file you chose: ${String(error)}`, true);
    });
} else if (asked) {
  const demo = /^demos\/[\w-]+\.swf$/.test(asked);
  if (!demo) {
    urlInput.value = asked;
  }

  if (demo) {
    void playUrl(asked, `the demo ${asked.slice(6)}`);
  } else {
    // Anyone can make a link to any SWF, and it plays on this site's
    // origin: whoever follows one says so before it plays.
    const absolute = swfUrl(asked);
    if (absolute) {
      askFile.textContent = fileName(absolute);
      askHost.textContent = absolute.host;
      empty.hidden = true;
      ask.hidden = false;
      showStatus("A link asks to play this SWF: press Play if you trust it.");
      askPlay.addEventListener("click", () => {
        ask.hidden = true;
        void playUrl(asked);
      });
    }
  }
}

updateReport();
