import {
  BitmapKernel,
  RASTER_GL_ADD,
  RASTER_GL_ALPHA_MASK,
  RASTER_GL_MULTIPLY,
  RASTER_GL_OFF,
  RASTER_GL_OVER,
  RASTER_GL_SCREEN,
  RASTER_MESH,
  RASTER_MIRROR,
  RASTER_PLANE,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  type RasterBlend,
  type RasterDestination,
  RasterKernel,
  type RasterKernelOptions,
  type RasterRect,
  type RasterTexture,
} from "@swf2es/native/render";
import type { Backend, Target } from "../backend.js";
import {
  CLEAR,
  COMPOSITE,
  type Commands,
  FILTER,
  HELD,
  HOLD_POP,
  HOLD_PUSH,
  LAYER_POP,
  LAYER_PUSH,
  LAYER_SOLID,
  operandBelow,
  operandMode,
  operandSolid,
  RUN,
  STENCIL_POP,
  STENCIL_PUSH,
} from "../commands.js";
import type { Filters } from "../filters.js";
import { type Geometries, samplesStage } from "../geometry.js";
import type { Keeps } from "../keeps.js";
import { RAMP_BYTES, RAMP_COUNT, RAMP_STOPS, rampOf } from "../ramps.js";
import { ROW_FLOATS, type Rows } from "../rows.js";
import {
  ADD,
  ALPHA_MASK,
  blendsDirect,
  DRAW,
  KERNEL,
  MESH,
  MIRROR,
  MULTIPLY,
  NORMAL,
  PLANE,
  RADIAL_FILL,
  REPEAT,
  readsBelow,
  SCREEN,
  type SceneList,
  SHADED,
  SMOOTH,
  SNAP,
} from "../scene.js";
import { LINE_TEXELS, type TextureData, type Textures } from "../textures.js";
import { chainRuns, runChain } from "./filters.js";

/**
 * The widest or tallest target the raster kernel draws, in samples
 * (raster.zig's max_side): 8192 pixels at 4 samples a side. A draw's
 * samples are halved till its side fits, as for a GPU's texture limit
 * (RenderView's drawAlone).
 */
const TEXTURE_LIMIT = 32768;

/** Limit all the filtered textures retained by a draw to one render arena (arena.zig). */
const OUTPUT_BYTES = 128 << 20;

/** The input to one 512 × 512 layer at most, reused until the backend goes idle. */
const FILTER_INPUT_BYTES = 1 << 20;

/**
 * The most masks a sample's count holds, the eight bits of the WebGL
 * backend's stencil (draws.ts, STENCIL_MOST): masks pushed past it are left
 * out, and their pops with them, there as here.
 */
const STENCIL_MOST = 255;

/** How an entry reads its texture, which an entry of none says nothing by. */
const SAMPLING = SMOOTH | REPEAT | MIRROR;

/** Where a row holds the line its draws read their texture on, and a radial gradient's focal point. */
const ROW_LINE = 6;
const ROW_RADIAL = 7;

/** The flags BLEND_FRONT takes from its uMode beside the mode (render's webgl/programs.ts). */
const FRESH = 64;
const SOLID_FRONT = 128;
const BELOW_STEP = 256;

/**
 * The target a draw's fills go into as the WebGL backend draws them: the
 * draw's own, or a layer on it (LAYER_PUSH, HELD), its rectangle of the
 * draw's samples; whether it is opaque throughout, as only the draw's may be
 * (Commands.opaqueStage), and a layer drawn for its blend mode alone
 * (SceneList.fresh); and the masks pushed on it, the count and those past
 * what a sample counts (the WebGL backend's Masks), each layer's from none.
 */
interface Level {
  x: number;
  y: number;
  width: number;
  height: number;
  opaque: boolean;
  fresh: boolean;
  /** How it reads what is below, and whether it is its filters' bitmap: its composite's. */
  below: number;
  solid: boolean;
  /** The samples a side it is halved to before it is composited (RasterKernel's composite). */
  coarse: number;
  depth: number;
  past: number;
}

/** Whether the machine keeps a word's low byte first, as a texel's red is in rampOf's swapped words. */
const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** An optional source-over destination. The caller owns its pixels.
 * `written` stays undefined where a regular snapshot comes back. */
interface Destination extends RasterDestination {
  written: boolean | undefined;
  /** Supply private scratch (empty to start) to reuse the snapshot buffer. */
  scratch?: Uint32Array;
}

/** A ramp built from its record (rampOf): its 256 texels, RGBA bytes, as of the texture's version. */
interface BuiltRamp {
  bytes: Uint8Array;
  words: Uint32Array;
  version: number;
}

export interface CpuBackendOptions extends RasterKernelOptions {
  /**
   * The largest target side it says it draws (Backend.textureLimit), in
   * samples: the kernel's 32768 by default. A view that draws on a GPU as
   * well passes the GPU's, so that a draw takes the same samples on either:
   * at SwiftShader's 8192, a bitmap of 2049 to 8192 pixels a side is drawn
   * at 2 samples on the GPU, and would be at 4 here. Never past 32768.
   */
  textureLimit?: number;
  /**
   * Whether it takes what the registries list as added and removed, as a
   * backend that alone draws a view's frames must (true by default); false
   * where the GPU takes them. In a shared view Textures.read borrows
   * pixels from their owners and Textures.share forwards removals.
   */
  drainsRegistries?: boolean;
}

/**
 * A backend that draws on the CPU (the CPU rasterizer's design, #1013):
 * BitmapData's draws in native's raster kernel (RasterKernel), a draw set
 * up once and drawn a band at a time, with the arithmetic of the WebGL
 * backend's fill program as SwiftShader computes it, from the same scene
 * list, rows and geometries. It draws CLEAR, and RUN of fills of one colour, of
 * textures of their own (bitmap fills, as SwiftShader's sampler reads
 * them) and of gradients, linear and radial, under their rows' transforms
 * and colour transforms, within the masks STENCIL_PUSH pushes and
 * STENCIL_POP pops: masks, scroll rectangles and a text's gutter, each a
 * mask's draws to the view (scene/masks.ts); and layers, LAYER_PUSH to
 * LAYER_POP, composited in every blend mode but a shader's, alpha masks
 * among them, a layer of one flat fill in a mode that blendsDirect drawn
 * straight onto what is below as the WebGL backend does (blendDirect), and
 * held layers (HOLD_PUSH, HELD), drawn where they are composited. Filters
 * run on resolved layers at one texel a pixel. Advanced text reads the
 * outlines uploaded for the draw, even as a stencil. `supports` says whether a
 * frame's commands ask for no more, and a draw whose commands ask for more
 * is drawn as nothing. A stage frame gives its resolved pixels to the host
 * through `takeFrame`.
 *
 * A mask is counted as the WebGL backend counts it in its stencil
 * (drawMask): its draws' triangles, whatever their colours, textures and
 * programs, raise the count of each sample they cover that all the masks
 * before it cover, once however they overlap, and lower it again as the
 * mask is popped; what is drawn between is drawn on the samples whose
 * count is that of the masks pushed. The kernel holds the counts a sample
 * of its band (RasterKernel's mask).
 *
 * A gradient's ramp, a line of the lines' texture on the GPU, built there
 * from its record (Textures.addRamp), is built here from the same record
 * by rampOf, the GPU's entries byte for byte, and given to the kernel as a
 * texture of its own, 256 texels by 1, which the row's line reads the one
 * row of; a radial gradient's fill reads it at each sample's own place
 * (the kernel's RASTER_RADIAL).
 *
 * Alone, a texture's pixels stay its registry's. When a GPU shares the
 * registries it lets them go after upload, and the CPU can ask the owner
 * for them. The kernel keeps a copy by id, generation and version. The
 * instance let go of (release), the copies go with it, and the next draw
 * copies in what it names from the registry.
 */
export class CpuBackend implements Backend {
  /** The CPU resolves a grid of samples supplied by the view, without multisampling. */
  samples = 1;
  private framePixels: Uint32Array | null = null;
  private frameClears = false;
  private presenting = false;
  /** Filters and planes kept by one view. A null records a refused plane, so
   * the draw that needs it reports the refusal once, even through nested planes. */
  private owner: Keeps | null = null;
  private readonly kept = new Map<number, RasterTexture | null>();
  private keptBytes = 0;
  readonly lost = false;
  readonly stale = false;
  readonly textureLimit: number;
  /** Draws whose commands ask for more than it draws (`supports`), drawn as nothing. */
  unsupported = 0;
  /** The target and the layers open on it, the draw's first, as snapshotArgb walks a draw. */
  private readonly levels: Level[] = [];
  private open = 0;
  /** The held layers of the draw walked: where each one's content starts and ends among the commands. */
  private readonly holdFirst: number[] = [];
  private readonly holdEnd: number[] = [];
  /** The target of the draw walked. */
  private target: Target | null = null;
  private readonly layerView = new Float32Array(4);
  private readonly layerStage = new Float32Array(4);
  /** A filtered layer's own draw's view and stage (filtered), apart from its layers'. */
  private readonly filteredView = new Float32Array(4);
  private readonly filteredStage = new Float32Array(4);
  /**
   * The outputs of the draw's filtered layers of filters that run, each as a
   * texture a layer begins holding (RasterKernel's layer): by held layer, and
   * by the LAYER_PUSH of each layer under FILTER, with where its FILTER is.
   */
  private readonly heldOutputs: (RasterTexture | null)[] = [];
  private readonly layerOutputs = new Map<number, RasterTexture>();
  private readonly filterAt = new Map<number, number>();
  /** The outputs named to the kernel's draw begun, let go of as it finishes. */
  private readonly named: number[] = [];
  /** Moves on with every output, so that no copy of one is taken for another's. */
  private outputVersion = 0;
  /** Bytes the nonempty chains need together, counted before recovering any pixels. */
  private outputBytes = 0;
  /**
   * Where the kernel's target lies on the draw's, in its samples: the draw's
   * own at none, or a filtered layer's drawn alone (filtered), which its
   * layers' rectangles are moved by.
   */
  private originX = 0;
  private originY = 0;
  /** native's filter kernels, which applyFilter runs, made as a chain first runs. */
  private bitmaps: BitmapKernel | null = null;
  private filterInput: Uint32Array | null = null;
  /**
   * The pixels of the filtered layers whose chains ran, of every draw, a
   * nested one's counted once: the area the checking drawer allows its
   * outliers in (docs/cpu-raster.md, section 5).
   */
  filteredPixels = 0;
  /**
   * The last draw's filtered layers whose chains ran, in its pixels: x, y,
   * width and height of each, a nested one's within its outer one's.
   */
  readonly filteredRects: number[] = [];
  /** Scratch for the union of two or more filtered rectangles (coveredPixels). */
  private readonly filterOrder: number[] = [];
  private filterRight: Uint32Array | null = null;
  private readonly rect: RasterRect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly blend: RasterBlend = {
    gl: 0,
    mode: 0,
    fresh: false,
    solid: false,
    below: 0,
    rows: null,
    row: 0,
  };
  /**
   * Draws the kernel could not take, drawn as nothing: past its limits, or
   * out of memory, as a draw is whose textures are more than its instance's
   * 128 MiB together (one past some 30 million texels, or several that
   * large), which a GPU with the memory draws.
   */
  refused = 0;
  private width = 0;
  private height = 0;
  private readonly kernel: RasterKernel;
  private readonly drains: boolean;
  private outlines: Float32Array | null = null;
  private segments = 0;
  /** The fill program's uView for the draw begun, as the WebGL backend's drawInto sets it. */
  private readonly view = new Float32Array(4);
  private unit = 1;
  private drawWidth = 0;
  private drawHeight = 0;
  private drawSamples = 1;
  /** The stage fill program's uStage for the draw begun. */
  private readonly stage = new Float32Array(4);
  /** Owners to ask for pixels only after the whole plan passed the feature probe. */
  private readonly needed: number[] = [];
  /** Only a shared, single-threaded draw can use the instance's copy alone. */
  private readonly reuse: boolean;
  private sources: Textures | null = null;
  private readonly load = (id: number): Uint8Array | null => {
    const bytes = this.sources?.read(id)?.pixels;
    return bytes instanceof Uint8Array ? bytes : null;
  };
  /** Only the registry owns these pixels once the snapshot ends. */
  private readonly borrowed: number[] = [];
  /**
   * Only the registry the copies belong to. A WeakRef would keep each
   * registry alive until a synchronous batch of draws yields.
   */
  private registry: WeakSet<Textures> | null = null;
  /** Each texture as the kernel is told of it, by id: one object a texture, filled as it is named. */
  private readonly told: (RasterTexture | undefined)[] = [];
  /** The ramps built from their records, by their textures' ids. */
  private readonly ramps: (BuiltRamp | undefined)[] = [];

  /** The raster kernel's options among `options`: SwiftShader's 4 sub-pixel bits by default. */
  constructor(options: CpuBackendOptions = {}) {
    const { textureLimit = TEXTURE_LIMIT, drainsRegistries = true, ...kernel } = options;
    if (!Number.isInteger(textureLimit) || textureLimit < 1 || textureLimit > TEXTURE_LIMIT) {
      throw new RangeError(`texture limit ${textureLimit} is not from 1 to ${TEXTURE_LIMIT}`);
    }

    this.textureLimit = textureLimit;
    this.drains = drainsRegistries;
    this.reuse = !this.drains && !kernel.threads;
    this.kernel = new RasterKernel(kernel);
  }

  /** A shared view needs the GPU to take the registry lists. */
  get drainsRegistries(): boolean {
    return this.drains;
  }

  /** A failed raster draw can leave the filter instance or shared buffers to release when idle. */
  get held(): boolean {
    return (
      this.kernel.held ||
      !!this.bitmaps?.capacity ||
      this.kernel.sharedBytes > 0 ||
      this.filterInput !== null
    );
  }

  /** The bytes of the textures' copies the kernel's instance holds. */
  get textureBytes(): number {
    return this.kernel.textureBytes;
  }

  /** How many times a texture's pixels were copied into the kernel's instance. */
  get textureCopies(): number {
    return this.kernel.textureCopies;
  }

  /** How many bands the kernel's threads drew (RasterKernelOptions.threads). */
  get threadBands(): number {
    return this.kernel.threadBands;
  }

  /** How many threads draw bands besides the caller's: those started that have loaded. */
  get threads(): number {
    return this.kernel.threads;
  }

  /** The kernel's threads started ahead of the first large draw: how many loaded (RasterKernel.startThreads). */
  startThreads(): Promise<number> {
    return this.kernel.startThreads();
  }

  /**
   * The kernel's instance let go of, and its memory with it, for the next
   * draw to make another: what holds the backend calls it once draws stop
   * coming, as the player lets its draw kernel go once idle.
   */
  release(): void {
    this.framePixels = null;
    this.forgetKept();
    this.outlines = null;
    this.segments = 0;
    this.ramps.length = 0;
    this.filterOrder.length = 0;
    this.filterRight = null;
    this.filterInput = null;
    this.kernel.release();
    this.bitmaps?.dispose();
    this.bitmaps = null;
  }

  get targetWidth(): number {
    return this.width;
  }

  get targetHeight(): number {
    return this.height;
  }

  /** The target's size in samples, including the host's supersampling grid. */
  resize(width: number, height: number): void {
    this.framePixels = null;
    this.width = width;
    this.height = height;
  }

  /** Never stale, so frames never wait on it. */
  resume(): boolean {
    return true;
  }

  /** Nothing of it is ever lost: nothing to make again, and no geometry to give back. */
  restore(_geometries: Geometries): void {}

  /** Never called: what it draws on is never lost, so no listener is kept. */
  onRestore(_listener: () => void): void {}

  /**
   * Take ownership of the last stage frame, top-down premultiplied ARGB.
   * Null after a failed draw, resize, release or an earlier take.
   */
  takeFrame(opaque = false): Uint32Array | null {
    const pixels = this.framePixels;
    this.framePixels = null;
    // Erase and alpha need the real alpha for later blends. Only the
    // final copy to an opaque surface discards it, as on a WebGL canvas.
    if (pixels && opaque && this.frameClears) {
      for (let i = 0; i < pixels.length; i++) {
        pixels[i] |= 0xff000000;
      }
    }

    return pixels;
  }

  /** Resolve the stage's sample grid in bands, as for a bitmap draw. */
  execute(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
  ): void {
    this.framePixels = null;
    this.frameClears = commands.clearsTarget;
    if (this.drains && this.owner !== keeps) {
      this.forgetKept();
      this.owner = keeps;
    }

    this.presenting = true;
    try {
      const { pixel, width, height } = target;
      const n =
        (pixel === 2 || pixel === 4) && width % pixel === 0 && height % pixel === 0 ? pixel : 1;
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 1 ||
        height < 1 ||
        Math.max(width, height) > this.textureLimit ||
        (width / n) * (height / n) * 4 > OUTPUT_BYTES
      ) {
        this.filteredRects.length = 0;
        this.take(geometries, textures, keeps);
        this.refused++;
        return;
      }

      this.framePixels = this.trySnapshotArgb(
        commands,
        scene,
        rows,
        geometries,
        textures,
        filters,
        keeps,
        target,
        width / n,
        height / n,
        n,
      );
    } finally {
      this.presenting = false;
      // The view marked this frame's layers for reuse before the draw.
      // On failure their pixels may still be the previous frame's.
      if (!this.framePixels) {
        this.forgetKept();
      }
    }
  }

  private forgetKept(): void {
    this.owner?.lost();
    this.owner = null;
    for (const texture of this.kept.values()) {
      if (texture) {
        this.kernel.dropTexture(texture.id);
      }
    }

    this.kept.clear();
    this.keptBytes = 0;
  }

  private dropKept(id: number): void {
    const old = this.kept.get(id);
    if (old) {
      this.kernel.dropTexture(old.id);
      this.keptBytes -= old.width * old.height * 4;
    }

    this.kept.delete(id);
  }

  /**
   * Whether it draws every command of a frame as the GPU does: CLEAR, of
   * the draw's own target alone; STENCIL_PUSH and STENCIL_POP, including
   * meshes, which a mask covers as fills, and advanced text,
   * which covers its ink alone, each pop after a push on the same target.
   * RUN draws normal blends, including drawTriangles meshes, planes this
   * backend drew and advanced text with its outlines. It excludes shader fills.
   * It draws entries whose
   * geometries' arrays are held or whose geometries are gone (the GPU
   * draws nothing for those), and whose
   * textures, where they name any, are gone (nothing again) or hold bytes,
   * one colour or a ramp's record here: no host image, no floats. A line of
   * the lines' texture, as a gradient's ramp is, must be read on its own
   * line by its row (Rows.line), unsmoothed and at no vertex the stage's
   * pixel (TARGET_TEXEL), and a record must hold 1 to RAMP_STOPS stops; a
   * textured entry whose row holds a focal point
   * (Rows.radial) must be a radial gradient's (RADIAL_FILL), as which
   * program draws it is else its run's to say. LAYER_PUSH and LAYER_POP,
   * each pop after a push of its own, in any blend mode but a shader's
   * (KERNEL), and HOLD_PUSH, HOLD_POP and HELD, a held layer's content its
   * draws, masks and the held layers before it. COMPOSITE draws a kept
   * output from the stage's earlier frame. Filters run at one texel
   * per pixel (chainRuns). A layer halved to whole pixels must lie on
   * whole pixels. False for any other command or flag, a geometry whose
   * arrays are released or a texture with no CPU source. What it accepts the
   * kernel may still refuse whole, as it reads the arrays: a fill whose
   * colours are not half its positions, an input past its 48 MiB, memory
   * it runs out of, layers nested deeper than its memory holds; such a
   * draw is drawn as nothing and counted (refused).
   */
  supports(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters | null = null,
    target: Target | null = null,
  ): boolean {
    this.needed.length = 0;
    this.outputBytes = 0;
    const ops = commands.ops;
    const params = commands.params;
    // A draw that says none halves nothing, as the WebGL backend's filters take it.
    const pixel = target?.filterPixel ?? 1;
    // The masks pushed and not popped on each target open, the draw's first, and where each
    // layer's params are; and the held layers.
    const pushed = [0];
    const rects = [0];
    let holds = 0;
    let ahead = true;
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      const op = ops[at];
      if (op !== HOLD_PUSH) {
        ahead = false;
      }

      switch (op) {
        case CLEAR:
          if (pushed.length > 1) {
            return false;
          }

          break;
        case STENCIL_PUSH:
        case STENCIL_POP: {
          // A pop with no push before it is no planner's: the GPU's count would go below nothing.
          const top = pushed.length - 1;
          pushed[top] += op === STENCIL_PUSH ? 1 : -1;
          if (
            pushed[top] < 0 ||
            !this.maskSupported(scene, geometries, ops[at + 1], ops[at + 1] + ops[at + 2])
          ) {
            return false;
          }

          break;
        }

        case RUN:
          if (
            ops[at + 3] !== NORMAL ||
            !this.runSupported(
              scene,
              rows,
              geometries,
              textures,
              ops[at + 1],
              ops[at + 1] + ops[at + 2],
            )
          ) {
            return false;
          }

          break;
        case LAYER_PUSH:
          if (this.drawsDirect(commands, k, scene, geometries, textures)) {
            if (
              !this.runSupported(scene, rows, geometries, textures, ops[at + 5], ops[at + 5] + 1)
            ) {
              return false;
            }

            // Its run and its pop with it.
            k += 2;
            break;
          }

          pushed.push(0);
          rects.push(ops[at + 1]);
          break;
        case FILTER:
          if (
            pushed.length === 1 ||
            !onPixels(params, rects[rects.length - 1], pixel) ||
            !this.chainRuns(filters, ops[at + 1], textures, target, params, rects[rects.length - 1])
          ) {
            return false;
          }

          break;
        case LAYER_POP:
          if (pushed.length === 1 || ops[at + 1] >= KERNEL) {
            return false;
          }

          pushed.pop();
          rects.pop();
          break;
        case HOLD_PUSH: {
          // Before anything else, as the planner puts them, each of draws, masks and the held
          // layers before it, and of no filters.
          if (!ahead || !onPixels(params, ops[at + 1], pixel)) {
            return false;
          }

          let masks = 0;
          let end = k + 1;
          for (; end < commands.length && ops[end * 4] !== HOLD_POP; end++) {
            const op = ops[end * 4];
            const first = ops[end * 4 + 1];
            const last = first + ops[end * 4 + 2];
            if (op === RUN) {
              if (
                ops[end * 4 + 3] !== NORMAL ||
                !this.runSupported(scene, rows, geometries, textures, first, last)
              ) {
                return false;
              }
            } else if (op === STENCIL_PUSH || op === STENCIL_POP) {
              masks += op === STENCIL_PUSH ? 1 : -1;
              if (masks < 0 || !this.maskSupported(scene, geometries, first, last)) {
                return false;
              }
            } else if (
              op !== HELD ||
              ops[end * 4 + 1] >= holds ||
              operandMode(ops[end * 4 + 2]) >= KERNEL
            ) {
              return false;
            }
          }

          const chain = ops[end * 4 + 1];
          if (
            end === commands.length ||
            !this.chainRuns(filters, chain, textures, target, params, ops[at + 1])
          ) {
            return false;
          }

          holds++;
          k = end;
          break;
        }

        case COMPOSITE: {
          const p = ops[at + 1];
          const output = this.kept.get(params[p + 4]);
          if (
            !output ||
            operandMode(ops[at + 2]) >= KERNEL ||
            !onPixels(params, p, pixel) ||
            output.width * pixel !== params[p + 2] ||
            output.height * pixel !== params[p + 3]
          ) {
            return false;
          }

          this.outputBytes += output.width * output.height * 4;
          break;
        }

        case HELD:
          if (ops[at + 1] >= holds || operandMode(ops[at + 2]) >= KERNEL) {
            return false;
          }

          break;
        default:
          return false;
      }
    }

    return true;
  }

  /**
   * The commands drawn at `samples` times the size of a `width` by `height`
   * bitmap a side, halved till a sample a pixel: premultiplied RGBA bytes, a
   * row at a time from the top, as Backend's snapshot gives them.
   */
  snapshot(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint8Array {
    const words = this.snapshotArgb(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      keeps,
      target,
      width,
      height,
      samples,
    );
    return asRgba(words);
  }

  /**
   * The commands drawn as `snapshot` draws them, as the kernel writes them:
   * premultiplied ARGB words, as BitmapData holds its pixels, with no swap
   * to RGBA and back. Clear where `supports` refuses the commands, or the
   * kernel the draw, each counted (unsupported, refused).
   */
  snapshotArgb(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): Uint32Array {
    const pixels = this.trySnapshotArgb(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      keeps,
      target,
      width,
      height,
      samples,
    );
    return pixels ?? new Uint32Array(Math.max(0, width) * Math.max(0, height));
  }

  /**
   * As snapshotArgb, but null on refusal so a shared view can use its GPU.
   * If given a destination, try to composite over it in the kernel. On
   * success return its pixels and say whether any were written. Otherwise
   * return the snapshot for the caller to composite as usual.
   */
  trySnapshotArgb(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
    over?: Destination,
  ): Uint32Array | null {
    if (over) {
      over.written = undefined;
    }
    this.filteredRects.length = 0;
    this.take(geometries, textures, keeps);
    if (width <= 0 || height <= 0) {
      return new Uint32Array(0);
    }

    const result = this.snapshotResult(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      target,
      width,
      height,
      samples,
      over,
    );
    if (result === undefined) {
      this.unsupported++;
      return null;
    }
    if (result === null) {
      this.refused++;
    }

    return result;
  }

  /** A plane is a pass of a larger draw. Leave counting an unsupported
   * source (undefined) or a refusal (null) to that draw. */
  private snapshotResult(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    target: Target,
    width: number,
    height: number,
    samples: number,
    over?: Destination,
  ): Uint32Array | null | undefined {
    try {
      if (!this.supports(commands, scene, rows, geometries, textures, filters, target)) {
        return undefined;
      }

      if (this.outputBytes >= OUTPUT_BYTES) {
        return null;
      }

      // Only now may a source trigger a GPU readback. A later feature
      // sending the draw to WebGL must leave earlier sources there.
      for (const id of this.needed) {
        const texture = textures.read(id);
        if (!texture || !readable(texture)) {
          return undefined;
        }
      }

      this.sources = textures;
      return this.drawArgb(
        commands,
        scene,
        rows,
        geometries,
        textures,
        filters,
        target,
        width,
        height,
        samples,
        over,
      );
    } catch (error) {
      // The walk or the destination allocation can fail after begin and
      // before finish has a chance to release the geometry and textures.
      this.kernel.cancel();
      throw error;
    } finally {
      // There may never be another draw to replace a filtered layer or
      // drain the registry's removals. Drop these references even on refusal.
      this.sources = null;
      this.target = null;
      this.blend.rows = null;
      this.forgetOutputs();
      this.heldOutputs.length = 0;
      this.layerOutputs.clear();
      this.filterAt.clear();
      for (const id of this.borrowed) {
        const texture = this.told[id];
        if (texture) {
          texture.pixels = null;
        }
      }
      this.borrowed.length = 0;
      textures.endReads();
    }
  }

  private drawArgb(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    target: Target,
    width: number,
    height: number,
    samples: number,
    over?: Destination,
  ): Uint32Array | null {
    // The view the WebGL backend's drawInto sets for a draw's layer, the target's size, its
    // corner the stage's origin moved by the target's x and y. The target is the draw's samples,
    // `width` by `height` times `samples` (drawAlone), which the kernel's grid is too.
    const view = this.view;
    view[0] = (2 * target.scale) / target.width;
    view[1] = (2 * target.scale) / target.height;
    view[2] = -1 + (2 * target.x) / target.width;
    view[3] = -(1 - (2 * target.y) / target.height);
    this.unit = target.scale / target.pixel;
    // And its uStage: a sample's place in the stage's pixels, which a collapsed fill reads its
    // texture by (TARGET_TEXEL).
    const stage = this.stage;
    stage[0] = -target.x;
    stage[1] = -target.y;
    stage[2] = 1;
    stage[3] = 1 / target.scale;
    this.drawWidth = width;
    this.drawHeight = height;
    this.drawSamples = samples;

    const kernel = this.kernel;
    const ops = commands.ops;
    this.target = target;
    // The held layers, ahead of the rest, drawn where they are composited (HELD).
    let k = 0;
    let holds = 0;
    for (; k < commands.length && ops[k * 4] === HOLD_PUSH; k++, holds++) {
      this.holdFirst[holds] = k;
      while (ops[k * 4] !== HOLD_POP) {
        k++;
      }

      this.holdEnd[holds] = k;
    }

    // The filtered layers whose chains run, each drawn and filtered first, as the GPU's are.
    if (!this.filterAll(commands, scene, rows, geometries, textures, filters, holds, k)) {
      return null;
    }

    // The draw's own target first, a layer the target's size to the WebGL backend (`canvas`).
    this.open = 0;
    this.originX = 0;
    this.originY = 0;
    this.openLevel(0, 0, target.width, target.height, commands.opaqueStage, false, 0, false);
    this.begin(0);
    this.walk(commands, scene, rows, geometries, textures, k, commands.length);
    // Every source, including the destination itself, is taken by
    // the kernel before any of the store's pixels can be overwritten.
    let pixels: Uint32Array | undefined;
    if (over) {
      const written = kernel.tryOver(over);
      if (written !== null) {
        over.written = written;
        pixels = over.readable;
      }
    }
    let drawn = true;
    if (!pixels) {
      const size = width * height;
      if (over?.scratch) {
        if (over.scratch.length < size) {
          over.scratch = new Uint32Array(size);
        }

        pixels = over.scratch.length === size ? over.scratch : over.scratch.subarray(0, size);
      } else {
        pixels = new Uint32Array(size);
      }

      drawn = kernel.finish(pixels);
    }
    this.filteredPixels += this.coveredPixels(width, height);
    return drawn ? pixels : null;
  }

  /** Count the pixels covered by one or more filtered layers, including overlaps only once. */
  private coveredPixels(width: number, height: number): number {
    const rects = this.filteredRects;
    if (rects.length === 0) {
      return 0;
    }

    if (rects.length === 4) {
      const x0 = Math.max(0, rects[0]);
      const y0 = Math.max(0, rects[1]);
      const x1 = Math.min(width, rects[0] + rects[2]);
      const y1 = Math.min(height, rects[1] + rects[3]);
      return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    }

    // Visit the layers by left edge. On each row, any earlier layer
    // reaching past this one's start covers the whole interval to its
    // right edge. Only the part past the furthest edge can add pixels.
    const order = this.filterOrder;
    order.length = rects.length / 4;
    for (let i = 0; i < order.length; i++) {
      order[i] = i * 4;
    }
    order.sort((a, b) => rects[a] - rects[b]);

    if (!this.filterRight || this.filterRight.length < height) {
      this.filterRight = new Uint32Array(height);
    } else {
      this.filterRight.fill(0, 0, height);
    }
    const right = this.filterRight;
    let count = 0;
    for (const r of order) {
      const x0 = Math.max(0, rects[r]);
      const x1 = Math.min(width, rects[r] + rects[r + 2]);
      const y1 = Math.min(height, rects[r + 1] + rects[r + 3]);
      for (let y = Math.max(0, rects[r + 1]); y < y1; y++) {
        const start = Math.max(x0, right[y]);
        if (x1 > start) {
          count += x1 - start;
          right[y] = x1;
        }
      }
    }

    return count;
  }

  /**
   * The output of every filtered layer of the draw whose chain runs (its
   * holds `holds` held layers, the stage's commands from `from`): its
   * content drawn alone, resolved to the bitmap's pixels and filtered there
   * (filtered), held layers first, and a layer's under FILTER before the
   * layers it lies in, as the commands end them. False where a draw or a
   * filter was refused.
   */
  private filterAll(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    holds: number,
    from: number,
  ): boolean {
    const ops = commands.ops;
    for (let h = 0; h < holds; h++) {
      const first = this.holdFirst[h] as number;
      const end = this.holdEnd[h] as number;
      const chain = ops[end * 4 + 1];
      this.heldOutputs[h] = null;
      if (emptyChain(filters, chain)) {
        continue;
      }

      const output = this.filtered(
        commands,
        scene,
        rows,
        geometries,
        textures,
        filters,
        ops[first * 4 + 1],
        false,
        first + 1,
        end,
        chain,
      );
      if (!output) {
        return false;
      }

      this.heldOutputs[h] = output;
    }

    const pushes: number[] = [];
    for (let k = from; k < commands.length; k++) {
      const at = k * 4;
      switch (ops[at]) {
        case LAYER_PUSH:
          if (this.drawsDirect(commands, k, scene, geometries, textures)) {
            k += 2;
          } else {
            pushes.push(k);
          }

          break;
        case LAYER_POP: {
          const push = pushes.pop() as number;
          const keep = ops[at + 3];
          if (this.presenting && keep >= 0 && this.owner?.holds(keep)) {
            this.dropKept(keep);
            const output = this.layerOutputs.get(push);
            const bytes = output ? output.width * output.height * 4 : 0;
            if (output && this.keptBytes + bytes <= OUTPUT_BYTES) {
              this.kept.set(keep, output);
              this.keptBytes += bytes;
            } else {
              // An empty chain runs in the bands themselves. Draw it
              // again, as for a layer that would exceed the cache budget.
              this.owner.remove(keep);
            }
          }

          break;
        }
        case FILTER: {
          const chain = ops[at + 1];
          const push = pushes[pushes.length - 1] as number;
          if (emptyChain(filters, chain)) {
            break;
          }

          const output = this.filtered(
            commands,
            scene,
            rows,
            geometries,
            textures,
            filters,
            ops[push * 4 + 1],
            (ops[push * 4 + 3] & 1) === 1,
            push + 1,
            k,
            chain,
          );
          if (!output) {
            return false;
          }

          this.layerOutputs.set(push, output);
          this.filterAt.set(push, k);
          break;
        }
      }
    }

    return true;
  }

  /**
   * A filtered layer's output, as the WebGL backend's planChain makes it in
   * a draw at a texel a pixel: its content, commands `from` up to `end`,
   * drawn alone over its rectangle, params from `p`, at the draw's samples,
   * fresh or not, and halved to the bitmap's pixels as the draw's output is
   * (the kernel's resolve, each halving a half up); chain `chain` of
   * `filters` run over those at a unit a pixel by native's kernels, as
   * applyFilter runs them (runChain); as a texture of RGBA bytes, which a
   * layer then begins holding, a texel a pixel. Null where the kernel
   * refused the draw or a filter.
   */
  private filtered(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    p: number,
    fresh: boolean,
    from: number,
    end: number,
    chain: number,
  ): RasterTexture | null {
    const target = this.target as Target;
    const params = commands.params;
    const n = target.filterPixel;
    const x = params[p];
    const y = params[p + 1];
    const width = params[p + 2];
    const height = params[p + 3];
    const w = width / n;
    const h = height / n;
    layerViewOf(target, x, y, width, height, this.filteredView, this.filteredStage);
    this.kernel.begin({
      width: w,
      height: h,
      samples: n,
      pixel: target.pixel,
      view: this.filteredView,
      unit: this.unit,
      clear: 0,
      stage: this.filteredStage,
    });
    this.open = 0;
    this.originX = x;
    this.originY = y;
    this.openLevel(x, y, width, height, false, fresh, 0, false);
    this.walk(commands, scene, rows, geometries, textures, from, end);

    this.bitmaps ??= new BitmapKernel();
    const bitmaps = this.bitmaps;
    const size = w * h;
    const spare = this.filterInput;
    const buffer = spare && spare.length >= size ? spare : new Uint32Array(size);
    const pixels = buffer.length === size ? buffer : buffer.subarray(0, size);

    // A layer owns the input until we know which pixels its chain returns.
    if (buffer === spare) {
      this.filterInput = null;
    }

    const drawn = this.kernel.finish(pixels);
    this.forgetOutputs();
    if (!drawn) {
      return null;
    }

    let output = runChain(bitmaps, filters, chain, textures, pixels, w, h);
    if (!output) {
      return null;
    }

    // A chain with a missing map may return its input. A kept texture
    // must own its pixels and count the full allocation against its limit.
    if (output.buffer === buffer.buffer && output.byteLength < buffer.byteLength) {
      output = output.slice();
    }

    if (
      this.bitmaps === bitmaps &&
      output.buffer !== buffer.buffer &&
      buffer.byteLength <= FILTER_INPUT_BYTES
    ) {
      this.filterInput = buffer;
    }

    // Inside a plane these are local supersampled texels. They give
    // no rectangle in the pixels the checking drawer compares.
    if (target.planeUnits === undefined) {
      this.filteredRects.push(x / n, y / n, w, h);
    }

    return this.output(output, w, h);
  }

  private output(pixels: Uint32Array, width: number, height: number): RasterTexture {
    // A kept output can be drawn beside one made this frame. Give each
    // its own id, distinct also from the registry's non-negative ids.
    this.outputVersion++;
    return {
      id: -this.outputVersion,
      generation: 0,
      version: this.outputVersion,
      width,
      height,
      pixels: asRgba(pixels),
      fill: 0,
    };
  }

  /** The outputs the kernel's draw named let go of from its instance: each is of one draw. */
  private forgetOutputs(): void {
    for (const id of this.named) {
      this.kernel.dropTexture(id);
    }

    this.named.length = 0;
  }

  /**
   * Whether chain `chain` of `filters` runs on the CPU (chainRuns), in a
   * draw into a bitmap at a texel a pixel, whose filters run at its pixels
   * (`target`'s filterPixel its samples, at a unit a pixel).
   */
  private chainRuns(
    filters: Filters | null,
    chain: number,
    textures: Textures,
    target: Target | null,
    params: Float32Array,
    p: number,
  ): boolean {
    if (emptyChain(filters, chain)) {
      return true;
    }

    if (
      !filters ||
      !target ||
      !(chain >= 0 && chain + 1 < filters.chains.length) ||
      (target.planeUnits === undefined
        ? target.filterPixel !== target.pixel
        : target.filterPixel !== 1 ||
          !(target.planeUnits > 0 && target.planeUnits <= target.scale)) ||
      (!this.presenting && target.scale !== target.pixel) ||
      target.resolution !== 1 ||
      !chainRuns(
        filters,
        chain,
        textures,
        this.needed,
        Math.fround(target.planeUnits ?? target.scale / target.pixel),
      )
    ) {
      return false;
    }

    // Even a tiny target can have a shadow many thousands of pixels away.
    // The full layer becomes an RGBA texture, however small its visible part.
    const w = params[p + 2] / target.filterPixel;
    const h = params[p + 3] / target.filterPixel;
    const side = Math.min(TEXTURE_SIDE, TEXTURE_LIMIT / target.filterPixel);
    this.outputBytes +=
      Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= side && h <= side
        ? w * h * 4
        : OUTPUT_BYTES;
    return true;
  }

  /**
   * Commands `from` up to `end` of a draw named to the kernel, onto the
   * target or layer open: what each one draws, as the WebGL backend's run
   * draws it.
   */
  private walk(
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    from: number,
    end: number,
  ): void {
    const kernel = this.kernel;
    const ops = commands.ops;
    const params = commands.params;
    for (let k = from; k < end; k++) {
      const at = k * 4;
      const level = this.levels[this.open - 1] as Level;
      switch (ops[at]) {
        case CLEAR: {
          // The whole target, whatever masks are pushed, and its samples' counts of them with it,
          // as the GPU clears its stencil: what was drawn before goes, masks' draws too. The masks
          // stay pushed, covering nothing.
          const p = ops[at + 1];
          this.begin(
            ((byteOf(params[p + 3]) << 24) |
              (byteOf(params[p]) << 16) |
              (byteOf(params[p + 1]) << 8) |
              byteOf(params[p + 2])) >>>
              0,
          );
          break;
        }

        case STENCIL_PUSH:
        case STENCIL_POP: {
          // A mask pushed or popped (drawMask): past the most a sample counts it is left out, and
          // its pop with it, so that what lies in it is drawn within the masks before it alone.
          const push = ops[at] === STENCIL_PUSH;
          if (push ? level.depth >= STENCIL_MOST || level.past > 0 : level.past > 0) {
            level.past += push ? 1 : -1;
            break;
          }

          level.depth -= push ? 0 : 1;
          for (let i = ops[at + 1], last = i + ops[at + 2]; i < last; i++) {
            const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
            if (data?.glyphs) {
              kernel.glyphs(
                data.glyphs,
                data.indices,
                rows.data,
                scene.row[i],
                this.outlines as Float32Array,
                this.segments,
                level.depth,
                push,
              );
            } else if (data) {
              kernel.mask(
                data.positions,
                data.indices,
                rows.data,
                scene.row[i],
                scene.sampler[i] & SNAP ? RASTER_SNAP : 0,
                level.depth,
                push,
              );
            }
          }

          level.depth += push ? 1 : 0;
          break;
        }

        case RUN:
          this.fillRun(
            scene,
            rows,
            geometries,
            textures,
            ops[at + 1],
            ops[at + 1] + ops[at + 2],
            level.depth,
            null,
            null,
          );
          break;
        case LAYER_PUSH: {
          if (this.drawsDirect(commands, k, scene, geometries, textures)) {
            this.drawDirect(commands, k, scene, rows, geometries, textures, level);
            // Its run and its pop with it.
            k += 2;
            break;
          }

          const p = ops[at + 1];
          const output = this.layerOutputs.get(k);
          this.pushLayer(
            params[p],
            params[p + 1],
            params[p + 2],
            params[p + 3],
            (ops[at + 3] & 1) === 1,
            ops[at + 3] >> 1,
            (ops[at + 2] & LAYER_SOLID) !== 0,
            output ?? null,
          );
          // Filtered already, its output held from the start: on to its pop.
          if (output) {
            k = this.filterAt.get(k) as number;
          }

          break;
        }

        case FILTER:
          // Of no filters (supports), it halves the layer to the bitmap's pixels and back.
          level.coarse = (this.target as Target).filterPixel ?? 1;
          break;
        case LAYER_POP:
          this.popLayer(rows, ops[at + 1], ops[at + 2]);
          break;
        case COMPOSITE:
        case HELD: {
          // Its content drawn into a layer of its own here, halved as its chain is planned, then
          // composited as the WebGL backend composites its output (compositeHeld).
          const kept = ops[at] === COMPOSITE;
          const hold = ops[at + 1];
          const first = this.holdFirst[hold] as number;
          const p = kept ? hold : ops[first * 4 + 1];
          const operand = ops[at + 2];
          const output = kept
            ? (this.kept.get(params[p + 4]) as RasterTexture)
            : (this.heldOutputs[hold] ?? null);
          this.pushLayer(
            params[p],
            params[p + 1],
            params[p + 2],
            params[p + 3],
            false,
            operandBelow(operand),
            operandSolid(operand),
            output,
          );
          if (output) {
            this.popLayer(rows, operandMode(operand), ops[at + 3]);
            break;
          }

          this.walk(
            commands,
            scene,
            rows,
            geometries,
            textures,
            first + 1,
            this.holdEnd[hold] as number,
          );
          (this.levels[this.open - 1] as Level).coarse = (this.target as Target).filterPixel ?? 1;
          this.popLayer(rows, operandMode(operand), ops[at + 3]);
          break;
        }
      }
    }
  }

  /**
   * A level opened over a rectangle of the draw's target, opaque or not,
   * fresh or not, its composite reading what is below as `below` says and
   * of its filters' bitmap or not, with no masks pushed and drawn as it is.
   */
  private openLevel(
    x: number,
    y: number,
    width: number,
    height: number,
    opaque: boolean,
    fresh: boolean,
    below: number,
    solid: boolean,
  ): void {
    let level = this.levels[this.open];
    if (!level) {
      level = { x, y, width, height, opaque, fresh, below, solid, coarse: 1, depth: 0, past: 0 };
      this.levels[this.open] = level;
    }

    level.x = x;
    level.y = y;
    level.width = width;
    level.height = height;
    level.opaque = opaque;
    level.fresh = fresh;
    level.below = below;
    level.solid = solid;
    level.coarse = 1;
    level.depth = 0;
    level.past = 0;
    this.open++;
  }

  /**
   * A layer begun over a rectangle of the draw's target, as the WebGL
   * backend's LAYER_PUSH begins one: the view its fills are drawn through
   * the one drawInto sets for it, its rows running down from its corner.
   */
  private pushLayer(
    x: number,
    y: number,
    width: number,
    height: number,
    fresh: boolean,
    below: number,
    solid: boolean,
    output: RasterTexture | null = null,
  ): void {
    const target = this.target as Target;
    layerViewOf(target, x, y, width, height, this.layerView, this.layerStage);
    // On the kernel's target, which a filtered layer drawn alone moves.
    const rect = this.rect;
    rect.x = x - this.originX;
    rect.y = y - this.originY;
    rect.width = width;
    rect.height = height;
    this.openLevel(x, y, width, height, false, fresh, below, solid);
    // A filtered layer's output, a texel a pixel of the bitmap, as the GPU's draws it back.
    if (output) {
      this.named.push(output.id);
    }

    this.kernel.layer(rect, this.layerView, this.layerStage, output, target.filterPixel);
  }

  /**
   * The layer open composited onto the target or layer below it in blend
   * mode `mode`, coloured by row `row` (or -1), within the masks pushed
   * there (Compositor.compositeLayer, maskBy).
   */
  private popLayer(rows: Rows, mode: number, row: number): void {
    this.open--;
    const open = this.levels[this.open] as Level;
    const under = this.levels[this.open - 1] as Level;
    const blend = this.blendOf(mode, under, open.below, open.solid, rows, row);
    this.kernel.composite(blend, under.depth, open.coarse);
  }

  /**
   * How a layer, of its filters' bitmap or not (`solid`) and reading what is
   * below as `below` says, is composited onto `under` in blend mode `mode`,
   * as Compositor.compositeLayer sets it: through GL's blending where that
   * computes the mode, maskedCompositeFragment for an alpha mask, and
   * BLEND_FRONT for other modes that read the destination.
   */
  private blendOf(
    mode: number,
    under: Level,
    below: number,
    solid: boolean,
    rows: Rows,
    row: number,
  ): RasterBlend {
    const reads = mode !== ALPHA_MASK && readsBelow(mode, under.opaque, below);
    const uMode =
      (reads ? mode : NORMAL) +
      (under.fresh ? FRESH : 0) +
      (solid ? SOLID_FRONT : 0) +
      below * BELOW_STEP;
    const blend = this.blend;
    blend.gl = reads ? RASTER_GL_OFF : glBlendOf(mode);
    blend.mode = uMode & (FRESH - 1);
    blend.fresh = (uMode & FRESH) !== 0;
    blend.solid = (uMode & SOLID_FRONT) !== 0;
    blend.below = Math.trunc(uMode / BELOW_STEP);
    blend.rows = row >= 0 ? rows.data : null;
    blend.row = row >= 0 ? row : 0;
    return blend;
  }

  /**
   * Whether the layer pushed at command `k` is drawn straight onto the
   * target below, as the WebGL backend's drawsDirect finds: unfiltered, not
   * kept, one run of a flat geometry alone drawn normally in it, in a mode
   * that blendsDirect, of no mesh, plane or shader fill, no glyphs, at no
   * vertex the stage's pixel, and of no texture gone (Draws.blendable).
   */
  private drawsDirect(
    commands: Commands,
    k: number,
    scene: SceneList,
    geometries: Geometries,
    textures: Textures,
  ): boolean {
    const ops = commands.ops;
    const at = k * 4;
    const run = at + 4;
    const pop = at + 8;
    if (
      !(
        k + 2 < commands.length &&
        ops[at + 2] === 0 &&
        ops[run] === RUN &&
        ops[run + 2] === 1 &&
        ops[run + 3] === NORMAL &&
        ops[pop] === LAYER_POP &&
        ops[pop + 3] < 0 &&
        blendsDirect(ops[pop + 1])
      )
    ) {
      return false;
    }

    const i = ops[run + 1];
    if (scene.kind[i] !== DRAW || scene.sampler[i] & (MESH | PLANE | SHADED)) {
      return false;
    }

    const id = scene.geometry[i];
    const data = geometries.get(id);
    const texture = scene.texture[i];
    return (
      !!data &&
      geometries.flat(id) &&
      // BitmapData can mark shared geometry flat between stage frames.
      // Keep rounding its layer to bytes as on the first frame.
      !(this.presenting && data.multipleFills) &&
      !data.glyphs &&
      !samplesStage(data) &&
      (texture < 0 || !!textures.get(texture))
    );
  }

  /**
   * The layer pushed at command `k`, drawsDirect, drawn as the WebGL
   * backend's blendDirect draws it: its fill onto `under`, within the
   * layer's rectangle cut to `under`'s, in its blend mode, coloured by the
   * layer's row, blended as the layer's pixel would be but of its colour
   * not rounded to a byte.
   */
  private drawDirect(
    commands: Commands,
    k: number,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    under: Level,
  ): void {
    const ops = commands.ops;
    const params = commands.params;
    const p = ops[k * 4 + 1];
    const pop = k * 4 + 8;
    // Where the layer lies on `under` (Compositor.cover): rows run down on any layer.
    const dx = params[p] - under.x;
    const dy = params[p + 1] - under.y;
    const rect = this.rect;
    rect.x = Math.max(0, dx);
    rect.y = Math.max(0, dy);
    rect.width = Math.min(under.width, dx + params[p + 2]) - rect.x;
    rect.height = Math.min(under.height, dy + params[p + 3]) - rect.y;
    if (!(rect.width > 0 && rect.height > 0)) {
      return;
    }

    // Not of its filters' bitmap: drawBlended's uMode has no such flag.
    const blend = this.blendOf(ops[pop + 1], under, ops[k * 4 + 3] >> 1, false, rows, ops[pop + 2]);
    const i = ops[k * 4 + 5];
    this.fillRun(scene, rows, geometries, textures, i, i + 1, under.depth, blend, rect);
  }

  /**
   * Entries `first` up to `end` of a RUN filled within `depth` masks, or one
   * drawn straight in a blend mode within a scissor: those the GPU draws
   * nothing for left out as it leaves them out (drawEntries).
   */
  private fillRun(
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    first: number,
    end: number,
    depth: number,
    blend: RasterBlend | null,
    scissor: RasterRect | null,
  ): void {
    const kernel = this.kernel;
    for (let i = first; i < end; i++) {
      const data = scene.kind[i] === DRAW ? geometries.get(scene.geometry[i]) : null;
      if (!data) {
        continue;
      }

      if (data.glyphs) {
        kernel.glyphs(
          data.glyphs,
          data.indices,
          rows.data,
          scene.row[i],
          this.outlines as Float32Array,
          this.segments,
          depth,
        );
        continue;
      }

      const sampler = scene.sampler[i];
      const snap = sampler & SNAP ? RASTER_SNAP : 0;
      const id = scene.texture[i];
      if (id < 0) {
        if (sampler & (MESH | PLANE)) {
          continue;
        }

        kernel.fill(
          data.positions,
          data.colors,
          data.indices,
          rows.data,
          scene.row[i],
          snap,
          null,
          null,
          depth,
          blend,
          scissor,
          geometries.key(scene.geometry[i]),
        );
        continue;
      }

      // A texture gone draws nothing, as on the GPU, which holds none for it then.
      const texture = sampler & PLANE ? this.kept.get(id) : this.textureOf(textures, id);
      if (texture) {
        kernel.fill(
          data.positions,
          data.depths ?? data.colors,
          data.indices,
          rows.data,
          scene.row[i],
          snap |
            (sampler & MESH ? RASTER_MESH : 0) |
            (sampler & PLANE ? RASTER_PLANE : 0) |
            (sampler & SMOOTH ? RASTER_SMOOTH : 0) |
            (sampler & REPEAT ? RASTER_REPEAT : 0) |
            (sampler & MIRROR ? RASTER_MIRROR : 0) |
            (sampler & RADIAL_FILL ? RASTER_RADIAL : 0),
          data.texels ?? null,
          texture,
          depth,
          blend,
          scissor,
          geometries.key(scene.geometry[i]),
        );
      }
    }
  }

  /** Not drawn into a texture, which it holds none of: the caller composites a snapshot. */
  drawIntoTexture(
    _commands: Commands,
    _scene: SceneList,
    _rows: Rows,
    geometries: Geometries,
    textures: Textures,
    _filters: Filters,
    keeps: Keeps,
    _target: Target,
    _width: number,
    _height: number,
    _samples: number,
    _id: number,
    _x: number,
    _y: number,
    _opaque: boolean,
    _margin?: number,
  ): boolean {
    this.take(geometries, textures, keeps);
    return false;
  }

  /** Its textures are the registry's pixels, which whoever set them holds: none are read from it. */
  readTexture(_id: number, _width: number, _height: number): Uint8Array | null {
    return null;
  }

  fillTexture(
    _textures: Textures,
    _id: number,
    _x: number,
    _y: number,
    _width: number,
    _height: number,
    _pixel: number,
  ): boolean {
    return false;
  }

  copyTexture(
    _textures: Textures,
    _from: number,
    _x: number,
    _y: number,
    _width: number,
    _height: number,
    _to: number,
    _dx: number,
    _dy: number,
  ): boolean {
    return false;
  }

  /** Draw the object in its own space. The outer pass samples this
   * bitmap through its projected quad, possibly on later frames too. */
  drawPlane(
    keep: number,
    commands: Commands,
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    filters: Filters,
    keeps: Keeps,
    target: Target,
    width: number,
    height: number,
    samples: number,
  ): void {
    this.take(geometries, textures, keeps);
    // In a shared view only WebGL owns the plane. Leave the entire
    // draw to it instead of reading back the plane through a texture id.
    if (!this.drains || !keeps.holds(keep)) {
      return;
    }

    this.owner = keeps;
    this.dropKept(keep);
    const bytes = width * height * 4;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      (samples !== 1 && samples !== 2 && samples !== 4) ||
      Math.max(width, height) > TEXTURE_SIDE ||
      Math.max(width, height) * samples > this.textureLimit ||
      this.keptBytes + bytes > OUTPUT_BYTES
    ) {
      this.kept.set(keep, null);
      return;
    }

    this.filteredRects.length = 0;
    const pixels = this.snapshotResult(
      commands,
      scene,
      rows,
      geometries,
      textures,
      filters,
      target,
      width,
      height,
      samples,
    );
    if (pixels === null) {
      this.kept.set(keep, null);
    } else if (pixels) {
      this.kept.set(keep, this.output(pixels, width, height));
      this.keptBytes += bytes;
    }
  }

  /** The player's current outlines. The kernel copies just those used by each draw. */
  uploadOutlines(data: Float32Array, count: number, _epoch: number): void {
    this.outlines = count > 0 ? data : null;
    this.segments = count;
  }

  /** The kernel's instance let go of, and its memory with it, as `release` lets it go. */
  destroy(): void {
    this.release();
    this.registry = null;
    this.told.length = 0;
    this.kernel.dispose();
  }

  /**
   * What the registries added, changed and removed since a backend last
   * looked, taken: the CPU reads a geometry's arrays from its registry as it
   * draws, and keeps no copy to update; a texture's pixels it reads there
   * too, the kernel's copy of them made again for one set since, and let go
   * of for one removed. Unless another backend takes them.
   */
  private take(geometries: Geometries, textures: Textures, keeps: Keeps): void {
    // A host can use the backend with another view. Its first texture
    // can match every field of a cached one from the last view.
    if (!this.registry?.has(textures)) {
      if (this.registry) {
        this.kernel.release();
        this.ramps.length = 0;
        this.told.length = 0;
      }
      this.registry = new WeakSet([textures]);
    }

    // A companion CPU backend sees writes by version and removals through
    // Textures.share. Only the GPU may empty the lists the stage will use.
    if (!this.drains) {
      geometries.compactChanges();
      textures.compactChanges();
      keeps.compactChanges();
      return;
    }

    if (this.owner && this.owner !== keeps) {
      this.forgetKept();
    }
    for (const id of keeps.removed) {
      this.dropKept(id);
    }

    geometries.added.length = 0;
    geometries.updated.length = 0;
    geometries.flattened.length = 0;
    geometries.removed.length = 0;
    // Removed first: an id let go of and given to another texture since is in both lists.
    const removed = textures.removed;
    for (let k = 0; k < removed.length; k++) {
      this.dropTexture(removed[k]);
    }

    removed.length = 0;
    textures.pending.length = 0;
    keeps.removed.length = 0;
  }

  /** A texture let go of by either a shared registry or the CPU's own. */
  dropTexture(id: number): void {
    this.kernel.dropTexture(id);
    this.told[id] = undefined;
    this.ramps[id] = undefined;
  }

  /**
   * A fill can reuse its descriptor after WebGL releases the upload.
   * Keep the loader even if a filtered layer evicts the instance between
   * the probe and the fill. The kernel can then reload or refuse the draw.
   * Filter maps still need JS bytes in chainRuns.
   */
  private deferred(textures: Textures, id: number): boolean {
    const texture = this.told[id];
    if (!texture?.load) {
      return false;
    }

    const data = textures.get(id);
    return (
      !!data?.recover &&
      !data.ramp &&
      data.fill === null &&
      texture.width === data.width &&
      texture.height === data.height &&
      texture.version === textures.version(id) &&
      texture.generation === textures.generation(id)
    );
  }

  /**
   * Texture `id` as the kernel takes it, its pixels where the registry holds
   * them now, or for a ramp's record the ramp built from it; null for one
   * that is gone.
   */
  private textureOf(textures: Textures, id: number): RasterTexture | null {
    let texture = this.told[id];
    if (texture && this.deferred(textures, id)) {
      return texture;
    }

    const data = textures.read(id);
    if (!data) {
      return null;
    }

    if (!texture) {
      texture = { id, generation: 0, version: 0, width: 0, height: 0, pixels: null, fill: 0 };
      this.told[id] = texture;
    }

    texture.generation = textures.generation(id);
    texture.version = textures.version(id);
    if (!texture.pixels && data.pixels) {
      this.borrowed.push(id);
    }
    texture.width = data.width;
    texture.height = data.height;
    texture.pixels = data.ramp
      ? this.builtRamp(id, data.pixels as Uint8Array, texture.version)
      : (data.pixels as Uint8Array | null);
    // Retain no owner or upload bytes. After the draw, load can get
    // the same version back should an instance be discarded mid-draw.
    texture.load = this.reuse && data.recover && !data.ramp && data.pixels ? this.load : undefined;
    texture.fill = data.fill ?? 0;
    return texture;
  }

  /**
   * The ramp `record` holds, texture `id`'s as of `version`, as the 256
   * texels the GPU builds of it: built by rampOf once a version, straight
   * into the bytes as words where the machine is little-endian.
   */
  private builtRamp(id: number, record: Uint8Array, version: number): Uint8Array {
    let ramp = this.ramps[id];
    if (!ramp) {
      const bytes = new Uint8Array(LINE_TEXELS * 4);
      ramp = { bytes, words: new Uint32Array(bytes.buffer), version: -1 };
      this.ramps[id] = ramp;
    }

    if (ramp.version !== version) {
      ramp.version = version;
      const { bytes, words } = ramp;
      rampOf(record, words, LITTLE_ENDIAN);
      if (!LITTLE_ENDIAN) {
        // ARGB words there: each read before its bytes are written over it.
        for (let i = 0; i < LINE_TEXELS; i++) {
          const pixel = words[i];
          bytes[i * 4] = pixel >>> 16;
          bytes[i * 4 + 1] = pixel >>> 8;
          bytes[i * 4 + 2] = pixel;
          bytes[i * 4 + 3] = pixel >>> 24;
        }
      }
    }

    return ramp.bytes;
  }

  /** The kernel's draw begun over, cleared to `clear`, premultiplied ARGB, with no fills. */
  private begin(clear: number): void {
    this.kernel.begin({
      width: this.drawWidth,
      height: this.drawHeight,
      samples: this.drawSamples,
      pixel: (this.target as Target).pixel,
      stageFrame: this.presenting,
      view: this.view,
      unit: this.unit,
      clear,
      stage: this.stage,
    });
  }

  /**
   * Whether entries `first` up to `end`, a mask's, are covered as the GPU
   * covers them: by their triangles, as the fill program draws any of them
   * into the stencil whatever its texture and its sampling, a mesh's too.
   * Advanced text needs its outlines even here. A geometry whose arrays
   * its registry let go of must first be rebuilt.
   */
  private maskSupported(
    scene: SceneList,
    geometries: Geometries,
    first: number,
    end: number,
  ): boolean {
    for (let i = first; i < end; i++) {
      if (scene.kind[i] !== DRAW) {
        continue;
      }

      const id = scene.geometry[i];
      const data = geometries.get(id);
      if (data ? data.glyphs && !this.outlines : geometries.holds(id)) {
        return false;
      }
    }

    return true;
  }

  /** Whether entries `first` up to `end` of a RUN are all drawn as `supports` says. */
  private runSupported(
    scene: SceneList,
    rows: Rows,
    geometries: Geometries,
    textures: Textures,
    first: number,
    end: number,
  ): boolean {
    for (let i = first; i < end; i++) {
      if (scene.kind[i] !== DRAW) {
        continue;
      }

      const sampler = scene.sampler[i];
      const mesh = (sampler & (MESH | PLANE)) !== 0;
      const allowed =
        sampler & PLANE ? PLANE : mesh ? MESH | REPEAT | SMOOTH : SNAP | SAMPLING | RADIAL_FILL;
      if (sampler & ~allowed) {
        return false;
      }

      const id = scene.geometry[i];
      const data = geometries.get(id);
      if (!data) {
        if (geometries.holds(id)) {
          return false;
        }

        continue;
      }

      if (mesh) {
        if (
          !data.depths ||
          data.depths.length * 2 !== data.positions.length ||
          data.texels?.length !== data.positions.length ||
          data.glyphs
        ) {
          return false;
        }
      } else if ((data.glyphs && !this.outlines) || data.depths) {
        return false;
      }

      if (sampler & PLANE) {
        // Keeps and Textures number their entries independently.
        const output = this.kept.get(scene.texture[i]);
        if (output === undefined) {
          return false;
        }

        if (output === null) {
          this.outputBytes = OUTPUT_BYTES;
        }

        continue;
      }

      const texture = scene.texture[i] < 0 ? null : textures.get(scene.texture[i]);
      if (!texture) {
        continue;
      }

      if (!fits(texture) || (mesh && texture.line !== undefined)) {
        return false;
      }
      if (!texture.pixels && texture.fill === null && texture.recover) {
        if (!this.deferred(textures, scene.texture[i])) {
          this.needed.push(scene.texture[i]);
        }
      } else if (!readable(texture)) {
        return false;
      }

      // A row that holds a focal point is a radial gradient's to the radial fill program alone,
      // which draws a run with a radial gradient's fill in it: without the flag, the entry's
      // neighbours decide how the GPU reads it.
      const at = scene.row[i] * ROW_FLOATS;
      const focal = rows.data[at + ROW_RADIAL];
      if (focal > 0 && !(sampler & RADIAL_FILL)) {
        return false;
      }

      // A line is the kernel's as a texture of its own: the GPU's too only read on its own
      // line, texel by texel, a radial gradient's at a place (a least entry of 0 or more), and
      // never at the stage's pixel, which the GPU reads the lines' texture at, another's line.
      const line = texture.line;
      if (
        line !== undefined &&
        (sampler & SMOOTH ||
          rows.data[at + ROW_LINE] !== line + 0.5 ||
          (focal > 0 && focal < 1) ||
          samplesStage(data))
      ) {
        return false;
      }
    }

    return true;
  }
}

/**
 * A snapshot or a filter chain gives us the words to keep, even for a
 * chain that did nothing. Turn them into RGBA bytes in their own buffer.
 */
function asRgba(words: Uint32Array): Uint8Array {
  if (LITTLE_ENDIAN) {
    for (let i = 0; i < words.length; i++) {
      const p = words[i];
      words[i] = (p & 0xff00ff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff);
    }
  } else {
    for (let i = 0; i < words.length; i++) {
      const p = words[i];
      words[i] = (p << 8) | (p >>> 24);
    }
  }

  return new Uint8Array(words.buffer, words.byteOffset, words.byteLength);
}

/** The widest and tallest texture the kernel reads (raster.zig's max_texture). */
const TEXTURE_SIDE = 32767;

/** Check before recovering any pixels, since a source may require a GPU readback. */
function fits(texture: TextureData): boolean {
  const { width, height } = texture;
  return (
    !texture.source &&
    width >= 1 &&
    height >= 1 &&
    width <= TEXTURE_SIDE &&
    height <= TEXTURE_SIDE &&
    (texture.line === undefined || (width === LINE_TEXELS && height === 1))
  );
}

/**
 * Whether the kernel reads `texture` from what its registry holds: bytes
 * for its size or one colour, within the kernel's limit, or a ramp's
 * record of 1 to RAMP_STOPS stops, which the backend builds the texels of.
 * A line is one of the lines' texture's only at its size, as it is added.
 */
function readable(texture: TextureData): boolean {
  const { width, height, pixels } = texture;
  if (texture.ramp) {
    return (
      pixels instanceof Uint8Array &&
      pixels.length >= RAMP_BYTES &&
      pixels[RAMP_COUNT] >= 1 &&
      pixels[RAMP_COUNT] <= RAMP_STOPS
    );
  }

  return pixels
    ? pixels instanceof Uint8Array && pixels.length >= width * height * 4
    : texture.fill !== null;
}

/**
 * The view the WebGL backend's drawInto sets for a layer over `x`, `y`,
 * `width` and `height` of `target`'s samples, into `view`, and its stage,
 * into `stage`: its rows running down from its corner.
 */
function layerViewOf(
  target: Target,
  x: number,
  y: number,
  width: number,
  height: number,
  view: Float32Array,
  stage: Float32Array,
): void {
  view[0] = (2 * target.scale) / width;
  view[1] = (2 * target.scale) / height;
  view[2] = -1 + (2 * (target.x - x)) / width;
  view[3] = -(1 - (2 * (target.y - y)) / height);
  stage[0] = x - target.x;
  stage[1] = y - target.y;
  stage[2] = 1;
  stage[3] = 1 / target.scale;
}

/** A clear colour's channel, 0 to 1, as a byte: GL's conversion of a float to a normalized byte. */
function byteOf(channel: number): number {
  return Math.round(Math.min(1, Math.max(0, channel)) * 255);
}

/** The WebGL backend's fixed blending and its separate alpha mask program. */
function glBlendOf(mode: number): number {
  switch (mode) {
    case ADD:
      return RASTER_GL_ADD;
    case SCREEN:
      return RASTER_GL_SCREEN;
    case MULTIPLY:
      return RASTER_GL_MULTIPLY;
    case ALPHA_MASK:
      return RASTER_GL_ALPHA_MASK;
    default:
      return RASTER_GL_OVER;
  }
}

/** Whether chain `chain` of `filters` holds none, as a layer's that only halves it may. */
function emptyChain(filters: Filters | null, chain: number): boolean {
  return (
    chain >= 0 &&
    filters !== null &&
    chain + 1 < filters.chains.length &&
    filters.chains[chain + 1] === filters.chains[chain]
  );
}

/**
 * Whether the rectangle at params `from` lies on whole pixels of `pixel`
 * samples a side, which a filtered layer is halved to (planChain).
 */
function onPixels(params: Float32Array, from: number, pixel: number): boolean {
  return (
    pixel === 1 ||
    ((pixel === 2 || pixel === 4) &&
      params[from] % pixel === 0 &&
      params[from + 1] % pixel === 0 &&
      params[from + 2] % pixel === 0 &&
      params[from + 3] % pixel === 0)
  );
}
