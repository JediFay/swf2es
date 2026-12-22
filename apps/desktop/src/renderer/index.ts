// The desktop app's page: one <swf2es-player> filling the window, and what
// to do when nothing plays.
// It reaches the shell only through window.swf2esDesktop (shared/api.ts).
import { type CaptureHost, defaultStorage } from "@swf2es/player";
import type { RasterThreadHost } from "@swf2es/player/cpu";
import { configure, type Swf2esPlayerElement } from "@swf2es/web";
import type { AirLaunch, DesktopApi, LibraryState, OpenedMovie } from "../shared/api.js";
import { embeddingAttributes } from "../shared/embedding.js";
import { airHosts, airPath } from "./air.js";
import { captureStopped, shellCapture } from "./capture.js";
import { shellFiles } from "./files.js";
import { windowFullScreen } from "./full-screen.js";
import { localSaves, shownUrl } from "./local-movie.js";
import { shellFetch } from "./network.js";
import { shellSocketHost } from "./sockets.js";
import { shellWebSocketHost } from "./websockets.js";

declare global {
  interface Window {
    swf2esDesktop: DesktopApi;
  }
}

const desktop = window.swf2esDesktop;
/** The AIR application playing, whose local URLs are read through the shell; null for a SWF. */
let airLaunch: AirLaunch | null = null;
/** Where the shell serves the local SWF playing; null for a remote one and an AIR application. */
let localMovie: string | null = null;

configure({
  // Modules in four times a web page's 64 MiB: the app was installed to
  // play SWFs, large ones among them.
  cache: { maxBytes: 256 * 1024 * 1024 },
  fileHost: shellFiles(desktop.files),
  sockets: shellSocketHost(desktop.sockets),
  webSockets: shellWebSocketHost(desktop.webSockets),
  fetch: shellFetch(
    desktop.network,
    () => {
      const launch = airLaunch;
      return launch
        ? (url) => {
            const path = airPath(launch, url);
            return path === null ? null : desktop.air.read(path);
          }
        : null;
    },
    () => localMovie,
  ),
  loadPolicyFile: (url) => desktop.network.loadPolicyFile(url),
  fullScreen: windowFullScreen(desktop.fullScreen),
});

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const player = byId<Swf2esPlayerElement>("player");
const welcome = byId<HTMLElement>("welcome");
const failure = byId<HTMLElement>("failure");
let fitMovie: boolean | undefined;

function updateFit(): void {
  player.classList.toggle("fit-movie", fitMovie === true && !airLaunch);
}

desktop.onFitMovie((enabled) => {
  fitMovie = enabled;
  updateFit();
});
desktop.onInterpolate((interpolate) => configure({ interpolate }));

let captureEpoch = -1;
const captureHosts = new Map<number, CaptureHost | null>();
desktop.capture.onStop((epoch) => {
  if (epoch === captureEpoch) {
    player.setAttribute("allowcapture", "false");
  }
  void captureStopped(captureHosts.get(epoch)).then(() => {
    captureHosts.delete(epoch);
    desktop.capture.stopped(epoch);
  });
});

/**
 * The threads the player draws large draws into bitmaps on besides the page's, --raster-threads'.
 * Set on the renderer rather than given to `configure`, as a web page has none; a movie starts them
 * with its first such draw. What fails here leaves those draws to the page's thread, the same
 * pixels.
 */
async function useRasterThreads(threads: number): Promise<void> {
  if (threads === 0) {
    return;
  }

  try {
    const [{ RenderView }, { webRasterThreads }] = await Promise.all([
      import("@swf2es/player/scene"),
      import("@swf2es/player-hosts/workers"),
    ]);
    // Not in the player's published types, being no page's to set.
    (RenderView as unknown as { rasterThreads: RasterThreadHost | null }).rasterThreads =
      webRasterThreads({ threads });
  } catch (error) {
    console.warn("swf2es: large draws into bitmaps are drawn on one thread.", error);
  }
}

/** A playerglobal.abc the user chose, which the shell serves, in place of swf2es's own. */
function useLibraries(state: LibraryState): void {
  configure({
    libraries: {
      playerglobal: state.playerglobal !== null ? "/libraries/playerglobal.abc" : undefined,
    },
  });
}

function showFailure(message: string | null): void {
  failure.hidden = message === null;
  failure.textContent = message ?? "";
}

let loadGeneration = 0;
/** The attributes the last movie's embedding set on the element, taken off for the next. */
let embedded: string[] = [];

/**
 * The element's attributes as the shell's `params` give them, as a page's
 * tag would: FlashVars, quality, scale and the rest, and nothing but those
 * (shared/embedding.ts), allowscriptaccess least of all, which keeps
 * ExternalInterface off here.
 */
function embed(params: OpenedMovie["params"]): void {
  for (const name of embedded) {
    player.removeAttribute(name);
  }

  const attributes = embeddingAttributes(params);
  embedded = attributes.map(([name]) => name);
  for (const [name, value] of attributes) {
    player.setAttribute(name, name === "base" ? shownUrl(value) : value);
  }
}

function play(movie: OpenedMovie): void {
  const generation = ++loadGeneration;
  player.destroy();
  const epoch = desktop.capture.epoch();
  captureEpoch = epoch;
  const capture = shellCapture(desktop.capture, epoch);
  captureHosts.set(epoch, capture);
  player.removeAttribute("allowcapture");
  airLaunch = movie.air ?? null;
  const local = movie.sandbox === "localWithFile" || movie.sandbox === "localWithNetwork";
  localMovie = local ? movie.url : null;
  configure({
    capture,
    sandboxType: movie.sandbox,
    // No page here: the SWFs' relative URLs resolve against their own, as Flash's projector did.
    relativeUrls: "movie",
    air: movie.air ? airHosts(movie.air, desktop.air) : null,
    storage: local ? localSaves(defaultStorage()) : null,
  });
  showFailure(null);
  embed(movie.params);
  welcome.hidden = true;
  player.hidden = false;
  updateFit();
  player.load(shownUrl(movie.url)).then(
    () => {
      if (generation === loadGeneration) {
        player.focus();
      }
    },
    (error: unknown) => {
      if (generation !== loadGeneration) {
        return;
      }

      player.hidden = true;
      welcome.hidden = false;
      showFailure(`${movie.name} did not play: ${error instanceof Error ? error.message : error}`);
    },
  );
}

function close(): void {
  loadGeneration++;
  player.destroy();
  player.hidden = true;
  welcome.hidden = false;
  showFailure(null);
}

byId("open").addEventListener("click", () => desktop.openDialog());
byId("open-url").addEventListener("click", () => desktop.openUrlDialog());

// A file dropped anywhere is offered to the shell; the page never navigates to it.
document.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "copy";
  }
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files[0];
  if (file) {
    desktop.openDropped(file);
  }
});

// An open or close while the page starts takes precedence over the startup snapshot.
let started = false;
let pending: OpenedMovie | null | undefined;
desktop.onOpen((movie) => {
  if (started) {
    play(movie);
  } else {
    pending = movie;
  }
});
desktop.onClose(() => {
  if (started) {
    close();
  } else {
    pending = null;
  }
});
const state = await desktop.start();
configure({
  build: state.build ?? undefined,
  apiVersion: state.apiVersion,
  interpolate: state.interpolate,
  bitmapResolution: state.bitmapResolution,
});
if (state.stage3D) {
  // The WebGL2 backend loads when a SWF first asks for a context, so that one that never does
  // starts without waiting for it.
  configure({
    stage3D: {
      load: () =>
        import("./stage3d.js").then(
          (backend) => backend.createStage3D,
          (error) => {
            console.warn(
              "swf2es: Stage3D backend could not be loaded; Context3D unavailable.",
              error,
            );
            throw error;
          },
        ),
    },
  });
}

fitMovie ??= state.fitMovie;
useLibraries(state.libraries);
// Before a movie plays, whose renderer reads them as it is made.
await useRasterThreads(state.rasterThreads);
started = true;
const movie = pending === undefined ? state.movie : pending;
if (movie) {
  play(movie);
}
