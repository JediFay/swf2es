// What a SWF asks to load, and when it comes: a Loader's SWF or image, from a URL
// the host fetches or from bytes, compiled and linked off the frame, in
// the order asked, and given its LoaderInfo's events in the frame after;
// a URLStream's or a Sound's bytes, and the host's other callbacks, held
// for the next frame; navigateToURL's and sendToURL's requests; and the
// LoaderInfo of each, the main SWF's too.
import { definesImports, fileAttributes, isAs3, readSwf, type Swf } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import { Avm1, getUrlNavigate } from "../avm1/avm1.js";
import type { StageHost } from "../avm1/globals/Stage.js";
import { Avm1Imports, type Gathered } from "../avm1/imports.js";
import { findActions } from "../avm1/precompiled.js";
import { BitmapStore } from "../bitmap/bitmap.js";
import { decodeImageFile, decodeImages, hasUndecoded, imageFormat } from "../bitmap/images.js";
import { type Container, MovieClip, rootOf, unloads } from "../display/display.js";
import { type BitmapPixels, type Library, readLibrary } from "../display/timeline.js";
import type { FetchProgress, FetchPurpose, FetchRequest, FetchResult } from "../hosts.js";
import { LoadedAvm1Input } from "../input/avm1.js";
import {
  type SoundHost,
  sharedMixerOf,
  stopTimelineSounds,
  streamFrames,
  warmAudioFor,
} from "../media/sounds.js";
import { type Pieces, piecesOf } from "../pieces.js";
import type { Scripting } from "../scripting.js";
import type { StageScaleMode } from "../stage.js";
import { dispatchEvent } from "./events.js";

const textEncoder = new TextEncoder();

type AsObject = avm2.AsObject;
type Value = avm2.Value;

/**
 * A load a Loader asked for. Its SWF's code is compiled and linked as
 * the bytes come, off the frame; what it then does on the display list
 * waits for a frame, as `ready`, or is the error it ended in.
 */
interface Load {
  loader: AsObject;
  /** The Loader's count of requests when this was asked: an older one was closed or replaced, and does nothing. */
  generation: number;
  /** The URL asked for, resolved; null for a load from bytes, which told its progress in the call. */
  url: string | null;
  bytes: Uint8Array;
  status: number;
  /** Whether a redirect led to its response, which its status event tells. */
  redirected: boolean;
  /** What the content's frame does: it returns what the frame's end does, INIT and COMPLETE. */
  ready: (() => () => void) | null;
  /** The IOErrorEvent text the load ended in, as Flash words one. */
  failed: string | null;
  /** Whether it failed after its bytes came, as content of no type Flash knows. */
  arrived: boolean;
  /** The application domain its code loads into, as the Loader's context chose it when asked. */
  domain: avm2.Domain;
  /** The LoaderContext's parameters, which take the place of the URL's query; null when it set none. */
  parameters: ReadonlyMap<string, string> | null;
  /** The SWF, where the call read it already (a load from bytes), or once read. */
  swf: Swf | null;
  /** Whether the host tells its response as it comes (FetchProgress), not whole at the end. */
  streamed: boolean;
  /** The bytes told so far, after OPEN; -1 before it, and for a load from bytes. */
  told: number;
  /** Whether all its bytes have come, and whether its LoaderInfo has been told what they are. */
  whole: boolean;
  known: boolean;
  /**
   * Whether its first bytes were looked at for an ActionScript 3 SWF, whose
   * domain's revival starts then (Code.reviveEarly), and those that came
   * before there were enough to.
   */
  looked: boolean;
  head: Uint8Array | null;
  /** Tells piecesOf the response has come or failed, for its last word. */
  end: ((whole: boolean) => void) | null;
  /** The instance name the call took, which a SWF's root gets as it is made (begin). */
  name: string;
}

/**
 * An AVM1 movie a loadBytes made, for the end of a frame: Flash makes its
 * AVM1Movie in the call and has it by the end of the frame, once its
 * images are decoded here; `failed` if they could not be.
 */
interface Avm1Load {
  load: Load;
  swf: Swf;
  library: Library;
  movie: AsObject;
  ready: boolean;
  failed: boolean;
  /** What it imports, gathered as its images decode, which its VM takes as it is made. */
  imports: Gathered[];
}

const NO_SOUND_HOSTS: SoundHost[] = [];

/**
 * An AVM1 movie its Loader let go of, until it goes (Loads.unloadedAvm1):
 * then kept "listening" without an unload handler, or "sending" with one,
 * its connections closed, until its sends are delivered.
 */
interface UnloadedAvm1 {
  vm: Avm1;
  state: "play" | "played" | "unload" | "listening" | "sending";
}

/**
 * The LocalConnection messages a frame delivers at most, the rest the
 * frames after, first in first out (Loads.deferLocal). Flash polls them in
 * real time: at 30 fps, adl delivers a median of about 25 a frame of a
 * chain a handler keeps sending to itself, 12 of one between the host and
 * a movie, and 10 where each message sends two; Flash Player 32's
 * projector about 4, 2 and 2.
 */
const LOCAL_DELIVERIES = 16;

export class Loads {
  /** Only loaded AVM1 movies enter this map; ordinary AS3 players create no AVM1 runtime. */
  private readonly avm1Movies = new Map<MovieClip, { vm: Avm1; first: Swf | null }>();
  /**
   * Movies unloaded and not yet let go of, which Flash Player 32 lets go
   * of at the frame's end, their LocalConnections' names and their sounds'
   * channels held until then. One unloaded before the frame's AVM1 has
   * played (in ENTER_FRAME, or a timer due at the frame) plays it
   * ("play"), its unload handlers never run; one unloaded after
   * ("unload"), or between frames (a mouse event, a timer shorter than a
   * frame), runs its clips' unload handlers as it goes, at the frame's end,
   * or as the next frame starts. One with an interval or a timeout to come,
   * which unloadAndStop clears first, does neither, wherever it is
   * unloaded. A movie with no unload handler anywhere in it whose
   * LocalConnections still listen or send is then kept for them
   * ("listening", Avm1.unloadFromLoader), as Flash keeps it, until neither
   * holds (keeps); one with a handler and sends still to deliver, until they
   * are ("sending", Avm1.closeForSends).
   */
  private readonly unloadedAvm1: UnloadedAvm1[] = [];
  /** Whether the frame's AVM1 has played, from then until the next frame starts. */
  private avm1Ticked = false;
  /** The stage the loaded movies' Stage reads and sets, once one is loaded. */
  private stage: StageHost | null = null;
  /** LocalConnection's deliveries, AS3's and the loaded AVM1 movies' (deferLocal). */
  private readonly localReady: (() => void)[] = [];

  /** Loads asked for and not yet completed, in order; each prepared after the one before it. */
  private readonly loads: Load[] = [];
  /** AVM1 movies from bytes, in the order asked, for the end of a frame. */
  private readonly avm1Loads: Avm1Load[] = [];
  private preparing: Promise<void> = Promise.resolve();
  /** Host requests are independent of Loader's ordered preparation chain. */
  private readonly pendingRequests = new Set<Promise<void>>();
  /** Completed host byte requests delivered at the next frame, with scripts on the player thread. */
  private readonly readyBytes: (() => void)[] = [];
  /** The Stage's LoaderInfo, made for the main SWF's when first asked for. */
  private stageInfo: { main: AsObject; info: AsObject } | null = null;
  /** A load from bytes was asked, and heldTime has not yet told of it ready. */
  private holding = false;
  /** How many loads from bytes there have been: each gets a URL of its own under the main SWF's. */
  private dynamic = 0;
  /** The main SWF's flashvars, as the host gave them. */
  private readonly flashvars: Readonly<Record<string, string>>;
  /** What the next frame does after EXIT_FRAME, before the loads' ends: the main SWF's load events. */
  readonly frameEnds: (() => void)[] = [];

  constructor(
    private readonly s: Scripting,
    options: { parameters?: Readonly<Record<string, string>> },
  ) {
    this.flashvars = options.parameters ?? {};
  }

  /** A frame starts: the movies unloaded since the last one ended go. */
  beginAvm1Frame(): void {
    this.avm1Ticked = false;
    this.releaseUnloadedAvm1();
  }

  tickAvm1(): void {
    this.avm1Ticked = true;
    if (this.avm1Movies.size === 0 && this.unloadedAvm1.length === 0) {
      return;
    }

    for (const [root, movie] of this.avm1Movies) {
      if (movie.first) {
        const swf = movie.first;
        movie.first = null;
        root.fresh = false;
        movie.vm.startScripts(swf);
      } else {
        movie.vm.tick(this.s.frameRate);
      }
    }

    for (const movie of this.unloadedAvm1) {
      if (movie.state === "play") {
        movie.state = "played";
        movie.vm.tick(this.s.frameRate);
      }
    }
  }

  /**
   * The frame over: the movies unloaded in it go, or, listening, are kept
   * stopped; those kept go once nothing keeps them.
   */
  releaseUnloadedAvm1(): void {
    if (this.unloadedAvm1.length === 0) {
      return;
    }

    const batch = this.unloadedAvm1.splice(0);
    let next = 0;
    try {
      while (next < batch.length && !this.s.destroyed) {
        this.releaseUnloaded(batch[next++]);
      }
    } finally {
      // What a throw, or a handler that had the host destroy the player, left: gone now.
      for (const movie of batch.slice(next)) {
        movie.vm.destroy(false);
      }
    }
  }

  /**
   * An unloaded movie at the frame's end. One with an unload handler (as it
   * is now, its last frame played) runs it and goes, though not before its
   * sends are delivered, as Flash delivers one its onUnload makes (adl, the
   * projector); one without is kept while it listens or sends.
   */
  private releaseUnloaded(movie: UnloadedAvm1): void {
    const vm = movie.vm;
    if (movie.state === "listening" || movie.state === "sending") {
      if (this.keeps(vm)) {
        this.unloadedAvm1.push(movie);
      } else {
        vm.destroy(false);
      }

      return;
    }

    const handled = vm.hasUnloadHandler();
    try {
      if (handled && movie.state === "unload") {
        vm.runUnloadHandlers();
      }
    } catch (error) {
      // As the movie's own errors go: AVM1 has no event for them.
      this.s.tellHost(error);
    }

    if (this.s.destroyed || !this.keeps(vm) || (handled && vm.localPending === 0)) {
      vm.destroy(false);
      return;
    }

    if (handled) {
      movie.state = "sending";
      vm.closeForSends();
    } else {
      movie.state = "listening";
      vm.unloadFromLoader();
    }

    this.unloadedAvm1.push(movie);
  }

  /** The stage resized in noScale: each loaded movie's Stage.onResize. */
  stageResized(): void {
    for (const movie of [...this.avm1Movies.values()]) {
      movie.vm.stageResized();
    }
  }

  /** The stage as a loaded movie's Stage has it: this player's, one for every movie. */
  private avm1Stage(): StageHost {
    if (this.stage === null) {
      const s = this.s;
      this.stage = {
        get stageWidth() {
          return s.stageWidth;
        },
        get stageHeight() {
          return s.stageHeight;
        },
        get scaleMode() {
          return s.stageScaleMode;
        },
        set scaleMode(mode: string) {
          s.setStageScaleMode(mode as StageScaleMode);
        },
        get align() {
          return s.stageAlign;
        },
        set align(align: string) {
          s.setStageAlign(align);
        },
        get showMenu() {
          return s.showDefaultContextMenu;
        },
        set showMenu(show: boolean) {
          s.showDefaultContextMenu = show;
        },
      };
    }

    return this.stage;
  }

  /** The loaded movies' sounds, which play under this player's mixer, those unloaded in the frame among them. */
  avm1SoundHosts(): SoundHost[] {
    if (this.avm1Movies.size === 0 && this.unloadedAvm1.length === 0) {
      return NO_SOUND_HOSTS;
    }

    return [...this.avm1Movies.values(), ...this.unloadedAvm1].map((movie) => movie.vm.sounds);
  }

  streamFrames(): number {
    if (this.avm1Movies.size === 0) {
      return 0;
    }

    let frames = 0;
    for (const movie of this.avm1Movies.values()) {
      frames = Math.max(frames, streamFrames(movie.vm.sounds));
    }

    return frames;
  }

  /** The AVM1 movies' SharedObjects written, as the page may be going. */
  saveAvm1SharedObjects(): void {
    for (const movie of [...this.avm1Movies.values(), ...this.unloadedAvm1]) {
      movie.vm.saveSharedObjects();
    }
  }

  /**
   * Whether an unloaded movie is kept: while it listens or has a send to
   * deliver, as Flash keeps it; never once its script stopped it for good.
   */
  private keeps(vm: Avm1): boolean {
    return !vm.stopped && (vm.localPending > 0 || this.s.localConnections.listening(vm));
  }

  /** The AVM1 movies stopped with the movie that loaded them (Scripting.halt). */
  haltAvm1(): void {
    for (const movie of [...this.avm1Movies.values(), ...this.unloadedAvm1]) {
      movie.vm.halted = true;
    }
  }

  destroyAvm1(): void {
    for (const movie of [...this.avm1Movies.values(), ...this.unloadedAvm1.splice(0)]) {
      movie.vm.destroy(false);
    }

    this.avm1Movies.clear();
    this.s.avm1Input = null;
  }

  /** Keep an asynchronous host task visible to settled(). */
  trackRequest(task: Promise<void>): void {
    this.pendingRequests.add(task);
    void task.then(
      () => this.pendingRequests.delete(task),
      () => this.pendingRequests.delete(task),
    );
  }

  /** Cross a host callback into the next player frame, where scripts may run. */
  deferHostEvent(deliver: () => void): void {
    this.readyBytes.push(deliver);
  }

  /**
   * A LocalConnection delivery, made where the frame's host events are:
   * in this frame's if it has not reached them yet, else the next's. What
   * a delivery sends is delivered in the same frame, as Flash delivers a
   * short chain of sends from AS3's handlers and an AVM1 movie's answer
   * before the next ENTER_FRAME (the `avm1-local-connection` case), up to
   * LOCAL_DELIVERIES a frame.
   */
  deferLocal(deliver: () => void): void {
    this.localReady.push(deliver);
  }

  /**
   * A LoaderInfo for `loader` (null for the main SWF's), empty until its
   * content is known: what its natives read is kept on it as $ fields.
   */
  loaderInfo(loader: AsObject | null): AsObject {
    const info = this.s.rt.constructNative(this.s.rt.classNamed("flash.display::LoaderInfo"));
    info.$loader = loader;
    info.$content = null;
    info.$bytes = null;
    info.$swf = null;
    info.$typed = false;
    info.$image = null;
    info.$url = null;
    info.$params = NO_PARAMETERS;
    info.$loaderURL = loader ? this.ownerUrl(loader) : this.s.url;
    info.$loaded = 0;
    info.$total = 0;
    return info;
  }

  /**
   * The Stage's LoaderInfo. Flash's is another object than the main SWF's
   * (Flash Player 32's projector: `stage.loaderInfo == loaderInfo` is
   * false), which tells the main SWF's URL, parameters, bytes and root, but
   * hears none of its events, nor its uncaught errors. It is never loaded
   * itself, so what comes of a SWF's header (its size, its version) is
   * Error #2099 for good, also from an object put on the stage itself. A
   * game reads the stage's size only once that has thrown.
   */
  stageLoaderInfo(main: AsObject): AsObject {
    const made = this.stageInfo;
    if (made !== null && made.main === main) {
      return made.info;
    }

    const info = this.s.rt.constructNative(this.s.rt.classNamed("flash.display::LoaderInfo"));
    for (const name of MIRRORED) {
      Object.defineProperty(info, name, { get: () => main[name], configurable: true });
    }

    info.$swf = null;
    info.$image = null;
    info.$typed = false;
    info.$domain = this.s.mainDomain;
    this.stageInfo = { main, info };
    return info;
  }

  /** The main SWF's loaderInfo.parameters: its URL's query, then the flashvars. */
  mainParameters(): ReadonlyMap<string, string> {
    const parameters = queryParameters(this.s.url);
    // A host in plain JavaScript may give other values: Flash's are strings.
    for (const [name, value] of Object.entries(this.flashvars)) {
      parameters.set(name, String(value));
    }

    return parameters;
  }

  /**
   * What a LoaderInfo knows once its SWF is: the bytes, the header's
   * version, frame rate and size. Its bytes are the SWF decompressed, as
   * Flash's, their total what came. The size is the frame's far corner, as
   * Flash has it for a frame that does not start at (0, 0): xMax by yMax,
   * not the stage's xMax - xMin by yMax - yMin.
   */
  describe(info: AsObject, bytes: Uint8Array, swf: Swf): void {
    info.$bytes = swf.bytes;
    info.$total = bytes.length;
    info.$swf = {
      version: swf.header.version,
      frameRate: swf.frameRate,
      width: Math.round(swf.frameSize.xMax / 20),
      height: Math.round(swf.frameSize.yMax / 20),
      as3: isAs3(swf),
    };
  }

  /**
   * The domain a load goes into: the LoaderContext's applicationDomain, or
   * by default a new child of the domain of the code that asked, as
   * Flash's `new ApplicationDomain(ApplicationDomain.currentDomain)`.
   */
  loadDomain(applicationDomain: Value): avm2.Domain {
    const chosen: avm2.Domain | undefined = applicationDomain?.$domain;
    return chosen ?? this.s.rt.childDomain(this.s.code.codeDomain());
  }

  /**
   * The URL of the SWF a Loader belongs to, which its content's loaderURL
   * reports and its relative URLs resolve against: Flash's is the SWF whose
   * code made the Loader, which the runtime does not track, so it is the
   * SWF the Loader is on the display list of when it loads, else the main.
   */
  private ownerUrl(loader: AsObject): string {
    return rootOf(loader.$display)?.loaderInfo?.$url ?? this.s.url;
  }

  /**
   * Whose a loadBytes' content is: the SWF whose code called it. Where the
   * caller cannot be told, as from a timer, only while every SWF ever
   * loaded had one origin is it that origin's, its Loader's SWF's on the
   * display list, else the main SWF's, which then shares it; with several,
   * no one's, an opaque URL that no check allows: never the main SWF's
   * for a Loader nothing places, which an unloaded child may have made.
   */
  private bytesOwner(loader: AsObject): string {
    // This, requestLoad and Loader's _loadBytes are the player's frames.
    const caller = this.s.code.callerUrl(3);
    if (caller !== null) {
      return caller;
    }

    if (new Set(this.s.code.everUrls().map(originOf)).size !== 1) {
      return UNKNOWN_OWNER;
    }

    return this.ownerUrl(loader);
  }

  /**
   * A Loader's loadBytes. Flash tells the whole of the progress at once, in
   * the call, the URL still null; the content comes in a later frame, under
   * a URL of the bytes' own.
   */
  requestLoad(
    loader: AsObject,
    bytes: Uint8Array,
    domain = this.loadDomain(null),
    parameters: ReadonlyMap<string, string> | null = null,
  ): void {
    const begun = this.begin(loader, parameters);
    if (!begun) {
      return;
    }

    const { info, generation, name } = begun;
    // The bytes' SWF is the calling SWF's, as Flash gave loadBytes content
    // the domain of the SWF that loaded it: its code is judged as that SWF's.
    info.$loaderURL = this.bytesOwner(loader);
    info.$dynamic = `${info.$loaderURL}/[[DYNAMIC]]/${++this.dynamic}`;
    info.$bytes = bytes;
    info.$total = bytes.length;
    // A listener of either event may close the Loader or load anew, which ends this load.
    this.progress(info, 0);
    if (loader.$generation !== generation) {
      return;
    }

    this.progress(info, bytes.length);
    if (loader.$generation !== generation) {
      return;
    }

    info.$domain = domain;
    let swf: Swf | null = null;
    try {
      swf = readSwf(bytes);
    } catch {
      // Not a SWF: refused when its turn comes, as Flash refuses it in a later frame.
    }

    if (swf && !isAs3(swf)) {
      const load = this.newLoad(loader, generation, null, domain, parameters, swf, name);
      load.bytes = bytes;
      this.requestAvm1(load, swf);
      return;
    }

    this.holding = true;
    this.enqueue(
      this.newLoad(loader, generation, null, domain, parameters, swf, name),
      Promise.resolve({ bytes, status: 0, headers: [] }),
    );
  }

  /**
   * An AVM1 SWF from bytes. Flash makes its AVM1Movie in the call, named
   * then, and has it in the Loader at the end of the frame, after
   * EXIT_FRAME, before the next frame begins: the last asked first, INIT
   * and COMPLETE with each, as adl traces it (the `avm1-movie` case). A
   * SWF with images has them decoded first, which may take frames; one
   * whose images the decoder refuses ends in IOError #2124 there instead.
   */
  private requestAvm1(load: Load, swf: Swf): void {
    const library = this.avm1Library(swf, load.domain);
    const pending: Avm1Load = {
      load,
      swf,
      library,
      movie: this.avm1Movie(library, load.name),
      ready: false,
      failed: false,
      imports: [],
    };
    this.avm1Loads.push(pending);
    const imports = definesImports(swf);
    const capture = this.s.captureSession.prepareActions(swf, library.actions);
    if (!hasUndecoded(library) && !imports && !capture) {
      pending.ready = true;
      return;
    }

    const gathered = imports
      ? this.avm1Imports(swf, this.loaderInfoOf(load.loader).$loaderURL ?? this.s.url).then(
          (found) => {
            pending.imports = found;
          },
        )
      : null;
    this.trackRequest(
      Promise.all([decodeImages(library, this.s.decodeImage), gathered, capture]).then(
        () => {
          pending.ready = true;
        },
        () => {
          pending.ready = true;
          pending.failed = true;
        },
      ),
    );
  }

  /**
   * What an AVM1 SWF a Loader loads imports, at `url`: gathered by a VM's
   * Avm1Imports of its own, as its clips are its VM's alone, the bytes
   * read once with AS3's imports. Their URLs resolve where that VM's loads do.
   */
  private avm1Imports(swf: Swf, url: string): Promise<Gathered[]> {
    if (!definesImports(swf)) {
      return Promise.resolve([]);
    }

    return new Avm1Imports(
      (at) => this.s.imports.read(at),
      this.s.base ?? url,
      this.s.decodeImage,
      this.s.captureSession,
      undefined,
      (bytes, list) => findActions(this.s.codegen, this.s.moduleCache, bytes, list),
    ).gather(swf, url);
  }

  /** An AVM1 SWF's library: its timelines play by themselves, with no AS3 objects but the root's. */
  private avm1Library(swf: Swf, domain: avm2.Domain): Library {
    const library = readLibrary(swf, this.s.deviceFonts);
    library.domain = domain;
    warmAudioFor(this.s.audio, library);
    return library;
  }

  /**
   * An AVM1 SWF's root, not yet on its first frame, as AS3 sees it: an
   * AVM1Movie, which is no InteractiveObject, so the pointer's hits on the
   * movie's artwork go to its Loader; its own VM picks its buttons (input/avm1.ts).
   */
  private avm1Movie(library: Library, name: string): AsObject {
    const root = new MovieClip(library.root, library);
    root.avm1Root = true;
    root.name = name;
    return this.s.constructAs(root, this.s.rt.classNamed("flash.display::AVM1Movie"));
  }

  /** The AVM1 movies from bytes ready by the end of this frame, the last asked first. */
  deliverAvm1Loads(): void {
    for (let i = this.avm1Loads.length - 1; i >= 0; i--) {
      const pending = this.avm1Loads[i];
      if (!pending.ready) {
        continue;
      }

      this.avm1Loads.splice(i, 1);
      try {
        this.deliverAvm1(pending);
      } catch (error) {
        this.s.reportUncaught(error);
      }
    }
  }

  /**
   * An AVM1 movie from bytes as the Loader's content, then its INIT and
   * COMPLETE. It keeps its first frame through the next frame's advance,
   * as adl shows it, then plays at the stage's frame rate.
   */
  private deliverAvm1(pending: Avm1Load): void {
    const { load, swf, library, movie } = pending;
    if (load.generation !== load.loader.$generation) {
      return;
    }

    if (pending.failed) {
      dispatchEvent(this.s, this.loaderInfoOf(load.loader), this.ioError(this.errorText(2124)));
      return;
    }

    const end = this.complete(load, swf, library, null, movie, pending.imports);
    (movie.$display as MovieClip).fresh = true;
    end();
  }

  /**
   * A load begins: the one before it is dropped, pending or complete, and
   * its LoaderInfo knows nothing again, as Flash's load() does at the call
   * (Ruffle's `loader_reuse` trace), but the parameters its context gave,
   * which Flash tells from the call on. The old content's REMOVED listeners
   * may load anew themselves, and that load is then the one that counts:
   * null tells the caller so. The call takes the next instance name, which
   * a SWF's root, AS3's or AVM1's, gets when the content comes, and which
   * an image, whose Bitmap is named as it is made, or a failed load leaves
   * unused, as Flash Player 32 counts them.
   */
  private begin(
    loader: AsObject,
    parameters: ReadonlyMap<string, string> | null,
  ): { info: AsObject; generation: number; name: string } | null {
    this.closeLoad(loader);
    const generation: number = loader.$generation;
    this.dropContent(loader);
    if (loader.$generation !== generation) {
      return null;
    }

    const info = this.loaderInfoOf(loader);
    info.$loaderURL = this.ownerUrl(loader);
    info.$params = parameters ?? NO_PARAMETERS;
    // Its bytes are an empty ByteArray from the load on, null only before any, as Flash's.
    info.$bytes = NO_BYTES;
    return { info, generation, name: `instance${++this.s.instances}` };
  }

  /** A Loader's close, and what a new load does first: a pending load does nothing when its turn comes, and its fetch is aborted. */
  closeLoad(loader: AsObject): void {
    loader.$generation = (loader.$generation ?? 0) + 1;
    loader.$abort?.abort();
    loader.$abort = null;
  }

  private progress(info: AsObject, loaded: number): void {
    info.$loaded = loaded;
    dispatchEvent(
      this.s,
      info,
      this.s.rt.construct(
        this.s.rt.classNamed("flash.events::ProgressEvent"),
        "progress",
        false,
        false,
        loaded,
        info.$total,
      ),
    );
  }

  /** A Loader's load of a URL: the host fetches it, resolved, and the load completes in a frame after the bytes arrive. */
  requestLoadUrl(
    loader: AsObject,
    request: AsObject | string,
    domain = this.loadDomain(null),
    parameters: ReadonlyMap<string, string> | null = null,
  ): void {
    const begun = this.begin(loader, parameters);
    if (!begun) {
      return;
    }

    const { info, generation, name } = begun;
    const outgoing = {
      ...this.fetchRequest(request, info.$loaderURL),
      purpose: "content" as const,
    };
    const abort = new AbortController();
    loader.$abort = abort;
    const fetch = this.s.fetch;
    const load = this.newLoad(loader, generation, outgoing.url, domain, parameters, null, name);
    const told = piecesOf(this.piecesFor(load));
    load.end = told.end;
    this.enqueue(load, fetch ? fetch(outgoing, abort.signal, told.progress) : Promise.reject());
  }

  /**
   * What a Loader's LoaderInfo hears as its URL's response comes, each in
   * the frame after: OPEN with PROGRESS of none as its head comes, then
   * PROGRESS at each piece of its body (piecesOf), as Flash told it at each
   * read from the network (adl and Flash Player 32's projector, a server
   * sending a piece every 2 to 300 ms: one PROGRESS a read of up to 8 KB,
   * whatever the frame rate). The total is the length the headers told, 0
   * where they told none, and what came with the last PROGRESS.
   */
  private piecesFor(load: Load): Pieces {
    return {
      open: (_head, total) => {
        load.streamed = true;
        this.readyBytes.push(() => this.opened(load, total));
      },
      data: (chunk, loaded, total, last) => {
        this.lookAt(load, chunk, last);
        this.readyBytes.push(() => this.arriving(load, loaded, total, last));
      },
    };
  }

  /** A load's response began: OPEN, knowing nothing, then PROGRESS of none of the total. */
  private opened(load: Load, total: number): void {
    if (load.generation !== load.loader.$generation) {
      return;
    }

    const info = this.loaderInfoOf(load.loader);
    load.told = 0;
    dispatchEvent(this.s, info, this.s.event("open"));
    if (load.generation !== load.loader.$generation) {
      return;
    }

    info.$total = total;
    this.progress(info, 0);
  }

  /** More of a load's bytes came, `loaded` of `total` in all: PROGRESS. */
  private arriving(load: Load, loaded: number, total: number, last: boolean): void {
    if (load.generation !== load.loader.$generation || load.told < 0) {
      return;
    }

    const info = this.loaderInfoOf(load.loader);
    // Its URL's query comes with the bytes, as Flash tells it from the
    // second PROGRESS on, unless the context gave parameters.
    if (load.told === 0 && !load.parameters && load.url !== null) {
      info.$params = queryParameters(load.url);
    }

    // The last PROGRESS tells the bytes there are, as Flash's (the corpus's loader_events), and
    // all that came of all: where the response had all come by the frame its last read is told,
    // as it most often has, that read's; else the word piecesOf adds once it has.
    let all = total;
    if (last || (load.whole && loaded === load.bytes.length)) {
      this.arrived(load);
      all = loaded;
    }

    if (last && load.told === loaded && info.$total === loaded) {
      return;
    }

    load.told = loaded;
    info.$total = all;
    this.progress(info, loaded);
  }

  /**
   * All of a load's bytes came: what its LoaderInfo knows of them from its
   * last PROGRESS on, before its content comes.
   */
  private arrived(load: Load): void {
    if (load.generation !== load.loader.$generation || load.told < 0 || load.known) {
      return;
    }

    load.known = true;
    const info = this.loaderInfoOf(load.loader);
    if (!load.parameters && load.url !== null) {
      info.$params = queryParameters(load.url);
    }

    if (imageFormat(load.bytes)) {
      info.$domain = load.domain;
      info.$bytes = load.bytes;
      return;
    }

    try {
      load.swf ??= readSwf(load.bytes);
    } catch {
      // Neither image nor SWF, whose bytes stay empty: refused once its turn comes (completeLoad).
      return;
    }

    info.$domain = load.domain;
    this.describe(info, load.bytes, load.swf);
  }

  /**
   * A URLStream's or a Sound's host request, delivered in a frame after the bytes arrive: a Sound's
   * is "content", a URLStream's "data". `progress`, where given, hears of the response as it
   * comes, each in a frame after, as Loader's LoaderInfo does (progressOf), where the host tells
   * it; then `deliver` has the whole, as from a host that does not.
   */
  requestBytes(
    request: AsObject | string,
    signal: AbortSignal,
    deliver: (result: FetchResult, url: string) => void,
    purpose: FetchPurpose = "data",
    progress?: BytesProgress,
  ): void {
    const outgoing: FetchRequest = {
      ...this.fetchRequest(request, this.s.url),
      purpose,
      // An AIR application's URLLoader and URLStream complete with an error response's body.
      ...(this.s.air && purpose === "data" ? { errorBody: true } : {}),
    };
    const fetch = this.s.fetch;
    // Attach both handlers at once; an early rejection must not be unhandled.
    const told = progress && this.bytesProgress(progress, outgoing.url);
    const fetched = (fetch ? fetch(outgoing, signal, told?.progress) : Promise.reject()).then(
      (result) => {
        told?.end(result.bytes !== null);
        return result;
      },
      () => {
        told?.end(false);
        return { bytes: null, status: 0, headers: [] };
      },
    );
    const asked = this.s.uncaughtErrors.asCaller(deliver);
    const completed = fetched.then((result) => {
      this.readyBytes.push(() => asked(result, outgoing.url));
    });
    this.trackRequest(completed);
  }

  /**
   * `progress` told in the frame after each word of the host, in pieces as
   * a Loader's (piecesOf), the SWF that asked as the caller.
   */
  private bytesProgress(
    progress: BytesProgress,
    url: string,
  ): { progress: FetchProgress; end(whole: boolean): void } {
    const open = this.s.uncaughtErrors.asCaller(progress.open);
    const data = this.s.uncaughtErrors.asCaller(progress.data);
    return piecesOf({
      open: (head, total) => this.readyBytes.push(() => open(head, total, url)),
      data: (chunk, loaded, total) => this.readyBytes.push(() => data(chunk, loaded, total)),
    });
  }

  /**
   * navigateToURL's page, resolved as a load's URL is; nothing where the
   * host opens none, or for an empty URL, which Ruffle's navigators ignore
   * rather than open the SWF's own directory. A browser navigates only by
   * GET or POST, so any other method goes as a GET, its data in the query,
   * as Flash's does from a browser.
   */
  navigateTo(request: AsObject, window: string | null): void {
    if (String(request.$url) === "") {
      return;
    }

    const post = String(request.$method ?? "GET").toUpperCase() === "POST";
    this.s.navigate?.(
      this.fetchRequest(request, this.s.url, { method: post ? "POST" : "GET" }),
      window,
    );
  }

  /** sendToURL's request, sent by the host's fetch and its response dropped, as Flash ignores it. */
  sendTo(request: AsObject): void {
    const fetch = this.s.fetch;
    if (!fetch || !this.s.sendToUrl) {
      return;
    }

    fetch(
      { ...this.fetchRequest(request, this.s.url), purpose: "send" },
      new AbortController().signal,
    ).catch(() => {});
  }

  /** Security.loadPolicyFile's URL, resolved as a load's is, for the host to judge requests by. */
  policyFile(url: string): void {
    this.s.loadPolicyFile?.(resolve(this.s.base ?? this.s.url, url));
  }

  /** Snapshot a URLRequest at load time, before scripts can change its data or headers. */
  fetchRequest(
    request: AsObject | string,
    base: string,
    options: { method?: string; requestHeaders?: boolean | "all" } = {},
  ): FetchRequest {
    if (typeof request === "string") {
      return { url: resolve(this.s.base ?? base, request), method: "GET", headers: [], body: null };
    }

    let url = String(request?.$url ?? "");
    const method = options.method ?? String(request?.$method ?? "GET");
    const get = method.toUpperCase() === "GET";
    const post = method.toUpperCase() === "POST";
    const data = request?.$data as Value;
    let body: Uint8Array | null = null;
    if (data !== null && data !== undefined) {
      if (typeof data === "object" && this.s.rt.traitsOf(data).name === "flash.utils::ByteArray") {
        if (!get) {
          const bytes = avm2.bytesOf(this.s.rt, data);
          body = bytes.buffer.slice(0, bytes.length);
        }
      } else {
        const text = this.s.rt.toString(data);
        if (get) {
          url = appendQuery(url, text);
        } else {
          body = textEncoder.encode(text);
        }
      }
    }

    const headers: [string, string][] = [];
    if ((post || options.requestHeaders === "all") && options.requestHeaders !== false) {
      for (const header of request?.$headers?.$a ?? []) {
        headers.push([
          this.s.rt.toString(this.s.rt.getProperty(header, this.s.rt.publicName("name"))),
          this.s.rt.toString(this.s.rt.getProperty(header, this.s.rt.publicName("value"))),
        ]);
      }
    }

    if (body && !headers.some(([name]) => name.toLowerCase() === "content-type")) {
      headers.push([
        "Content-Type",
        String(request?.$contentType ?? "application/x-www-form-urlencoded"),
      ]);
    }

    return { url: resolve(this.s.base ?? base, url), method, headers, body };
  }

  /** The text a failed stream reports, using Flash Player's message and the resolved URL. */
  streamError(url: string, local = false): string {
    const text = this.errorText(2032);
    return local
      ? text.replace(/\.$/, "")
      : `${text} URL: ${resolve(this.s.base ?? this.s.url, url)}`;
  }

  /**
   * Resolves once every load asked for so far has its code linked or has
   * failed, so that a host stepping frames by hand sees each complete in
   * the frame after its request, as Flash's loadBytes does.
   */
  settled(): Promise<void> {
    // A loaded AVM1 movie's own loads, as loadMovie and MovieClipLoader ask them, count too.
    const movies = [...this.avm1Movies.values()].map((movie) => movie.vm.settled());
    return Promise.all([this.preparing, ...this.pendingRequests, ...movies]).then(() => {});
  }

  /**
   * Whether the time since the host's last call was a load from bytes':
   * one was asked since, or was still compiling at that call. Flash has a
   * loadBytes' content in the frame after the call, ENTER_FRAME's,
   * whatever the SWF's size, its code verified as it runs (the
   * `loader-bytes-frames` case; in adl 0.5 MB of ABC and 8 MB of sounds
   * still came in that frame), and content may count on it, as with a
   * timer of a second, set at the call, that reads the Loader's child. True
   * once more after the load is ready, for the call in which it came.
   */
  heldTime(): boolean {
    if (!this.holding) {
      return false;
    }

    this.holding = this.holdsFrame();
    return true;
  }

  /**
   * Whether the next frame waits for the load due next, one from bytes
   * whose code still compiles. Not one behind a load of a URL whose bytes
   * have not come: that is not Flash's to time. A closed one still
   * compiling ahead of it is passed over, as it will never come.
   */
  holdsFrame(): boolean {
    const next = this.loads.find(
      (load) => !load.ready && !load.failed && load.generation === load.loader.$generation,
    );
    return next !== undefined && next.url === null;
  }

  private newLoad(
    loader: AsObject,
    generation: number,
    url: string | null,
    domain: avm2.Domain,
    parameters: ReadonlyMap<string, string> | null,
    swf: Swf | null,
    name: string,
  ): Load {
    return {
      name,
      loader,
      generation,
      url,
      domain,
      parameters,
      bytes: new Uint8Array(0),
      status: 0,
      redirected: false,
      ready: null,
      failed: null,
      arrived: false,
      swf,
      streamed: false,
      told: -1,
      whole: false,
      known: false,
      looked: false,
      head: null,
      end: null,
    };
  }

  private enqueue(load: Load, bytes: Promise<FetchResult>): void {
    const url = load.url;
    this.loads.push(load);
    // Settled at once, not when its turn in the chain comes: a rejection must find its handler.
    // What came is told as it comes, whatever the loads before it; a host that told nothing of
    // it as it came has it told as come at once.
    const fetched = bytes
      .then(
        (result) => result,
        (): FetchResult => ({ bytes: null, status: 0, headers: [] }),
      )
      .then((result) => {
        load.status = result.status;
        load.redirected = result.url !== undefined;
        if (result.bytes) {
          this.lookAt(load, result.bytes, true);
        }

        if (!result.bytes || url === null) {
          // What came of one that failed midway is told, as not all of it.
          load.end?.(false);
          return result;
        }

        load.bytes = result.bytes;
        // Where a redirect took it: the SWF is that URL's, for its LoaderInfo and its checks.
        if (result.url) {
          load.url = result.url;
        }

        const length = result.bytes.length;
        load.whole = true;
        if (load.streamed) {
          load.end?.(true);
        } else {
          this.readyBytes.push(() => this.opened(load, length));
          this.readyBytes.push(() => this.arriving(load, length, length, true));
        }

        // An empty body has no last piece to tell it.
        this.readyBytes.push(() => this.arrived(load));
        return result;
      });
    this.preparing = this.preparing.then(async () => {
      const result = await fetched;
      if (!result.bytes) {
        load.failed = `${this.errorText(2035)} URL: ${url}`;
        return;
      }

      load.bytes = result.bytes;
      try {
        load.ready = await this.prepare(load);
      } catch {
        // Unknown or undecodable content, or code that does not link: its
        // bytes came, as its progress tells first (completeLoad).
        const text = this.errorText(2124);
        load.failed = load.url === null ? text : `${text} URL: ${load.url}`;
        load.arrived = true;
      }
    });
  }

  /**
   * A load's first bytes, a kilobyte gathered from its chunks or all of
   * them if fewer: if they begin a SWF of ActionScript 3, a domain
   * evicted from the compiler that its code will link against starts
   * reviving now, which can take a second or two, rather than when the
   * load links, behind the loads before it (Code.reviveEarly).
   */
  private lookAt(load: Load, bytes: Uint8Array, last: boolean): void {
    if (load.looked || (!bytes.length && !last)) {
      return;
    }

    let head = bytes;
    if (load.head) {
      head = new Uint8Array(Math.min(load.head.length + bytes.length, LOOK_Bytes));
      head.set(load.head);
      head.set(bytes.subarray(0, head.length - load.head.length), load.head.length);
    }

    const signature = head[0];
    const swf =
      (signature === 0x46 || signature === 0x43 || signature === 0x5a) &&
      (head.length < 2 || head[1] === 0x57) &&
      (head.length < 3 || head[2] === 0x53) &&
      (head.length < 4 || head[3] >= 9);
    if (swf && head.length < LOOK_Bytes && !last) {
      // A chunk is copied, as the host may reuse its buffer.
      load.head = head === bytes ? bytes.slice() : head;
      return;
    }

    load.looked = true;
    load.head = null;
    // A SWF with no ActionScript 3, as one of only art, never needs the compiler's domain.
    if (swf && head.length >= 8 && (fileAttributes(head) & 0x08) !== 0) {
      this.s.code.reviveEarly(load.domain);
    }
  }

  /** "Error #id: message", as Flash's IOErrorEvent texts begin, debugger or not. */
  private errorText(id: number): string {
    return `Error #${id}: ${avm2.errorMessages[id]}`;
  }

  /** Decode an image or link a SWF off the frame; return what the frame does with it. */
  private async prepare(load: Load): Promise<() => () => void> {
    const format = imageFormat(load.bytes);
    if (format) {
      const pixels = await decodeImageFile(load.bytes, format, this.s.decodeImage);
      if (!pixels) {
        throw new Error("Image decode failed");
      }

      return () => this.completeImage(load, pixels, `image/${format}`);
    }

    load.swf ??= readSwf(load.bytes);
    const swf = load.swf;
    if (!isAs3(swf)) {
      // An AVM1 SWF from a URL: its content comes as an AS3 SWF's does.
      const library = this.avm1Library(swf, load.domain);
      const [, imports] = await Promise.all([
        decodeImages(library, this.s.decodeImage),
        this.avm1Imports(swf, load.url ?? this.ownerUrl(load.loader)),
        this.s.captureSession.prepareActions(swf, library.actions),
        // Its module, if the swf2es command compiled it, for its VM as its scripts start.
        findActions(this.s.codegen, this.s.moduleCache, swf.bytes, library.actions ?? null),
      ]);
      return () => this.complete(load, swf, library, null, null, imports);
    }

    const library = readLibrary(swf, this.s.deviceFonts);
    library.domain = load.domain;
    // Its sounds' device opens as it arrives, before the frame that shows it.
    warmAudioFor(this.s.audio, library);
    // Its images first: once its code is linked, a script in the domain can
    // make its symbols, whose bitmaps take the pixels there are then.
    await decodeImages(library, this.s.decodeImage);
    // One from bytes is the SWF's that loaded it (bytesOwner), as far as its own URL goes.
    const url = load.url ?? this.loaderInfoOf(load.loader).$loaderURL ?? this.ownerUrl(load.loader);
    await this.s.imports.resolve(swf, library, load.domain, url);
    const run = await this.s.code.link(swf, load.domain, url, library);
    // Bound as soon as linked, as its classes are found in the domain from
    // here: one made before the load completes, as another SWF loaded into
    // the domain completes, is its symbol's. Not a load closed or replaced
    // meanwhile, which never completes.
    if (load.generation === load.loader.$generation) {
      this.s.bind(swf, library);
    }

    return () => this.complete(load, swf, library, run);
  }

  /** A nested AVM1 movie can outlive the Loader subtree that unloadAndStop stops. */
  stopAvm1Capture(root: MovieClip): void {
    this.avm1Movies.get(root)?.vm.capture.destroy();
  }

  /** A Loader's unload: a pending load dropped, its content out of the display list, its LoaderInfo empty, the Loader kept; stopped for good if `stop`, as unloadAndStop has it, else playing on as an orphan. */
  unload(loader: AsObject, stop = false): void {
    this.closeLoad(loader);
    const content: AsObject | null = loader.$content ?? null;
    // unloadAndStop stops an AVM1 movie's sounds and timers at once, before the frame it may still play.
    if (stop && content) {
      const movie = this.avm1Movies.get(content.$display);
      if (movie) {
        stopTimelineSounds(movie.vm.sounds);
        movie.vm.realm.timers.clear();
      }
    }

    this.dropContent(loader);
    this.s.rt.forgetCaches();
    if (stop && content) {
      this.s.lifecycle.stopAll(content.$display);
    }
  }

  /**
   * The content let go of, as unload() and a new load do: the Loader's and
   * the LoaderInfo's first, so an unload a listener asks for finds none,
   * then UNLOAD on the LoaderInfo with the child still attached, as Flash's
   * trace has it (the `loads-init` case), then the child out.
   */
  private dropContent(loader: AsObject): void {
    const content: AsObject | null = loader.$content ?? null;
    loader.$content = null;
    const info: AsObject | undefined = loader.$loaderInfo;
    if (info) {
      info.$content = null;
      info.$bytes = null;
      info.$swf = null;
      info.$typed = false;
      info.$image = null;
      info.$domain = undefined;
      info.$url = null;
      info.$params = NO_PARAMETERS;
      info.$loaded = 0;
      info.$total = 0;
    }

    if (content) {
      const movie = this.avm1Movies.get(content.$display);
      if (movie) {
        this.avm1Movies.delete(content.$display);
        // A final script turn may still run, even if the player never advances again.
        movie.vm.capture.destroy();
        // One with an interval or a timeout to come plays no more frames.
        const timers = movie.vm.realm.timers;
        this.unloadedAvm1.push({
          vm: movie.vm,
          state:
            movie.first !== null || timers.size > 0
              ? "played"
              : this.avm1Ticked
                ? "unload"
                : "play",
        });
        timers.clear();
        this.s.avm1Input?.unloading(content.$display as MovieClip);
        if (this.s.avm1Input?.remove(content.$display)) {
          this.s.avm1Input = null;
        }
      }

      unloads.count++;
    }

    if (content && info) {
      dispatchEvent(this.s, info, this.s.event("unload"));
    }

    const display: Container = loader.$display;
    if (content?.$display?.parent === display) {
      this.s.lifecycle.removing(content.$display);
      display.removeChild(content.$display);
    }
  }

  /**
   * The main SWF, all of it loaded: INIT, final PROGRESS, then COMPLETE, after its first
   * frame's scripts and EXIT_FRAME. Preloaders may subscribe in that frame's script and
   * advance only from final progress, as AIR does for a streamed URL. Where its
   * document class's constructor threw (`constructed` false), Flash sends
   * COMPLETE alone (measured in adl).
   */
  mainLoaded(info: AsObject, constructed = true): void {
    this.frameEnds.push(() => {
      if (constructed) {
        dispatchEvent(this.s, info, this.s.event("init"));
        this.progress(info, info.$total);
      }

      dispatchEvent(this.s, info, this.s.event("complete"));
    });
  }

  /**
   * Give the loads whose code is linked their content, oldest first, and
   * stop at one still linking: they complete in the order asked. What
   * each does at the frame's end is returned. Each delivery and each load
   * is on its own: one whose code throws, as a loaded SWF's document
   * class's constructor, is reported, and those after it still come; none
   * does after one that halts the movie.
   */
  completeLoads(): (() => void)[] {
    const ends: (() => void)[] = [];
    if (this.readyBytes.length !== 0) {
      for (const deliver of this.readyBytes.splice(0)) {
        if (this.s.halted) {
          return ends;
        }

        try {
          deliver();
        } catch (error) {
          this.s.reportUncaught(error);
        }
      }
    }

    for (let n = 0; n < LOCAL_DELIVERIES && this.localReady.length !== 0 && !this.s.halted; n++) {
      const deliver = this.localReady.shift() as () => void;
      try {
        deliver();
      } catch (error) {
        this.s.reportUncaught(error);
      }
    }

    while (!this.s.halted && this.loads.length && (this.loads[0].ready || this.loads[0].failed)) {
      const load = this.loads.shift() as Load;
      try {
        this.completeLoad(load, ends);
      } catch (error) {
        this.s.reportUncaught(error);
      }
    }

    return ends;
  }

  private completeLoad(load: Load, ends: (() => void)[]): void {
    if (load.generation !== load.loader.$generation) {
      return;
    }

    if (load.ready) {
      ends.push(load.ready());
      return;
    }

    // Bytes that came and are no content were told as any are, OPEN and
    // PROGRESS, as they came; its bytes stay empty.
    const info = this.loaderInfoOf(load.loader);
    if (load.arrived) {
      info.$bytes = NO_BYTES;
      info.$swf = null;
      info.$domain = undefined;
    }

    if (load.url !== null) {
      dispatchEvent(this.s, info, this.s.httpStatus(load.status, load.redirected));
      if (load.generation !== load.loader.$generation) {
        return;
      }
    }

    dispatchEvent(this.s, info, this.ioError(load.failed ?? ""));
  }

  /** An IOErrorEvent of `text`, as a failed load ends. */
  private ioError(text: string): AsObject {
    return this.s.rt.construct(
      this.s.rt.classNamed("flash.events::IOErrorEvent"),
      "ioError",
      false,
      false,
      text,
    );
  }

  private loaderInfoOf(loader: AsObject): AsObject {
    loader.$generation ??= 0;
    loader.$loaderInfo ??= this.loaderInfo(loader);
    return loader.$loaderInfo;
  }

  /**
   * A load's content, in the frame after its bytes came, after ENTER_FRAME
   * and before FRAME_CONSTRUCTED, as Flash: the SWF's code run; its
   * document class constructed, with parent and stage null; ADDED to it
   * while it still has no parent, as Flash does; then the LoaderInfo's
   * content, and the Loader's child, with ADDED again and ADDED_TO_STAGE
   * if the loader is on the stage. Its first frame's script runs with
   * the frame's, and INIT and COMPLETE follow EXIT_FRAME.
   */
  private complete(
    load: Load,
    swf: Swf,
    library: Library,
    run: (() => void) | null,
    made: AsObject | null = null,
    imports: Gathered[] = [],
  ): () => void {
    const info = this.startContent(load, swf);

    const live = () => load.generation === load.loader.$generation;
    let object: AsObject;
    let root: MovieClip;
    let avm1: Avm1 | null = null;
    if (run) {
      // Known before its code runs: an error of its own is its LoaderInfo's to tell.
      this.s.uncaughtErrors.owns(library, info);
      run();
      this.s.symbols.addFontLibrary(library);
      root = new MovieClip(library.root, library);
      root.name = load.name;
      root.loaderInfo = info;
      root.placeFirstFrame();
      const cls = this.s.rootClass(library, load.domain);
      if (cls === null) {
        return () => {};
      }

      object = this.s.constructAs(root, cls);
      dispatchEvent(this.s, object, this.s.event("added", true));
      // The SWF's own code has run by now, its document class's constructor
      // among it, which reaches the Loader through loaderInfo.loader.
      if (!live()) {
        return () => {};
      }
    } else {
      // Its scripts run in AVM1, sharing only the message broker and host services with AS3.
      object = made ?? this.avm1Movie(library, load.name);
      root = object.$display;
      root.loaderInfo = info;
      const s = this.s;
      const vm = new Avm1(s.codegen, {
        print: s.rt.print,
        // AVM1 has no event for it: the host's alone.
        onUncaught: (error) => s.tellHost(error),
        // One from bytes has the URL of the SWF that loaded it, not its LoaderInfo's
        // [[DYNAMIC]] one: its _url, and its SharedObjects' path (Flash Player 32).
        url: load.url ?? info.$loaderURL ?? s.url,
        base: s.base ?? undefined,
        fetch: s.fetch ?? undefined,
        socket: s.socket ?? undefined,
        audio: s.audio,
        deviceFonts: s.deviceFonts,
        mixer: sharedMixerOf(s),
        captureSession: s.captureSession,
        quality: s,
        drawing: s,
        storage: s.storage,
        fileHost: s.fileHost,
        decodeImage: s.decodeImage,
        externalInterface: s.externalInterface ?? undefined,
        moduleCache: s.moduleCache,
        // The page's base, as its loads take it, else its own URL.
        navigate: getUrlNavigate(s.navigate, s.base ?? load.url ?? s.url),
        fsCommand: s.fsCommand ?? undefined,
        sendToUrl: s.sendToUrl,
        localConnections: s.localConnections,
        deferLocal: (deliver) => this.deferLocal(deliver),
        realTime: s.timers.realTime,
        platform: s.platform,
        screenCapabilities: s.screenCapabilities,
        debugger: s.rt.debugger,
        // As Security.sandboxType asks of a loaded SWF: one from the network is remote.
        sandboxType: loadedSandbox(s, load.url),
      });
      vm.attach(swf, library, root, load.bytes.length, s.frameRate, this.avm1Stage(), false);
      vm.installImports(library, imports, root);
      this.avm1Movies.set(root, { vm, first: load.url === null ? swf : null });
      s.avm1Input ??= new LoadedAvm1Input(s);
      s.avm1Input.add(root, vm);
      avm1 = vm;
      root.enterFirstFrame();
    }

    const end = this.attachContent(load, object);
    if (avm1 && load.url !== null) {
      avm1.startScripts(swf);
    }

    return end;
  }

  /**
   * The LoaderInfo as its content comes. A load from bytes told its
   * progress in the call, one of a URL as the bytes came (progressOf), and
   * what they are once all had come (arrived).
   */
  private startContent(load: Load, swf: Swf | null): AsObject {
    const info = this.loaderInfoOf(load.loader);
    load.loader.$abort = null;
    if (load.url === null && swf) {
      this.describe(info, load.bytes, swf);
    }

    return info;
  }

  private completeImage(load: Load, pixels: BitmapPixels, contentType: string): () => void {
    const info = this.startContent(load, null);

    info.$image = { width: pixels.width, height: pixels.height, contentType };
    const rt = this.s.rt;
    const data = rt.construct(rt.classNamed("flash.display::BitmapData"), 1, 1);
    data.$store = BitmapStore.of(pixels);
    const object = rt.construct(rt.classNamed("flash.display::Bitmap"), data);
    object.$display.loaderInfo = info;
    return this.attachContent(load, object);
  }

  private attachContent(load: Load, object: AsObject): () => void {
    const info = this.loaderInfoOf(load.loader);
    const root = object.$display;
    const live = () => load.generation === load.loader.$generation;
    info.$url = load.url ?? info.$dynamic ?? info.$loaderURL;
    info.$typed = true;
    info.$content = object;
    load.loader.$content = object;
    const display: Container = load.loader.$display;
    display.addChildAt(root, display.children.length);
    this.s.lifecycle.added(root);

    return () => {
      if (!live()) {
        return;
      }

      dispatchEvent(this.s, info, this.s.event("init"));
      if (!live()) {
        return;
      }

      if (load.url !== null) {
        dispatchEvent(this.s, info, this.s.httpStatus(load.status, load.redirected));
      }

      // An INIT or status listener that unloads has no COMPLETE, as Flash.
      if (live()) {
        dispatchEvent(this.s, info, this.s.event("complete"));
      }
    };
  }
}

/**
 * What a URLStream or a Sound hears as its response comes (requestBytes):
 * its head, with the length its headers told, 0 for none; then each piece
 * of its body, with the bytes that have come in all.
 */
export interface BytesProgress {
  open(head: Omit<FetchResult, "bytes">, total: number, url: string): void;
  data(chunk: Uint8Array, loaded: number, total: number): void;
}

const NO_PARAMETERS: ReadonlyMap<string, string> = new Map();

/** What the Stage's LoaderInfo reads from the main SWF's (stageLoaderInfo). */
const MIRRORED = [
  "$loader",
  "$content",
  "$bytes",
  "$url",
  "$params",
  "$loaderURL",
  "$loaded",
  "$total",
];
const NO_BYTES = new Uint8Array(0);

/**
 * The names and values of a URL's query, as Flash reads them into
 * loaderInfo.parameters: decoded, `+` as a space, a name without `=` an
 * empty value, an empty name left out, and the last of a name kept.
 */
/**
 * The sandbox Security.sandboxType reports for a SWF from `url`: one
 * loaded from the network is remote, wherever the SWF that loaded it is;
 * the main SWF, and any other, is in the host's. It reports, and gates
 * nothing: a check that must fail closed asks Code.securityUrls.
 */
export function loadedSandbox(s: Scripting, url: string | null): string {
  return url !== null && url !== s.url && /^https?:/i.test(url) ? "remote" : s.sandboxType;
}

function queryParameters(url: string): Map<string, string> {
  const parameters = new Map<string, string>();
  const path = url.split("#", 1)[0];
  const at = path.indexOf("?");
  if (at < 0) {
    return parameters;
  }

  for (const [name, value] of new URLSearchParams(path.slice(at + 1))) {
    if (name !== "") {
      parameters.set(name, value);
    }
  }

  return parameters;
}

function appendQuery(url: string, query: string): string {
  if (!query) {
    return url;
  }

  const at = url.indexOf("#");
  const path = at < 0 ? url : url.slice(0, at);
  const fragment = at < 0 ? "" : url.slice(at);
  const separator = path.includes("?") ? (/[?&]$/.test(path) ? "" : "&") : "?";
  return path + separator + query + fragment;
}

/** What loadBytes content of no one SWF is: an opaque origin, which no same-domain check passes. */
const UNKNOWN_OWNER = "about:blank";

/** A URL's origin, or the URL where it has none to read. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/**
 * `url` against `base`, as Flash resolves a load's URL, AVM1's too, as a
 * browser resolves a relative reference but leaving its characters as they
 * are: one with a scheme is itself; `//host/...` takes the base's scheme;
 * `/...` its origin; `?query` its path and `#fragment` all but its
 * fragment; any other replaces the last segment of the base's path, its
 * query and fragment left out (a page's `play.php?file=/games/a.swf` or
 * `#/game/5` is no directory); and `.` and `..` segments go.
 */
export function resolve(base: string, url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return url;
  }

  const whole = base.replace(/#.*$/s, "");
  if (url.startsWith("#")) {
    return whole + url;
  }

  const path = whole.replace(/\?.*$/s, "");
  if (url.startsWith("?")) {
    return path + url;
  }

  if (url.startsWith("//")) {
    return (path.match(/^[a-z][a-z0-9+.-]*:/i)?.[0] ?? "") + url;
  }

  const origin = path.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i)?.[0] ?? "";
  const slash = path.lastIndexOf("/");
  // A base that is an origin alone, http://host, has the root as its directory.
  const directory = origin && slash < origin.length ? "/" : path.slice(origin.length, slash + 1);
  return origin + withoutDots(url.startsWith("/") ? url : directory + url);
}

/** `path`'s `.` and `..` segments taken out, as a URL's are; its query and fragment as they are. */
function withoutDots(path: string): string {
  const at = path.search(/[?#]/);
  const head = at < 0 ? path : path.slice(0, at);
  if (!/(^|\/)\.\.?(\/|$)/.test(head)) {
    return path;
  }

  const kept: string[] = [];
  const segments = head.split("/");
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const last = i === segments.length - 1;
    if (segment === "." || segment === "..") {
      // The first segment, "" before a leading slash or a scheme, stays.
      if (segment === ".." && kept.length > 1) {
        kept.pop();
      }

      if (last) {
        kept.push("");
      }

      continue;
    }

    kept.push(segment);
  }

  return kept.join("/") + (at < 0 ? "" : path.slice(at));
}

/**
 * The bytes of a load looked at for FileAttributes, the first tag: past the
 * header and its tag header even compressed, as a kilobyte inflates to far
 * more than the 64 bytes those take at most.
 */
const LOOK_Bytes = 1024;
