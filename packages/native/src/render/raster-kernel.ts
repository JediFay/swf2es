// Triangles rasterized on the CPU as the renderer's WebGL backend draws
// them into a BitmapData, in the render module (raster.zig): a target
// begun, the fills drawn into it named in draw order, and the pixels
// taken at the end. The fills' arrays are read then, not when they are
// named. Large immutable geometries can stay in the module between
// draws. A mask is fills of its own among them, in draw order
// too: pushed, then the fills within it, then popped, each fill told how
// many masks were pushed before it. Its own instance, as each of the
// module's wrappers has: one that a draw grew past KEEP_BYTES is held,
// with its memory, while large draws follow it, and let go of as the
// first draw far smaller begins, which makes another (or by `release`).
//
// A layer is fills of its own among them too (`layer`, `composite`): begun
// over its rectangle of the target, the fills within it drawn into it, and
// composited onto what is below it in a blend mode as it ends, as the
// renderer's LAYER_PUSH and LAYER_POP draw one; and a fill may be drawn
// straight onto what is below it in a blend mode, as render's blendDirect.
//
// A textured fill names its texture and where its pixels are (RasterTexture).
// The instance keeps a copy of each texture a draw named, by its id, and
// a later draw copies one in again only where its generation, version or
// size is another, or the instance was let go of meanwhile: the caller holds
// the pixels of every texture it may yet name, and the instance's copies are
// only ever a cache of them. A texture of one colour is held as one texel.
//
// The module draws a band of the target at a time and each band's pixels
// are taken before the next is drawn. A draw composited over a small
// destination holds that rectangle in the instance, for a single copy
// back. What it still cannot take is a draw whose textures do not
// fit there together with its geometry: one texture past some 30 million
// texels (5,800 a side, or 8,192 by 4,096), or several that large in one
// draw, which a GPU with the texture memory draws.
//
// With threads (RasterKernelOptions.threads), a large draw's bands are drawn
// on them as well as on the caller's thread (raster-pool.ts), each thread's
// instance set up with the same input, the textures' copies its own.
import { over } from "./argb.js";
import { GeometryCopies, MAX_COPY, MIN_COPY } from "./geometry-copies.js";
import { GLYPHS, GlyphInput, type RasterGlyphs } from "./glyph-input.js";
import { measureInstance, renderInstance } from "./module.js";
import {
  BAND_WORDS,
  BANDS_MOST,
  claimBand,
  DONE,
  DRAWN,
  FAILED,
  MINE,
  RasterPool,
  type RasterThreadHost,
  SEQ,
  type SharedDraw,
  sharesMemory,
} from "./raster-pool.js";
import { RasterResult } from "./raster-result.js";

interface RasterExports {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  rasterDraw(params: number): number;
  rasterBand(): number;
  rasterDestination(): number;
  rasterOver(opaque: number): number;
  rasterBands(): number;
  rasterBandAt(index: number): number;
  rasterKeep(bytes: number): number;
}

/** What a draw is drawn into, and how the stage lies on it. */
export interface RasterTarget {
  /** The bitmap's size in pixels. */
  width: number;
  height: number;
  /** Samples a side of a pixel, 1, 2 or 4. */
  samples: number;
  /** Samples a side of a Flash pixel for a mesh, even before a resolve. Defaults to samples. */
  pixel?: number;
  /** A stage frame, averaged in one pass and with its own budget for sharing textures. */
  stageFrame?: boolean;
  /** The fill program's uView: clip space from stage pixels, a scale each way, then an offset. */
  view: ArrayLike<number>;
  /** Its uUnit: Flash's pixels a stage pixel, which a snapped fill's vertices are rounded in. */
  unit: number;
  /** What the target is cleared to: premultiplied ARGB. */
  clear: number;
  /**
   * The stage fill program's uStage, for fills that sample the stage's pixel
   * (render's TARGET_TEXEL): a sample's centre moved by the first two, its y
   * first scaled by the third, then scaled by the fourth, is its place in
   * stage pixels. Left out, the target's samples are the stage's pixels.
   */
  stage?: ArrayLike<number>;
}

/** A rectangle of premultiplied ARGB, its offset and stride in words.
 * `pixels` gives the same contents as `readable`, copied for writing if
 * needed. It is only taken once a draw has written at least one pixel. */
export interface RasterDestination {
  readonly readable: Uint32Array;
  readonly pixels: Uint32Array;
  readonly offset: number;
  readonly stride: number;
  readonly opaque: boolean;
}

/**
 * A texture a fill samples, and where its pixels are now. The instance
 * keeps its copy of texture `id` while `generation`, `version` and the size
 * stay the same (and, of a texture of one colour, the colour), so whoever
 * names it counts a version for every change of its pixels, and a
 * generation for every other texture the id comes to name.
 * One id is one texture throughout a draw: a draw whose fills name an id
 * as of two generations, versions or sizes, or with pixels and with none,
 * is refused, as its copy could be only one of them.
 */
export interface RasterTexture {
  id: number;
  generation: number;
  version: number;
  width: number;
  height: number;
  /**
   * Premultiplied RGBA bytes, red first, a row at a time from the top; or
   * null for a texture of one colour or whose bytes are supplied by `load`.
   */
  pixels: Uint8Array | null;
  /** Load bytes only if the instance has lost the copy since the fill was planned. */
  load?: (id: number) => Uint8Array | null;
  /** The one colour when there are neither pixels nor a loader: premultiplied ARGB. */
  fill: number;
}

/** A texture's copy in the instance: where from the kept bytes' start, and what it is a copy of. */
interface Held {
  id: number;
  generation: number;
  version: number;
  width: number;
  height: number;
  /** Draws that have used this copy, including its initial upload. */
  uses: number;
  /** Whether it is of one colour, and its copy the one texel; and then the colour. */
  solid: boolean;
  fill: number;
  offset: number;
  bytes: number;
}

export interface RasterKernelOptions {
  /**
   * Sub-pixel bits a vertex' place on the target keeps: 4, as SwiftShader
   * (Chrome's software GL) keeps, by default; 8, as most GPUs do.
   */
  subpixelBits?: 4 | 8;
  /**
   * Shade one sample at a time. Tests use this as a reference for constant
   * fills, four rows shaded at once and nearest-neighbour strips.
   */
  exact?: boolean;
  /**
   * Threads to draw large draws' bands on besides the caller's, the same
   * pixels as drawn alone: started as the first draw large enough comes,
   * and drawing from the draw after they have loaded; ended by `dispose`.
   * Where memory is not shared between threads, as on a page that is not
   * cross-origin isolated, none is started.
   */
  threads?: RasterThreadHost;
}

/** A fill's flag: its vertices placed on quarters of a pixel, as the scene's SNAP places them. */
export const RASTER_SNAP = 1;
/**
 * A textured fill's flags, as the scene's SMOOTH, REPEAT and MIRROR: its
 * texture read smoothed, the four texels about a place mixed, and repeated
 * or mirrored past its edges, else clamped to them.
 */
export const RASTER_SMOOTH = 2;
export const RASTER_REPEAT = 4;
export const RASTER_MIRROR = 8;
/**
 * A fill the radial fill program draws, as the scene's RADIAL_FILL: where its
 * row holds a focal point (render's Rows.radial), its texels are a gradient
 * square's places, a unit its radius, and each sample reads its texture, a
 * ramp of 256 texels, at the entry its own place out from the focal point
 * comes to, no lower than the row's least.
 */
export const RASTER_RADIAL = 16;
/** A drawTriangles mesh. Each vertex carries a depth in place of its colour. */
export const RASTER_MESH = 32;
/** A projected object's bitmap, its coordinates in texels and its depth the inverse of w. */
export const RASTER_PLANE = 64;

/**
 * How a layer's pixels, or a fill's drawn straight in a blend mode, come
 * onto what is below them, as the WebGL backend's composite program and
 * GL's blending do (render's webgl/composite.ts): GL's blending, where it
 * computes the mode, the pixel then alone (RASTER_GL_OVER and the rest), or
 * none, the program's formula (BLEND_FRONT) of the pixel and what is below
 * then replacing it (RASTER_GL_OFF); the formula's uMode taken apart, its
 * mode, its fresh and solid flags and its below; and the layer's colour
 * transform, the row whose floats start at `rows[row * 16]` (its last eight
 * read), or none.
 */
export interface RasterBlend {
  gl: number;
  mode: number;
  fresh: boolean;
  solid: boolean;
  below: number;
  rows: Float32Array | null;
  row: number;
}

/** WebGL's composite paths, including the separate program for alpha masks. */
export const RASTER_GL_OFF = 0;
export const RASTER_GL_OVER = 1;
export const RASTER_GL_ADD = 2;
export const RASTER_GL_SCREEN = 3;
export const RASTER_GL_MULTIPLY = 4;
export const RASTER_GL_ALPHA_MASK = 5;

/** A rectangle of samples, from its top left corner. */
export interface RasterRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The widest and tallest texture the module reads (raster.zig's max_texture). */
const TEXTURE_SIDE = 32767;

// raster.zig's flags.
const EXACT = 1;
const ALONE = 2;
const AVERAGE = 4;
/** rasterDraw's answers: a draw refused as invalid, one memory ran out for, one set up. */
const REFUSED = 0;
const OUT_OF_MEMORY = 1;
const READY = 2;
/**
 * raster.zig's band_samples: the samples of a band, which a draw's memory holds one of; and
 * band_samples_alone, a band's of a draw no thread shares (ALONE).
 */
const BAND_SAMPLES = 65536;
const BAND_SAMPLES_ALONE = 262144;
/** raster.zig's Params, 18 words, and FillParams, 19. */
const PARAMS = 72;
const FILL = 76;
/** FillParams' op: a fill, a layer pushed, one popped (raster.zig's LayerOp); the coarseness above. */
const OP_PUSH = 1;
const OP_POP = 2;
/** The deepest layers nest (raster.zig's max_layers), and the farthest a layer's corner lies (max_offset). */
const LAYERS_MOST = 4095;
const OFFSET_MOST = 1 << 24;
/** The widest and tallest layer (raster.zig's max_side). */
const SIDE_MOST = 32768;
/** What raster.zig sets up for each layer and fill beside their blocks (Level, a fill's level). */
const LEVEL_BYTES = 192;
/** FillParams' stencil word above its count of masks: a mask's fill pushed, and one popped. */
const MASK_PUSH = 1 << 8;
const MASK_POP = 2 << 8;
/** The most masks a sample's count holds, a byte's as the GPU's stencil is. */
const MASKS_MOST = 255;
/** The most fills whose lists keep their room from one draw to the next (forget). */
const FILLS_KEPT = 64;
const NO_FLOATS = new Float32Array(0);
const NO_WORDS = new Uint32Array(0);
/** A popped layer's row, which the module does not read. */
const NO_ROW = new Float32Array(16);
/** A row's floats (render's ROW_FLOATS): the transform, the gradient's two, the colour transform. */
const ROW_FLOATS = 16;
/** The most a draw copies in; the module's memory holds its textures and what it sets up besides. */
const INPUT_BYTES = 48 << 20;
/**
 * The memory an instance goes on with; one grown past it is let go of as a
 * draw far smaller starts (room).
 */
const KEEP_BYTES = 16 << 20;
/**
 * The fewest samples a draw shares out among threads: posting the draw and
 * setting it up again on each thread cost a draw of 64K samples more than
 * its bands saved (5% on 3 threads), and saved one of 256K half its time.
 */
const SHARED_SAMPLES = 1 << 18;
/** FillParams' words that hold an address in the input, 0 for none: a shared draw's are counted from its start. */
const ADDRESSES = [0, 1, 2, 3, 7, 18];
// Limit the extra copies to draws with both substantial geometry and
// enough samples to make skipping the rasterization worthwhile.
const RESULT_BYTES = 64 << 10;
const RESULT_SAMPLES = 1 << 20;
/** One small untextured fill rasterized before it meets the destination. */
const STAMP_PIXELS = 256;

class RasterStamp {
  pixels: Uint32Array | null = null;
  ready = false;
  readonly row = new Float32Array(ROW_FLOATS);
  readonly view = new Float32Array(4);
  key: WeakRef<object> | null = null;
  width = 0;
  height = 0;
  samples = 0;
  unit = 0;
  clear = 0;
}

function equalFloats(saved: Float32Array, values: Float32Array, first: number): boolean {
  for (let i = 0; i < saved.length; i++) {
    if (!Object.is(saved[i], values[first + i])) {
      return false;
    }
  }

  return true;
}

/** FillParams' word that holds the address of the fill's texture. */
const TEXTURE_WORD = 8;

export class RasterKernel {
  private wasm: RasterExports | null = null;
  /** Whether making an instance failed once, after which the module is never tried again. */
  private broken = false;
  private buffer: ArrayBuffer | null = null;
  private words = new Uint32Array(0);
  private floats = new Float32Array(0);
  private readonly bits: number;
  private readonly flags: number;
  /** What starts the threads, till they are ended or sharing failed; and the threads. */
  private host: RasterThreadHost | null;
  private pool: RasterPool | null = null;

  // The target begun.
  private width = 0;
  private height = 0;
  private samples = 1;
  private pixel = 1;
  private stageFrame = false;
  private destination: RasterDestination | null = null;
  private written = false;
  private stampKey: object | null = null;
  private stamp: RasterStamp | null = null;
  private result: RasterResult | null = null;
  private readonly view = new Float32Array(4);
  private unit = 1;
  private clear = 0;
  private readonly stage = new Float32Array(4);

  // Its fills, each list's i-th one's.
  private count = 0;
  private glyphInput: GlyphInput | null = null;
  private readonly positions: Float32Array[] = [];
  /** Depths for a mesh, none for a mask's fill. */
  private readonly colors: (Uint32Array | Float32Array | null)[] = [];
  private readonly indices: Uint32Array[] = [];
  private readonly rows: Float32Array[] = [];
  private readonly rowAt: number[] = [];
  private readonly fillFlags: number[] = [];
  private readonly texels: (Float32Array | null)[] = [];
  private readonly textures: (RasterTexture | null)[] = [];
  /** What each is to the stencil: FillParams' stencil word. */
  private readonly stencils: number[] = [];
  /** Whether any fill reads or writes the stencil, which the band then holds. */
  private stencilled = false;
  /** What each is to the layers: FillParams' op, its rectangle, its blend word and row (none: 0). */
  private readonly ops: number[] = [];
  private readonly rects: number[] = [];
  private readonly blends: number[] = [];
  private readonly blendRows: (Float32Array | null)[] = [];
  private readonly blendRowAt: number[] = [];
  /** The layers' rows, their views and stages, one after another, and how many floats are taken. */
  private layerRows = new Float32Array(ROW_FLOATS * 8);
  private layerRowsTaken = 0;
  /** The layers pushed and not yet popped, and the most at once, each a band's samples more. */
  private open = 0;
  private deepest = 0;
  private pushes = 0;
  /** The most samples a side any layer is halved to blocks of, which a band holds whole. */
  private coarsest = 1;
  /** The textures the draw's fills name, by id. */
  private readonly named = new Map<number, RasterTexture>();

  /** The textures the instance holds copies of, in the order they lie in its kept bytes, and by id. */
  private copies: Held[] = [];
  private readonly byId = new Map<number, Held>();
  /** Large immutable triangles follow the copies of textures. */
  private geometry: GeometryCopies | null = null;
  /** Where the instance's kept bytes start, and how many the textures take. */
  private keptAt = 0;
  private kept = 0;
  /** Whether a copy was dropped, leaving the others to be moved together. */
  private gaps = false;
  /** How many times a texture's pixels were copied into an instance, the first time and again. */
  textureCopies = 0;
  /** How many times a fill reused the instance's copy of its triangles. */
  geometryHits = 0;
  /** How many bands other threads drew, of draws shared among them. */
  threadBands = 0;
  /** The bytes the fills' blocks take. */
  private bytes = 0;
  /** Whether a fill was not what a fill is, which refuses the draw. */
  private invalid = false;

  constructor(options: RasterKernelOptions = {}) {
    this.bits = options.subpixelBits ?? 4;
    this.flags = options.exact ? EXACT : 0;
    this.host = options.threads ?? null;
  }

  /** How many threads draw bands besides the caller's: those started that have loaded. */
  get threads(): number {
    return this.pool ? this.pool.size : 0;
  }

  /**
   * The threads started ahead of the first large draw, which would else
   * start them and be drawn alone, as the next few are while they load:
   * resolves with how many loaded. None where there are none to start.
   */
  async startThreads(): Promise<number> {
    const pool = this.poolOf();
    if (!pool) {
      return 0;
    }

    await pool.loaded;
    return pool.size;
  }

  /** The bytes of memory shared with the threads: the last draw's input and output, and textures. */
  get sharedBytes(): number {
    return this.pool ? this.pool.bytes : 0;
  }

  /** Whether an instance is held, with its memory. */
  get held(): boolean {
    return this.wasm !== null;
  }

  /** The bytes of memory the instance holds; 0 with none. */
  get capacity(): number {
    return this.wasm ? this.wasm.memory.buffer.byteLength : 0;
  }

  /** The bytes of the textures' copies the instance holds. */
  get textureBytes(): number {
    let bytes = 0;
    for (const held of this.copies) {
      bytes += held.bytes;
    }

    return bytes;
  }

  /** Whether the instance holds a copy of texture `id` as of `generation` and `version`. */
  holdsTexture(id: number, generation: number, version: number): boolean {
    const held = this.byId.get(id);
    return held !== undefined && held.generation === generation && held.version === version;
  }

  /** Texture `id`'s copy let go of, as nothing will name it again; its room is the next draw's. */
  dropTexture(id: number): void {
    const held = this.byId.get(id);
    if (held) {
      this.byId.delete(id);
      this.copies.splice(this.copies.indexOf(held), 1);
      this.gaps = true;
    }

    this.pool?.drop(id);
  }

  /** A draw into `target` begun, with no fills yet; one begun and not finished is dropped. */
  begin(target: RasterTarget): void {
    this.forget();
    this.width = target.width;
    this.height = target.height;
    // No whole number, it would be another as a word: 0, which the module refuses.
    this.samples = target.samples >>> 0 === target.samples ? target.samples : 0;
    this.pixel = target.pixel ?? this.samples;
    this.stageFrame = target.stageFrame ?? false;
    this.view[0] = target.view[0] as number;
    this.view[1] = target.view[1] as number;
    this.view[2] = target.view[2] as number;
    this.view[3] = target.view[3] as number;
    this.unit = target.unit;
    this.clear = target.clear;
    const stage = target.stage;
    this.stage[0] = stage ? (stage[0] as number) : 0;
    this.stage[1] = stage ? (stage[1] as number) : 0;
    this.stage[2] = stage ? (stage[2] as number) : 1;
    this.stage[3] = stage ? (stage[3] as number) : 1;
  }

  /**
   * A geometry drawn over the fills before it, under the row whose floats
   * start at `rows[row * 16]`: positions two a vertex, colours straight
   * RGBA with red lowest, indices three a triangle (render's Geometry and
   * Rows). `flags` is 0 or RASTER_SNAP, without a texture. With `texture`, the fill is its
   * texels' colours times the vertices', read at `texels`, two floats a
   * vertex in the texture's texels (at its first texel's corner with none),
   * as `flags` say besides (RASTER_SMOOTH, RASTER_REPEAT, RASTER_MIRROR); a
   * vertex whose first is render's TARGET_TEXEL samples the stage's pixel.
   * A row that names a line (render's Rows.line) reads the texture on that
   * line whatever the texels' second, as the fill program does: a gradient's
   * ramp, which is a line of a texture of many on the GPU, is given here as
   * a texture of its own, 256 by 1, which any line reads the one row of.
   * With RASTER_RADIAL and a focal point in the row, the texels are a radial
   * gradient's places. With RASTER_MESH, pass Float32Array depths for
   * `colors` and normalized u and v for `texels`. The mesh program reads
   * its bitmap at the corner of each Flash pixel, in perspective.
   * With RASTER_PLANE pass depths too, but coordinates in texels.
   * It reads the bitmap smoothed at the centre of each Flash pixel.
   * The arrays, the texture's pixels among them, are
   * read by `finish` or `tryOver`.
   *
   * `masks` is how many masks the fill lies within, those pushed before it
   * and not yet popped (`mask`), 255 at most: with any, it is drawn only on
   * the samples all of them cover.
   *
   * With `immutable`, the same key always names the same positions, colours,
   * indices and (where supplied) texels. The row can still change every draw.
   */
  fill(
    positions: Float32Array,
    colors: Uint32Array | Float32Array,
    indices: Uint32Array,
    rows: Float32Array,
    row: number,
    flags: number,
    texels: Float32Array | null = null,
    texture: RasterTexture | null = null,
    masks = 0,
    blend: RasterBlend | null = null,
    scissor: RasterRect | null = null,
    immutable: object | null = null,
  ): void {
    const at = row * ROW_FLOATS;
    const whole = Number.isInteger(row) && at >= 0 && at + ROW_FLOATS <= rows.length;
    const sampled = texture ? texels : null;
    // The geometry cache stores these words verbatim. Converting between
    // integer and float on a miss would change a later hit's interpretation.
    const format = flags & (RASTER_MESH | RASTER_PLANE) ? "Float32Array" : "Uint32Array";
    if (
      positions.length !== colors.length * 2 ||
      colors[Symbol.toStringTag] !== format ||
      !whole ||
      !counted(masks) ||
      (blend !== null && (scissor === null || !validRect(scissor, false))) ||
      (sampled && sampled.length !== positions.length) ||
      (texture && !validTexture(texture))
    ) {
      this.invalid = true;
      return;
    }

    // One id, one texture: the instance's copy of it could be only one of two.
    const named = texture ? this.named.get(texture.id) : undefined;
    if (texture && named && named !== texture && !same(named, texture)) {
      this.invalid = true;
      return;
    }

    const i = this.count++;
    if (i === 0 && !texture && !flags && !masks && !blend) {
      this.stampKey = immutable;
    }
    this.positions[i] = positions;
    this.colors[i] = colors;
    this.indices[i] = indices;
    this.rows[i] = rows;
    this.rowAt[i] = at;
    this.fillFlags[i] = flags;
    this.texels[i] = sampled;
    this.textures[i] = texture;
    this.stencils[i] = masks;
    this.stencilled ||= masks > 0;
    this.note(i, 0, blend ? scissor : null, blend);
    if (texture && !named) {
      this.named.set(texture.id, texture);
    }

    const bytes = colors.length * 12 + indices.length * 4 + (sampled ? sampled.length * 4 : 0);
    this.bytes += bytes + ROW_FLOATS * 4;
    // A shared draw can still compact repeated geometry on a retry.
    if (immutable && bytes >= MIN_COPY && bytes <= MAX_COPY) {
      this.geometry ??= new GeometryCopies();
      this.geometry.offer(i, immutable, bytes);
    }
  }

  /**
   * Advanced text's quads through the row, reading up to `count` segments
   * of `outlines`, four floats a segment. With `push`, a mask's glyphs
   * pushed or popped as in `mask`. Only the ink counts, whatever its alpha.
   */
  glyphs(
    glyphs: RasterGlyphs,
    indices: Uint32Array,
    rows: Float32Array,
    row: number,
    outlines: Float32Array,
    count: number,
    masks = 0,
    push?: boolean,
  ): void {
    const at = row * ROW_FLOATS;
    if (
      !Number.isInteger(row) ||
      at < 0 ||
      at + ROW_FLOATS > rows.length ||
      !counted(masks) ||
      (push !== undefined && masks === MASKS_MOST)
    ) {
      this.invalid = true;
      return;
    }

    const i = this.count;
    this.glyphInput ??= new GlyphInput();
    const bytes = this.glyphInput.add(i, glyphs, outlines, count);
    if (bytes < 0) {
      this.invalid = true;
      return;
    }

    this.count++;
    this.positions[i] = glyphs.vertices;
    this.colors[i] = null;
    this.indices[i] = indices;
    this.rows[i] = rows;
    this.rowAt[i] = at;
    this.fillFlags[i] = 0;
    this.texels[i] = null;
    this.textures[i] = null;
    this.stencils[i] =
      push === undefined ? masks : push ? MASK_PUSH | masks : MASK_POP | (masks + 1);
    this.stencilled ||= push !== undefined || masks > 0;
    this.note(i, GLYPHS, null, null);
    this.bytes += bytes + glyphs.vertices.byteLength + indices.byteLength + ROW_FLOATS * 4;
  }

  /**
   * A mask's fill, pushed (`push`) or popped: a geometry as `fill` takes
   * one, of which only where its triangles lie is read, so it has no
   * colours, and `flags` is 0 or RASTER_SNAP. `masks` is how many masks
   * were pushed before its own and not yet popped, 254 at most, as a
   * sample counts 255. A mask is pushed by naming its fills so, before the
   * fills it masks, which name one mask more; and popped by naming the
   * same fills again after them, with the same `masks`. Its fills together
   * cover a sample once however they overlap, and only where the masks
   * before it do: the GPU's stencil, counted a sample at a time (render's
   * STENCIL_PUSH and STENCIL_POP).
   */
  mask(
    positions: Float32Array,
    indices: Uint32Array,
    rows: Float32Array,
    row: number,
    flags: number,
    masks: number,
    push: boolean,
  ): void {
    const at = row * ROW_FLOATS;
    const whole = Number.isInteger(row) && at >= 0 && at + ROW_FLOATS <= rows.length;
    if (positions.length % 2 !== 0 || !whole || !counted(masks) || masks === MASKS_MOST) {
      this.invalid = true;
      return;
    }

    const i = this.count++;
    this.positions[i] = positions;
    this.colors[i] = null;
    this.indices[i] = indices;
    this.rows[i] = rows;
    this.rowAt[i] = at;
    this.fillFlags[i] = flags;
    this.texels[i] = null;
    this.textures[i] = null;
    // Popped, the count the samples hold has its own mask in it.
    this.stencils[i] = push ? MASK_PUSH | masks : MASK_POP | (masks + 1);
    this.stencilled = true;
    this.note(i, 0, null, null);
    this.bytes += positions.length * 4 + indices.length * 4 + ROW_FLOATS * 4;
  }

  /**
   * A layer begun over `rect`, a rectangle of the target's samples, clear
   * and of no masks: the fills named after it, up to the `composite` that
   * ends it, are drawn into it, through `view` and `stage`, the fill
   * program's uView and the stage fill program's uStage as the WebGL backend
   * sets them for a layer (render's drawInto), their masks counted from
   * none. A layer never ended draws nothing.
   *
   * With `held`, the layer begins holding that texture rather than clear,
   * each texel over a block of `block` samples a side (1, 2 or 4) from its
   * corner, the texture its rectangle's size in blocks and of pixels, not
   * of one colour: a filtered layer's output, run at a bitmap's pixels and
   * drawn back a texel a pixel (render's planChain), which the target's
   * halving then gives back as it is.
   */
  layer(
    rect: RasterRect,
    view: ArrayLike<number>,
    stage: ArrayLike<number>,
    held: RasterTexture | null = null,
    block = 1,
  ): void {
    const named = held ? this.named.get(held.id) : undefined;
    if (
      !validRect(rect, true) ||
      this.open === LAYERS_MOST ||
      (held !== null &&
        (!validTexture(held) ||
          held.pixels === null ||
          (block !== 1 && block !== 2 && block !== 4) ||
          held.width * block !== rect.width ||
          held.height * block !== rect.height ||
          (named !== undefined && named !== held && !same(named, held))))
    ) {
      this.invalid = true;
      return;
    }

    // Grown, the rows written before stay where they are, in the list those layers name.
    const at = this.layerRowsTaken;
    if (at + ROW_FLOATS > this.layerRows.length) {
      const grown = new Float32Array(this.layerRows.length * 2);
      grown.set(this.layerRows);
      this.layerRows = grown;
    }

    const row = this.layerRows;
    for (let k = 0; k < 4; k++) {
      row[at + k] = view[k] as number;
      row[at + 4 + k] = stage[k] as number;
    }

    row.fill(0, at + 8, at + ROW_FLOATS);
    this.layerRowsTaken = at + ROW_FLOATS;
    const i = this.count++;
    this.positions[i] = NO_FLOATS;
    this.colors[i] = null;
    this.indices[i] = NO_WORDS;
    this.rows[i] = row;
    this.rowAt[i] = at;
    this.fillFlags[i] = 0;
    this.texels[i] = null;
    this.textures[i] = held;
    this.stencils[i] = 0;
    this.note(i, held ? OP_PUSH | (block << 4) : OP_PUSH, rect, null);
    if (held && !named) {
      this.named.set(held.id, held);
    }

    this.open++;
    this.pushes++;
    this.deepest = Math.max(this.deepest, this.open);
    this.bytes += ROW_FLOATS * 4;
  }

  /**
   * The layer begun last and not yet ended composited by `blend` onto the
   * target or layer it was begun on, within the `masks` pushed there before
   * it and not yet popped, over its rectangle cut to that one's (render's
   * Compositor.compositeLayer). With `coarse` 2 or 4 it is first halved to
   * blocks of that many samples a side, each its mean, as a filtered layer
   * of no filters is at a bitmap's pixels; its rectangle lies on whole
   * blocks, and the target's samples a side are a multiple of it.
   */
  composite(blend: RasterBlend, masks = 0, coarse = 1): void {
    if (this.open === 0 || !counted(masks) || (coarse !== 1 && coarse !== 2 && coarse !== 4)) {
      this.invalid = true;
      return;
    }

    const i = this.count++;
    this.positions[i] = NO_FLOATS;
    this.colors[i] = null;
    this.indices[i] = NO_WORDS;
    this.rows[i] = NO_ROW;
    this.rowAt[i] = 0;
    this.fillFlags[i] = 0;
    this.texels[i] = null;
    this.textures[i] = null;
    this.stencils[i] = masks;
    this.stencilled ||= masks > 0;
    this.note(i, OP_POP | (coarse << 4), null, blend);
    this.coarsest = Math.max(this.coarsest, coarse);
    this.open--;
    this.bytes += ROW_FLOATS * 4;
  }

  /** Fill `i`'s part in the layers: its op, its rectangle, and its blend, checked. */
  private note(i: number, op: number, rect: RasterRect | null, blend: RasterBlend | null): void {
    this.ops[i] = op;
    this.blends[i] = 0;
    this.blendRows[i] = null;
    // Written for every fill, a plain one's none, so that the list holds no holes.
    this.rects[i * 4] = rect ? rect.x : 0;
    this.rects[i * 4 + 1] = rect ? rect.y : 0;
    this.rects[i * 4 + 2] = rect ? rect.width : 0;
    this.rects[i * 4 + 3] = rect ? rect.height : 0;

    if (!blend) {
      return;
    }

    const { gl, mode, below, rows, row } = blend;
    const at = row * ROW_FLOATS;
    const whole =
      rows === null || (Number.isInteger(row) && at >= 0 && at + ROW_FLOATS <= rows.length);
    if (
      !Number.isInteger(gl) ||
      gl < RASTER_GL_OFF ||
      gl > RASTER_GL_ALPHA_MASK ||
      !Number.isInteger(mode) ||
      mode < 0 ||
      mode > 63 ||
      !Number.isInteger(below) ||
      below < 0 ||
      below > 3 ||
      !whole
    ) {
      this.invalid = true;
      return;
    }

    this.blends[i] =
      (gl + 1) |
      (mode << 4) |
      (blend.fresh ? 1 << 12 : 0) |
      (blend.solid ? 1 << 13 : 0) |
      (below << 14);
    this.blendRows[i] = rows;
    this.blendRowAt[i] = at;
    if (rows) {
      this.bytes += ROW_FLOATS * 4;
    }
  }

  /** Drop a draw that the caller could not finish, releasing its inputs immediately. */
  cancel(): void {
    this.forget();
  }

  /**
   * The draw begun, drawn: its pixels into `into`, the target's width
   * times its height of premultiplied ARGB, row by row. False, and `into`
   * as it was, where the module could not take the draw: no wasm, no
   * memory, or a target or a fill that is not valid. (False too should
   * the module trap, which nothing known makes it do; `into` is then
   * whatever bands were drawn before.)
   */
  finish(into: Uint32Array): boolean {
    try {
      return this.run(into);
    } catch {
      // A trap: never resume that instance.
      this.letGo();
      return false;
    } finally {
      measureInstance(this.wasm);
      this.forget();
    }
  }

  /**
   * Like finish, compositing this draw over a destination. True if any
   * pixel was written, false for all clear, null if unavailable. On null
   * nothing changed and the caller can still finish as a snapshot.
   */
  tryOver(destination: RasterDestination): boolean | null {
    if (this.host || this.width * this.height > 1024 * 1024) {
      return null;
    }
    const { offset: first, stride, readable } = destination;
    if (
      !Number.isSafeInteger(first) ||
      first < 0 ||
      !Number.isSafeInteger(stride) ||
      stride < this.width ||
      stride < 1 ||
      first + (this.height - 1) * stride + this.width > readable.length
    ) {
      return null;
    }
    try {
      let written: boolean | null;
      const stamp =
        this.stampKey &&
        !this.stageFrame &&
        this.count === 1 &&
        !this.invalid &&
        this.width * this.height <= STAMP_PIXELS
          ? this.repeatedStamp(this.stampKey)
          : null;
      if (stamp) {
        written = this.stampOver(stamp, destination, readable.length, first, stride);
      } else {
        this.destination = destination;
        written = this.run(readable) ? this.written : null;
      }
      if (written !== null) {
        this.forget();
      }
      return written;
    } catch {
      this.letGo();
      return null;
    } finally {
      this.destination = null;
      measureInstance(this.wasm);
    }
  }

  /** A plain fill samples no stage texels. Its geometry, row and view
   * determine the stamp; the destination may change on every hit. */
  private repeatedStamp(key: object): RasterStamp | null {
    this.stamp ??= new RasterStamp();
    const stamp = this.stamp;
    const { width, height, samples, unit, clear, view } = this;
    const rows = this.rows[0] as Float32Array;
    const at = this.rowAt[0] as number;
    const sameKey = stamp.key?.deref() === key;
    if (
      sameKey &&
      stamp.width === width &&
      stamp.height === height &&
      stamp.samples === samples &&
      stamp.unit === unit &&
      stamp.clear === clear &&
      equalFloats(stamp.view, view, 0) &&
      equalFloats(stamp.row, rows, at)
    ) {
      return stamp;
    }

    // Draw the first occurrence directly. Only rasterize a standalone stamp
    // when the same inputs recur, and reuse its buffer on subsequent misses.
    stamp.ready = false;
    if (!sameKey) {
      stamp.key = new WeakRef(key);
    }
    stamp.width = width;
    stamp.height = height;
    stamp.samples = samples;
    stamp.unit = unit;
    stamp.clear = clear;
    stamp.view.set(view);
    for (let i = 0; i < ROW_FLOATS; i++) {
      stamp.row[i] = rows[at + i] as number;
    }
    return null;
  }

  private stampOver(
    stamp: RasterStamp,
    dst: RasterDestination,
    length: number,
    first: number,
    stride: number,
  ): boolean | null {
    stamp.pixels ??= new Uint32Array(STAMP_PIXELS);
    if (!stamp.ready) {
      stamp.ready = this.run(stamp.pixels);
      if (!stamp.ready) {
        return null;
      }
    }

    return this.pixelsOver(stamp.pixels, dst, length, first, stride);
  }

  private pixelsOver(
    source: Uint32Array,
    dst: RasterDestination,
    length: number,
    first: number,
    stride: number,
  ): boolean | null {
    const { width, height } = this;
    const opaque = dst.opaque ? 0xff000000 : 0;
    let pixels: Uint32Array | undefined;
    let i = 0;
    for (let y = 0; y < height; y++) {
      let to = first + y * stride;
      for (let x = 0; x < width; x++, i++, to++) {
        const pixel = source[i] as number;
        if (pixel >>> 24 === 0) {
          continue;
        }

        if (!pixels) {
          pixels = dst.pixels;
          if (pixels.length !== length) {
            return null;
          }
        }
        pixels[to] = over(pixel, pixels[to] as number) | opaque;
      }
    }

    return pixels !== undefined;
  }

  /**
   * The instance let go of, and its memory with it, the textures' copies
   * too, the threads' as well; the next draw makes another, and copies in
   * the textures it names.
   */
  release(): void {
    this.letGo();
    this.stamp = null;
    this.pool?.release();
  }

  /**
   * The instance let go of and the threads ended, for good: a later draw
   * is drawn alone, in an instance made anew.
   */
  dispose(): void {
    this.stamp = null;
    this.letGo();
    this.pool?.dispose();
    this.pool = null;
    this.host = null;
  }

  /** The caller's instance alone let go of. */
  private letGo(): void {
    this.result = null;
    measureInstance(this.wasm);
    this.wasm = null;
    this.buffer = null;
    this.words = new Uint32Array(0);
    this.floats = new Float32Array(0);
    this.copies = [];
    this.byId.clear();
    this.keptAt = 0;
    this.kept = 0;
    this.geometry?.reset();
    this.gaps = false;
  }

  private run(into: Uint32Array): boolean {
    const { width, height, count } = this;
    const pixels = width * height;
    const bytes = PARAMS + count * FILL + this.bytes;
    // What the module sets up for the layers, and each fill's layer, beside the fills' blocks.
    const setup = (this.pushes + 1) * LEVEL_BYTES + count * 8;
    // A size that is no whole number would be another as a word.
    const whole = width >>> 0 === width && height >>> 0 === height;
    if (this.invalid || !whole || pixels === 0 || into.length < pixels || bytes > INPUT_BYTES) {
      return false;
    }

    // A band's samples, and their counts of masks where the draw has any, for the target and
    // each depth of layers: as raster.zig's begin sizes it, of whole rows of pixels and of the
    // coarsest layer's blocks, so more than `budget` where one such row is.
    const n = this.samples || 1;
    const coarse = Math.max(1, Math.floor(this.coarsest / n));
    const extra = (budget: number): number => {
      const pixelRows = Math.floor(Math.min(height, Math.floor(budget / (width * n * n))) / coarse);
      const band = Math.max(coarse, pixelRows * coarse) * n * width * n;
      return setup + band * (this.stencilled ? 5 : 4) * (this.deepest + 1);
    };

    // Prefer taller bands when drawing alone. Shorter bands can save
    // space for the samples of deeply nested layers.
    const pool = this.sharing();
    let retryTall = pool !== null;
    if (!pool) {
      const first = this.attempt(into, bytes, extra(BAND_SAMPLES_ALONE), false, null, true);
      if (first !== OUT_OF_MEMORY) {
        return first === READY;
      }

      // The short attempt can discard a large instance, including the
      // idle copies that kept the taller bands from fitting.
      retryTall = this.idle() || this.geometry?.offered === true;
    }

    let answer = this.attempt(into, bytes, extra(BAND_SAMPLES), false, pool, false);
    if (answer !== OUT_OF_MEMORY) {
      return answer === READY;
    }

    // Try the short bands without idle copies, packing repeated triangles once.
    if (this.idle() || this.geometry?.offered) {
      // A stalled worker can still write the first attempt's shared buffers.
      answer = this.attempt(
        into,
        bytes,
        extra(BAND_SAMPLES),
        true,
        pool?.broken ? null : pool,
        false,
      );
    }

    // Each triangle needs a reference in every band it spans. Tall, thin
    // triangles can cost more in references than short bands save in
    // samples. Retry tall bands alone if we have yet to do so without idle copies.
    if (answer === OUT_OF_MEMORY && retryTall) {
      answer = this.attempt(into, bytes, extra(BAND_SAMPLES_ALONE), true, null, true);
    }

    return answer === READY;
  }

  /**
   * The draw run in an instance that holds its textures, and with `alone`
   * no others, its bands shared with `pool`'s threads or, with none, drawn
   * here, with `tall` in taller bands: READY once drawn, or why not.
   */
  private attempt(
    into: Uint32Array,
    bytes: number,
    extra: number,
    alone: boolean,
    pool: RasterPool | null,
    tall: boolean,
  ): number {
    const input = this.reserve(bytes, extra, alone);
    if (input === REFUSED || input === OUT_OF_MEMORY) {
      return input;
    }

    const end = this.write(input, tall);
    const pixels = this.width * this.height;
    const result =
      !alone && bytes >= RESULT_BYTES && pixels * this.samples * this.samples >= RESULT_SAMPLES
        ? this.repeatedDraw(input, end, pixels)
        : null;
    const dst = this.destination;
    if (!result) {
      return this.rasterize(into, input, end, extra, pool, dst);
    }

    // Only a completed draw can be reused. Save the source alone, so
    // the next draw can land elsewhere or on different pixels.
    if (!result.ready) {
      const status = this.rasterize(result.pixels, input, end, extra, pool, null);
      if (status !== READY) {
        return status;
      }

      result.ready = true;
    }

    if (dst) {
      const written = this.pixelsOver(result.pixels, dst, into.length, dst.offset, dst.stride);
      if (written === null) {
        return REFUSED;
      }

      this.written = written;
    } else {
      into.set(result.pixels);
    }

    return READY;
  }

  private repeatedDraw(input: number, end: number, pixels: number): RasterResult | null {
    const kept = this.kept + (this.geometry?.size ?? 0);
    const first = kept ? this.keptAt : input;
    this.result ??= new RasterResult();
    const result = this.result;

    return result.prepare(this.words, first >> 2, kept >> 2, input >> 2, end >> 2, pixels)
      ? result
      : null;
  }

  private rasterize(
    into: Uint32Array,
    input: number,
    end: number,
    extra: number,
    pool: RasterPool | null,
    destination: RasterDestination | null,
  ): number {
    const wasm = this.wasm as RasterExports;
    // A retry can fit the caller's layout after the textures more
    // tightly than a self-contained worker input. Draw it here then.
    if (pool && !this.geometry?.size) {
      const seq = pool.post(
        this.buffer as ArrayBuffer,
        input,
        end - input,
        extra,
        this.width,
        this.height,
        this.named.values(),
        (words, index) => this.relocate(words, input, index),
      );
      return this.shareBands(into, pool, seq, input);
    }

    const answer = wasm.rasterDraw(input);
    if (answer !== READY) {
      return answer === OUT_OF_MEMORY ? OUT_OF_MEMORY : REFUSED;
    }

    if (destination) {
      return this.over(into, wasm, destination);
    }

    // Setting the draw up may have grown the memory; its bands allocate nothing, and each
    // one's pixels are taken before the next is drawn over them.
    this.refresh();
    const height = this.height;
    let rows = 0;
    while (rows < height) {
      const many = this.take(into, wasm.rasterBand());
      if (many === 0) {
        return REFUSED;
      }

      rows += many;
    }

    return READY;
  }

  /** The destination alone crosses in and out. No snapshot or second instance. */
  private over(into: Uint32Array, wasm: RasterExports, dst: RasterDestination): number {
    const address = wasm.rasterDestination();
    if (!address) {
      return REFUSED;
    }
    this.refresh();
    const { width, height, words } = this;
    const { offset: first, stride } = dst;
    const start = address >> 2;
    copyRows(words, start, width, into, first, stride, width, height);
    const result = wasm.rasterOver(dst.opaque ? 1 : 0);
    if (!result) {
      return REFUSED;
    }
    this.written = result === 2;
    if (this.written) {
      const pixels = dst.pixels;
      if (pixels.length !== into.length) {
        return REFUSED;
      }
      copyRows(pixels, first, stride, words, start, width, width, height);
    }
    return READY;
  }

  /**
   * The input's address in an instance made to hold the draw's textures,
   * with `alone` no others, and `bytes` of input reserved, `extra` more
   * needed besides: or REFUSED, or OUT_OF_MEMORY. No address is either, as
   * the arena lies past the module's own data.
   */
  private reserve(
    bytes: number,
    extra: number,
    alone: boolean,
    control?: Int32Array,
    seq?: number,
  ): number {
    if (alone) {
      for (const held of [...this.copies]) {
        if (!this.named.has(held.id)) {
          this.dropTexture(held.id);
        }
      }
    }

    // The textures' copies are needed too: the draw's own, held yet or not, and the others',
    // which later draws would else copy in again.
    let textures = this.kept;
    if (this.named.size || this.gaps) {
      textures = 0;
      for (const texture of this.named.values()) {
        textures += copyBytes(texture);
      }

      for (const held of this.copies) {
        textures += this.named.has(held.id) ? 0 : held.bytes;
      }
    }

    if (!this.room(bytes + extra + textures)) {
      return REFUSED;
    }

    if (this.named.size || this.gaps) {
      const status = this.hold(control, seq);
      if (status !== READY) {
        return status;
      }
    }

    const wasm = this.wasm as RasterExports;
    const geometry = this.geometry;
    if (geometry) {
      const was = geometry.size;
      const saved = geometry.plan(this.host !== null, alone, this.kept, bytes);
      if (geometry.size !== was) {
        const at = wasm.rasterKeep(this.kept + geometry.size);
        if (at) {
          this.keptAt = at;
          bytes -= saved;
        } else {
          // A copy is optional. Reclaim any previous ones and try with
          // this draw's geometry in the input, as without a cache.
          geometry.reset();
          wasm.rasterKeep(this.kept);
        }
      } else {
        bytes -= saved;
      }
    }

    const input = wasm.resetArena(bytes);
    if (!input) {
      // Out of memory: the instance goes, and the next draw that fits makes another; unless
      // other draws' textures may be what took the room, which the next attempt lets go of.
      if (!this.idle()) {
        this.letGo();
      }

      return OUT_OF_MEMORY;
    }

    this.refresh();
    return input;
  }

  /**
   * The draw's params and fills written into the instance's input at `input`,
   * with `tall` in taller bands (ALONE): where they end.
   */
  private write(input: number, tall: boolean): number {
    const { width, height, count, words, floats } = this;
    const fills = input + PARAMS;
    const p = input >> 2;
    words[p] = width;
    words[p + 1] = height;
    words[p + 2] = this.samples;
    words[p + 3] = this.bits;
    floats.set(this.view, p + 4);
    floats[p + 8] = this.unit;
    words[p + 9] = this.clear;
    words[p + 10] = this.flags | (tall ? ALONE : 0) | (this.stageFrame ? AVERAGE : 0);
    words[p + 11] = fills;
    words[p + 12] = count;
    floats.set(this.stage, p + 13);
    floats[p + 17] = this.pixel;

    let block = fills + count * FILL;
    if (this.glyphInput) {
      block = this.glyphInput.writeSegments(floats, block);
    }

    const inline = this.geometry?.inputBytes ?? 0;
    const geometryAt = inline ? block : this.keptAt + this.kept;
    block += inline;
    for (let i = 0; i < count; i++) {
      const positions = this.positions[i] as Float32Array;
      const colors = this.colors[i];
      const indices = this.indices[i] as Uint32Array;
      const f = (fills + i * FILL) >> 2;
      const texels = this.texels[i];
      const saved = this.geometry?.blocks[i];
      const offset = saved ? geometryAt + saved.offset : block;
      const color = offset + positions.byteLength;
      const index = color + (colors ? colors.byteLength : 0);
      const texel = index + indices.byteLength;
      words[f] = offset;
      words[f + 1] = colors ? color : 0;
      words[f + 2] = index;
      words[f + 7] = texels ? texel : 0;
      if (saved?.ready) {
        this.geometryHits++;
      } else {
        floats.set(positions, offset >> 2);
        if (colors) {
          if ((this.fillFlags[i] as number) & (RASTER_MESH | RASTER_PLANE)) {
            floats.set(colors, color >> 2);
          } else {
            words.set(colors, color >> 2);
          }
        }
        words.set(indices, index >> 2);
        if (texels) {
          floats.set(texels, texel >> 2);
        }
        if (saved) {
          saved.ready = true;
        } else {
          block = texel + (texels ? texels.byteLength : 0);
        }
      }

      words[f + 3] = block;
      const rows = this.rows[i] as Float32Array;
      const at = this.rowAt[i] as number;
      for (let k = 0, to = block >> 2; k < ROW_FLOATS; k++) {
        floats[to + k] = rows[at + k] as number;
      }

      block += ROW_FLOATS * 4;
      words[f + 4] = positions.length / 2;
      words[f + 5] = indices.length;
      words[f + 6] = this.fillFlags[i] as number;

      const texture = this.textures[i];
      const held = texture ? this.byId.get(texture.id) : undefined;
      words[f + 8] = held ? this.keptAt + held.offset : 0;
      words[f + 9] = held ? (held.solid ? 1 : held.width) : 0;
      words[f + 10] = held ? (held.solid ? 1 : held.height) : 0;
      words[f + 11] = this.stencils[i] as number;
      const op = this.ops[i] as number;
      const blended = this.blends[i] as number;
      words[f + 12] = op;
      if (op === GLYPHS) {
        block = (this.glyphInput as GlyphInput).write(i, words, floats, f, block);
      }

      for (let k = 0; k < 4; k++) {
        words[f + 13 + k] = (this.rects[i * 4 + k] as number) | 0;
      }

      words[f + 17] = blended;
      const blendRows = this.blendRows[i];
      words[f + 18] = blendRows ? block : 0;
      if (blendRows) {
        const from = this.blendRowAt[i] as number;
        floats.set(blendRows.subarray(from, from + ROW_FLOATS), block >> 2);
        block += ROW_FLOATS * 4;
      }
    }

    return block;
  }

  /**
   * The band rasterBand or rasterBandAt answered, `band`, taken into
   * `into`: its rows, or 0 for none drawn.
   */
  private take(into: Uint32Array, band: number): number {
    if (band === 0) {
      return 0;
    }

    const width = this.width;
    const drawn = this.words;
    const at = (drawn[band >> 2] as number) >> 2;
    const first = drawn[(band >> 2) + 1] as number;
    const many = drawn[(band >> 2) + 2] as number;
    into.set(drawn.subarray(at, at + many * width), first * width);
    return many;
  }

  /**
   * The threads, where the draw begun is large enough to share among them,
   * its textures not too large to share (RasterPool's `takes`), and some
   * have loaded.
   */
  private sharing(): RasterPool | null {
    const n = this.samples || 1;
    const samples = this.width * this.height * n * n;
    const least = this.host?.minSamples ?? SHARED_SAMPLES;
    if (!this.host || samples < least) {
      return null;
    }

    const pool = this.poolOf();
    if (!pool?.size) {
      return null;
    }

    // With no least, as tests ask, every draw is shared whatever its textures cost to copy.
    let budget = Number.POSITIVE_INFINITY;
    if (least > 0) {
      budget = this.stageFrame ? 4 * samples : samples;
    }

    const repeated = this.stageFrame || this.samples >= 2 ? 16 * samples : 0;
    if (pool.takes(this.named, budget, repeated)) {
      return pool;
    }

    if (!repeated) {
      return null;
    }

    // A larger upload must fit alongside recently shared textures.
    // Alternating draws could otherwise evict each other's copies forever.
    const uses = this.previousUses();
    return uses >= (this.stageFrame ? 1 : 2) && pool.takes(this.named, budget, repeated, uses)
      ? pool
      : null;
  }

  /** How many times even the newest pixel texture has been used at this version. */
  private previousUses(): number {
    let uses = Number.POSITIVE_INFINITY;
    for (const texture of this.named.values()) {
      if (texture.pixels) {
        const held = this.byId.get(texture.id);
        if (!held || !copied(held, texture)) {
          return 0;
        }

        uses = Math.min(uses, held.uses);
      }
    }

    return uses;
  }

  /**
   * The threads, started where they are not yet: none where none are
   * given, memory is not shared, or one kept a band past all reason.
   */
  private poolOf(): RasterPool | null {
    if (!this.host) {
      return null;
    }

    if (this.pool?.broken) {
      // Drawn alone from now on.
      this.pool.dispose();
      this.pool = null;
      this.host = null;
      return null;
    }

    if (!this.pool) {
      if (!sharesMemory()) {
        this.host = null;
        return null;
      }

      try {
        this.pool = new RasterPool(this.host);
      } catch {
        // The host could not start threads at all: drawn alone.
        this.host = null;
        return null;
      }
    }

    return this.pool;
  }

  /**
   * The words of a shared draw's input, written at `input` of this
   * instance, made its own: addresses counted from its start, and a
   * fill's texture its place in the draw's list and one.
   */
  private relocate(words: Uint32Array, input: number, index: Map<number, number>): void {
    const fills = (words[11] as number) - input;
    words[11] = fills;
    for (let i = 0; i < this.count; i++) {
      const f = (fills >> 2) + i * (FILL >> 2);
      for (const k of ADDRESSES) {
        if (words[f + k] !== 0) {
          words[f + k] = (words[f + k] as number) - input;
        }
      }

      const texture = this.textures[i];
      words[f + TEXTURE_WORD] = texture ? (index.get(texture.id) as number) + 1 : 0;
    }
  }

  /**
   * The draw posted to the threads as `seq`, set up at `input` and drawn
   * on them and this one: the bands claimed here drawn into `into`, then
   * those the threads drew taken from the output they share, and any they
   * failed, or kept past all reason, drawn here. Whatever happens here, the
   * bands the threads claimed are waited for, so that none writes the
   * output once the next draw is posted.
   */
  private shareBands(into: Uint32Array, pool: RasterPool, seq: number, input: number): number {
    const wasm = this.wasm as RasterExports;
    const width = this.width;
    let mine = 0;
    let answer = READY;
    let total = 0;
    try {
      const setUp = wasm.rasterDraw(input);
      if (setUp !== READY) {
        return setUp === OUT_OF_MEMORY ? OUT_OF_MEMORY : REFUSED;
      }

      this.refresh();
      total = wasm.rasterBands();
      for (;;) {
        const band = claimBand(pool.words, seq, Math.min(total, BANDS_MOST));
        if (band < 0) {
          break;
        }

        // Counted as the caller's once claimed, drawn or not: settle waits for the threads' alone.
        mine++;
        if (this.take(into, wasm.rasterBandAt(band)) === 0) {
          answer = REFUSED;
          break;
        }

        pool.mine(band);
      }
    } finally {
      pool.settle(seq, mine);
    }

    if (answer !== READY) {
      return answer;
    }

    const states = pool.states;
    const output = pool.output;
    for (let band = 0; band < total; band++) {
      const state = Atomics.load(states, band * BAND_WORDS);
      if (state === DRAWN) {
        const first = states[band * BAND_WORDS + 1] as number;
        const many = states[band * BAND_WORDS + 2] as number;
        into.set(output.subarray(first * width, (first + many) * width), first * width);
        this.threadBands++;
      } else if (state !== MINE && this.take(into, wasm.rasterBandAt(band)) === 0) {
        return REFUSED;
      }
    }

    return READY;
  }

  /**
   * A draw posted to the threads, drawn on this one as one of them
   * (serveRasterThread): set up as the caller's instance set it up, and
   * every band it claims drawn into the shared output, till none is left.
   * Nothing where the draw is gone by the time it comes, or this instance
   * cannot take it: the caller then draws the bands.
   */
  drawShared(draw: SharedDraw): void {
    for (const id of draw.drops) {
      this.dropTexture(id);
    }

    const control = new Int32Array(draw.control);
    if (Atomics.load(control, SEQ) !== draw.seq) {
      return;
    }

    this.forget();
    for (const texture of draw.textures) {
      this.named.set(texture.id, {
        id: texture.id,
        generation: texture.generation,
        version: texture.version,
        width: texture.width,
        height: texture.height,
        pixels: texture.pixels ? new Uint8Array(texture.pixels) : null,
        fill: texture.fill,
      });
    }

    try {
      this.drawPosted(draw, control);
    } catch {
      this.letGo();
    } finally {
      measureInstance(this.wasm);
      this.forget();
    }
  }

  private drawPosted(draw: SharedDraw, control: Int32Array): void {
    let input = this.reserve(draw.bytes, draw.extra, false, control, draw.seq);
    if (input === OUT_OF_MEMORY && this.idle()) {
      input = this.reserve(draw.bytes, draw.extra, true, control, draw.seq);
    }

    if (input === REFUSED || input === OUT_OF_MEMORY) {
      return;
    }

    const words = this.words;
    const p = input >> 2;
    words.set(new Uint32Array(draw.input, 0, draw.bytes >> 2), p);
    // Begun again meanwhile, the input may be the next draw's in part.
    if (Atomics.load(control, SEQ) !== draw.seq) {
      return;
    }

    const fills = (words[p + 11] as number) + input;
    words[p + 11] = fills;
    const count = words[p + 12] as number;
    for (let i = 0; i < count; i++) {
      const f = (fills >> 2) + i * (FILL >> 2);
      for (const k of ADDRESSES) {
        if (words[f + k] !== 0) {
          words[f + k] = (words[f + k] as number) + input;
        }
      }

      const texture = words[f + TEXTURE_WORD] as number;
      if (texture === 0) {
        continue;
      }

      const named = draw.textures[texture - 1];
      const held = named ? this.byId.get(named.id) : undefined;
      if (!held) {
        // Not held here, which hold should have made sure of: the caller draws the bands.
        return;
      }

      words[f + TEXTURE_WORD] = this.keptAt + held.offset;
    }

    const wasm = this.wasm as RasterExports;
    if (wasm.rasterDraw(input) !== READY) {
      return;
    }

    this.refresh();
    const total = Math.min(wasm.rasterBands(), BANDS_MOST);
    const states = new Int32Array(draw.states);
    const output = new Uint32Array(draw.output);
    const width = draw.width;
    for (;;) {
      const band = claimBand(control, draw.seq, total);
      if (band < 0) {
        return;
      }

      let state = FAILED;
      try {
        const answer = wasm.rasterBandAt(band);
        if (answer !== 0) {
          const drawn = this.words;
          const at = (drawn[answer >> 2] as number) >> 2;
          const first = drawn[(answer >> 2) + 1] as number;
          const many = drawn[(answer >> 2) + 2] as number;
          output.set(drawn.subarray(at, at + many * width), first * width);
          states[band * BAND_WORDS + 1] = first;
          states[band * BAND_WORDS + 2] = many;
          state = DRAWN;
        }
      } finally {
        // Done either way, so that the caller waits for no band that will never come.
        Atomics.store(states, band * BAND_WORDS, state);
        Atomics.add(control, DONE, 1);
        Atomics.notify(control, DONE);
      }

      if (state === FAILED) {
        return;
      }
    }
  }

  /** An instance made ahead of the first draw, so that it costs no draw its making. */
  prepare(): void {
    this.room(0);
  }

  /**
   * The fills named let go of, and their arrays with them. A few are let go
   * of where they lie in the lists, which then keep their room for the next
   * draw's: a list cut to no length is given new room as it is next written,
   * some 45 ns a list in V8, which over these was a quarter of a small
   * draw's time. The numbers' lists hold nothing to let go of.
   */
  private forget(): void {
    this.stampKey = null;
    const count = this.count;
    this.count = 0;
    this.bytes = 0;
    this.invalid = false;
    this.stencilled = false;
    this.open = 0;
    this.deepest = 0;
    this.pushes = 0;
    this.coarsest = 1;
    this.layerRowsTaken = 0;
    if (this.named.size) {
      this.named.clear();
    }
    this.glyphInput?.clear();
    this.geometry?.forget();
    if (count > FILLS_KEPT) {
      this.positions.length = 0;
      this.colors.length = 0;
      this.indices.length = 0;
      this.rows.length = 0;
      this.rowAt.length = 0;
      this.fillFlags.length = 0;
      this.texels.length = 0;
      this.textures.length = 0;
      this.stencils.length = 0;
      this.ops.length = 0;
      this.rects.length = 0;
      this.layerRows = new Float32Array(ROW_FLOATS * 8);
      this.blends.length = 0;
      this.blendRows.length = 0;
      this.blendRowAt.length = 0;
      return;
    }

    for (let i = 0; i < count; i++) {
      this.positions[i] = NO_FLOATS;
      this.colors[i] = null;
      this.indices[i] = NO_WORDS;
      this.rows[i] = NO_FLOATS;
      this.texels[i] = null;
      this.textures[i] = null;
      this.blendRows[i] = null;
    }
  }

  /** Whether another attempt can free unused textures or the geometry cache. */
  private idle(): boolean {
    if (this.geometry?.size) {
      return true;
    }
    for (const held of this.copies) {
      if (!this.named.has(held.id)) {
        return true;
      }
    }

    return false;
  }

  /**
   * The instance's kept bytes made to hold a copy of every texture the
   * draw names, as they are now, and of those held before: copies dropped
   * leave their room, the others moved together, and what is not held, or
   * is of another generation, version or size, copied in at the end.
   * A lost source refuses the draw, distinct from a shortage of memory.
   */
  private hold(control?: Int32Array, seq?: number): number {
    const wasm = this.wasm as RasterExports;
    const stale: RasterTexture[] = [];
    for (const texture of this.named.values()) {
      const held = this.byId.get(texture.id);
      if (held && copied(held, texture)) {
        held.uses++;
        continue;
      }

      // Of as many bytes, written over where it lies; else dropped, and added at the end.
      if (held && held.bytes !== copyBytes(texture)) {
        this.dropTexture(texture.id);
      }

      stale.push(texture);
    }

    if (stale.length === 0 && !this.gaps) {
      return READY;
    }

    let needed = 0;
    for (const held of this.copies) {
      needed += held.bytes;
    }

    for (const texture of stale) {
      needed += this.byId.has(texture.id) ? 0 : copyBytes(texture);
    }

    // Moved together first, within what is kept already: growing leaves them where they are.
    if (this.gaps) {
      this.refresh();
      const all = new Uint8Array(this.buffer as ArrayBuffer);
      let offset = 0;
      for (const held of this.copies) {
        if (held.offset !== offset) {
          all.copyWithin(
            this.keptAt + offset,
            this.keptAt + held.offset,
            this.keptAt + held.offset + held.bytes,
          );
          held.offset = offset;
        }

        offset += held.bytes;
      }
    }

    if (needed !== this.kept || this.keptAt === 0) {
      const at = wasm.rasterKeep(needed);
      if (!at) {
        return OUT_OF_MEMORY;
      }

      // Geometry followed the old end of the textures.
      this.geometry?.reset();
      this.keptAt = at;
      this.kept = needed;
    }

    // Only a successful reservation closes the last gap. Otherwise
    // even an untextured draw must retry shrinking the kept region.
    this.gaps = false;
    this.refresh();
    const words = this.words;
    const all = new Uint8Array(this.buffer as ArrayBuffer);
    let end = 0;
    for (const held of this.copies) {
      end = Math.max(end, held.offset + held.bytes);
    }

    for (const texture of stale) {
      // room() can discard a large instance between planning and
      // drawing. Fetch before publishing the replacement's version.
      let pixels = texture.pixels;
      if (!pixels && texture.load) {
        pixels = texture.load(texture.id);
        if (!pixels || pixels.length < texture.width * texture.height * 4) {
          // Reclaim the room reserved for this and subsequent copies
          // before the next draw, even one that names no textures.
          this.gaps = true;
          return REFUSED;
        }
      }

      let held = this.byId.get(texture.id);
      if (!held) {
        const bytes = copyBytes(texture);
        held = {
          id: texture.id,
          generation: texture.generation,
          version: texture.version,
          width: texture.width,
          height: texture.height,
          uses: 1,
          solid: pixels === null,
          fill: 0,
          offset: end,
          bytes,
        };
        end += bytes;
        this.copies.push(held);
        this.byId.set(texture.id, held);
      }

      held.generation = texture.generation;
      held.version = texture.version;
      held.width = texture.width;
      held.height = texture.height;
      held.uses = 1;
      held.solid = pixels === null;
      held.fill = held.solid ? texture.fill : 0;
      this.textureCopies++;
      const at = this.keptAt + held.offset;
      if (pixels) {
        all.set(pixels.subarray(0, held.bytes), at);
      } else {
        // Premultiplied ARGB as a word of RGBA bytes, red lowest.
        const fill = texture.fill;
        words[at >> 2] = (fill & 0xff00ff00) | ((fill >>> 16) & 0xff) | ((fill & 0xff) << 16);
      }
    }

    // The caller can overwrite shared pixels before our first claim.
    // Discard just the copies that may have read the next draw's bytes
    // under this draw's versions, even if reserving the input would fail.
    if (control && stale.length && Atomics.load(control, SEQ) !== seq) {
      for (const texture of stale) {
        this.dropTexture(texture.id);
      }

      return REFUSED;
    }

    return READY;
  }

  /**
   * Whether there is an instance for a draw that takes about `need` bytes
   * of memory with its geometry, a band and its textures: one made where there is
   * none, one grown past KEEP_BYTES made anew for a draw far smaller than
   * it, its textures' copies going with it.
   */
  private room(need: number): boolean {
    if (this.broken) {
      return false;
    }

    // Grown past what it keeps by a large draw before, it goes, and its memory with it, once a
    // draw comes that needs half what it keeps, or a quarter of what it holds. Not before: a
    // large draw in a new instance spends about a quarter of a millisecond a MiB growing its
    // memory again, and copies its textures in again, every time a run of them repeats it. Nor
    // at what it keeps: `need` leaves out the module's own memory, so draws needing just under
    // it grow a new instance past it, each to be let go of again.
    const held = this.wasm ? this.wasm.memory.buffer.byteLength : 0;
    if (held > KEEP_BYTES && (need <= KEEP_BYTES / 2 || need < held / 4)) {
      this.letGo();
    }

    if (!this.wasm) {
      try {
        this.wasm = renderInstance(() => {
          throw new Error("the raster kernel takes no tessellator");
        }) as unknown as RasterExports;
      } catch {
        this.broken = true;
        return false;
      }
    }

    return true;
  }

  /** The views of the memory made again where it grew, which detached them. */
  private refresh(): void {
    const buffer = (this.wasm as RasterExports).memory.buffer;
    if (buffer !== this.buffer) {
      this.buffer = buffer;
      this.words = new Uint32Array(buffer);
      this.floats = new Float32Array(buffer);
    }
  }
}

/** Whether `masks` is a count of masks a sample holds: a whole number, 255 at most. */
function counted(masks: number): boolean {
  return Number.isInteger(masks) && masks >= 0 && masks <= MASKS_MOST;
}

/**
 * Whether `rect` is a rectangle of whole samples the module takes: a
 * layer's, of some size within the limits; a scissor's, of any size.
 */
function validRect(rect: RasterRect, layer: boolean): boolean {
  const { x, y, width, height } = rect;
  const least = layer ? 1 : 0;
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    Math.abs(x) <= OFFSET_MOST &&
    Math.abs(y) <= OFFSET_MOST &&
    width >= least &&
    height >= least &&
    width <= SIDE_MOST &&
    height <= SIDE_MOST
  );
}

/** Whether `texture` is one the module reads: whole sizes within its limit, and pixels for them. */
function validTexture(texture: RasterTexture): boolean {
  const { width, height, pixels } = texture;
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1 &&
    width <= TEXTURE_SIDE &&
    height <= TEXTURE_SIDE &&
    (pixels === null || pixels.length >= width * height * 4)
  );
}

/**
 * The bytes of `texture`'s copy in the instance: its pixels, or the one
 * texel of a texture of one colour, which reads the same anywhere however
 * it is read, the four texels a smoothed read mixes being that one.
 */
function copyBytes(texture: RasterTexture): number {
  return solid(texture) ? 4 : texture.width * texture.height * 4;
}

function solid(texture: RasterTexture): boolean {
  return texture.pixels === null && !texture.load;
}

/** Whether `held` is the copy of `texture` as it is now: what `same` asks of two textures. */
function copied(held: Held, texture: RasterTexture): boolean {
  const one = solid(texture);

  return (
    held.generation === texture.generation &&
    held.version === texture.version &&
    held.width === texture.width &&
    held.height === texture.height &&
    held.solid === one &&
    (!one || held.fill === texture.fill)
  );
}

/** Whether two textures of one id are the same texture to the instance's copy of it. */
function same(a: RasterTexture, b: RasterTexture): boolean {
  return (
    a.generation === b.generation &&
    a.version === b.version &&
    a.width === b.width &&
    a.height === b.height &&
    solid(a) === solid(b) &&
    (!solid(a) || a.fill === b.fill)
  );
}

/** Narrow clipped draws need no pair of typed array views for every row. */
function copyRows(
  dst: Uint32Array,
  to: number,
  pitch: number,
  src: Uint32Array,
  from: number,
  stride: number,
  width: number,
  height: number,
): void {
  if (width === stride && width === pitch) {
    dst.set(src.subarray(from, from + width * height), to);
    return;
  }
  for (let y = 0; y < height; y++) {
    if (width <= 32) {
      for (let x = 0; x < width; x++) {
        dst[to + x] = src[from + x];
      }
    } else {
      dst.set(src.subarray(from, from + width), to);
    }
    to += pitch;
    from += stride;
  }
}
