// A SWF loaded and played: its root clip on its first frame, and each tick
// a frame on, in the order Flash runs one: the clips that were on the
// display list advance their timelines (a clip made in this frame does not
// advance until the next); with scripts, the frame's events and scripts
// follow, or an AVM1 SWF's actions; then the frame is drawn.
import { backgroundColor, definesImports, readSwf, type Swf } from "@swf2es/format";
import type { Avm1 } from "./avm1/avm1.js";
import { Avm1Keyboard } from "./avm1/keyboard.js";
import { Avm1Pointer } from "./avm1/pointer.js";
import { decodeImage, decodeImages } from "./bitmap/images.js";
import { drawKernelFrame, drawKernelLetGo, drawKernelUsed } from "./bitmap/kernel.js";
import { AdvanceWalk, walkChecks } from "./display/advance.js";
import { Container, type DisplayObject, MovieClip, unloads } from "./display/display.js";
import { setStageSize } from "./display/perspective.js";
import { framePassed } from "./display/shapeobject.js";
import { settleFits } from "./display/textobjects.js";
import { type Library, readLibrary } from "./display/timeline.js";
import { customContextMenu, type MenuItem } from "./input/context-menu.js";
import { type FocusHighlight, Highlights } from "./input/focus-highlight.js";
import { highlighted, type Keyboard, KeyboardInput } from "./input/keyboard.js";
import { type Pointer, PointerInput, type PointerState } from "./input/pointer.js";
import { TouchInput } from "./input/touch.js";
import type { AudioHost } from "./media/audio.js";
import { soundHostOf, streamFrames, warmAudioFor } from "./media/sounds.js";
import type { Scripting } from "./scripting.js";
import type { DeviceFontProvider } from "./text/device-fonts.js";

/** Ordinary frames one advance() may run at most, however fast the SWF and slow the display. */
const MAX_FRAMES_PER_CALL = 5;
/** A stream may catch up further when its scripts are cheap; input still gets a bounded turn. */
const MAX_STREAM_FRAMES = 60;
const MIN_STREAM_BUDGET_MS = 8;
const MAX_STREAM_BUDGET_MS = 50;
/** The host's recent calls to advance() whose lower median is its typical interval. */
const INTERVALS = 9;
/** Calls seen before the typical interval is trusted; until then, a frame per call at most. */
const MIN_INTERVALS = 3;
/**
 * The longest typical interval taken for a display's, in ms: none
 * refreshes slower than about 30 Hz. Longer, the host is lagging, its
 * calls stretched by the frames themselves, and more frames a call would
 * feed the lag; it gets one a call and the content slows down, as Flash's.
 */
const DISPLAY_INTERVAL = 36;
/**
 * The longest a frame waits for a load from bytes, in ms of the host's
 * time (Scripting.holdsFrame): a load that never ends does not stop the
 * player for good.
 */
const HOLD_LIMIT = 10_000;

export class Player {
  readonly swf: Swf;
  readonly root: MovieClip;
  /**
   * The stage, which holds the root and what scripts put beside it, as a
   * loader does the SWF it loads: what a host draws. With scripts,
   * flash.display.Stage's other face.
   */
  readonly stage = new Container();
  readonly library: Library;
  readonly width: number;
  readonly height: number;
  /**
   * Where the SWF's frame starts, in pixels: (0, 0) as a rule, but Flash
   * honours a header whose rectangle starts elsewhere. The stage's
   * coordinates stay the SWF's, the root at (0, 0), and the player shows
   * the frame's rectangle: a host draws the stage from this point (a view's
   * setViewport) and takes the pointer by it.
   */
  readonly originX: number;
  readonly originY: number;
  frameRate: number;
  private readonly swfBackground: number;
  /** The stage's colour, 0xRRGGBB: the SWF's SetBackgroundColor until a script sets Stage.color; a host that reads it each frame follows that. */
  get background(): number {
    return this.scripting?.stageColor ?? this.swfBackground;
  }

  /**
   * The stage's quality, "LOW" to "BEST": the host's at the start, then what
   * a script sets, Stage.quality or AVM1's _quality; a host that reads it
   * each frame draws by it.
   */
  get quality(): string {
    return this.scripting?.quality ?? this.avm1?.quality ?? "HIGH";
  }

  set quality(quality: string) {
    if (this.scripting) {
      this.scripting.quality = quality;
    }

    if (this.avm1) {
      this.avm1.quality = quality;
    }
  }

  /** The host's build, a short commit or a version, which the context menu's About item names. */
  build: string | null = null;
  /**
   * The host's own context menu items, asked for each time the menu opens:
   * after the SWF's and Flash's, just above About.
   */
  hostMenu: (() => MenuItem[]) | null = null;

  private defaultContextMenu = true;

  get showDefaultContextMenu(): boolean {
    return this.scripting?.showDefaultContextMenu ?? this.defaultContextMenu;
  }

  set showDefaultContextMenu(value: boolean) {
    this.defaultContextMenu = value;
    if (this.scripting) {
      this.scripting.showDefaultContextMenu = value;
    }
  }

  /** Renderer-independent mouse routing, once scripts have been loaded. */
  readonly pointer: Pointer | null;
  private readonly avm1Pointer: Avm1Pointer | null;
  /** The keyboard's, likewise: keys to the focused object, and typing into a focused field. */
  readonly keyboard: Keyboard | null;
  /** Touches, likewise: TouchEvents, and the mouse the primary touch moves. */
  readonly touch: TouchInput | null;

  /**
   * Without scripts the player is ready at once, but for the images of
   * its bitmap fills, which `start` decodes; with them, `start` loads the
   * SWF's code and constructs the root, which is asynchronous. An AVM1
   * SWF's actions run with `avm1`, which `start` compiles them for; an
   * ActionScript 3 SWF's never do.
   */
  constructor(
    readonly bytes: Uint8Array,
    readonly scripting: Scripting | null = null,
    readonly avm1: Avm1 | null = null,
    /** For a player without scripts. With scripts the VM supplies the fonts. */
    deviceFonts?: DeviceFontProvider,
  ) {
    this.swf = readSwf(bytes);
    this.library = readLibrary(
      this.swf,
      scripting ? scripting.deviceFonts : avm1 ? avm1.deviceFonts : deviceFonts,
    );
    // The audio device opens while the page waits for the movie, not at its first sound.
    warmAudioFor(scripting?.audio ?? avm1?.audio ?? null, this.library);
    this.width = Math.round((this.swf.frameSize.xMax - this.swf.frameSize.xMin) / 20);
    this.height = Math.round((this.swf.frameSize.yMax - this.swf.frameSize.yMin) / 20);
    this.originX = this.swf.frameSize.xMin / 20;
    this.originY = this.swf.frameSize.yMin / 20;
    setStageSize(this.stage, this.width, this.height);
    this.frameRate = this.swf.frameRate || 24;
    this.swfBackground = backgroundColor(this.swf);
    drawKernelUsed();
    const keyboard = scripting ? new KeyboardInput(this.stage, scripting) : null;
    // An AVM1 SWF's keys go to Key, its buttons and its clips.
    this.keyboard = keyboard ?? (avm1 && !scripting ? new Avm1Keyboard(avm1) : null);
    const pointer = scripting ? new PointerInput(this.stage, scripting, keyboard) : null;
    // An AVM1 SWF's buttons and clips take the pointer by AVM1's rules.
    this.avm1Pointer = avm1 && !scripting ? new Avm1Pointer(this.stage, avm1) : null;
    this.pointer = pointer ?? this.avm1Pointer;
    this.touch = pointer && scripting ? new TouchInput(this.stage, scripting, pointer) : null;
    if (scripting) {
      // Until a host says what it shows, the frame's rectangle.
      scripting.stageViewportX = this.originX;
      scripting.stageViewportY = this.originY;
      scripting.pointer = pointer;
      scripting.touch = this.touch;
    }
    this.root = new MovieClip(this.library.root, this.library);
    this.stage.addChildAt(this.root, 0);
    // An AVM1 SWF's clips play through its AVM1, from the first frame on.
    avm1?.attach(this.swf, this.library, this.root, bytes.length);
    // One that imports enters it once its imports are in (start), as its first frame may place them.
    if (!scripting && !(avm1 && definesImports(this.swf))) {
      this.root.enterFirstFrame();
    }
  }

  /**
   * With scripts: load the SWF's code, make the stage's and the root's
   * AS3 objects (the root's of the document class, SymbolClass's id 0, or
   * MovieClip), which enters the first frame, and run its scripts, as
   * Flash has done when it dispatches INIT.
   */
  async start(): Promise<void> {
    const s = this.scripting;
    if (!s) {
      // Its bitmap fills' images, which a SWF with scripts decodes as it links.
      await decodeImages(this.library, decodeImage);
      if (this.avm1 && definesImports(this.swf)) {
        await this.avm1.importAssets(this.swf, this.library, this.avm1.url, this.root);
        this.root.enterFirstFrame();
      }

      // Its first frame's actions, once its code is loaded.
      if (this.avm1) {
        await this.avm1.load(this.swf);
      }

      return;
    }

    await s.code.loadSwf(this.swf, this.library);
    s.stage = this.stage;
    s.root = this.root;
    s.stageWidth = this.width;
    s.stageHeight = this.height;
    s.onStageLayout?.();
    s.stageColor = this.swfBackground;
    s.frameRate = this.frameRate;
    s.constructAs(this.stage, s.rt.classNamed("flash.display::Stage"));
    // The first frame has its time too: the clock is a frame's duration on as it runs, as in Flash.
    s.timers.beginFrame(1000 / this.frameRate);
    // The main SWF's LoaderInfo: on the root, which every display object under it reports.
    const info = s.loads.loaderInfo(null);
    s.loads.describe(info, this.bytes, this.swf);
    info.$typed = true;
    info.$loaded = this.bytes.length;
    info.$url = s.url;
    info.$params = s.loads.mainParameters();
    this.root.loaderInfo = info;
    s.uncaughtErrors.owns(this.library, info);
    // The stage's too: what a script puts on the stage itself has the stage
    // for its root and this for its LoaderInfo, and takes hits, as in Flash.
    this.stage.loaderInfo = info;
    // The main SWF's root is root1, as Flash names the root at depth 0.
    this.root.name = "root1";
    // Its first frame's children are there before the document class's constructor runs.
    this.root.placeFirstFrame();
    // A document class's constructor that throws is reported, and the SWF
    // plays on as far as it got, as in Flash and Ruffle: the object is the
    // root's from its super() on, its listeners and frame scripts kept.
    let constructed = false;
    try {
      const cls = s.rootClass(this.library, s.mainDomain);
      if (cls !== null) {
        s.constructAs(this.root, cls);
        constructed = true;
        s.lifecycle.rootConstructed(this.root);
      }
    } catch (error) {
      s.reportUncaught(error, this.library);
    }

    if (s.halted) {
      // No frame plays: this one's end gives the error to a host without onUncaught.
      s.frame(this.stage, false);
      return;
    }

    info.$content = this.root.object ?? null;
    s.loads.mainLoaded(info, constructed);
    this.root.enterFirstFrame();
    s.frame(this.stage, false);
    this.frameRate = s.frameRate;
  }

  /**
   * The device the movie's sounds play on, its scripting's or its AVM1's,
   * through which a host hears that the browser holds them and lets them
   * run (AudioHost's blocked, onBlocked and resume); null for none.
   */
  get audio(): AudioHost | null {
    return this.scripting?.audio ?? this.avm1?.audio ?? null;
  }

  /** Whether destroy has been called. */
  get destroyed(): boolean {
    return this.stopped;
  }

  private stopped = false;
  /** Menus an AVM1 movie alone opened, and their choices, which may change what shows. */
  private menuChanges = 0;

  /** Snapshot the SWF's menu on demand; hosts keep the callbacks only while it is open. */
  contextMenu(p: PointerState): MenuItem[] {
    if (this.stopped) {
      return [];
    }

    this.pointer?.flush();
    const s = this.scripting;
    let menu = { items: [] as MenuItem[], quality: this.showDefaultContextMenu };
    try {
      if (s) {
        menu = s.clipboard.gesture(() => customContextMenu(s, this.stage, p));
        s.updates++;
      } else if (this.avm1 && this.avm1Pointer) {
        // The menu of the clip under the pointer, or else the root's, as `_root.menu` covers the stage.
        const own = this.avm1.menu(this.avm1Pointer.contentAt(p.x, p.y) ?? this.root);
        // What onSelect and a choice change shows at once, as a script's AS3 menu does.
        this.menuChanges++;
        if (own !== null) {
          const items = own.items.map((item) => ({
            ...item,
            select: () => {
              item.select();
              this.menuChanges++;
            },
          }));
          menu = { items, quality: menu.quality && own.quality };
        }
      }
    } catch (error) {
      s?.reportUncaught(error);
    }

    if (menu.quality) {
      const qualities = ["LOW", "MEDIUM", "HIGH", "BEST"];
      for (let i = 0; i < qualities.length; i++) {
        const quality = qualities[i];
        menu.items.push({
          caption: `Quality: ${quality[0]}${quality.slice(1).toLowerCase()}`,
          enabled: true,
          checked: this.quality === quality,
          separatorBefore: i === 0 && menu.items.length > 0,
          select: () => {
            if (!this.stopped) {
              this.quality = quality;
            }
          },
        });
      }
    }

    return menu.items;
  }

  /**
   * Stop for good: no frame plays after, and with scripts their sounds,
   * connections and fetches end (Scripting.destroy). What the host made
   * for the player, its renderer, its input bindings and its loop, is the
   * host's to let go.
   */
  /**
   * Write what scripts changed in their SharedObjects, as Flash did as a
   * SWF closed, without stopping anything: a host calls it as its page goes
   * away, where destroy() may never run.
   */
  saveSharedObjects(): void {
    this.scripting?.flushSharedObjects?.();
    this.scripting?.loads.saveAvm1SharedObjects();
    this.avm1?.saveSharedObjects();
  }

  destroy(): void {
    if (!this.stopped) {
      drawKernelLetGo();
    }

    this.stopped = true;
    this.scripting?.destroy();
    this.avm1?.destroy();
    unloads.count++;
  }

  private active = true;
  /** The activation the host last asked for, applied once no script runs. */
  private wanted = true;
  private applying = false;
  /** How many times the player has been activated or deactivated: each may run listeners. */
  private activations = 0;

  /** Whether the player has the system's focus, as last applied; true until a host says otherwise. */
  get isActive(): boolean {
    return this.active;
  }

  /**
   * The host's window or page gained or lost focus, or was hidden or shown.
   * Losing it, the keys held are let go, the AVM1 Key's too, and then
   * DEACTIVATE is broadcast to every EventDispatcher that listens, display
   * object or not; gaining it back, ACTIVATE. Keys are let go with no
   * keyUp: Flash sends none when it loses focus, which is why content
   * clears its own keys on DEACTIVATE, and a keyUp the user never made
   * could fire an action in a game. The mouse's buttons stay the
   * pointer's, which finds a release it never saw at its next move.
   *
   * It applies once the JavaScript that called it has returned, or at the
   * next frame, whichever comes first: the page may move its focus in a
   * call a script made, an ExternalInterface call's, and no listener runs
   * inside another script. Only the last state asked for counts, so a blur
   * and a focus in one call send nothing, and a host may call this on
   * every focus, blur and visibility change it sees.
   */
  setActive(active: boolean): void {
    this.wanted = active;
    if (!this.applying && active !== this.active) {
      this.applying = true;
      queueMicrotask(() => this.applyActive());
    }
  }

  /** The activation asked for, if it changed; once per change. */
  private applyActive(): void {
    this.applying = false;
    const active = this.wanted;
    if (this.stopped || active === this.active) {
      return;
    }

    this.active = active;
    this.activations++;
    if (!active) {
      this.avm1?.releaseKeys();
    }

    this.scripting?.broadcastActivation(active ? "activate" : "deactivate");
  }

  /** Time a host has let pass, in ms, still to be played as frames. */
  private owed = 0;
  /** The host's time the frame due has waited for a load from bytes so far. */
  private held = 0;
  /** The last INTERVALS times passed to advance(), a ring, for the host's typical interval. */
  private readonly intervals: number[] = [];
  private nextInterval = 0;
  /** Frames the last call to advance() played. */
  private lastRan = 0;
  private readonly sortedIntervals: number[] = [];
  /** Frames played. */
  private played = 0;
  /** The frame's advances (display/advance.ts). */
  private readonly advances = new AdvanceWalk();

  /**
   * A count that moves whenever what the player shows may have changed: a
   * frame played, a key, a pointer event that changes a button, focus or a
   * selection, a script's updateAfterEvent, a call from the page into
   * the SWF through scripting or ExternalInterface, or the player activated
   * or deactivated. A plain pointer move does not: what its listeners
   * change shows at the next frame, as Flash and Ruffle draw it, so a fast
   * mouse does not draw faster than the SWF. Loads and socket data arrive
   * in a frame. A host that draws only when this moved draws every frame
   * Flash would, and none in between, once it has drawn after start; what
   * the host itself changes, a resize, it draws for itself.
   */
  get changes(): number {
    return (
      this.played +
      (this.pointer?.redraws ?? 0) +
      (this.touch?.redraws ?? 0) +
      (this.scripting?.updates ?? 0) +
      (this.keyboard?.handled ?? 0) +
      (this.scripting?.hostCalls ?? this.avm1?.external.hostCalls ?? 0) +
      this.menuChanges +
      this.activations
    );
  }

  /**
   * The focus's yellow rectangle as a view draws it (RenderView.highlight),
   * or null: around what Tab, or a script, focused, until a press or the
   * focus moves on, as Flash draws it; for an AVM1 movie as its focus
   * tracker shows it, an AVM1 movie an AS3 Loader holds too, where that has
   * the focus. A host that draws it asks before each render; cheap where
   * none shows, and measured again only as what it frames changes.
   */
  focusHighlight(): FocusHighlight | null {
    const s = this.scripting;
    let d: DisplayObject | null = null;
    if (s) {
      d = highlighted(s) ?? s.avm1Input?.highlighted() ?? null;
    } else if (this.avm1) {
      const tracker = this.avm1.focusTracker;
      d = tracker.highlight === "visible" ? tracker.focusedObject : null;
    }

    if (d === null) {
      this.highlights.forget();
      return null;
    }

    return this.highlights.around(d, this.stage);
  }

  /** The focus's frame, measured again only as what it frames changes. */
  private readonly highlights = new Highlights();

  /**
   * Play what `dt` milliseconds are worth, as Flash paces: frames on a
   * grid of the frame rate's duration. Without streamed audio, those a
   * long frame or a stall lost are dropped, not caught up with. Flash runs
   * the frame due at once after an overrun and the next at its grid slot, never two
   * back to back (measured in adl, docs/architecture/input.md), so content that
   * moves by the time between frames always sees time pass between them.
   * A call runs as many frames as the host's typical interval holds, the
   * lower median of its recent calls and never the current one, so a
   * hitch does not become a burst: one where the SWF's frame is as long
   * as the display's or longer, more for a SWF faster than the display,
   * and one while the interval is longer than a display's. `busy` is the
   * ms the host's last call took, by its own clock: where its frames each
   * took longer than a frame, they overran, and the call runs one, as
   * Flash runs the frame after an overrun alone. The interval cannot tell
   * that from a display's: a SWF that spins on getTimer to hold itself to
   * a slower rate makes the calls a display's interval apart, and two
   * frames a call would wait twice as long. Where the clock skipped to
   * the time such a spin waited for, sparing the host the spin, no frame
   * plays until the real clock has caught up with it. A `dt` that is
   * not a finite positive number counts as none. A host playing in real
   * time calls this each animation frame; the tests step frames with
   * tick(). A stream's device cursor can request a bounded batch of frames
   * to catch its timeline up, with scripts and events on each; the host
   * draws once after the batch. Returns how many frames it played.
   */
  advance(dt: number, busy = 0): number {
    if (this.stopped || this.scripting?.halted) {
      return 0;
    }

    drawKernelFrame();

    // The pointer's and the touches' last moves, so the frame's scripts see where they are now.
    this.pointer?.flush();
    this.touch?.flush();
    const passed = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const frame = 1000 / this.frameRate;
    const typical = this.typicalInterval(passed);
    const overran = this.lastRan > 0 && busy / this.lastRan > frame;
    let most =
      typical > DISPLAY_INTERVAL || overran
        ? 1
        : Math.min(MAX_FRAMES_PER_CALL, Math.max(1, Math.round(typical / frame)));
    // A frame that waits for a load from bytes plays once it is ready, as
    // Flash's waits for the parse. The frames do not catch up the time
    // held: they stop at the frame's slot. The timers count it, as Flash's
    // do, but fire nothing due after that slot until the frame has played,
    // its content made and INIT and COMPLETE told: Flash's parse takes a
    // few tens of milliseconds where a compile here may take seconds, and
    // content counts on having its content before a timer set at the call.
    // That holds for the call in which the load came too, which its
    // compile may have taken whole. Each load waited for has the ten
    // seconds to itself: one asked as the last comes does not inherit its
    // wait.
    const timers = this.scripting?.timers;
    // A spin on getTimer had the clock skip ahead to the time it waited
    // for (clock.ts), AS3's or an AVM1 movie's: no frame until the real
    // clock is there, or nearer than the next call would be, as Flash's
    // next frame would wait for the spin. What is owed meanwhile is kept,
    // not dropped: the frame after the spin is due at once, as after an
    // overrun.
    const early = typical / 2;
    const clock = timers ?? this.avm1?.timers;
    const ahead = clock?.ahead() ?? 0;
    const waiting = ahead > early;
    if (waiting) {
      most = 0;
    }

    let holding = false;
    let resuming = false;
    if (!this.scripting?.heldTime()) {
      this.held = 0;
    } else if (!this.scripting.holdsFrame()) {
      this.held = 0;
      resuming = true;
    } else if (this.held < HOLD_LIMIT) {
      this.held += passed;
      holding = true;
      most = 0;
    }

    let framePassed = passed;
    if (holding || resuming) {
      timers?.holdAfter(Math.max(0, frame - this.owed));
      framePassed = Math.max(0, Math.min(passed, frame - this.owed));
    } else {
      timers?.release();
    }

    this.owed += framePassed;
    // How many frames play and what is owed after, worked out first: the
    // timers fire by each frame's time on the grid, not the call's.
    let n = 0;
    let rest = this.owed;
    while (n < most && rest >= frame) {
      rest -= frame;
      n++;
    }

    // Whole frames lost are dropped, the part of one kept for the grid's
    // phase; but not within half an interval of the next, where a call
    // that came a little early leaves one owed under ordinary jitter.
    if (!waiting && rest >= frame + Math.min(frame, typical) / 2) {
      rest %= frame;
    }

    // Streamed audio keeps running through render lag. Catch its timeline
    // up in bounded batches, without drawing the intermediate frames or
    // changing the pacing of movies with only event sounds.
    const ordinary = n;
    if (!holding && !resuming && !waiting) {
      n = Math.max(n, Math.min(MAX_STREAM_FRAMES, this.streamFrames()));
    }

    // Render lag leaves fewer calls to do the same timeline work. Give
    // those calls more CPU time, while still yielding between batches.
    const deadline =
      n > ordinary
        ? performance.now() +
          Math.max(MIN_STREAM_BUDGET_MS, Math.min(MAX_STREAM_BUDGET_MS, passed / 2))
        : Infinity;
    timers?.hostPassed(passed);
    const deferRender = n > 1;
    let ran = false;
    try {
      for (let i = 0; i < n; i++) {
        if (
          i >= ordinary &&
          (this.streamFrames() === 0 ||
            (i > 0 &&
              (performance.now() >= deadline ||
                (this.scripting?.heldTime() && this.scripting.holdsFrame()))))
        ) {
          n = i;
          break;
        }

        // Owed as each frame starts: a frame that throws leaves those after it owed.
        this.owed = rest + Math.max(0, ordinary - 1 - i) * frame;
        timers?.frameAt((n - 1 - i) * frame, rest);
        ran = true;
        this.tick(!deferRender);
        // A host listener can unload the movie in the middle of a batch.
        if (this.stopped) {
          n = i + 1;
          return n;
        }

        // The frame spun to wait: the next waits for the real clock.
        if (i + 1 < n && clock && clock.ahead() > early) {
          n = i + 1;
          break;
        }
      }
    } catch (error) {
      if (ran && deferRender) {
        this.scripting?.renderFrame([error]);
      }

      throw error;
    } finally {
      timers?.frameAt(Number.NaN, Number.NaN);
      this.lastRan = n;
      if (resuming) {
        timers?.release();
      }
    }

    if (ran && deferRender) {
      this.scripting?.renderFrame();
    }

    // Flash fires timers shorter than a frame between frames too: a call
    // that played none checks them. Not while the clock waits at a spin's
    // time, though: Flash's would be spinning still, and a timer the frame
    // fired would fire again at the same time.
    if (n === 0) {
      this.owed = rest;
      if (ahead <= 0) {
        timers?.betweenFrames(frame);
        // An AVM1 SWF's setInterval timers too.
        this.avm1?.idle();
      }

      this.scripting?.renderPending();
    }

    return n;
  }

  /** Milliseconds into the next frame after advance(), for scheduling presentation only. */
  get frameElapsed(): number {
    return this.owed;
  }

  private streamFrames(): number {
    if (this.avm1) {
      return streamFrames(this.avm1.sounds);
    }

    const s = this.scripting;
    return s ? Math.max(streamFrames(soundHostOf(s)), s.loads.streamFrames()) : 0;
  }

  /** `dt` recorded, and the lower median of the recent intervals; 0 until there are a few. */
  private typicalInterval(dt: number): number {
    const intervals = this.intervals;
    if (intervals.length < INTERVALS) {
      intervals.push(dt);
    } else {
      intervals[this.nextInterval] = dt;
      this.nextInterval = (this.nextInterval + 1) % INTERVALS;
    }

    if (intervals.length < MIN_INTERVALS) {
      return 0;
    }

    const sorted = this.sortedIntervals;
    sorted.length = 0;
    for (let i = 0; i < intervals.length; i++) {
      sorted.push(intervals[i]);
    }

    sorted.sort((a, b) => a - b);
    return sorted[(sorted.length - 1) >> 1];
  }

  /**
   * The next frame: every clip advances, those on the display list, parents
   * before children, loaded SWFs' too, and the orphans a script took off it,
   * which play on; all of them, found first, so that one a parent's frame
   * takes off still has its frame, as in Flash; those whose advance does
   * something, which the others would not change (display/advance.ts).
   * Then the frame's scripts. A batch defers rendering until its last
   * frame has played.
   */
  tick(render = true): void {
    this.applyActive();
    // A SWF halted at what Flash cannot read or play plays no more.
    if (this.stopped || this.avm1?.halted || this.scripting?.halted) {
      return;
    }

    this.played++;
    this.drawersFrame();
    // An AVM1 SWF's clips play in its order, the newest first.
    if (this.avm1 && !this.scripting) {
      this.avm1.tick();
      this.avm1Pointer?.frameEnded();
      this.avm1.external.afterFrame?.();
      return;
    }

    const scripting = this.scripting;
    scripting?.timers.beginFrame(1000 / this.frameRate);
    this.advances.run(
      this.stage,
      scripting?.lifecycle ?? null,
      scripting?.frames ?? -1,
      walkChecks.on,
    );

    if (this.scripting) {
      this.scripting.frame(this.stage, true, render);
      this.frameRate = this.scripting.frameRate;
    }

    // The fits a set size left pending happen before the frame is drawn, as in Flash.
    settleFits();
  }

  /** The frame told to the drawers of BitmapData.draw (Drawer.frame), each once. */
  private drawersFrame(): void {
    const drawer = this.scripting?.drawer ?? null;
    drawer?.frame?.();
    const avm1 = this.avm1?.drawer ?? null;
    if (avm1 !== drawer) {
      avm1?.frame?.();
    }
  }

  /**
   * The frames played since the last draw are not to be drawn, as a hidden
   * page's (web playback) or the tests' uncaptured ones: what drawing them
   * would settle for scripts' shape tests, a MorphShape's blend at the
   * ratio it was last placed at, settles now, as for a frame drawn.
   */
  undrawn(): void {
    framePassed();
  }
}
