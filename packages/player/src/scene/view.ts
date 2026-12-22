// The renderer as the player drives it (docs/renderer.md): a view that
// walks the display list into a scene list and its rows, and has
// @swf2es/render plan it and a backend draw it: WebGL 2 on a canvas of the
// view's, unless it is given another. Here are its state, its frame and
// its context; the walk and BitmapData's draws are in modules beside it
// (walk.ts, snapshots.ts and the rest), free functions of the view, so
// that the class keeps one shape however it is split.
import { type ColorTransform, IDENTITY, type Matrix } from "@swf2es/format";
import { type RasterThreadHost, Tessellator } from "@swf2es/native/render";
import {
  type Backend,
  Commands,
  Filters,
  Geometries,
  Keeps,
  measureLayers,
  plan,
  Rows,
  SceneList,
  Textures,
} from "@swf2es/render";
import { WebGLBackend } from "@swf2es/render/webgl";
import { type BitmapStore, noticesRead } from "../bitmap/bitmap.js";
import type { ColorTransformValues } from "../bitmap/composite.js";
import type { BitmapOutput } from "../bitmap/output.js";
import { Container } from "../display/container.js";
import { CLEAN, type DisplayObject } from "../display/displayobject.js";
import type { Slice } from "../display/scale9.js";
import { framePassed } from "../display/shapeobject.js";
import type { Linear } from "../display/stretch.js";
import { settleFits } from "../display/textobjects.js";
import type { Drawer } from "../hosts.js";
import type { FocusHighlight } from "../input/focus-highlight.js";
import type { Player } from "../player.js";
import {
  allowResets,
  holdSegments,
  MOST,
  resetSegments,
  store as saffronStore,
} from "../text/saffron.js";
import { AdvancedTexts } from "./advanced.js";
import { DisplayBitmaps } from "./display-bitmaps.js";
import type { FillTessellator } from "./fills.js";
import { FilterLayers } from "./filter-layers.js";
import { drawHighlight } from "./highlight.js";
import { LineCache } from "./lines.js";
import { Masks } from "./masks.js";
import { Paints } from "./paints.js";
import { Parts } from "./parts.js";
import { UNIT_PLACE } from "./plane-pass.js";
import { Planes } from "./planes.js";
import { bindCanvasPointer } from "./pointer.js";
import { Positions } from "./positions.js";
import { type BitmapBackend, drawAlone, drawTexels, runCpu, takeSnapshot } from "./snapshots.js";
import { contextAt, plainParents, takeSpan } from "./span-walk.js";
import { type Context, type ObjectSpan, Spans } from "./spans.js";
import { StaleShapes } from "./stale-shapes.js";
import { blendStore, drawStore } from "./store-draws.js";
import type { TextOmissions } from "./text.js";
import { TextItems } from "./text-items.js";
import { Videos } from "./videos.js";
import { walkObject } from "./walk.js";

export interface RenderViewOptions {
  /** The stage's size in pixels, and the canvas' pixels a stage pixel. */
  width: number;
  height: number;
  resolution?: number;
  /** The canvas to draw on; one is made if left out. */
  canvas?: HTMLCanvasElement;
  /**
   * What draws the view's commands, in place of WebGL 2 on a canvas: a
   * view given a backend that is not WebGL's has no canvas, so that
   * `canvas`, `gl` and `bindPointer` throw. Given any backend, the view reads
   * neither `canvas` nor `preserveDrawingBuffer`, and destroys the backend
   * with itself.
   */
  backend?: Backend;
  /**
   * A WebGL view chooses between CPU and GPU for BitmapData draws by default.
   * Set "gpu" to keep them on WebGL and skip loading the CPU drawer.
   * The stage stays on WebGL. See drawerReady for asynchronous setup.
   */
  drawer?: "gpu" | "auto";
  /** The stage's colour, 0xRRGGBB, and whether the canvas is left clear instead. */
  background?: number;
  transparent?: boolean;
  /** Keep what was drawn after it is shown, for a page to read it back. */
  preserveDrawingBuffer?: boolean;
  /**
   * The fills' and lines' tessellator, as @swf2es/native's Tessellator gives
   * it; left out, the view makes one of its own, which it disposes of with
   * itself. Either way the render module must compile: where a page does
   * not let it (no WebAssembly or SIMD, or a CSP without
   * 'wasm-unsafe-eval'), the view throws.
   */
  fillTessellator?: FillTessellator;
  /** Samples a pixel the stage and its layers are multisampled with (`samples`); 1, none, if left out. */
  samples?: number;
  /**
   * Whether each object's span of the scene list (Spans) is checked: where
   * one taken from the frame before stands for its object, the object is
   * walked in full as well, as a frame with no spans would walk it, the two
   * compared entry for entry and row for row, and an error thrown where they
   * differ, naming the object and where. For tests (`pnpm test:checked`);
   * RenderView.checkSpans if left out. With the automatic drawer, each CPU
   * draw is also compared with WebGL. Spans follow the objects' flags, which
   * a walk clears, so they are read only while this view alone walks its
   * display list: one walked by another view since (several views of one
   * list, as a test may make) is walked whole.
   */
  checked?: boolean;
  /**
   * How a Bitmap on the stage shows vector art a SWF drew into its
   * BitmapData: "stage", as Flash, its pixels stretched (the default); or
   * "display", the art drawn again at the screen's pixels a stage pixel, up
   * to 4, for a store only drawn into with display objects and filled since
   * it was of one colour, so that a bitmap the stage's size scaled up looks
   * as the vectors do (scene/display-bitmaps.ts). The store itself, and
   * what scripts read of it, are as with "stage".
   */
  bitmapResolution?: "stage" | "display";
  /**
   * The most bytes of texture the stores shown at the display's resolution
   * take together, past which more are shown as they are: by default 256 MB,
   * less on a device that says it has little memory or has a touch screen
   * alone.
   */
  bitmapResolutionBudget?: number;
}

/** The bytes of texture stores shown at display resolution may take by default (bitmapResolutionBudget). */
function displayBudget(): number {
  const MB = 1 << 20;
  const nav = (globalThis as { navigator?: { deviceMemory?: number } }).navigator;
  let budget = 256 * MB;
  // Chromium's, in GB, at most 8: a 4 GB device 128 MB, 2 GB 64 MB.
  if (nav?.deviceMemory) {
    budget = Math.min(budget, nav.deviceMemory * 32 * MB);
  }

  const touchOnly =
    typeof matchMedia === "function" &&
    matchMedia("(pointer: coarse)").matches &&
    !matchMedia("(any-pointer: fine)").matches;
  return touchOnly ? Math.min(budget, 128 * MB) : budget;
}

/** The numbers a render draws from besides its root and quality (RenderView.inputsInto). */
const INPUTS = 18;

/** What a pass of its own swaps out of the walk (RenderView.passState). */
interface PassState {
  scene: SceneList;
  rows: Rows;
  filters: Filters;
  commands: Commands;
  target: RenderView["target"];
  scale: number;
  filterUnits: number | null;
  resolution: number;
  screenScale: number | null;
  drawRoot: DisplayObject | null;
  drawMatrix: Matrix;
  snapshotting: boolean;
  walkDepth: number;
  sliceOwner: DisplayObject | null;
  ownerSlice: Slice | null;
}

/**
 * Draws the player's display list through a backend: WebGL 2 on a canvas
 * of its own, or the host's, unless it is given another. Each render
 * walks the whole list, writing a row for each object drawn and an entry
 * for each of its layers' geometries, each geometry made once and kept
 * while drawn; then plans the frame and has the backend draw it.
 */
export class RenderView implements Drawer {
  /** Whether views made from here on check their spans where not told (RenderViewOptions' `checked`). */
  static checkSpans = false;
  /**
   * The threads the automatic drawer of views made from here on draws its
   * large draws on besides the page's (docs/cpu-raster.md, "Threads"); none
   * where null. Each view starts its own with its first such draw, and ends
   * them with itself. Set by the desktop app's --raster-threads, a web
   * page's views having none.
   * @internal
   */
  static rasterThreads: RasterThreadHost | null = null;
  /** View pixels a stage pixel, before the resolution: a host showing the stage larger. */
  scale = 1;
  /**
   * Screen pixels a stage pixel, which hairlines will be drawn a pixel of; the scale's if null.
   * Set, it also says that the host averages each screen pixel's canvas pixels down, as the test
   * page draws Flash's grid: where it is 1, the scale 1 and the resolution a power of two, filters
   * run at the screen's pixels, each filtered layer halved to them first (Target.filterPixel). The
   * web element sets none, its multisampled layers resolved to its pixels before they are filtered.
   */
  screenScale: number | null = null;
  /**
   * The focus's yellow rectangle, drawn over everything (Player.focusHighlight);
   * a host sets it before each render, null where none shows.
   */
  highlight: FocusHighlight | null = null;
  background: number;
  transparent: boolean;
  /** Lines stroked anew and lines found stroked already (LineCache.counts). */
  readonly counts: LineCache["counts"];
  /** @internal */
  resolution: number;
  private width: number;
  private height: number;
  /** @internal */
  stageQuality = "HIGH";
  /** @internal */
  backend: Backend;
  /** @internal */
  companion: BitmapBackend | null = null;
  /**
   * For an automatic WebGL view, resolves when the CPU drawer is installed.
   * Until then and on failure (false) draws stay on WebGL. Null otherwise.
   */
  readonly drawerReady: Promise<boolean> | null = null;
  private destroyed = false;
  /** A frame played, to let an idle CPU backend give its memory back. */
  frame?: () => void;
  /** @internal The backend where it is WebGL's on a canvas, as by default; null for another. */
  webgl: WebGLBackend | null;
  /** The context's attributes, for a canvas made again with another alpha (reopenCanvas). */
  private attributes: WebGLContextAttributes;
  /** Whether the view made its canvas, which reopenCanvas may then replace. */
  private readonly ownCanvas: boolean;
  /** The size the canvas, or another backend's target, was asked to be (resize). */
  private askedWidth = 0;
  private askedHeight = 0;
  private readonly tessellator: FillTessellator;
  /** The tessellator the view made, which it disposes of with itself; none if it was given one. */
  private readonly ownTessellator: Tessellator | null;
  /** @internal */
  scene = new SceneList();
  /** @internal */
  rows = new Rows();
  /** @internal */
  readonly geometries = new Geometries();
  /** @internal */
  readonly textures = new Textures();
  /** @internal */
  readonly videos = new Videos(this.textures);
  /** @internal */
  commands = new Commands();
  /** @internal */
  filters = new Filters();
  /** @internal */
  readonly lineCache: LineCache;
  /** @internal */
  readonly parts: Parts;
  /** @internal */
  readonly paints = new Paints(this.textures, {
    read: (id, width, height) => this.backend.readTexture(id, width, height),
    readAll: (reads) => this.backend.readTextures(reads),
    fill: (id, r, pixel) =>
      this.backend.fillTexture(this.textures, id, r.x, r.y, r.width, r.height, pixel),
    copy: (from, r, to, dx, dy) =>
      this.backend.copyTexture(this.textures, from, r.x, r.y, r.width, r.height, to, dx, dy),
  });
  /** @internal */
  readonly staleShapes = new StaleShapes();
  /** @internal */
  readonly textItems: TextItems;
  /** @internal */
  readonly advancedTexts: AdvancedTexts;
  /** @internal */
  readonly masks: Masks;
  /** @internal */
  readonly filterLayers: FilterLayers;
  /** @internal */
  readonly planes: Planes;
  /** The outlines' store kept while the view is (text/saffron.ts, holdSegments), let go of with it. */
  private readonly releaseOutlines = holdSegments();
  /** @internal The walk's depth, and a colour transform a depth, which a concatenation there is made in. */
  walkDepth = 0;
  /** @internal Each depth's transform on the stage, a b c d tx ty, which its children are placed under. */
  places = new Float64Array(6 * 64);
  /** @internal A Bitmap's placement moved onto whole pixels (wholePixels). */
  moved = new Float64Array(6);
  /** @internal What turns and mirrors stretched lines into place (stretchRow), its row made from it. */
  readonly turn = new Float64Array(6);
  /** @internal The line cache's key for a layer's lines (LineCache.take). */
  readonly lineKey = new Float64Array(5);
  /** @internal What a text's items leave out, filled again for each text the walk draws. */
  readonly omitted: TextOmissions = {
    advanced: false,
    clip: null,
    clipFrom: 0,
    clipTo: 0,
  };
  /** @internal */
  readonly colorSlots: ColorTransform[] = [];
  /** @internal The sliced owner whose children are walked now, its slice, and its parent's linear transform. */
  sliceOwner: DisplayObject | null = null;
  /** @internal */
  ownerSlice: Slice | null = null;
  /** @internal */
  ownerParent: number[] = [1, 0, 0, 1];
  /**
   * The object the blend layer being walked holds alone, at the end of its
   * chain of only children (soleChild): a part of several fills it draws
   * may be drawn without the layer, as if the blend were its own.
   * @internal
   */
  soleBlended: DisplayObject | null = null;
  /** @internal The outputs kept: filtered objects' (FilterLayers) and 3D objects' bitmaps (Planes). */
  readonly keeps = new Keeps();
  /** @internal Moves on as what every kept output was made at changes: the scale, the stage's quality. */
  keptGeneration = 0;
  /** @internal */
  keptUndrawn = 0;
  private keptScale = 0;
  private keptQuality = "";
  private keptScreen: number | null = null;
  /** @internal The stage's frames drawn. */
  frames = 0;
  /** @internal Where a frame is drawn, filled in as it is. */
  target = {
    width: 0,
    height: 0,
    scale: 1,
    x: 0,
    y: 0,
    resolution: 1,
    pixel: 1,
    filterPixel: 1,
  };
  /**
   * What BitmapData.draw draws alone, while it is drawn (snapshot), and the
   * matrix it is drawn through, after its scroll's shift.
   * @internal
   */
  drawRoot: DisplayObject | null = null;
  /**
   * Whether the walk is BitmapData.draw's, which leaves the objects' flags
   * for the stage's frame; a 3D object's pass in the frame clears them, as
   * the frame's walk would.
   * @internal
   */
  snapshotting = false;
  /** The top of the display list the last render walked: the stage, for what is on it. */
  private walkedTop: DisplayObject | null = null;
  /** @internal The stores shown at display resolution, under RenderViewOptions' `bitmapResolution`; null without. */
  readonly displayBitmaps: DisplayBitmaps | null;
  /**
   * The filters' units a pixel of what they run on, where not the scale: a
   * 3D object's bitmap's texels, and 1 in a draw into a bitmap at a texel a
   * pixel, whose filters run at the bitmap's pixels (drawAlone).
   * @internal
   */
  filterUnits: number | null = null;
  /** @internal */
  drawMatrix: Matrix = IDENTITY;
  /**
   * The alpha mask drawn for what it masks (drawAlphaMask), which the walk
   * places where it stands on the stage and draws though it is a mask.
   * @internal
   */
  placedAlphaMask: DisplayObject | null = null;
  /**
   * Whether an alpha mask's objects are walked, whose flags their own place
   * on the list may have cleared first: their filters run anew, keeping no
   * output, as nothing would say when one changed.
   * @internal
   */
  inAlphaMask = false;
  /** @internal An object's transform's linear part, made its stretch in place (stretchOf). */
  readonly stretchScratch: Linear = [0, 0, 0, 0];
  /**
   * What the last render drew from, which `unchanged` compares: its root,
   * null before one and once the context came back; its quality; and its
   * other inputs, with room to read them again.
   * @internal
   */
  drawnRoot: DisplayObject | null = null;
  /** @internal */
  positions: Positions | null = null;
  private drawnQuality = "";
  private readonly drawnInputs = new Float64Array(INPUTS);
  private readonly nowInputs = new Float64Array(INPUTS);
  /** @internal What BitmapData.draw's passes write (drawAlone), apart from the stage's. */
  readonly drawScene = new SceneList();
  /** @internal */
  readonly drawRows = new Rows();
  /** @internal The stage's objects' spans of the scene list, which a frame takes unchanged subtrees' from. */
  readonly spans = new Spans();
  /** @internal Whether each span taken is checked against a walk of its object (`checked`). */
  readonly checked: boolean;
  /**
   * What the walk met that a span does not follow, counted as it is met: an
   * object's span stands for it only where its walk counted none (plain).
   * @internal
   */
  unkept = 0;
  /** @internal The last draw into a store, which a plain draw repeating it keeps (drawStore). */
  readonly lastDraw = {
    serial: -1,
    a: 0,
    b: 0,
    c: 0,
    d: 0,
    tx: 0,
    ty: 0,
    width: 0,
    height: 0,
    samples: 0,
  };
  /**
   * Where the spans of the children of the object walked at each depth lie
   * (Spans.under), the root's first, read by each child.
   * @internal
   */
  readonly contexts: Context[] = [];
  /** @internal The walks of objects whose spans were taken under way, which check them (copySpan). */
  checking = 0;
  /**
   * The objects such a walk walked, in order, and the entry and row each
   * began at: the first difference is told as the deepest object's whose
   * own draws or rows it is in.
   * @internal
   */
  readonly checkedObjects: DisplayObject[] = [];
  /** @internal */
  readonly checkedFirsts: number[] = [];

  constructor(options: RenderViewOptions) {
    // First, so that a page that cannot run the render module throws before a context is made.
    this.ownTessellator = options.fillTessellator ? null : new Tessellator();
    this.tessellator = options.fillTessellator ?? (this.ownTessellator as Tessellator).tessellate;
    this.width = options.width;
    this.height = options.height;
    this.resolution = options.resolution ?? 1;
    this.displayBitmaps =
      options.bitmapResolution === "display"
        ? new DisplayBitmaps(
            this.textures,
            {
              textureLimit: () => this.backend.textureLimit,
              draw: (o, m, x, y, width, height, samples, zoom, id, opaque, margin) =>
                drawTexels(this, o, m, x, y, width, height, samples, zoom, id, opaque, margin),
              stage: () => this.walkedTop,
              fill: (id, r, pixel) =>
                this.backend.fillTexture(this.textures, id, r.x, r.y, r.width, r.height, pixel),
            },
            options.bitmapResolutionBudget ?? displayBudget(),
          )
        : null;
    this.background = options.background ?? 0xffffff;
    this.transparent = options.transparent ?? false;
    this.attributes = {
      alpha: this.transparent,
      antialias: false,
      depth: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
      stencil: true,
    };
    this.ownCanvas = !options.backend && !options.canvas;
    this.backend = options.backend ?? WebGLBackend.onCanvas(options.canvas, this.attributes);
    this.webgl = this.backend instanceof WebGLBackend ? this.backend : null;
    // A backend made here and left behind would keep its listeners on the canvas and its context.
    try {
      this.samples = options.samples ?? 1;
      this.checked = options.checked ?? RenderView.checkSpans;

      this.lineCache = new LineCache(this.geometries, this.tessellator);
      this.counts = this.lineCache.counts;
      this.parts = new Parts(this.geometries, this.tessellator, this.lineCache);
      this.textItems = new TextItems(this.geometries, this.textures, this.parts);
      this.advancedTexts = new AdvancedTexts(this.geometries);
      this.masks = new Masks(this.geometries, this.parts);
      this.filterLayers = new FilterLayers(this.geometries, this.textures, this.keeps, this.paints);
      this.planes = new Planes(this.geometries);

      this.backend.onRestore(this.restored);
      this.resize(this.width, this.height, this.resolution);
      if (this.webgl && (options.drawer ?? "auto") === "auto") {
        // A host can start the stage before the import settles. Keep CPU
        // sources from the first upload, even for those early draws.
        this.textures.share((id) => this.companion?.dropTexture(id));
        this.drawerReady = import("../cpu/auto.js")
          .then(({ automatic }) => {
            if (this.destroyed) {
              return false;
            }
            const { backend, choice, frame } = automatic(
              this.backend.textureLimit,
              RenderView.rasterThreads,
              this.webgl?.software === true,
            );
            this.companion = backend;
            this.paints.choice = choice;

            // The player can tick without rendering (a hidden stage). Age
            // the registries once then too. Drop the stage spans first:
            // a gradient slot can be refilled in place once its last use
            // is more than one texture frame ago, with the same generation.
            let rendered = -1;
            this.frame = () => {
              if (rendered === this.frames) {
                this.endFrame();
              }

              rendered = this.frames;
              frame();
            };

            return true;
          })
          .catch(() => false);
      }
    } catch (e) {
      if (!options.backend) {
        this.backend.destroy();
      }

      throw e;
    }
  }

  /** Draws made by the automatic drawer and the events behind its decisions. */
  get drawerCounts() {
    const choice = this.paints.choice;
    if (!choice) {
      return null;
    }

    const { cpu, gpu, readbacks, uploads, checked, fallbacks, reused } = choice;
    return { cpu, gpu, readbacks, uploads, checked, fallbacks, reused };
  }

  /** The canvas the view draws on, which a host shows; a view given another backend has none. */
  get canvas(): HTMLCanvasElement {
    return this.canvasBackend().gl.canvas as HTMLCanvasElement;
  }

  /** The canvas's WebGL 2 context. */
  get gl(): WebGL2RenderingContext {
    return this.canvasBackend().gl;
  }

  /** The backend, where it is WebGL's on a canvas. */
  private canvasBackend(): WebGLBackend {
    if (!this.webgl) {
      throw new Error("the view draws on no canvas: it was given a backend of its own");
    }

    return this.webgl;
  }

  /**
   * Share the view's registries from the first upload. The companion may
   * read across a GPU release and must leave the stage's lists intact.
   */
  protected shareDraws(backend: BitmapBackend): void {
    if (this.drawerReady || this.companion || this.textures.size || backend.drainsRegistries) {
      throw new Error("a shared drawer needs fresh registries owned by the stage backend");
    }
    this.companion = backend;
    this.textures.share((id) => backend.dropTexture(id));
  }

  /** The context came back: the backend made again, and every texture added again as it is drawn. */
  private readonly restored = () => {
    this.displayBitmaps?.contextLost();
    this.forgetContext();
    this.backend.restore(this.geometries);
    // The new one may be another renderer's, as where the GPU's process fell back on the CPU.
    if (this.paints.choice) {
      this.paints.choice.software = this.webgl?.software === true;
    }

    this.textures.lost();
    this.keeps.lost();
  };

  /** What names the context's objects let go of, as its owners make them again on the next draw. */
  private forgetContext(): void {
    this.paints.choice?.cache.clear();
    this.drawnRoot = null;
    this.spans.drop();
  }

  /** Whether the canvas's context keeps alpha, as `transparent` needs to show what is below. */
  get canvasAlpha(): boolean {
    return this.attributes.alpha === true;
  }

  /**
   * The view moved onto a canvas of its own whose context keeps alpha or
   * not, as a context's attributes are fixed once it is made: for a host
   * that shows layers below a stage it first drew opaque (Stage3D's). The
   * old context is lost with its backend, so the old canvas shows nothing
   * once the browser next composites: the host puts the new one in its
   * place and draws into it within the same task, and no frame shows
   * neither. A bitmap whose newest pixels only the GPU held is read back
   * first; everything else is made again as after a lost context. The
   * new canvas is returned; a view given its canvas or a backend has none
   * to replace, and throws.
   */
  reopenCanvas(alpha: boolean): HTMLCanvasElement {
    if (!this.ownCanvas || !this.webgl) {
      throw new Error("only a view that made its own canvas can make it again");
    }

    this.paints.readAllBack();
    const old = this.webgl;
    const attributes = { ...this.attributes, alpha };
    const backend = WebGLBackend.onCanvas(undefined, attributes);
    this.attributes = attributes;
    old.destroy();
    this.backend = this.webgl = backend;
    backend.onRestore(this.restored);
    this.forgetContext();
    this.geometries.lost();
    this.textures.lost();
    this.keeps.lost();
    this.backend.resize(this.askedWidth, this.askedHeight);
    this.samples = this.wantedSamples;
    // Nothing the CPU held was lost: stores shown at the display's resolution keep their records.
    this.displayBitmaps?.contextReplaced();

    return backend.gl.canvas as HTMLCanvasElement;
  }

  /**
   * Whether bitmaps that ask to be are smoothed: not at the stage's low
   * quality, nor in a draw for BitmapData at a sample a pixel.
   * @internal
   */
  get smoothing(): boolean {
    return this.snapshotting ? this.scale > 1 : this.stageQuality !== "LOW";
  }

  /**
   * Samples a pixel the stage and its blend and filter layers are
   * multisampled with, as the GPU allows, 1 for none: Flash's anti-aliasing,
   * which its host sets by the stage's quality, none at low whatever is set.
   * A BitmapData's draw supersamples instead, as Flash's does.
   */
  get samples(): number {
    return this.wantedSamples;
  }

  set samples(samples: number) {
    this.wantedSamples = Math.max(1, Math.floor(samples) || 1);
    this.backend.samples = this.stageQuality === "LOW" ? 1 : this.wantedSamples;
  }

  /** The samples the host asked for, which the stage's low quality sets aside (`samples`). */
  private wantedSamples = 1;

  /** The stage's quality, "LOW" to "BEST", which will decide bitmaps' smoothing. */
  get quality(): string {
    return this.stageQuality;
  }

  set quality(quality: string) {
    this.stageQuality = quality;
    // Flash draws edges aliased at low, whatever samples the host asked for.
    this.samples = this.wantedSamples;
  }

  /**
   * The rectangle of the stage, from (x, y), the canvas shows: its size
   * the canvas's (resize), in stage
   * pixels, where a host's margins or alignment show more of the stage or
   * less than its own.
   */
  setViewport(x: number, y: number, _width: number, _height: number): void {
    this.viewX = x;
    this.viewY = y;
  }

  /** @internal The stage's point the canvas's corner shows (setViewport). */
  viewX = 0;
  /** @internal */
  viewY = 0;

  /** A pixel of the screen, in the stage's pixels: the least a line is wide. */
  get leastWidth(): number {
    return 1 / (this.screenScale ?? this.scale * this.resolution);
  }

  /** Canvas pixels a stage pixel (resize). */
  get canvasResolution(): number {
    return this.resolution;
  }

  /** How many geometries it keeps, which a page may check. */
  get geometryCount(): number {
    return this.geometries.count;
  }

  /** How many device texts' runs it keeps drawn (rasterized device text), which a page may check. */
  get textRuns(): number {
    return this.textItems.runCount;
  }

  /** How many glyphs and runs of device text it has rasterized, which a page may check for churn. */
  get textRasterized(): number {
    return this.textItems.rasterized;
  }

  /**
   * How many runs of device text it left out for want of a canvas to
   * rasterize them on, as in node, where no document makes one.
   */
  get undrawnTexts(): number {
    return this.textItems.undrawnRuns + this.keptUndrawn;
  }

  /** The canvas made `width` by `height` stage pixels at `resolution` canvas pixels each. */
  resize(width: number, height: number, resolution = this.resolution): void {
    this.width = width;
    this.height = height;
    this.resolution = resolution;
    this.askedWidth = Math.max(1, Math.round(width * resolution));
    this.askedHeight = Math.max(1, Math.round(height * resolution));
    this.backend.resize(this.askedWidth, this.askedHeight);
  }

  /**
   * Whether rendering `root` now would draw what the canvas shows: the root
   * the last render drew, nothing in it invalidated since (its flags, which
   * every change a render syncs sets up to the root, a BitmapData's pixels
   * shown by a Bitmap or a fill too, and which the render cleared), nothing
   * waiting to upload, and the view's size, scale, quality, samples,
   * background and viewport as they were. A host may then leave the canvas
   * be, which gives the browser no frame to composite, as Flash repaints no
   * region of a stage where nothing changed.
   */
  unchanged(root: DisplayObject): boolean {
    if (
      root !== this.drawnRoot ||
      this.spans.superseded ||
      root.dirty !== CLEAN ||
      (root instanceof Container && root.descendantsDirty) ||
      this.stageQuality !== this.drawnQuality
    ) {
      return false;
    }

    const now = this.inputsInto(this.nowInputs);
    const drawn = this.drawnInputs;
    for (let i = 0; i < INPUTS; i++) {
      if (now[i] !== drawn[i]) {
        return false;
      }
    }

    return !this.backend.lost && !this.backend.stale;
  }

  /** The numbers a render draws from, besides its root and its quality, in `to`. */
  private inputsInto(to: Float64Array): Float64Array {
    to[0] = this.scale;
    to[1] = this.screenScale ?? -1;
    to[2] = this.background;
    to[3] = this.transparent ? 1 : 0;
    to[4] = this.resolution;
    to[5] = this.askedWidth;
    to[6] = this.askedHeight;
    to[7] = this.backend.targetWidth;
    to[8] = this.backend.targetHeight;
    to[9] = this.backend.samples;
    to[10] = this.viewX;
    to[11] = this.viewY;
    to[12] =
      this.textures.pending.length + this.geometries.added.length + this.geometries.updated.length;
    const h = this.highlight;
    to[13] = h ? 1 : 0;
    to[14] = h ? h.xMin : 0;
    to[15] = h ? h.yMin : 0;
    to[16] = h ? h.xMax : 0;
    to[17] = h ? h.yMax : 0;
    return to;
  }

  /** Draw the stage. Hosts can override this method without handling interpolation. */
  render(root: DisplayObject): void {
    this.renderPositions(root);
  }

  /** Draw the stage, returning true if a halfway position needs a later exact draw. */
  renderPositions(root: DisplayObject, positions?: "sample" | "midpoint"): boolean {
    if (positions) {
      if (!this.positions) {
        // Take an initial sample even from objects a saved span would skip.
        this.spans.drop();
        this.positions = new Positions(plainParents);
      }

      this.positions.begin(positions === "midpoint");
    } else {
      this.positions = null;
    }

    // What it reads of the Bitmaps' marks, the stores' changes after it mark again (noticesRead).
    noticesRead();
    try {
      this.renderList(root);
      if (this.positions?.moved) {
        // A stopped object must still reach its destination on the next draw.
        this.drawnRoot = null;
        return true;
      }

      return false;
    } finally {
      noticesRead();
    }
  }

  private renderList(root: DisplayObject): void {
    // A field a script changed since the last frame ended, or before the first, is fitted before it is drawn.
    settleFits();
    // Drawn, MorphShapes placed at a new ratio meet shape tests at it (ShapeObject.blending).
    framePassed();
    // Not drawn until it is all drawn: a render that throws leaves no frame to keep.
    this.drawnRoot = null;
    // Nothing to draw into while the context is lost, and nothing walked: what changed meanwhile
    // is drawn once it is back. Nor while a backend that gave up on a frame before the browser
    // said the context was lost waits to see whether it was (WebGLBackend.resume).
    if (this.backend.lost) {
      return;
    }

    if (this.backend.stale) {
      if (!this.backend.resume()) {
        return;
      }

      // Drawing on with the context it has: the outputs the frame given up on was to keep were
      // never all drawn, and are drawn again.
      this.keeps.lost();
      this.spans.drop();
    }

    // The drawing buffer, which a browser may hold smaller than the canvas asks for.
    const target = this.target;
    target.width = this.backend.targetWidth;
    target.height = this.backend.targetHeight;
    target.scale = this.scale * this.resolution;
    target.resolution = this.resolution;
    // A pixel of the screen, where the host says what that is (screenScale).
    target.pixel = this.screenScale ? target.scale / this.screenScale : 1;
    // Where each screen pixel is drawn as samples a side that the host averages, as the test page
    // draws Flash's grid, filters run at the screen's pixels, as Flash filters a pixel once covered:
    // each layer halved to them first, as a draw into a bitmap is (planChain). Filtered at the
    // samples and averaged, an alpha offset after a glow filled a corner pixel's clear samples
    // black where Flash's pixel took the glow's colour, 23 a channel off.
    const pixel = target.pixel;
    target.filterPixel =
      this.scale === this.screenScale &&
      (this.scale === 1 || !this.webgl) &&
      pixel > 1 &&
      Number.isInteger(Math.log2(pixel)) &&
      target.width % pixel === 0 &&
      target.height % pixel === 0
        ? pixel
        : 1;
    // A unit's texels as the filters read them, at the pixels they run at.
    target.resolution = this.resolution / target.filterPixel;
    // Kept outputs follow the same flags as spans. Another view may have
    // cleared them, even where the scale, smoothing and hairlines agree.
    if (
      this.spans.superseded ||
      target.scale !== this.keptScale ||
      this.stageQuality !== this.keptQuality ||
      this.screenScale !== this.keptScreen
    ) {
      this.keptScale = target.scale;
      this.keptQuality = this.stageQuality;
      this.keptScreen = this.screenScale;
      this.keptGeneration++;
    }

    // The lists the frame before wrote kept for its spans, this frame's written into others.
    const spans = this.spans;
    let top = root;
    while (top.parent) {
      top = top.parent;
    }

    this.walkedTop = top;
    const free = spans.begin(this.scene, this.rows, this.keptGeneration, top);
    this.scene = free.scene;
    this.rows = free.rows;

    this.scene.reset();
    this.rows.reset();
    this.filters.reset();

    // The outlines' store started again between frames, before it fills: not in a walk, where the
    // quads drawn before would name runs it let go of (text/saffron.ts, allowResets).
    if (saffronStore.used > MOST * 0.75) {
      resetSegments();
    }

    allowResets(false);
    this.checking = 0;
    try {
      this.walkFrom(root);
    } finally {
      allowResets(true);
    }

    spans.end(this.scene, this.geometries, this.textures);
    if (this.highlight) {
      drawHighlight(this, this.highlight);
    }

    measureLayers(this.scene, this.rows, this.geometries, target);
    this.filterLayers.noteKept(this.scene);
    this.frames++;
    plan(this.scene, this.transparent ? 0 : (0xff000000 | this.background) >>> 0, this.commands);
    this.uploadOutlines();
    this.backend.execute(
      this.commands,
      this.scene,
      this.rows,
      this.geometries,
      this.textures,
      this.filters,
      this.keeps,
      target,
    );
    this.ageRegistries();

    // The walk has found each bitmap's scale and its stage commands have run. Capture the
    // art now, while it still shows the frame the SWF drew into the bitmap.
    if (this.displayBitmaps) {
      // Offscreen draws bind their own framebuffer. Leave the presented stage available to read.
      const state = this.webgl?.state;
      const presented = state?.boundFramebuffer;
      try {
        this.displayBitmaps.frame();
      } finally {
        if (presented !== undefined) {
          state?.bindFramebuffer(presented);
        }
      }
    }

    this.drawnRoot = root;
    this.drawnQuality = this.stageQuality;
    this.inputsInto(this.drawnInputs);
  }

  /**
   * A frame played without a stage render. A ramp slot can be reused in
   * place once it ages, even while the old span's handles are still live.
   */
  endFrame(): void {
    this.spans.drop();
    this.ageRegistries();
  }

  private ageRegistries(): void {
    this.geometries.endFrame();
    this.parts.endFrame();
    this.textures.endFrame();
    this.textItems.endDraw();
    this.keeps.endFrame();
  }

  /**
   * @internal `o` walked (walk.ts, walkObject). Every walk of an object comes
   * through here, its children's too, as the census counts its calls; and
   * the modules walk.ts imports walk back in by it without importing walk.ts.
   */
  walk(o: DisplayObject, tint: ColorTransform | null, hidden: boolean): void {
    walkObject(this, o, tint, hidden);
  }

  /**
   * @internal `o`'s span `s` of the frame before taken in place of its walk
   * (span-walk.ts, takeSpan): a method, as tests count its calls.
   */
  copySpan(o: DisplayObject, s: ObjectSpan, tint: ColorTransform | null): void {
    takeSpan(this, o, s, tint);
  }

  /** @internal `o` walked from the stage's origin, untinted; the stage's, moved by its viewport. */
  walkFrom(o: DisplayObject): void {
    this.walkDepth = 0;
    this.places.set(UNIT_PLACE);
    contextAt(this, 0).frame = -1;
    if (!this.drawRoot) {
      this.places[4] = -this.viewX;
      this.places[5] = -this.viewY;
      this.spans.root(this.viewX, this.viewY, contextAt(this, 0));
    }

    this.walk(o, null, false);
  }

  /** @internal `o` walked and planned alone (drawAlone): a method, as a test counts its calls. */
  planAlone(o: DisplayObject): void {
    this.scene.reset();
    this.rows.reset();
    this.filters.reset();
    this.walkFrom(o);
    measureLayers(this.scene, this.rows, this.geometries, this.target);
    plan(this.scene, 0, this.commands);
  }

  /** @internal What advanced text's quads name of the outlines' store, uploaded. */
  uploadOutlines(): void {
    this.backend.uploadOutlines(saffronStore.data, saffronStore.used, saffronStore.epoch);
  }

  /**
   * `o` drawn alone, as BitmapData.draw takes a display object, through `m`
   * into a `width` by `height` bitmap, read back as premultiplied ARGB: at
   * `samples` a side and averaged, as Flash covers edges (4 at its high
   * quality). Built at the draw's own
   * scale, a hairline a pixel of the bitmap, then drawn `samples` times
   * larger, device text at that many units a pixel, filters at the
   * bitmap's own pixels (drawAlone); no flag of any object is cleared, nor
   * an output kept, which are the stage's.
   */
  snapshot(
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    width: number,
    height: number,
    samples = 4,
  ): Uint32Array {
    return takeSnapshot(this, o, m, width, height, samples);
  }

  /** A CPU-only drawer's plain source-over draw, sharing the snapshot's walk and plan. */
  drawOver(
    cpu: BitmapBackend,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    width: number,
    height: number,
    samples: number,
    output: BitmapOutput,
  ): void {
    const pixels = drawAlone(this, o, m, width, height, samples, (n) =>
      runCpu(this, cpu, width, height, n, output),
    );
    if (pixels) {
      output.complete(pixels, width, height);
    }
  }

  /**
   * `o` drawn as `snapshot` draws it, then composited source over into
   * `store` at (x, y). The automatic drawer can composite it on the CPU.
   * On the GPU it stays in the store's texture till a script reads the
   * pixels (Paints). Not for a store too large for a
   * texture, nor an opaque one holding alpha, whose pixels read two ways
   * (BitmapStore.holdsAlpha); false, having drawn nothing, for those.
   */
  drawInto(
    store: BitmapStore,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
  ): boolean {
    return drawStore(this, store, o, m, x, y, width, height, samples, null);
  }

  /**
   * `o` drawn as `drawInto` draws it, tinted by `ct` as BitmapData.draw's
   * colour transform tints it before it is composited. On the GPU it stays
   * there, as `drawInto`'s does: a draw only shown, as an icon drawn tinted
   * into a bitmap is, is never read back, where a snapshot's would be
   * however small. False, having drawn nothing, where `drawInto` is, and
   * for a tint the GPU cannot draw exactly, which the snapshot takes.
   */
  drawTinted(
    store: BitmapStore,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    ct: ColorTransformValues,
  ): boolean {
    return drawStore(this, store, o, m, x, y, width, height, samples, ct);
  }

  /**
   * `o` drawn as `drawInto` draws it, tinted by `ct` where given, then
   * composited in blend mode `blend` on the GPU, byte for byte as
   * BitmapData.draw composites a snapshot on the CPU, where it stays as
   * `drawInto`'s does. False, having drawn nothing, where `drawTinted` is,
   * for erase and alpha into an opaque store, which leave it alpha
   * (BitmapStore.holdsAlpha), and where the automatic drawer would
   * sooner have a snapshot, as a script reads it (DrawChoice.leavesBlended).
   */
  drawBlended(
    store: BitmapStore,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    ct: ColorTransformValues | null,
    blend: string,
  ): boolean {
    return blendStore(this, store, o, m, x, y, width, height, samples, ct, blend);
  }

  /** The CPU composited a snapshot in a blend mode (Drawer's `snapshotComposited`). */
  snapshotComposited(pixels: number, ms: number): void {
    this.paints.choice?.snapshotComposited(pixels, ms);
  }

  /** Whether draws into stores are followed (Drawer's `displayDraws`): under `bitmapResolution: "display"`. */
  get displayDraws(): boolean {
    return this.displayBitmaps !== null;
  }

  /** A draw into `store` done, followed to show it at the display's resolution (DisplayBitmaps). */
  drawn(
    store: BitmapStore,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    plain: boolean,
    before: number,
    solid: number | null,
  ): void {
    this.displayBitmaps?.drawn(store, o, m, x, y, width, height, samples, plain, before, solid);
  }

  /** The bytes of texture the stores shown at the display's resolution take, and how many they are, which a page may check. */
  get displayBitmapBytes(): number {
    return this.displayBitmaps?.heldBytes ?? 0;
  }

  get displayBitmapCount(): number {
    return this.displayBitmaps?.heldCount ?? 0;
  }

  /**
   * What a pass of its own, BitmapData.draw's or a 3D object's bitmap's,
   * swaps out of the walk, for it to be put back (restorePass).
   * @internal
   */
  passState(): PassState {
    return {
      scene: this.scene,
      rows: this.rows,
      filters: this.filters,
      commands: this.commands,
      target: this.target,
      scale: this.scale,
      filterUnits: this.filterUnits,
      resolution: this.resolution,
      screenScale: this.screenScale,
      drawRoot: this.drawRoot,
      drawMatrix: this.drawMatrix,
      snapshotting: this.snapshotting,
      walkDepth: this.walkDepth,
      sliceOwner: this.sliceOwner,
      ownerSlice: this.ownerSlice,
    };
  }

  /** @internal */
  restorePass(s: PassState): void {
    this.scene = s.scene;
    this.rows = s.rows;
    this.filters = s.filters;
    this.commands = s.commands;
    this.target = s.target;
    this.scale = s.scale;
    this.filterUnits = s.filterUnits;
    this.resolution = s.resolution;
    this.screenScale = s.screenScale;
    this.drawRoot = s.drawRoot;
    this.drawMatrix = s.drawMatrix;
    this.snapshotting = s.snapshotting;
    this.walkDepth = s.walkDepth;
    this.sliceOwner = s.sliceOwner;
    this.ownerSlice = s.ownerSlice;
  }

  /**
   * The mouse, touches and wheel on the canvas to `player`'s stage
   * (pointer.ts); what undoes it. Throws for a view with no canvas.
   */
  bindPointer(player: Player): () => void {
    // The stage the canvas shows, read as each event comes: the host may zoom the view.
    const view = this;
    const canvas = this.canvas;
    return bindCanvasPointer(canvas, player, {
      get bounds() {
        const k = view.scale * view.resolution;
        return {
          x: view.viewX,
          y: view.viewY,
          width: canvas.width / k,
          height: canvas.height / k,
        };
      },
    });
  }

  /**
   * What the view made let go of: its backend, which loses the WebGL
   * context with it where the canvas is its own, and its tessellator.
   */
  destroy(): void {
    this.destroyed = true;
    this.paints.choice?.cache.clear();
    this.displayBitmaps?.destroy();
    this.companion?.destroy();
    this.backend.destroy();
    this.parts.destroy();
    this.releaseOutlines();
    this.ownTessellator?.dispose();
  }
}
