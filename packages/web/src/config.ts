// What every player on a page shares, set once: where the compiler and
// the libraries come from, how sockets reach their servers, whether
// compiled code is cached. Each is fetched once a page, on first use.
import { type Codegen, createCodegen } from "@swf2es/codegen";
import {
  type AirApplication,
  type ApiVersionOption,
  airLibrary,
  builtinLibrary,
  type CaptureHost,
  type EncryptedStoreHost,
  type FetchHost,
  type FileHost,
  type FileSystemHost,
  type MemoryUsage,
  type ModuleCache,
  playerglobalLibrary,
  type SharedObjectStorage,
  type SocketHost,
  type WebSocketHost,
} from "@swf2es/player";
import { lazyBrowserCaptureHost } from "@swf2es/player-hosts/capture";
import { indexedDbModuleCache } from "@swf2es/player-hosts/indexeddb";
import { webSocketSecureSocketHost, webSocketSocketHost } from "@swf2es/player-hosts/websocket";
import type { WebWorkerHost } from "@swf2es/player-hosts/workers";
import type { RelativeUrls } from "./attributes.js";
import type { LoadingScreenFactory } from "./loading-screen.js";
import type { Logger, LogLevel, LogLineLevel } from "./logging.js";
import type { Stage3DSurfaceFactory, Stage3DSurfaceLoader } from "./stage3d.js";

/** A flash.net.Socket's host and port, and the WebSocket relay that reaches it, as Ruffle's socketProxy lists them. */
export interface SocketProxy {
  host: string;
  port: number;
  proxyUrl: string;
}

/** An embedder's window that goes full screen: the element in it is to fill it. */
export interface WindowFullScreen {
  /** Enters or leaves full screen. */
  set(fullScreen: boolean): void;
  /**
   * Tells `listener` each time the window has entered or left, the user's
   * doing or a script's; what it gives stops telling.
   */
  onChange(listener: (fullScreen: boolean) => void): () => void;
}

export interface Configuration {
  /**
   * The ABCs a SWF's ActionScript 3 links against, by URL, each in place
   * of the one swf2es ships: avmplus' builtin.abc (builtinLibrary) and a
   * playerglobal (playerglobalLibrary). Either left out is the shipped one.
   */
  libraries?: { builtin?: string; playerglobal?: string };
  /** codegen.wasm's URL: by default what the page's import map gives `@swf2es/codegen/codegen.wasm`. */
  codegen?: string;
  /**
   * Where flash.net.Socket connects: a function from the host and port it
   * asks for to a WebSocket relay's URL, null for none, or a list. A
   * socket with no relay fails as one refused (IOErrorEvent #2031).
   */
  socketProxy?: ((host: string, port: number) => string | null) | SocketProxy[];
  /**
   * Where flash.net.SecureSocket connects, in socketProxy's forms: a relay
   * that is itself the TLS client, which validates the server's certificate
   * and carries the plaintext over wss:// (ws:// only to a loopback host).
   * The SWF sees status "trusted" and no certificate, and its
   * chain-building certificates never reach the relay. With neither this
   * nor a `sockets` host that has `secure`, SecureSocket.isSupported is false.
   */
  secureSocketProxy?: ((host: string, port: number) => string | null) | SocketProxy[];
  /**
   * A host of the embedder's own for flash.net.Socket, in place of
   * socketProxy's and secureSocketProxy's relays, which are then ignored:
   * a desktop app's, which reaches TCP itself.
   */
  sockets?: SocketHost;
  /** Camera/microphone capture: browser consent by default, null disables it. */
  capture?: CaptureHost | null;
  /** Refuse all device capture even when a capture host was supplied. */
  allowCapture?: boolean;
  /**
   * A host of the embedder's own for air.net.WebSocket, in place of the
   * page's WebSocket: a desktop app's, whose page has no network. Null
   * disables air.net.WebSocket.
   */
  webSockets?: WebSocketHost | null;
  /**
   * Allow standalone SWFs auto-promoted to AIR mode to use the page's
   * WebSocket for air.net.WebSocket. Off by default; applications loaded
   * with loadAir() or configured with an explicit webSockets host are
   * unaffected.
   */
  autoAirWebSockets?: boolean;
  fileHost?: FileHost | null;
  /**
   * A fetch of the embedder's own for what the SWFs load, the SWF the
   * element plays among it (its purpose "movie"), in place of the
   * browser's: a desktop app's, which judges each request by Flash's
   * sandboxes and policy files rather than CORS. Where it tells the
   * response's `progress` as it comes (responseBytes reads a Response's
   * body so), the SWF's loads hear of it as they go.
   */
  fetch?: FetchHost;
  /** Takes the policy files a SWF names with Security.loadPolicyFile, for such a fetch. */
  loadPolicyFile?: (url: string) => void;
  /**
   * What flash.system.System reports of memory: none by default, where it
   * reports 0, as before. `browserMemory()` (@swf2es/player) reads
   * Chrome's performance.memory, which counts the whole page's heap, the
   * player's own caches and compiler included, so a SWF that acts once
   * totalMemory passes a mark may act sooner than in Flash.
   */
  memory?: (() => MemoryUsage) | null;
  /**
   * Where the SWFs' local SharedObjects are kept, by key, in place of the
   * page's localStorage: an embedder's own, such as a desktop app's.
   */
  storage?: SharedObjectStorage | null;
  /** Security.sandboxType of the SWFs the element plays next: "remote" by default. */
  sandboxType?: string;
  /**
   * What the SWFs' relative URLs resolve against where an element has no
   * `base` and no `relativeurls` attribute: "page", the page's URL, as
   * Flash Player's plug-in resolved them (the default, for a page that
   * embeds its own SWFs), or "movie", each SWF's own, as its projector
   * did, for a player that re-hosts SWFs from elsewhere, such as the site's
   * or the desktop app's.
   */
  relativeUrls?: RelativeUrls;
  /**
   * Whether the modules the compiler writes are kept in IndexedDB for the
   * page's next visit, which then reads them rather than compiling them:
   * on by default, in at most 64 MiB, the least recently used going first.
   * `{ maxBytes }` keeps them in another size, as a large game's may want
   * (one that is not a positive number is the default); false keeps none,
   * for a page whose storage or consent policy wants that, and holds over
   * every element; an element's `cache="false"` keeps none for its own SWFs
   * alone. A browser that keeps no site data, or a database that fails or
   * is slow to open, is no cache.
   */
  cache?: boolean | { maxBytes?: number };
  /**
   * The API version the SWFs the element plays next run at, where an
   * element has no `apiversion` attribute: "latest", the default, sees
   * every class and member whatever the SWF's version; "root" runs them
   * at the root SWF's, as Flash does, which hides what its version
   * predates (an AIR application stays at the latest); a SWF version, at
   * a root of that version's, for a SWF another root loaded.
   */
  apiVersion?: ApiVersionOption;
  /**
   * Whether SWFs get Stage3D's Context3D: true for the built-in WebGL 2
   * backend, or a surface factory of the page's own, or a loader of one;
   * false, null or absent, none, as Flash with no GPU, its requestContext3D
   * dispatching ErrorEvent #3702 (as does a loader that fails). Dormant till
   * a SWF first calls requestContext3D: the backend is loaded then (the
   * built-in one from the same build), and the stage moves onto a
   * transparent canvas above the context's layers; a SWF that never asks
   * plays as with Stage3D off. Read as each SWF loads.
   */
  stage3D?: boolean | Stage3DSurfaceFactory | Stage3DSurfaceLoader | null;
  /**
   * Whether flash.system.Worker runs a SWF's background workers, each on
   * a Web Worker: on by default, as in Flash; an element's `workers`
   * attribute decides for its own SWFs. Off, Worker.isSupported is false.
   * A shareable ByteArray, a Mutex or a Condition crosses to another
   * worker only on a cross-origin isolated page (docs/workers.md).
   */
  workers?: boolean;
  /**
   * The Web Workers' script: by default @swf2es/player-hosts'
   * dist/thread/player-hosts/web-worker.js beside the module the page
   * loaded @swf2es/player-hosts/workers from, which resolves its imports
   * without the page's import map. One of another origin, as a CDN's,
   * starts through a `blob:` module that imports it.
   */
  workerUrl?: string | URL;
  /**
   * Whether an element shows its "Click to unmute" button over the player
   * while the browser's autoplay rule holds the SWF's sound: on by default;
   * an element's `unmuteprompt` attribute decides for its own SWFs. The
   * element fires `audioblocked` and `audiounblocked` either way.
   */
  unmutePrompt?: boolean;
  /**
   * Whether an element offers its performance meter in its context menu
   * ("Show stats"), and shows it as the viewer last left it there: on
   * by default; an element's `performancemeter` attribute decides for
   * itself. The page may show the meter through `performanceMeter` either way.
   */
  performanceMeter?: boolean;
  /** Experimental. Smooth small 2D movements at up to 30 fps with a second presentation. */
  interpolate?: boolean;
  /**
   * The resolution BitmapData.draw of vector art keeps a bitmap at: "stage",
   * Flash's, a texel a pixel (the default), or "display", the canvas'
   * pixels a stage pixel, while scripts only draw into it, fill it and show
   * it, so that art drawn into a bitmap and scaled up stays sharp (an
   * experiment; RenderViewOptions' `bitmapResolution`).
   */
  bitmapResolution?: "stage" | "display";
  /** Choose between GPU and CPU for BitmapData draws by default. Set "gpu" to force WebGL. */
  drawer?: "gpu" | "auto";
  /**
   * What an element shows over its player while a SWF loads: swf2es's
   * mark and a bar of the SWF's bytes by default (true), nothing (false),
   * or a screen of the page's own, a factory that fills a container for
   * each load and hears its progress. It fades in only once a load has
   * taken a moment, on the SWF's background colour once it is read, and
   * on nothing under wmode="transparent". An element's child in
   * slot="loading-screen" takes the place of either, and its
   * `loadingscreen` attribute decides for itself.
   */
  loadingScreen?: boolean | LoadingScreenFactory;
  /**
   * How much the players write: "off", nothing; "error", what a SWF threw
   * and nothing caught; "warn", also what the player could not do;
   * "info", also the SWFs' trace() (the default); "debug", also each
   * load's steps. A list writes the levels it names and no others, an
   * empty one nothing. A value it does not know is warned of once.
   */
  logLevel?: LogLevel | readonly LogLineLevel[];
  /**
   * Where the lines go, a method a level, a level without one not written:
   * the console by default, info on its log, where a SWF's trace() always
   * went.
   */
  logger?: Logger | null;
  /** The page's build, a short commit or a version, which the context menu's About item names. */
  build?: string;
  /**
   * A full screen of the embedder's own for Stage.displayState, in place
   * of the Fullscreen API on the element: a desktop app's, whose window
   * covers its screen, asked by any SWF and with no user's gesture, as
   * AIR and Flash's projector allow.
   */
  fullScreen?: WindowFullScreen | null;
  /**
   * Play the SWFs the element plays next as an AIR application's, as a
   * desktop app runs one: AIR's library loaded after playerglobal, its API
   * and its application sandbox, with the application the host runs and
   * the file system its File reads, and where its EncryptedLocalStore
   * keeps its items, in memory if not given. Null or absent: as Flash Player's
   * plugin, AIR's API not defined.
   */
  air?: {
    application: AirApplication;
    fileSystem?: FileSystemHost | null;
    encryptedStore?: EncryptedStoreHost | null;
  } | null;
}

let config: Configuration = {};
let codegenModule: Promise<WebAssembly.Module> | null = null;
let libraryBytes: Promise<Uint8Array[]> | null = null;
let moduleCache: ModuleCache | null = null;

/**
 * Set the page's configuration, once, before the first player loads: what
 * is fetched is fetched once with the configuration of then. A second call
 * merges into the first, for a page whose parts each set their own; what
 * was already fetched stays.
 */
export function configure(options: Configuration): void {
  config = { ...config, ...options };
}

/** The configuration in force. */
export function configuration(): Readonly<Configuration> {
  return config;
}

/**
 * A compiler for one player. The page fetches and compiles codegen.wasm
 * once and every player instantiates that module: a Codegen holds one
 * player's domains, which a second player's reset would take over.
 */
export async function codegenForPlayer(): Promise<Codegen> {
  return createCodegen(await compiledCodegen());
}

/** codegen.wasm compiled, once a page. */
async function compiledCodegen(): Promise<WebAssembly.Module> {
  codegenModule ??= (async () => {
    const url = config.codegen ?? import.meta.resolve("@swf2es/codegen/codegen.wasm");
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`swf2es: codegen.wasm: ${response.status} from ${url}`);
    }

    return WebAssembly.compileStreaming(response);
  })();
  // A failed fetch is not kept: the next player tries again.
  return codegenModule.catch((error) => {
    codegenModule = null;
    throw error;
  });
}

/**
 * The Web Workers of one player, whose release (as the player goes) lets
 * the page's workers started ahead go once no player uses them. `ahead`
 * starts some ahead, for a SWF that may start a worker and wait for it at
 * once, as Crossbridge's do; others start one when the SWF asks.
 */
export async function workerHostForPlayer(ahead: boolean): Promise<WebWorkerHost> {
  // Loaded only where a SWF has workers: a page's import map that names no
  // @swf2es/player-hosts/workers still loads the element.
  const { webWorkerHost } = await import("@swf2es/player-hosts/workers");
  return webWorkerHost({
    codegen: await compiledCodegen(),
    url: config.workerUrl,
    spares: ahead ? undefined : 0,
  });
}

/** The libraries a player loads: builtin and playerglobal, and AIR's after them for an AIR application (`air`). */
export async function playerLibraries(air: boolean): Promise<Uint8Array[]> {
  const abcs = await libraries();
  return air ? [...abcs, airLibrary] : abcs;
}

/**
 * builtin.abc and playerglobal: the shipped ones, or those configured,
 * fetched once a page; every player reads the same bytes.
 */
function libraries(): Promise<Uint8Array[]> {
  const urls = config.libraries ?? {};
  libraryBytes ??= Promise.all(
    [
      [urls.builtin, builtinLibrary] as const,
      [urls.playerglobal, playerglobalLibrary] as const,
    ].map(async ([url, shipped]) => {
      if (url === undefined) {
        return shipped;
      }

      const response = await fetch(url);
      // A missing one would reach codegen as an empty ABC, refused as if the SWF's.
      if (!response.ok) {
        throw new Error(`swf2es: ${response.status} for the library at ${url}`);
      }

      return new Uint8Array(await response.arrayBuffer());
    }),
  ).catch((error) => {
    libraryBytes = null;
    throw error;
  });

  return libraryBytes;
}

/** A socketProxy or secureSocketProxy as a function, null where no relay serves. */
function relayUrls(
  proxy: NonNullable<Configuration["socketProxy"]>,
): (host: string, port: number) => string | null {
  if (typeof proxy === "function") {
    // Any falsy answer, as an embedder's undefined or "", is no relay.
    return (host, port) => proxy(host, port) || null;
  }

  return (host, port) => proxy.find((p) => p.host === host && p.port === port)?.proxyUrl || null;
}

/** flash.net.Socket's host: the embedder's, through the configured relays, or none. */
export function socketHost(): SocketHost | undefined {
  if (config.sockets) {
    return config.sockets;
  }

  const plain = config.socketProxy;
  const secure = config.secureSocketProxy;
  if (!plain && !secure) {
    return undefined;
  }

  const urlFor = plain ? relayUrls(plain) : () => null;
  const relay = webSocketSocketHost((host, port) => urlFor(host, port) ?? "");
  return {
    secure: secure ? webSocketSecureSocketHost(relayUrls(secure)) : undefined,
    connect(host, port, events) {
      if (urlFor(host, port) === null) {
        // Refused, as Flash reports a connection no server took.
        queueMicrotask(() => events.error("Error #2031: Socket Error."));
        return { send() {}, close() {} };
      }

      return relay.connect(host, port, events);
    },
  };
}

/**
 * The module cache's size where `cache` gives none: less than the 256 MiB
 * of indexedDbModuleCache's own default, as it fills a visitor's browser
 * unasked; a large application's main module is some 16 MiB.
 */
const CACHE_BYTES = 64 * 1024 * 1024;

/**
 * What Scripting is given for `cache`: one IndexedDB module cache, shared
 * by every player on the page, which starts opening its database when
 * first asked for. A player whose element says no (`allowed` false, its
 * `cache="false"`) gets none and leaves the database unmade, the others
 * keeping theirs.
 */
export function moduleCacheOptions(allowed: boolean): { moduleCache?: ModuleCache } {
  const cache = config.cache ?? true;
  if (!allowed || cache === false || !hasIndexedDb()) {
    return {};
  }

  const asked = typeof cache === "object" ? cache.maxBytes : undefined;
  // NaN, 0 or less would evict every other module at each write.
  moduleCache ??= indexedDbModuleCache({
    maxBytes: asked !== undefined && asked > 0 ? asked : CACHE_BYTES,
  });
  return { moduleCache };
}

/** Whether the page has IndexedDB, which a browser that blocks site data may answer by throwing. */
function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

/**
 * The capture host: the browser's by default, which reads the devices only
 * once a SWF names Camera or Microphone (Scripting.prepareCapture).
 */
export function captureHost(allowed: boolean): CaptureHost | null {
  const config = configuration();
  if (!allowed || config.allowCapture === false) {
    return null;
  }

  return config.capture === undefined ? lazyBrowserCaptureHost() : config.capture;
}
