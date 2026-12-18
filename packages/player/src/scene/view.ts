// The renderer as the player drives it (docs/renderer.md): a view that
// walks the display list into a scene list and its rows, and has
// @swf2es/render plan it and a backend draw it: WebGL 2 on a canvas of the
// view's, unless it is given another.
import { type ColorTransform, IDENTITY, type Matrix } from "@swf2es/format";
import { Tessellator } from "@swf2es/native/render";
import {
  ALPHA_MASK,
  type Backend,
  BLEND,
  BLEND_NAMES,
  blendsDirect,
  CLAMP,
  Commands,
  DRAW,
  FILL_SHADER,
  Filters,
  firstDifference,
  Geometries,
  KERNEL,
  type KeepHandle,
  Keeps,
  LAYER,
  measureLayers,
  NO_WHOLE,
  NORMAL,
  PLANE,
  plan,
  RADIAL_FILL,
  Rows,
  SceneList,
  SHADED,
  SMOOTH,
  type Span,
  spanDifference,
  Textures,
  type Tint,
  WHOLE_ALIASED,
  WHOLE_SMOOTH,
} from "@swf2es/render";
import { WebGLBackend } from "@swf2es/render/webgl";
import { argbOf, type BitmapStore, noticesRead } from "../bitmap/bitmap.js";
import type { ColorTransformValues } from "../bitmap/composite.js";
import type { BitmapOutput } from "../bitmap/output.js";
import { BitmapObject } from "../display/bitmapobject.js";
import { concatColorInto, IDENTITY_COLOR, sameColor } from "../display/color.js";
import { Container } from "../display/container.js";
import {
  blendsBelow,
  CLEAN,
  type DisplayObject,
  LOCAL_MATRIX,
  pickWork,
} from "../display/displayobject.js";
import { concat, invert, shifted } from "../display/geometry.js";
import { leastEntry, transformsStops } from "../display/gradients.js";
import { bitmapScale, drawnRect, outsideMaskMap, placeQuad } from "../display/plane.js";
import { type Slice, sliceDrawn, sliceLayers } from "../display/scale9.js";
import { cached, framePassed, ShapeObject } from "../display/shapeobject.js";
import { facing, type GradientFill } from "../display/shapes.js";
import { type Linear, settledStretch, stretchOf } from "../display/stretch.js";
import { TextLineObject } from "../display/textline.js";
import { StaticTextObject, settleFits, TextObject } from "../display/textobjects.js";
import { VideoObject } from "../display/videoobject.js";
import { Clips } from "../display/walk.js";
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
import { DisplayBitmaps, type Shown, texelsOf } from "./display-bitmaps.js";
import type { FillTessellator } from "./fills.js";
import { FilterLayers, type KeptOutput } from "./filter-layers.js";
import { undrawnFilter } from "./filters.js";
import { syncHidden } from "./hidden.js";
import { LineCache, type LinePiece } from "./lines.js";
import { Masks } from "./masks.js";
import { Paints, paintSampler } from "./paints.js";
import { Parts } from "./parts.js";
import { Planes, planeUnchanged } from "./planes.js";
import { bindCanvasPointer } from "./pointer.js";
import { Positions } from "./positions.js";
import { type PartPaint, unsupported } from "./shapes.js";
import { type Context, clean, type ObjectSpan, Spans } from "./spans.js";
import { StaleShapes } from "./stale-shapes.js";
import {
  clearOmissions,
  deviceTextResolution,
  fieldItems,
  staticItems,
  type TextOmissions,
} from "./text.js";
import { placedRowAt, TextItems } from "./text-items.js";
import { Videos } from "./videos.js";

/** A second backend for bitmap draws. The GPU still owns the stage and registry lists. */
interface BitmapBackend {
  readonly drainsRegistries: boolean;
  readonly filteredRects: readonly number[];
  dropTexture(id: number): void;
  uploadOutlines: Backend["uploadOutlines"];
  trySnapshotArgb(
    ...args: [...Parameters<NonNullable<Backend["snapshotArgb"]>>, BitmapOutput?]
  ): Uint32Array | null;
  destroy(): void;
}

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

/** What an object's span is as its walk begins (RenderView.spanBegun). */
const STANDING = 1;
const TAKEN = 2;

/** No transform, where a walk starts. */
const UNIT_PLACE = [1, 0, 0, 1, 0, 0];

/** The numbers a render draws from besides its root and quality (RenderView.inputsInto). */
const INPUTS = 18;

/** The focus's rectangle's width in screen pixels, inside its object's bounds, and its colour. */
const HIGHLIGHT_WIDTH = 3;
const HIGHLIGHT_COLOR = { rMul: 1, gMul: 1, bMul: 0, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };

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
  private resolution: number;
  private width: number;
  private height: number;
  private stageQuality = "HIGH";
  private backend: Backend;
  private companion: BitmapBackend | null = null;
  /**
   * For an automatic WebGL view, resolves when the CPU drawer is installed.
   * Until then and on failure (false) draws stay on WebGL. Null otherwise.
   */
  readonly drawerReady: Promise<boolean> | null = null;
  private destroyed = false;
  /** A frame played, to let an idle CPU backend give its memory back. */
  frame?: () => void;
  /** The backend where it is WebGL's on a canvas, as by default; null for another. */
  private webgl: WebGLBackend | null;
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
  private scene = new SceneList();
  private rows = new Rows();
  private readonly geometries = new Geometries();
  private readonly textures = new Textures();
  private readonly videos = new Videos(this.textures);
  private commands = new Commands();
  private filters = new Filters();
  private readonly lineCache: LineCache;
  private readonly parts: Parts;
  private readonly paints = new Paints(this.textures, {
    read: (id, width, height) => this.backend.readTexture(id, width, height),
    fill: (id, r, pixel) =>
      this.backend.fillTexture(this.textures, id, r.x, r.y, r.width, r.height, pixel),
    copy: (from, r, to, dx, dy) =>
      this.backend.copyTexture(this.textures, from, r.x, r.y, r.width, r.height, to, dx, dy),
  });
  private readonly staleShapes = new StaleShapes();
  private readonly textItems: TextItems;
  private readonly advancedTexts: AdvancedTexts;
  private readonly masks: Masks;
  private readonly filterLayers: FilterLayers;
  private readonly planes: Planes;
  /** The outlines' store kept while the view is (text/saffron.ts, holdSegments), let go of with it. */
  private readonly releaseOutlines = holdSegments();
  /** The walk's depth, and a colour transform a depth, which a concatenation there is made in. */
  private walkDepth = 0;
  /** Each depth's transform on the stage, a b c d tx ty, which its children are placed under. */
  private places = new Float64Array(6 * 64);
  /** A Bitmap's placement moved onto whole pixels (wholePixels). */
  private moved = new Float64Array(6);
  /** What turns and mirrors stretched lines into place (stretchRow), its row made from it. */
  private readonly turn = new Float64Array(6);
  /** The line cache's key for a layer's lines (LineCache.take). */
  private readonly lineKey = new Float64Array(5);
  /** What a text's items leave out, filled again for each text the walk draws. */
  private readonly omitted: TextOmissions = {
    advanced: false,
    clip: null,
    clipFrom: 0,
    clipTo: 0,
  };
  private readonly colorSlots: ColorTransform[] = [];
  /** The sliced owner whose children are walked now, its slice, and its parent's linear transform. */
  private sliceOwner: DisplayObject | null = null;
  private ownerSlice: Slice | null = null;
  private ownerParent: number[] = [1, 0, 0, 1];
  /**
   * The object the blend layer being walked holds alone, at the end of its
   * chain of only children (soleChild): a part of several fills it draws
   * may be drawn without the layer, as if the blend were its own.
   */
  private soleBlended: DisplayObject | null = null;
  /** The outputs kept: filtered objects' (FilterLayers) and 3D objects' bitmaps (Planes). */
  private readonly keeps = new Keeps();
  /** Moves on as what every kept output was made at changes: the scale, the stage's quality. */
  private keptGeneration = 0;
  private keptUndrawn = 0;
  private keptScale = 0;
  private keptQuality = "";
  private keptScreen: number | null = null;
  /** The stage's frames drawn. */
  private frames = 0;
  /** Where a frame is drawn, filled in as it is. */
  private target = {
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
   */
  private drawRoot: DisplayObject | null = null;
  /**
   * Whether the walk is BitmapData.draw's, which leaves the objects' flags
   * for the stage's frame; a 3D object's pass in the frame clears them, as
   * the frame's walk would.
   */
  private snapshotting = false;
  /** The top of the display list the last render walked: the stage, for what is on it. */
  private walkedTop: DisplayObject | null = null;
  /** The stores shown at display resolution, under RenderViewOptions' `bitmapResolution`; null without. */
  private readonly displayBitmaps: DisplayBitmaps | null;
  /**
   * The filters' units a pixel of what they run on, where not the scale: a
   * 3D object's bitmap's texels, and 1 in a draw into a bitmap at a texel a
   * pixel, whose filters run at the bitmap's pixels (drawAlone).
   */
  private filterUnits: number | null = null;
  private drawMatrix: Matrix = IDENTITY;
  /**
   * The alpha mask drawn for what it masks (drawAlphaMask), which the walk
   * places where it stands on the stage and draws though it is a mask.
   */
  private placedAlphaMask: DisplayObject | null = null;
  /**
   * Whether an alpha mask's objects are walked, whose flags their own place
   * on the list may have cleared first: their filters run anew, keeping no
   * output, as nothing would say when one changed.
   */
  private inAlphaMask = false;
  /** An object's transform's linear part, made its stretch in place (stretchOf). */
  private readonly stretchScratch: Linear = [0, 0, 0, 0];
  /**
   * What the last render drew from, which `unchanged` compares: its root,
   * null before one and once the context came back; its quality; and its
   * other inputs, with room to read them again.
   */
  private drawnRoot: DisplayObject | null = null;
  private positions: Positions | null = null;
  private drawnQuality = "";
  private readonly drawnInputs = new Float64Array(INPUTS);
  private readonly nowInputs = new Float64Array(INPUTS);
  /** What BitmapData.draw's passes write (drawAlone), apart from the stage's. */
  private readonly drawScene = new SceneList();
  private readonly drawRows = new Rows();
  /** The stage's objects' spans of the scene list, which a frame takes unchanged subtrees' from. */
  private readonly spans = new Spans();
  /** Whether each span taken is checked against a walk of its object (`checked`). */
  private readonly checked: boolean;
  /**
   * What the walk met that a span does not follow, counted as it is met: an
   * object's span stands for it only where its walk counted none (plain).
   */
  private unkept = 0;
  /** The last draw into a store, which a plain draw repeating it keeps (drawStore). */
  private readonly lastDraw = {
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
   */
  private readonly contexts: Context[] = [];
  /** The walks of objects whose spans were taken under way, which check them (copySpan). */
  private checking = 0;
  /**
   * The objects such a walk walked, in order, and the entry and row each
   * began at: the first difference is told as the deepest object's whose
   * own draws or rows it is in.
   */
  private readonly checkedObjects: DisplayObject[] = [];
  private readonly checkedFirsts: number[] = [];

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
                this.drawTexels(o, m, x, y, width, height, samples, zoom, id, opaque, margin),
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
            const { backend, choice, frame } = automatic(this.backend.textureLimit);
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
   */
  private get smoothing(): boolean {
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

  /** The stage's point the canvas's corner shows (setViewport). */
  private viewX = 0;
  private viewY = 0;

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
      this.drawHighlight(this.highlight);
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
   * The focus's rectangle, last, over all: four yellow bars inside the
   * frame, each three screen pixels wide, as a hairline is one (Flash's
   * stays that wide on a stage shown larger), on the walk's top level.
   */
  private drawHighlight(frame: FocusHighlight): void {
    const pixel = 1 / (this.screenScale ?? this.scale * this.resolution);
    const across = Math.min(HIGHLIGHT_WIDTH * pixel, (frame.xMax - frame.xMin) / 2);
    const down = Math.min(HIGHLIGHT_WIDTH * pixel, (frame.yMax - frame.yMin) / 2);
    const top = frame.yMin + down;
    const bottom = frame.yMax - down;
    this.highlightBar(frame.xMin, frame.yMin, frame.xMax, top);
    this.highlightBar(frame.xMin, bottom, frame.xMax, frame.yMax);
    this.highlightBar(frame.xMin, top, frame.xMin + across, bottom);
    this.highlightBar(frame.xMax - across, top, frame.xMax, bottom);
  }

  private highlightBar(left: number, top: number, right: number, bottom: number): void {
    if (right <= left || bottom <= top) {
      return;
    }

    const quad = this.parts.unitQuad();
    this.geometries.use(quad.id);
    const row = this.rows.add(
      right - left,
      0,
      0,
      bottom - top,
      left - this.viewX,
      top - this.viewY,
      HIGHLIGHT_COLOR,
    );
    this.scene.draw(quad.id, row, NORMAL);
  }

  /**
   * `o` and what is in it, under its parent's transform on the stage (a b
   * c d tx ty) and colour transform. Masks are walked but not drawn, nor
   * what is hidden; every object's flags are cleared, as the player
   * expects of a renderer.
   */
  private walk(o: DisplayObject, tint: ColorTransform | null, hidden: boolean): void {
    if (hidden) {
      syncHidden(o, this.snapshotting);
      return;
    }

    // What it is, asked once: instanceof is among the dearest of the walk's checks.
    const isContainer = o instanceof Container;
    const isShape = !isContainer && o instanceof ShapeObject;
    const isOther = !isContainer && !isShape;

    // Where its span begins, and its span of the frame before taken instead of a walk where that
    // stands for it (Spans): counted unkept unless plain.
    const first = this.scene.length;
    const rowsFirst = this.rows.count;
    const unkept = this.unkept;
    const standing = this.spanBegun(o, tint, isContainer, isShape, first, rowsFirst);
    if (standing === TAKEN) {
      return;
    }

    // Its parent's transform from the stack of them, where its own goes for its children: numbers
    // a recursive call passed were boxed, six an object on every frame.
    const depth = this.walkDepth++;
    let places = this.places;
    const at = depth * 6;
    const pa = places[at];
    const pb = places[at + 1];
    const pc = places[at + 2];
    const pd = places[at + 3];
    const ptx = places[at + 4];
    const pty = places[at + 5];
    const root = o === this.drawRoot;
    // An alpha mask drawn for what it masks is placed by its parent's slot alone (drawAlphaMask).
    const placing = o === this.placedAlphaMask;
    let m = root ? this.drawMatrix : placing ? IDENTITY : o.scroll ? o.flatPlaced : o[LOCAL_MATRIX];
    // Only the stage walk's stack changes. Picking, scripts and draws into
    // BitmapData always see the real matrices. A layer that spanBegun ruled
    // out for reuse can still move as a unit if it has no children.
    if (
      this.positions &&
      o.visible &&
      this.spanContext() &&
      (this.unkept === unkept || movableLayer(o, isShape))
    ) {
      const midpoint = this.positions.sample(o, pa, pb, pc, pd);
      if (midpoint) {
        m = midpoint;
        // Neither this draw nor an ancestor's span can replay a halfway placement.
        this.unkept++;
      }
    }

    const a = pa * m.a + pc * m.b;
    const b = pb * m.a + pd * m.b;
    const c = pa * m.c + pc * m.d;
    const d = pb * m.c + pd * m.d;
    const tx = pa * m.tx + pc * m.ty + ptx;
    const ty = pb * m.tx + pd * m.ty + pty;

    // Its own after its parent's, where its rows and its children read it.
    if (at + 12 > places.length) {
      const grown = new Float64Array(places.length * 2);
      grown.set(places);
      this.places = grown;
      places = grown;
    }

    places[at + 6] = a;
    places[at + 7] = b;
    places[at + 8] = c;
    places[at + 9] = d;
    places[at + 10] = tx;
    places[at + 11] = ty;

    if (!hidden && o.visible) {
      noteUnsupported(o);
    }

    // What BitmapData.draw takes is drawn though hidden, or a mask.
    hidden ||= !root && !placing && (!o.visible || o.maskOf !== null || o.clipDepth > 0);

    // BitmapData.draw takes its object without its own colour transform, as adl draws it.
    const own = root ? null : o.colorTransform;
    // Into a slot of its depth's, which its subtree's walk alone reads: rows copy what they take.
    let color = own ? (tint ? this.concatAt(depth, tint, own) : own) : tint;
    // Its mask, drawn where it stands on the stage, then its scroll's rectangle, clip all it draws;
    // a 3D mask, or one inside what it masks, masks nothing in Flash. A script's mask on the display
    // list masks by its alpha where both are cached as bitmaps, as adl draws it (the `alpha-masks`
    // case): what it masks drawn as a layer, the mask's own layer composited onto it by its alpha
    // (drawAlphaMask). A timeline's masks clip by their shapes, cached or not (`alpha-masks-avm1`).
    // One met while an alpha mask is drawn clips by its shape: two masks each holding what the other
    // masks would otherwise draw each other without end.
    let clipped = false;
    let alphaMask: DisplayObject | null = null;
    let stencil: DisplayObject | null = null;
    // A 3D object's content is drawn into its bitmap (drawPlane), which a 2D mask clips there, in
    // its pass, not its quad on the stage.
    const plane = !hidden && !root && o.space !== null;
    if (!hidden && !plane && o.mask) {
      const mask = !o.maskOf && !o.mask.encloses(o) && !o.mask.space ? o.mask : null;
      if (mask?.parent && !this.inAlphaMask && cached(o) && cached(mask)) {
        alphaMask = mask;
      } else if (mask) {
        stencil = mask;
      } else {
        unsupported.masks++;
      }
    }

    // A blend mode draws it as a layer, composited onto what is below in its mode. An explicit
    // layer with children colours their combined pixels, its own fills with them, which then take
    // no colour of their own; without children, it colours each fill.
    // A layer of no children is its fills, drawn as normal; a mode it has no blend for (a Pixel
    // Bender shader's) is drawn as normal, and counted.
    // BitmapData.draw takes its object with no blend mode, as with no transform or colour.
    // A blend shader's mode names its kernel's chain of the frame's filters; "shader" with none is
    // normal. A filtered object blends as the bitmap Flash keeps of it, over its whole rectangle.
    const shading = !root && !hidden && o.blendMode === "shader";
    const named = shading
      ? o.blendShader
        ? KERNEL +
          this.filterLayers.kernelChain(
            o.blendShader,
            this.filters,
            BLEND,
            !plane && o.filters.length > 0,
          )
        : NORMAL
      : root
        ? NORMAL
        : BLEND_NAMES.indexOf(o.blendMode);
    if (named < 0 && !hidden) {
      unsupported.blendModes++;
    }

    const childful = isContainer && (o as Container).children.length > 0;
    // A 3D object's layer is its bitmap already.
    const mode = hidden || named < 0 || (named === LAYER && (!childful || plane)) ? NORMAL : named;
    // Its filters draw it as a layer too, which they run over before its blend: adl filters the
    // object, then blends what they make, in its colour from the stage down, as a bitmap of it. The
    // 9-slice grid that reshapes what it draws itself (display/scale9.ts): its own, sliced as its
    // morphs take their new ratios, so that its bounds are this frame's; or, for a Shape, its
    // owner's, kept as the owner's children are walked, unless it is filtered, which adl draws as a
    // bitmap of it, stretched whole (sliceFor). Masks are hidden, and draw unsliced; so does what
    // BitmapData.draw takes, its Shapes by its grid too, which draws with no transform of its own.
    const ownSlice = !hidden && o.scale9Grid && !root ? sliceDrawn(o) : null;
    const slice =
      ownSlice ??
      (!hidden &&
      isShape &&
      o.parent !== null &&
      o.parent === this.sliceOwner &&
      o.filters.length === 0
        ? this.ownerSlice
        : null);
    // A 3D object's content is drawn in its own space into a bitmap, which its quad then places in
    // perspective (drawPlane); its filters run in the bitmap, its blend on the quad.
    // Its transform to the target in stage pixels, a draw's at the zoom it is drawn at.
    const toPixels = this.drawRoot !== null ? 1 / (this.screenScale ?? 1) : 1;
    let filtering =
      hidden || plane || o.filters.length === 0
        ? null
        : this.filterLayers.filterPlan(
            o,
            this.filterUnits,
            this.scale,
            this.drawRoot !== null,
            a * toPixels,
            b * toPixels,
            c * toPixels,
            d * toPixels,
            this.target.scale / (this.target.filterPixel ?? 1),
          );
    if (filtering && !this.webgl && !this.drawRoot) {
      filtering = this.filterLayers.forCpuStage(
        o,
        filtering,
        this.target,
        this.backend.textureLimit,
      );
    }

    // Its colour, which a 3D object's bitmap takes, all above it drawn into it.
    const full = color;
    // A ShaderFilter's kernel runs over Flash's bitmap of the object, of whole pixels.
    const whole = !filtering?.whole
      ? NO_WHOLE
      : this.stageQuality === "LOW"
        ? WHOLE_ALIASED
        : WHOLE_SMOOTH;
    let layerRow = -1;
    let layer = -1;
    // A blend over what Flash keeps a bitmap of, it or the chain of only children it holds, where
    // that is fills that meet: Flash blends the bitmap as one picture, which the fills drawn
    // straight onto what is below would not be, each blended by what it covers
    // (WebGLBackend.blendDirect, SceneList.groups). One fill or a bitmap draws alike either way.
    const grouped = !hidden && blendsDirect(mode) && cachedChain(o) && severalFills(o);
    let drawnFrom = 0;
    let output: KeptOutput | null = null;
    let scriptMasks = 0;
    let undrawnBefore = 0;
    // Its mask clips what its filters run on, inside their layer, as adl masks a filtered object
    // before it filters it, by its shape or by its alpha alike: their bitmap is the masked object,
    // padded, and a glow follows the masked outline, past the mask. Unfiltered, a mask clipping by
    // its shape clips all the object draws, from outside its layer.
    const stencilPlace = stencil ? this.placedMask(stencil) : null;
    if (stencil && !filtering) {
      this.pushMask(stencil, stencilPlace as Matrix);
      clipped = true;
    }

    // What an alpha mask masks, filtered, is a layer of its own in the filters' (drawAlphaMask).
    const wrapped = alphaMask !== null && filtering !== null;
    const filterMask = filtering ? (stencil ?? alphaMask) : null;
    const filterMaskPlace =
      stencilPlace ?? (alphaMask && filtering ? this.placedMask(alphaMask) : null);

    // A clip cached as a bitmap blends what it holds in a mode with its bitmap, not with what is
    // below it, as Flash draws them into the bitmap: drawn as a layer of its own where it holds
    // one, as a filtered one is, its colour still on each fill, as adl colours them.
    const isolated =
      mode === NORMAL &&
      !hidden &&
      !filtering &&
      !alphaMask &&
      !root &&
      !plane &&
      childful &&
      o.cachedAsBitmap &&
      o.blendsWithin > (blendsBelow(o.blendMode) ? 1 : 0);
    if (mode !== NORMAL || filtering || alphaMask || isolated) {
      if (mode === LAYER || filtering) {
        layerRow = color ? this.rows.add(1, 0, 0, 1, 0, 0, color) : -1;
        color = null;
      }

      // What its filters made last, where nothing they ran on changed: composited again where it
      // moved to, and all in it walked hidden, as Flash draws a filtered object's bitmap again.
      // A blend shader's layer is composited anew each frame: a kept one's mode is a byte.
      output =
        filtering && !this.drawRoot && mode < KERNEL && !this.inAlphaMask
          ? this.filterLayers.keptOutput(
              o,
              filtering,
              slice?.key ?? "",
              this.places,
              at + 6,
              this.target,
              this.frames,
              this.keptGeneration,
              whole,
              filterMask,
              filterMaskPlace,
              wrapped,
            )
          : null;
      if (output?.reused) {
        this.keptUndrawn += output.undrawnTexts;
        const k = output.handle as KeepHandle;
        const rect = this.filterLayers.keptRect;
        this.scene.keptLayer(
          k.id,
          mode,
          layerRow,
          rect[0],
          rect[1],
          rect[2],
          rect[3],
          output.solid,
        );
        this.keeps.use(k.id);
        hidden = true;
      } else {
        // Over the rectangle of what is drawn in it, which measureLayers finds; its padding is set
        // once its filters are fitted to that.
        drawnFrom = this.scene.length;
        undrawnBefore = this.undrawnTexts;
        scriptMasks = this.positions?.masks ?? 0;
        const keep = output?.keeping ? (output.handle as KeepHandle).id : -1;
        // Flash draws a blend layer's pixels that nothing in it covers as an object blended onto
        // them is, but not a filter's, an alpha mask's or a cached bitmap's (SceneList.fresh).
        const fresh = !filtering && !alphaMask && !grouped && !cached(o) && mode < KERNEL;
        layer = this.scene.layerBegin(filtering ? 0 : -1, keep, whole, grouped, fresh);
        if (stencil && filtering) {
          this.pushMask(stencil, stencilPlace as Matrix);
          clipped = true;
        } else if (wrapped) {
          this.scene.layerBegin();
        }
      }
    }

    // Drawn in its pass, which walked all in it, its flags cleared: walked here no further. Else
    // walked hidden, to clear them. What it holds is drawn into its bitmap, never straight onto
    // what is below a blend around it (soleBlended).
    const sole = this.soleBlended;
    this.soleBlended = plane ? null : sole;
    const passed = plane && this.drawPlane(o, full, pa, pb, pc, pd, ptx, pty);
    this.soleBlended = sole;
    hidden ||= plane;

    // Its scroll's rectangle clips what it draws, inside its layer.
    const r = hidden ? null : o.scroll;
    if (r) {
      // A rectangle of no size clips everything, as an empty one does.
      const width = Math.max(0, r.xMax - r.xMin);
      const height = Math.max(0, r.yMax - r.yMin);
      const first = this.masks.maskBegin(this.scene);
      this.masks.rectMask(
        this.scene,
        this.rows,
        this.places,
        at + 6,
        r.xMin,
        r.yMin,
        width,
        height,
      );
      this.masks.maskUse(this.scene, first);
    }

    // A shape takes a morph's new ratio as it is drawn, which its bounds and hit tests follow; one
    // whose bitmap cache Flash shows stale draws what that shows (staleShape).
    const shape = isShape
      ? this.staleShapes.staleShape(
          o as ShapeObject,
          hidden,
          this.snapshotting,
          this.places,
          at + 6,
        )
      : null;
    // adl culls drawTriangles' triangles as they turn on the screen, or in a BitmapData's draw.
    const version = o.drawing ? o.drawing.version : 0;
    const drawn = o.drawing
      ? facing(o.drawing.layers, a * d - b * c < 0, version)
      : (shape?.layers ?? null);
    const layers =
      hidden || !drawn
        ? null
        : slice
          ? sliceLayers(drawn, slice, ownSlice ? null : o.placed, version)
          : drawn;
    if (o.drawing && layers) {
      this.parts.dropUndrawn(o, layers, version);
    }

    // A sliced line keeps the width it has in its owner's parent's space, as adl's does, times a
    // Shape child's own scale; made as a stroked layer first needs it.
    let lineBy: number[] | null = null;
    let row = -1;
    let lineRow = -1;
    // Its rows in no colour, for gradients that take the colour transform into their stops.
    let plainRow = -1;
    let plainLineRow = -1;
    let plainStretchRow = -1;
    // Lines that scale both ways, stroked through the transform's settled stretch, which every
    // angle and instance shares (display/stretch.ts), and placed by the rest of it.
    let stretch: Linear | null | undefined;
    let stretchRow = -1;
    if (layers) {
      // A pixel of the screen, in the stage's pixels: the least a line is wide.
      const least = 1 / (this.screenScale ?? this.scale * this.resolution);
      // Alpha left whole by the colour transform: a line's overlaps then draw nothing new.
      const opaque = !color || color.aMul + color.aAdd / 255 >= 1;
      // Read once for the object, not for each textured part.
      const smoothing = this.smoothing;
      // A layer of a part of several fills alone, its own or an ancestor's that holds it alone,
      // drawn without the layer where they do not overlap (WebGLBackend.blendDirect): looked into
      // only then, as it tessellates them again.
      const alone =
        ((layer >= 0 && blendsDirect(mode) && !grouped) ||
          (mode === NORMAL && o === this.soleBlended && !clipped)) &&
        !filtering &&
        !alphaMask &&
        !r &&
        !childful &&
        layers.length === 1 &&
        layers[0].strokes.length === 0;

      for (let i = 0; i < layers.length; i++) {
        const parts = this.parts.partsOf(layers[i], version);
        // A CPU stage capture must keep the same rounding when repeated.
        // Promoting a part to a direct blend after its first frame would
        // skip the intermediate layer's rounding to bytes.
        if (alone && parts.length === 1 && (this.webgl || this.drawRoot !== null)) {
          this.parts.markFlat(o, layers[i], parts[0]);
        }

        for (let j = 0; j < parts.length; j++) {
          const part = parts[j];
          // Kept while drawn, even with no texture yet: a layer let go of is tessellated again whole.
          this.geometries.use(part.handle.id);
          // A shader fill's draw names its kernel's chain of the frame's filters.
          if (part.paint?.type === "shader") {
            this.unkept++;
            if (row < 0) {
              row = this.rows.addPlaced(this.places, at + 6, color);
            }

            const chain = this.filterLayers.kernelChain(part.paint.use, this.filters, FILL_SHADER);
            this.scene.draw(part.handle.id, row, NORMAL, chain, SHADED);
            continue;
          }

          const textured = part.paint !== null || part.mesh !== null;
          const stopColor = this.stopColor(part, color);
          const texture = textured ? this.paints.paintTexture(part, stopColor) : null;
          // Its bitmap still to come, which no flag will tell of.
          if (textured && !texture) {
            this.unkept++;
            continue;
          }

          // A gradient's ramp, by a row of its own (rampRow).
          const line = texture ? this.textures.lineOf(texture.id) : -1;
          const radial = radialOf(part);
          let drawRow: number;
          if (line >= 0 || radial) {
            drawRow = this.rows.addPlaced(this.places, at + 6, stopColor ? null : color);
            this.rampRow(drawRow, line, radial);
          } else if (stopColor) {
            if (plainRow < 0) {
              plainRow = this.rows.addPlaced(this.places, at + 6, null);
            }

            drawRow = plainRow;
          } else {
            if (row < 0) {
              row = this.rows.addPlaced(this.places, at + 6, color);
            }

            drawRow = row;
          }

          if (texture) {
            this.textures.use(texture.id);
          }

          this.scene.draw(
            part.handle.id,
            drawRow,
            NORMAL,
            texture?.id ?? -1,
            texture ? paintSampler(part, smoothing) | (radial ? RADIAL_FILL : 0) : 0,
          );
        }

        // The layer's lines after its fills: through its stretch where they scale both ways, else
        // stroked in the stage's axes and placed by the translation alone.
        if (layers[i].strokes.length === 0) {
          continue;
        }

        if (slice && !lineBy) {
          lineBy = ownSlice ? [pa, pb, pc, pd] : this.childLineSpace(o);
        }

        const layerLines = this.lineCache.of(layers[i], version);
        const even = !lineBy && layerLines.even;
        if (even && stretch === undefined) {
          // Settled for the widest line of the object's layers that scale both ways (evenWidth).
          let widest = 0;
          for (let k = 0; k < layers.length; k++) {
            widest = Math.max(widest, this.lineCache.of(layers[k], version).width);
          }

          const m = this.stretchScratch;
          m[0] = a;
          m[1] = b;
          m[2] = c;
          m[3] = d;
          stretch = stretchOf(m, m);
          stretch = stretch && settledStretch(stretch, widest, least, stretch);
        }

        const by = even ? stretch : null;
        // The cache's key: the transform the lines are stroked through, and the least width.
        const key = this.lineKey;
        key[0] = by ? by[0] : a;
        key[1] = by ? by[1] : b;
        key[2] = by ? by[2] : c;
        key[3] = by ? by[3] : d;
        key[4] = least;
        // A layer with a painted line in pieces, each textured by its paint as a fill's part is.
        const painted = layerLines.painted;
        const lines = painted
          ? null
          : this.lineCache.take(layers[i], version, key, by ? null : lineBy, opaque, layerLines);
        const pieces = !painted
          ? null
          : this.lineCache.pieces(layers[i], version, key, by ? null : lineBy, opaque, layerLines);
        // Stroked to nothing, or not built, which a later frame tries again.
        if (!lines && !pieces?.length) {
          this.unkept++;
          continue;
        }

        if (by && stretchRow < 0) {
          // m s⁻¹, s symmetric: what turns and mirrors the stretched lines into place.
          const det = by[0] * by[3] - by[1] * by[1];
          const n0 = by[3] / det;
          const n1 = -by[1] / det;
          const n3 = by[0] / det;
          // Through a typed array, as six numbers passed would each be boxed.
          const turn = this.turn;
          turn[0] = a * n0 + c * n1;
          turn[1] = b * n0 + d * n1;
          turn[2] = a * n1 + c * n3;
          turn[3] = b * n1 + d * n3;
          turn[4] = tx;
          turn[5] = ty;
          stretchRow = this.rows.addPlaced(turn, 0, color);
        } else if (!by && lineRow < 0) {
          lineRow = this.rows.addTranslated(this.places, at + 6, color);
        }

        const placed = by ? stretchRow : lineRow;
        if (lines) {
          this.geometries.use(lines.id);
          this.scene.draw(lines.id, placed, NORMAL);
          continue;
        }

        // No lines, so pieces, as the check above found.
        const drawnPieces = pieces as readonly LinePiece[];
        for (let j = 0; j < drawnPieces.length; j++) {
          const { part, handle } = drawnPieces[j];
          // Kept while drawn, even with no texture yet, as a fill's part is.
          this.geometries.use(handle.id);
          const stopColor = this.stopColor(part, color);
          const texture = part.paint ? this.paints.paintTexture(part, stopColor) : null;
          if (part.paint && !texture) {
            this.unkept++;
            continue;
          }

          const line = texture ? this.textures.lineOf(texture.id) : -1;
          const radial = radialOf(part);
          let drawRow = placed;
          if (line >= 0 || radial) {
            const own = stopColor ? null : color;
            drawRow = by
              ? this.rows.addPlaced(this.turn, 0, own)
              : this.rows.addTranslated(this.places, at + 6, own);
            this.rampRow(drawRow, line, radial);
          } else if (stopColor && by) {
            if (plainStretchRow < 0) {
              plainStretchRow = this.rows.addPlaced(this.turn, 0, null);
            }

            drawRow = plainStretchRow;
          } else if (stopColor) {
            if (plainLineRow < 0) {
              plainLineRow = this.rows.addTranslated(this.places, at + 6, null);
            }

            drawRow = plainLineRow;
          }

          if (texture) {
            this.textures.use(texture.id);
          }

          this.scene.draw(
            handle.id,
            drawRow,
            NORMAL,
            texture?.id ?? -1,
            texture ? paintSampler(part, smoothing) | (radial ? RADIAL_FILL : 0) : 0,
          );
        }
      }
    }

    // A TextLine draws at its baseline, before any inline graphics or
    // children the SWF added. The same device runs survive between frames.
    if (!hidden && isContainer && o instanceof TextLineObject) {
      const resolution = deviceTextResolution(this.places, this.scale * this.resolution, at + 6);
      for (const item of o.line.runs) {
        this.textItems.drawTextItem(
          this.scene,
          this.rows,
          item,
          this.places,
          at + 6,
          color,
          resolution,
          this.target.scale,
          this.target.pixel,
        );
      }
    }

    if (!hidden && isOther && (o instanceof TextObject || o instanceof StaticTextObject)) {
      // Read before any other text is walked.
      const omitted = this.omitted;
      clearOmissions(omitted);
      const items = o instanceof TextObject ? fieldItems(o, omitted) : staticItems(o, omitted);
      // Its embedded glyphs as Saffron draws them, all in one geometry drawn where the first of
      // them was, else as normal text.
      // In a 3D object's bitmap, whose pixels are not the stage's, as normal text.
      const advanced =
        omitted.advanced && !this.planes.inPass
          ? this.advancedTexts.advancedText(o, a, b, c, d, this.target, this.drawRoot !== null)
          : null;
      if (omitted.advanced && !advanced) {
        unsupported.advancedTexts++;
      }

      let glyphsDrawn = false;
      let glyph = 0;
      let normal = 0;

      // Device text as sharp as the text is shown: canvas pixels a stage pixel, at its stretch, its
      // runs on whole canvas pixels.
      const resolution =
        o instanceof TextObject && !o.embedFonts
          ? deviceTextResolution(this.places, this.scale * this.resolution, at + 6)
          : 1;
      // Its text, where it runs over, clipped inside the gutter; its box and caret are not.
      const clip = omitted.clip;

      for (let k = 0; k < items.length; k++) {
        if (clip && k === omitted.clipFrom) {
          const first = this.masks.maskBegin(this.scene);
          this.masks.rectMask(
            this.scene,
            this.rows,
            this.places,
            at + 6,
            clip.x,
            clip.y,
            clip.width,
            clip.height,
          );
          this.masks.maskUse(this.scene, first);
        }

        // A glyph whose tables found no room among Saffron's is drawn as normal text.
        const item = items[k];
        let drawnNormal = false;
        if (advanced && item.kind === "glyph") {
          drawnNormal = advanced.normal[normal] === glyph;
          normal += drawnNormal ? 1 : 0;
          glyph++;
        }

        if (!advanced || item.kind !== "glyph" || drawnNormal) {
          this.textItems.drawTextItem(
            this.scene,
            this.rows,
            item,
            this.places,
            at + 6,
            color,
            resolution,
            this.target.scale,
            this.target.pixel,
          );
        } else if (!glyphsDrawn && advanced.handle) {
          glyphsDrawn = true;
          this.geometries.use(advanced.handle.id);
          this.scene.draw(
            advanced.handle.id,
            placedRowAt(this.rows, this.places, at + 6, advanced.m, color),
            NORMAL,
          );
        }

        if (clip && k === omitted.clipTo - 1) {
          this.masks.popMask(this.scene);
        }
      }
    }

    if (isOther && o instanceof VideoObject && !hidden && o.picture && o.source) {
      const picture = o.picture;
      const texture = this.videos.texture(o.source);
      if (texture && o.boxWidth > 0 && o.boxHeight > 0) {
        const quad = this.parts.quad(picture.width, picture.height);
        const sx = o.boxWidth / picture.width;
        const sy = o.boxHeight / picture.height;
        const videoRow = this.rows.add(a * sx, b * sx, c * sy, d * sy, tx, ty, color);

        this.geometries.use(quad.id);
        this.scene.draw(
          quad.id,
          videoRow,
          NORMAL,
          texture.id,
          (o.smoothing && this.smoothing ? SMOOTH : 0) | CLAMP,
        );
      }
    }

    const store = isOther && o instanceof BitmapObject && !hidden ? o.store : null;
    if (store && !store.disposed && store.width > 0 && store.height > 0) {
      // On the stage, at the display's resolution where it is shown so (DisplayBitmaps).
      const display = this.displayBitmaps !== null && this.drawRoot === null;
      const shown = display ? this.shownAtDisplay(store, at) : null;
      if (shown) {
        // A quad of its texels, each 1/zoom of a pixel: where they land on the screen's pixels one
        // for one, put on whole ones and read unsmoothed, as the stage's own art draws; else
        // smoothed.
        const { zoom, handle } = shown;
        const quad = this.parts.quad(texelsOf(store.width, zoom), texelsOf(store.height, zoom));
        const placed = this.moved;
        for (let k = 0; k < 4; k++) {
          placed[k] = this.places[at + 6 + k] / zoom;
        }

        placed[4] = this.places[at + 10];
        placed[5] = this.places[at + 11];
        const whole = wholeTexels(placed, this.target.scale / this.target.pixel);
        this.geometries.use(quad.id);
        this.textures.use(handle.id);
        const shownRow = this.rows.addPlaced(placed, 0, color);
        const smooth = !whole && this.smoothing;
        this.scene.draw(quad.id, shownRow, NORMAL, handle.id, (smooth ? SMOOTH : 0) | CLAMP);
      } else {
        const texture = this.paints.storeTexture(store);
        const quad = this.parts.quad(store.width, store.height);
        const moved = wholePixels(
          this.places,
          at + 6,
          this.target.scale / this.target.pixel,
          this.moved,
        );
        if (moved) {
          row = this.rows.addPlaced(this.moved, 0, color);
        } else if (row < 0) {
          row = this.rows.addPlaced(this.places, at + 6, color);
        }

        this.geometries.use(quad.id);
        this.textures.use(texture.id);
        const smooth = !moved && (o as BitmapObject).smoothing && this.smoothing;
        this.scene.draw(quad.id, row, NORMAL, texture.id, (smooth ? SMOOTH : 0) | CLAMP);
      }
    }

    if (isContainer && !passed) {
      const container = o as Container;
      // A timeline's clip layer clips the children after it, up to its clip depth: kept track of
      // only where a child is one, as most containers have none.
      const children = container.children;
      let clips: Clips | null = null;
      let open = 0;

      // A sliced owner's Shapes are sliced by its grid, their lines as wide as in its parent's space.
      const owner = this.sliceOwner;
      const ownerSlice = this.ownerSlice;
      const ownerParent = this.ownerParent;
      // A clip in a blend mode that draws nothing but one child, as a SWF blends its art: that
      // child's fills may be drawn without the clip's layer, as a blend set on it would be. A layer,
      // mask, scroll rectangle or 3D plane on the way between leaves that layer more than them.
      const soleBlended = this.soleBlended;
      if (layer >= 0 || clipped || alphaMask || r || plane) {
        this.soleBlended =
          layer >= 0 &&
          blendsDirect(mode) &&
          !grouped &&
          !filtering &&
          !alphaMask &&
          !r &&
          !o.drawing?.layers.length
            ? soleChild(container)
            : null;
      }

      this.sliceOwner = ownSlice ? o : null;
      this.ownerSlice = ownSlice;
      if (ownSlice) {
        this.ownerParent = [pa, pb, pc, pd];
      }

      // Where its children's spans lie, if they stand under what they did the frame before
      // (Spans.under); none for children walked hidden, which draw nothing.
      const childContext = this.contextAt(depth + 1);
      if (!hidden && this.spanContext()) {
        this.spans.under(
          o,
          first,
          rowsFirst,
          this.places,
          at + 6,
          color,
          this.contextAt(depth),
          childContext,
        );
      } else {
        childContext.frame = -1;
      }

      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!clips && child.clipDepth > 0) {
          clips = new Clips();
        }

        if (clips) {
          const n = clips.enter(child);
          for (; open > n; open--) {
            this.masks.popMask(this.scene);
          }
        }

        if (child.clipDepth > 0) {
          this.unkept++;
        }

        if (child.clipDepth > 0 && !hidden) {
          const first = this.masks.maskBegin(this.scene);
          this.masks.walkMask(
            this.scene,
            this.rows,
            this.snapshotting,
            child,
            a,
            b,
            c,
            d,
            tx,
            ty,
            false,
          );
          this.masks.maskUse(this.scene, first);
          open++;
          continue;
        }

        this.walk(child, color, hidden);
      }

      this.sliceOwner = owner;
      this.ownerSlice = ownerSlice;
      this.ownerParent = ownerParent;
      this.soleBlended = soleBlended;
      for (; open > 0; open--) {
        this.masks.popMask(this.scene);
      }

      if (!this.snapshotting) {
        container.descendantsDirty = false;
      }
    }

    if (r) {
      this.masks.popMask(this.scene);
    }

    // A mask inside the filters' layer ends before they run.
    if (clipped && filtering) {
      this.masks.popMask(this.scene);
      clipped = false;
    } else if (alphaMask && filtering && !output?.reused) {
      this.drawAlphaMask(alphaMask);
      this.scene.layerEnd(NORMAL, -1);
    }

    if (output?.reused) {
      // Composited again already.
    } else if (filtering) {
      const fitted = this.filterLayers.fitFilters(
        o,
        filtering,
        drawnFrom,
        this.scene,
        this.rows,
        this.target,
        this.target.resolution,
        this.scale,
        this.filterUnits,
        this.drawRoot !== null,
        this.backend.textureLimit,
      );
      this.scene.padLayer(layer, fitted.padding, fitted.solid);
      this.scene.layerEnd(mode, layerRow, this.filterLayers.chainOf(fitted, this.filters));
      if (output) {
        output.undrawnTexts = this.undrawnTexts - undrawnBefore;
        // keptOutput checks this object's own mask only. A child's mask
        // could otherwise stay at its halfway placement on the next draw.
        if (
          this.textItems.retryMissing(output.undrawnTexts) ||
          (this.positions?.moved && this.positions.masks !== scriptMasks)
        ) {
          output.keeping = false;
        }

        output.pad = fitted.padding;
        output.solid = fitted.solid;
        this.filterLayers.ranLayer(output, layer);
      }
    }

    if (alphaMask && !wrapped) {
      this.drawAlphaMask(alphaMask);
      this.scene.layerEnd(mode, layerRow);
    } else if (!filtering && (mode !== NORMAL || isolated)) {
      this.scene.layerEnd(mode, layerRow);
    }

    if (clipped) {
      this.masks.popMask(this.scene);
    }

    if (standing === STANDING && this.unkept === unkept) {
      this.spans.record(o, first, this.scene.length, rowsFirst, this.rows.count);
    }

    this.walkDepth--;
    // A draw for BitmapData leaves them for the stage's.
    if (!this.snapshotting) {
      o.dirty = CLEAN;
    }
  }

  /**
   * `o`'s span, as its walk begins at entry `first` and row `rowsFirst` in
   * the colour `tint`: TAKEN where its span of the frame before was taken
   * in its stead (copySpan); STANDING where it stands under what it did the
   * frame before, where alone a span written for it may be taken, so that
   * one under a parent that moves each frame is not written; else none, 0.
   * An object that is not plain is counted unkept (plain).
   */
  private spanBegun(
    o: DisplayObject,
    tint: ColorTransform | null,
    isContainer: boolean,
    isShape: boolean,
    first: number,
    rowsFirst: number,
  ): number {
    const context = this.spanContext() ? this.contexts[this.walkDepth] : null;
    if (this.checking > 0) {
      // Not of a hidden object, which draws nothing, as the comparison sees: a video's new picture
      // flags its object and ancestors up to the first hidden one only (VideoObject), so that a
      // hidden video playing does not wake the stage.
      if (o.visible && !clean(o)) {
        throw new Error(
          `the span of an object above ${describe(o)} was taken as unchanged, but it changed`,
        );
      }

      this.checkedObjects.push(o);
      this.checkedFirsts.push(first, rowsFirst);
    }

    // Plain now, as well as when its span was written: a mask walked before its place on the list
    // had its flags cleared there (Masks.walkMask), and becomes no plain object unflagged.
    if (!plain(o, isContainer, isShape)) {
      this.unkept++;
      return 0;
    }

    if (context === null || context.frame < 0) {
      return 0;
    }

    if (o.dirty === CLEAN && !(isContainer && (o as Container).descendantsDirty)) {
      const s = this.spans.kept(o, context, this.geometries, this.textures);
      if (s) {
        this.copySpan(o, s, tint);
        return TAKEN;
      }
    }

    return STANDING;
  }

  /** The context of the children of the object walked at `depth` - 1 (contexts), made if new. */
  private contextAt(depth: number): Context {
    const contexts = this.contexts;
    while (contexts.length <= depth) {
      contexts.push({ frame: -1, entries: 0, rows: 0 });
    }

    return contexts[depth];
  }

  /**
   * Whether the walk is where spans are kept: the stage's, and not inside an
   * alpha mask, a sliced owner or a blend's only child, whose objects draw
   * by more than their own flags and transform.
   */
  private spanContext(): boolean {
    return (
      this.checking === 0 &&
      this.drawRoot === null &&
      !this.inAlphaMask &&
      this.sliceOwner === null &&
      this.soleBlended === null
    );
  }

  /**
   * `o`'s span `s` of the frame before taken in place of its walk: its draws
   * and rows written after what this frame's walk wrote, the rows moved to
   * where they land, every geometry and texture they name used, as a walk
   * would use them, and the span noted where it now lies. Checked
   * (`checked`), `o` is walked in full after it as well, its flags all clear
   * or the walk throws, the two compared and the walk taken off again.
   */
  private copySpan(o: DisplayObject, s: ObjectSpan, tint: ColorTransform | null): void {
    const spans = this.spans;
    const scene = this.scene;
    const rows = this.rows;
    const first = scene.length;
    const from = spans.from;
    const rowsFrom = spans.rowsFrom;
    const rowsFirst = rows.append(spans.rows, rowsFrom, rowsFrom + s.rowsEnd - s.rowsFirst);
    scene.appendDraws(spans.scene, from, from + s.end - s.first, rowsFirst - rowsFrom);
    const end = scene.length;
    const rowsEnd = rows.count;
    const geometry = scene.geometry;
    const texture = scene.texture;
    for (let e = first; e < end; e++) {
      this.geometries.use(geometry[e]);
      if (texture[e] >= 0) {
        this.textures.use(texture[e]);
      }
    }

    if (this.checked) {
      // The copy's own uses, before the walk below makes them too and would hide one left out.
      for (let e = first; e < end; e++) {
        const t = texture[e];
        if (
          this.geometries.usedIn(geometry[e]) !== this.geometries.frame ||
          (t >= 0 && this.textures.usedIn(t) !== this.textures.frame)
        ) {
          throw new Error(`the span of ${describe(o)} names entry ${e - first} unused`);
        }
      }

      // Walked where no span is taken nor written, as the frame would walk it without spans.
      const unkept = this.unkept;
      this.checking++;
      this.checkedObjects.length = 0;
      this.checkedFirsts.length = 0;
      try {
        this.walk(o, tint, false);
      } finally {
        this.checking--;
        this.unkept = unkept;
      }

      const copied: Span = { first, end, rowsFirst, rowsEnd };
      const walked: Span = {
        first: end,
        end: scene.length,
        rowsFirst: rowsEnd,
        rowsEnd: rows.count,
      };
      const difference = spanDifference(
        "the span kept from the frame before",
        scene,
        rows,
        copied,
        "the walk",
        scene,
        rows,
        walked,
      );
      if (difference) {
        const at = firstDifference(scene, rows, copied, scene, rows, walked);
        throw new Error(
          `the span of ${describe(o)} is stale, first at ${describe(this.checkedAt(at.entry < 0 ? -1 : end + at.entry, at.row < 0 ? -1 : rowsEnd + at.row))}: ${difference}`,
        );
      }

      scene.truncate(end);
      rows.truncate(rowsEnd);
      this.checkedObjects.length = 0;
      this.checkedFirsts.length = 0;
    }

    spans.moved(s, first, end, rowsFirst, rowsEnd);
  }

  /**
   * The deepest object the last check's walk walked whose own draws hold
   * entry `entry`, or else whose rows hold row `row` (-1 for neither): the
   * last to begin at or before it, as an object draws its own before its
   * children.
   */
  private checkedAt(entry: number, row: number): DisplayObject {
    const objects = this.checkedObjects;
    const firsts = this.checkedFirsts;
    const by = entry >= 0 ? 0 : 1;
    const at = entry >= 0 ? entry : row;
    let found = objects[0];
    for (let k = 0; k < objects.length; k++) {
      if (firsts[k * 2 + by] <= at) {
        found = objects[k];
      }
    }

    return found;
  }

  /**
   * `mask`, an alpha mask, drawn into a layer of its own as it would be
   * drawn where it stands on the stage, though it is a mask: in its own
   * colour but not its ancestors', as adl draws it, its filters run, from
   * a slot of the walk's above the object it masks. The layer is
   * composited onto that object's (ALPHA_MASK), which ends after it.
   */
  private drawAlphaMask(mask: DisplayObject): void {
    const w = this.placedMask(mask);
    const depth = this.walkDepth;
    const at = depth + 1;
    if ((at + 2) * 6 > this.places.length) {
      const grown = new Float64Array(this.places.length * 2);
      grown.set(this.places);
      this.places = grown;
    }

    const places = this.places;
    places[at * 6] = w.a;
    places[at * 6 + 1] = w.b;
    places[at * 6 + 2] = w.c;
    places[at * 6 + 3] = w.d;
    places[at * 6 + 4] = w.tx;
    places[at * 6 + 5] = w.ty;
    const placed = this.placedAlphaMask;
    const inMask = this.inAlphaMask;
    this.walkDepth = at;
    this.placedAlphaMask = mask;
    this.inAlphaMask = true;
    this.scene.layerBegin();
    this.walk(mask, null, false);
    this.scene.layerEnd(ALPHA_MASK, -1);
    this.placedAlphaMask = placed;
    this.inAlphaMask = inMask;
    this.walkDepth = depth;
  }

  /**
   * The linear transform a Shape child of a sliced owner draws its lines
   * as wide through: the owner's parent's, kept as the owner's children
   * are walked, times its own matrix.
   */
  private childLineSpace(o: DisplayObject): number[] {
    const q = this.ownerParent;
    const m = o.matrix;
    return [
      q[0] * m.a + q[2] * m.b,
      q[1] * m.a + q[3] * m.b,
      q[0] * m.c + q[2] * m.d,
      q[1] * m.c + q[3] * m.d,
    ];
  }

  /** `o` walked from the stage's origin, untinted; the stage's, moved by its viewport. */
  private walkFrom(o: DisplayObject): void {
    this.walkDepth = 0;
    this.places.set(UNIT_PLACE);
    this.contextAt(0).frame = -1;
    if (!this.drawRoot) {
      this.places[4] = -this.viewX;
      this.places[5] = -this.viewY;
      this.spans.root(this.viewX, this.viewY, this.contextAt(0));
    }

    this.walk(o, null, false);
  }

  /**
   * `color` where a part's paint is a gradient whose stops it must be taken
   * into, as Flash transforms a gradient's stops and then spans the ramp
   * between them (transformsStops); else null, the part drawn in it.
   */
  private stopColor(part: PartPaint, color: ColorTransform | null): ColorTransform | null {
    const paint = part.paint;
    return color &&
      paint?.type === "gradient" &&
      transformsStops(paint.stops, paint.linearRgb, color)
      ? color
      : null;
  }

  /**
   * Row `row` of a gradient's draw: on its ramp's line where the ramp is a
   * line texture (Rows.line), and for a radial gradient its focal point,
   * from which the fill program finds each fragment's place (Rows.radial).
   */
  private rampRow(row: number, line: number, radial: GradientFill | null): void {
    if (line >= 0) {
      this.rows.line(row, line);
    }

    if (radial) {
      this.rows.radial(row, Math.max(-1, Math.min(1, radial.focal)), leastEntry(radial));
    }
  }

  /** `parent` and `child` concatenated into depth `depth`'s colour slot, made once and kept. */
  private concatAt(depth: number, parent: ColorTransform, child: ColorTransform): ColorTransform {
    let slot = this.colorSlots[depth];
    if (!slot) {
      slot = { ...IDENTITY_COLOR };
      this.colorSlots[depth] = slot;
    }

    return concatColorInto(slot, parent, child);
  }

  /**
   * A 3D object drawn as Flash draws it (display/plane.ts): what it and its
   * children draw, in its own space, a texel a pixel at `samples` a side
   * and averaged down, into a bitmap kept as a kept output, in a pass of
   * its own before the frame's (drawPlaneContent), in its colour `full`,
   * filtered; then the bitmap's quad, placed by its plane in its parent's
   * space (a b c d tx ty on the stage), smoothed at each pixel of Flash's.
   * The bitmap is kept while nothing it holds changes (unchanged). Nothing
   * where its quad has a corner behind the eye, or it draws nothing, or a
   * 3D object masks it, which leaves nothing of it in Flash. Whether all in
   * it was walked, or needs no walk, its flags clear.
   */
  private drawPlane(
    o: DisplayObject,
    full: ColorTransform | null,
    a: number,
    b: number,
    c: number,
    d: number,
    tx: number,
    ty: number,
  ): boolean {
    if (o.mask?.space) {
      return false;
    }

    // Counted in another's bitmap, placed by what moves with all above it.
    this.planes.place();

    // What it draws, measured again only where something in it may have changed.
    const k = this.planes.state(o);
    const unchanged = planeUnchanged(o, k, this.frames, this.snapshotting);
    const rect = unchanged && k.rect ? k.rect : drawnRect(o);
    const quad = this.planes.quad;
    if (
      !rect ||
      !placeQuad(o.placed, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, quad)
    ) {
      return false;
    }

    const { samples, texels } = bitmapScale(quad.width, quad.height, this.backend.textureLimit);
    const width = Math.max(1, Math.ceil(quad.width * texels));
    const height = Math.max(1, Math.ceil(quad.height * texels));
    // Let go of on the first frame it is not drawn: one not drawn on the frame before is drawn
    // anew, and a timeline makes 3D objects anew as it plays. BitmapData.draw's apart, in its
    // colour and at its quality, which the stage's bitmap must not take.
    let keep = this.snapshotting ? undefined : this.planes.keptBitmaps.get(o);
    const alive = keep !== undefined && this.keeps.alive(keep);
    if (!keep || !alive) {
      keep = this.keeps.add(0);
      if (this.snapshotting) {
        this.planes.drawnBitmaps.push(keep.id);
      } else {
        this.planes.keptBitmaps.set(o, keep);
      }
    }

    this.keeps.use(keep.id);

    // Its quad, made before its content's pass, in which a 3D object inside it works out its own in
    // `quad`.
    const handle = this.planes.quadGeometry(o, width, height);
    this.geometries.use(handle.id);
    const row = this.rows.add(a, b, c, d, tx, ty, null);
    const left = quad.x;
    const top = quad.y;
    // Its bitmap kept where it holds what it would draw now: nothing in it has a flag to clear.
    const same =
      alive &&
      unchanged &&
      k.generation === this.keptGeneration &&
      k.mask === o.mask &&
      (!o.mask || o.encloses(o.mask)) &&
      k.left === left &&
      k.top === top &&
      k.texels === texels &&
      k.samples === samples &&
      k.width === width &&
      k.height === height &&
      (full ? k.colored && sameColor(k.color, full) : !k.colored);
    if (same) {
      this.keptUndrawn += k.undrawnTexts;
    } else {
      const before = this.undrawnTexts;
      const unkeepable = this.drawPlaneContent(
        o,
        full,
        left,
        top,
        texels,
        samples,
        width,
        height,
        keep.id,
      );
      if (!this.snapshotting) {
        k.undrawnTexts = this.undrawnTexts - before;
        k.unkeepable = unkeepable || this.textItems.retryMissing(k.undrawnTexts);
      }
    }

    if (!this.snapshotting) {
      k.seenAt = this.frames;
      k.generation = this.keptGeneration;
      k.rect = rect;
      k.scrolled = o.scroll !== null;
      k.filters = o.filters;
      k.mask = o.mask;
      k.left = left;
      k.top = top;
      k.texels = texels;
      k.samples = samples;
      k.width = width;
      k.height = height;
      k.colored = full !== null;
      if (full) {
        Object.assign(k.color, full);
      }
    }

    this.scene.draw(handle.id, row, NORMAL, keep.id, PLANE);
    return true;
  }

  /**
   * A 3D object's content drawn into its bitmap, kept as kept output `keep`:
   * walked with the object as the root of a pass of its own, as
   * BitmapData.draw walks its object, placed by its own space's pixels from
   * the bitmap's corner (left, top) at `texels` a pixel, at `samples` target pixels
   * each, with lists of its own, which a 3D object in it nests in again.
   */
  private drawPlaneContent(
    o: DisplayObject,
    full: ColorTransform | null,
    left: number,
    top: number,
    texels: number,
    samples: number,
    width: number,
    height: number,
    keep: number,
  ): boolean {
    const pass = this.planes.enter();

    const outer = this.passState();
    const target = {
      width: width * samples,
      height: height * samples,
      scale: samples,
      x: 0,
      y: 0,
      resolution: 1,
      pixel: samples,
      filterPixel: 1,
      planeUnits: samples * texels,
    };
    this.scene = pass.scene;
    this.rows = pass.rows;
    this.filters = pass.filters;
    this.commands = pass.commands;
    this.target = target;
    this.scale = samples;
    // Filters at the bitmap's units of the object's pixels, which a large object has fewer of.
    this.filterUnits = target.planeUnits;
    this.resolution = 1;
    this.screenScale = 1;
    this.drawRoot = o;
    // Its scroll's rectangle at its bitmap's origin, as its bounds have it.
    const m = { a: texels, b: 0, c: 0, d: texels, tx: -left * texels, ty: -top * texels };
    this.drawMatrix = o.scroll ? shifted(m, o.scroll) : m;
    this.sliceOwner = null;
    this.ownerSlice = null;
    let placed = false;
    try {
      this.scene.reset();
      this.rows.reset();
      this.filters.reset();
      // A walk from a slot of its own above the object's own in the frame's, as from the stage's
      // origin.
      const at = this.walkDepth + 1;
      this.walkDepth = at;
      if ((at + 2) * 6 > this.places.length) {
        const grown = new Float64Array(this.places.length * 2);
        grown.set(this.places);
        this.places = grown;
      }

      this.places.set(UNIT_PLACE, at * 6);
      this.walk(o, full, false);
      measureLayers(this.scene, this.rows, this.geometries, target);
      plan(this.scene, 0, this.commands);
      // This pass runs before the outer frame uploads its outlines.
      this.uploadOutlines();
      this.backend.drawPlane(
        keep,
        this.commands,
        this.scene,
        this.rows,
        this.geometries,
        this.textures,
        this.filters,
        this.keeps,
        target,
        width,
        height,
        samples,
      );
    } finally {
      placed = this.planes.leave();
      this.restorePass(outer);
    }

    return placed;
  }

  /** What advanced text's quads name of the outlines' store, uploaded. */
  private uploadOutlines(): void {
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
    const choice = this.paints.choice;
    const timed = choice && !this.checked;
    const epoch = pickWork.changes;
    if (timed && !this.backend.lost && !this.backend.stale) {
      const saved = choice.cache.get(o, m, width, height, samples, this.stageQuality);
      if (saved) {
        choice.reused++;
        return saved;
      }
    }

    let keep = false;
    const pixels = this.drawAlone(o, m, width, height, samples, (n) => {
      const area = width * height * n * n;
      const start = timed ? performance.now() : 0;
      const companion = !choice || choice.prefers(o, null, area) ? this.companion : null;
      if (companion) {
        const cpu = this.snapshotOnCpu(companion, o, width, height, n);
        if (cpu) {
          if (timed) {
            const ms = performance.now() - start;
            choice.snapshotTime(o, area, true, ms);
            keep = ms >= 1;
          }
          return cpu;
        }
        // A refused CPU draw breaks the timing streak. Its fallback includes
        // the failed CPU attempt and cannot measure an independent GPU trial.
        if (timed) {
          choice.refusedSnapshot(o);
        }
      }

      const gpu = this.snapshotOnBackend(width, height, n);
      if (timed && !this.backend.lost && !this.backend.stale) {
        choice.snapshotTime(o, area, false, performance.now() - start);
        // A changed source can move to WebGL and then settle again. A
        // refused CPU draw, on the other hand, may be waiting on a source.
        keep = !companion;
      }
      return gpu;
    });

    if (keep && choice && pixels) {
      choice.cache.save(o, m, width, samples, this.stageQuality, epoch, pixels);
    }

    return pixels ?? new Uint32Array(Math.max(0, width * height));
  }

  private snapshotOnBackend(width: number, height: number, n: number): Uint32Array {
    const backend = this.backend;
    this.uploadOutlines();
    // ARGB as the backend has it where it does (the CPU's), else its RGBA swapped.
    if (backend.snapshotArgb) {
      return backend.snapshotArgb(
        this.commands,
        this.scene,
        this.rows,
        this.geometries,
        this.textures,
        this.filters,
        this.keeps,
        this.target,
        width,
        height,
        n,
      );
    }

    return argbOf(
      backend.snapshot(
        this.commands,
        this.scene,
        this.rows,
        this.geometries,
        this.textures,
        this.filters,
        this.keeps,
        this.target,
        width,
        height,
        n,
      ),
    );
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
    const pixels = this.drawAlone(o, m, width, height, samples, (n) =>
      this.runCpu(cpu, width, height, n, output),
    );
    if (pixels) {
      output.complete(pixels, width, height);
    }
  }

  private runCpu(
    cpu: BitmapBackend,
    width: number,
    height: number,
    n: number,
    output?: BitmapOutput,
  ): Uint32Array | null {
    cpu.uploadOutlines(saffronStore.data, saffronStore.used, saffronStore.epoch);
    return cpu.trySnapshotArgb(
      this.commands,
      this.scene,
      this.rows,
      this.geometries,
      this.textures,
      this.filters,
      this.keeps,
      this.target,
      width,
      height,
      n,
      output,
    );
  }

  /**
   * A GPU upload can have released a geometry's arrays. Remove every
   * released geometry the pass named, invalidate spans naming those ids
   * and let the owners build them again in one more walk. If that still
   * leaves an unavailable source, the GPU draws the same plan.
   */
  private snapshotOnCpu(
    cpu: BitmapBackend,
    o: DisplayObject,
    width: number,
    height: number,
    n: number,
    output?: BitmapOutput,
  ): Uint32Array | null {
    const choice = this.paints.choice;
    if (choice && (this.backend.lost || this.backend.stale)) {
      return null;
    }

    const { scene, geometries } = this;
    let rebuild = false;
    for (let i = 0; i < scene.length; i++) {
      if (scene.kind[i] === DRAW && geometries.rebuild(scene.geometry[i])) {
        rebuild = true;
      }
    }

    if (rebuild) {
      this.drawnRoot = null;
      this.spans.drop();
      this.planAlone(o);
    }

    // A checked draw still needs the separate source to compare to WebGL.
    const pixels = this.runCpu(cpu, width, height, n, this.checked ? undefined : output);
    if (pixels) {
      if (choice && this.checked) {
        const reference = this.snapshotOnBackend(width, height, n);
        // A context lost during the reference returns clear pixels. Keep
        // WebGL's usual fallback, since there is no draw to compare with.
        if (this.backend.lost || this.backend.stale) {
          return null;
        }

        choice.check(pixels, reference, width, height, cpu.filteredRects);
      }

      choice?.drawnOnCpu();
      for (let i = 0; i < scene.length; i++) {
        if (scene.kind[i] === DRAW) {
          geometries.hold(scene.geometry[i]);
        }
      }
    } else if (choice) {
      choice.fallbacks++;
    }

    return pixels;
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
    return this.drawStore(store, o, m, x, y, width, height, samples, null);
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
    return this.drawStore(store, o, m, x, y, width, height, samples, ct);
  }

  private drawStore(
    store: BitmapStore,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    ct: ColorTransformValues | null,
  ): boolean {
    if (
      store.disposed ||
      store.holdsAlpha ||
      Math.max(store.width, store.height) > this.backend.textureLimit ||
      this.backend.lost
    ) {
      return false;
    }

    const choice = this.paints.choice;
    const timed = choice !== null && !this.checked;
    const repeat = this.repeatsLastDraw(o, m, width, height, samples);
    // A draw's pixels on the CPU are kept as a snapshot's are, untinted (snapshot).
    if (timed && this.reuseKept(store, o, m, x, y, width, height, samples, ct)) {
      return true;
    }

    // Defer the destination upload in auto mode. Writing the CPU pixels
    // needs no texture, unless the draw itself samples the destination.
    const handle = choice ? null : this.paints.storeTexture(store);
    let cpu = false;
    let area = 0;
    let keep: Uint32Array | null = null;
    const epoch = pickWork.changes;
    const start = timed ? performance.now() : 0;
    const drawn = this.drawAlone(o, m, width, height, samples, (n) => {
      area = width * height * n * n;
      if (choice && this.companion && choice.prefers(o, store, area, this.paints)) {
        const output = choice.output(store, x, y);
        const fits = output.fits(width, height);
        // A plain draw is drawn into the store where it lands, which leaves nothing to keep.
        // One that repeats the draw before it is drawn alone, so that the next is composited
        // from it: a game may stamp one object into its bitmaps thousands of times a frame.
        // Kept only where the next could be reused (reuseKept) and the cache would keep it,
        // so that a bitmap, a moving object or a fresh store pays nothing for it.
        const keepPlain =
          !ct &&
          timed &&
          repeat &&
          fits &&
          this.paints.needsPixelUpload(store) &&
          choice.cache.keeps(o, m, width * height, pickWork.changes);
        // A tinted draw is tinted as it is composited: the rasterizer cannot composite it itself.
        const pixels = this.snapshotOnCpu(
          this.companion,
          o,
          width,
          height,
          n,
          !ct && !keepPlain && fits ? output : undefined,
        );
        if (pixels) {
          output.complete(pixels, width, height, ct);
          if (keepPlain || (ct && timed && performance.now() - start >= 1)) {
            keep = pixels;
          }

          cpu = true;
          return true;
        }
      }

      const destination = handle ?? this.paints.storeTexture(store);
      this.uploadOutlines();
      return this.backend.drawIntoTexture(
        this.commands,
        this.scene,
        this.rows,
        this.geometries,
        this.textures,
        this.filters,
        this.keeps,
        this.target,
        width,
        height,
        n,
        destination.id,
        x,
        y,
        !store.transparent,
        0,
        ct ? tintOf(ct) : null,
      );
    });
    if (!drawn) {
      return false;
    }

    if (!cpu) {
      this.paints.drawn(store);
    }

    choice?.wrote(o, store, cpu, start ? area : 0, start ? performance.now() - start : 0);
    if (keep && choice) {
      choice.cache.save(o, m, width, samples, this.stageQuality, epoch, keep);
    }

    return true;
  }

  /**
   * Whether this draw repeats the one before it: the same object, matrix,
   * size and samples. Noted as the one before the next.
   */
  private repeatsLastDraw(
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    width: number,
    height: number,
    samples: number,
  ): boolean {
    const last = this.lastDraw;
    const same =
      last.serial === o.serial &&
      last.a === m.a &&
      last.b === m.b &&
      last.c === m.c &&
      last.d === m.d &&
      last.tx === m.tx &&
      last.ty === m.ty &&
      last.width === width &&
      last.height === height &&
      last.samples === samples;
    last.serial = o.serial;
    last.a = m.a;
    last.b = m.b;
    last.c = m.c;
    last.d = m.d;
    last.tx = m.tx;
    last.ty = m.ty;
    last.width = width;
    last.height = height;
    last.samples = samples;
    return same;
  }

  /**
   * A draw's pixels kept from before (SnapshotCache), tinted by `ct` where
   * given, composited into `store` on the CPU, where its pixels are; whether
   * they were. Nothing is drawn or read back, as with a snapshot taken again.
   */
  private reuseKept(
    store: BitmapStore,
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    ct: ColorTransformValues | null,
  ): boolean {
    const choice = this.paints.choice;
    if (!choice || this.backend.lost || this.backend.stale) {
      return false;
    }

    const output = choice.output(store, x, y);
    if (!output.fits(width, height)) {
      return false;
    }

    // A plain draw into a store whose texture is current goes to the GPU's
    // choice: composited here, the whole store would be uploaded again.
    if (!ct && !this.paints.needsPixelUpload(store)) {
      return false;
    }

    const saved = choice.cache.get(o, m, width, height, samples, this.stageQuality);
    if (!saved) {
      return false;
    }

    // As a snapshot's reuse, it leaves what the choice has timed as it was.
    choice.reused++;
    output.complete(saved, width, height, ct);
    return true;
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

  /**
   * The texture the Bitmap walked at `at` shows `store` through on the
   * stage, at the display's resolution, where it has one; the scale it is
   * shown at noted, which one is made at.
   */
  private shownAtDisplay(store: BitmapStore, at: number): Shown | null {
    const display = this.displayBitmaps as DisplayBitmaps;
    const p = this.places;
    const area = Math.abs(p[at + 6] * p[at + 9] - p[at + 7] * p[at + 8]);
    display.shown(store, Math.sqrt(area) * (this.target.scale / this.target.pixel));
    return display.texture(store);
  }

  /** The bytes of texture the stores shown at the display's resolution take, and how many they are, which a page may check. */
  get displayBitmapBytes(): number {
    return this.displayBitmaps?.heldBytes ?? 0;
  }

  get displayBitmapCount(): number {
    return this.displayBitmaps?.heldCount ?? 0;
  }

  /**
   * `o` drawn as `drawInto` draws it, through `m` in a store's pixels at
   * `zoom` texels a pixel, into `width` by `height` texels of texture `id`
   * at (x, y): a store's draw at display resolution (DisplayBitmaps), drawn
   * `margin` texels wider each way for filters to read past its edges.
   */
  private drawTexels(
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    x: number,
    y: number,
    width: number,
    height: number,
    samples: number,
    zoom: number,
    id: number,
    opaque: boolean,
    margin: number,
  ): boolean {
    if (this.backend.lost) {
      return false;
    }

    // Drawn `margin` texels wider each way, only what lies within composited.
    const across = width + 2 * margin;
    const down = height + 2 * margin;
    const shifted = margin ? { ...m, tx: m.tx + margin / zoom, ty: m.ty + margin / zoom } : m;
    const drawn = this.drawAlone(
      o,
      shifted,
      across,
      down,
      samples,
      (n) => {
        this.uploadOutlines();
        return this.backend.drawIntoTexture(
          this.commands,
          this.scene,
          this.rows,
          this.geometries,
          this.textures,
          this.filters,
          this.keeps,
          this.target,
          across,
          down,
          n,
          id,
          x,
          y,
          opaque,
          margin,
        );
      },
      zoom,
    );
    return !!drawn;
  }

  /**
   * `o` walked and planned alone, through `m` into a `width` by `height`
   * bitmap at `samples` a side, as few as a texture holds, then `draw`n
   * with the samples taken; null for a size no texture holds. At `zoom`
   * texels a pixel, `width` and `height` in texels, as on a stage shown
   * that much larger.
   */
  private drawAlone<T>(
    o: DisplayObject,
    m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
    width: number,
    height: number,
    samples: number,
    draw: (samples: number) => T,
    zoom = 1,
  ): T | null {
    // As many samples as a texture holds, halved as BitmapData.draw's are.
    let n = Math.max(1, samples);
    const limit = this.backend.textureLimit;
    while (n > 1 && Math.max(width, height) * n > limit) {
      n /= 2;
    }

    if (width <= 0 || height <= 0 || Math.max(width, height) > limit) {
      return null;
    }

    // Into lists of its own: the stage's hold the frame before's, which its spans name.
    const stage = this.passState();
    this.scene = this.drawScene;
    this.rows = this.drawRows;
    // Flash filters what it draws into a bitmap at the bitmap's pixels, whatever it samples their
    // edges at: at a texel a pixel a filtered layer is drawn at the samples, halved to the pixels
    // as the draw is, and filtered there, at a unit a pixel (WebGLBackend, planChain). At a zoom
    // it is the stage shown that much larger, filtered as that is.
    const whole = zoom === 1;
    this.target = {
      width: width * n,
      height: height * n,
      scale: n * zoom,
      x: 0,
      y: 0,
      resolution: 1,
      pixel: n,
      filterPixel: whole ? n : 1,
    };
    this.filterUnits = whole ? 1 : null;
    this.scale = n * zoom;
    this.resolution = 1;
    this.screenScale = zoom;
    this.drawRoot = o;
    this.snapshotting = true;
    this.drawMatrix = o.scroll ? shifted(m, o.scroll) : m;
    this.paints.choice?.begin();
    try {
      if (saffronStore.used > MOST * 0.75) {
        resetSegments();
      }

      allowResets(false);
      this.planAlone(o);
      return draw(n);
    } finally {
      this.paints.choice?.end();
      allowResets(true);
      this.restorePass(stage);
      // Even if there is no stage frame between two draws, the next
      // draw must have room for a different set of projected objects.
      const drawn = this.planes.drawnBitmaps;
      for (let i = 0; i < drawn.length; i++) {
        this.keeps.remove(drawn[i]);
      }
      drawn.length = 0;
      // What the pass named is drawn: none of it is named by a draw to come (usedSinceDrawn).
      this.textures.executed();
      this.textItems.endDraw();
    }
  }

  private planAlone(o: DisplayObject): void {
    this.scene.reset();
    this.rows.reset();
    this.filters.reset();
    this.walkFrom(o);
    measureLayers(this.scene, this.rows, this.geometries, this.target);
    plan(this.scene, 0, this.commands);
  }

  /**
   * What a pass of its own, BitmapData.draw's or a 3D object's bitmap's,
   * swaps out of the walk, for it to be put back (restorePass).
   */
  private passState(): PassState {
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

  private restorePass(s: PassState): void {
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

  /** `mask` pushed as a stencil, drawn at `w`, its place on the stage (placedMask). */
  private pushMask(mask: DisplayObject, w: Matrix): void {
    const first = this.masks.maskBegin(this.scene);
    this.masks.walkMask(
      this.scene,
      this.rows,
      this.snapshotting,
      mask,
      w.a,
      w.b,
      w.c,
      w.d,
      w.tx,
      w.ty,
      true,
    );
    this.masks.maskUse(this.scene, first);
  }

  /**
   * Where a mask is drawn: on the stage, or, in a draw for BitmapData, in
   * the bitmap, where it stands to what is drawn as it stands on the stage.
   */
  private placedMask(mask: DisplayObject): Matrix {
    const root = this.drawRoot;
    // In a 3D object's bitmap by the matrices up to it, or Flash's rule for one outside it.
    if (root && this.planes.inPass) {
      return this.planeMask(root, mask);
    }

    const onStage = (!root && this.positions?.maskPlace(mask)) || toStageFlat(mask);
    if (!root) {
      // Moved by the viewport, as the stage's walk is (walkFrom).
      return this.viewX === 0 && this.viewY === 0
        ? onStage
        : { ...onStage, tx: onStage.tx - this.viewX, ty: onStage.ty - this.viewY };
    }

    // One drawn through no inverse, scaled to nothing on the stage, has no place to measure the mask
    // from: it masks as it stands on the stage.
    const rootInverse = invert(toStageFlat(root));
    return rootInverse ? concat(concat(onStage, rootInverse), this.drawMatrix) : onStage;
  }

  /**
   * Where a mask is drawn in the bitmap of `o`, a 3D object, the root of its
   * bitmap's pass: one in the object by its matrices up to it; one outside
   * it by Flash's rule for that (display/plane.ts, outsideMaskMap).
   */
  private planeMask(o: DisplayObject, mask: DisplayObject): Matrix {
    let m: Matrix;
    if (o.encloses(mask)) {
      m = mask.flatPlaced;
      for (let p = mask.parent; p && p !== o; p = p.parent) {
        m = concat(m, p.flatPlaced);
      }
    } else {
      m = outsideMaskMap(o, mask);
      this.planes.place();
    }

    return concat(m, this.drawMatrix);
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

/**
 * The object at the end of `o`'s chain of only children, those between
 * drawing nothing of their own, if it has no children itself; else null.
 */
function soleChild(o: Container): DisplayObject | null {
  let c: DisplayObject = o;
  while (
    c instanceof Container &&
    c.children.length === 1 &&
    !(c instanceof TextLineObject) &&
    (c === o || !c.drawing?.layers.length)
  ) {
    c = c.children[0];
  }

  return c === o || (c instanceof Container && c.children.length > 0) ? null : c;
}

/** Whether Flash keeps a bitmap of `o` or of one in its chain of only children (cached). */
function cachedChain(o: DisplayObject): boolean {
  let c = o;
  while (!cached(c)) {
    if (!(c instanceof Container) || c.children.length !== 1) {
      return false;
    }

    c = c.children[0];
  }

  return true;
}

/**
 * Whether what `o` holds alone, at the end of its chain of only children,
 * draws a layer of several fills, which drawing straight onto what is
 * below blends otherwise than Flash's kept bitmap of them.
 */
function severalFills(o: DisplayObject): boolean {
  const leaf = o instanceof Container && o.children.length > 0 ? soleChild(o) : o;
  const layers = leaf?.drawing?.layers ?? (leaf instanceof ShapeObject ? leaf.shape?.layers : null);
  return !!layers?.some((layer) => layer.fills.length > 1);
}

/**
 * Whether what `o` draws of its own follows its flags, its transform and
 * its colour alone, which its span keeps (Spans): a container, a shape or a
 * bitmap, with no filter, blend, mask, scroll rectangle, 9-slice grid, 3D
 * transform, bitmap cache, clip depth, nor a mask's part to play. Text,
 * video and the rest draw by more, and are walked. `isContainer` and
 * `isShape` are what the walk found it is.
 */
function plain(o: DisplayObject, isContainer: boolean, isShape: boolean): boolean {
  return (
    (isShape ? (o as ShapeObject).stale === null : isContainer || o instanceof BitmapObject) &&
    o.filters.length === 0 &&
    o.blendMode === "normal" &&
    plainPlacement(o) &&
    !(o instanceof TextLineObject)
  );
}

/** A glow or an additive blend travels with its shape or bitmap. Its
 * layer uses the stage walk's placement, including when kept and reused.
 * Keep masks, cached parents and effects with other inputs out of this. */
function movableLayer(o: DisplayObject, isShape: boolean): boolean {
  if (isShape ? (o as ShapeObject).stale !== null : !(o instanceof BitmapObject)) {
    return false;
  }

  if ((o.blendMode !== "normal" && o.blendMode !== "add") || !plainPlacement(o)) {
    return false;
  }

  for (const filter of o.filters) {
    if (filter.kind !== "glow" && filter.kind !== "blur" && filter.kind !== "dropShadow") {
      return false;
    }
  }

  return true;
}

function plainPlacement(o: DisplayObject): boolean {
  return (
    o.mask === null &&
    o.maskOf === null &&
    o.scroll === null &&
    o.scale9Grid === null &&
    o.space === null &&
    o.clipDepth === 0 &&
    !o.cachedAsBitmap
  );
}

/** Cached layers, masks and projections need the exact placements of their contents. */
function plainParents(o: DisplayObject): boolean {
  for (let p = o.parent; p; p = p.parent) {
    if (!plain(p, true, false)) {
      return false;
    }
  }

  return true;
}

/** `o` as an error names it: the names, or else the indices, of it and its ancestors. */
function describe(o: DisplayObject): string {
  const path: string[] = [];
  for (let p: DisplayObject | null = o; p; p = p.parent) {
    path.push(p.name || (p.parent ? `[${p.parent.children.indexOf(p)}]` : "root"));
  }

  return `${path.reverse().join(".")} (${o.constructor.name})`;
}

/** Count what `o` asks of the renderer that it does not draw yet (shapes.ts, unsupported). */
function noteUnsupported(o: DisplayObject): void {
  if (o.filters.length > 0 && undrawnFilter(o.filters)) {
    unsupported.filters++;
  }
}

/**
 * Whether the placement at `places[at]` only moves a Bitmap, at `unit` of
 * Flash's pixels a stage pixel; if so, `out` is it moved onto whole pixels
 * of Flash's. Flash draws such a bitmap texel for pixel, smoothed or not,
 * on the pixel its twips round to, a fraction of 8 twips (0.4 of a pixel)
 * or more up (the bitmap-sampling case, drawn in adl).
 */
function wholePixels(places: Float64Array, at: number, unit: number, out: Float64Array): boolean {
  if (
    places[at + 1] !== 0 ||
    places[at + 2] !== 0 ||
    Math.abs(places[at] * unit - 1) > 1e-9 ||
    Math.abs(places[at + 3] * unit - 1) > 1e-9
  ) {
    return false;
  }

  out[0] = places[at];
  out[1] = 0;
  out[2] = 0;
  out[3] = places[at + 3];
  out[4] = Math.floor((Math.round(places[at + 4] * unit * 20) + 12) / 20) / unit;
  out[5] = Math.floor((Math.round(places[at + 5] * unit * 20) + 12) / 20) / unit;
  return true;
}

/**
 * Whether `placed`, a quad's texels' placement, lands each texel on one of
 * the screen's pixels, `unit` target pixels a stage pixel: axis-aligned,
 * unmirrored and a pixel a texel. Its translation is then moved onto a
 * whole pixel, as wholePixels moves a Bitmap's.
 */
function wholeTexels(placed: Float64Array, unit: number): boolean {
  if (
    placed[1] !== 0 ||
    placed[2] !== 0 ||
    Math.abs(placed[0] * unit - 1) > 1e-6 ||
    Math.abs(placed[3] * unit - 1) > 1e-6
  ) {
    return false;
  }

  placed[4] = Math.round(placed[4] * unit) / unit;
  placed[5] = Math.round(placed[5] * unit) / unit;
  return true;
}

/** A part's paint where it is a radial gradient, else null. */
function radialOf(part: PartPaint): GradientFill | null {
  const paint = part.paint;
  return paint?.type === "gradient" && paint.radial ? paint : null;
}

/** Where `o` stands on the stage, its matrices as the walk takes them, after their scroll's shift. */
function toStageFlat(o: DisplayObject): Matrix {
  let m = o.flatPlaced;
  for (let p = o.parent; p; p = p.parent) {
    m = concat(m, p.flatPlaced);
  }

  return m;
}

/** `ct` as a backend tints by it: BitmapData.draw's colour transform truncated to whole numbers. */
function tintOf(ct: ColorTransformValues): Tint {
  return [
    Math.trunc(ct.rMul * 256),
    Math.trunc(ct.gMul * 256),
    Math.trunc(ct.bMul * 256),
    Math.trunc(ct.aMul * 256),
    Math.trunc(ct.rAdd),
    Math.trunc(ct.gAdd),
    Math.trunc(ct.bAdd),
    Math.trunc(ct.aAdd),
  ];
}
