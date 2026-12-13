// A SWF's scripts: the runtime with playerglobal's natives, the link
// between a display object and the AS3 object that is its other face
// (docs/architecture/player.md, "Scripts and the display list"), and the frame
// that runs them: its events, frame scripts, gotos' cycles and the
// construction of what timelines placed. The runtime allocates every
// DisplayObject through a hook that takes the display object the player
// has pending, when the player constructs a timeline child's class, or
// makes one for a `new`. The rest is in parts it holds, in scripting/:
// the SWFs' code, what SymbolClass binds, display objects' comings and
// goings, loads and timers.

import { AIR_API_VERSION, API_VERSION, type Codegen } from "@swf2es/codegen";
import { apiVersionOf, isAirApiVersion, type Swf } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "./as3/types.js";
import { decodeImage, type ImageDecode } from "./bitmap/images.js";
import { walkChecks } from "./display/advance.js";
import {
  BitmapObject,
  BUTTON,
  ButtonObject,
  buttonStates,
  CLIP,
  Container,
  type DisplayObject,
  MovieClip,
  OTHER,
  scriptChildren,
  scriptWork,
  TRANSFORM,
  walkList,
} from "./display/display.js";
import {
  type ButtonCharacter,
  type DisplayCharacter,
  type Library,
  libraryOf,
} from "./display/timeline.js";
import { browserFileHost, type FileHost } from "./files.js";
import {
  type AirApplication,
  browserClipboard,
  browserNavigate,
  type CaptureHost,
  type ClipboardHost,
  type Drawer,
  defaultStorage,
  type EncryptedStoreHost,
  type ExternalInterfaceHost,
  type FetchHost,
  type FetchRequest,
  type FetchResult,
  type FileSystemHost,
  type FullScreenHost,
  globalWebSocketHost,
  hostTouchPoints,
  type MemoryUsage,
  type ModuleCache,
  memoryStore,
  type Navigate,
  type PlatformCapabilities,
  platformCapabilities,
  type ScreenCapabilities,
  type SharedObjectStorage,
  type SocketHost,
  screenCapabilities,
  type WebSocketHost,
  type WorkerHost,
} from "./hosts.js";
import type { LoadedAvm1Input } from "./input/avm1.js";
import type { MenuItem } from "./input/context-menu.js";
import type { GameInputs } from "./input/gamepad.js";
import { pickChecks } from "./input/hit-test.js";
import type { Cursor, PointerInput } from "./input/pointer.js";
import type { TouchInput } from "./input/touch.js";
import { LocalConnections } from "./localconnection.js";
import { type AudioHost, browserAudioHost } from "./media/audio.js";
import { finishSounds, soundHostOf, stopAllSounds, timelineSoundsOf } from "./media/sounds.js";
import {
  airLibrary,
  builtinLibrary,
  playerglobalLibrary,
  playerHooks,
  playerNatives,
} from "./playerglobal/index.js";
import { Clipboard } from "./scripting/clipboard.js";
import { Code } from "./scripting/code.js";
import {
  BroadcastTargets,
  dispatchTo,
  type EventFields,
  heard,
  WeakTargets,
} from "./scripting/events.js";
import { FullScreen } from "./scripting/full-screen.js";
import { type HandedModules, ModuleHandover, ModuleRecorder } from "./scripting/handover.js";
import { Imports } from "./scripting/imports.js";
import { Lifecycle } from "./scripting/lifecycle.js";
import { Loads } from "./scripting/loads.js";
import { Symbols } from "./scripting/symbols.js";
import { Timers } from "./scripting/timers.js";
import { UncaughtErrors } from "./scripting/uncaught.js";
import { type ParentLink, Workers } from "./scripting/workers.js";
import { fetchWhile } from "./signals.js";
import { type StageScaleMode, stageAlignment } from "./stage.js";

// For index.ts, which reaches playerglobal only through here.
export { airLibrary, builtinLibrary, playerglobalLibrary };

type AsObject = avm2.AsObject;
type Value = avm2.Value;

/**
 * The API version a player's SWFs run at, of the series `air` picks.
 * Flash runs the root SWF and everything it loads at the root's
 * (apiVersionOf), which hides what the root's version predates.
 * - "latest", the default: the series' latest, whatever the root.
 * - "root": the root's, from its SWF version, Scripting's `swfVersion`. An
 *   AIR application (one given `application`) stays at the latest until
 *   adl has shown whether its descriptor's namespace gates the API.
 * - a SWF version: a root of that version's, for content whose real root
 *   was another, as a wrapper of another version.
 * A background worker runs at the latest whatever its primordial's, as adl
 * runs one, its root's version or its own SWF's notwithstanding.
 */
export type ApiVersionOption = "latest" | "root" | number;

/** The API version a Scripting's runtime and compiler run at. */
function runtimeApiVersion(
  options: {
    apiVersion?: ApiVersionOption;
    swfVersion?: number;
    application?: AirApplication | null;
    workerParent?: ParentLink | null;
  },
  air: boolean,
): number {
  const option = options.apiVersion ?? "latest";
  let version: number;
  if (
    options.workerParent ||
    option === "latest" ||
    (option === "root" && air && options.application)
  ) {
    version = air ? AIR_API_VERSION : API_VERSION;
  } else if (option === "root") {
    if (options.swfVersion === undefined) {
      throw new TypeError('swf2es: apiVersion "root" needs the root\'s swfVersion');
    }

    version = apiVersionOf(options.swfVersion, air);
  } else {
    version = apiVersionOf(option, air);
  }

  // A version of the other series would name other names: for AIR, 0 is
  // Flash Player's VM_ALLVERSIONS in the compiler and the module cache.
  if (isAirApiVersion(version) !== air) {
    throw new RangeError(
      `swf2es: API version ${version} is not of ${air ? "AIR" : "Flash Player"}'s series`,
    );
  }

  return version;
}

/** AS3 classes placed children are instances of when SymbolClass binds none. */
const DEFAULT_CLASS = {
  shape: "flash.display::Shape",
  morph: "flash.display::MorphShape",
  sprite: "flash.display::MovieClip",
  button: "flash.display::SimpleButton",
  bitmap: "flash.display::Bitmap",
  text: "flash.text::TextField",
  static: "flash.text::StaticText",
};

/**
 * Where playerglobal's Rectangle and Point keep their fields: the slots of
 * their AS3 variables, which compiled code reads directly; under a
 * playerglobal that keeps them otherwise, names no object has, so that
 * the natives read them by name.
 */
export interface GeomSlots {
  x: string;
  y: string;
  width: string;
  height: string;
  pointX: string;
  pointY: string;
}

export class Scripting {
  readonly rt: avm2.Runtime;
  /**
   * The main SWF's application domain, a child of the runtime's root, which
   * holds the player's own classes as Flash's system domain does: a domain
   * made without a parent is the main one's sibling, and sees none of it.
   */
  readonly mainDomain: avm2.Domain;
  /** The SWFs' code, linked into their application domains, and whose code runs. */
  readonly code = new Code(this);
  readonly uncaughtErrors = new UncaughtErrors(this);
  /** What SymbolClass bound, the fonts registered and the sounds' shared decodes. */
  readonly symbols = new Symbols(this);
  /** The SWFs the SWFs import from, each fetched once and linked once into a domain. */
  readonly imports = new Imports(this);
  /** What happens to display objects as they come and go: their events, and the orphans. */
  readonly lifecycle = new Lifecycle(this);
  /** What Loaders, URLStreams and host callbacks asked for, till the frame it comes in. */
  readonly loads: Loads;
  /** The clocks, getTimer's, and the timers that fire by them. */
  readonly timers: Timers;
  /** The system's clipboard as scripts see it, and when they may read or write it. */
  readonly clipboard: Clipboard;
  /** flash.system's workers: this VM's own, and those it started on the host's threads. */
  readonly workers: Workers;
  readonly screenCapabilities: Readonly<ScreenCapabilities>;
  readonly externalInterface: ExternalInterfaceHost | null;
  /** How many calls the page has made into the SWF's ExternalInterface callbacks, which run outside a frame. */
  hostCalls = 0;
  /** Calls to an event's updateAfterEvent, and Stage.color set: a redraw asked for before the next frame. */
  updates = 0;
  /** Mirrors can change while a TextLine removes its old children.
   * Shared elements need one counter across all their text blocks. */
  mirrorChanges = 0;
  /** The requests already prepared by a frame or an intermediate render. */
  private renderedUpdates = 0;
  /** How many goto cycles run inside one another now. */
  private cycles = 0;
  /**
   * Whether the frame's own frame scripts are running: a clip a script
   * makes with `new` then, around a button whose early scripts run, loses
   * its first frame's script to them, as in Flash; one made before keeps it.
   */
  private scriptPhase = false;
  /** The frames whose scripts rounds marked run, for checkRoundLeftOut. */
  private framesMarked = 0;
  /**
   * Whether a round of frame scripts left out as having nothing to do is
   * run anyway and must find nothing: the checked build's tests set it
   * (SWF2ES_CHECKED), to prove the rounds' count (scriptWork) complete.
   * The frame's advances prove theirs with it (display/advance.ts).
   */
  static get checkRounds(): boolean {
    return walkChecks.on;
  }

  static set checkRounds(on: boolean) {
    walkChecks.on = on;
  }

  /**
   * Whether each pick of what is under the pointer is made again in full,
   * without the bounds it passes over what is far from it by, and one left
   * out as nothing changed is made anyway: each must find the same. The
   * checked build's tests set it (SWF2ES_CHECKED), to prove those shortcuts
   * exact (input/hit-test.ts, input/pointer.ts).
   */
  static get checkPicks(): boolean {
    return pickChecks.on;
  }

  static set checkPicks(on: boolean) {
    pickChecks.on = on;
  }
  /** Whether they nested too deep this frame, which stops them all till the next. */
  private overflowed = false;
  /**
   * The clips runFrameScripts visits, a list for each depth it runs inside
   * itself at, kept: the whole display list's every frame, often more than
   * once.
   */
  private readonly scriptQueues: (MovieClip | null)[][] = [];
  private scriptDepth = 0;
  /**
   * The clips whose script for the frame they are on was registered while
   * frame scripts ran, in that order: after the round's walk each runs its
   * frame's script, though one ran there, as Flash runs them; a pass of
   * frame scripts begun inside takes those queued before it, its walk
   * running them in its order (`late-scripts`, `late-queue`).
   */
  private readonly lateScripts: MovieClip[] = [];
  /** How many late scripts each clip ran in the outermost pass under way, up to MAX_LATE_RUNS. */
  private readonly lateRuns = new Map<MovieClip, number>();
  /** How many late scripts all clips ran in the passes under way (lateRun). */
  private lateTotal = 0;
  /** The clips whose frame a round marked lost (MovieClip.scriptLost), cleared as the passes end. */
  private readonly lostScripts: MovieClip[] = [];
  /** queueDue's stack of the clips open in a list it walks (openClip), kept. */
  private readonly openClip: (DisplayObject | null)[] = [];
  private readonly openEnd: number[] = [];
  private readonly openDue: boolean[] = [];
  /** Where in its queue the last walk came to `also`. */
  private alsoAt = 0;
  /**
   * Where an error nothing caught goes as it happens, so that the frame
   * goes on, as in Flash and Ruffle; null to have the frame throw them when
   * it ends.
   */
  readonly onUncaught: ((error: unknown) => void) | null;
  /** Errors kept for the frame's end: all, without onUncaught, else those it threw. */
  private uncaught: unknown[] = [];
  /** Children frames played on placed, to be made alive in the frame's construct phase. */
  private readonly toConstruct: {
    display: DisplayObject;
    character: DisplayCharacter;
    library: Library;
  }[] = [];
  /** What gotos placed before version 10 as a frame script ran, made alive once it returns. */
  private readonly scriptPlaced: {
    placed: { display: DisplayObject; character: DisplayCharacter }[];
    library: Library;
  }[] = [];
  /** The children of the gotos under way placed and not yet made alive, each goto's in order. */
  private readonly placing: {
    placed: { display: DisplayObject; character: DisplayCharacter }[];
    library: Library;
  }[] = [];
  /** flash.net.Socket's TCP: the host's, each connection kept for destroy to close; null for none. */
  readonly socket: SocketHost | null;
  /** air.net.WebSocket's client: the global WebSocket's by default, null for none. */
  readonly webSocket: WebSocketHost | null;
  readonly audio: AudioHost | null;
  private captureHost: CaptureHost | null;
  /** The host as given, released at destroy though a failed prepare dropped it. */
  private readonly captureGiven: CaptureHost | null;
  /** The capture host's prepare, once asked for (prepareCapture), and whether it ended. */
  private captureReady: Promise<void> | null = null;
  private captureSettled = false;
  readonly captureLifetime = new AbortController();
  /** Opens the pages navigateToURL asks for: the browser's window by default, null for none. */
  readonly navigate: Navigate | null;
  readonly fileHost: FileHost | null;
  readonly fileLifetime = new AbortController();
  /** Where the host keeps the compiler's modules across page loads, or nothing does. */
  readonly moduleCache: ModuleCache | null;
  /** The connections open, Sockets' and WebSockets', each closing its transport: what destroy closes. */
  private readonly connections = new Set<{ close(): void }>();
  /** Aborts the fetches of the `fetch` option still under way, once destroyed. */
  private readonly stopped = new AbortController();
  /** Whether destroy has been called: the player plays, loads and connects no more. */
  destroyed = false;
  readonly localConnections: LocalConnections;
  /** Whether sendToURL sends, as an embedding's allowNetworking "internal" or "none" has it not. */
  readonly sendToUrl: boolean;
  /** Takes what fscommand sends, or nothing does. */
  readonly fsCommand: ((command: string, args: string, callers: string[]) => void) | null;
  /** What System.gc asks of the host, or nothing does. */
  readonly collectGarbage: (() => void) | null;
  /** What flash.system.System reports of memory: the host's, or none, where it reports 0. */
  readonly memory: (() => MemoryUsage) | null;
  /** What System.exit asks for, with its code: a host that can end the player; none by default. */
  readonly exit: ((code: number) => void) | null;
  /** What plays every library's timeline and button sounds. */
  private readonly timelineSounds = timelineSoundsOf(soundHostOf(this));
  /** The host's fetch of a URL's bytes, for Loader.load, aborted when the load is closed or replaced; null where there is none. */
  fetch: FetchHost | null = null;
  /** Decodes the images of a SWF's JPEG tags as it is linked; the browser's by default, or Wuffs' where there is none (images.ts' decodeImage), null for none. */
  readonly decodeImage: ImageDecode | null;
  /**
   * How BitmapData.draw renders a display object, set by the host once it
   * has a renderer (a RenderView); null where there is none.
   */
  drawer: Drawer | null = null;
  /**
   * Shows NativeMenu.display's menu at a point on the stage, set by the host
   * that shows the player's own menu (scene/context-menu.ts); null where
   * there is none, and display shows nothing.
   */
  showMenu: ((items: MenuItem[], stageX: number, stageY: number) => void) | null = null;
  /** The main SWF's URL, as its LoaderInfo reports it. */
  url = "file:///";
  /** Security.sandboxType, as the host placed the SWF: "remote" by default, a web page's; "application" in AIR. */
  readonly sandboxType: string;
  /** Whether the SWFs see AIR's API, as in AIR, rather than Flash Player's plugin's. */
  readonly air: boolean;
  /** The AIR application the SWFs are, in AIR: its launch and window (NativeApplication). */
  readonly application: AirApplication | null;
  /** In AIR, the host's file system, which flash.filesystem.File reads. */
  readonly fileSystem: FileSystemHost | null;
  /** In AIR, where EncryptedLocalStore keeps its items: the host's, or one of its own in memory. */
  readonly encryptedStore: EncryptedStoreHost | null;
  /**
   * Takes the policy files Security.loadPolicyFile names, resolved, for a
   * host that judges requests by them; nothing does by default, as a
   * browser's fetch knows only CORS.
   */
  readonly loadPolicyFile: ((url: string) => void) | null;
  /** Where every relative URL the SWFs ask for resolves, where the host gives one; else against the SWF's. */
  readonly base: string | null;
  /** Where local SharedObjects are kept (flash/net/SharedObject.ts). */
  readonly storage: SharedObjectStorage;
  /** Writes every SharedObject a script opened, set by their natives; destroy calls it. */
  flushSharedObjects: (() => void) | null = null;
  /** What Capabilities reports of the system (flash/system/Capabilities.ts). */
  readonly platform: PlatformCapabilities;
  /** How many touches the host's screen takes at once: none where it has no touch screen. */
  readonly maxTouchPoints: number;
  /** Polled only once the SWF asks for game controllers. */
  gameInputs?: GameInputs;
  /**
   * Multitouch.inputMode: "gesture" where the host takes touches, as Flash
   * starts on a touch screen; "none" where it does not, which Flash keeps
   * there whatever a script sets (measured in adl and Flash Player 32).
   */
  inputMode: "none" | "gesture" | "touchPoint";
  /** Multitouch.mapTouchToMouse, AIR's: whether the primary touch moves the mouse in touchPoint mode too. */
  mapTouchToMouse = true;
  /** Where its events keep what dispatch reads and writes (scripting/events.ts's eventFields). */
  eventFields: EventFields | null = null;
  /** Where Rectangle and Point keep their fields, found by geomSlots. */
  geomSlots: GeomSlots | null = null;
  /** The display object the next DisplayObject allocation is for, while the player constructs a timeline child's class. */
  pending: DisplayObject | null = null;
  /** The stage, once the player has made it, and the root it holds. */
  stage: Container | null = null;
  /** stage.focus: the object keys go to, a TextField that edits with them; null for the stage. */
  focus: DisplayObject | null = null;
  /**
   * Whether the focus's yellow rectangle shows (input/keyboard.ts,
   * highlighted): Tab or a script moved the focus, and no press came since.
   */
  focusHighlight = false;
  /** Stage.stageFocusRect: whether an object whose focusRect is null shows the rectangle. */
  stageFocusRect = true;
  root: MovieClip | null = null;
  library: Library | null = null;
  /** Whether a script asked the stage to render (Stage.invalidate). */
  invalidated = false;
  /** The objects whose scrollRect was set since the last frame was drawn, which it takes effect at. */
  readonly scrolled = new Set<DisplayObject>();
  /**
   * What finishes once this frame's EXIT_FRAME has gone, the frame's ends
   * after it: an asynchronous ShaderJob's result and its COMPLETE, as adl
   * delivers them, before the timers that fall between frames.
   */
  readonly afterExitFrame: (() => void)[] = [];
  /** The clip whose frame script is running, while one is: a goto it asks for waits for it to return. */
  inFrameScript: MovieClip | null = null;
  /** The display objects listening for each frame event, in the order they first listened; a broadcast reaches these. */
  readonly broadcasts = new Map<string, BroadcastTargets>();
  /** The same lists, for a walk by index that makes no iterator; the map never lets one go. */
  readonly broadcastSets: BroadcastTargets[] = [];
  /** The dispatchers listening for ACTIVATE or DEACTIVATE, held weakly. */
  private readonly activation = new Map<string, WeakTargets>();
  /** What flash.display.Stage reports and sets; the player copies the frame rate back each frame. */
  stageWidth = 0;
  stageHeight = 0;
  stageScaleMode: StageScaleMode = "showAll";
  stageAlign = "";
  /** A script's setting takes precedence over the embedding's defaults. */
  stageScaleModeSet = false;
  stageAlignSet = false;
  /** A host updates placement synchronously before the setter returns. */
  onStageLayout: (() => void) | null = null;
  /** Stage.displayState and fullScreenSourceRect, and the host's full screen behind them. */
  readonly fullScreen: FullScreen;
  /** Stage.color's 0xRRGGBB, the SWF's background until a script sets it; null before the stage is made. */
  stageColor: number | null = null;
  /**
   * What the host shows, in stage coordinates: margins past the stage's
   * edges take the pointer too, at negative coordinates or past its size.
   * A size of 0 is the stage's.
   */
  stageViewportX = 0;
  stageViewportY = 0;
  stageViewportWidth = 0;
  stageViewportHeight = 0;
  /**
   * Stage.contentsScaleFactor: the screen's pixels to a stage pixel, which a
   * Stage3D back buffer configured for best resolution is drawn at. A host
   * sets it (setContentsScaleFactor); 1 by default.
   */
  contentsScaleFactor = 1;
  /** Told once contentsScaleFactor changes, as Stage3D's back buffers follow it. */
  readonly contentsScaleListeners = new Set<() => void>();
  /** The latest pointer position in stage coordinates. */
  mouseStageX = 0;
  mouseStageY = 0;
  frameRate = 24;
  /** Frames played since the start. */
  frames = 0;
  quality = "HIGH";
  showDefaultContextMenu = true;
  /** Display objects made with an AS3 object, which Flash numbers for their default names. */
  instances = 0;
  private statusClass: AsObject | null = null;
  /** The system cursor is visible until flash.ui.Mouse hides it. */
  mouseVisible = true;
  /** Mouse.cursor: "auto" for the player's choice, a flash.ui.MouseCursor name or a registered one. */
  mouseCursor = "auto";
  /** The cursors Mouse.registerCursor registered, by name, as CSS cursor values. */
  readonly cursors = new Map<string, Cursor>();
  pointer: PointerInput | null = null;
  /** The touch points, where the host has a pointer: where each is, for Sprite.startTouchDrag. */
  touch: TouchInput | null = null;
  /** Created only when a Loader holds AVM1 content. */
  avm1Input: LoadedAvm1Input | null = null;
  /** Whether an HTML assignment drops its final line break, as some players do. */
  readonly trimTrailingHtmlBreak: boolean;

  constructor(
    readonly codegen: Codegen,
    options: Omit<avm2.RuntimeOptions, "apiVersion"> & {
      /** The API version the SWFs run at (ApiVersionOption): "latest" by default. */
      apiVersion?: ApiVersionOption;
      fetch?: FetchHost;
      url?: string;
      localConnections?: LocalConnections;
      /**
       * Security.sandboxType: "remote", "localWithFile", "localWithNetwork"
       * or "localTrusted", as the host placed the SWF; "remote" by default,
       * "application", AIR's application sandbox, with `air`.
       */
      sandboxType?: string;
      /**
       * Whether the SWFs play as an AIR application's: AIR's series of API
       * versions, so that NativeApplication, File and the rest of AIR's
       * are defined, and AIR's application sandbox. False by default, as
       * in Flash Player's plugin, where a SWF looks them up to find it is
       * not in AIR. Capabilities stay the host's.
       */
      air?: boolean;
      /**
       * With `air`, the application the SWFs are: its descriptor, its
       * launch's arguments and its window, which NativeApplication and
       * Stage.nativeWindow give; without one, there is no window.
       */
      application?: AirApplication | null;
      /** With `air`, the file system flash.filesystem.File reads; without one, a File finds nothing. */
      fileSystem?: FileSystemHost | null;
      /**
       * With `air`, where EncryptedLocalStore keeps its items; without
       * one, in memory, for as long as the SWFs play.
       */
      encryptedStore?: EncryptedStoreHost | null;
      /** Takes the URLs Security.loadPolicyFile names, resolved: an "xmlsocket:" one as given. */
      loadPolicyFile?: (url: string) => void;
      /**
       * Where the SWFs' relative URLs resolve, as a page's `base` parameter
       * has Flash resolve them all; against the URL of the SWF that asks
       * by default.
       */
      base?: string;
      /**
       * The main SWF's flashvars, as a page's FlashVars give them: its
       * loaderInfo.parameters, after its URL's query, whose names they
       * override, as Ruffle's do.
       */
      parameters?: Readonly<Record<string, string>>;
      /** Where local SharedObjects are kept: localStorage by default where the host has it, else memory. */
      storage?: SharedObjectStorage;
      /** What Capabilities reports of the system: by default the browser's, as Flash Player 32's plugin. */
      platform?: Partial<PlatformCapabilities>;
      /** How many touches the screen takes at once: by default the browser's navigator.maxTouchPoints, 0 without one. */
      maxTouchPoints?: number;
      externalInterface?: ExternalInterfaceHost;
      capture?: CaptureHost | null;
      socket?: SocketHost;
      webSocket?: WebSocketHost | null;
      audio?: AudioHost | null;
      navigate?: Navigate | null;
      fileHost?: FileHost | null;
      /** Where scripts' writes to the clipboard go outside a copy event: the browser's by default, null for none. */
      clipboard?: ClipboardHost | null;
      /**
       * What fscommand sends: a plug-in's page gets it as its DoFSCommand
       * call; none by default. The SWF chooses both strings: never evaluate
       * them, or use them as a URL or as HTML. `callers` is the calling
       * SWF's URL, or every loaded SWF's where the caller cannot be told:
       * a host that checks them lets the command through only if all pass.
       */
      fsCommand?: ((command: string, args: string, callers: string[]) => void) | null;
      /**
       * What System.gc asks for: a collection, which a host able to force
       * one may make once the frame's script returns (as V8 keeps what a job
       * has reached through a WeakRef until the job ends); none by default,
       * which leaves it to JavaScript's collector, as a page has no other.
       */
      collectGarbage?: (() => void) | null;
      /**
       * What flash.system.System reports of memory, in bytes: none by
       * default, where System reports 0. browserMemory() reads the
       * browser's where it tells it, the whole page's heap; nodeMemory()
       * (@swf2es/player-hosts/node) the process's.
       */
      memory?: (() => MemoryUsage) | null;
      /**
       * What System.exit asks for, with its code, as Flash Player's
       * standalone player quit: none by default, as a page's plug-in
       * ignored it.
       */
      exit?: ((code: number) => void) | null;
      /** Whether sendToURL sends: true by default; false drops what it sends, as allowNetworking "internal" did. */
      sendToUrl?: boolean;
      /** Where to keep compiled modules across page loads: none by default (see ModuleCache). */
      moduleCache?: ModuleCache | null;
      decodeImage?: ImageDecode | null;
      screenCapabilities?: Partial<ScreenCapabilities>;
      /**
       * The host's full screen, which Stage.displayState asks for; none by
       * default, which leaves the stage in its "normal" state.
       */
      fullScreen?: FullScreenHost | null;
      /**
       * Starts the threads background Workers run on (docs/workers.md);
       * none by default, which leaves Worker.isSupported false.
       */
      workerHost?: WorkerHost | null;
      /** Where this VM is a background worker's: how it reaches the primordial (scripting/workers.ts). */
      workerParent?: ParentLink | null;
      /**
       * A background worker's: the primordial's modules, which it loads in
       * place of compiling the same ABCs (scripting/handover.ts).
       */
      handedModules?: HandedModules | null;
      /** Drop the final newline produced by an HTML paragraph or BR. */
      trimTrailingHtmlBreak?: boolean;
      /**
       * The clock getTimer reads, in milliseconds: by default
       * `performance.now`, as Flash's runs on in real time, while a script
       * does too; null for the frame clock, which a frame moves and nothing
       * else, the same on every run, as tests that compare traces want.
       * With a clock, timers fire by the host's time, the sum of the
       * intervals it passes to advance() (started at this clock's), and this
       * clock tells the time between calls. Readings that are not finite
       * are skipped, and one that goes back counts as no time.
       */
      realTime?: (() => number) | null;
      /**
       * Each error that no script caught, as it happens: any listener's,
       * whoever dispatched, a frame script's, a constructor's, a load's,
       * those between frames, in a pointer, keyboard or ExternalInterface
       * handler, too. Without it, the frame throws them to its caller once
       * it has ended, those between frames with the next frame's. An error
       * the hook throws is thrown so too.
       */
      onUncaught?: (error: unknown) => void;
    } = {},
  ) {
    this.localConnections = options.localConnections ?? new LocalConnections();
    this.screenCapabilities = screenCapabilities(options.screenCapabilities);
    this.fullScreen = new FullScreen(this, options.fullScreen ?? null);
    this.trimTrailingHtmlBreak = options.trimTrailingHtmlBreak ?? false;
    this.timers = new Timers(this, options);
    this.decodeImage = options.decodeImage === undefined ? decodeImage : options.decodeImage;
    this.externalInterface = options.externalInterface ?? null;
    const socket = options.socket;
    const secure = socket?.secure;
    this.socket = socket
      ? {
          connect: (host, port, events, connectOptions) =>
            this.track(events, (tracked) => socket.connect(host, port, tracked, connectOptions)),
          secure: secure && {
            isCertificate: (bytes) => secure.isCertificate(bytes),
            connect: (host, port, events, connectOptions) =>
              this.track(events, (tracked) => secure.connect(host, port, tracked, connectOptions)),
          },
        }
      : null;
    const webSocket = options.webSocket === undefined ? globalWebSocketHost() : options.webSocket;
    this.webSocket = webSocket
      ? {
          connect: (url, protocols, events) =>
            this.track(events, (tracked) => webSocket.connect(url, protocols, tracked)),
        }
      : null;
    this.onUncaught = options.onUncaught ?? null;
    this.captureHost = options.capture ?? null;
    this.captureGiven = this.captureHost;
    this.audio = options.audio === undefined ? browserAudioHost() : options.audio;
    this.fileHost = options.fileHost === undefined ? browserFileHost() : options.fileHost;
    this.navigate = options.navigate === undefined ? browserNavigate() : options.navigate;
    this.clipboard = new Clipboard(
      options.clipboard === undefined ? browserClipboard() : options.clipboard,
    );
    this.fsCommand = options.fsCommand ?? null;
    this.collectGarbage = options.collectGarbage ?? null;
    this.memory = options.memory ?? null;
    this.exit = options.exit ?? null;
    this.workers = new Workers(this, options);
    const apiVersion = runtimeApiVersion(options, options.air ?? false);
    // Modules compiled at another version than this VM's would see other names.
    if (options.handedModules && options.handedModules.apiVersion === apiVersion) {
      const handover = new ModuleHandover(options.handedModules);
      this.code.handover = handover;
      this.codegen = handover.guard(codegen);
    } else if (options.workerHost && !options.workerParent) {
      this.code.recorder = new ModuleRecorder();
    }
    this.sendToUrl = options.sendToUrl ?? true;
    this.moduleCache = options.moduleCache ?? null;
    const fetch = options.fetch;
    this.fetch = fetch
      ? (request, signal, progress) =>
          fetchWhile(
            (r: FetchRequest, s: AbortSignal) => fetch(r, s, progress),
            request,
            this.stopped.signal,
            signal,
          )
      : null;
    this.url = options.url ?? this.url;
    this.air = options.air ?? false;
    this.application = this.air ? (options.application ?? null) : null;
    this.fileSystem = this.air ? (options.fileSystem ?? null) : null;
    this.encryptedStore = this.air ? (options.encryptedStore ?? memoryStore()) : null;
    this.sandboxType = options.sandboxType ?? (this.air ? "application" : "remote");
    this.loadPolicyFile = options.loadPolicyFile ?? null;
    this.base = options.base ?? null;
    this.loads = new Loads(this, options);
    this.storage = options.storage ?? defaultStorage();
    this.platform = { ...platformCapabilities(), ...options.platform };
    this.maxTouchPoints = Math.max(0, Math.floor(options.maxTouchPoints ?? hostTouchPoints()) || 0);
    this.inputMode = this.maxTouchPoints > 0 ? "gesture" : "none";
    // One version for the compiler and the runtime, so that what code sees by name it sees by a string too.
    this.rt = new avm2.Runtime(
      (rt) => ({ ...avm2.builtinNatives(rt), ...playerNatives(this) }),
      { ...avm2.builtinHooks(), ...playerHooks(this) },
      {
        // What a SWF's catch swallowed is still said, as an uncaught one is.
        onUnsupported: (message) => console.warn(`${message} (caught by the SWF)`),
        ...options,
        apiVersion,
      },
    );
    this.mainDomain = this.rt.childDomain(this.rt.root);
    this.codegen.reset(this.rt.apiVersion);
  }

  /** Load the libraries the SWF's code links against (builtin, playerglobal), whose scripts run on first use. */
  loadLibraries(abcs: Uint8Array[]): Promise<void> {
    // A background worker's thread loads them too.
    this.workers.libraries.push(...abcs);
    return this.code.loadLibraries(abcs);
  }

  /** Resolves once every load and host request so far is ready or failed (Loads.settled). */
  settled(): Promise<void> {
    return this.loads.settled();
  }

  /** Whether the time since the host's last call was a load from bytes' (Loads.heldTime). */
  heldTime(): boolean {
    return this.loads.heldTime();
  }

  /** Whether the next frame waits for a load from bytes still compiling (Loads.holdsFrame). */
  holdsFrame(): boolean {
    return this.loads.holdsFrame();
  }

  /** Camera's and Microphone's host, or none. */
  get capture(): CaptureHost | null {
    return this.captureHost;
  }

  /**
   * Whether the capture host has yet to read its devices, which code that
   * names them waits for: until its prepare ends, not only until it starts.
   */
  get captureUnprepared(): boolean {
    return !this.captureSettled && !!this.captureHost?.prepare;
  }

  /**
   * The capture host prepared, once: Camera.names and the rest answer at
   * once, so the code of a SWF that names them runs only after (Code.link).
   * With capture refused already, nothing is read. A prepare that fails,
   * or throws before it returns a promise, leaves no host, as one that
   * answers false: never a failed load, nor another try for each SWF.
   */
  prepareCapture(): Promise<void> {
    if (!this.captureReady) {
      const host = this.captureHost;
      const settle = (ready: boolean) => {
        if (!ready && this.captureHost === host) {
          this.captureHost = null;
        }

        this.captureSettled = true;
      };
      if (!host?.prepare || this.captureLifetime.signal.aborted) {
        settle(true);
        this.captureReady = Promise.resolve();
      } else {
        this.captureReady = Promise.resolve()
          .then(() => host.prepare?.() ?? true)
          .then(settle, () => settle(false));
      }
    }

    return this.captureReady;
  }

  /**
   * Stop for good, as a page that takes its player away needs: the open
   * SharedObjects are written, as Flash wrote them as a SWF went, the sounds
   * stop and the audio host closes, the open Sockets and WebSockets close,
   * and the fetches under way are aborted. Left open, a connection kept
   * receiving and queueing for a player no one plays, and its listeners
   * kept the player alive. What arrives after is never delivered, as no
   * frame plays again (Player.destroy).
   */
  destroy(): void {
    this.onStageLayout = null;
    this.contentsScaleListeners.clear();
    this.fileLifetime.abort();
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.gameInputs?.destroy();
    this.captureLifetime.abort();
    this.captureGiven?.release?.();
    this.loads.destroyAvm1();
    this.workers.stopAll();
    this.code.recorder?.drop();
    this.localConnections.destroy(this);
    this.flushSharedObjects?.();
    stopAllSounds(this);
    this.audio?.close?.();
    for (const connection of [...this.connections]) {
      connection.close();
    }

    this.stopped.abort();
    avm2.clearPropertyCaches();
  }

  /**
   * A host's connection kept among `connections` from its connect till
   * either end closes it: `connect` is given `events` with a close that
   * forgets it, and the transport it returns is wrapped likewise.
   */
  private track<
    E extends { close(...args: never[]): void; error(...args: never[]): void },
    T extends { send(data: never): void; close(code?: number): void },
  >(events: E, connect: (events: E) => T): T {
    let open = true;
    const entry = { close: () => {} };
    const forget = () => {
      open = false;
      this.connections.delete(entry);
    };
    const transport = connect({
      ...events,
      close: (...args: never[]) => {
        forget();
        events.close(...args);
      },
      // Refused or failed: a host need not close it after, nor destroy.
      error: (...args: never[]) => {
        forget();
        events.error(...args);
      },
    });
    entry.close = () => {
      forget();
      transport.close();
    };
    if (open) {
      this.connections.add(entry);
    }

    // A WebSocket host's frames, where it sends them (WebSocketTransport.frame): a close frame
    // ends the connection as close does.
    const frame = (transport as { frame?: (opcode: number, payload: Uint8Array) => void }).frame;
    return {
      send: (data: never) => transport.send(data),
      close: (code?: number) => {
        forget();
        transport.close(code);
      },
      ...(frame && {
        frame: (opcode: number, payload: Uint8Array) => {
          if (opcode === 8) {
            forget();
          }

          frame.call(transport, opcode, payload);
        },
      }),
    } as T;
  }

  /** SymbolClass: bind the SWF's characters to their classes, in its library, and the library to this. */
  bind(swf: Swf, library: Library): void {
    this.symbols.bind(swf, library);

    library.construct = (display, character) => this.construct(display, character, library);
    library.uncaught = (error) => this.reportUncaught(error, library);
    library.constructLater = (display, character) => {
      // Its class is ready as the frame plays, its script run, as the frame's
      // tags have it in Flash; only the instance waits (`delayed_symbolclass`).
      const own = libraryOf(character, library);
      const name = own.classes.get(character.id);
      if (name) {
        this.rt.classNamed(name, own.domain ?? null);
      }

      this.toConstruct.push({ display, character, library: own });
    };
    library.constructPlaced = (placed) => {
      const goto = { placed, library };
      // Before version 10, what another frame script's goto places is made
      // once that script returns, as adl has it (`late-scripts-9`).
      if (this.inFrameScript !== null && (library.version ?? 10) <= 9) {
        this.scriptPlaced.push(goto);
        return;
      }

      this.placing.push(goto);
      try {
        this.constructGoto(goto);
      } finally {
        this.placing.splice(this.placing.indexOf(goto), 1);
      }
    };
    // Flash names what a timeline places as it places it, before any
    // constructor runs, a field's initializer's among them, and what a
    // clip's first frame places, depth first: instance1, instance2, ... in
    // that order, the named ones taking none: a clip has its own first
    // frame placed then, as Flash Player 32 numbered them.
    library.placed = (display) => {
      if (display.name === "") {
        display.name = `instance${++this.instances}`;
      }

      if (display instanceof MovieClip) {
        display.timelineChild = true;
        display.placeFirstFrame();
      }
    };
    library.passedOver = (count) => {
      this.instances += count;
    };
    library.removing = (display, byTimeline) => this.lifecycle.removing(display, byTimeline);
    library.placedSymbol = (className) =>
      this.symbols.placedSymbol(className, library.domain ?? this.mainDomain);
    library.classFont = (className) =>
      this.symbols.classFont(className, library.domain ?? this.mainDomain);
    library.sounds = this.timelineSounds;
  }

  /**
   * The AS3 object of a timeline child the player just made: an instance
   * of the class SymbolClass binds its character to, else of MovieClip or
   * Shape, constructed with `display` as its other face. A clip's first
   * frame is entered by Sprite's constructChildren on the way.
   */
  construct(display: DisplayObject, character: DisplayCharacter, timeline: Library): void {
    // An imported character is its own SWF's: its class is bound by its id
    // there, and its states are of that SWF's characters.
    const library = libraryOf(character, timeline);
    // Flash exposes placed metadata only after the child's constructor returns.
    const bytes = display.metaData;
    display.metaData = null;
    const metaData = bytes === null ? null : this.readMetaData(bytes);

    // Its first frame's children are there before its constructor runs, made alive in its
    // super(), and named after it, as what a button's states hold is (library.placed).
    if (display instanceof MovieClip) {
      if (display.name === "") {
        display.name = `instance${++this.instances}`;
      }

      display.timelineChild = true;
      display.placeFirstFrame();
    }

    const name = library.classes.get(character.id) ?? DEFAULT_CLASS[character.type];
    const domain = library.domain ?? null;
    // Flash gives the parent a property of the child's instance name, which
    // a sealed class without it refuses: ReferenceError #1056, as Flash.
    const named = (object: avm2.AsObject) => {
      const parent = display.parent?.object;
      if (parent && display.timelineNamed) {
        this.rt.setProperty(parent, avm2.qname(avm2.publicNs, display.name), object);
      }
    };
    // A button's states are made before its constructor runs, as Flash has
    // them; in a SWF after 9, one whose up state has a clip has a frame run
    // then too: the frame scripts due on the display list, the orphans and
    // what scripts made, the button's states up, over, down, hit among them
    // (`button-frame-order`, Ruffle's frame_script_button_order). Its parent
    // has its property by then, as scripts there find it (`simplebutton_symbolclass`).
    if (display instanceof ButtonObject && character.type === "button") {
      // Named before its states, as Flash names an object when it is made.
      if (display.name === "") {
        display.name = `instance${++this.instances}`;
      }

      this.makeButtonStates(display, character, library);
      if ((library.version ?? 10) > 9 && hasClip(display.upState)) {
        const cls = this.rt.classNamed(name, domain);
        this.pending = display;
        let object: avm2.AsObject | null;
        try {
          object = this.rt.allocate(cls);
        } finally {
          this.pending = null;
        }

        // A name the parent refuses is thrown once the button is constructed, as another child's is.
        let refused: { error: unknown } | null = null;
        if (object) {
          try {
            named(object);
          } catch (error) {
            refused = { error };
          }
        }

        display.firstScripts = true;
        // What is placed and not yet alive is made first, as a frame's
        // construct phase makes it: the frame's other children, and those
        // of the gotos under way, which their parents' listeners look for.
        this.constructPending();
        for (const goto of [...this.placing]) {
          this.constructGoto(goto);
        }

        this.broadcast("frameConstructed");
        this.runFrameScripts(this.stage ?? display, display);
        this.broadcast("exitFrame");
        if (object) {
          this.rt.constructSuper(cls, object);
          if (bytes !== null) {
            object.$metaData = metaData;
          }

          if (refused) {
            throw refused.error;
          }

          this.lifecycle.added(display);
          return;
        }
      }
    }

    const object =
      character.type === "bitmap" && display instanceof BitmapObject
        ? this.constructBitmap(display, name, domain)
        : this.constructAs(display, this.rt.classNamed(name, domain));
    if (bytes !== null) {
      object.$metaData = metaData;
    }

    named(object);
    this.lifecycle.added(display);
  }

  private readMetaData(raw: Uint8Array): avm2.Value {
    const bytes = new avm2.Bytes(this.rt, {});
    bytes.write(raw);
    bytes.position = 0;

    return new avm2.Amf3Reader(this.rt, bytes).value();
  }

  /**
   * A bitmap a timeline placed: a Bitmap, or the Bitmap subclass bound to
   * it. A class extending BitmapData bound to it is its data's, made with
   * (1, 1) where PlaceObject3 has HasImage; without it Flash constructs
   * the class as a display object's and refuses it, TypeError 2022.
   */
  private constructBitmap(
    display: BitmapObject,
    name: string,
    domain: avm2.Domain | null,
  ): AsObject {
    const cls = this.rt.classNamed(name, domain);
    if (!extendsClass(cls, "flash.display::BitmapData")) {
      return this.constructAs(display, cls);
    }

    if (!display.hasImage) {
      this.rt.construct(cls);
      throw this.rt.error("TypeError", 2022, `${name.replace(/^.*::/, "")}$`);
    }

    const data = this.rt.construct(cls, 1, 1);
    return this.constructAs(display, this.rt.classNamed("flash.display::Bitmap"), data);
  }

  /** Construct `cls` for `display`: the allocation hook takes it as the instance's other face. */
  constructAs(display: DisplayObject, cls: AsObject, ...args: Value[]): AsObject {
    this.pending = display;
    try {
      return this.rt.construct(cls, ...args);
    } finally {
      this.pending = null;
    }
  }

  /** A button's states from its records, each a Sprite of its characters where it has other than one, all constructed. */
  makeButtonStates(button: ButtonObject, character: ButtonCharacter, bound: Library): void {
    const library = libraryOf(character, bound);
    const sprite = this.rt.classNamed("flash.display::Sprite");
    buttonStates(
      button,
      character,
      library,
      (display, c) => this.construct(display, c, library),
      (holder) => this.constructAs(holder, sprite),
    );
  }

  /** A flash.events.Event of `type`. */
  event(type: string, bubbles = false): AsObject {
    return this.rt.construct(this.rt.classNamed("flash.events::Event"), type, bubbles, false);
  }

  /**
   * Flash Player's status event, after the bytes. In AIR too its response URL and headers stay
   * at their defaults; `redirected` alone tells of the response.
   */
  httpStatus(status: number, redirected = false): AsObject {
    return this.statusEvent("httpStatus", status, redirected);
  }

  /**
   * AIR's status event for `result`, the response to a request for `url`, or null where AIR
   * dispatches none: outside AIR, for a file, and where no response came.
   */
  httpResponseStatus(result: FetchResult, url: string): AsObject | null {
    const responseUrl = result.url ?? url;
    if (!this.air || result.local || result.status === 0 || !/^https?:/i.test(responseUrl)) {
      return null;
    }

    const rt = this.rt;
    const event = this.statusEvent("httpResponseStatus", result.status, result.url !== undefined);
    const header = rt.classNamed("flash.net::URLRequestHeader");
    const status = event as As3<"flash.events::HTTPStatusEvent">;
    rt.setProp(status, "responseURL", responseUrl);
    rt.setProp(
      status,
      "responseHeaders",
      rt.array(result.headers.map(([name, value]) => rt.construct(header, name, value))),
    );

    return event;
  }

  private statusEvent(type: string, status: number, redirected: boolean): AsObject {
    let cls = this.statusClass;
    if (!cls) {
      cls = this.rt.classNamed("flash.events::HTTPStatusEvent");
      this.statusClass = cls;
    }

    return this.rt.construct(cls, type, false, false, status, redirected);
  }

  /** The display objects a broadcast of `type` reaches, for EventDispatcher to keep. */
  broadcastTargets(type: string): BroadcastTargets {
    let targets = this.broadcasts.get(type);
    if (!targets) {
      targets = new BroadcastTargets();
      this.broadcasts.set(type, targets);
      this.broadcastSets.push(targets);
    }

    return targets;
  }

  /** Embedding defaults apply until ActionScript sets the corresponding property. */
  setStageDefaults(scaleMode: StageScaleMode, align: string): void {
    if (!this.stageScaleModeSet) {
      this.stageScaleMode = scaleMode;
    }
    if (!this.stageAlignSet) {
      this.stageAlign = stageAlignment(align);
    }
  }

  /** The screen's pixels to a stage pixel, as the host shows the stage now; 1 for one not finite and above 0. */
  setContentsScaleFactor(value: number): void {
    // An AIR application draws at the screen's pixels only where its descriptor asks for
    // them, as AIR 51 does on Windows; otherwise the system stretches it, and it reads 1.
    const scale = Number.isFinite(value) && value > 0 && this.screenResolution() ? value : 1;
    if (scale === this.contentsScaleFactor) {
      return;
    }

    this.contentsScaleFactor = scale;
    for (const listener of this.contentsScaleListeners) {
      listener();
    }
  }

  /** Whether the SWFs may draw at the screen's pixels: an AIR application's initial window asks. */
  private screenResolution(): boolean {
    if (!this.air) {
      return true;
    }

    const initial = /<initialWindow>([\s\S]*?)<\/initialWindow>/.exec(
      this.application?.descriptor ?? "",
    );
    return /<requestedDisplayResolution>\s*high\s*</.test(initial?.[1] ?? "");
  }

  /** The host's visible size in noScale, the authored size in other modes. */
  resizeStage(width: number, height: number): void {
    if (width === this.stageWidth && height === this.stageHeight) {
      return;
    }

    this.stageWidth = width;
    this.stageHeight = height;
    if (this.stageScaleMode !== "noScale") {
      return;
    }

    const stage = this.stage?.object;
    if (stage && heard(stage, "resize")) {
      dispatchTo(this, stage, this.event("resize"));
    }

    // Then the loaded AVM1 movies' Stage.onResize (Flash Player 32).
    this.loads.stageResized();
  }

  /** A script's scale mode, one of AS3's names: the host lays the stage out again for a new one. */
  setStageScaleMode(mode: StageScaleMode): void {
    this.stageScaleModeSet = true;
    if (mode !== this.stageScaleMode) {
      this.stageScaleMode = mode;
      this.onStageLayout?.();
    }
  }

  /** A script's alignment, as stageAlignment gives it. */
  setStageAlign(align: string): void {
    this.stageAlignSet = true;
    if (align !== this.stageAlign) {
      this.stageAlign = align;
      this.onStageLayout?.();
    }
  }

  /** The dispatchers a broadcast of ACTIVATE or DEACTIVATE reaches, for EventDispatcher to keep. */
  activationTargets(type: string): WeakTargets {
    let targets = this.activation.get(type);
    if (!targets) {
      targets = new WeakTargets();
      this.activation.set(type, targets);
    }

    return targets;
  }

  /**
   * Dispatch ACTIVATE or DEACTIVATE to every EventDispatcher that listens
   * for it and is still alive, display object or not, in the order they
   * first listened, each its own event and its own target only. Flash
   * documents them on EventDispatcher itself, unlike a frame's events.
   */
  broadcastActivation(type: "activate" | "deactivate"): void {
    for (const target of this.activation.get(type)?.live() ?? []) {
      dispatchTo(this, target, this.event(type));
    }
  }

  /**
   * Dispatch an event of `type` to every display object that listens for
   * it, in the order they first listened, each its own event and target.
   * RENDER reaches only objects on stage; the other frame events reach
   * off-stage objects too. None has a capture or bubble phase.
   */
  broadcast(type: string): void {
    const targets = this.broadcasts.get(type);
    if (!targets) {
      return;
    }

    for (const target of targets.live()) {
      if (type === "render" && !this.lifecycle.onStage(target.$display)) {
        continue;
      }

      dispatchTo(this, target, this.event(type));
    }
  }

  /**
   * An error that no script caught: an UncaughtErrorEvent for its SWF's
   * listeners (scripting/uncaught.ts), then the host's unless one of them
   * prevented that. `by` is the function the player called, or the SWF it
   * is of, where that is known.
   */
  readonly reportUncaught = (error: unknown, by: Value | Library = null): void => {
    this.uncaughtErrors.report(error, by);
  };

  /** An uncaught error for the host: to its hook now, or kept for the frame's end. */
  readonly tellHost = (error: unknown): void => {
    if (!this.onUncaught) {
      this.uncaught.push(error);
      return;
    }

    // A hook that throws stops nothing here either: its error is thrown
    // when the frame ends, after the listeners and scripts that follow.
    try {
      this.onUncaught(error);
    } catch (hookError) {
      this.uncaught.push(hookError);
    }
  };

  /**
   * Run the frame scripts of the clips that entered a frame with one since
   * they last ran: the orphans' first, newest first, then those under
   * `root`, each in tree order: a clip's own, again for the frame a goto of
   * its own lands it on, then its children's, as Flash runs a parent's
   * landing script before a child the jump made; after each round's walk,
   * those registered as scripts ran (lateScripts). A clip a script removes
   * still runs its own, as Flash queues them first. Rounds until none is
   * left, bounded, as a script that jumps on every run would never settle.
   * `also`, a button being made, is visited after them all, for one none
   * of them has; a clip visited twice still runs a frame's script once.
   */
  runFrameScripts(root: DisplayObject, also: DisplayObject | null = null): void {
    // A script's error is reported apart: its goto still happens, and the
    // scripts after it still run, as in Flash (the unit test "a frame
    // script's goto happens though the script throws after it").
    // Overflowed, cycles stop their script loops; the frame's own pass goes on.
    const stopped = () => this.overflowed && this.cycles > 0;
    this.takeLateScripts();
    const depth = this.scriptDepth++;
    const queue = this.scriptQueues[depth] ?? [];
    this.scriptQueues[depth] = queue;
    try {
      for (let round = 0; round < 64 && !stopped(); round++) {
        // Another round only finds a script if something it reads changed
        // since this one walked: every clip this one visited is left on a
        // frame whose script ran, or one held back as it will be again.
        const changes = scriptWork.changes;
        if (!this.frameScriptRound(queue, root, also, stopped)) {
          break;
        }

        if (scriptWork.changes === changes) {
          if (Scripting.checkRounds) {
            this.checkRoundLeftOut(queue, root, also, stopped);
          }

          break;
        }
      }
    } finally {
      this.scriptDepth--;
      // A frame lost while its clip made a button is lost for the frame's scripts alone.
      if (this.scriptDepth === 0) {
        for (const o of this.lostScripts) {
          o.scriptLost = 0;
        }

        this.lostScripts.length = 0;
        this.lateRuns.clear();
        this.lateTotal = 0;
      }
    }
  }

  /**
   * The checked build's proof that a round left out had nothing to do: run
   * it anyway, and throw if it ran a script, marked a frame's script run or
   * changed anything else a round reads.
   */
  private checkRoundLeftOut(
    queue: (MovieClip | null)[],
    root: DisplayObject,
    also: DisplayObject | null,
    stopped: () => boolean,
  ): void {
    const changes = scriptWork.changes;
    const marked = this.framesMarked;
    if (
      this.frameScriptRound(queue, root, also, stopped) ||
      this.framesMarked !== marked ||
      scriptWork.changes !== changes
    ) {
      throw new Error("a round of frame scripts left out had work to do");
    }
  }

  /** A round of runFrameScripts, its clips listed in `queue`: whether any script ran. */
  private frameScriptRound(
    queue: (MovieClip | null)[],
    root: DisplayObject,
    also: DisplayObject | null,
    stopped: () => boolean,
  ): boolean {
    let ran = false;
    const own = (o: MovieClip) => {
      // A clip whose super() is making the children that run this has
      // registered no script for its frame yet, unless it did so before
      // super(), and keeps the frame's for later: always, placed by a
      // timeline, made with `new`, only outside the frame's own scripts;
      // one a frame script makes loses it, and one it registers for the
      // frame afterwards too (`button-frame-order`).
      if (o.makingChildren && !o.frameScripts.has(o.currentFrame)) {
        if (o.timelineChild || !this.scriptPhase) {
          return;
        }

        o.scriptLost = o.currentFrame;
        this.lostScripts.push(o);
      }

      // Registered as scripts ran, it runs after the walk (lateScripts).
      if (o.scriptHeld) {
        return;
      }

      for (let jumps = 0; jumps < 64 && o.scriptedFrame !== o.currentFrame && !stopped(); jumps++) {
        o.scriptedFrame = o.currentFrame;
        this.framesMarked++;
        if (!o.frameScripts.has(o.currentFrame)) {
          return;
        }

        ran = true;
        // Before version 10, the frame a goto of its own lands it on has
        // its script run after the walk, as one registered then would.
        if (this.runClipScript(o) && (o.library.version ?? 10) < 10) {
          return;
        }
      }
    };
    if (!this.pruning()) {
      const count = this.queueAll(queue, root, also, null);
      // Each let go of as it runs, so that the kept list holds none past the round.
      for (let i = 0; i < count; i++) {
        const o = queue[i] as MovieClip;
        queue[i] = null;
        own(o);
      }

      return this.runLateScripts(stopped) || ran;
    }

    if (Scripting.checkRounds) {
      this.checkedRound(queue, root, also, own);
      return this.runLateScripts(stopped) || ran;
    }

    const count = this.queueDue(queue, root, also, null);
    for (let i = 0; i < count; i++) {
      const o = queue[i] as MovieClip;
      queue[i] = null;
      own(o);
    }

    return this.runLateScripts(stopped) || ran;
  }

  /**
   * Run `o`'s script for its frame, which it has, and then the goto the
   * script asked for, now that it has returned, or thrown: from version 10
   * the goto's own cycle runs the frame it lands on. Whether it went.
   */
  private runClipScript(o: MovieClip): boolean {
    const script = o.frameScripts.get(o.currentFrame);
    // The clip whose script runs, the one before it again after: a goto's
    // cycle runs scripts inside another's (`goto-cycle-nested`).
    const outer = this.inFrameScript;
    const placed = this.scriptPlaced.length;
    this.inFrameScript = o;
    try {
      this.rt.call(script, o.object);
    } catch (error) {
      this.reportUncaught(error, script);
    } finally {
      this.inFrameScript = outer;
    }

    this.constructScriptPlaced(placed);
    if (o.queuedGoto === null) {
      return false;
    }

    const frame = o.queuedGoto;
    o.queuedGoto = null;
    o.playing = o.queuedPlay;
    o.gotoFrame(frame);
    // A goto of its own happens once its script returned: what it places
    // is made at once, though another clip's script is running around it.
    this.constructScriptPlaced(placed);
    try {
      this.gotoCycle(o);
    } catch (error) {
      this.reportUncaught(error);
    }

    return true;
  }

  /** What gotos placed as a frame script ran, from `from` on, made alive now that it returned. */
  private constructScriptPlaced(from: number): void {
    while (this.scriptPlaced.length > from) {
      const goto = this.scriptPlaced.splice(from, 1)[0];
      this.placing.push(goto);
      try {
        this.constructGoto(goto);
      } finally {
        this.placing.splice(this.placing.indexOf(goto), 1);
      }
    }
  }

  /**
   * A script registered for the frame a clip is on: while frame scripts
   * run, it runs after the walk of their round, in the order such scripts
   * were registered, though the clip's frame ran one already (lateScripts);
   * else it runs in the next round, again (`late-scripts`).
   */
  frameScriptRegistered(clip: MovieClip, frame: number, had: boolean): void {
    if (frame !== clip.currentFrame || !clip.object) {
      return;
    }

    if (this.scriptDepth === 0) {
      clip.scriptAgain();
      return;
    }

    if (clip.scriptLost === frame && clip.scriptedFrame === frame) {
      return;
    }

    // A clip due with no script as the walk began runs none in it.
    if (!had && clip.scriptedFrame !== frame) {
      clip.scriptHeld = true;
    }

    this.lateScripts.push(clip);
    scriptWork.changes++;
  }

  /**
   * A goto before version 10, asked for as frame scripts run, to another
   * frame with a script: that script runs after the walk, with those
   * registered as scripts ran, before those of the children it places. The
   * walk runs it too where the clip's frame had a script due as it began,
   * not yet run; else, its script run or its frame without one, it passes
   * the clip by, as adl has it.
   */
  lateGoto(clip: MovieClip, frame: number): void {
    const target = Math.max(1, Math.min(frame, clip.totalFrames));
    if (this.scriptDepth === 0 || target === clip.currentFrame || !clip.frameScripts.has(target)) {
      return;
    }

    if (clip.scriptedFrame === clip.currentFrame || !clip.frameScripts.has(clip.currentFrame)) {
      clip.scriptHeld = true;
    }

    this.lateScripts.push(clip);
    scriptWork.changes++;
  }

  /**
   * The scripts registered for their clips' frames as frame scripts ran,
   * each its clip's current frame's, first registered first, those they
   * register after them: whether any ran.
   */
  private runLateScripts(stopped: () => boolean): boolean {
    let ran = false;
    for (let o = this.lateScripts.shift(); o; o = this.lateScripts.shift()) {
      o.scriptHeld = false;
      if (stopped() || !o.frameScripts.has(o.currentFrame)) {
        continue;
      }

      if (!this.lateRun(o)) {
        continue;
      }

      if (o.scriptedFrame !== o.currentFrame) {
        o.scriptedFrame = o.currentFrame;
        this.framesMarked++;
      }

      ran = true;
      this.runClipScript(o);
    }

    return ran;
  }

  /**
   * A pass of frame scripts begins: those registered in another, around
   * it, are its own, due in its walk, which runs them in its order, as adl
   * has a goto's cycle run them.
   */
  private takeLateScripts(): void {
    for (const o of this.lateScripts) {
      const held = o.scriptHeld;
      o.scriptHeld = false;
      // The walk's run of it counts as one of them: a script that registers
      // itself again around a pass of its own would recurse without end.
      if (this.lateRun(o) && !held) {
        o.scriptAgain();
      }
    }

    this.lateScripts.length = 0;
  }

  /**
   * Whether `o` may run one more script registered as scripts ran, counted
   * if so. Scripts that send their clip back and forth, register themselves
   * again, or make a clip that does, keep the queue going: Flash hangs
   * (adl), and here the outermost pass of frame scripts runs at most 64 of
   * a clip's, as its gotos jump at most 64 times in a round, and 64 times
   * 64 in all. Past either, the clip's frame is taken as run, so that no
   * walk runs it either.
   */
  private lateRun(o: MovieClip): boolean {
    const count = this.lateRuns.get(o) ?? 0;
    if (count >= MAX_LATE_RUNS || this.lateTotal >= MAX_LATE_RUNS * MAX_LATE_RUNS) {
      o.scriptedFrame = o.currentFrame;
      return false;
    }

    this.lateRuns.set(o, count + 1);
    this.lateTotal++;
    return true;
  }

  /**
   * Whether a round may walk only what is marked for a frame script due
   * (queueDue): its queue then leaves out every clip that is not due as it
   * walks, which would run nothing where it stays so till its turn. One
   * that a script sends elsewhere meanwhile is due then, but a goto runs
   * its cycle, whose round runs its script at once, on the stage, while
   * gotos have not overflowed; a clip of a SWF before version 10, whose
   * gotos run none, is listed anyway (MovieClip.listedAlways). Else the
   * round walks them all, as the queue they make is the order those run in.
   */
  private pruning(): boolean {
    return !this.overflowed && this.stage !== null;
  }

  /**
   * The clips a round visits, in its order, into `queue`, from the orphans,
   * newest first, `root`, what scripts made, and `also`: every one with an
   * AS3 object. `peeked` makes it change nothing (scriptChildren). The count.
   */
  private queueAll(
    queue: (MovieClip | null)[],
    root: DisplayObject,
    also: DisplayObject | null,
    peeked: Set<DisplayObject> | null,
  ): number {
    let count = 0;
    const visit = (o: DisplayObject) => {
      // The clips under a container from the list it keeps (walkList); a button is visited as it
      // is, for its states' first order.
      if (o instanceof Container && o.kind !== BUTTON) {
        const items = walkList(o).items;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.kind === BUTTON) {
            visit(item);
          } else if (item.object) {
            queue[count++] = item as MovieClip;
          }
        }

        return;
      }

      if (o.kind === CLIP && o.object) {
        queue[count++] = o as MovieClip;
      }

      // An index, not for-of, and no call for a leaf.
      const children = scriptChildren(o, peeked);
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.kind !== OTHER || child.frameChildren.length !== 0) {
          visit(child);
        }
      }
    };
    this.lifecycle.eachOrphanRoot(visit);

    visit(root);
    for (const display of this.lifecycle.fresh) {
      visit(display);
    }

    this.alsoAt = count;
    if (also) {
      visit(also);
    }

    return count;
  }

  /**
   * The clips of queueAll's order that are due as it walks or listed
   * always (MovieClip.listedAlways), and every one under `also`, a button
   * being made, whose round may be the only one to reach it: what is marked
   * alone walked (DisplayObject.scriptsDue), a clip not marked passed by
   * with all it holds. What it walks keeps its mark only with such a clip
   * at or under it, as their scripts are yet to run, and a round inside
   * this one's must find them. `peeked` as queueAll's.
   */
  private queueDue(
    queue: (MovieClip | null)[],
    root: DisplayObject,
    also: DisplayObject | null,
    peeked: Set<DisplayObject> | null,
  ): number {
    // The clips open around the item a list's walk is at, where each ends, and whether one due
    // is at or under each.
    const openClip = this.openClip;
    const openEnd = this.openEnd;
    const openDue = this.openDue;
    let open = 0;
    let count = 0;
    // A clip's own, before what it holds, as queueAll has them: whether it is due, or listed
    // always, which keeps its mark too.
    const clip = (o: MovieClip, all: boolean) => {
      if (o.scriptedFrame !== o.currentFrame) {
        if (o.object) {
          queue[count++] = o;
        }

        return true;
      }

      if ((all || o.listedAlways) && o.object) {
        queue[count++] = o;
      }

      return o.listedAlways;
    };
    // Whether a clip at or under `o` is due, walked if marked, or anyway with `all`.
    const visit = (o: DisplayObject, all: boolean): boolean => {
      if (!o.scriptsDue && !all) {
        return false;
      }

      let due = false;
      if (o.kind === BUTTON) {
        const children = scriptChildren(o, peeked);
        for (let i = 0; i < children.length; i++) {
          const child = children[i];
          if ((child.kind !== OTHER || child.frameChildren.length !== 0) && visit(child, all)) {
            due = true;
          }
        }

        // Or one under a state it passed by, one that holds it.
        due ||= (o as ButtonObject).statesDue;
      } else if (o instanceof Container) {
        due = under(o, all);
      }

      settle(o, due);
      return due;
    };
    // A container's list where the whole is walked (`also`); else its marked children, in the
    // list's order: no frame's walk makes the lists any more, and one made again would walk the rest.
    const under = (c: Container, all: boolean): boolean => {
      if (all) {
        const { items, ends } = walkList(c);
        const base = open;
        let any = false;
        for (let i = 0; i < items.length; i++) {
          while (open > base && openEnd[open - 1] <= i) {
            close(base);
          }

          const item = items[i];
          if (item.kind === BUTTON) {
            if (visit(item, all)) {
              any = true;
              if (open > base) {
                openDue[open - 1] = true;
              }
            }

            continue;
          }

          const due = clip(item as MovieClip, all);
          any ||= due;
          openClip[open] = item;
          openEnd[open] = ends[i];
          openDue[open++] = due;
        }

        while (open > base) {
          close(base);
        }

        return any;
      }

      if (c.avm1Root) {
        return false;
      }

      let any = c.kind === CLIP && clip(c as MovieClip, false);
      const children = c.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child.scriptsDue) {
          continue;
        }

        if (child.kind === BUTTON) {
          any = visit(child, false) || any;
        } else if (child.kind !== OTHER || child.frameChildren.length !== 0) {
          const due = under(child as Container, false);
          settle(child, due);
          any ||= due;
        }
      }

      return any;
    };
    // The innermost clip open in a list ends: its mark settled, and the one around it told.
    const close = (base: number) => {
      const due = openDue[--open];
      settle(openClip[open] as DisplayObject, due);
      openClip[open] = null;
      if (due && open > base) {
        openDue[open - 1] = true;
      }
    };
    this.lifecycle.eachOrphanRoot((o) => {
      if (!visit(o, false) && o.orphanEntry !== null) {
        o.orphanEntry.due = false;
      }
    }, true);

    visit(root, false);
    for (const display of this.lifecycle.fresh) {
      visit(display, false);
    }

    this.alsoAt = count;
    if (also) {
      visit(also, true);
    }

    return count;
  }

  /**
   * The checked build's round: queueDue's queue, which must be queueAll's
   * but for the clips not due as they walk and not listed always
   * (MovieClip.listedAlways), and queueAll's run, each of
   * those left out shown to run nothing, so that the round is the one a
   * walk of all would be. queueDue walks first, settling the marks as
   * the unchecked round does, before queueAll's walk, which reads none.
   */
  private checkedRound(
    queue: (MovieClip | null)[],
    root: DisplayObject,
    also: DisplayObject | null,
    own: (o: MovieClip) => void,
  ): void {
    const firstDue = new Set<DisplayObject>();
    const count = this.queueDue(queue, root, also, firstDue);
    const firstAll = new Set<DisplayObject>();
    const all: (MovieClip | null)[] = [];
    const total = this.queueAll(all, root, also, firstAll);
    const allAlso = this.alsoAt;
    for (const button of firstAll) {
      if (!firstDue.has(button)) {
        throw new Error("a round of frame scripts left out a button's first scripts");
      }

      (button as ButtonObject).firstScripts = false;
    }

    const kept: boolean[] = [];
    let j = 0;
    for (let i = 0; i < total; i++) {
      const o = all[i] as MovieClip;
      kept[i] = i >= allAlso || o.listedAlways || o.scriptedFrame !== o.currentFrame;
      if (kept[i] && queue[j++] !== o) {
        throw new Error(`a round of frame scripts walked out of order at ${j - 1}`);
      }
    }

    if (j !== count) {
      throw new Error(`a round of frame scripts walked ${count} clips due, not ${j}`);
    }

    queue.fill(null, 0, count);
    for (let i = 0; i < total; i++) {
      const o = all[i] as MovieClip;
      const marked = this.framesMarked;
      own(o);
      if (!kept[i] && this.framesMarked !== marked) {
        throw new Error("a clip a round of frame scripts left out had a script due");
      }
    }
  }

  /**
   * What a goto that has happened runs in a SWF of version 10 or later, as
   * Flash does, from a listener, a frame script once it returns, or anyone:
   * FRAME_CONSTRUCTED, the frame scripts due on the whole display list, the
   * goto's frame's among them, and EXIT_FRAME (`goto-cycle`). What the goto
   * placed it made alive already. Version 9 runs none (`goto-children`).
   */
  gotoCycle(clip: MovieClip): void {
    if ((clip.library.version ?? 10) < 10 || !this.stage) {
      return;
    }

    // Two scripts that send their clip to each other's frame nest cycles
    // without end, in Flash till it gives up some 1400 deep; here a script's
    // stack overflow, before the JavaScript stack's. Overflowed once, no
    // cycle runs for the rest of the frame, and the cycles under way stop
    // their script loops, so a script that catches the error cannot start
    // it over; the frame's own scripts still run.
    if (this.overflowed) {
      return;
    }

    if (this.cycles >= MAX_GOTO_CYCLES) {
      this.overflowed = true;
      throw this.rt.error("Error", 1023);
    }

    // The cycle's errors are not the goto's: its scripts', listeners' and
    // constructors' are reported apart, as Flash reports them, and the rest
    // of the cycle and the goto's caller go on (the unit test "a goto's
    // caller goes on when a script its cycle runs throws"). An overflow
    // still reaches the goto that went too deep, which threw it above. A
    // goto between frames, from a pointer, keyboard or ExternalInterface
    // handler, has its cycle's errors reported by onUncaught at once, or
    // else thrown when the next frame ends.
    this.cycles++;
    try {
      // What frames placed and has yet to be made alive is made first.
      this.constructPending();
      this.broadcast("frameConstructed");
      this.runFrameScripts(this.stage);
      this.broadcast("exitFrame");
    } finally {
      this.cycles--;
    }
  }

  /**
   * The construct phase: what the frames placed is made alive after
   * ENTER_FRAME, before frameConstructed, or as a goto's cycle begins;
   * until then a script finds it in numChildren but getChildAt gives null
   * (`instantiation_on_enter_frame`). One taken off since is never made,
   * and one at a time: a constructor that throws is reported, and the rest
   * are still made.
   */
  private constructPending(): void {
    for (let next = this.toConstruct.shift(); next; next = this.toConstruct.shift()) {
      if (!next.display.object && next.display.parent) {
        try {
          this.construct(next.display, next.character, next.library);
        } catch (error) {
          this.reportUncaught(error, next.library);
        }
      }
    }
  }

  /**
   * The children a goto placed made alive, in order, each once: taken off
   * the list as it is made, so that a button's early frame among them that
   * makes the rest first leaves none to make again. A constructor that
   * throws is reported, and the rest are still made, as in Flash.
   */
  private constructGoto(goto: (typeof this.placing)[number]): void {
    for (let next = goto.placed.shift(); next; next = goto.placed.shift()) {
      if (next.display.object || !next.display.parent) {
        continue;
      }

      try {
        this.construct(next.display, next.character, goto.library);
      } catch (error) {
        this.reportUncaught(error, goto.library);
      }
    }
  }

  /**
   * What follows the timelines' advance in a frame: the frame events and
   * scripts, in Flash's order. The first frame, after construction, has no
   * ENTER_FRAME: Flash goes to FRAME_CONSTRUCTED, the scripts and EXIT_FRAME.
   * Without onUncaught, the errors no script caught are thrown once the
   * frame has ended: one alone, or several as an AggregateError, after any
   * that stopped the frame early.
   */
  frame(root: DisplayObject, entered = true, render = true): void {
    const errors: unknown[] = [];
    try {
      this.playFrame(root, entered, render);
    } catch (error) {
      errors.push(error);
    }

    this.throwUncaught(errors);
  }

  /** The rendering opportunity after a batch of frames that skipped drawing. */
  renderFrame(errors: unknown[] = []): void {
    try {
      this.render();
    } catch (error) {
      errors.push(error);
    }

    this.throwUncaught(errors);
  }

  private throwUncaught(errors: unknown[]): void {
    // Those of a goto between frames, as a pointer handler's, come with this frame's.
    errors.push(...this.uncaught.splice(0));
    if (errors.length === 1) {
      throw errors[0];
    }

    if (errors.length > 1) {
      throw new AggregateError(errors, `${errors.length} errors that nothing caught`);
    }
  }

  private playFrame(root: DisplayObject, entered: boolean, render: boolean): void {
    this.overflowed = false;
    this.loads.beginAvm1Frame();
    finishSounds(this);
    if (entered) {
      this.frames++;
      this.gameInputs?.frame();
      this.broadcast("enterFrame");
      this.timers.frameTimers();
      this.loads.tickAvm1();
    }

    this.constructPending();

    const ends = [...this.loads.frameEnds.splice(0), ...this.loads.completeLoads()];
    this.broadcast("frameConstructed");
    const outer = this.scriptPhase;
    this.scriptPhase = true;
    scriptWork.changes++;
    try {
      this.runFrameScripts(root);
    } finally {
      this.scriptPhase = outer;
      scriptWork.changes++;
    }
    this.lifecycle.afterScripts();
    this.broadcast("exitFrame");
    for (const end of [...ends, ...this.afterExitFrame.splice(0)]) {
      try {
        end();
      } catch (error) {
        this.reportUncaught(error);
      }
    }

    this.loads.deliverAvm1Loads();
    this.loads.releaseUnloadedAvm1();
    // What is under a mouse that stands still, as the frame left the list.
    this.pointer?.frameEnded();
    if (render) {
      this.render();
    }
  }

  /** Prepare an input's requested redraw without advancing the timeline. */
  renderPending(): void {
    if (!this.destroyed && this.renderedUpdates !== this.updates) {
      this.render();
    }
  }

  /**
   * The stage renders, at the end of a frame or between frames for an
   * event's updateAfterEvent: RENDER if a script invalidated the stage,
   * and the scroll rectangles set since take effect, as Flash's do.
   */
  render(): void {
    // A request made by a RENDER listener belongs to a later rendering opportunity.
    this.renderedUpdates = this.updates;

    if (this.invalidated) {
      this.invalidated = false;
      this.broadcast("render");
    }

    for (const d of this.scrolled) {
      d.scroll = d.scrollRect;
      d.invalidate(TRANSFORM);
    }

    this.scrolled.clear();
  }
}

/** How deep goto cycles may nest before a goto throws a stack overflow, Error #1023. */
const MAX_GOTO_CYCLES = 256;

/** How many scripts registered as scripts ran a clip runs in an outermost pass of frame scripts, and the square of it all clips (lateRun). */
const MAX_LATE_RUNS = 64;

/** `o`'s mark (scriptsDue) as a round's walk found it, `due`: its orphan entry's too. */
function settle(o: DisplayObject, due: boolean): void {
  if (o.scriptsDue !== due) {
    o.scriptsDue = due;
    if (o.orphanEntry !== null) {
      o.orphanEntry.due = due;
    }
  }
}

/** Whether `cls` is the class named `name` or extends it. */
function extendsClass(cls: AsObject, name: string): boolean {
  for (let t: { name: string; base: unknown } | null = cls.$it; t; t = t.base as typeof t) {
    if (t.name === name) {
      return true;
    }
  }

  return false;
}

/** Whether a button's state is a clip or holds one among its own children. */
function hasClip(state: DisplayObject | null): boolean {
  return (
    state instanceof MovieClip ||
    (state instanceof Container && state.children.some((c) => c instanceof MovieClip))
  );
}
