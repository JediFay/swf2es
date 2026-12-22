// A player's AVM1: a main AVM1 SWF's action blocks compiled to one module
// by codegen, and run as its timelines reach them (docs/avm1.md, "The
// frame"). Each clip, button and text field gets an AS2 face as it is made
// (globals/MovieClip.ts). The clips play in Flash's order, the newest
// first, each dispatching its load or enterFrame event and queueing the
// DoAction blocks of the frame it enters in tag order, a child placed
// before them running its first frame first; then the queue runs, its
// initialize events first, then its constructions, then the rest, and a
// goto in it queues the frames it enters, as Ruffle's
// (https://github.com/ruffle-rs/ruffle) Avm1::run_frame, ActionQueue,
// MovieClip::event_dispatch and construct_as_avm1_object have it (MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors).
// Where adl parts from Ruffle, adl decides (docs/avm1.md, "Clip events").
// A root frame's DoInitAction blocks run as the root enters it, before
// its places, each sprite's once. setInterval's timers fire between
// frames by the player's clock, and scripts that run past the script
// timeout have the movie's actions disabled.
//
// Avm1 coordinates the frame; what changes for other reasons is in files
// of its own, each a part the movie owns: the action queue (queue.ts),
// the clock and timers (timers.ts), loadMovie's loads (loads.ts), what
// scripts make and remove (clips.ts), registered classes (classes.ts),
// the keys and pointer (input.ts), the focus (focus.ts), Sound
// (sound.ts) and calls out to the page (external.ts); a SWF's own record
// is swf.ts's.

import type { Codegen } from "@swf2es/codegen";
import { type ActionList, ClipEvent, isAs3, type Swf } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import { type BitmapStore, symbolStore } from "../bitmap/bitmap.js";
import { decodeImage, type ImageDecode } from "../bitmap/images.js";
import {
  BitmapObject,
  ButtonObject,
  Container,
  type DisplayObject,
  EMPTY_TIMELINE,
  MovieClip,
  parentage,
  scrollMoved,
  TextObject,
  VideoObject,
} from "../display/display.js";
import type { Library, SoundCharacter, Timeline } from "../display/timeline.js";
import { browserFileHost, type FileHost } from "../files.js";
import {
  browserNavigate,
  type CaptureHost,
  type Drawer,
  defaultStorage,
  type ExternalInterfaceHost,
  type FetchHost,
  type ModuleCache,
  type Navigate,
  type PlatformCapabilities,
  platformCapabilities,
  type ScreenCapabilities,
  type SharedObjectStorage,
  type SocketHost,
  screenCapabilities,
} from "../hosts.js";
import { readImported, take } from "../imports.js";
import type { MenuItem } from "../input/context-menu.js";
import { LocalConnections } from "../localconnection.js";
import { type AudioHost, browserAudioHost } from "../media/audio.js";
import type { CaptureSession } from "../media/capture-session.js";
import {
  finishTimelineSounds,
  type SharedMixer,
  type SoundHost,
  stopSoundsUnder,
  stopTimelineSounds,
  timelineSoundsOf,
} from "../media/sounds.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";
import { type BindingHost, VariableBindings } from "./bindings.js";
import { Avm1Capture } from "./capture.js";
import { RegisteredClasses } from "./classes.js";
import { constructBlocks, ScriptClips } from "./clips.js";
import { lazyBlocks } from "./compile.js";
import { ExternalCalls } from "./external.js";
import { type FocusHost, FocusTracker } from "./focus.js";
import { accessibilityObject } from "./globals/Accessibility.js";
import { type BitmapHost, bitmapDataClass, bitmapObject, storeOf } from "./globals/BitmapData.js";
import { buttonClass } from "./globals/Button.js";
import { colorClass } from "./globals/Color.js";
import { contextMenuClasses, menuAt } from "./globals/ContextMenu.js";
import { externalInterfaceClass } from "./globals/ExternalInterface.js";
import { fileReferenceClasses } from "./globals/FileReference.js";
import { type FilterFaces, filtersPackage } from "./globals/filters.js";
import { flashPackage } from "./globals/geom.js";
import { keyObject, mouseObject } from "./globals/Key.js";
import { formRequest, loadVarsClass, parseForm } from "./globals/LoadVars.js";
import { localConnectionClass } from "./globals/LocalConnection.js";
import {
  ClipNative,
  DEPTH_BIAS,
  type Movie,
  movieClipClass,
  nativeOf,
  targetOf,
} from "./globals/MovieClip.js";
import { movieClipLoaderClass } from "./globals/MovieClipLoader.js";
import { cameraClass, microphoneClass, netStreamClass, videoClass } from "./globals/media.js";
import { netConnectionClass, Remoting } from "./globals/NetConnection.js";
import { Avm1Printing } from "./globals/PrintJob.js";
import { type FocusState, selectionObject } from "./globals/Selection.js";
import { sharedObjectClass } from "./globals/SharedObject.js";
import { soundClass } from "./globals/Sound.js";
import { ownStage, type StageHost, stageObject } from "./globals/Stage.js";
import { styleSheetClass } from "./globals/StyleSheet.js";
import { systemObject } from "./globals/System.js";
import { textFieldClass } from "./globals/TextField.js";
import { textFormatClass } from "./globals/TextFormat.js";
import { textPackage } from "./globals/TextRenderer.js";
import { textSnapshotClass } from "./globals/TextSnapshot.js";
import { videoPrototype } from "./globals/Video.js";
import { xmlClass } from "./globals/XML.js";
import { type XmlNodes, xmlNodeClass, serialize as xmlString } from "./globals/XMLNode.js";
import { xmlSocketClass } from "./globals/XMLSocket.js";
import { Avm1Imports, type Gathered } from "./imports.js";
import { Avm1Input } from "./input.js";
import { MovieLoads, queryVariables } from "./loads.js";
import { Avm1Net, loadedText, textFor, untilZero } from "./net.js";
import { asciiLower, atPath, childByName, pathOf, under } from "./paths.js";
import { findActions, precompiledBlocks } from "./precompiled.js";
import {
  ActionQueue,
  BLOCK,
  CONSTRUCT,
  CONSTRUCTION,
  FRAME,
  HALT,
  INIT,
  INITIALIZE,
  METHOD,
  NORMAL,
  Queued,
} from "./queue.js";
import { Avm1Sounds } from "./sound.js";
import { Avm1Swf, handlersOf, NO_HANDLERS, readRootFrames, stopOf } from "./swf.js";
import { defaultClock, Timers } from "./timers.js";

const textEncoder = new TextEncoder();
let windows1252: TextDecoder | undefined;

/**
 * SWF 5's text decoder, made at first use: an engine without the code
 * page fails that load, not this module.
 */
function windows1252Decoder(): TextDecoder {
  windows1252 ??= new TextDecoder("windows-1252");
  return windows1252;
}

type Value = avm1.Value;

/**
 * Each timeline's goto labels by their ASCII lower case, the frame of the
 * first of each, and by their names as written, the frame of their lower
 * case's: a name that has capitals is never a lower case.
 */
const labelFrames = new WeakMap<Timeline, Map<string, number>>();

/**
 * The frame a goto to `label` finds on `timeline`: the first of its goto
 * labels of that name without ASCII case, as Flash's AVM1 finds one. Made
 * once a timeline, as a goto by label otherwise lowers each label's name;
 * a label as the SWF writes it is found without lowering it.
 */
export function avm1LabelFrame(timeline: Timeline, label: string): number | undefined {
  let frames = labelFrames.get(timeline);
  if (frames === undefined) {
    frames = new Map();
    for (const l of timeline.gotoLabels) {
      const key = asciiLower(l.name);
      if (!frames.has(key)) {
        frames.set(key, l.frame);
      }
    }

    for (const l of timeline.gotoLabels) {
      frames.set(l.name, frames.get(asciiLower(l.name)) as number);
    }

    labelFrames.set(timeline, frames);
  }

  return frames.get(label) ?? frames.get(asciiLower(label));
}

/** Whether `sound` is of `library`'s SWF: its own, or one it imported, or one of a SWF it imported from. */
function ownsSound(library: Library, sound: SoundCharacter): boolean {
  if (library.characters.get(sound.id) === sound) {
    return true;
  }

  for (const from of library.origins?.values() ?? []) {
    if (from.characters.get(sound.id) === sound) {
      return true;
    }
  }

  return false;
}

export interface Avm1Options {
  /** The LocalConnection registry shared with other VMs of this player. */
  localConnections?: LocalConnections;
  /**
   * Where its LocalConnection deliveries wait: an AS3 host's queue for a
   * movie its Loader holds (Loads.deferLocal); its network's, for the next
   * frame, by default.
   */
  deferLocal?: (deliver: () => void) => void;
  /**
   * Where trace's text goes, as it is, the console's log by default: a
   * "\r" in it breaks Flash's log's line as a "\n" does.
   */
  print?: (line: string) => void;
  /** An error a block threw that nothing caught: the console's by default. The SWF plays on. */
  onUncaught?: (error: unknown) => void;
  /** The SWF's URL, which `_url` gives. */
  url?: string;
  /**
   * The SWF's flashvars, as a page's FlashVars give them: variables of its
   * root before its first frame, after its URL's query, whose names they
   * override, as AS3's loaderInfo.parameters.
   */
  parameters?: Readonly<Record<string, string>>;
  /**
   * The real clock, in ms, getTimer's and the timers' time: performance's
   * by default. With null they go by the frames, each a frame's duration
   * on, as the tests have them.
   */
  realTime?: (() => number) | null;
  /** The script timeout in seconds where the SWF sets none: Flash's 15 by default. */
  scriptTimeout?: number;
  /** Where SharedObject keeps its .sol files: the browser's localStorage by default, AS3's own. */
  storage?: SharedObjectStorage;
  /** What plays the timeline's sounds and Sound's: the browser's Web Audio by default; null for none. */
  audio?: AudioHost | null;
  /** Device text measurement and rendering. The browser uses its canvas by default. */
  deviceFonts?: DeviceFontProvider;
  /** Without a host, Camera.get() and Microphone.get() return null. */
  capture?: CaptureHost | null;
  /** A movie loaded by AS3 shares its player's device list. */
  captureSession?: CaptureSession;
  /** The mixer of the AS3 player that loaded the movie, which its sounds play under; its own without one. */
  mixer?: SharedMixer;
  /** What keeps the quality of the AS3 player that loaded the movie, which _quality reads and sets; its own without one. */
  quality?: { quality: string };
  /** A loaded movie draws and prints with the AS3 player's current renderer. */
  drawing?: { drawer: Drawer | null };
  /**
   * fscommand's commands, as a plug-in passed them to its page. Without
   * one, "quit" stops the SWF after its frame, as a projector quits and
   * as Ruffle's test harness ends a test, and the rest are dropped.
   * `callers` is the calling SWF's URL, or every URL of a SWF that has had
   * code where the caller cannot be told, as Scripting's: a host that
   * checks them lets the command through only if all pass.
   */
  fsCommand?: (command: string, args: string, callers: string[]) => void;
  /**
   * Opens getURL's pages: the browser's navigation by default (hosts.ts's
   * browserNavigate), null for none.
   */
  navigate?: Avm1Navigate | null;
  fileHost?: FileHost | null;
  /**
   * What XML, LoadVars and loadVariables load by, the same fetch AS3's
   * URLLoader goes through; without one, every load fails as a missing
   * file does.
   */
  fetch?: FetchHost;
  /** XMLSocket's TCP, AS3's Socket's host; without one, every connect fails with onConnect(false). */
  socket?: SocketHost;
  /** Where relative URLs resolve, as a page's `base` parameter has it: the SWF's URL by default. */
  base?: string;
  /** System.capabilities' and `$version`'s platform, AS3's Capabilities' where AS3 loaded the SWF. */
  platform?: Partial<PlatformCapabilities>;
  /** System.capabilities' screen, AS3's where AS3 loaded the SWF. */
  screenCapabilities?: Partial<ScreenCapabilities>;
  /** System.capabilities.isDebugger: AS3's runtime's where AS3 loaded the SWF, else false. */
  debugger?: boolean;
  /**
   * Whether `print` also writes the warnings Flash Player's debug
   * projector writes to its log among the traces: "Warning: Uncaught
   * exception, " and the value's text for a throw nothing caught, which
   * ends the block or call silently in the release player and in adl
   * (measured in Flash Player 32). False by default.
   */
  warnings?: boolean;
  /**
   * System.security.sandboxType, as the host placed the SWF: "remote" by
   * default, a web page's; a local SWF's "localWithFile" or
   * "localWithNetwork" by its FileAttributes, as AS3's Scripting has it.
   */
  sandboxType?: string;
  /**
   * Whether XML.send, which sends without a window, sends: true by
   * default; false refuses it, as allowNetworking "internal" refuses AS3's
   * sendToURL.
   */
  sendToUrl?: boolean;
  /**
   * What decodes the images loadMovie brings, and those in the SWFs it
   * loads: the browser's by default, or Wuffs' where there is none
   * (images.ts' decodeImage).
   */
  decodeImage?: ImageDecode | null;
  /**
   * The page's ExternalInterface, as AS3's Scripting takes it; without
   * one, ExternalInterface is unavailable. AVM1's callbacks answer the
   * page's XML invocations whatever arguments come with them.
   */
  externalInterface?: ExternalInterfaceHost;
  /**
   * Where the SWF's module may be, and those of the SWFs it loads and
   * imports, as the swf2es command compiles them ahead of time
   * (player-hosts' precompiledModules): each asked for by its key before
   * the SWF's first frame's actions, and imported or evaluated in place of
   * compiling its blocks as they run. Without one, or for a SWF it does not
   * hold, they compile as they run. Nothing is stored in it.
   */
  moduleCache?: ModuleCache | null;
}

/**
 * getURL's page: the URL as the SWF gave it, the window or frame named,
 * and with a method, the variables the SWF sends.
 */
export type Avm1Navigate = (url: string, window: string, form: avm1.UrlForm | null) => void;

/**
 * `navigate` as getURL's: the URL resolved against the SWF's, a GET's
 * variables in its query and a POST's in its body as a form's, as Ruffle's
 * object_into_request has them; an empty URL opens nothing, as Ruffle's
 * navigators ignore it.
 */
export function getUrlNavigate(navigate: Navigate | null, swfUrl: string): Avm1Navigate | null {
  if (navigate === null) {
    return null;
  }

  return (url, window, form) => {
    if (url === "") {
      return;
    }

    let resolved = url;
    try {
      resolved = new URL(url, swfUrl).href;
    } catch {
      // Against a relative SWF URL, or none: the host resolves it against its page.
    }

    const query = form === null ? "" : new URLSearchParams(form.vars).toString();
    if (form?.method === "POST") {
      const headers: [string, string][] = [["Content-Type", "application/x-www-form-urlencoded"]];
      const body = textEncoder.encode(query);
      navigate({ url: resolved, method: "POST", headers, body }, window);
    } else {
      const sent = form === null ? resolved : `${resolved}${url.includes("?") ? "&" : "?"}${query}`;
      navigate({ url: sent, method: "GET", headers: [], body: null }, window);
    }
  };
}

/**
 * A place's clip actions and the events of those Flash cannot read
 * (Place.actions and corrupt), with the SWF whose timeline has the place:
 * an imported clip's is the importer's, not the clip's own.
 */
interface ClipActions {
  swf: Avm1Swf;
  actions: number[] | null;
  corrupt: number;
}

/** The AS2 methods a clip's events call from SWF 6, by the event's bit. */
const METHODS = new Map<number, string>([
  [ClipEvent.load, "onLoad"],
  [ClipEvent.enterFrame, "onEnterFrame"],
  [ClipEvent.unload, "onUnload"],
  [ClipEvent.mouseMove, "onMouseMove"],
  [ClipEvent.mouseDown, "onMouseDown"],
  [ClipEvent.mouseUp, "onMouseUp"],
  [ClipEvent.keyDown, "onKeyDown"],
  [ClipEvent.keyUp, "onKeyUp"],
  [ClipEvent.press, "onPress"],
  [ClipEvent.release, "onRelease"],
  [ClipEvent.releaseOutside, "onReleaseOutside"],
  [ClipEvent.rollOver, "onRollOver"],
  [ClipEvent.rollOut, "onRollOut"],
  [ClipEvent.dragOver, "onDragOver"],
  [ClipEvent.dragOut, "onDragOut"],
]);

export class Avm1 implements Movie, FocusState, BitmapHost, BindingHost {
  readonly rt = new avm1.Runtime();
  /** Whether the SWF has stopped for good at what Flash cannot read: nothing plays or runs after. */
  private ended = false;
  get halted(): boolean {
    return this.ended;
  }

  set halted(value: boolean) {
    this.ended = value;
    if (value) {
      // Player skips future ticks for a halted movie.
      this.fileLifetime.abort();
      this.capture.destroy();
    }
  }

  /**
   * The main SWF, the one the player plays, and each SWF by its library,
   * loaded ones among them.
   */
  private main = new Avm1Swf(null, null, 0, "", 0);
  /**
   * The bytes of each SWF whose blocks it compiled, by its blocks, which
   * codegen may keep a copy of to compile their units, to let go as the
   * SWF goes; and those still here.
   */
  private readonly codeBytes = new WeakMap<avm1.Blocks, Uint8Array>();
  private readonly codeLive = new Set<Uint8Array>();
  /** Where the modules of its SWFs compiled ahead of time are looked up. */
  private readonly moduleCache: ModuleCache | null;
  private readonly swfs = new WeakMap<Library, Avm1Swf>();
  /** The levels, the main SWF's root level 0, by number, and each one's number. */
  private readonly levels = new Map<number, MovieClip>();
  private readonly levelNumbers = new WeakMap<DisplayObject, number>();
  /** Object.registerClass's classes, which clips of their symbols are constructed as. */
  readonly classes = new RegisteredClasses(this);
  /** What scripts make, duplicate and remove on the display list. */
  readonly scriptClips = new ScriptClips(this);
  /** What each clip a load filled shows, the SWF's root it plays, by the clip. */
  readonly contents = new WeakMap<MovieClip, Avm1Swf>();
  /** loadMovie's and MovieClipLoader's loads, until they are done with. */
  private readonly loads: MovieLoads;
  /** The page's ExternalInterface, and which SWFs call it and fscommand. */
  readonly external: ExternalCalls;
  /** The operand stack, which every activation of a frame's actions shares. */
  private readonly st: avm1.Value[] = [];
  /** Whether the SWF stops as the next frame comes, at a clip's enterFrame. */
  private stopNext = false;
  /** The clips, in the order they were made, which play the newest first. */
  clips: MovieClip[] = [];
  /** What the frame, events and scripts queue, and what runs it. */
  readonly queue = new ActionQueue(this);
  /** Whether the module is loaded: until it is, the first frame's actions wait in the queue. */
  loaded = false;
  private entryCount = 0;
  /** What names the next object without a name of its own: instance1, instance2... */
  private instances = 0;
  private movieRoot: MovieClip | null = null;
  /** Whether this plays the main movie, not an AVM1Movie an AS3 Loader loaded, which has no `$version`. */
  private standalone = true;
  /** Whether destroy has run: a menu still open calls nothing. */
  private destroyed = false;
  private swfVersion = 0;
  private swfLength = 0;
  private rate = 24;
  private readonly host: avm1.Host;
  readonly onUncaught: (error: unknown) => void;
  private readonly timelines = new WeakMap<MovieClip, avm1.Timeline>();
  private clipProto: avm1.Avm1Object | null = null;
  private buttonProto: avm1.Avm1Object | null = null;
  private textFieldProto: avm1.Avm1Object | null = null;
  private video: ReturnType<typeof videoClass> | null = null;
  /** The clip actions of clips being placed, by their places, until they are made. */
  private readonly places = new WeakMap<MovieClip, ClipActions>();
  /** The clips removed with an unload handler, kept until the next frame. */
  private pending: DisplayObject[] = [];
  /** The player's clock, the scripts' timeout and setInterval's timers. */
  readonly timers: Timers;

  /** Stage, once the SWF is attached: whose listeners hear onResize. */
  private stageFace: avm1.Avm1Object | null = null;
  /** The quality, where no AS3 player that loaded the movie keeps it. */
  private ownQuality = "HIGH";
  private readonly sharedQuality: { quality: string } | null;
  private readonly drawing: { drawer: Drawer | null };
  focusRect = true;
  soundBufferTime = 5;
  newInvalidBounds = false;
  /** XMLNode's nodes, once the class is made: what a remoting call writes as XML. */
  private xmlNodes: XmlNodes | null = null;
  /** XML's constructor, which SharedObject reads an XML document back with. */
  private xmlConstr: avm1.Avm1Function | null = null;
  /** NetConnection's connections, whose calls go at each frame's end. */
  readonly remoting = new Remoting(this);
  /** The filter objects a display object's `filters` reads, once flash.filters is made. */
  filterFaces: FilterFaces | null = null;
  /** Where the pointer last was, in the stage's coordinates (avm1/pointer.ts). */
  mouseX = 0;
  mouseY = 0;
  /** The screen's pixels to a stage pixel, as the host shows the stage; `_xmouse` is in them. */
  pixelRatio = 1;
  /** The pointer, where the host gives one: what drags a clip, and shows or hides itself. */
  pointer: {
    startDrag(d: DisplayObject, lockCenter: boolean, bounds: number[] | null): void;
    stopDrag(): void;
    updateCursor(): void;
  } | null = null;
  /** A dragged clip's `_droptarget`: what is under the pointer as it was last dragged. */
  readonly dropTargets = new WeakMap<DisplayObject, DisplayObject | null>();
  /** The keys, the pointer's buttons and Key's and Mouse's listeners. */
  readonly input = new Avm1Input(this);
  readonly capture: Avm1Capture;
  readonly printing = new Avm1Printing(this);
  /** The focus, what Tab moves it through and Selection's listeners. */
  readonly focusTracker = new FocusTracker(this);
  readonly url: string;
  /** What System.capabilities and `$version` report. */
  private readonly platform: PlatformCapabilities;
  private readonly screen: ScreenCapabilities;
  private readonly debugger: boolean;
  /** System.security.sandboxType, as the host placed the SWF. */
  readonly sandboxType: string;
  /** The page's flashvars for the main SWF's root. */
  private readonly parameters: Readonly<Record<string, string>>;
  readonly storage: SharedObjectStorage;
  /** SharedObject's writes of what its scripts changed, as the player goes: none before attach. */
  private sharedObjects: { flush(version: number): void } | null = null;
  readonly audio: AudioHost | null;
  readonly deviceFonts?: DeviceFontProvider;
  /** What the timeline's sounds, and Sound's, play by. */
  readonly sounds: SoundHost;
  /** Sound's side: its transforms, the sounds it decodes and those that ended. */
  private readonly media: Avm1Sounds;
  /** What XML, LoadVars, loadVariables and XMLSocket ask of the network, and its answers for the next frame. */
  readonly net: Avm1Net;
  /** The SWFs its movies import from, each fetched and read once. */
  readonly imports: Avm1Imports;
  readonly localConnections: LocalConnections;
  readonly fileHost: FileHost | null;
  readonly fileLifetime = new AbortController();
  /** Destroyed: nothing of it is left, its LocalConnections closed. */
  closed = false;
  /** Unloaded with an unload handler, its sends still to deliver: their onStatus no longer comes. */
  private muted = false;
  /** Its LocalConnection sends not yet delivered: an unloaded movie is kept for them. */
  localPending = 0;
  private readonly deferLocalTo: ((deliver: () => void) => void) | null;

  get frameRate(): number {
    return this.rate;
  }

  /** The stage's quality, "LOW" to "BEST": an AS3 player's, which it shares with its loaded movies. */
  get quality(): string {
    return this.sharedQuality?.quality ?? this.ownQuality;
  }

  set quality(quality: string) {
    if (this.sharedQuality === null) {
      this.ownQuality = quality;
    } else {
      this.sharedQuality.quality = quality;
    }
  }

  constructor(
    readonly codegen: Codegen,
    options: Avm1Options = {},
  ) {
    const print = options.print ?? ((line: string) => console.log(line));
    this.onUncaught = options.onUncaught ?? ((error) => console.error(error));
    this.fileHost = options.fileHost === undefined ? browserFileHost() : options.fileHost;
    this.url = options.url ?? "";
    this.platform = { ...platformCapabilities(), ...options.platform };
    this.screen = screenCapabilities(options.screenCapabilities);
    this.debugger = options.debugger ?? false;
    this.sandboxType = options.sandboxType ?? "remote";
    this.parameters = options.parameters ?? {};
    this.localConnections = options.localConnections ?? new LocalConnections();
    this.sharedQuality = options.quality ?? null;
    // A Loader may attach a movie before its host has a renderer.
    this.drawing = options.drawing ?? { drawer: null };
    this.deferLocalTo = options.deferLocal ?? null;
    this.storage = options.storage ?? defaultStorage();
    this.moduleCache = options.moduleCache ?? null;
    this.net = new Avm1Net(
      options.fetch ?? null,
      options.socket ?? null,
      options.base ?? this.url,
      options.sendToUrl ?? true,
    );
    this.deviceFonts = options.deviceFonts;
    this.audio = options.audio === undefined ? browserAudioHost() : options.audio;
    const decode = options.decodeImage === undefined ? decodeImage : options.decodeImage;
    this.loads = new MovieLoads(this, decode);
    this.capture = new Avm1Capture(this, options.capture ?? null, options.captureSession);
    this.imports = new Avm1Imports(
      (url) => this.readImport(url),
      this.net.base,
      decode,
      this.capture.session,
      this.deviceFonts,
      (bytes, list) => this.findModule(bytes, list),
    );
    this.external = new ExternalCalls(this, options.externalInterface ?? null);
    this.media = new Avm1Sounds(this, this.audio, options.mixer ?? null);
    this.sounds = this.media.sounds;
    this.timers = new Timers(
      this,
      options.realTime === undefined ? defaultClock() : options.realTime,
    );
    if (options.scriptTimeout !== undefined) {
      this.rt.scriptTimeout = options.scriptTimeout;
    }

    const face = (d: DisplayObject | null | undefined) => d?.avm1 ?? undefined;
    const display = (object: object) =>
      object instanceof avm1.Avm1Object && object.display !== null
        ? (object.display.target as DisplayObject)
        : undefined;
    this.host = {
      trace: print,
      uncaught: (value, error) => {
        this.external.uncaught(value, error);
        if (options.warnings) {
          this.warnUncaught(print, value);
        }
      },
      play: (target) => {
        if (target instanceof MovieClip) {
          target.playing = true;
        }
      },
      stop: (target) => {
        if (target instanceof MovieClip) {
          target.playing = false;
        }
      },
      halt: () => {
        this.halted = true;
      },
      root: (base) => face(this.rootOf(base as DisplayObject)),
      level: (level) => face(this.namedLevel(level) ?? undefined),
      parent: (object) => {
        const d = display(object);
        return d === undefined || this.levelNumbers.has(d) ? undefined : face(d.parent);
      },
      child: (object, name, caseSensitive) => {
        const d = display(object);
        const child = d === undefined ? null : childByName(d, name, caseSensitive);
        // An object without an AVM1 object of its own, a shape's, is its parent's.
        return child === null ? undefined : (face(child) ?? face(d));
      },
      clipOf: display,
      objectOf: (target) => (target as DisplayObject).avm1 ?? this.rt.newObject(),
      removed: (target) => this.removed(target as DisplayObject),
      timeline: (target) => (target instanceof MovieClip ? this.timeline(target) : null),
      toggleQuality: () => {
        this.quality = this.quality === "HIGH" || this.quality === "BEST" ? "LOW" : "HIGH";
      },
      time: () => this.timers.getTime(),
      duplicate: (target, name, depth) => {
        this.duplicate(target as DisplayObject, name, depth, null);
      },
      remove: (target) => this.remove(target as DisplayObject),
      startDrag: (target, lockCenter, bounds) =>
        this.startDrag(target as DisplayObject, lockCenter, bounds),
      stopDrag: () => this.stopDrag(),
      returned: () => this.queue.returned(),
      stopSounds: () => this.media.stopAll(),
      loadVariables: (into, url, form) => this.loadVariables(into as DisplayObject, url, form),
      loadMovie: (into, url, form) =>
        this.loadMovie(typeof into === "number" ? into : (into as DisplayObject), url, form),
      printMovie: (target, box, bitmap, v) => this.printing.printMovie(target, box, bitmap, v),
      fsCommand: (command, args) => {
        if (options.fsCommand === undefined) {
          this.fsCommand(command);
        } else {
          options.fsCommand(command, args, this.external.callerUrls());
        }
      },
      navigate:
        (options.navigate === undefined
          ? // A page's window opens what the movie's base names, as its loads load it (Flash's plug-in).
            getUrlNavigate(browserNavigate(), this.net.base)
          : options.navigate) ?? undefined,
    };
  }

  /** fscommand without a host's handler: "quit" stops the SWF after its frame, as a projector quits. */
  private fsCommand(command: string): void {
    if (asciiLower(command) === "quit") {
      this.stopNext = true;
    }
  }

  get root(): MovieClip {
    return this.movieRoot as MovieClip;
  }

  get realm(): avm1.Realm {
    return this.rt.realm;
  }

  get version(): number {
    return this.swfVersion;
  }

  get length(): number {
    return this.swfLength;
  }

  /**
   * Take the SWF's timelines, before the root enters its first frame: their
   * clips are made and play through this from now on. An AS3 Loader passes
   * false for `standalone`: its AVM1Movie has no main timeline's `$version`.
   */
  attach(
    swf: Swf,
    library: Library,
    root: MovieClip,
    size = swf.header.fileLength,
    frameRate = swf.frameRate,
    stage: StageHost = ownStage({
      stageWidth: Math.round((swf.frameSize.xMax - swf.frameSize.xMin) / 20),
      stageHeight: Math.round((swf.frameSize.yMax - swf.frameSize.yMin) / 20),
    }),
    standalone = true,
  ): void {
    this.movieRoot = root;
    this.standalone = standalone;
    this.swfVersion = swf.header.version;
    this.swfLength = swf.header.fileLength;
    this.rate = frameRate;
    this.levels.set(0, root);
    this.levelNumbers.set(root, 0);
    parentage.changes++;
    if (isAs3(swf) || !library.actions) {
      return;
    }

    root.avm1Root = true;
    const main = new Avm1Swf(
      library,
      library.actions,
      swf.header.version,
      this.url,
      swf.header.fileLength,
      size,
    );
    this.main = main;
    main.root = root;
    readRootFrames(swf, main);

    const clip = movieClipClass(this);
    this.clipProto = clip.proto;
    const realm = this.rt.realm;
    realm.global.define("MovieClip", clip.constr, avm1.DONT_ENUM);
    const button = buttonClass(this);
    this.buttonProto = button.proto;
    realm.global.define("Button", button.constr, avm1.DONT_ENUM);
    const textField = textFieldClass(this);
    this.textFieldProto = textField.proto;
    realm.global.define("TextField", textField.constr, avm1.DONT_ENUM);
    textField.constr.define("StyleSheet", styleSheetClass(this), avm1.DONT_ENUM | avm1.VERSION_7);
    realm.global.define("TextFormat", textFormatClass(this).constr, avm1.DONT_ENUM);
    this.input.keyFace = keyObject(realm, this.input, this.swfVersion);
    realm.global.define("Key", this.input.keyFace, avm1.DONT_ENUM);
    this.input.mouseFace = mouseObject(realm, this.input, this.swfVersion);
    realm.global.define("Mouse", this.input.mouseFace, avm1.DONT_ENUM);
    this.stageFace = stageObject(realm, stage);
    realm.global.define("Stage", this.stageFace, avm1.DONT_ENUM);
    this.focusTracker.selectionFace = selectionObject(realm, this, this.swfVersion);
    realm.global.define("Selection", this.focusTracker.selectionFace, avm1.DONT_ENUM);
    realm.global.define("Color", colorClass(this), avm1.DONT_ENUM);
    const sharedObjects = sharedObjectClass(this);
    this.sharedObjects = sharedObjects;
    realm.global.define("SharedObject", sharedObjects.constr, avm1.DONT_ENUM);
    realm.global.define("Sound", soundClass(this.media), avm1.DONT_ENUM);
    const xmlNodes = xmlNodeClass(this);
    this.xmlNodes = xmlNodes;
    realm.global.define("XMLNode", xmlNodes.constr, avm1.DONT_ENUM);
    const xml = xmlClass(this, xmlNodes);
    this.xmlConstr = xml;
    realm.global.define("XML", xml, avm1.DONT_ENUM);
    realm.global.define(
      "LocalConnection",
      localConnectionClass(this, xml, xmlNodes),
      avm1.DONT_ENUM,
    );
    realm.global.define("LoadVars", loadVarsClass(this), avm1.DONT_ENUM);
    realm.global.define("XMLSocket", xmlSocketClass(this, xml), avm1.DONT_ENUM);
    realm.global.define("NetConnection", netConnectionClass(this, this.remoting), avm1.DONT_ENUM);
    realm.global.define("NetStream", netStreamClass(realm, this.remoting), avm1.DONT_ENUM);
    realm.global.define("Camera", cameraClass(realm, this.capture), avm1.DONT_ENUM);
    realm.global.define("Microphone", microphoneClass(realm, this.capture), avm1.DONT_ENUM);
    const flash = flashPackage(this);
    flash.define("text", textPackage(realm), 0);
    flash.define("net", fileReferenceClasses(this), 0);
    const external = new avm1.Avm1Object(realm.objectProto);
    external.define("ExternalInterface", externalInterfaceClass(this.external), 0);
    flash.define("external", external, 0);
    const display = avm1.get(flash, "display", this.swfVersion);
    const bitmapData = bitmapDataClass(this);
    if (display instanceof avm1.Avm1Object) {
      display.define("BitmapData", bitmapData, 0);
    }

    const bitmapProto = bitmapData.own("prototype", this.swfVersion)?.value;
    const filters = new avm1.Avm1Object(realm.objectProto);
    flash.define("filters", filters, 0);
    this.filterFaces = filtersPackage(
      { realm, bitmapObject: (store) => bitmapObject(bitmapProto, store), storeOf },
      filters,
    );
    realm.Object.define(
      "registerClass",
      realm.method((_, args, version) => this.classes.registerClass(args, version)),
      avm1.DONT_ENUM | avm1.DONT_DELETE | avm1.READ_ONLY,
    );
    realm.global.define(
      "MovieClipLoader",
      movieClipLoaderClass(this, this.swfVersion),
      avm1.DONT_ENUM,
    );
    realm.global.define("PrintJob", this.printing.printJobClass(), avm1.DONT_ENUM);
    const menus = contextMenuClasses(realm);
    realm.global.define("ContextMenu", menus.ContextMenu, avm1.DONT_ENUM);
    realm.global.define("ContextMenuItem", menus.ContextMenuItem, avm1.DONT_ENUM);
    this.video = videoClass(realm, this.capture);
    realm.global.define("Video", this.video.constr, avm1.DONT_ENUM);
    realm.global.define("Accessibility", accessibilityObject(realm), avm1.DONT_ENUM);
    realm.global.define(
      "System",
      systemObject(
        realm,
        this.platform,
        this.screen,
        this.debugger,
        this.swfVersion,
        this.sandboxType,
      ),
      avm1.DONT_ENUM,
    );
    // Last, as Flash defines it: _global's names are enumerated from the last defined.
    realm.global.define("TextSnapshot", textSnapshotClass(realm, this), avm1.DONT_ENUM);
    this.adopt(main);
    this.made(root);
    const face = root.avm1;
    if (face !== null) {
      this.defineVersion(face);
      // Its parameters, as Flash defines them before the first frame's actions run.
      const parameters = new Map(queryVariables(this.url));
      for (const [name, value] of Object.entries(this.parameters)) {
        parameters.set(name, String(value));
      }

      for (const [name, value] of parameters) {
        face.define(name, textFor(value, this.swfVersion), 0);
      }
    }
  }

  /**
   * `$version` on a level's root, as Flash defines it on the main timeline
   * and on each SWF a load puts in a level, before its first frame's
   * actions; not on an AVM1Movie loaded by AS3.
   */
  defineVersion(face: avm1.Avm1Object): void {
    if (this.standalone) {
      face.define("$version", this.platform.version, 0);
    }
  }

  /** A SWF's timelines told to this: their clips are made and play through it from now on. */
  adopt(swf: Avm1Swf): void {
    const library = swf.library;
    if (library === null) {
      return;
    }

    this.swfs.set(library, swf);
    const noActions: ClipActions = { swf, actions: null, corrupt: 0 };
    library.avm1 = {
      legacyHtmlFontCap: this.standalone && swf.version < 12,
      placing: (display, places, place) => {
        // Only a clip's is read, as it is made: a shape's would wait for the collector.
        if (display instanceof MovieClip) {
          const actions = places.actions(place);
          const corrupt = places.corrupt(place);
          this.places.set(
            display,
            actions === null && corrupt === 0 ? noActions : { swf, actions, corrupt },
          );
        }
      },
      made: (display) => this.made(display),
      entered: (clip, frame) => this.entered(clip, frame),
      skipped: (clip, first, last) => {
        const swf = this.swfOf(clip);
        if (clip === swf.root) {
          for (let frame = first; frame <= last; frame++) {
            this.frameDefinitions(clip, swf, frame);
          }
        }
      },
      actions: (clip, tag) => this.queueTag(clip, tag),
      occupied: (depth) => this.host.trace(`Warning: Failed to place object at depth ${depth}.`),
      keeps: (display) => this.keeps(display),
    };
    library.removing = (display) => this.removing(display);
    const sounds = timelineSoundsOf(this.sounds);
    library.sounds = {
      ...sounds,
      removed: (display) => {
        sounds.removed(display);
        this.unloadSounds(display);
      },
    };
  }

  /**
   * The sounds of the loaded movies that go with `d`, removed or emptied
   * of what it shows: those of a movie's own library playing on a clip of
   * that movie at or under `d`, which adl stops, none completing. A sound
   * of another movie plays on, as the parent's Sound on the clip a load
   * fills does in adl, and so does one on a clip a movie removes from itself.
   */
  private unloadSounds(d: DisplayObject): void {
    stopSoundsUnder(this.sounds, d, (owner, character) => {
      for (let o: DisplayObject | null = owner; o !== null; o = o.parent) {
        const library = o instanceof MovieClip ? this.contents.get(o)?.library : undefined;
        if (library && ownsSound(library, character)) {
          return true;
        }

        if (o === d) {
          return false;
        }
      }

      return false;
    });
  }

  /**
   * The SWF whose timeline `d` is in: its clip's, or the nearest clip's
   * above it; the main one's for none.
   */
  swfOf(d: DisplayObject | null): Avm1Swf {
    for (let o = d; o !== null; o = o.parent) {
      const filled = o instanceof MovieClip ? this.contents.get(o) : undefined;
      if (filled !== undefined) {
        return filled;
      }

      if (o instanceof Container && o.library !== null) {
        const swf = this.swfs.get(o.library);
        if (swf !== undefined) {
          return swf;
        }
      }
    }

    return this.main;
  }

  /** The SWF of the code running now, by its clip; the main one's outside any. */
  currentSwf(): Avm1Swf {
    const base = this.realm.current?.base as DisplayObject | undefined;
    return this.swfOf(base ?? null);
  }

  /**
   * Prepare the SWF's lazy blocks, then run what the
   * first frame queued. An ActionScript 3 SWF's blocks are left, as Flash
   * runs none of them.
   */
  async load(swf: Swf): Promise<void> {
    const ready = this.capture.session.prepareActions(swf, this.main.list);
    const found = this.findModule(swf.bytes, this.main.list);
    if (ready || found) {
      await Promise.all([ready, found]);
      if (this.destroyed) {
        return;
      }
    }

    this.startScripts(swf);
  }

  /** Start synchronously when an AS3 Loader delivers an AVM1 movie on the player thread. */
  startScripts(swf: Swf): void {
    // Prepared here, not by compile(), which would put a tick more between the
    // first frame and its actions than the timeline's sounds have.
    const list = this.main.list;
    if (list !== null && list.blocks.length > 0) {
      this.main.blocks = this.lazyBlocks(swf.bytes, list);
      this.external.ownCode(this.main);
    }

    this.loaded = true;
    if (this.halted) {
      return;
    }

    this.frameStart();
    this.timers.begin();
    try {
      // The main movie's root gets its load once its first frame's actions
      // have run: an onLoad they set is called (the corpus's root_onload).
      if (this.movieRoot !== null) {
        this.method(this.movieRoot, ClipEvent.load, false);
      }

      this.queue.run();
      this.timers.afterFrame(this.rate);
      // The first frame's remoting calls go now, as a later frame's do at its end:
      // before anything the network delivers on the next.
      this.remoting.flush();
    } finally {
      this.timers.end();
    }
  }

  /**
   * The imports of a movie of this VM's, at `url`, fetched and given to it
   * before its first frame (installImports).
   */
  async importAssets(swf: Swf, library: Library, url: string, root: MovieClip): Promise<void> {
    this.installImports(library, await this.imports.gather(swf, url), root);
  }

  /**
   * What `library`'s SWF imports, gathered: each SWF it comes from adopted
   * once, with its blocks, and what that one imports, but no root of it
   * made; then the importer given its fonts and the characters it names,
   * whose clips play their own SWF's actions. `root` is the importer's
   * root clip, which the imported SWFs' #initclip runs on.
   *
   * As Flash reads an imported SWF whole where the importer's tags reach
   * its ImportAssets, before it goes on (the corpus's
   * do_init_action_child): the importer's first-frame #initclip before
   * each such tag runs first, then the imported SWF's, every frame's, on
   * the importer's root, and the importer's own after its last import as
   * its frame comes. Its exports are its own code's to attach, and none
   * of its frames plays.
   */
  installImports(library: Library, gathered: Gathered[], root: MovieClip): void {
    const importer = this.swfs.get(library);

    for (const { from, assets, at } of gathered) {
      if (importer) {
        this.initsBefore(root, importer, at);
      }

      if (!this.swfs.has(from.library)) {
        const imported = from.swf;
        const list = from.library.actions ?? null;
        const swf = new Avm1Swf(
          from.library,
          list,
          imported.header.version,
          from.url,
          imported.header.fileLength,
          imported.bytes.length,
        );

        if (list !== null && list.blocks.length > 0) {
          swf.blocks = this.lazyBlocks(imported.bytes, list);
          this.external.ownCode(swf);
        }

        this.adopt(swf);
        if (importer) {
          this.capture.imported(swf, importer);
        }

        readRootFrames(imported, swf);
        this.installImports(from.library, from.imports, root);
        for (const frame of [...swf.frames.keys()].sort((a, b) => a - b)) {
          this.frameDefinitions(root, swf, frame);
        }
      }

      take(library, from, assets);
    }
  }

  /** `swf`'s first frame's #initclip whose tags come before `offset`, queued on `root` now. */
  private initsBefore(root: MovieClip, swf: Avm1Swf, offset: number): void {
    for (const { sprite, block } of swf.frames.get(1)?.inits ?? []) {
      const tag = swf.list?.blocks[block]?.tag ?? offset;
      if (tag < offset && !swf.initialized.has(sprite)) {
        swf.initialized.add(sprite);
        this.queue.enqueue(INIT, new Queued(BLOCK, root, swf, block));
      }
    }
  }

  /** An imported SWF's bytes, asked for as a movie's load asks: null for none or no SWF. */
  private async readImport(url: string): Promise<Swf | null> {
    const result = await this.net.request(
      { url, method: "GET", headers: [], body: null },
      "content",
    );

    return result.bytes ? readImported(result.bytes) : null;
  }

  /** A loaded SWF's blocks, ready to compile as they first run. */
  async compile(swf: Swf, list: ActionList | null): Promise<avm1.Blocks> {
    if (list === null || list.blocks.length === 0) {
      return [];
    }

    const ready = this.capture.session.prepareActions(swf, list);
    const found = this.findModule(swf.bytes, list);
    if (ready || found) {
      await Promise.all([ready, found]);
    }

    return this.lazyBlocks(swf.bytes, list);
  }

  /** The module of the SWF of `bytes` looked up for lazyBlocks; null where there is nothing to ask. */
  private findModule(bytes: Uint8Array, list: ActionList | null): Promise<void> | null {
    return findActions(this.codegen, this.moduleCache, bytes, list);
  }

  /** A SWF's blocks: from its module compiled ahead of time, if one was found, else compiled as they run. */
  private lazyBlocks(bytes: Uint8Array, list: ActionList): avm1.Blocks {
    const precompiled = precompiledBlocks(this.codegen, bytes, list, this.rt);
    if (precompiled !== null) {
      return precompiled;
    }

    const blocks = lazyBlocks(this.codegen, bytes, list, this.rt);
    this.codeBytes.set(blocks, bytes);
    this.codeLive.add(bytes);
    return blocks;
  }

  /** `swf` gone: what codegen keeps of it to compile its units goes too. */
  releaseCode(swf: Avm1Swf): void {
    const bytes = this.codeBytes.get(swf.blocks);
    if (bytes !== undefined && this.codeLive.delete(bytes)) {
      this.codegen.releaseActions(bytes);
    }
  }

  /**
   * The next frame: the clips play, the newest first, those a clip before
   * them took off the display list left out, each dispatching its
   * enterFrame and queueing the actions of the frame it enters; then the
   * queue runs, and the timers due by the next frame fire.
   */
  tick(frameRate = this.rate): void {
    this.rate = frameRate;
    // A clip's enterFrame comes whether the root moved or not.
    if (this.stopNext) {
      this.halted = true;
    }

    if (this.halted) {
      this.fileLifetime.abort();
      this.net.destroy();
      this.localConnections.destroy(this);
      return;
    }

    this.timers.begin();
    try {
      this.frameStart();
      this.dropPending();
      // What the last frame's scripts, and the events since, did to the fields' scroll.
      this.tellScrollers();
      // Sounds whose time has run are over before the clips play on, as AS3's are: a stream
      // starts again at its first block, a NoMultiple may start again.
      this.media.frames++;
      // What the network answered since the last frame, before the clips play on.
      if (this.netDelivered()) {
        this.queue.run();
      }

      finishTimelineSounds(this.sounds);
      const clips = this.clips;
      for (let i = clips.length - 1; i >= 0; i--) {
        const clip = clips[i];
        if (this.removed(clip)) {
          continue;
        }

        // A clip a load has just filled enters its first frame, its load event its first;
        // one of no frames, unloaded or in error, stays before it.
        if (clip.currentFrame === 0) {
          if (clip.totalFrames > 0) {
            clip.enterFirstFrame();
          }
        } else {
          this.dispatch(clip, ClipEvent.enterFrame);
          clip.advance();
        }

        if (this.halted) {
          return;
        }
      }

      this.clips = clips.filter((clip) => !this.removed(clip));
      // A load's onLoadInit after the frame's actions of what it loaded and those their gotos
      // queued, as adl runs them: a first frame that sends a clip to a frame that stops it has
      // stopped it before onLoadInit can send it on (Ruffle queues onLoadInit before those).
      this.queue.run();
      this.loads.loadsInitialized();
      this.queue.run();
      // onSoundComplete runs with the frame's actions, and what it queues runs with them too.
      if (this.media.soundsCompleted()) {
        this.queue.run();
      }

      this.timers.afterFrame(this.rate);
      // The frame's remoting calls go, a packet for each connection.
      this.remoting.flush();
    } finally {
      this.timers.end();
    }
  }

  /** The fields whose scroll a script, new text or a caret may have moved since the frame began. */
  private readonly scrolled = new Set<TextObject>();
  private readonly scrollTold = (field: TextObject) => {
    this.scrolled.add(field);
  };

  /**
   * Once a frame's scripts have run, before the next frame's, each field
   * whose scrollV, maxScrollV, scrollH or maxScrollH moved since its
   * onScroller last came calls it, once, with its listeners (adl), and what
   * that queues runs.
   */
  private tellScrollers(): void {
    if (this.scrolled.size === 0) {
      return;
    }

    const fields = [...this.scrolled];
    this.scrolled.clear();
    for (const field of fields) {
      const now = field.scrollState();
      if (!scrollMoved(now, field.toldScroll)) {
        continue;
      }

      field.toldScroll = now;
      if (field.avm1 && !this.removed(field)) {
        this.broadcast(field.avm1, "onScroller", [field.avm1]);
      }
    }

    this.queue.run();
  }

  /** Between frames: what the network answered is delivered, and the timers due by the real clock fire. */
  idle(): void {
    this.network();
    if (this.halted || !this.loaded || this.realm.timers.size === 0) {
      return;
    }

    this.timers.idleStarted();
    this.timers.begin();
    try {
      this.timers.fire();
    } finally {
      this.timers.end();
    }
  }

  /**
   * Whether `d` is off the display list, on no level, no longer a clip
   * scripts reach but by its path.
   */
  removed(d: DisplayObject): boolean {
    // An object's answer is kept until a parent changes, as references ask it at every member.
    const native = d.avm1?.display;
    if (native instanceof ClipNative && native.movie === this) {
      if (native.walked !== parentage.changes) {
        native.walked = parentage.changes;
        native.gone = this.offLevels(d);
      }

      return native.gone;
    }

    return this.offLevels(d);
  }

  /** removed's walk up from `d` to its level. */
  private offLevels(d: DisplayObject): boolean {
    let top = d;
    while (top.parent !== null && !this.levelNumbers.has(top)) {
      top = top.parent;
    }

    return !this.levelNumbers.has(top) || this.levels.get(this.levelNumbers.get(top) ?? -1) !== top;
  }

  faceOf(d: DisplayObject): avm1.Avm1Object | null {
    return d.avm1;
  }

  atPath(path: string): DisplayObject | null {
    return atPath(path, (n) => this.levels.get(n) ?? null, this.swfVersion > 6, !this.standalone);
  }

  /** The level `d` is, null for a display object that is none. */
  levelOf(d: DisplayObject): number | null {
    return this.levelNumbers.get(d) ?? null;
  }

  /** The levels' clips, by number, the lowest first. */
  levelClips(): MovieClip[] {
    return [...this.levels.entries()].sort(([a], [b]) => a - b).map(([, clip]) => clip);
  }

  /**
   * `_root` for code of `d`'s: the first clip from it up whose `_lockroot`
   * is set, else its level (Ruffle's avm1_root); level 0 for one off the
   * display list.
   */
  rootOf(d: DisplayObject): MovieClip {
    for (let o: DisplayObject | null = d; o !== null; o = o.parent) {
      if (o instanceof MovieClip && (this.levelNumbers.has(o) || nativeOf(o)?.lockroot)) {
        return this.removed(o) ? this.root : o;
      }
    }

    return this.root;
  }

  /** What timeline actions do to `clip`. */
  timeline(clip: MovieClip): avm1.Timeline {
    let timeline = this.timelines.get(clip);
    if (timeline === undefined) {
      timeline = {
        get currentFrame() {
          return clip.currentFrame;
        },
        get totalFrames() {
          return clip.totalFrames;
        },
        goto: (frame, play) => {
          clip.playing = play;
          if (frame !== clip.currentFrame) {
            clip.gotoFrame(frame);
          }
        },
        labelFrame: (label) => avm1LabelFrame(clip.timeline, label),
        call: (frame) => this.queue.callFrame(clip, frame),
      };
      this.timelines.set(clip, timeline);
    }

    return timeline;
  }

  /** attachMovie (clips.ts). */
  attachMovie(
    parent: MovieClip,
    name: string,
    instance: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    return this.scriptClips.attachMovie(parent, name, instance, depth, init);
  }

  /** createEmptyMovieClip (clips.ts). */
  createEmptyMovieClip(parent: MovieClip, instance: string, depth: number): DisplayObject {
    return this.scriptClips.createEmptyMovieClip(parent, instance, depth);
  }

  /** createTextField (clips.ts). */
  createTextField(
    parent: MovieClip,
    instance: string,
    depth: number,
    rect: [number, number, number, number],
  ): DisplayObject {
    return this.scriptClips.createTextField(parent, instance, depth, rect);
  }

  /** duplicateMovieClip and CloneSprite (clips.ts). */
  duplicate(
    d: DisplayObject,
    name: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    return this.scriptClips.duplicate(d, name, depth, init);
  }

  /** removeMovieClip and RemoveSprite (clips.ts). */
  remove(d: DisplayObject): void {
    this.scriptClips.remove(d);
  }

  textChanged(field: TextObject): void {
    this.bindings.textChanged(field);
  }

  variableChanged(field: TextObject): void {
    this.bindings.variableChanged(field);
  }

  propertyChanged(d: DisplayObject, name: string, value: avm1.Value, version: number): void {
    this.bindings.propertyChanged(d, name, value, version);
  }

  /** The text fields bound to variables. */
  private readonly bindings = new VariableBindings(this);

  /** `body` run in an activation of `d`, as `d`'s code would run. */
  inActivation(d: DisplayObject, body: (cx: avm1.Activation) => void): void {
    const cx = this.halted ? null : this.activationOf(d);
    if (cx === null) {
      return;
    }

    this.timers.begin();
    try {
      this.rt.call(cx, () => body(cx));
    } finally {
      this.timers.end();
    }
  }

  /** The frame's stack empty and its registers undefined, as each frame starts in Flash. */
  private frameStart(): void {
    this.st.length = 0;
    this.rt.realm.registers.fill(undefined);
    this.timers.frameStarted();
  }

  /**
   * A display object made alive: its AS2 face, and a clip among those that
   * play, with the clip actions of its place, its initialize events and its
   * construction queued where the timeline placed it.
   */
  made(d: DisplayObject): void {
    if (d.avm1 !== null) {
      return;
    }

    // Shapes, morphs, bitmaps and static text have none: a script reaches their parent by their name.
    const clip = d instanceof MovieClip;
    if (
      !clip &&
      !(d instanceof ButtonObject) &&
      !(d instanceof TextObject) &&
      !(d instanceof VideoObject && d.name !== "")
    ) {
      return;
    }

    // Flash assigns names to clips, buttons and text fields. An unnamed video
    // has no script object (adl and the corpus's place_and_lookup).
    if (d.name === "" && !this.levelNumbers.has(d)) {
      d.name = `instance${++this.instances}`;
    }

    // A registered class's prototype comes as it is constructed: its initialize
    // events see MovieClip's (adl; Ruffle gives the class's at once).
    const face = new avm1.Avm1Object(
      clip
        ? this.clipProto
        : d instanceof ButtonObject
          ? this.buttonProto
          : d instanceof TextObject
            ? this.textFieldPrototype()
            : videoPrototype(this.realm, this.video, this.swfVersion),
    );
    const native = new ClipNative(this, d);
    face.display = native;
    d.avm1 = face;
    if (d instanceof TextObject) {
      this.madeField(d, face);
    }

    this.bindings.retry(d);

    if (!clip) {
      return;
    }

    this.clips.push(d);
    // The SWF that places or makes it, whose clip actions it runs.
    native.swf = this.swfOf(d);
    const place = this.places.get(d);
    const source = this.scriptClips.handed.get(d);
    if (place !== undefined) {
      this.places.delete(d);
      native.swf = place.swf;
      native.corrupt = place.corrupt;
      native.handlers = handlersOf(place.actions, native.swf);
      this.corruptPlace(d, place.corrupt);
    } else if (source !== undefined) {
      this.scriptClips.handed.delete(d);
      native.swf = source.swf;
      native.corrupt = source.corrupt;
      native.handlers = source.handlers;
    }

    // Its initialize events wait for the queue's first pass, before its children's.
    for (const h of native.handlers ?? NO_HANDLERS) {
      if (h.events & ClipEvent.initialize) {
        this.queue.enqueue(INITIALIZE, new Queued(BLOCK, d, native.swf, h.block));
      }
    }

    // Placed by a timeline, its class's constructor and its construct events wait too;
    // a script constructs what it makes itself.
    if (d === this.scriptClips.scripted) {
      return;
    }

    // Its class is the one registered as it is constructed: a first frame's
    // DoInitAction blocks run after its places are made, before the queue.
    const constructs = constructBlocks(native);
    if (constructs.length > 0 || this.exported(d)) {
      this.queue.enqueue(
        CONSTRUCT,
        new Queued(CONSTRUCTION, d, native.swf, 0, 0, false, "", constructs),
      );
    }
  }

  /** `_global.TextField.prototype` as it is now, the class's own where a script took it away. */
  private textFieldPrototype(): avm1.Value {
    const version = this.swfVersion;
    const constr = avm1.get(this.rt.realm.global, "TextField", version);
    const proto = constr instanceof avm1.Avm1Object ? avm1.get(constr, "prototype", version) : null;
    return proto instanceof avm1.Avm1Object ? proto : this.textFieldProto;
  }

  /**
   * A text field's AVM1 object made: a broadcaster, itself its first
   * listener, so that its own onChanged and onScroller come before the
   * others' (Ruffle's initialize_as_broadcaster).
   */
  private madeField(field: TextObject, face: avm1.Avm1Object): void {
    this.bindings.made(field);
    field.scrollTold = this.scrollTold;
    // A timeline's field tells only what moves from the text it was placed with.
    if (field.definition && field.model.text !== "") {
      field.toldScroll = field.scrollState();
    }

    const version = avm1.broadcastVersion(this.swfVersion);
    avm1.initializeBroadcaster(face, this.rt.realm, version);
    // A SWF 5 field hears none of its own changes or scrolls in Flash.
    if (this.swfOf(field).version < 6) {
      return;
    }

    const listeners = avm1.get(face, "_listeners", version);
    if (listeners instanceof avm1.Avm1Object) {
      avm1.set(listeners, "0", face, version);
    }
  }

  /** Whether `d`'s character has an export name, which a class may be registered by. */
  private exported(d: DisplayObject): boolean {
    const id = d.character?.id;
    return id !== undefined && this.swfOf(d).exportNames.has(id);
  }

  /**
   * A place in a sprite whose clip actions Flash cannot read: the SWF stops
   * as it places the clip for load and initialize, after the frame's
   * initializations for construct, at the next frame for enterFrame. A
   * root's place stops it as the root enters the frame (`entered`).
   */
  private corruptPlace(d: DisplayObject, events: number): void {
    if (events === 0 || d.parent === this.movieRoot) {
      return;
    }

    switch (stopOf(events)) {
      case "place":
        this.halted = true;
        break;
      case "construct":
        this.queue.enqueue(CONSTRUCT, new Queued(HALT, d));
        break;
      case "enterFrame":
        this.stopNext = true;
        break;
    }
  }

  /** An XML node's text, as its toString gives it, which a remoting call writes; null for anything else. */
  xmlText(o: avm1.Avm1Object): string | null {
    const node = this.xmlNodes?.nodeOf(o) ?? null;
    return node === null ? null : xmlString(node, this.swfVersion);
  }

  /** The name Object.registerClass gave `constr`, as SharedObject's AMF0 types an object; null for none. */
  registeredName(constr: Value): string | null {
    return this.classes.registeredName(constr);
  }

  /** The class Object.registerClass bound to `name`, as SharedObject reads a typed object back. */
  registeredClass(name: string, version: number): avm1.Avm1Function | null {
    return this.classes.registeredClass(name, version);
  }

  /** An XML document's text, as its toString gives it, which a .sol file writes; null for anything else. */
  xmlDocumentText(o: avm1.Avm1Object): string | null {
    return this.xmlNodes?.documents.has(o) ? this.xmlText(o) : null;
  }

  /** An XML document of `text`, of the player's own XML class whatever a script made `_global.XML`. */
  xmlDocument(text: string, version: number): Value {
    return this.xmlConstr === null
      ? undefined
      : this.realm.construct(this.xmlConstr, [text], version);
  }

  /** SharedObject writes what its scripts changed, as Flash did as a SWF closed: the page may be going. */
  saveSharedObjects(): void {
    this.sharedObjects?.flush(this.swfVersion);
  }

  /** The player gone: SharedObject writes what its scripts changed, as Flash did as a SWF closed. */
  destroy(closeAudio = true): void {
    this.destroyed = true;
    // A page callback can destroy the player while its frame actions
    // are still draining. No subsequent action may enter this VM.
    this.rt.disabled = true;
    for (const bytes of this.codeLive) {
      this.codegen.releaseActions(bytes);
    }
    this.codeLive.clear();
    this.closed = true;
    this.localConnections.destroy(this);
    this.stop();
    if (closeAudio) {
      this.audio?.close?.();
    }
  }

  /**
   * Its Loader's content let go of: it stops as destroyed, but its
   * LocalConnections stay connected and take messages, and its code stays
   * to answer them, until it closes them or is destroyed. Flash Player 32
   * and adl keep an unloaded movie's connections so, even after
   * unloadAndStop and a collection: the name cannot be connected to again.
   */
  unloadFromLoader(): void {
    this.stop();
  }

  private stop(): void {
    this.fileLifetime.abort();
    this.capture.destroy();
    this.net.destroy();
    this.sharedObjects?.flush(this.swfVersion);
    stopTimelineSounds(this.sounds);
  }

  /**
   * Unloaded with an unload handler while its sends wait: it stops, its
   * connections close, their names free from the next frame, and it stays
   * only to have its sends delivered, whose onStatus it no longer hears, as
   * Flash delivers what an onUnload sends and tells it nothing (adl and the
   * projector).
   */
  closeForSends(): void {
    this.stop();
    this.localConnections.destroy(this);
    this.muted = true;
  }

  /**
   * A LocalConnection's delivery, on the host's queue or else the
   * network's, counted until it is made.
   */
  deferLocal(deliver: () => void): void {
    if (this.closed) {
      return;
    }

    this.localPending++;
    const counted = () => {
      this.localPending--;
      deliver();
    };

    if (this.deferLocalTo) {
      this.deferLocalTo(counted);
    } else {
      this.net.defer(counted);
    }
  }

  /** The stage resized in noScale: Stage's listeners hear onResize, as an AS3 stage's RESIZE goes. */
  stageResized(): void {
    const stage = this.stageFace;
    if (stage === null || this.halted) {
      return;
    }

    this.timers.begin();
    try {
      this.broadcast(stage, "onResize", []);
      this.queue.run();
    } finally {
      this.timers.end();
    }
  }

  /**
   * The movie unloaded from the AS3 Loader that held it: its clips' unload
   * handlers, the children's first, run now, as Flash Player 32 runs them
   * for a movie unloaded after its frame has played.
   */
  runUnloadHandlers(): void {
    if (this.movieRoot === null || this.halted) {
      return;
    }

    this.timers.begin();
    try {
      this.unload(this.movieRoot);
      this.queue.run();
    } finally {
      this.timers.end();
    }
  }

  /** Resolves once every request the SWF has made so far has come back, for the next frame. */
  settled(): Promise<void> {
    return this.net.settled();
  }

  /** `o[name](...args)` in the root's activation, as a network callback between frames runs it. */
  callback(
    o: avm1.Avm1Object,
    name: string,
    args: Value[],
    accept?: (method: Value) => boolean,
  ): void {
    const cx = this.movieRoot === null || this.halted ? null : this.activationOf(this.movieRoot);
    if (cx !== null) {
      this.rt.callMethod(cx, o, name, args, this.swfVersion, accept);
    }
  }

  /**
   * `o`'s broadcastMessage of `name` with `args`, as a callback: at the
   * player's broadcast version, so that its listeners in the SWF 6 movies
   * a SWF 5 movie loads hear it; at `least` for a class of a later SWF,
   * whose broadcaster is hidden below it.
   */
  broadcast(o: avm1.Avm1Object, name: string, args: Value[], least = 0): void {
    const cx = this.movieRoot === null || this.halted ? null : this.activationOf(this.movieRoot);
    if (cx !== null) {
      const version = Math.max(avm1.broadcastVersion(this.swfVersion), least);
      this.rt.callMethod(cx, o, "broadcastMessage", [name, ...args], version);
    }
  }

  /**
   * The menu a right click on `d` shows, from it up through its parents
   * (globals/ContextMenu.ts): its onSelect run now, and each item's as it
   * is chosen, as a callback runs, what they queue after them; null where
   * none has a menu.
   */
  menu(d: DisplayObject | null): { items: MenuItem[]; quality: boolean } | null {
    if (this.halted || !this.loaded) {
      return null;
    }

    const run = <T>(body: () => T): T => {
      this.timers.begin();
      try {
        const result = body();
        this.queue.run();
        return result;
      } finally {
        this.timers.end();
      }
    };
    const call = (o: avm1.Avm1Object, name: string, args: Value[]) => this.callback(o, name, args);
    // A clip in another level with no menu has level 0's, as Flash Player 32 shows it alone.
    const menu = run(
      () =>
        menuAt(d, this.swfVersion, call) ??
        (this.standalone && d !== this.root ? menuAt(this.root, this.swfVersion, call) : null),
    );
    if (menu === null) {
      return null;
    }

    let chosen = false;
    return {
      quality: menu.quality,
      items: menu.items.map(({ caption, enabled, separatorBefore, item }) => ({
        caption,
        enabled,
        separatorBefore,
        select: () => {
          if (!enabled || chosen || this.stopped || this.destroyed) {
            return;
          }

          chosen = true;
          this.printing.gesture(() =>
            run(() => this.callback(item, "onSelect", [menu.owner, item])),
          );
        },
      })),
    };
  }

  /** Stopped for good, or to be once its frame has run (fscommand's "quit"). */
  get stopped(): boolean {
    return this.halted || this.stopNext;
  }

  /**
   * LocalConnection may enter this VM from AS3, outside its own frame's
   * script budget. What the call queued runs after it, as a frame's
   * script a gotoAndStop in a handler enters runs before the next frame in
   * adl and Flash Player 32; for an unloaded movie that is its removed
   * clips' unloads at most.
   */
  localInvoke(o: avm1.Avm1Object, name: string, args: Value[], fallback: Value = undefined): Value {
    const cx =
      this.movieRoot === null || this.halted || this.muted
        ? null
        : this.activationOf(this.movieRoot);
    if (cx === null) {
      return undefined;
    }

    let result: Value;
    this.timers.begin();
    try {
      this.rt.call(cx, () => {
        const method = avm1.get(o, name, this.version, o, false);
        result =
          method instanceof avm1.Avm1Function
            ? avm1.invoke(method, o, args, this.version)
            : fallback;
      });
      this.realm.called(o, name, args);
      this.queue.run();
    } finally {
      this.timers.end();
    }

    return result;
  }

  /** LoadVars.send's page, as getURL's opens it. */
  navigate(url: string, window: string, form: avm1.UrlForm): void {
    this.host.navigate?.(url, window, form);
  }

  /**
   * Between frames: what the network has answered since delivered, its
   * callbacks run and what they queued, as Flash's come between frames.
   */
  network(): void {
    // A SWF stopped for good takes nothing more: its loads and connections end.
    if (this.halted) {
      this.fileLifetime.abort();
      this.net.destroy();
      this.localConnections.destroy(this);
      return;
    }

    if (!this.loaded) {
      return;
    }

    this.timers.begin();
    try {
      if (this.netDelivered()) {
        this.queue.run();
      }
    } finally {
      this.timers.end();
    }
  }

  /**
   * The debug projector's warning of `value`, thrown and caught by
   * nothing: its text as the SWF's version converts it, "undefined" or
   * "" for undefined; where its toString throws, what trace writes then,
   * and the throw goes on to be told next (Flash Player 32).
   */
  private warnUncaught(print: (line: string) => void, value: avm1.Value): void {
    let text: string;
    try {
      text = this.rt.version(this.swfVersion).toString(value);
    } catch (error) {
      if (error instanceof avm1.Avm1Throw) {
        print(
          `Warning: Uncaught exception, [type ${value instanceof avm1.Avm1Function ? "Function" : "Object"}]`,
        );
      }

      throw error;
    }

    print(`Warning: Uncaught exception, ${text}`);
  }

  /**
   * The network's answers since the last frame delivered, each in the
   * root's activation as a callback runs, so that a setter or watcher it
   * sets off that throws or runs out of time ends that one alone, and an
   * error of the player's own goes to onUncaught and the rest go on:
   * whether there were any.
   */
  private netDelivered(): boolean {
    const ready = this.net.take();
    const cx = this.movieRoot === null ? null : this.activationOf(this.movieRoot);
    for (const deliver of ready) {
      if (this.halted || cx === null) {
        break;
      }

      try {
        this.rt.call(cx, deliver);
      } catch (error) {
        this.onUncaught(error);
      }
    }

    return ready.length > 0;
  }

  /**
   * loadVariables and loadVariablesNum: the variables at `url` set on
   * `into` between frames, then a clip's onData and its data event, as
   * Ruffle's load_form_into_object has them. A main SWF up to 5 reads the
   * text as Windows-1252, a later one as XML's and LoadVars' loads do.
   */
  loadVariables(into: DisplayObject, url: string, form: avm1.UrlForm | null): void {
    // Nothing loads into the root of a movie an AS3 Loader holds (Flash Player 32).
    if (this.hosted && into === this.root) {
      return;
    }

    const request =
      form === null
        ? { url, method: "GET" as const, headers: [], body: null }
        : formRequest(url, form.method, form.vars);
    this.net.fetch(request, (result) => {
      const face = into.avm1;
      if (result.bytes === null || face === null || this.removed(into)) {
        return;
      }

      const v = this.swfVersion;
      const text =
        v <= 5 && !this.hosted
          ? textFor(windows1252Decoder().decode(untilZero(result.bytes)), v)
          : loadedText(result.bytes, v, this.hosted);
      for (const [name, value] of parseForm(text, v)) {
        avm1.set(face, name, value, v);
      }

      if (into instanceof MovieClip) {
        this.queue.enqueue(NORMAL, new Queued(METHOD, into, null, 0, 0, false, "onData"));
        this.dispatch(into, ClipEvent.data, false);
      }
    });
  }

  /**
   * loadMovie and loadMovieNum: the SWF or image at `url` into a clip, or
   * into a level, which the load makes where there is none; an empty URL
   * unloads what is there.
   */
  loadMovie(into: DisplayObject | number, url: string, form: avm1.UrlForm | null): void {
    this.loads.loadMovie(into, url, form);
  }

  /**
   * MovieClipLoader.loadClip: the SWF or image at `url` into `target`,
   * `loader`'s listeners told of it; false for a target that is no clip.
   */
  loadClip(loader: avm1.Avm1Object, target: DisplayObject, url: string): boolean {
    return this.loads.loadClip(loader, target, url);
  }

  /** unloadMovie: what `d` shows unloaded and it left empty (loads.ts). */
  unloadMovie(d: DisplayObject): void {
    // A movie an AS3 Loader holds keeps its root, as Flash Player 32 keeps it.
    if (!(this.hosted && d === this.root)) {
      this.loads.unloadMovie(d);
    }
  }

  /** Level `n`'s clip, null where there is none. */
  level(n: number): MovieClip | null {
    return this.levels.get(n) ?? null;
  }

  /** Whether an AS3 Loader holds this movie, which then has no levels of its own but its root. */
  get hosted(): boolean {
    return !this.standalone;
  }

  /**
   * The clip `_levelN` names: none in a movie an AS3 Loader holds, whose
   * root is `_root` alone, as Flash Player 32 has `_level0` undefined there.
   */
  namedLevel(n: number): MovieClip | null {
    return this.standalone ? this.level(n) : null;
  }

  /** Level `n`'s clip, an empty one made where there is none. */
  levelToLoad(n: number): MovieClip {
    return this.levels.get(n) ?? this.makeLevel(n);
  }

  /** The bytes of the SWF `d` is of that have come, and in all: its size, or a load's so far. */
  progressOf(d: DisplayObject): [loaded: number, total: number] {
    const swf = this.swfOf(d);
    return swf.loading ? [swf.loading.loaded, swf.loading.total] : [swf.size, swf.size];
  }

  /**
   * A level of an empty clip, the main SWF's, on the stage at depth `n`,
   * above those below it, as a load into a level makes one before what it
   * loads arrives (Ruffle's get_or_create_level).
   */
  private makeLevel(n: number): MovieClip {
    const clip = new MovieClip(EMPTY_TIMELINE, this.root.library);
    this.levels.set(n, clip);
    this.levelNumbers.set(clip, n);
    parentage.changes++;
    this.root.parent?.placeAtDepth(clip, n);
    this.made(clip);
    return clip;
  }

  /**
   * `target` made to show `swf`, as Flash keeps a clip a load fills: what
   * it showed taken off, references to it kept by their paths, and its
   * timeline the SWF's root's, before its first frame, which it enters as
   * the next frame plays; one without a library shows nothing.
   */
  fill(target: MovieClip, swf: Avm1Swf, frames = EMPTY_TIMELINE): void {
    // What it showed goes: a loaded movie's sounds with it. An arrival fills the clip twice,
    // empty first, and the empty movie, or a clip never loaded into, has no sounds of its own.
    if (this.contents.get(target)?.library) {
      this.unloadSounds(target);
    }

    this.capture.removed(target);
    for (const child of target.children) {
      this.markPaths(child);
      target.library.sounds?.removed(child);
    }

    this.realm.removals++;
    target.replaceTimeline(swf.library?.root ?? frames, swf.library ?? target.library);
    // Level 0's SWF is the main one, whose version and size the movie gives; the frame rate
    // stays the first's.
    if (target === this.root) {
      this.main = swf;
      if (swf.library !== null) {
        this.swfVersion = swf.version;
        this.swfLength = swf.length;
      }
    }

    this.contents.set(target, swf);
    swf.root = target;
    target.avm1Entry = ++this.entryCount;
    const native = nativeOf(target);
    if (native !== null) {
      native.loaded = false;
      native.unloaded = false;
      native.pending = false;
    }
  }

  /** An activation of `d`'s code, as a frame's block has. */
  activationOf(d: DisplayObject, pool: Value[] = []): avm1.Activation | null {
    const face = d.avm1;
    return face === null ? null : this.rt.activation(this.st, pool, d, face, this.host);
  }

  /** A display object about to leave the display list: its unload, and where it and what is in it are. */
  private removing(d: DisplayObject): void {
    const focused = this.focusTracker.focusedObject;
    if (focused !== null && (focused === d || under(focused, d))) {
      this.focus(null);
    }

    this.markPaths(d);
    this.unload(d);
  }

  /** The host's renderer for BitmapData.draw and printing. */
  get drawer(): Drawer | null {
    return this.drawing.drawer;
  }

  set drawer(value: Drawer | null) {
    this.drawing.drawer = value;
  }

  /** The one focus of the AS3 host that loaded the movie, which its focus moves (input/avm1.ts). */
  focusHost: FocusHost | null = null;

  /** The library's bitmap exported as `name`, as a new transparent store, as loadBitmap makes one. */
  libraryBitmap(name: string): BitmapStore | null {
    const swf = this.currentSwf();
    const id = swf.exports.get(asciiLower(name));
    const character = id === undefined ? undefined : swf.library?.characters.get(id);
    if (character?.type !== "bitmap") {
      return null;
    }

    const pixels = character.pixels;
    return pixels === null ? null : symbolStore(character, pixels, true);
  }

  /** attachBitmap: `store` shown in `parent` at AVM1 depth `depth`, as a bitmap with no AVM1 object of its own. */
  attachBitmap(parent: MovieClip, store: BitmapStore, depth: number, smoothing: boolean): void {
    const bitmap = new BitmapObject(store);
    bitmap.smoothing = smoothing;
    parent.placeAtDepth(bitmap, (depth + DEPTH_BIAS) | 0);
  }

  /** The stage a clip is on, which flash.geom.Transform measures to. */
  stageOf(_d: DisplayObject): DisplayObject | null {
    return this.root?.parent ?? null;
  }

  dropTargetOf(d: DisplayObject): DisplayObject | null {
    return this.dropTargets.get(d) ?? null;
  }

  hidden(d: DisplayObject): void {
    if (this.focusTracker.focusedObject === d) {
      this.focus(null);
    }
  }

  get focused(): DisplayObject | null {
    return this.focusTracker.focusedObject;
  }

  /** Focus `d`, or none, telling those it concerns at once (focus.ts); a press's focus scrolls no field. */
  focus(d: DisplayObject | null, byPointer = false): void {
    this.focusTracker.focus(d, byPointer);
  }

  /** Whether a script may focus `d` (focus.ts). */
  focusable(d: DisplayObject): boolean {
    return this.focusTracker.focusable(d);
  }

  private readonly levelNumber = (d: DisplayObject) => this.levelOf(d);

  pathOf(d: DisplayObject): string {
    return pathOf(d, this.levelNumber, !this.standalone);
  }

  /** What has the focus Selection reads: the host's one focus, where an AS3 host loaded the movie. */
  get current(): DisplayObject | null {
    return this.focusHost !== null ? this.focusHost.current : this.focusTracker.focusedObject;
  }

  /** The path Selection gives `d`, an object of this movie's, another's or the host's. */
  focusPathOf(d: DisplayObject): string | null {
    return this.focusHost !== null ? this.focusHost.pathOf(d) : this.pathOf(d);
  }

  /** Selection.setFocus(null): no focus in the movie, or, in a host, none anywhere. */
  clearFocus(): void {
    if (this.focusHost !== null) {
      this.focusHost.clear();
      return;
    }

    this.focus(null);
  }

  resolve(value: avm1.Value, version: number): DisplayObject | null {
    const target = this.rt.realm.current?.target as DisplayObject | null | undefined;
    return targetOf(this, target ?? this.root, value, version);
  }

  /** Where `d` and what is in it are, the paths their references keep. */
  private markPaths(d: DisplayObject): void {
    this.capture.removed(d);
    const native = d.avm1?.display;
    if (native instanceof ClipNative && native.removedAt === null) {
      native.removedAt = this.pathOf(d);
    }

    if (d instanceof MovieClip || d instanceof ButtonObject) {
      for (let i = 0; i < d.children.length; i++) {
        this.markPaths(d.children[i]);
      }
    }
  }

  /** `d` and what is in it unloaded, the children first, each clip's unload dispatched once. */
  unload(d: DisplayObject): void {
    // Code running on a clip in it returns after the call that removed it.
    this.realm.removals++;
    this.bindings.unloaded(d);
    if (d instanceof MovieClip && (d === this.movieRoot || this.contents.has(d))) {
      this.capture.unload(this.swfOf(d));
    }

    if (d instanceof Container && d.children.length > 0) {
      for (const child of [...d.children]) {
        this.unload(child);
      }
    }

    const native = nativeOf(d);
    if (d instanceof MovieClip && native !== null && !native.unloaded) {
      native.unloaded = true;
      this.dispatch(d, ClipEvent.unload);
    }
  }

  /**
   * Whether `d`, being removed, stays a frame: a clip with an unload
   * handler, a clip event's or an onUnload anywhere on its object, or one
   * with such a clip in it, as Flash keeps it to run them. Its unload and
   * theirs come now.
   */
  private keeps(d: DisplayObject): boolean {
    if (this.swfOf(d).version < 5 || nativeOf(d)?.pending || !this.delays(d)) {
      return false;
    }

    const mark = (o: DisplayObject) => {
      const native = nativeOf(o);
      if (native !== null) {
        native.pending = true;
      }

      if (o instanceof Container) {
        for (const child of o.children) {
          mark(child);
        }
      }
    };
    mark(d);
    this.unload(d);
    this.pending.push(d);
    return true;
  }

  /**
   * Whether a clip of the movie has an unload handler: Flash Player 32 lets
   * a movie with one go whole once unloaded, and keeps one without listening.
   */
  hasUnloadHandler(): boolean {
    return this.movieRoot !== null && this.swfVersion >= 5 && this.delays(this.movieRoot);
  }

  /** Whether `d` or a clip in it has an unload handler, or the page's listener for one (listeners.ts). */
  delays(d: DisplayObject): boolean {
    const native = nativeOf(d);
    if (d instanceof MovieClip && native !== null) {
      if (native.handlers?.some((h) => h.events & ClipEvent.unload)) {
        return true;
      }

      const face = d.avm1;
      if (face !== null && avm1.find(face, "onUnload", this.swfOf(d).version) !== undefined) {
        return true;
      }
    }

    return (
      d instanceof Container &&
      d.children.length > 0 &&
      d.children.some((child) => this.delays(child))
    );
  }

  /** The clips kept a frame for their unload handlers go, as the next frame starts. */
  private dropPending(): void {
    if (this.pending.length === 0) {
      return;
    }

    for (const d of this.pending.splice(0)) {
      const parent = d.parent;
      if (parent instanceof Container) {
        this.markPaths(d);
        this.realm.removals++;
        parent.removeChild(d);
        parent.library?.sounds?.removed(d);
      }
    }
  }

  /** A clip entered a frame: its load on its first; the root's frames have their exports, inits, limits and stops. */
  private entered(clip: MovieClip, frame: number): void {
    clip.avm1Entry = ++this.entryCount;
    const native = nativeOf(clip);
    if (native !== null && !native.loaded) {
      native.loaded = true;
      // The main movie's root gets its load once its first frame's actions run (`load`).
      if (clip !== this.movieRoot) {
        this.dispatch(clip, ClipEvent.load);
      }
    }

    const swf = this.swfOf(clip);
    if (clip !== swf.root) {
      return;
    }

    const actions = swf.frames.get(frame);
    if (actions === undefined) {
      return;
    }

    if (actions.stop === "place") {
      this.halted = true;
      return;
    }

    if (actions.limits !== null) {
      [this.rt.maxRecursion, this.rt.scriptTimeout] = actions.limits;
    }

    this.frameDefinitions(clip, swf, frame);

    if (actions.stop === "construct") {
      this.queue.enqueue(CONSTRUCT, new Queued(HALT, clip));
    }

    this.stopNext ||= actions.stop === "enterFrame";
  }

  /** A skipped root frame still registers its exports and queues its #initclip (adl). */
  private frameDefinitions(clip: MovieClip, swf: Avm1Swf, frame: number): void {
    const actions = swf.frames.get(frame);
    if (actions === undefined) {
      return;
    }

    for (const { id, name } of actions.exports) {
      swf.exports.set(asciiLower(name), id);
      swf.exportNames.set(id, name);
    }

    for (const { sprite, block } of actions.inits) {
      if (!swf.initialized.has(sprite)) {
        swf.initialized.add(sprite);
        this.queue.enqueue(INIT, new Queued(BLOCK, clip, swf, block));
      }
    }
  }

  /**
   * An event of `clip`'s: from SWF 5 its clip actions for it queued, an
   * initialize's among the initializations, and from SWF 6 the AS2
   * method it calls after them. One whose place's clip actions Flash
   * cannot read stops the SWF instead.
   */
  dispatch(clip: MovieClip, event: number, methods = true): void {
    const native = nativeOf(clip);
    // Its clip actions are the SWF's that placed it, whatever a load put in it since.
    if (native === null || (native.swf ?? this.swfOf(clip)).version < 5) {
      return;
    }

    if (native.corrupt & event) {
      this.halted = true;
      return;
    }

    const unload = event === ClipEvent.unload;
    for (const h of native.handlers ?? NO_HANDLERS) {
      if (h.events & event) {
        this.queue.enqueue(
          event === ClipEvent.initialize ? INITIALIZE : NORMAL,
          new Queued(BLOCK, clip, native.swf, h.block, 0, unload),
        );
      }
    }

    if (methods) {
      this.method(clip, event, unload);
    }
  }

  /**
   * The version that decides whether a clip's AS2 event methods run: the
   * SWF it shows (Ruffle's movie version), but where a load left an image,
   * the error state or nothing, which have none, the SWF that made it.
   */
  private methodVersion(clip: DisplayObject): number {
    const shown = this.swfOf(clip);
    const made = nativeOf(clip)?.swf ?? null;
    return shown.library === null && made !== null ? made.version : shown.version;
  }

  /** From SWF 6, the AS2 method of `event` on `clip`'s object, queued. */
  method(clip: DisplayObject, event: number, unload: boolean): void {
    const name = METHODS.get(event);
    if (name !== undefined && this.methodVersion(clip) >= 6) {
      this.queue.enqueue(NORMAL, new Queued(METHOD, clip, null, 0, 0, unload, name));
    }
  }

  startDrag(d: DisplayObject, lockCenter: boolean, bounds: number[] | null): void {
    this.pointer?.startDrag(d, lockCenter, bounds);
  }

  stopDrag(): void {
    this.pointer?.stopDrag();
  }

  /** Every key let go, with no event, as the player loses focus (input.ts). */
  releaseKeys(): void {
    this.input.releaseKeys();
  }

  /** Broadcast a pointer's event (input.ts): every clip's clip actions for it, then Mouse's listeners. */
  clipEvent(event: number): void {
    this.input.clipEvent(event);
  }

  /** A DoAction tag a clip's frame reached: its blocks wait for the queue. */
  private queueTag(clip: MovieClip, tag: number): void {
    this.queue.enqueue(NORMAL, new Queued(FRAME, clip, this.swfOf(clip), tag, clip.avm1Entry));
  }
}
