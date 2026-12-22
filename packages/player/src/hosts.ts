// What a host may give the player in place of the browser's: where a SWF's
// navigateToURL goes, where its SharedObjects are kept, and the system
// Capabilities reports; with the browser's defaults for each. Then what
// only a host can give, with no default here: ExternalInterface's page, a
// renderer's draws, fetches, sockets and the threads workers run on.
import type { avm2 } from "@swf2es/runtime";
import type { BitmapStore } from "./bitmap/bitmap.js";
import type { ColorTransformValues } from "./bitmap/composite.js";
import type { Certificate } from "./certificates.js";
import type { DisplayObject } from "./display/display.js";
import type { VideoPicture } from "./media/video.js";
import type { FromWorker, ToWorker, WorkerInit } from "./workers/protocol.js";

const textDecoder = new TextDecoder();

type Value = avm2.Value;

/**
 * Opens the page a request asks for in the browser window or frame named,
 * "_self", "_blank", "_parent", "_top" or a name of the page's; null asks
 * for a new window, as Flash's does when no window is given.
 */
export type Navigate = (request: FetchRequest, window: string | null) => void;

/** Targets that would replace the player's own page or a frame around it. */
const IN_PLACE = new Set(["_self", "_parent", "_top", ""]);

/**
 * The browser's navigation, deliberately conservative, as a SWF is not to
 * be trusted by the page that embeds it: only an http: or https: URL opens,
 * so a javascript: one cannot run in the embedding page; a target that
 * would replace the page or a frame around it is refused, as Ruffle's web
 * navigator refuses it without script access; and every other target opens
 * a new window, since a name reaches the window or frame of that name,
 * noopener or not, so a SWF cannot reuse a window it named. A GET opens in
 * window.open without an opener; a POST is a form submitted to a new
 * window, the only way a browser posts into one, its body read as form
 * data. A host that trusts its SWFs further gives a navigate of its own.
 * Null where there is no window to open, as in node.
 */
export function browserNavigate(): Navigate | null {
  if (typeof globalThis.open !== "function" || typeof document === "undefined") {
    return null;
  }

  return (request, window) => {
    if (window !== null && IN_PLACE.has(window.toLowerCase())) {
      return;
    }

    let url: URL;
    try {
      url = new URL(request.url, globalThis.location?.href);
    } catch {
      return;
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return;
    }

    if (request.method.toUpperCase() !== "POST" || !request.body) {
      globalThis.open(url.href, "_blank", "noopener");
      return;
    }

    if (!document.body) {
      return;
    }

    const form = document.createElement("form");
    form.method = "POST";
    form.action = url.href;
    form.target = "_blank";
    form.rel = "noopener";
    form.style.display = "none";
    for (const [name, value] of new URLSearchParams(textDecoder.decode(request.body))) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.append(input);
    }

    document.body.append(form);
    form.submit();
    form.remove();
  };
}

/**
 * Where the host keeps shared objects' bytes, by key: the browser's
 * localStorage by default, else memory. Each is a .sol file as Flash writes
 * it, under `host/path/name` (`#secure` after a secure one's); an AMF3 file,
 * AS3's, under that key and AMF3_KEY. An AMF3 file under the key alone is
 * one swf2es 0.1.16 or earlier wrote, each value with AMF3 tables of its
 * own where Flash shares one writer's: it is read so, and moved on its next
 * write. Some values are empty, as the `#migrated` marker an AVM1 child's
 * save is given (docs/architecture/services.md): `get` gives one back as an
 * empty array, never null.
 */
export interface SharedObjectStorage {
  get(key: string): Uint8Array | null;
  set(key: string, bytes: Uint8Array): void;
  remove(key: string): void;
}

/**
 * The default storage: localStorage, base64 under a prefix, where the host
 * has it and lets it be read; memory otherwise. localStorage is first reached
 * when a SWF first uses a shared object, since merely reading it can throw
 * (a SecurityError where site data is blocked). A write it refuses, a full
 * quota say, throws, which flush reports as Error #2130.
 */
export function defaultStorage(): SharedObjectStorage {
  const memory = new Map<string, Uint8Array>();
  const inMemory: SharedObjectStorage = {
    get: (key) => memory.get(key) ?? null,
    set: (key, bytes) => {
      memory.set(key, bytes.slice());
    },
    remove: (key) => {
      memory.delete(key);
    },
  };
  let chosen: SharedObjectStorage | undefined;
  const storage = (): SharedObjectStorage => {
    if (!chosen) {
      let local: Storage | undefined;
      try {
        local = (globalThis as { localStorage?: Storage }).localStorage;
        local?.getItem(PREFIX);
      } catch {
        local = undefined;
      }

      chosen = local ? localStorageOf(local) : inMemory;
    }

    return chosen;
  };

  return {
    get: (key) => storage().get(key),
    set: (key, bytes) => storage().set(key, bytes),
    remove: (key) => storage().remove(key),
  };
}

/** What an AMF3 .sol file's key ends with (SharedObjectStorage). */
export const AMF3_KEY = "#amf3";

/**
 * The path getLocal keeps a shared object under for a SWF whose own path is
 * `own`, given `path`, or null where Flash refuses it. As Flash Player 32
 * has it, in both AVMs: "/", a directory above the SWF or its own path, a
 * slash at the start implied and one at the end dropped ("tmp/" is
 * "/tmp", the same file), never an empty one or one with "//" in it.
 */
export function sharedObjectPath(own: string, path: string): string | null {
  if (path === "" || path.includes("//")) {
    return null;
  }

  let normal = path.startsWith("/") ? path : `/${path}`;
  if (normal.length > 1 && normal.endsWith("/")) {
    normal = normal.slice(0, -1);
  }

  if (normal === own || normal === "/" || own.startsWith(`${normal}/`)) {
    return normal;
  }

  return null;
}

const PREFIX = "swf2es:so:";

function localStorageOf(local: Storage): SharedObjectStorage {
  return {
    get: (key) => {
      const text = local.getItem(PREFIX + key);
      return text === null ? null : Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    },
    set: (key, bytes) => {
      // In chunks: one String.fromCharCode of every byte overflows the stack.
      const parts: string[] = [];
      for (let i = 0; i < bytes.length; i += 0x2000) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x2000)));
      }

      local.setItem(PREFIX + key, btoa(parts.join("")));
    },
    remove: (key) => local.removeItem(PREFIX + key),
  };
}

/** What Capabilities reports of the system the player runs on. */
export interface PlatformCapabilities {
  /** "Windows 10", "Mac OS 10.15.7", "Linux"... */
  os: string;
  /** "Adobe Windows", "Adobe Macintosh" or "Adobe Linux". */
  manufacturer: string;
  /** The platform and the player's version: "WIN 32,0,0,465". */
  version: string;
  /** A language code: "en", or with its country for Chinese and Portuguese ("zh-CN"). */
  language: string;
  /** The user's locale, as a BCP 47 tag: flash.globalization's default. */
  locale: string;
  /** "PlugIn", "ActiveX", "StandAlone", "External" or "Desktop". */
  playerType: string;
}

/** The platform as the host's browser reports it, a Linux plugin's where it has none. */
export function platformCapabilities(): PlatformCapabilities {
  const navigator = (globalThis as { navigator?: { userAgent?: string; language?: string } })
    .navigator;
  const agent = navigator?.userAgent ?? "";
  const mac = /Mac OS X (\d+)[._](\d+)(?:[._](\d+))?/.exec(agent);
  const [os, manufacturer, platform] = /Windows/.test(agent)
    ? ["Windows 10", "Adobe Windows", "WIN"]
    : mac
      ? [`Mac OS ${mac[1]}.${mac[2]}${mac[3] ? `.${mac[3]}` : ""}`, "Adobe Macintosh", "MAC"]
      : ["Linux", "Adobe Linux", "LNX"];
  // Flash gives the country only where the language needs it.
  const tag = navigator?.language ?? new Intl.DateTimeFormat().resolvedOptions().locale;
  const [lang, country] = tag.split("-");
  const language = (lang === "zh" || lang === "pt") && country ? `${lang}-${country}` : lang;
  return {
    os,
    manufacturer,
    version: `${platform} 32,0,0,465`,
    language,
    locale: tag,
    playerType: "PlugIn",
  };
}

/** The screen as the host's browser reports it, `given` taking the place of what it gives. */
export function screenCapabilities(given: Partial<ScreenCapabilities> = {}): ScreenCapabilities {
  return {
    screenResolutionX:
      given.screenResolutionX ?? (typeof screen === "undefined" ? 0 : screen.width),
    screenResolutionY:
      given.screenResolutionY ?? (typeof screen === "undefined" ? 0 : screen.height),
    pixelAspectRatio: given.pixelAspectRatio ?? 1,
    screenDPI: given.screenDPI ?? 72,
  };
}

/** The capabilities as Flash sends them to a server: its fields' codes, URL-encoded, in its order. */
export function serverString(
  p: PlatformCapabilities,
  sc: ScreenCapabilities,
  debug: boolean,
): string {
  const fields: [string, string][] = [
    ["A", "t"],
    ["SA", "t"],
    ["SV", "t"],
    ["EV", "t"],
    ["MP3", "t"],
    ["AE", "t"],
    ["VE", "t"],
    ["ACC", "t"],
    ["PR", "t"],
    ["SP", "f"],
    ["SB", "f"],
    ["DEB", debug ? "t" : "f"],
    ["V", p.version],
    ["M", p.manufacturer],
    ["R", `${sc.screenResolutionX}x${sc.screenResolutionY}`],
    ["COL", "color"],
    ["AR", String(sc.pixelAspectRatio)],
    ["OS", p.os],
    ["ARCH", "x86"],
    ["L", p.language],
    ["IME", "t"],
    ["PR32", "t"],
    ["PR64", "t"],
    ["PT", p.playerType],
    ["AVD", "f"],
    ["LFD", "t"],
    ["WD", "f"],
    ["TLS", "t"],
    ["ML", "5.1"],
    ["DP", String(sc.screenDPI)],
  ];
  return fields.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
}

/** How many touches the browser's screen takes at once, as Multitouch.maxTouchPoints reports; 0 without a browser. */
export function hostTouchPoints(): number {
  const navigator = (globalThis as { navigator?: { maxTouchPoints?: number } }).navigator;
  return navigator?.maxTouchPoints ?? 0;
}

/**
 * The memory flash.system.System reports, in bytes: `total` in use by the
 * player for the SWFs (totalMemory, totalMemoryNumber), `free` held and
 * not in use (freeMemory), `private` the whole process's (privateMemory).
 */
export interface MemoryUsage {
  total: number;
  free: number;
  private: number;
}

/**
 * The page's memory as the browser tells it, where it does (Chrome's
 * performance.memory): the JavaScript heap in use as `total`, the heap
 * held and not in use as `free`, and the whole heap as `private`, as no
 * page sees its process's. Null elsewhere, where System reports 0. Chrome
 * rounds the values and updates them only now and then. A host's choice,
 * not the default: the heap is the whole page's, the player's caches and
 * compiler among it, more than the SWF's own that Flash counted.
 */
export function browserMemory(): (() => MemoryUsage) | null {
  type Heap = { usedJSHeapSize: number; totalJSHeapSize: number };
  const performance = (globalThis as { performance?: { memory?: Heap } }).performance;
  if (typeof performance?.memory?.usedJSHeapSize !== "number") {
    return null;
  }

  return () => {
    const heap = performance.memory as Heap;
    return {
      total: heap.usedJSHeapSize,
      free: Math.max(0, heap.totalJSHeapSize - heap.usedJSHeapSize),
      private: heap.totalJSHeapSize,
    };
  };
}

/** The host side of playerglobal's synchronous ExternalInterface protocol. */
export interface ExternalInterfaceHost {
  /**
   * JavaScript source from playerglobal; the host decides whether to
   * evaluate it, null declining. A host without it evaluates none, and
   * AVM1's calls then go as XML without being written as JavaScript.
   */
  evalJS?(source: string): string | null;
  /** An XML invocation when evalJS declined the call. */
  callOut(request: string): string | null;
  /**
   * The SWF's callback `name`, playerglobal's wrapper of its closure, or
   * null as it is removed. Called with `args`, AVM2 values, the closure
   * gets them as they are and the result is JavaScript source (_toJS);
   * with null, `request` is an XML invocation, as Flash's plug-in sends
   * one, whose arguments playerglobal converts, and the result is XML
   * (_toXML) for a `returntype="xml"` request: a host needs no eval.
   */
  addCallback(
    name: string,
    callback: ((request: string, args: Value[] | null) => Value) | null,
  ): void;
  objectID?: string | null;
  /**
   * Whether the SWF at `url`, whose code is calling, may use the bridge, as
   * Flash checked allowScriptAccess against the calling SWF's domain, not
   * the main one's; one it refuses finds ExternalInterface unavailable.
   * Where the caller cannot be told, as from a timer, it is asked for every
   * loaded SWF, and all must be allowed. Every SWF may where this is left out.
   */
  allows?(url: string): boolean;
}

/** Screen values reported by flash.system.Capabilities, captured when the player starts. */
export interface ScreenCapabilities {
  screenResolutionX: number;
  screenResolutionY: number;
  pixelAspectRatio: number;
  screenDPI: number;
}

/**
 * The host's full screen, which Stage.displayState asks for: a window that
 * covers its screen, or a page's element under the Fullscreen API. A script
 * that asks is answered at once, as Flash answers it: the stage is in full
 * screen when its setter returns, or the setter throws. What happens
 * without a script, the user's Esc or a request the system then turns
 * down, the host tells the player (Scripting.fullScreen.hostChanged).
 * Without a host, displayState stays "normal".
 */
export interface FullScreenHost {
  /**
   * Whether the embedding lets its SWFs go full screen, and with the keys
   * (`interactive`): Flash Player's allowFullScreen and
   * allowFullScreenInteractive, which Stage.allowsFullScreen and
   * allowsFullScreenInteractive read.
   */
  allowed(interactive: boolean): boolean;
  /**
   * Goes full screen; false where it may not now, as Flash Player
   * refuses outside a user's click or key (SecurityError #2152).
   */
  request(interactive: boolean): boolean;
  /** Leaves full screen. */
  exit(): void;
}

type Affine = { a: number; b: number; c: number; d: number; tx: number; ty: number };

/** A renderer's part in BitmapData.draw of a display object. */
export interface Drawer {
  /** `o` through `m` into a w x h texture at `samples` a side, read back as premultiplied ARGB. */
  snapshot(
    o: DisplayObject,
    m: Affine,
    width: number,
    height: number,
    samples: number,
  ): Uint32Array;
  /**
   * `o` the same, composited source over into `store` at (x, y), left on
   * the GPU until read where drawn there. False if nothing was drawn.
   */
  drawInto(
    store: BitmapStore,
    o: DisplayObject,
    m: Affine,
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
  ): boolean;
  /**
   * `o` the same, tinted by `ct` as BitmapData.draw's colour transform tints
   * it, then composited source over into `store` at (x, y), left where
   * drawn as `drawInto`'s is. False if nothing was drawn: the caller then
   * tints a snapshot. A drawer without it has every tinted draw snapshot.
   */
  drawTinted?(
    store: BitmapStore,
    o: DisplayObject,
    m: Affine,
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    ct: ColorTransformValues,
  ): boolean;
  /**
   * `o` the same, tinted by `ct` where given, then composited into `store`
   * at (x, y) in a blend mode other than normal, as `drawBitmap` composites
   * a drawing's snapshot, left where drawn as `drawInto`'s is. False if
   * nothing was drawn, as where a script reads the pixels and the drawer
   * would sooner have a snapshot: the caller then composites one. A drawer without
   * it has every such draw snapshot.
   */
  drawBlended?(
    store: BitmapStore,
    o: DisplayObject,
    m: Affine,
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    ct: ColorTransformValues | null,
    blend: string,
  ): boolean;
  /**
   * The caller composited `pixels` of a snapshot in `ms` in a blend mode that
   * `drawBlended` left it: what a drawer that chooses goes by, if it does.
   */
  snapshotComposited?(pixels: number, ms: number): void;
  /**
   * Whether the renderer follows draws into stores (`drawn`): where it keeps
   * them at the display's resolution too (RenderViewOptions' `bitmapResolution`).
   */
  readonly displayDraws?: boolean;
  /**
   * `o` drawn into `store` as `drawInto` takes it, by whichever way it went:
   * `plain` where it went source over with no colour transform but one that
   * changes nothing; `before`, the store's version before, and `solid` the
   * colour it was all of then, or null.
   */
  drawn?(
    store: BitmapStore,
    o: DisplayObject,
    m: Affine,
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    plain: boolean,
    before: number,
    solid: number | null,
  ): void;
  /**
   * A frame played by a player that draws with it, told once a frame: for a
   * drawer that draws no stage frames, as the CPU drawer
   * (`@swf2es/player/cpu`), to let go of what it holds idle.
   */
  frame?(): void;
}

/**
 * A host request's bytes and transport result; a local file reports status
 * 0. No bytes is a failed load: nothing answered, or its status told an
 * error and the request did not ask for such a response's body (`errorBody`).
 */
export interface FetchResult {
  bytes: Uint8Array | null;
  status: number;
  headers: readonly (readonly [name: string, value: string])[];
  /** Set for `file:` URLs: Flash reports status 0 and leaves the URL out of #2032. */
  local?: boolean;
  /** The URL the bytes came from, after any redirect, where it differs from the one asked for. */
  url?: string;
}

/**
 * What a request is for, as Flash's security model tells them apart: a
 * Loader's or a Sound's "content", which Flash let a SWF load from any
 * domain to display or play; a URLLoader's or URLStream's "data", which it
 * let a SWF read from another domain only as that domain's policy file
 * allowed; sendToURL's "send", whose response no one reads; and "movie",
 * the SWF an embedding plays, which the player never asks for itself.
 */
export type FetchPurpose = "movie" | "content" | "data" | "send";

/** The request the player asks its host to send. */
export interface FetchRequest {
  url: string;
  method: string;
  headers: readonly (readonly [name: string, value: string])[];
  body: Uint8Array | null;
  /** What it is for, for a host that judges requests as Flash did; a browser's fetch ignores it. */
  purpose?: FetchPurpose;
  /**
   * Whether the body of a response that tells an HTTP error (a status of
   * 400 or more) is wanted, as the result's bytes: an AIR application's
   * URLLoader and URLStream read it and complete, where Flash Player's
   * fail. Without it, and from a host that does not know it, such a
   * response has no bytes.
   */
  errorBody?: boolean;
}

/**
 * What a host that reads a response's body as it comes tells of it, before
 * the FetchResult that has all of it: `open` once, as the head comes, with
 * what the result will have but its bytes, and the length its headers tell
 * (0 where they tell none, or where the body comes decoded from another
 * length); then `data` for each piece of the body in order, which together
 * are the result's bytes. A host tells nothing of a response whose body it
 * does not read. Flash told a load's progress at each read from the
 * network, and so do the loads here; a host that tells none of it has the
 * body told as come at once.
 */
export interface FetchProgress {
  open(head: Omit<FetchResult, "bytes">, total: number): void;
  data(chunk: Uint8Array): void;
}

/** The host's fetch of what a SWF loads, `progress` told of the response as it comes where given. */
export type FetchHost = (
  request: FetchRequest,
  signal: AbortSignal,
  progress?: FetchProgress,
) => Promise<FetchResult>;

/** A TCP connection supplied by the embedding host. */
export interface SocketTransport {
  send(bytes: Uint8Array): void;
  close(): void;
}

/** A connection's ends, as Socket's localAddress, localPort, remoteAddress and remotePort read them. */
export interface SocketEndpoints {
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
}

/** Transport notifications; the player delivers them to ActionScript on a frame. */
export interface SocketEvents {
  /** Opened, with its ends where the host knows them: a relay's are not the script's to see. */
  open(endpoints?: SocketEndpoints): void;
  /**
   * Bytes that came. `owned`: they are the player's from now on, the host
   * never writing to them again; otherwise the player copies them before
   * it returns, so a host may read into one buffer over and over.
   */
  data(bytes: Uint8Array, owned?: boolean): void;
  close(): void;
  error(message: string): void;
}

/** How a connection is made, as the script asked before it connected. */
export interface SocketOptions {
  /**
   * Whether small writes go at once (TCP_NODELAY), as AIR's
   * Socket.tcpNoDelay was when connect() was called; absent where the
   * script never set it, for the host's own default. A host may ignore it.
   */
  noDelay?: boolean;
}

export interface SocketHost {
  /** Absent on a page's plain relays; a relay that is itself the TLS client may provide it. */
  secure?: SecureSocketHost;
  connect(
    host: string,
    port: number,
    events: SocketEvents,
    options?: SocketOptions,
  ): SocketTransport;
}

export type CertificateStatus =
  | "unknown"
  | "trusted"
  | "untrustedSigners"
  | "principalMismatch"
  | "expired"
  | "notYetValid"
  | "revoked"
  | "invalidChain"
  | "invalid";

export interface SocketCertificate {
  encoded: Uint8Array;
  trusted: boolean;
}

export interface SecureSocketOptions extends SocketOptions {
  /** Per socket, never a change to the process or operating system's trust store. */
  certificates: readonly SocketCertificate[];
  timeout: number;
}

export interface SecureSocketEvents extends SocketEvents {
  /** The validation result, before open or error; an unsuccessful handshake may have no certificate. */
  certificate(status: CertificateStatus, certificate: Certificate | null): void;
  /** AIR 51's self-signed leaf exception. Refuse unless the application explicitly accepts it. */
  certificateError?(proceed: (accepted: boolean) => void): void;
}

export interface SecureSocketHost {
  /** Synchronous DER validation for addBinaryChainBuildingCertificate's ArgumentError. */
  isCertificate(bytes: Uint8Array): boolean;
  connect(
    host: string,
    port: number,
    events: SecureSocketEvents,
    options: SecureSocketOptions,
  ): SocketTransport;
}

/** A window's place and size on the screen, in pixels, its frame included. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * An AIR application's window, which Stage.nativeWindow reads and moves:
 * its bounds take the frame in, as AIR's do. What it has no setter for
 * stays as it is, as a window manager may refuse a size or a state.
 */
export interface AirWindow {
  bounds(): WindowBounds;
  setBounds?(bounds: WindowBounds): void;
  title(): string;
  setTitle?(title: string): void;
  /** NativeWindowDisplayState's: "normal", "maximized" or "minimized". */
  displayState(): string;
  minimize?(): void;
  maximize?(): void;
  restore?(): void;
  /** Whether it has the focus, as NativeWindow.active. */
  active(): boolean;
  activate?(): void;
  visible(): boolean;
  setVisible?(visible: boolean): void;
  close?(): void;
  /** Where the stage's corner is on the screen, the frame's border and title bar from the window's. */
  stageOffset(): { x: number; y: number };
}

/**
 * One of the host's screens, as flash.display.Screen reads it: its bounds
 * on the desktop the windows' bounds are on, the part of it a window may
 * fill (past a task bar, a menu bar or a dock), and its colours' bits as
 * the host counts them: a browser's 24 for true colour is AIR's 32, which
 * Screen.colorDepth gives for it.
 */
export interface AirScreen {
  bounds: WindowBounds;
  visibleBounds: WindowBounds;
  colorDepth: number;
  /** Whether it is Screen.mainScreen; the first one where none says so. */
  main?: boolean;
}

/**
 * What an AIR application's host gives NativeApplication: the descriptor
 * it was launched from, the launch's arguments, which its InvokeEvent
 * carries, its one window, and the screens it may be on.
 */
export interface AirApplication {
  /** The application descriptor's XML, as applicationDescriptor gives it, and its id. */
  descriptor: string;
  id: string;
  /** What followed the descriptor on the command line, as adl's `--` passes it. */
  arguments: readonly string[];
  /** The directory it was launched from, a native path: InvokeEvent's currentDirectory. */
  currentDirectory?: string | null;
  window?: AirWindow | null;
  /** The screens as they are now; a host without them has one, of the screen capabilities' size. */
  screens?(): readonly AirScreen[];
  /** NativeApplication.exit's code; a host without it stops nothing. */
  exit?(code: number): void;
}

/** What is at a path on the host's file system, as flash.filesystem.File reads it. */
export interface FileStat {
  directory: boolean;
  /** In bytes; 0 for a directory. */
  size: number;
  /** When it was last changed and when it was made, in ms since 1970. */
  modified: number;
  created: number;
  hidden?: boolean;
  symbolicLink?: boolean;
}

/**
 * The host's file system, as an AIR application's flash.filesystem.File
 * sees it: synchronous, as File's properties are, its paths native and
 * absolute. The directories are those AIR names, its application's (where
 * its descriptor is) and the application's storage among them.
 */
export interface FileSystemHost {
  /** The system's separator: "/", or "\\" on Windows. */
  readonly separator: string;
  readonly directories: {
    application: string;
    applicationStorage: string;
    user: string;
    documents: string;
    desktop: string;
    cache?: string;
  };
  /** What is at `path`, or null where nothing is. */
  stat(path: string): FileStat | null;
  /** The names in the directory at `path`, or null where it is none. */
  list(path: string): string[] | null;
  /**
   * The bytes of the file at `path`, read at once, as FileStream's open
   * reads it; null where none can be read. Without it, FileStream finds
   * nothing to read.
   */
  read?(path: string): Uint8Array | null;
  /**
   * Writes `bytes` into the file at `path` from `offset`, then makes the
   * file `length` bytes long, cut short or filled with zeros: FileStream's
   * writes as they reach the file. A file not there is made, and the
   * directories it is in. False where it cannot be written. Without it,
   * the file system is read-only, and what writes fails as on a disk that
   * refuses it (IOError 3001).
   */
  write?(path: string, bytes: Uint8Array, offset: number, length: number): boolean;
  /** Makes the directory at `path`, and those it is in; false where it cannot. */
  createDirectory?(path: string): boolean;
  /** Removes the file or the directory at `path`, with all in it; false where it cannot. */
  remove?(path: string): boolean;
  /**
   * Moves what is at `from` to `to`, where nothing is, making the
   * directories `to` is in; false where it cannot. Without it, File's
   * moveTo copies and removes.
   */
  move?(from: string, to: string): boolean;
}

/**
 * An AIR application's EncryptedLocalStore, as the host keeps it: its
 * items' bytes by name, for the next time it runs, encrypted where the
 * host can. Synchronous, as the class's methods are.
 */
export interface EncryptedStoreHost {
  /** The bytes kept as `name`; null for none. */
  getItem(name: string): Uint8Array | null;
  setItem(name: string, bytes: Uint8Array): void;
  removeItem(name: string): void;
  /** Every item gone. */
  reset(): void;
}

/** An EncryptedLocalStore of an application's items held in memory, for as long as it plays. */
export function memoryStore(): EncryptedStoreHost {
  const items = new Map<string, Uint8Array>();
  return {
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, bytes) => {
      items.set(name, bytes);
    },
    removeItem: (name) => {
      items.delete(name);
    },
    reset: () => items.clear(),
  };
}

/** A WebSocket client connection opened by the host for air.net.WebSocket. */
export interface WebSocketTransport {
  /** A text message as a string, a binary one as bytes. */
  send(data: string | Uint8Array): void;
  /** A close frame with `code`, 1000 or 3000 to 4999, or with none. */
  close(code?: number): void;
  /**
   * A frame of `opcode` with `payload` as it is, where the host sends
   * frames as AIR does, as the desktop app's does and a browser's cannot:
   * text (1) with its bytes unchecked, binary (2), close (8) with the
   * payload's code and reason, ping (9) and pong (10). Where there is one,
   * the natives send those opcodes through it in place of send and close.
   */
  frame?(opcode: number, payload: Uint8Array): void;
}

/** How a connection failed, where the host can tell (WebSocketEvents.error). */
export type WebSocketFailure = "handshake" | "subprotocol";

/** What befalls the connection; the player delivers each to ActionScript on a frame. */
export interface WebSocketEvents {
  /** The handshake is done; the subprotocol the server chose, or "". */
  open(protocol: string): void;
  /**
   * A text message as a string, or as its bytes, as AIR keeps them, with
   * `text` true; a binary one as bytes.
   */
  message(data: string | Uint8Array, text?: boolean): void;
  /** The connection has closed: the close frame's code, 1005 for a frame without one, 1006 for none. */
  close(code: number): void;
  /**
   * The connection or its handshake failed; after open, a close follows.
   * `failure` says how where the host can tell: "handshake" for a server
   * reached that refused the handshake, "subprotocol" for one that chose a
   * subprotocol not offered; without it, no server was reached.
   */
  error(failure?: WebSocketFailure): void;
  /**
   * The server's certificate is self-signed, which AIR leaves the
   * application to accept, by preventing the default of its
   * certificateError: `proceed` is told whether it did, and the host goes
   * on with the connection or fails it. A host that never asks fails it.
   */
  certificateError(proceed: (accepted: boolean) => void): void;
}

export interface WebSocketHost {
  /** Opens `url`, offering `protocols`; may throw as the WebSocket constructor does. */
  connect(url: string, protocols: string[], events: WebSocketEvents): WebSocketTransport;
}

/** The global WebSocket's client, a browser's or node's; null where there is none. */
export function globalWebSocketHost(): WebSocketHost | null {
  const Client = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
  if (typeof Client !== "function") {
    return null;
  }

  return {
    connect(url, protocols, events) {
      const socket = new Client(url, protocols);
      socket.binaryType = "arraybuffer";
      socket.addEventListener("open", () => events.open(socket.protocol));
      socket.addEventListener("message", ({ data }) => {
        events.message(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
      });
      socket.addEventListener("close", ({ code }) => events.close(code));
      socket.addEventListener("error", () => events.error());

      return {
        // The natives send bytes of their own, never a view of a shared buffer.
        send: (data) => socket.send(data as string | Uint8Array<ArrayBuffer>),
        close: (code) => socket.close(code),
      };
    },
  };
}

/**
 * A module as a ModuleCache keeps it: its source, what compiling it fixed
 * in the compiler's domain (Codegen.compileModuleLogged), which the player
 * replays in place of compiling it, and the two's lengths, which it checks.
 * An AVM1 SWF's module fixes nothing there: its log is "", of length 0.
 */
export interface CachedModule {
  module: string;
  log: string;
  lengths: [module: number, log: number];
  /**
   * An absolute URL to import the module from, as an ES module, in place
   * of evaluating `module`, which is then not read: for a page whose
   * Content-Security-Policy refuses 'unsafe-eval'. A document keeps what
   * it imports for as long as it lives.
   */
  url?: string;
}

/**
 * Where a host keeps the modules the compiler wrote, across page loads, so
 * that a SWF loaded again is not compiled again (see Code). Keys name the
 * compiler by the identity its codegen.wasm was stamped with, and a
 * compiler without one uses no cache. Each call may fail or answer
 * nothing; the player then compiles, as without one.
 */
export interface ModuleCache {
  /**
   * The smallest ABC, in bytes, whose module the player asks this cache
   * for; 8 KB by default, below which a key, a read and a replay cost
   * about what a compile does. A cache that holds modules compiled ahead
   * of time asks for every one, so that none is compiled.
   */
  readonly minBytes?: number;
  /**
   * Whether it may hold AVM1 modules, as the swf2es command's
   * (precompiledModules): only then does the player hash an AVM1 SWF to
   * ask for its module. The player never stores one, so a cache of what it
   * compiled has none.
   */
  readonly holdsAvm1?: boolean;
  /** The module stored under `key`, if any. */
  get(key: string): Promise<CachedModule | undefined>;
  /** Store `entry` under `key`; a store that is full may evict others, or refuse it. */
  put(key: string, entry: CachedModule): Promise<void>;
  /**
   * Let go of what is stored under `key`, as a module that loaded part of
   * itself and failed; `entry`, where given, is the one this cache's get
   * answered that the player could not use, as a chain of caches needs to
   * tell which of its members gave it.
   */
  delete(key: string, entry?: CachedModule): Promise<void>;
}

/** What goes to or comes from the system's clipboard: text, and HTML where there is some. */
export interface ClipboardText {
  text: string;
  html?: string;
}

/**
 * The system's clipboard, written outside a copy event: what a script
 * puts there with System.setClipboard or Clipboard.setData in a mouse or
 * key handler. A copy or cut event the host binds (bindKeyboard) carries
 * its own data, and a paste brings the clipboard's with it, so nothing
 * here reads, as Flash read only in a paste.
 */
export interface ClipboardHost {
  /** Puts `data` on the clipboard; may fail quietly, as a browser refuses it without a user's gesture. */
  write(data: ClipboardText): void;
}

/**
 * The browser's async Clipboard API, which writes during a user's gesture
 * without asking; HTML only where ClipboardItem takes it, else the text
 * alone. Null where there is none, as in node.
 */
export function browserClipboard(): ClipboardHost | null {
  const clipboard = (globalThis as { navigator?: { clipboard?: Clipboard } }).navigator?.clipboard;
  if (!clipboard || typeof clipboard.writeText !== "function") {
    return null;
  }

  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  return {
    write: ({ text, html }) => {
      const written =
        html !== undefined && Item && typeof clipboard.write === "function"
          ? clipboard.write([
              new Item({
                "text/plain": new Blob([text], { type: "text/plain" }),
                "text/html": new Blob([html], { type: "text/html" }),
              }),
            ])
          : clipboard.writeText(text);
      written.catch(() => {});
    },
  };
}

/** A thread a background flash.system.Worker runs on, as a WorkerHost started it. */
export interface WorkerThread {
  post(message: ToWorker): void;
  /**
   * Stops it, wherever its scripts are; what it gives resolves once the
   * thread has stopped, when the Mutexes its worker held are let go.
   */
  terminate(): Promise<unknown> | undefined;
}

/**
 * Starts the threads background Workers run on (docs/workers.md): a
 * Web Worker or a node worker_threads Worker running `@swf2es/player/worker`'s
 * runWorkerThread, which the host gives codegen's compiled module along with
 * `init` (@swf2es/player-hosts' webWorkerHost and nodeWorkerHost). Without
 * one, Worker.isSupported is false and no worker starts.
 */
export interface WorkerHost {
  /**
   * Starts a thread for `init`: what it posts goes to `receive`, and an
   * error that ends it to `failed`, from which nothing more comes.
   */
  start(
    init: WorkerInit,
    receive: (message: FromWorker) => void,
    failed: (error: unknown) => void,
  ): WorkerThread;
  /** The player that used it is gone: what the host keeps for its threads may go too. */
  release?(): void;
}

/**
 * A capture device's stable host identifier and display name. A host may
 * leave the name blank, as browsers do before consent; the player names
 * such a device by its kind and position (media/capture-devices.ts).
 */
export interface CaptureDevice {
  id: string;
  name: string;
}

export interface CameraMode {
  width: number;
  height: number;
  fps: number;
  favorArea: boolean;
}

export interface CameraPicture extends VideoPicture {
  /** Monotonic milliseconds at capture, for activity and measured frame rate. */
  time: number;
  /** Small luminance image, with a stable size, for motion detection without full-size copies. */
  motion(): Uint8Array;
}

export interface CameraCapture {
  /** Resolves after close has also stopped any late permission result. */
  readonly closed?: Promise<void>;
  setMode(mode: CameraMode): void;
  close(): void;
}

export interface CameraEvents {
  /** Unavailable is a device/transport failure; it must not change the consent decision. */
  state(state: "granted" | "denied" | "ended" | "unavailable"): void;
  settings(width: number, height: number, fps: number, position: string): void;
  frame(picture: CameraPicture): void;
}

export type CaptureKind = "camera" | "microphone";
export type CapturePermission = "unknown" | "granted" | "denied";

/** Optional: without a host the player retains Flash's no-device behaviour. */
export interface CaptureHost {
  /**
   * Reads what the members below report synchronously: the devices and the
   * permission states. The player awaits it, once, before it runs the code
   * of the first SWF that names Camera or Microphone, so one that never does
   * pays nothing for it; false: no capture after all, as with no host. A
   * host without it is ready as given.
   */
  prepare?(): Promise<boolean>;
  permissionStatus?(kind: CaptureKind): CapturePermission;
  requestPermission?(kind: CaptureKind, signal: AbortSignal): Promise<CapturePermission>;
  readonly cameras: readonly CaptureDevice[];
  readonly microphones?: readonly CaptureDevice[];
  openMicrophone?(
    device: CaptureDevice,
    mode: MicrophoneMode,
    events: MicrophoneEvents,
    signal: AbortSignal,
  ): MicrophoneCapture;
  /** Opening may prompt. Abort closes a live capture and any capture still awaiting permission. */
  openCamera(
    device: CaptureDevice,
    mode: CameraMode,
    events: CameraEvents,
    signal: AbortSignal,
  ): CameraCapture;
  /** The player that used it is gone: what the host listens to for it may go too. */
  release?(): void;
}

export interface MicrophoneMode {
  /** Flash's gain knob: 50 is unity, 0 silent and 100 twice normal volume. */
  gain: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
}

export interface MicrophoneEvents {
  /** Unavailable is a device/transport failure; it must not change the consent decision. */
  state(state: "granted" | "denied" | "ended" | "unavailable"): void;
  /** Mono PCM after gain, at the device's sample rate. Borrowed for the duration of the call. */
  samples(samples: Float32Array, rate: number): void;
}

export interface MicrophoneCapture {
  /** Resolves after close has also stopped any late permission result. */
  readonly closed?: Promise<void>;
  setMode(mode: MicrophoneMode): void;
  close(): void;
}
