import { measureInstance, renderInstance, renderModule } from "./module.js";
import {
  type CopyOp,
  type CopyProgress,
  copyRows,
  histogramRows,
  noiseRows,
  type PerlinSetup,
  type PixelExports,
  type PixelRegion,
  type Progress,
  perlinRows,
  transferRows,
  transformRows,
  wordRuns,
} from "./pixel-ops.js";

export type { CopyOp, CopyProgress, PerlinSetup, PixelRegion } from "./pixel-ops.js";
export {
  transferRows,
  WORDS_PLAIN,
  WORDS_PREMULTIPLY,
  WORDS_SOLID,
  WORDS_UNMULTIPLY,
} from "./pixel-ops.js";

export interface BitmapSource {
  width: number;
  height: number;
  transparent: boolean;
  /** Premultiplied ARGB, in row order. */
  pixels: Uint32Array;
}

export interface BitmapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ConvolutionFilter {
  matrixX: number;
  matrixY: number;
  matrix: readonly number[];
  divisor: number;
  bias: number;
  color: number;
  alpha: number;
  clamp: boolean;
  preserveAlpha: boolean;
}

/**
 * A glow's, a drop shadow's, a bevel's or a gradient glow's or bevel's
 * values, as the player keeps them: blurs 0 to 255 or NaN, quality 0 to 15,
 * strength 0 to 255, alphas 0 to 1, colours of 24 bits; others are refused.
 * `invert` reads 255 less the source's alpha, as an inner glow blurs what
 * the source leaves; `table` is a gradient filter's 256 premultiplied
 * colours.
 */
export interface LayerFilter {
  kind: "glow" | "dropShadow" | "bevel" | "gradientGlow" | "gradientBevel";
  inner: boolean;
  knockout: boolean;
  hideObject: boolean;
  /** A bevel's or a gradient filter's: "inner", "outer" or "full". */
  type: string;
  invert: boolean;
  /** Apply BitmapData's colour mask, leaving display filters at stage precision. */
  bitmap?: boolean;
  quality: number;
  blurX: number;
  blurY: number;
  strength: number;
  alpha: number;
  highlightAlpha: number;
  shadowAlpha: number;
  color: number;
  highlightColor: number;
  shadowColor: number;
  table: Uint32Array | null;
}

/**
 * A displacement map's values, as the player's filter objects keep them:
 * its point in whole pixels, or infinite; each component 1 red, 2 green, 4
 * blue or 8 alpha, any other none; scales any number, NaN and the
 * infinities among them; the mode "wrap", "clamp", "ignore" or "color",
 * any other clamping; and the colour mode's colour and alpha.
 */
export interface DisplacementFilter {
  mapPoint: readonly number[];
  componentX: number;
  componentY: number;
  scaleX: number;
  scaleY: number;
  mode: string;
  color: number;
  alpha: number;
}

interface NativeExports extends PixelExports {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  convolve(params: number): number;
  blurFilter(params: number, mode: number): number;
  layerFilter(params: number): number;
  displaceFilter(params: number): number;
}

// blur.zig's Kind and Flags.
const KINDS = ["glow", "dropShadow", "bevel", "gradientGlow", "gradientBevel"];
const LAYER_INNER = 1;
const LAYER_KNOCKOUT = 2;
const LAYER_HIDE_OBJECT = 4;
const LAYER_TYPE_INNER = 8;
const LAYER_TYPE_OUTER = 16;
const LAYER_INVERT = 32;
const LAYER_BITMAP = 64;
/** blur.zig's LayerParams, and a gradient's table after it. */
const LAYER_PARAMS = 192;
const TABLE_BYTES = 1024;

/**
 * What a tile's input and scratch take at most, so that a filter over a
 * large bitmap keeps its instance under retainMemory's default; a tile
 * whose filter reaches far is four times its reach a side, whatever that
 * takes, its blocks cut to the bitmap and the reach round it.
 */
const TILE_BYTES = 4 << 20;
/** The arena's header an allocation, its alignment and the stack's room, with some to spare. */
const SLACK = 64 << 10;

/**
 * Whether `area` is a rect blur.zig takes: whole, of some size. It never
 * sees where the rect lies, which the blocks copied in hold.
 */
function sized(area: BitmapRect): boolean {
  const { x, y, width: w, height: h } = area;
  return (
    Number.isSafeInteger(x) &&
    Number.isSafeInteger(y) &&
    Number.isInteger(w) &&
    Number.isInteger(h) &&
    w > 0 &&
    h > 0 &&
    w <= 0x100000 &&
    h <= 0x100000
  );
}

/** A blur as the player keeps it: 0 to 255, or NaN, which blurs nothing. */
function blurry(v: number): boolean {
  return Number.isNaN(v) || (v >= 0 && v <= 255);
}

const unit = (v: number) => v >= 0 && v <= 1;
const rgb = (v: number) => Number.isInteger(v) && v >= 0 && v <= 0xffffff;

/** How far `quality` runs of a blur reach, each way: each half its box, whole taps. */
function reach(blur: number, quality: number): number {
  return quality * Math.ceil((blur || 0) / 2);
}

/** The bytes a run's line buffer and sums take over a plane `w` wide (blur.zig's blur). */
function runBytes(w: number, blurX: number, blurY: number): number {
  const line = blurX > 1 ? (w + 2 * Math.ceil(blurX / 2) + 3) * 4 : 0;
  return line + (blurY > 1 ? w * 4 : 0);
}

/**
 * `rect`, where it lies wholly past the bitmap on one side, moved to lie just
 * past it: as far out as the player lets a rect lie, past the convolution's
 * bounds, every tap reads there what it reads here, the nearest edge or the
 * filter's colour.
 */
function inward(source: BitmapSource, rect: BitmapRect): BitmapRect {
  const along = (at: number, size: number, length: number) =>
    at + size <= 0 ? -size : at >= length ? length : at;
  return {
    ...rect,
    x: along(rect.x, rect.width, source.width),
    y: along(rect.y, rect.height, source.height),
  };
}

/**
 * `block` within the bitmap grown by a blur's reach (hx, hy), past which
 * every pass of it holds nothing: null where it lies wholly past. A block
 * whose reads past the bitmap are not nothing (an inner glow's, of 255 less
 * the alpha) is not to be cut.
 */
function within(
  block: BitmapRect,
  source: BitmapSource,
  hx: number,
  hy: number,
): BitmapRect | null {
  const x0 = Math.max(block.x, -hx);
  const y0 = Math.max(block.y, -hy);
  const x1 = Math.min(block.x + block.width, source.width + hx);
  const y1 = Math.min(block.y + block.height, source.height + hy);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/**
 * `area` in tiles, `bytes` of a tile `w` by `h` within TILE_BYTES where its
 * reach (`far`) lets it: tiles four times the reach a side at least. Null
 * where they do not fit the module.
 */
function tiles(
  area: BitmapRect,
  far: number,
  bytes: (w: number, h: number) => number,
): BitmapRect[] | null {
  const of = (side: number) => bytes(Math.min(side, area.width), Math.min(side, area.height));
  let side = Math.max(area.width, area.height);
  // Smaller, a tile would be mostly the reach round it, read again for each.
  while (side > 16 && of(side) > TILE_BYTES && side > 4 * far) {
    side = Math.ceil(side / 2);
  }

  if (!(of(side) + SLACK <= MOST_BYTES)) {
    return null;
  }

  const out: BitmapRect[] = [];
  for (let y = 0; y < area.height; y += side) {
    for (let x = 0; x < area.width; x += side) {
      out.push({
        x: area.x + x,
        y: area.y + y,
        width: Math.min(side, area.width - x),
        height: Math.min(side, area.height - y),
      });
    }
  }

  return out;
}

/** What a call's input and scratch may take of the module's 128 MiB, the stack's and statics' room left. */
const MOST_BYTES = 120 * 1024 * 1024;

// displace.zig's Params (184 bytes, the block after it on 16), its Mode and its Channel, from the
// component's bit.
const DISPLACE_PARAMS = 192;
const DISPLACE_MODES = new Map([
  ["wrap", 0],
  ["clamp", 1],
  ["ignore", 2],
  ["color", 3],
]);
const DISPLACE_CHANNELS = new Map([
  [1, 1],
  [2, 2],
  [4, 3],
  [8, 4],
]);
/** How far a rect or an area may lie, so that the kernel's ints hold every place it takes. */
const DISPLACE_EDGE = 2 ** 30;
/** A bitmap's longest side displace.zig takes: past the 107,374,182 a BitmapData may have. */
const DISPLACE_SIDE = 2 ** 27;
/** What a tile's map block and output take where its block comes whole, and with its sums where in chunks. */
const DISPLACE_TILE = TILE_BYTES / 2;
const DISPLACE_CHUNKED_TILE = 40 << 20;
/** What the module takes before an input, of what retainMemory keeps. */
const DISPLACE_BASE = 1 << 20;

/** Whether `r` is a rect of whole pixels with an area, within DISPLACE_EDGE. */
function placedRect(r: BitmapRect): boolean {
  return (
    [r.x, r.y, r.width, r.height].every(Number.isInteger) &&
    r.width > 0 &&
    r.height > 0 &&
    r.x >= -DISPLACE_EDGE &&
    r.y >= -DISPLACE_EDGE &&
    r.x + r.width <= DISPLACE_EDGE &&
    r.y + r.height <= DISPLACE_EDGE
  );
}

/** Whether `v` is a map point's coordinate as the player keeps one: whole, or infinite. */
function placed(v: number): boolean {
  return Number.isInteger(v) || v === Number.POSITIVE_INFINITY || v === Number.NEGATIVE_INFINITY;
}

/** Whether a bitmap's pixels are its size, of a side displace.zig takes. */
function bitmapOf(b: BitmapSource): boolean {
  return (
    Number.isInteger(b.width) &&
    Number.isInteger(b.height) &&
    b.width > 0 &&
    b.height > 0 &&
    b.width <= DISPLACE_SIDE &&
    b.height <= DISPLACE_SIDE &&
    b.pixels.length === b.width * b.height
  );
}

/**
 * How far a displacement of `scale` reads from a pixel, each way, in whole
 * pixels and one more, where it reads near it: null where it may read
 * anywhere, as a place of NaN, Infinity or past an int lands where the
 * conversion takes it. A place stays within an int for pixels within `far`
 * of 0.
 */
function displaceReach(scale: number, far: number): number | null {
  const most = 128 * Math.abs(scale);
  return Number.isFinite(most) && (far + 2) * 256 + most < 2 ** 31
    ? Math.ceil(most / 256) + 2
    : null;
}

/** displace.zig's Axis: the bitmap's places from lo1 (absolute), or a window's from lo1 and lo2. */
interface DisplaceAxis {
  absolute: number;
  lo1: number;
  n1: number;
  lo2: number;
  n2: number;
}

/**
 * Whether the block of axes `ax` and `ay`, its chunk (cx, cy, cw, ch) of
 * them, is the one `last` holds, which it then holds: the numbers compared
 * one by one, as a key made of them for each tile cost a string. `last`'s
 * first is 0 until it holds one.
 */
function sameBlock(
  last: Float64Array,
  ax: DisplaceAxis,
  ay: DisplaceAxis,
  cx = 0,
  cy = 0,
  cw = 0,
  ch = 0,
): boolean {
  const same =
    last[0] === 1 &&
    last[1] === ax.absolute &&
    last[2] === ax.lo1 &&
    last[3] === ax.n1 &&
    last[4] === ax.lo2 &&
    last[5] === ax.n2 &&
    last[6] === ay.absolute &&
    last[7] === ay.lo1 &&
    last[8] === ay.n1 &&
    last[9] === ay.lo2 &&
    last[10] === ay.n2 &&
    last[11] === cx &&
    last[12] === cy &&
    last[13] === cw &&
    last[14] === ch;
  last[0] = 1;
  last[1] = ax.absolute;
  last[2] = ax.lo1;
  last[3] = ax.n1;
  last[4] = ax.lo2;
  last[5] = ax.n2;
  last[6] = ay.absolute;
  last[7] = ay.lo1;
  last[8] = ay.n1;
  last[9] = ay.lo2;
  last[10] = ay.n2;
  last[11] = cx;
  last[12] = cy;
  last[13] = cw;
  last[14] = ch;
  return same;
}

/** One axis of a displacement: the rect along it, the bitmap's length, the scale and the mode. */
interface DisplaceLine {
  start: number;
  extent: number;
  length: number;
  scale: number;
  mode: number;
}

/**
 * The window of the places a tile from `at`, `size` long, reads along `l`:
 * as far round it as the scale reaches; for a scale of NaN or Infinity,
 * whose places all convert to 0, 0 and 1 and the tile itself (its own
 * pixels, and ignoring's); null where it may read anywhere.
 */
function displaceWindow(l: DisplaceLine, at: number, size: number): DisplaceAxis | null {
  const reach = displaceReach(l.scale, Math.max(Math.abs(at), Math.abs(at + size)));
  if (reach !== null) {
    return { absolute: 0, lo1: at - reach, n1: size + 2 * reach, lo2: 0, n2: 0 };
  }

  if (Number.isFinite(l.scale)) {
    return null;
  }

  return at <= 2 && at + size + 1 >= 0
    ? {
        absolute: 0,
        lo1: Math.min(0, at),
        n1: Math.max(2, at + size + 1) - Math.min(0, at),
        lo2: 0,
        n2: 0,
      }
    : { absolute: 0, lo1: 0, n1: 2, lo2: at, n2: size + 1 };
}

/** A tile's axis along `l`: its window, or the bitmap's places where `absolute` or it has none. */
function displaceAxis(l: DisplaceLine, at: number, size: number, absolute: boolean): DisplaceAxis {
  return (absolute ? null : displaceWindow(l, at, size)) ?? displaceAbsolute(l);
}

/** The bitmap's places along `l` the rect holds, as an absolute Axis. */
function displaceAbsolute(l: DisplaceLine): DisplaceAxis {
  const lo = Math.max(0, l.start);
  const hi = Math.min(l.length, l.start + l.extent);
  return hi > lo
    ? { absolute: 1, lo1: lo, n1: hi - lo, lo2: 0, n2: 0 }
    : { absolute: 1, lo1: 0, n1: 0, lo2: 0, n2: 0 };
}

/**
 * The bitmap's place each of `count` entries of `axis` from `from` holds,
 * -1 for none: a window's place read past the rect as the mode reads it
 * (wrapped, else clamped; the colour mode's never read), past the bitmap
 * none.
 */
function displacePlaces(
  l: DisplaceLine,
  axis: DisplaceAxis,
  from: number,
  count: number,
): Int32Array {
  const places = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    const i = from + k;
    if (axis.absolute) {
      places[k] = axis.lo1 + i;
      continue;
    }

    const c = i < axis.n1 ? axis.lo1 + i : axis.lo2 + i - axis.n1;
    const ic = c - l.start;
    let s = c;
    if (ic < 0 || ic >= l.extent) {
      if (l.mode === 3) {
        places[k] = -1;
        continue;
      }

      s =
        l.start +
        (l.mode === 0
          ? ((ic % l.extent) + l.extent) % l.extent
          : Math.max(0, Math.min(l.extent - 1, ic)));
    }

    places[k] = s >= 0 && s < l.length ? s : -1;
  }

  return places;
}

/** Map an in-bounds source pixel before blurring, in source coordinates. */
type BlurInput = (pixel: number, x: number, y: number) => number;

/** `area` of the source into `into`, row by row; 0 past the bitmap. */
function copy(source: BitmapSource, area: BitmapRect, into: Uint32Array, input?: BlurInput): void {
  const { width: sw, height: sh, pixels } = source;
  const x0 = Math.max(0, area.x);
  const y0 = Math.max(0, area.y);
  const x1 = Math.min(sw, area.x + area.width);
  const y1 = Math.min(sh, area.y + area.height);
  if (x0 > area.x || y0 > area.y || x1 < area.x + area.width || y1 < area.y + area.height) {
    into.fill(0);
  }

  if (input) {
    for (let y = y0; y < y1; y++) {
      let i = (y - area.y) * area.width + x0 - area.x;
      for (let x = x0; x < x1; x++) {
        into[i++] = input(pixels[y * sw + x], x, y);
      }
    }
  } else if (x1 > x0 && y1 > y0) {
    transferRows(
      into,
      (y0 - area.y) * area.width + x0 - area.x,
      area.width,
      pixels,
      y0 * sw + x0,
      sw,
      x1 - x0,
      y1 - y0,
    );
  }
}

/** The alpha of `area` of the source into `into`, a byte a pixel; 0 past the bitmap. */
function copyAlpha(source: BitmapSource, area: BitmapRect, into: Uint8Array): void {
  const { width: sw, height: sh, pixels } = source;
  const x0 = Math.max(0, area.x);
  const y0 = Math.max(0, area.y);
  const x1 = Math.min(sw, area.x + area.width);
  const y1 = Math.min(sh, area.y + area.height);
  if (x0 > area.x || y0 > area.y || x1 < area.x + area.width || y1 < area.y + area.height) {
    into.fill(0);
  }

  for (let sy = y0; sy < y1 && x1 > x0; sy++) {
    let o = (sy - area.y) * area.width + x0 - area.x;
    const end = sy * sw + x1;
    for (let i = sy * sw + x0; i < end; i++) {
      into[o++] = pixels[i] >>> 24;
    }
  }
}

/** A read of the blurred block `read` at each pixel of a layer's tile, moved by (x, y). */
interface Move {
  read: number;
  x: number;
  y: number;
}

/**
 * The blocks of the source a layer over `area` blurs the alpha of, and its
 * reads of them, moved by each of `offsets`: blurred once over where they
 * all read and as far round it as the blur reaches (hx, hy), as a bevel
 * reads on and back; reads further apart than `area` is wide or high, each
 * over its own, so that a block is `area`'s size wherever the offset takes
 * it. As the player's JS read them.
 */
function alphaReads(
  area: BitmapRect,
  hx: number,
  hy: number,
  offsets: readonly (readonly [number, number])[],
): { reads: BitmapRect[]; moves: Move[] } {
  const kxs = offsets.map(([dx]) => Math.floor(dx));
  const kys = offsets.map(([, dy]) => Math.floor(dy));
  const x0 = Math.min(...kxs);
  const y0 = Math.min(...kys);
  const spanX = Math.max(...kxs) - x0;
  const spanY = Math.max(...kys) - y0;
  if (offsets.length > 1 && (spanX > area.width || spanY > area.height)) {
    const each = offsets.map((offset) => alphaReads(area, hx, hy, [offset]));
    return {
      reads: each.map(({ reads }) => reads[0]),
      moves: each.map(({ moves }, k) => ({ ...moves[0], read: k })),
    };
  }

  return {
    reads: [
      {
        x: area.x + x0 - hx,
        y: area.y + y0 - hy,
        width: area.width + 1 + spanX + 2 * hx,
        height: area.height + 1 + spanY + 2 * hy,
      },
    ],
    moves: offsets.map(([dx, dy], i) => ({
      read: 0,
      x: hx + (kxs[i] - x0) + (dx - kxs[i]),
      y: hy + (kys[i] - y0) + (dy - kys[i]),
    })),
  };
}

/**
 * The source's pixels at each place of `ys` by each of `xs` into `into`,
 * row by row, 0 where a place is -1: runs of places one after another
 * copied whole.
 */
function copyPlaces(source: BitmapSource, into: Uint32Array, xs: Int32Array, ys: Int32Array): void {
  const runs: number[] = [];
  for (let i = 0; i < xs.length; ) {
    let n = 1;
    while (i + n < xs.length && xs[i] >= 0 && xs[i + n] === xs[i] + n) {
      n++;
    }

    runs.push(i, n);
    i += n;
  }

  const w = xs.length;
  const pixels = source.pixels;
  for (let j = 0; j < ys.length; j++) {
    const row = ys[j];
    const at = j * w;
    if (row < 0) {
      into.fill(0, at, at + w);
      continue;
    }

    const base = row * source.width;
    for (let r = 0; r < runs.length; r += 2) {
      const i = runs[r];
      const n = runs[r + 1];
      const x = xs[i];
      if (x < 0) {
        into[at + i] = 0;
      } else if (n === 1) {
        into[at + i] = pixels[base + x];
      } else {
        into.set(pixels.subarray(base + x, base + x + n), at + i);
      }
    }
  }
}

export interface BitmapKernelOptions {
  /** Drop instances larger than this after a call; defaults to 8 MiB, at most 128 MiB. */
  retainMemory?: number;
}

// Params.flags in convolve.zig.
const FLAG_CLAMP = 1;
const FLAG_SOURCE_TRANSPARENT = 2;
const FLAG_PRESERVE_ALPHA = 4;
const FLAG_PREMULTIPLY = 8;
const FLAG_BORDER = 16;

// About what one call's input block and output hold: a large rect is
// convolved a band of rows at a time, so that its scratch stays far under
// retainMemory's default and the instance is kept rather than regrown.
const BAND_BYTES = 1 << 20;

/**
 * BitmapData's CPU filters in the render module: a convolution
 * (convolve.zig), a blur, a glow, a drop shadow, a bevel and a gradient
 * glow or bevel (blur.zig), and a displacement map (displace.zig), on one
 * instance, its scratch bounded. It
 * compiles the render module as it is made, and throws where the host
 * refuses it. Results own their buffers; rejection leaves the source
 * untouched.
 */
export class BitmapKernel {
  private instance: NativeExports | null = null;
  private readonly keep: number;
  private active = false;
  /** What a displacement's call may take of the module: less in tests, to cut blocks into chunks. */
  private displaceMost = MOST_BYTES;

  constructor(options: BitmapKernelOptions = {}) {
    this.keep = options.retainMemory ?? 8 << 20;
    if (!Number.isInteger(this.keep) || this.keep < 0 || this.keep > 128 << 20) {
      throw new RangeError("invalid bitmap kernel memory limit");
    }

    renderModule();
  }

  get capacity(): number {
    return this.instance?.memory.buffer.byteLength ?? 0;
  }

  dispose(): void {
    measureInstance(this.instance);
    this.instance = null;
  }

  /**
   * The convolved pixels, owned by the caller, or null where they would not
   * fit; where the instance traps, the call is made again in a new one
   * once. Never writes to the source.
   */
  readonly convolve = (
    source: BitmapSource,
    area: BitmapRect,
    filter: ConvolutionFilter,
    transparent: boolean,
    /** One texel of clamped taps surrounds a display filter's input. */
    border = false,
  ): Uint32Array | null => {
    const { width: sw, height: sh } = source;
    const cols = filter.matrixX;
    const rows = filter.matrixY;
    // Wholly past the kernel's reach of the bitmap, every tap reads alike, the nearest edge's or
    // the filter's colour, wherever the rect is.
    const grown = inward(source, {
      x: area.x - cols,
      y: area.y - rows,
      width: area.width + 2 * cols,
      height: area.height + 2 * rows,
    });
    const x = grown.x + cols;
    const y = grown.y + rows;
    const { width: w, height: h } = area;
    if (
      ![sw, sh, x, y, w, h, cols, rows].every(Number.isInteger) ||
      sw <= 0 ||
      sh <= 0 ||
      sw > 0x3fffffff ||
      sh > 0x3fffffff ||
      source.pixels.length !== sw * sh ||
      Math.abs(x) > 0x3fffffff ||
      Math.abs(y) > 0x3fffffff ||
      w <= 0 ||
      h <= 0 ||
      w > 0x100000 ||
      h > 0x100000 ||
      cols <= 0 ||
      rows <= 0 ||
      cols > 15 ||
      rows > 15
    ) {
      return null;
    }

    const clampX = (v: number) => Math.max(0, Math.min(sw - 1, v));
    const clampY = (v: number) => Math.max(0, Math.min(sh - 1, v));
    const x0 = clampX(x - (cols >> 1));
    const nw = clampX(x + w + cols - (cols >> 1) - 2) - x0 + 1;
    // Each band's output rows read its rows of the source and the kernel's
    // reach above and below them, which the next band copies again.
    const band = Math.max(1, Math.min(h, Math.floor(BAND_BYTES / ((nw + w) * 4))));
    const nhMax = Math.min(band + rows - 1, sh);
    const matrixOffset = Math.ceil((96 + nw * nhMax * 4) / 8) * 8;
    const inputMax = matrixOffset + cols * rows * 8;
    // Leave room for the stack and alignment before reserving any native input;
    // the kernel's planes hold at most 16 lines.
    if (
      !Number.isSafeInteger(inputMax) ||
      inputMax + (16 * nw + 1) * 16 + w * 32 + w * band * 4 > 127 * 1024 * 1024
    ) {
      return null;
    }

    let result: Uint32Array;
    try {
      result = new Uint32Array(w * h);
    } catch {
      return null;
    }

    return this.call((wasm) => {
      const flags =
        (filter.clamp ? FLAG_CLAMP : 0) |
        (source.transparent ? FLAG_SOURCE_TRANSPARENT : 0) |
        (filter.preserveAlpha ? FLAG_PRESERVE_ALPHA : 0) |
        (transparent ? FLAG_PREMULTIPLY : 0) |
        (border ? FLAG_BORDER : 0);
      for (let top = 0; top < h; top += band) {
        const bandY = y + top;
        const bandH = Math.min(band, h - top);
        const y0 = clampY(bandY - (rows >> 1));
        const nh = clampY(bandY + bandH + rows - (rows >> 1) - 2) - y0 + 1;
        const offset = Math.ceil((96 + nw * nh * 4) / 8) * 8;
        const pointer = wasm.resetArena(offset + cols * rows * 8);
        if (!pointer) {
          return null;
        }

        const pixelPointer = pointer + 96;
        const matrixPointer = pointer + offset;
        new Int32Array(wasm.memory.buffer, pointer, 16).set([
          sw,
          sh,
          x,
          bandY,
          w,
          bandH,
          x0,
          y0,
          nw,
          nh,
          cols,
          rows,
          flags,
          pixelPointer,
          matrixPointer,
          0,
        ]);
        new Float64Array(wasm.memory.buffer, pointer + 64, 2).set([
          filter.divisor || 1,
          filter.bias,
        ]);
        new Int32Array(wasm.memory.buffer, pointer + 80, 2).set([
          Math.floor(filter.alpha * 255) | 0,
          filter.color | 0,
        ]);

        const into = new Uint32Array(wasm.memory.buffer, pixelPointer, nw * nh);
        for (let row = 0; row < nh; row++) {
          into.set(
            source.pixels.subarray((y0 + row) * sw + x0, (y0 + row) * sw + x0 + nw),
            row * nw,
          );
        }

        const matrix = new Float64Array(wasm.memory.buffer, matrixPointer, cols * rows);
        for (let k = 0; k < matrix.length; k++) {
          matrix[k] = filter.matrix[k] || 0;
        }

        const out = wasm.convolve(pointer);
        if (!out) {
          // An ordinary allocation rejection can reuse its arena on a later call.
          return null;
        }

        // The kernel can grow memory; construct this view afterwards and copy before scratch reuse.
        result.set(new Uint32Array(wasm.memory.buffer, out, w * bandH), top * w);
      }

      return result;
    }, true);
  };

  /**
   * The blur filter over `area` of the source, 0 past the bitmap. The
   * stage alternates axes. BitmapData runs each axis to completion and
   * either takes its input beyond the area or repeats its edges. Returns
   * caller-owned pixels, or null for invalid inputs or insufficient space.
   * Large rects are filtered in tiles, each read as far round as the blur
   * reaches. A trap is made again in a new instance once. Never writes to
   * the source.
   */
  readonly blur = (
    source: BitmapSource,
    area: BitmapRect,
    blurX: number,
    blurY: number,
    quality: number,
    mode: "stage" | "expanded" | "clamped" = "stage",
    input?: BlurInput,
  ): Uint32Array | null => {
    if (
      !sized(area) ||
      !bitmapOf(source) ||
      !blurry(blurX) ||
      !blurry(blurY) ||
      !(Number.isInteger(quality) && quality >= 0 && quality <= 15)
    ) {
      return null;
    }

    const hx = reach(blurX, quality);
    const hy = reach(blurY, quality);
    // A clamped run stops at the destination edges. Counting the halo
    // beyond them can reject a small enough block at high quality.
    const maxW = mode === "clamped" ? area.width : Infinity;
    const maxH = mode === "clamped" ? area.height : Infinity;
    const blockBytes = (w: number, h: number) => {
      const bw = Math.min(maxW, Math.min(w, source.width) + 2 * hx);
      const bh = Math.min(maxH, Math.min(h, source.height) + 2 * hy);
      // Two packed lines, padding each end by at most 128 pixels.
      return 32 + bw * bh * 4 + 8 * (Math.max(bw, bh) + 256);
    };
    const parts = tiles(area, Math.max(hx, hy), blockBytes);
    if (!parts) {
      return null;
    }

    const result = new Uint32Array(area.width * area.height);
    return this.call((wasm) => {
      for (const t of parts) {
        // Only a real edge of the destination cuts a clamped run. Keep
        // all neighbouring taps at internal tile boundaries.
        const x = mode === "clamped" ? Math.max(area.x, t.x - hx) : t.x - hx;
        const y = mode === "clamped" ? Math.max(area.y, t.y - hy) : t.y - hy;
        const endX = t.x + t.width + hx;
        const endY = t.y + t.height + hy;
        const width = (mode === "clamped" ? Math.min(area.x + area.width, endX) : endX) - x;
        const height = (mode === "clamped" ? Math.min(area.y + area.height, endY) : endY) - y;
        const block = within({ x, y, width, height }, source, hx, hy);
        // Past the blur's reach of the bitmap: nothing.
        if (!block) {
          continue;
        }

        const n = block.width * block.height;
        const pointer = wasm.resetArena(32 + n * 4);
        if (!pointer) {
          return null;
        }

        new Int32Array(wasm.memory.buffer, pointer, 4).set([
          block.width,
          block.height,
          quality,
          pointer + 32,
        ]);
        new Float64Array(wasm.memory.buffer, pointer + 16, 2).set([blurX, blurY]);
        copy(source, block, new Uint32Array(wasm.memory.buffer, pointer + 32, n), input);
        const out = wasm.blurFilter(pointer, mode === "stage" ? 0 : mode === "expanded" ? 1 : 2);
        if (!out) {
          return null;
        }

        // What the block holds of the tile, past the reach round it; nothing past the block.
        const blurred = new Uint32Array(wasm.memory.buffer, out, n);
        const x0 = Math.max(t.x, block.x);
        const x1 = Math.min(t.x + t.width, block.x + block.width);
        const y0 = Math.max(t.y, block.y);
        const y1 = Math.min(t.y + t.height, block.y + block.height);
        if (x1 > x0 && y1 > y0) {
          transferRows(
            result,
            (y0 - area.y) * area.width + x0 - area.x,
            area.width,
            blurred,
            (y0 - block.y) * block.width + x0 - block.x,
            block.width,
            x1 - x0,
            y1 - y0,
          );
        }
      }

      return result;
    }, true);
  };

  /**
   * A glow's, a shadow's, a bevel's or a gradient one's result over `area`
   * of the source (blur.zig), read from the source moved by each of
   * `offsets` (one, or two for a bevel, on and back): the alpha of blocks of
   * the source blurred, read there, and the layer placed on the source's
   * pixels; owned by the caller, null where the values are not the player's
   * or the pixels would not fit. Large rects are filtered in tiles. A trap
   * is made again in a new instance once. Never writes to the source.
   */
  readonly layer = (
    source: BitmapSource,
    area: BitmapRect,
    f: LayerFilter,
    offsets: readonly (readonly [number, number])[],
  ): Uint32Array | null => {
    const kind = KINDS.indexOf(f.kind);
    const bevel = f.kind === "bevel" || f.kind === "gradientBevel";
    if (
      kind < 0 ||
      !sized(area) ||
      !bitmapOf(source) ||
      offsets.length !== (bevel ? 2 : 1) ||
      !offsets.every(([x, y]) => Math.abs(x) < 2 ** 31 && Math.abs(y) < 2 ** 31) ||
      !(Number.isInteger(f.quality) && f.quality >= 0 && f.quality <= 15) ||
      !blurry(f.blurX) ||
      !blurry(f.blurY) ||
      !(f.strength >= 0 && f.strength <= 255) ||
      !unit(f.alpha) ||
      !unit(f.highlightAlpha) ||
      !unit(f.shadowAlpha) ||
      !rgb(f.color) ||
      !rgb(f.highlightColor) ||
      !rgb(f.shadowColor) ||
      (f.table !== null && f.table.length !== 256)
    ) {
      return null;
    }

    const hx = reach(f.blurX, f.quality);
    const hy = reach(f.blurY, f.quality);
    // A tile's pixels, its blocks' alpha and their scratch, and its reads' planes and columns;
    // a block cut to the bitmap and the reach round it, unless it reads 255 past it.
    const cut = (r: BitmapRect) =>
      f.invert
        ? r
        : {
            ...r,
            width: Math.min(r.width, source.width + 2 * hx),
            height: Math.min(r.height, source.height + 2 * hy),
          };
    const tileBytes = (w: number, h: number) => {
      const { reads } = alphaReads({ x: 0, y: 0, width: w, height: h }, hx, hy, offsets);
      const read = reads
        .map(cut)
        .reduce((sum, r) => sum + r.width * r.height * 2 + runBytes(r.width, f.blurX, f.blurY), 0);
      return LAYER_PARAMS + TABLE_BYTES + w * h * 4 + read + offsets.length * (w * h + w * 16);
    };
    const parts = tiles(area, Math.max(hx, hy), tileBytes);
    if (!parts) {
      return null;
    }

    const flags =
      (f.inner ? LAYER_INNER : 0) |
      (f.knockout ? LAYER_KNOCKOUT : 0) |
      (f.hideObject ? LAYER_HIDE_OBJECT : 0) |
      (f.type === "inner" ? LAYER_TYPE_INNER : 0) |
      (f.type === "outer" ? LAYER_TYPE_OUTER : 0) |
      (f.invert ? LAYER_INVERT : 0) |
      (f.bitmap ? LAYER_BITMAP : 0);
    const result = new Uint32Array(area.width * area.height);
    return this.call((wasm) => {
      for (const t of parts) {
        const whole = alphaReads(t, hx, hy, offsets);
        // Past the bitmap and the blur's reach round it, the alpha blurred is nothing, as the
        // block's reads past it are: a block cut there, a pixel past it kept of one wholly so,
        // its moves still the whole block's, which blur.zig reads the cut by.
        const reads = f.invert
          ? whole.reads
          : whole.reads.map((r) => within(r, source, hx, hy) ?? { ...r, width: 1, height: 1 });
        const moves = whole.moves;

        const n = t.width * t.height;
        const alpha = reads.reduce((sum, r) => sum + r.width * r.height, 0);
        const pointer = wasm.resetArena(LAYER_PARAMS + TABLE_BYTES + n * 4 + alpha);
        if (!pointer) {
          return null;
        }

        const buffer = wasm.memory.buffer;
        const table = pointer + LAYER_PARAMS;
        const pixels = table + TABLE_BYTES;
        const ints = new Int32Array(buffer, pointer, LAYER_PARAMS / 4);
        ints.fill(0);
        ints.set([kind, flags, t.width, t.height, pixels, f.quality, reads.length, moves.length]);

        let at = pixels + n * 4;
        for (const [k, r] of reads.entries()) {
          const from = whole.reads[k];
          ints.set([at, r.width, r.height, r.x - from.x, r.y - from.y], 8 + k * 6);
          copyAlpha(source, r, new Uint8Array(buffer, at, r.width * r.height));
          at += r.width * r.height;
        }

        const floats = new Float64Array(buffer, pointer, LAYER_PARAMS / 8);
        for (const [k, m] of moves.entries()) {
          ints[20 + k * 6] = m.read;
          floats[11 + k * 3] = m.x;
          floats[12 + k * 3] = m.y;
        }

        floats.set([f.blurX, f.blurY, f.strength, f.alpha, f.highlightAlpha, f.shadowAlpha], 16);
        ints.set([f.color, f.highlightColor, f.shadowColor, table], 44);
        if (f.table) {
          new Uint32Array(buffer, table, 256).set(f.table);
        }

        copy(source, t, new Uint32Array(buffer, pixels, n));
        const out = wasm.layerFilter(pointer);
        if (!out) {
          return null;
        }

        const placed = new Uint32Array(wasm.memory.buffer, out, n);
        transferRows(
          result,
          (t.y - area.y) * area.width + t.x - area.x,
          area.width,
          placed,
          0,
          t.width,
          t.width,
          t.height,
        );
      }

      return result;
    }, true);
  };

  /**
   * A displacement map over `area` of the source (displace.zig), each pixel
   * reading the source at itself moved by `map`'s channels where the map,
   * its corner at the rect's moved by the filter's point, lies; past the
   * rect as the mode says; owned by the caller. Null where the values are
   * not the player's (`area` within `rect`, as applyFilter's always is) or
   * the result cannot be allocated. A trap is made again in a new instance
   * once. Never writes to the source or the map, which may be the same.
   *
   * The area goes in tiles, each with the map's pixels it reads and a block
   * of the source's, each axis of which is the bitmap's places the rect
   * holds or a window of the places the tile reads, wrapped or clamped as
   * the mode reads them: whichever copies least, a block the tiles share
   * copied once, and the instance kept within retainMemory where that costs
   * no more. A block past the module's memory goes a chunk at a time.
   */
  readonly displace = (
    source: BitmapSource,
    rect: BitmapRect,
    area: BitmapRect,
    f: DisplacementFilter,
    map: BitmapSource | null,
  ): Uint32Array | null => {
    const [pointX, pointY] = f.mapPoint;
    if (
      !bitmapOf(source) ||
      (map !== null && !bitmapOf(map)) ||
      !placedRect(rect) ||
      !placedRect(area) ||
      area.x < rect.x ||
      area.y < rect.y ||
      area.x + area.width > rect.x + rect.width ||
      area.y + area.height > rect.y + rect.height ||
      !placed(pointX) ||
      !placed(pointY)
    ) {
      return null;
    }

    let result: Uint32Array;
    try {
      result = new Uint32Array(area.width * area.height);
    } catch {
      return null;
    }

    const mode = DISPLACE_MODES.get(f.mode) ?? 1;
    const componentX = DISPLACE_CHANNELS.get(f.componentX) ?? 0;
    const componentY = DISPLACE_CHANNELS.get(f.componentY) ?? 0;
    // The colour as the JS made it, in whole 255ths down, its alpha and colour converted as ints.
    const a = Math.floor(f.alpha * 255);
    const colour = ((a << 24) | (f.color & 0xffffff)) >>> 0;
    // Where the map's corner lies; a point past an int's reach of the rect lies past every pixel.
    const ox = rect.x + pointX;
    const oy = rect.y + pointY;
    const mapped = map !== null && Math.abs(pointX) < 2 ** 32 && Math.abs(pointY) < 2 ** 32;
    const lx: DisplaceLine = {
      start: rect.x,
      extent: rect.width,
      length: source.width,
      scale: f.scaleX,
      mode,
    };
    const ly: DisplaceLine = {
      start: rect.y,
      extent: rect.height,
      length: source.height,
      scale: f.scaleY,
      mode,
    };

    const plan = this.displacePlan(area, lx, ly);
    const { side, absoluteX, absoluteY, chunkBytes, chunked } = plan;
    const tileWords = Math.min(side, area.width) * Math.min(side, area.height);
    const blockAt = DISPLACE_PARAMS;
    const mapAt = blockAt + Math.ceil(chunkBytes / 16) * 16;
    const outAt = mapAt + tileWords * 4;
    const accAt = Math.ceil((outAt + tileWords * 4) / 16) * 16;
    const total = accAt + (chunked ? tileWords * 16 : 0);

    return this.call((wasm) => {
      const pointer = wasm.resetArena(total);
      if (!pointer) {
        return null;
      }

      // The block last copied, which a tile reading the same block reads again.
      const copied = new Float64Array(15);
      for (let ty = area.y; ty < area.y + area.height; ty += side) {
        for (let tx = area.x; tx < area.x + area.width; tx += side) {
          const t = {
            x: tx,
            y: ty,
            width: Math.min(side, area.x + area.width - tx),
            height: Math.min(side, area.y + area.height - ty),
          };
          const ax = displaceAxis(lx, t.x, t.width, absoluteX);
          const ay = displaceAxis(ly, t.y, t.height, absoluteY);
          const ex = ax.n1 + ax.n2;
          const ey = ay.n1 + ay.n2;
          // The map's pixels the tile reads: none where it lies past them.
          let [mw, mh, mbx, mby, mbw, mbh] = [0, 0, 0, 0, 0, 0];
          if (map && mapped) {
            mbx = Math.max(0, t.x - ox);
            mby = Math.max(0, t.y - oy);
            mbw = Math.min(map.width, t.x + t.width - ox) - mbx;
            mbh = Math.min(map.height, t.y + t.height - oy) - mby;
            if (mbw > 0 && mbh > 0) {
              mw = map.width;
              mh = map.height;
            } else {
              [mbx, mby, mbw, mbh] = [0, 0, 0, 0];
            }
          }

          // The block whole, or in chunks of rows, or of runs of a row, within chunkBytes.
          const chunks: [number, number, number, number][] = [];
          const rows = Math.floor(chunkBytes / (4 * Math.max(ex, 1)));
          if (4 * ex * ey <= chunkBytes) {
            chunks.push([0, 0, ex, ey]);
          } else if (rows > 0) {
            for (let cy = 0; cy < ey; cy += rows) {
              chunks.push([0, cy, ex, Math.min(rows, ey - cy)]);
            }
          } else {
            const runs = Math.floor(chunkBytes / 4);
            for (let cy = 0; cy < ey; cy++) {
              for (let cx = 0; cx < ex; cx += runs) {
                chunks.push([cx, cy, Math.min(runs, ex - cx), 1]);
              }
            }
          }

          for (const [k, [cx, cy, cw, ch]] of chunks.entries()) {
            const buffer = wasm.memory.buffer;
            // An empty block (the rect past the bitmap along an axis) copies nothing, and leaves
            // the block last copied where it was.
            if (cw * ch > 0 && !sameBlock(copied, ax, ay, cx, cy, cw, ch)) {
              copyPlaces(
                source,
                new Uint32Array(buffer, pointer + blockAt, cw * ch),
                displacePlaces(lx, ax, cx, cw),
                displacePlaces(ly, ay, cy, ch),
              );
            }

            const pass = (k === 0 ? 1 : 0) | (k === chunks.length - 1 ? 2 : 0);
            new Float64Array(buffer, pointer, 2).set([f.scaleX, f.scaleY]);
            new Int32Array(buffer, pointer + 16, 42).set([
              t.x,
              t.y,
              t.width,
              t.height,
              rect.x,
              rect.y,
              rect.width,
              rect.height,
              source.width,
              source.height,
              ax.absolute,
              ax.lo1,
              ax.n1,
              ax.lo2,
              ax.n2,
              ay.absolute,
              ay.lo1,
              ay.n1,
              ay.lo2,
              ay.n2,
              cx,
              cy,
              cw,
              ch,
              pointer + blockAt,
              mw,
              mh,
              mw ? ox : 0,
              mw ? oy : 0,
              mbx,
              mby,
              mbw,
              mbh,
              pointer + mapAt,
              componentX,
              componentY,
              mode,
              colour,
              pointer + outAt,
              pointer + accAt,
              pass,
              0,
            ]);
            if (map && mw) {
              const into = new Uint32Array(buffer, pointer + mapAt, mbw * mbh);
              for (let row = 0; row < mbh; row++) {
                const from = (mby + row) * map.width + mbx;
                into.set(map.pixels.subarray(from, from + mbw), row * mbw);
              }
            }

            if (!wasm.displaceFilter(pointer)) {
              return null;
            }
          }

          const n = t.width * t.height;
          const tile = new Uint32Array(wasm.memory.buffer, pointer + outAt, n);
          for (let row = 0; row < t.height; row++) {
            result.set(
              tile.subarray(row * t.width, (row + 1) * t.width),
              (t.y - area.y + row) * area.width + t.x - area.x,
            );
          }
        }
      }

      return result;
    }, true);
  };

  /**
   * How `displace` goes over `area`: its tiles' side, which axes of the
   * block are the bitmap's places rather than windows, and the most bytes
   * a tile's block takes, the block whole unless `chunked`. Of the ways that
   * take it whole, the one that copies least, counting an instance made
   * again for one past retainMemory as copying its memory three times; else
   * the smallest block, in chunks.
   */
  private displacePlan(
    area: BitmapRect,
    lx: DisplaceLine,
    ly: DisplaceLine,
  ): {
    side: number;
    absoluteX: boolean;
    absoluteY: boolean;
    chunkBytes: number;
    chunked: boolean;
  } {
    const sideWithin = (bytes: number, most: number) => {
      let side = Math.max(area.width, area.height);
      while (side > 16 && bytes * Math.min(side, area.width) * Math.min(side, area.height) > most) {
        side = Math.ceil(side / 2);
      }

      return side;
    };
    // The blocks' bytes, the most one takes and all the copies take, the tiles in order.
    const blocks = (side: number, absoluteX: boolean, absoluteY: boolean) => {
      let most = 0;
      let copies = 0;
      const last = new Float64Array(15);
      for (let ty = area.y; ty < area.y + area.height; ty += side) {
        const ay = displaceAxis(ly, ty, Math.min(side, area.y + area.height - ty), absoluteY);
        for (let tx = area.x; tx < area.x + area.width; tx += side) {
          const ax = displaceAxis(lx, tx, Math.min(side, area.x + area.width - tx), absoluteX);
          const bytes = 4 * (ax.n1 + ax.n2) * (ay.n1 + ay.n2);
          most = Math.max(most, bytes);
          copies += sameBlock(last, ax, ay) ? 0 : bytes;
        }
      }

      return { most, copies };
    };

    const side = sideWithin(8, DISPLACE_TILE);
    const tile = 8 * Math.min(side, area.width) * Math.min(side, area.height);
    let best: { absoluteX: boolean; absoluteY: boolean; block: number; cost: number } | null = null;
    // The bitmap's places first, which a window then has to copy less than to be taken: an empty
    // axis costs nothing either way, and its window's places need not be made.
    for (const absoluteX of [true, false]) {
      for (const absoluteY of [true, false]) {
        const { most, copies } = blocks(side, absoluteX, absoluteY);
        const peak = DISPLACE_PARAMS + most + tile;
        if (peak + SLACK > this.displaceMost) {
          continue;
        }

        const cost = copies + (peak + DISPLACE_BASE > this.keep ? 3 * peak : 0);
        if (!best || cost < best.cost) {
          best = { absoluteX, absoluteY, block: most, cost };
        }
      }
    }

    if (best) {
      return { side, ...best, chunkBytes: best.block, chunked: false };
    }

    // In chunks: tiles as large as leave most of the memory to the block's
    // chunks, as each tile copies the whole block; each axis the shorter.
    const most = this.displaceMost;
    const big = Math.max(
      16,
      Math.floor(Math.sqrt(Math.min(DISPLACE_CHUNKED_TILE, (most - SLACK) / 3) / 24)),
    );
    const window = (l: DisplaceLine, at: number, size: number) => {
      const w = displaceWindow(l, at, Math.min(big, size));
      return w ? w.n1 + w.n2 + 2 : Number.POSITIVE_INFINITY;
    };
    const tileBytes = 24 * Math.min(big, area.width) * Math.min(big, area.height);
    return {
      side: big,
      absoluteX: displaceAbsolute(lx).n1 <= window(lx, area.x, area.width),
      absoluteY: displaceAbsolute(ly).n1 <= window(ly, area.y, area.height),
      chunkBytes: most - SLACK - DISPLACE_PARAMS - 16 - tileBytes,
      chunked: true,
    };
  }

  /**
   * `region` of `into` (`intoWidth` wide) made by the copy `op` of `from`'s
   * pixels from (sx, sy) on: copyChannel, merge, copyPixels' blend, paletteMap or a colour
   * matrix filter (pixel-ops.ts), each pixel reading what the pixels before
   * it wrote where `from` is `into`. False where the module refused it,
   * which may leave the rows done before it done.
   */
  copy(
    into: Uint32Array,
    intoWidth: number,
    from: Uint32Array,
    fromWidth: number,
    region: PixelRegion,
    sx: number,
    sy: number,
    transparent: boolean,
    op: CopyOp,
  ): boolean {
    return (
      region.height > 0 &&
      this.copyBands(into, intoWidth, from, fromWidth, region, sx, sy, transparent, op).row ===
        region.height
    );
  }

  /** Replace the four sets of 256 counts, or leave them alone on failure. */
  histogram(
    pixels: Uint32Array,
    stride: number,
    region: PixelRegion,
    transparent: boolean,
    bins: Uint32Array,
  ): boolean {
    if (
      !fits(pixels, stride, region, region.x, region.y) ||
      bins.length !== 1024 ||
      region.width * region.height > 0xffffffff
    ) {
      return false;
    }

    return (
      this.call((wasm) => histogramRows(wasm, pixels, stride, region, transparent, bins), true) ??
      false
    );
  }

  /** Only rows committed to the destination count toward a fallback. */
  copyBands(
    into: Uint32Array,
    intoWidth: number,
    from: Uint32Array,
    fromWidth: number,
    region: PixelRegion,
    sx: number,
    sy: number,
    transparent: boolean,
    op: CopyOp,
  ): CopyProgress {
    const progress: CopyProgress = { row: 0, matches: 0 };
    if (
      !fits(into, intoWidth, region, region.x, region.y) ||
      !fits(from, fromWidth, region, sx, sy) ||
      (into === from && intoWidth !== fromWidth) ||
      (op.op === "palette" &&
        (op.tables.length !== 4 || op.tables.some((table) => table.length !== 256)))
    ) {
      return progress;
    }

    this.call(
      (wasm) =>
        copyRows(wasm, into, intoWidth, from, fromWidth, region, sx, sy, transparent, op, progress)
          ? true
          : null,
      true,
    );

    progress.row = Math.min(region.height, progress.row);
    return progress;
  }

  /** colorTransform over `region` of `pixels` (`width` wide), in place: false where the module refused it. */
  transform(
    pixels: Uint32Array,
    width: number,
    region: PixelRegion,
    muls: readonly number[],
    adds: readonly number[],
    opaque = false,
  ): boolean {
    if (!fits(pixels, width, region, region.x, region.y)) {
      return false;
    }

    const progress: Progress = { row: 0, state: 0 };
    return (
      this.call(
        (wasm) =>
          transformRows(wasm, pixels, width, region, muls, adds, opaque, progress) ? true : null,
        true,
      ) ?? false
    );
  }

  /**
   * noise over every pixel, Park-Miller's generator from `state` (1 to
   * 2^31 - 2), values lo + r % span: false where the module refused it.
   */
  noise(
    pixels: Uint32Array,
    state: number,
    lo: number,
    span: number,
    channels: number,
    gray: boolean,
    transparent: boolean,
  ): boolean {
    if (!(Number.isInteger(state) && state >= 1 && state < 2147483647) || pixels.length === 0) {
      return false;
    }

    const progress: Progress = { row: 0, state };
    return (
      this.call(
        (wasm) =>
          noiseRows(wasm, pixels, lo, span, channels, gray, transparent, progress) ? true : null,
        true,
      ) ?? false
    );
  }

  /**
   * The words of `from`, four bytes each, made into `into`, as long and
   * maybe the same, the pixels of values or the values of pixels (`kind`,
   * one of WORDS_*), reversed where `swap` (pixel-ops.ts): setPixels',
   * setVector's, getPixels' and getVector's runs. How many bytes were
   * made, from the first: all of them, or fewer where the module refused
   * the rest, which are as they were.
   */
  words(into: Uint8Array, from: Uint8Array, kind: number, swap: boolean): number {
    if (from.length % 4 !== 0 || into.length !== from.length) {
      return 0;
    }

    const progress: Progress = { row: 0, state: 0 };
    this.call((wasm) => (wordRuns(wasm, into, from, kind, swap, progress) ? true : null), true);
    return Math.min(progress.row, from.length);
  }

  /** perlinNoise over every pixel of a `width`-wide store: false where the module refused it. */
  perlin(pixels: Uint32Array, width: number, setup: PerlinSetup): boolean {
    if (!(width > 0) || pixels.length % width !== 0 || pixels.length === 0) {
      return false;
    }

    const progress: Progress = { row: 0, state: 0 };
    return (
      this.call((wasm) => (perlinRows(wasm, pixels, width, setup, progress) ? true : null), true) ??
      false
    );
  }

  /** `body` on the instance, made where there is none: made again in a new one where it traps if `again`. */
  private call<T>(body: (wasm: NativeExports) => T | null, again: boolean): T | null {
    // A blur can map pixels as it copies them into the arena. A nested
    // call through that callback must not reset or grow the same arena.
    if (this.active) {
      return null;
    }

    try {
      if (!this.instance) {
        try {
          this.instance = renderInstance(() => {
            throw new Error("the bitmap kernel takes no tessellator");
          }) as unknown as NativeExports;
        } catch {
          return null;
        }
      }

      this.active = true;
      try {
        return body(this.instance);
      } finally {
        this.active = false;
      }
    } catch {
      // A trap: never resume that instance.
      this.dispose();
      return again ? this.call(body, false) : null;
    } finally {
      measureInstance(this.instance);
      if (this.capacity > this.keep) {
        this.dispose();
      }
    }
  }
}

/**
 * Check both ends of a transfer before committing its first band. A
 * clipped read would leave the rest of the preceding band in scratch.
 */
function fits(
  pixels: Uint32Array,
  stride: number,
  region: PixelRegion,
  x: number,
  y: number,
): boolean {
  const { width, height } = region;
  return (
    Number.isSafeInteger(stride) &&
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    x >= 0 &&
    y >= 0 &&
    width > 0 &&
    height > 0 &&
    x + width <= stride &&
    (y + height - 1) * stride + x + width <= pixels.length
  );
}
