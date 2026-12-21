// <swf2es-player>: a SWF on a page as an <embed> showed one, with the
// embedding's attributes, a load() and destroy() of its own, and the
// SWF's ExternalInterface callbacks as methods on the element.
import type { Codegen } from "@swf2es/codegen";
import {
  backgroundColor,
  definesImports,
  definesInput,
  definesSound,
  isAs3,
  readActions,
  readSwf,
  tags,
} from "@swf2es/format";
import {
  type AirApplication,
  Avm1,
  type ExternalInterfaceHost,
  type FileSystemHost,
  type FullScreenHost,
  type MenuItem,
  nativeMemory,
  Player,
  Scripting,
  type WebSocketHost,
  type WorkerHost,
} from "@swf2es/player";
import type { WebWorkerHost } from "@swf2es/player-hosts/workers";
import { AIR_DIRECTORIES, AirApp, airAppForSwf, elementWindow, namesAir } from "./air.js";
import { type AirFiles, airFiles } from "./air-files.js";
import { type AirItems, airItems } from "./air-items.js";
import {
  apiVersion,
  cssLength,
  parseColor,
  parseFlashVars,
  quality,
  relativeBase,
  relativeUrls,
  scriptAccess,
} from "./attributes.js";
import { type Avm1Movie, avm1Controls } from "./avm1-scripting.js";
import {
  captureHost,
  codegenForPlayer,
  configuration,
  moduleCacheOptions,
  playerLibraries,
  socketHost,
} from "./config.js";
import { externalInterfaceHost, type PageBridge, type PageValue } from "./external.js";
import { fetchFor, fetchMovie } from "./fetching.js";
import { scaleMode } from "./layout.js";
import { LOADING_SCREEN_STYLE, LoadingOverlay } from "./loading-screen.js";
import { log } from "./logging.js";
import {
  isMeterCorner,
  METER_STYLE,
  type MeterCorner,
  nextCorner,
  PerformanceMeter,
  storeCorner,
  storedCorner,
  storedMeter,
  storeMeter,
} from "./meter.js";
import { type FrameListener, type Look, Playback } from "./playback.js";
import { movieControls, type ScriptedMovie } from "./scripting.js";
import type { Stage3DSession } from "./stage3d.js";
import { UncaughtReports } from "./uncaught.js";
import { UNMUTE_STYLE, UnmutePrompt } from "./unmute.js";
import { namesWorkers, READY_WAIT, workersOrNone } from "./workers.js";

export const TAG = "swf2es-player";

/** What `load` takes: a URL, relative to the page, or the SWF's bytes. */
export type SwfSource = string | URL | ArrayBuffer | Uint8Array;

/** In node, which has no DOM, the module still loads, for its other exports. */
const ElementBase = (globalThis.HTMLElement ?? class {}) as typeof HTMLElement;

/**
 * The DOM's own methods, taken as the module loads and called on the
 * element, never looked up on it: a SWF's callbacks live on the element,
 * and must not reach what it does for itself.
 */
const dom = globalThis.HTMLElement
  ? {
      getAttribute: Element.prototype.getAttribute,
      hasAttribute: Element.prototype.hasAttribute,
      setAttribute: Element.prototype.setAttribute,
      dispatchEvent: EventTarget.prototype.dispatchEvent,
      focus: HTMLElement.prototype.focus,
      requestFullscreen: Element.prototype.requestFullscreen,
      isConnected: Object.getOwnPropertyDescriptor(Node.prototype, "isConnected")?.get,
      id: Object.getOwnPropertyDescriptor(Element.prototype, "id")?.get,
    }
  : null;
const attribute = (e: HTMLElement, name: string): string | null =>
  dom?.getAttribute.call(e, name) ?? null;
const hasAttribute = (e: HTMLElement, name: string) => dom?.hasAttribute.call(e, name) ?? false;
const setAttribute = (e: HTMLElement, name: string, value: string) =>
  dom?.setAttribute.call(e, name, value);
const dispatch = (e: HTMLElement, event: Event) => dom?.dispatchEvent.call(e, event);
const focus = (e: HTMLElement) => dom?.focus.call(e, { preventScroll: true });
const connected = (e: HTMLElement): boolean => Boolean(dom?.isConnected?.call(e));
const idOf = (e: HTMLElement): string => String(dom?.id?.call(e) ?? "");

/** What one load holds, let go of all at once when the next load or destroy comes. */
export interface Session {
  /** The compiler its code is compiled by, an AS3 SWF's or an AVM1 SWF's; null for a SWF without code. */
  codegen: Codegen | null;
  scripting: Scripting | null;
  player: Player | null;
  controls?: ScriptedMovie;
  avm1Controls?: Avm1Movie;
  playback: Playback | null;
  stage3D: Stage3DSession | null;
  /** The ExternalInterface callbacks the SWF put on the element. */
  callbacks: Set<string>;
  /** The uncaught errors told so far, so that one thrown every frame is not told every frame. */
  uncaught: UncaughtReports;
  /** Aborts the fetch of the SWF itself, as a destroy comes before it arrives. */
  abort: AbortController;
  /** The Web Workers its SWF starts, let go of with it. */
  workers: WebWorkerHost | null;
  /** Whether the browser holds its sound until the user's click or key (AudioHost's blocked). */
  audioBlocked: boolean;
  /** The AIR application it plays (`loadAir`), its hosts made for this element; null for a SWF. */
  air: {
    app: AirApp;
    /** Whether AIR mode came from auto-promoting a standalone SWF rather than loadAir(). */
    auto: boolean;
    application: AirApplication;
    fileSystem: FileSystemHost;
    /** What it writes, and its EncryptedLocalStore, each read back from IndexedDB once `ready`. */
    files: AirFiles;
    items: AirItems;
    /** Lets go of both once the session is done with them. */
    release(): void;
  } | null;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
  settled: boolean;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  // A page that never awaits `ready` should not hear of its failure as unhandled.
  promise.catch(() => {});
  const d: Deferred = {
    promise,
    settled: false,
    resolve: () => {
      d.settled = true;
      resolve();
    },
    reject: (error) => {
      d.settled = true;
      reject(error);
    },
  };
  return d;
}

/**
 * Callback names the element refuses though it has no such property:
 * protocols other code looks for on any object. A `then` would make the
 * element a thenable, so that awaiting it, or Promise.resolve(it), would
 * call into the SWF and hang; `toJSON` would answer JSON.stringify, and
 * `handleEvent` would take every event the element is added as a listener for.
 */
const RESERVED = new Set(["then", "toJSON", "handleEvent"]);

// An app and a script tag can load separate copies of the package. Ask
// the registered element's copy to work with its own VM and display types.
const CONTROLS = Symbol.for("swf2es.scripting");
const AVM1_CONTROLS = Symbol.for("swf2es.avm1Scripting");

/** Control an ActionScript 1 or 2 movie using its native clip and variable names. */
export function scripting(element: Swf2esPlayerElement, vm: "avm1"): Avm1Movie;
/** Control the current AS3 movie from the page after awaiting element.ready.
 * This grants the movie no additional access to the page. */
export function scripting(element: Swf2esPlayerElement): ScriptedMovie;
export function scripting(element: Swf2esPlayerElement, vm?: "avm1"): ScriptedMovie | Avm1Movie {
  if (vm === "avm1") {
    return element[AVM1_CONTROLS]();
  }

  return element[CONTROLS]();
}

export class Swf2esPlayerElement extends ElementBase {
  static readonly observedAttributes = [
    "src",
    "width",
    "height",
    "scale",
    "salign",
    "wmode",
    "bgcolor",
    "quality",
    "menu",
    "unmuteprompt",
    "performancemeter",
    "allowcapture",
    "loadingscreen",
  ];

  // For the tests alone, under a key no page types: whether anything hears the loop's frames,
  // the page's frame listener or the meter, which the loop then measures for.
  static {
    Object.defineProperty(Swf2esPlayerElement.prototype, Symbol.for("swf2es.frameHook"), {
      get(this: Swf2esPlayerElement): boolean {
        return !!this.#session?.playback?.onFrame;
      },
    });
  }

  #session: Session | null = null;
  #readiness = deferred();
  /** The source the element last loaded, to tell a new src from the one playing. */
  #loaded: string | null = null;
  readonly #box: HTMLDivElement;
  readonly #sizing: HTMLStyleElement;
  /** The stage's size once a SWF is read, the element's own where the page gives it none. */
  #stageSize: [number, number] | null = null;
  /** What shows over the player while a SWF loads, made the first time one does. */
  #loading: LoadingOverlay | null = null;
  /** The background colour of the SWF loading, once it is read; null before. */
  #swfBackground: number | null = null;
  /** Where the element says it is busy loading, for assistive technology; null where the browser has none. */
  readonly #internals: ElementInternals | null;
  /** The button over the player while its sound is held, made the first time it is. */
  #prompt: UnmutePrompt | null = null;
  #frameListener: FrameListener | null = null;
  /** The performance meter, made the first time it shows. */
  #meter: PerformanceMeter | null = null;
  #meterShown = false;
  /** Whether the meter shows by the viewer's choice, the menu's or the one kept, not a script's. */
  #meterChosen = false;
  /** The element's corner the meter sits in. */
  #meterCorner: MeterCorner = "top-left";
  /** Whether a script put the meter in its corner, which the viewer's kept corner then leaves. */
  #cornerSet = false;
  /** The page's frame listener and the meter's together, made once both listen. */
  #bothListeners: FrameListener | null = null;

  constructor() {
    super();
    this.#internals = internals(this);
    const shadow = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    // :host's rules give way to the page's, which may size it as it likes.
    style.textContent =
      ":host { display: inline-block; position: relative; overflow: hidden; outline: none }" +
      " .box { position: absolute; inset: 0; overflow: hidden }" +
      " .box > canvas { -webkit-tap-highlight-color: transparent }" +
      UNMUTE_STYLE +
      METER_STYLE +
      LOADING_SCREEN_STYLE;
    this.#sizing = document.createElement("style");
    this.#sizing.textContent = ":host {}";
    this.#box = document.createElement("div");
    this.#box.className = "box";
    shadow.append(style, this.#sizing, this.#box);
    this.#size();
    // Unless its input field's textarea has the focus, which an IME's composition would lose.
    this.addEventListener("pointerdown", () => {
      if (!(shadow.activeElement instanceof HTMLTextAreaElement)) {
        focus(this);
      }
    });
    // A click or key on the element is the user's gesture too: the sound runs, held or still
    // waiting to be told as held, and the SWF has the click or key as ever. A touch's gesture
    // is its release.
    for (const type of ["pointerdown", "pointerup", "keydown"]) {
      this.addEventListener(type, (e) => this.#gesture(e), { capture: true });
    }
  }

  /** Resolves once the SWF loading, or the next one asked for, plays; rejects if it fails. */
  get ready(): Promise<void> {
    return this.#readiness.promise;
  }

  [CONTROLS](): ScriptedMovie {
    const session = this.#session;
    const player = session?.player;
    if (
      !this.#readiness.settled ||
      !session ||
      !player?.scripting ||
      player.destroyed ||
      !player.root.object
    ) {
      throw new Error("swf2es: scripting needs a loaded ActionScript 3 movie");
    }

    session.controls ??= movieControls(player.scripting, player.root);
    return session.controls;
  }

  [AVM1_CONTROLS](): Avm1Movie {
    const session = this.#session;
    const player = session?.player;
    const vm = player?.avm1;
    if (
      !this.#readiness.settled ||
      !session ||
      !player ||
      player.destroyed ||
      !vm?.loaded ||
      vm.halted ||
      !vm.root.avm1 ||
      vm.fileLifetime.signal.aborted
    ) {
      throw new Error("swf2es: scripting needs a loaded ActionScript 1 or 2 movie");
    }

    session.avm1Controls ??= avm1Controls(vm, player.stage);
    return session.avm1Controls;
  }

  /** The player playing, for a host that needs more than the element gives; null before a load and after destroy. */
  get player(): Player | null {
    return this.#session?.player ?? null;
  }

  /**
   * The WebGL context the player draws with, for a host that measures it (the demo site counts its
   * draw calls); null before a load and after destroy. A lost context comes back as the same
   * object, its extensions anew. With Stage3D configured, the SWF's first context moves the stage
   * onto a new canvas and context, which this gives from then on: read it again rather than keep it.
   */
  get gl(): WebGL2RenderingContext | null {
    return this.#session?.playback?.gl ?? null;
  }

  /**
   * Told after each animation frame what the player did in it: the SWF's
   * frames played, its frame rate, and the ms its frames and the drawing
   * took (FrameStats), for a page's performance meter. The object is the
   * same each time, overwritten by the next frame's: copy what is kept.
   * It holds for every SWF the element plays until set to null, as it
   * starts; unset, the player measures nothing. There is one: setting it
   * replaces the one before.
   */
  get frameListener(): FrameListener | null {
    return this.#frameListener;
  }

  set frameListener(listener: FrameListener | null) {
    this.#frameListener = typeof listener === "function" ? listener : null;
    this.#listen();
  }

  /**
   * Whether the performance meter shows over the player: fps against the
   * SWF's rate, the frames of them shown, the player's ms in a frame, draw
   * calls, the JS heap and the WebAssembly memories. Off by default. The
   * context menu's "Show stats" turns it on and keeps the viewer's choice,
   * for every element of the origin, in localStorage; setting this shows
   * or hides it for the page alone, keeping nothing. The element fires
   * `performancemeterchange` as it shows or hides.
   */
  get performanceMeter(): boolean {
    return this.#meterShown;
  }

  set performanceMeter(on: boolean) {
    this.#meterChosen = false;
    this.#showMeter(Boolean(on));
  }

  /**
   * The corner of the player element the meter sits in, which in a
   * letterboxed or noScale player may be in the bars beside the stage:
   * "top-left", the default, "top-right", "bottom-left" or "bottom-right";
   * another value is ignored.
   * The context menu's "Move stats" moves it to the next and
   * keeps the viewer's choice; setting this moves it for the page alone,
   * keeping nothing, and fires `performancemeterchange`.
   */
  get performanceMeterCorner(): MeterCorner {
    return this.#meterCorner;
  }

  set performanceMeterCorner(corner: MeterCorner) {
    if (isMeterCorner(corner)) {
      this.#cornerSet = true;
      this.#placeMeter(corner);
    }
  }

  /** The meter moved to `corner`, the page told where `tell` and it moved. */
  #placeMeter(corner: MeterCorner, tell = true): void {
    if (corner === this.#meterCorner) {
      return;
    }

    this.#meterCorner = corner;
    this.#meter?.place(corner);
    if (tell) {
      this.#changedMeter();
    }
  }

  #changedMeter(): void {
    dispatch(
      this,
      new CustomEvent("performancemeterchange", {
        detail: { shown: this.#meterShown, corner: this.#meterCorner },
      }),
    );
  }

  /**
   * The viewer's kept choice applied where the menu offers the meter, as a
   * SWF starts and as the offer changes: read then, not as the element is
   * connected, so that a page's configure() after its markup holds. Not
   * offered, a meter the viewer's choice showed goes; a script's stays.
   */
  #applyChoice(): void {
    const shown = this.#meterShown;
    const corner = this.#meterCorner;
    if (!this.#cornerSet) {
      this.#placeMeter(this.#meterOffered() ? storedCorner() : "top-left", false);
    }

    if (this.#meterOffered()) {
      if (!this.#meterShown && storedMeter()) {
        this.#meterChosen = true;
        this.#showMeter(true, false);
      }
    } else if (this.#meterChosen && this.#meterShown) {
      this.#meterChosen = false;
      this.#showMeter(false, false);
    }

    // Told once, and only of what shows differently: not of a hidden meter's corner.
    if (this.#meterShown !== shown || (this.#meterShown && this.#meterCorner !== corner)) {
      this.#changedMeter();
    }
  }

  /** The meter shown or hidden, the page told where `tell`. */
  #showMeter(on: boolean, tell = true): void {
    const parent = this.#box.parentNode;
    if (on === this.#meterShown || !parent) {
      return;
    }

    this.#meterShown = on;
    if (on) {
      this.#meter ??= new PerformanceMeter(parent, () => this.wasmMemory);
      this.#meter.place(this.#meterCorner);
      const playback = this.#session?.playback;
      this.#meter.attach(playback?.gl ?? null, !!playback);
    }

    this.#meter?.show(on);
    this.#listen();
    if (tell) {
      this.#changedMeter();
    }
  }

  /**
   * The context menu's items for the meter, where it offers them: one to
   * show or hide it and, while it shows, one to move it to the next corner.
   * Flash's menus had no submenus, nor has this one. Each is the viewer's own
   * choice, kept for the next time.
   */
  #meterMenu(): MenuItem[] {
    if (!this.#meterOffered()) {
      return [];
    }

    const items: MenuItem[] = [
      {
        caption: this.#meterShown ? "Hide stats" : "Show stats",
        enabled: true,
        select: () => {
          const on = !this.#meterShown;
          storeMeter(on);
          this.#meterChosen = on;
          this.#showMeter(on);
        },
      },
    ];
    if (this.#meterShown) {
      items.push({
        caption: "Move stats",
        enabled: true,
        select: () => {
          const corner = nextCorner(this.#meterCorner);
          storeCorner(corner);
          this.#cornerSet = false;
          this.#placeMeter(corner);
        },
      });
    }

    return items;
  }

  /** Whether the context menu offers the meter, by the element's attribute or the page's configuration. */
  #meterOffered(): boolean {
    const own = attribute(this, "performancemeter")?.trim().toLowerCase();
    return own === "true" || (own !== "false" && configuration().performanceMeter !== false);
  }

  /** The playback told of each frame by whichever listen, the page's listener and the meter's. */
  #listen(): void {
    const playback = this.#session?.playback;
    if (playback) {
      playback.onFrame = this.#frameHook();
    }
  }

  #frameHook(): FrameListener | null {
    const meter = this.#meterShown ? this.#meter : null;
    if (!meter) {
      return this.#frameListener;
    }

    if (!this.#frameListener) {
      return meter.heard;
    }

    this.#bothListeners ??= (stats) => {
      this.#meter?.heard(stats);
      this.#frameListener?.(stats);
    };
    return this.#bothListeners;
  }

  /**
   * The bytes of the WebAssembly memories behind the player: its compiler's
   * (`codegen`, 0 for a SWF without code or before a load), and the native
   * modules' (`native`: bitmap kernels, tessellators, decoders, zlib), which
   * every player on the page shares, its Flash Workers' left out, as their
   * own threads hold them. A memory grows and never shrinks.
   */
  get wasmMemory(): { codegen: number; native: number } {
    return { codegen: this.#session?.codegen?.memoryBytes() ?? 0, native: nativeMemory() };
  }

  get src(): string {
    return attribute(this, "src") ?? "";
  }

  set src(value: string) {
    setAttribute(this, "src", value);
  }

  connectedCallback(): void {
    // Focusable, for the keys, as a plug-in's object was.
    if (!hasAttribute(this, "tabindex")) {
      setAttribute(this, "tabindex", "0");
    }

    this.#size();

    const src = attribute(this, "src");
    if (src && !this.#session) {
      void this.#load(src);
    }
  }

  disconnectedCallback(): void {
    // Moved within the page, it is back by the time this runs; taken away, it stops.
    queueMicrotask(() => {
      if (!connected(this)) {
        this.#destroy();
      }
    });
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null): void {
    if (old === value) {
      return;
    }

    if (name === "src") {
      if (value && connected(this) && value !== this.#loaded) {
        void this.#load(value);
      }

      return;
    }

    if (name === "width" || name === "height") {
      this.#size();
    }

    if (name === "allowcapture" && value?.toLowerCase() === "false") {
      this.#session?.scripting?.captureLifetime.abort();
      this.#session?.player?.avm1?.capture.stop();
    }

    if (name === "quality" && this.#session?.player) {
      this.#session.player.quality = quality(value);
    }

    if (name === "menu" && this.#session?.player) {
      this.#session.player.showDefaultContextMenu = value?.toLowerCase() !== "false";
    }

    // Taken away mid-load, the screen hides; given back, the same one shows again with the
    // bytes so far, a page's factory not called a second time for the load.
    if (name === "loadingscreen") {
      if (!this.#loadingScreenOffered()) {
        this.#loading?.conceal();
      } else if (this.#session && !this.#readiness.settled && !this.#loading?.shown) {
        this.#showLoadingScreen(false);
      }

      return;
    }

    if (name === "bgcolor" || name === "wmode") {
      this.#colorLoadingScreen();
    }

    if (name === "unmuteprompt") {
      this.#showPrompt();
      return;
    }

    // Taken from the viewer, the meter they turned on goes too, their choice kept for elsewhere;
    // given back, it shows again.
    if (name === "performancemeter") {
      this.#applyChoice();
      return;
    }

    this.#session?.playback?.changed();
  }

  /**
   * Play `source` in place of what plays now: a URL, relative to the page,
   * or the SWF's bytes. Resolves once it plays, and rejects with what kept
   * it from playing, as `ready` does; a load asked for before it played
   * settles it in its place.
   *
   * Bytes loads without an explicit `base` and `blob:` URLs are treated as
   * opaque by `allowscriptaccess="sameDomain"`; only `always` (or an explicit
   * same-origin `base` for bytes) allows `ExternalInterface` and `fscommand`.
   */
  load(source: SwfSource): Promise<void> {
    return this.#load(source);
  }

  /**
   * Play `app`, an AIR application (`openAirApp`), in place of what plays
   * now, as adl runs it: its descriptor's content SWF under AIR's API and
   * its application sandbox, `args` its launch's arguments, this element
   * its window. What it writes outside its directory is kept in IndexedDB
   * by its id for the next time it plays, unless `keepFiles` is false.
   * Resolves and rejects as `load` does. Its NativeApplication's exit stops
   * it, and the element dispatches `airexit` with the code.
   */
  loadAir(
    app: AirApp,
    options: { arguments?: readonly string[]; keepFiles?: boolean } = {},
  ): Promise<void> {
    return this.#load(app, options.arguments ?? [], options.keepFiles ?? true);
  }

  #load(source: SwfSource | AirApp, args: readonly string[] = [], keep = true): Promise<void> {
    this.#release();
    if (this.#readiness.settled) {
      this.#readiness = deferred();
    }

    const ready = this.#readiness;
    const session: Session = {
      codegen: null,
      scripting: null,
      player: null,
      playback: null,
      stage3D: null,
      callbacks: new Set(),
      uncaught: new UncaughtReports(),
      workers: null,
      abort: new AbortController(),
      air: null,
      audioBlocked: false,
    };
    if (source instanceof AirApp) {
      this.#playAsAir(session, source, args, {
        keepFiles: keep,
        keepItems: true,
        auto: false,
      });
    }

    this.#session = session;
    this.#loaded = typeof source === "string" || source instanceof URL ? String(source) : null;
    this.#swfBackground = null;
    this.#busy(true);
    this.#showLoadingScreen(true);
    void this.#start(source instanceof AirApp ? null : source, session, ready);
    return ready.promise;
  }

  /**
   * `session` playing `app`, with `args` its launch's arguments and this
   * element its window, its files kept in IndexedDB where `keepFiles` and
   * its EncryptedLocalStore items kept where `keepItems`.
   */
  #playAsAir(
    session: Session,
    app: AirApp,
    args: readonly string[],
    options: { keepFiles: boolean; keepItems: boolean; auto: boolean },
  ): void {
    const exit = (code: number) => {
      // After the script that called it, which a destroy would pull from under it.
      queueMicrotask(() => {
        if (this.#session === session) {
          this.#destroy();
          dispatch(this, new CustomEvent("airexit", { detail: { code } }));
        }
      });
    };
    const files = airFiles(app.storageId, AIR_DIRECTORIES, options.keepFiles);
    const items = airItems(app.storageId, options.keepItems);
    session.air = {
      app,
      auto: options.auto,
      application: app.application(elementWindow(this, app.descriptor.title), args, exit),
      fileSystem: app.fileSystem(files.files),
      files: files.files,
      items: items.items,
      release: () => {
        files.release();
        items.release();
      },
    };
  }

  async #start(source: SwfSource | null, session: Session, ready: Deferred): Promise<void> {
    const current = () => this.#session === session;
    try {
      const pageUrl = document.baseURI;
      const base = attribute(this, "base");
      const explicitBase = relativeBase(base, null, pageUrl, "movie");
      let bytes: Uint8Array;
      let url: string;
      // From the URL it came from, where it came from one.
      let fetched: string | null = null;
      // Bytes loads without an explicit `base` keep `pageUrl` for SharedObject,
      // loaderInfo and LocalConnection, while #access treats that URL as opaque.
      let opaqueUrl: string | null = null;
      if (session.air) {
        // The content SWF, by the app: URL adl names it with.
        const content = session.air.app.descriptor.content;
        bytes = session.air.app.read(content) as Uint8Array;
        url = `app:/${content.split("/").map(encodeURIComponent).join("/")}`;
      } else if (source === null) {
        throw new Error("swf2es: nothing to play");
      } else if (typeof source === "string" || source instanceof URL) {
        const href = new URL(source, pageUrl).href;
        log("debug", `swf2es: loading ${href}`);
        ({ bytes, url } = await fetchMovie(href, session.abort.signal, (loaded, total) => {
          if (current()) {
            this.#progress(loaded, total);
          }
        }));
        fetched = url;
      } else {
        // A copy: the page may reuse its buffer; its URL is `base`'s, else the page's.
        bytes = new Uint8Array(source instanceof Uint8Array ? source : new Uint8Array(source));
        url = explicitBase ?? pageUrl;
        if (explicitBase === null) {
          opaqueUrl = url;
        }
      }

      if (!current()) {
        return;
      }

      const swf = readSwf(bytes);
      this.#swfBackground = backgroundColor(swf);
      this.#colorLoadingScreen();
      log(
        "debug",
        `swf2es: ${url} is ${isAs3(swf) ? "ActionScript 3" : "ActionScript 1 or 2"}, SWF ${swf.header.version}, ${bytes.length} bytes`,
      );
      // A SWF with no code still needs its VM for the input its buttons and fields take.
      // So does one with a sound of its own, which its VM's SoundHost plays, and one that
      // imports from another SWF, whose code it links. The page can also
      // request AS3 objects for a timeline with no scripts of its own.
      const scripted =
        isAs3(swf) &&
        (attribute(this, "preloadas3")?.toLowerCase() === "true" ||
          definesInput(swf) ||
          definesSound(swf) ||
          definesImports(swf) ||
          swf.tags.some((t) => t.code === tags.DoABC || t.code === tags.DoABC2));
      // Made now, the module cache opens its database while the compiler and
      // the libraries load: open by the first read, or, hanging, a miss.
      if (scripted) {
        moduleCacheOptions(this.#cached());
      }

      // A SWF that names what only AIR has plays as an AIR application, as
      // adl would run it, rather than fail as Flash Player's plugin does.
      if (!session.air && !configuration().air && isAs3(swf) && namesAir(swf)) {
        const fetchedHttp = isHttpUrl(fetched) ? fetched : null;
        // Pass "" when no http/https URL or base was given so airAppForSwf uses its defaults.
        const appUrl = fetchedHttp ?? (isHttpUrl(explicitBase) ? explicitBase : "");
        const persistent = fetchedHttp !== null;
        const app = airAppForSwf(bytes, appUrl);
        this.#playAsAir(session, app, [], {
          keepFiles: persistent,
          keepItems: persistent,
          auto: true,
        });
        url = `app:/${encodeURIComponent(app.descriptor.content)}`;
      }

      // Where every SWF's relative URLs resolve: an AIR application's each its own.
      const baseUrl = session.air
        ? null
        : relativeBase(
            base,
            fetched,
            pageUrl,
            relativeUrls(attribute(this, "relativeurls"), configuration().relativeUrls),
          );

      // What the application wrote and kept when it last played, before it plays.
      if (session.air) {
        await Promise.all([session.air.files.ready, session.air.items.ready]);
        if (!current()) {
          return;
        }
      }

      // An AIR application's window is the size its descriptor gives, where it gives one.
      const descriptor = session.air?.app.descriptor;
      this.#stageSize = [
        descriptor?.width ?? Math.round((swf.frameSize.xMax - swf.frameSize.xMin) / 20),
        descriptor?.height ?? Math.round((swf.frameSize.yMax - swf.frameSize.yMin) / 20),
      ];
      this.#size();
      if (scripted) {
        const stage3D = configuration().stage3D;
        const [codegen, abcs, stage3DModule] = await Promise.all([
          codegenForPlayer(),
          playerLibraries(session.air !== null || !!configuration().air),
          stage3D ? import("./stage3d.js") : null,
        ]);
        if (!current()) {
          return;
        }

        const host = this.#workers() ? await workersOrNone(namesWorkers(swf)) : null;
        if (!current()) {
          host?.release?.();
          return;
        }

        session.workers = host;
        session.codegen = codegen;
        session.scripting = this.#scripting(
          session,
          codegen,
          url,
          baseUrl,
          pageUrl,
          opaqueUrl,
          host,
          swf.header.version,
        );
        if (stage3D && stage3DModule) {
          session.stage3D = new stage3DModule.Stage3DSession(
            this.#box,
            session.scripting,
            stage3D,
            () => session.playback?.invalidate(),
          );
        }
        await session.scripting.loadLibraries(abcs);
        if (!current()) {
          return;
        }
      }

      // An AVM1 SWF's actions, compiled by the same codegen; one with none still needs its VM
      // for its buttons' and fields' input, and to play its sounds.
      let avm1: Avm1 | null = null;
      if (
        !isAs3(swf) &&
        (attribute(this, "preloadavm1")?.toLowerCase() === "true" ||
          readActions(swf).blocks.length > 0 ||
          definesInput(swf) ||
          definesSound(swf) ||
          definesImports(swf))
      ) {
        const codegen = await codegenForPlayer();
        if (!current()) {
          return;
        }

        session.codegen = codegen;

        // Its URL keys its SharedObjects, as a page's AS3 SWFs' are. Its
        // fscommand, getURL and ExternalInterface reach the page as an AS3
        // SWF's do: "quit" goes to the page, as a plug-in's did, and stops
        // nothing.
        const { internal, offline, allows, objectID } = this.#access(pageUrl, opaqueUrl);
        avm1 = new Avm1(codegen, {
          capture: captureHost(attribute(this, "allowcapture")?.toLowerCase() !== "false"),
          url,
          parameters: parseFlashVars(attribute(this, "flashvars")),
          // Without a base of the page's, its own URL.
          base: baseUrl ?? undefined,
          // XML, LoadVars and XMLSocket reach the network as an AS3 SWF's loads and sockets do.
          fetch: fetchFor(session, offline),
          socket: offline ? undefined : socketHost(),
          sendToUrl: !internal,
          onUncaught: (error) => this.#report(session, error),
          print: (line) => log("info", line),
          // Asked of the calling SWF, as for an AS3 SWF: a child from another origin is not the main one.
          fsCommand: (command, args, callers) => {
            if (callers.every(allows)) {
              this.#fsCommand(objectID, command, args);
            }
          },
          navigate: internal ? null : undefined,
          fileHost: configuration().fileHost,
          externalInterface: this.#externalInterface(session, objectID, allows),
          sandboxType: session.air ? "application" : configuration().sandboxType,
        });
      }

      session.player = new Player(bytes, session.scripting, avm1);
      const audio = session.player.audio;
      if (audio) {
        audio.onBlocked = (blocked) => this.#audioBlocked(session, blocked);
      }
      // A page reloaded or closed never destroys its players: SharedObjects
      // a script did not flush are written as it goes, as Flash wrote them as
      // a SWF closed, and as it is hidden, the last a phone may tell.
      const save = () => session.player?.saveSharedObjects();
      const { signal } = session.abort;
      globalThis.addEventListener("pagehide", save, { signal });
      document.addEventListener(
        "visibilitychange",
        () => {
          if (document.visibilityState === "hidden") {
            save();
          }
        },
        { signal },
      );
      session.player.quality = quality(attribute(this, "quality"));
      session.player.showDefaultContextMenu = attribute(this, "menu")?.toLowerCase() !== "false";
      session.player.build = configuration().build ?? null;
      session.player.hostMenu = () => this.#meterMenu();
      const playback = await Playback.create(
        this.#box,
        session.player,
        session.scripting,
        () => this.#look(),
        (error) => this.#report(session, error),
        session.stage3D,
      );
      if (!current()) {
        playback.destroy();
        return;
      }

      session.playback = playback;
      playback.onFrame = this.#frameHook();
      playback.onContext = () => this.#meter?.context(playback.gl);
      if (this.#meterShown) {
        this.#meter?.attach(playback.gl, true);
      }

      this.#applyChoice();
      // The workers started ahead, loaded before a script may wait for one;
      // a script that never says it loaded does not keep the SWF from playing.
      if (session.workers) {
        await Promise.race([
          session.workers.ready,
          new Promise((done) => setTimeout(done, READY_WAIT)),
        ]);
      }
      if (!current()) {
        return;
      }

      await session.player.start();
      if (!current()) {
        return;
      }

      playback.run();
      this.#loading?.hide();
      this.#busy(false);
      log("debug", `swf2es: ${url} plays`);
      ready.resolve();
      dispatch(this, new Event("load"));
    } catch (error) {
      if (!current()) {
        return;
      }

      this.#release();
      log("debug", `swf2es: ${String(error)}`);
      ready.reject(error);
      dispatch(this, new CustomEvent("error", { detail: { error } }));
    }
  }

  /**
   * The loading screen shown for a load, `fresh` for one starting, where the
   * element's `loadingscreen` attribute or the page's configuration allows it.
   */
  #showLoadingScreen(fresh: boolean): void {
    if (!this.#loadingScreenOffered()) {
      this.#loading?.hide();
      return;
    }

    const configured = configuration().loadingScreen;
    this.#loading ??= new LoadingOverlay(this.#box.parentNode as ShadowRoot);
    this.#colorLoadingScreen();
    this.#loading.show(typeof configured === "function" ? configured : null, fresh);
  }

  #loadingScreenOffered(): boolean {
    const own = attribute(this, "loadingscreen")?.trim().toLowerCase();
    return own === "true" || (own !== "false" && configuration().loadingScreen !== false);
  }

  /** The loading screen on what the stage will show: nothing, `bgcolor`, the SWF's colour, or the browser's. */
  #colorLoadingScreen(): void {
    const transparent = (attribute(this, "wmode") ?? "").trim().toLowerCase() === "transparent";
    this.#loading?.stage(
      transparent ? "transparent" : (parseColor(attribute(this, "bgcolor")) ?? this.#swfBackground),
    );
  }

  #busy(busy: boolean): void {
    if (this.#internals) {
      this.#internals.ariaBusy = busy ? "true" : null;
    }
  }

  /** The SWF's bytes so far against their total, 0 where unknown: on the loading screen and as a `progress` event. */
  #progress(loaded: number, total: number): void {
    this.#loading?.progress(loaded, total);

    dispatch(this, new ProgressEvent("progress", { lengthComputable: total > 0, loaded, total }));
  }

  /**
   * The browser holds `session`'s sound until the user's click or key, or
   * no longer: the page told by `audioblocked` and `audiounblocked`, and the
   * button shown over the player meanwhile, unless the page or the element
   * says not to.
   */
  #audioBlocked(session: Session, blocked: boolean): void {
    if (this.#session !== session || session.audioBlocked === blocked) {
      return;
    }

    session.audioBlocked = blocked;
    this.#showPrompt();
    dispatch(this, new Event(blocked ? "audioblocked" : "audiounblocked"));
  }

  /** The unmute button shown while the sound is held, where the `unmuteprompt` attribute or the page's configuration allows it. */
  #showPrompt(): void {
    const own = attribute(this, "unmuteprompt")?.trim().toLowerCase();
    const allowed = own === "true" || (own !== "false" && configuration().unmutePrompt !== false);
    if (!(allowed && this.#session?.audioBlocked)) {
      this.#prompt?.hide();
      return;
    }

    this.#prompt ??= new UnmutePrompt(this.#box.parentNode as ShadowRoot, () => {
      // The focus goes from the button to the element, where the SWF's keys are, and stays
      // within it: the button hides only once the sound runs, and the SWF is not deactivated.
      focus(this);
      this.#unmute();
    });
    this.#prompt.show();
  }

  /** A click or key on the element, the user's gesture, in which the browser lets a suspended device run. */
  #gesture(event: Event): void {
    if (this.#session && !this.#prompt?.holds(event)) {
      this.#unmute();
    }
  }

  #unmute(): void {
    this.#session?.player?.audio?.resume?.();
  }

  /**
   * The scripting of a load from `url`, a root SWF of `swfVersion`, its
   * ExternalInterface and fscommand the page's only for the SWFs it lets
   * script it.
   */
  #scripting(
    session: Session,
    codegen: Awaited<ReturnType<typeof codegenForPlayer>>,
    url: string,
    base: string | null,
    pageUrl: string,
    opaqueUrl: string | null,
    workerHost: WorkerHost | null,
    swfVersion: number,
  ): Scripting {
    const { internal, offline, allows, objectID } = this.#access(pageUrl, opaqueUrl);
    const scripting = new Scripting(codegen, {
      url,
      base: base ?? undefined,
      parameters: parseFlashVars(attribute(this, "flashvars")),
      fetch: fetchFor(session, offline),
      loadPolicyFile: configuration().loadPolicyFile,
      memory: configuration().memory ?? null,
      sandboxType: session.air ? "application" : configuration().sandboxType,
      // An AIR application's: AIR's API, its application and its file system.
      air: session.air !== null || !!configuration().air,
      application: session.air?.application ?? configuration().air?.application,
      fileSystem: session.air?.fileSystem ?? configuration().air?.fileSystem,
      encryptedStore: session.air?.items ?? configuration().air?.encryptedStore,
      socket: offline ? undefined : socketHost(),
      webSocket: this.#webSocket(session, offline),
      capture: captureHost(attribute(this, "allowcapture")?.toLowerCase() !== "false"),
      navigate: internal ? null : undefined,
      fileHost: configuration().fileHost,
      sendToUrl: !internal,
      externalInterface: this.#externalInterface(session, objectID, allows),
      fsCommand: (command, args, callers) => {
        if (callers.every(allows)) {
          this.#fsCommand(objectID, command, args);
        }
      },
      onUncaught: (error) => this.#report(session, error),
      print: (line) => log("info", line),
      warn: (message) => log("warn", message),
      fullScreen: this.#fullScreen(session),
      apiVersion: apiVersion(attribute(this, "apiversion"), configuration().apiVersion),
      swfVersion,
      workerHost,
      ...moduleCacheOptions(this.#cached()),
    });
    if (
      attribute(this, "allowcapture")?.toLowerCase() === "false" ||
      configuration().allowCapture === false ||
      configuration().capture === null
    ) {
      scripting.captureLifetime.abort();
    }

    return scripting;
  }

  /** The WebSocketHost for `session`: null when offline or auto-promoted AIR without opt-in. */
  #webSocket(session: Session, offline: boolean): WebSocketHost | null | undefined {
    if (offline) {
      return null;
    }

    const configured = configuration().webSockets;
    if (configured !== undefined) {
      return configured;
    }

    if (session.air?.auto && !configuration().autoAirWebSockets) {
      return null;
    }

    return undefined;
  }

  /**
   * Full screen for a load's Stage.displayState. The embedder's window
   * where it gave one (`configure`'s fullScreen), which any SWF may ask
   * for at any time. Else the Fullscreen API on the element, as Flash
   * Player's plug-in had it: only with `allowfullscreen="true"`, and
   * `allowfullscreeninteractive="true"` for the interactive kind, which an
   * AIR application needs neither of; and only while the user's click or
   * key is handled, which a browser asks too. Either way the player hears
   * of what it did not ask for, as the user's Esc.
   */
  #fullScreen(session: Session): FullScreenHost {
    const told = (fullScreen: boolean) => {
      if (this.#session === session) {
        session.scripting?.fullScreen.hostChanged(fullScreen);
      }
    };
    const { signal } = session.abort;
    // A load that goes while its SWF holds the screen gives it back.
    const leave = (exit: () => void) =>
      signal.addEventListener(
        "abort",
        () => {
          if (session.scripting?.fullScreen.active) {
            exit();
          }
        },
        { once: true },
      );
    const own = configuration().fullScreen;
    if (own) {
      signal.addEventListener("abort", own.onChange(told), { once: true });
      leave(() => own.set(false));
      return {
        allowed: () => true,
        request: () => {
          own.set(true);
          return true;
        },
        exit: () => own.set(false),
      };
    }

    // The browser enters and leaves asynchronously, and its word of a change can come after
    // the SWF has changed its mind, or after a later request: what the element last asked
    // for, `wanted`, holds while any request of its own is still under way, and the browser's
    // changes meanwhile are the element's doing, not the user's, of which the stage, changed
    // at once, is not told. Once none is under way, the page is brought to what was wanted.
    let wanted: boolean | null = null;
    let pending = 0;
    let tries = 0;
    const inside = () => document.fullscreenElement === this;
    const settle = () => {
      if (pending > 0 || wanted === null) {
        return;
      }

      if (inside() === wanted) {
        wanted = null;
        tries = 0;
      } else if (!wanted && tries < 60) {
        // In after all, or the browser would not let go while it was still entering: out
        // again, a frame later.
        tries++;
        requestAnimationFrame(() => {
          if (pending === 0 && wanted === false && inside()) {
            track(document.exitFullscreen());
          }
        });
      }
    };
    const track = (step: Promise<void>, refused?: () => void) => {
      pending++;
      step
        .catch(() => refused?.())
        .finally(() => {
          pending--;
          settle();
        });
    };
    const exit = () => {
      wanted = false;
      if (inside()) {
        track(document.exitFullscreen());
      }
    };
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (wanted === null && pending === 0) {
          told(inside());
        } else {
          settle();
        }
      },
      { signal },
    );
    leave(exit);
    return {
      allowed: (interactive) =>
        (session.air !== null && !session.air.auto) ||
        attribute(this, interactive ? "allowfullscreeninteractive" : "allowfullscreen")
          ?.trim()
          .toLowerCase() === "true",
      request: () => {
        if (!document.fullscreenEnabled || !navigator.userActivation?.isActive) {
          return false;
        }

        // What the browser turns down after all leaves the stage as it was, unless it has
        // left since.
        wanted = true;
        tries = 0;
        const asked = dom?.requestFullscreen.call(this);
        if (asked) {
          track(asked, () => {
            if (wanted === true) {
              wanted = null;
              told(false);
            }
          });
        }

        return true;
      },
      exit,
    };
  }

  /** Whether the SWFs the element plays next have workers: its `workers` attribute, else the page's configuration. */
  #workers(): boolean {
    switch (attribute(this, "workers")?.trim().toLowerCase()) {
      case "false":
        return false;
      case "true":
        return true;
      default:
        return configuration().workers !== false;
    }
  }

  /**
   * Whether the SWFs the element plays next may use the page's module
   * cache: not with `cache="false"`, which a page whose players are in its
   * markup, and so start before its scripts could configure them, needs;
   * any other value leaves it to the page's configuration.
   */
  #cached(): boolean {
    return attribute(this, "cache")?.trim().toLowerCase() !== "false";
  }

  /** What the element's attributes let a SWF reach of its page and the network. */
  #access(
    pageUrl: string,
    opaqueUrl: string | null,
  ): {
    internal: boolean;
    offline: boolean;
    allows: (swfUrl: string) => boolean;
    objectID: string | null;
  } {
    const access = attribute(this, "allowscriptaccess");
    // Flash's allowNetworking: "internal" takes the page's scripting and
    // navigation away, "none" every network access besides.
    const networking = (attribute(this, "allownetworking") ?? "all").toLowerCase();
    const internal = networking === "internal" || networking === "none";
    return {
      internal,
      offline: networking === "none",
      // Asked of the calling SWF, as Flash asked: a child from another origin is not the main SWF.
      allows: (swfUrl) =>
        !internal &&
        scriptAccess(
          access,
          opaqueUrl !== null && swfUrl === opaqueUrl ? "about:blank" : swfUrl,
          pageUrl,
        ),
      objectID: idOf(this) || attribute(this, "name") || null,
    };
  }

  /** The page's ExternalInterface for a load, an AS3 or an AVM1 SWF's alike, for the SWFs `allows` lets script it. */
  #externalInterface(
    session: Session,
    objectID: string | null,
    allows: (url: string) => boolean,
  ): ExternalInterfaceHost {
    const bridge: PageBridge = {
      objectID,
      callback: (name, call) => this.#callback(session, name, call),
      alive: () => this.#session === session,
    };
    return externalInterfaceHost(bridge, (error) => this.#report(session, error), allows);
  }

  /** The SWF's callback `name` on the element, or taken off it, while its load is the one playing. */
  #callback(
    session: Session,
    name: string,
    call: ((...args: PageValue[]) => PageValue) | null,
  ): void {
    if (this.#session !== session) {
      return;
    }

    if (call) {
      // Never over what the element is or does, its own methods or the DOM's.
      if ((name in this || RESERVED.has(name)) && !session.callbacks.has(name)) {
        log(
          "warn",
          `swf2es: the SWF's ExternalInterface callback "${name}" is the element's own; left out`,
        );
        return;
      }

      Object.defineProperty(this, name, {
        value: call,
        configurable: true,
        writable: true,
        enumerable: false,
      });
      session.callbacks.add(name);
    } else if (session.callbacks.delete(name)) {
      Reflect.deleteProperty(this, name);
    }
  }

  /** fscommand as Flash's plug-in delivered it, to the page's `<id>_DoFSCommand`, and as an event. */
  #fsCommand(objectID: string | null, command: string, args: string): void {
    dispatch(this, new CustomEvent("fscommand", { detail: { command, args } }));
    const handler = objectID
      ? (globalThis as Record<string, unknown>)[`${objectID}_DoFSCommand`]
      : undefined;
    if (typeof handler === "function") {
      handler(command, args);
    }
  }

  /** An error the SWF's code threw and nothing caught: told, as Flash's debugger told it, and played on. */
  #report(session: Session, error: unknown): void {
    let text: string;
    try {
      text = session.scripting ? session.scripting.rt.toString(error as never) : String(error);
    } catch {
      text = String(error);
    }

    const rt = session.scripting?.rt;
    const line = session.uncaught.line(
      text,
      rt?.detailOf(error as never) ?? null,
      rt?.stackOf(error as never) ?? null,
    );
    if (line !== null) {
      log("error", line);
    }
  }

  #look(): Look {
    return {
      scale: scaleMode(attribute(this, "scale")),
      salign: attribute(this, "salign"),
      wmode: (attribute(this, "wmode") ?? "window").toLowerCase(),
      bgcolor: parseColor(attribute(this, "bgcolor")),
    };
  }

  /** The element's size: its width and height attributes, else its SWF's stage, else Flash's default stage. */
  #size(): void {
    const [w, h] = this.#stageSize ?? [550, 400];
    const width = cssLength(attribute(this, "width"));
    const height = cssLength(attribute(this, "height"));

    // A host can fit the authored rectangle independently of its embedding dimensions.
    // With no positive rectangle, var() uses the host's fallback for both axes.
    const sized = !!this.#stageSize && w > 0 && h > 0;
    const rule = this.#sizing.sheet?.cssRules[0];
    if (!rule || !("style" in rule)) {
      return;
    }

    const style = (rule as CSSStyleRule).style;
    // Apply the fallback first so CSSOM ignores invalid attribute values without
    // leaving a previous width or height behind, and cannot break out of :host {}.
    style.setProperty("width", `${w}px`);
    if (width !== null) {
      style.setProperty("width", width);
    }

    style.setProperty("height", `${h}px`);
    if (height !== null) {
      style.setProperty("height", height);
    }

    style.setProperty("--swf2es-stage-width", sized ? `${w}px` : "initial");
    style.setProperty("--swf2es-stage-height", sized ? `${h}px` : "initial");
  }

  /**
   * Stop the SWF and let go of everything it holds: its frames, sounds and
   * audio device, its open sockets and fetches, the renderer and its GL
   * context, the pointer, the keys, and its callbacks on the element. The
   * element stays, and may load another.
   */
  destroy(): void {
    this.#destroy();
  }

  #destroy(): void {
    const loading = this.#session !== null && !this.#readiness.settled;
    this.#release();
    this.#loaded = null;
    if (loading) {
      this.#readiness.reject(new Error("swf2es: destroyed before it played"));
    }
  }

  #release(): void {
    const session = this.#session;
    if (!session) {
      return;
    }

    this.#session = null;
    for (const name of session.callbacks) {
      Reflect.deleteProperty(this, name);
    }

    session.callbacks.clear();
    session.abort.abort();
    if (session.playback) {
      this.#meter?.attach(null, false);
    }

    session.playback?.destroy();
    session.stage3D?.destroy();
    session.player?.destroy();
    session.scripting?.destroy();
    // Its scripting let it go already, if it had any: a release counts once.
    session.workers?.release?.();
    session.air?.release();
    this.#prompt?.hide();
    this.#loading?.hide();
    this.#busy(false);
    this.#box.style.background = "";
    // Its sound is held no more, gone with it: each audioblocked has its audiounblocked.
    if (session.audioBlocked) {
      session.audioBlocked = false;
      dispatch(this, new Event("audiounblocked"));
    }
  }
}

/** The element's internals, where the browser gives them, for its busy state alone. */
function internals(element: HTMLElement): ElementInternals | null {
  try {
    return typeof element.attachInternals === "function" ? element.attachInternals() : null;
  } catch {
    return null;
  }
}

/** Whether `value` parses as an http: or https: URL. */
function isHttpUrl(value: string | null): value is string {
  if (value === null) {
    return false;
  }

  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Define the element as `name`, once; what a page or extension calls
 * before using it, if index.js has not. Whether it is defined: not where
 * there is no registry, as in node or an extension's isolated world,
 * whose `customElements` is null.
 */
export function defineElement(name = TAG): boolean {
  const registry = (globalThis as { customElements?: CustomElementRegistry | null }).customElements;
  if (typeof registry !== "object" || registry === null) {
    return false;
  }

  if (!registry.get(name)) {
    // A class of its own for each name: a registry takes a constructor once.
    registry.define(name, class extends Swf2esPlayerElement {});
  }

  return true;
}
