// BitmapData.draw of a bitmap on the CPU: a source composited onto a
// store through a matrix, a colour transform, a clip and a blend mode,
// as Flash's pixels under adl have it, a row at a time; the render
// module's DrawKernel draws what it can natively. Display objects reach
// it as a bitmap of what the renderer drew (draw.ts).
import {
  DRAW_BEST,
  DRAW_BITMAP_TRANSFORM,
  DRAW_CLEAR_BORDER,
  DRAW_OPAQUE,
  DRAW_SKIP_ZERO_ALPHA,
  DRAW_SMOOTH,
  DRAW_SOURCE_OPAQUE,
  DRAW_TRANSFORM,
  type DrawResult,
  transferRows,
} from "@swf2es/native/render";
import { type BitmapStore, over } from "./bitmap.js";
import { type PreparedColorTransform, prepareColorTransform, transformed } from "./draw-color.js";
import { DrawGrid } from "./draw-grid.js";
import type { WriteOrder } from "./draw-row.js";
import { drawKernel } from "./kernel.js";
import type { PixelRect } from "./pixel-rect.js";

/** An affine matrix as Flash's flash.geom.Matrix has it: x' = a x + c y + tx, y' = b x + d y + ty. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export interface ColorTransformValues {
  rMul: number;
  gMul: number;
  bMul: number;
  aMul: number;
  rAdd: number;
  gAdd: number;
  bAdd: number;
  aAdd: number;
}

/** A display object's layer drawn (drawBitmap): a Bitmap's, a drawing's snapshot, or none. */
export type Layer = "bitmap" | "drawing" | null;

// The blend modes draw composites with, as the numbers the pixel loops take,
// worked out once a draw.
const NORMAL = 0;
const MULTIPLY = 1;
const SCREEN = 2;
const LIGHTEN = 3;
const DARKEN = 4;
const DIFFERENCE = 5;
const ADD = 6;
const SUBTRACT = 7;
const INVERT = 8;
const OVERLAY = 9;
const HARDLIGHT = 10;
const ERASE = 11;
const ALPHA = 12;
const LAYER = 13;

/**
 * Each blend mode draw takes, by its name; any other draws nothing. Alpha
 * and erase need a layer: a display object drawn has one, and they then
 * scale destination alpha where it covers. Without a layer only
 * partial coverage and reduced alpha on opaque stores can change.
 */
const MODES = new Map([
  ["normal", NORMAL],
  ["layer", LAYER],
  ["multiply", MULTIPLY],
  ["screen", SCREEN],
  ["lighten", LIGHTEN],
  ["darken", DARKEN],
  ["difference", DIFFERENCE],
  ["add", ADD],
  ["subtract", SUBTRACT],
  ["invert", INVERT],
  ["overlay", OVERLAY],
  ["hardlight", HARDLIGHT],
  ["erase", ERASE],
  ["alpha", ALPHA],
]);

/** The number `blend` knows a mode by. */
export function modeOf(name: string): number | undefined {
  return MODES.get(name);
}

export type BitmapQuality = 1 | 2 | 4 | 8 | 16 | "best" | "8x8linear" | "16x16linear";

let spare: DrawGrid | null = null;

/**
 * A bitmap source through the matrix's inverse, its colour transform
 * and its blend mode. Flash rasterises the outline on a subpixel
 * grid and steps through the source in 16.16 fixed point. A Bitmap
 * supplies a layer for alpha and erase. Without one only the partially
 * covered edges can change.
 */
export function drawBitmap(
  store: BitmapStore,
  source: BitmapStore,
  m: Affine,
  ct: ColorTransformValues | null,
  mode: string,
  clip: PixelRect | null,
  smooth: boolean,
  rows = false,
  layer: Layer = null,
  bitmapVersion?: number,
  quality: BitmapQuality = 4,
  snapping?: string,
): void {
  const code = MODES.get(mode);

  if (code === undefined || source.disposed || store.disposed) {
    return;
  }

  const grid = spare ?? new DrawGrid();
  spare = null;
  try {
    const reduce = bitmapVersion !== undefined && (bitmapVersion >= 15 || layer === "bitmap");
    const bounds = grid.place(m, source, quality, smooth, snapping, reduce);
    if (!bounds) {
      return;
    }

    let area = store.clip(bounds);
    if (area && clip) {
      area = store.clip({
        x: Math.max(area.x, clip.x),
        y: Math.max(area.y, clip.y),
        width: Math.min(area.x + area.width, clip.x + clip.width) - Math.max(area.x, clip.x),
        height: Math.min(area.y + area.height, clip.y + clip.height) - Math.max(area.y, clip.y),
      });
    }

    if (!area) {
      return;
    }

    if ((code === ERASE || code === ALPHA) && layer === null) {
      drawUnlayered(grid, store, area);
      return;
    }

    const transform = ct
      ? prepareColorTransform(ct, !source.transparent, layer === "drawing")
      : null;
    const plain =
      code === NORMAL && (!transform || (transform.scale === 256 && transform.aMul === 256));
    grid.edges(source, snapping, plain);
    if (!source.transparent && code === NORMAL && (!transform || transform.straight)) {
      grid.clearEdge = false;
    }

    // A Bitmap moved between opaque stores copies all four bytes.
    // With BitmapData the two whole images must coincide. Rows are
    // read in drawing order, including for a move over the source.
    if (
      source.holdsAlpha &&
      !store.transparent &&
      plain &&
      grid.translation &&
      grid.factor === 1 &&
      (layer === "bitmap" ||
        (area.width === store.width &&
          area.height === store.height &&
          area.width === source.width &&
          area.height === source.height))
    ) {
      const { x, y, width, height } = area;
      const { tx, ty } = grid.matrix;
      transferRows(
        store.pixels,
        y * store.width + x,
        store.width,
        source.readable,
        (y - ty) * source.width + x - tx,
        source.width,
        width,
        height,
      );
      store.holdsAlpha = true;
      store.changed();
      return;
    }

    // A snapshot includes clear padding outside the shape. A second
    // erase must not restore the alpha left by the first one there.
    const keepClear = layer === "drawing" && (code === ALPHA || code === ERASE);
    if (drawPlaced(grid, store, source, area, plain ? null : transform, code, keepClear, rows)) {
      store.changed();
    }
  } finally {
    grid.job.source = EMPTY;
    grid.job.into = EMPTY;
    spare = grid;
  }
}

/** Draw the selected source level. If only a corner is visible,
 * produce that part of the mip without building a chain of full images. */
function drawPlaced(
  grid: DrawGrid,
  store: BitmapStore,
  source: BitmapStore,
  area: PixelRect,
  transform: PreparedColorTransform | null,
  code: number,
  keepClear: boolean,
  rows: boolean,
): boolean {
  const { width, height, matrix: m } = grid;
  while (source.width > width && source.cachedHalf) {
    source = source.cachedHalf;
  }

  let window: PixelRect | null = null;
  if (source.width > width) {
    // A small clip or destination can address just a few texels in a large, uncached mip.
    const count = area.width * area.height;
    if (count * 16 < width * height && source.prefersClippedMip(count)) {
      window = grid.window(area);
    }

    if (window) {
      source = source.clippedMip(source.width / width, window);
    } else {
      while (source.width > width) {
        source = source.halfSize();
      }
    }
  }

  const same = source === store;
  const moved = grid.moved && !same;
  if (moved && window) {
    m.tx += window.x;
    m.ty += window.y;
  }

  if (code === NORMAL && !same && (!(window || grid.linear) || moved)) {
    const result = drawnNatively(grid, store, source, moved, area, transform);
    if (result !== "refused") {
      return result === "written";
    }
  }

  if (moved) {
    return composite(grid, store, source, area, transform, code, keepClear);
  }

  // A Bitmap moved over itself can copy a whole opaque row. Its
  // BitmapData, drawn directly, sees each intervening write.
  const direct = code === NORMAL && !source.transparent && (!transform || transform.straight);
  let order: WriteOrder = "row";
  if (same) {
    if (!rows && grid.translation && code === NORMAL && !transform) {
      order = source.transparent ? "move" : "row";
    } else if (direct) {
      order = transform ? "tint" : "direct";
    } else {
      order = "buffer";
    }
  }

  const offset = window ? window.y * source.width + window.x : 0;
  return drawRows(grid, store, source, area, transform, code, keepClear, direct, order, offset);
}

function drawRows(
  grid: DrawGrid,
  store: BitmapStore,
  source: BitmapStore,
  area: PixelRect,
  transform: PreparedColorTransform | null,
  code: number,
  keepClear: boolean,
  direct: boolean,
  order: WriteOrder,
  offset: number,
): boolean {
  const { width, height, smooth, best, clearEdge } = grid;
  const { inverse, samples } = grid.job;
  const stepX = Math.max(Math.abs(inverse[0]), Math.abs(inverse[2]));
  const stepY = Math.max(Math.abs(inverse[1]), Math.abs(inverse[3]));
  const aligned = inverse[1] === 0;
  const { coverage } = grid;
  const buffers = grid.buffers(area.width);
  const { pixels: row, hits, us, vs } = buffers;
  let into = source === store ? store.pixels : null;
  // A blend or a translucent tint reads the stored alpha. A direct
  // draw uses alpha 255. In place it must still see earlier writes.
  const opaque = direct && source === store && source.holdsAlpha ? 0xff000000 : 0;
  const pixels = direct && source !== store ? source.drawable : source.readable;
  let wrote = false;
  for (let y = area.y; y < area.y + area.height; y++) {
    if (!buffers.map(grid, area, y, direct)) {
      continue;
    }

    const { first, end, firstWhole, wholeEnd, full, past } = buffers;
    const at = y * store.width + area.x;
    const pos = store.width * (store.height - 1 - y) + area.x;
    into ??= store.pixels;

    // An opaque draw visits both clamped ends from the
    // outside in before the interior. Only a self-draw can see it.
    const inward = source === store && direct && full < past;
    let right = inward ? wholeEnd : past;
    let pending = -1;
    let next: number;
    for (let cursor = first; cursor < end; cursor = next) {
      const back = cursor === full && right > past;
      const block = back ? --right : cursor;
      const x = area.x + block;
      const split = source === store && hits[block] !== 256 && coverage.split(x, samples);
      const stop = split || back ? block + 1 : buffers.next(grid, order, block, area.x, pos);
      next = back ? cursor : inward && stop === past ? wholeEnd : stop;

      // A split pixel stays pending until the next split is sampled.
      // Runs in between may already be visible to subsequent samples.
      let resolve = -1;
      if (pending >= 0) {
        if (split) {
          resolve = stop;
        } else if (coverage.coincident(x, samples)) {
          // A partial run has already fetched its first sample.
          resolve = hits[block] === 256 ? block : block + 1;
        }
      }

      for (let k = block; ; k++) {
        if (k === resolve) {
          blendRow(store, into, at, row, hits, pending + 1, code, keepClear, pending, grid, area.x);
          pending = -1;
        }

        if (k === stop) {
          break;
        }

        if (!hits[k]) {
          continue;
        }

        const inside = k >= full && k < past;
        const p = smooth
          ? smoothSample(
              pixels,
              width,
              height,
              us[k],
              vs[k],
              inside,
              buffers.paired(k),
              aligned,
              best,
              !direct,
              clearEdge && !inside ? 1 : stepX,
              clearEdge && !inside ? 1 : stepY,
              source.width,
              offset,
            )
          : clearEdge &&
              !inside &&
              (us[k] < 1 || vs[k] < 1 || us[k] >= width - 1 || vs[k] >= height - 1)
            ? 0
            : nearest(pixels, width, height, us[k], vs[k], source.width, offset);
        row[k] = transform
          ? transformed(
              p | opaque,
              transform,
              vectorPixel(k, full, past, direct ? full : firstWhole),
            )
          : p | opaque;
      }

      if (split) {
        pending = block;
      } else {
        blendRow(store, into, at, row, hits, stop, code, keepClear, block, grid, area.x);
      }
    }

    if (pending >= 0) {
      blendRow(store, into, at, row, hits, pending + 1, code, keepClear, pending, grid, area.x);
    }

    wrote = true;
  }

  return wrote;
}

function blendLinear(
  store: BitmapStore,
  into: Uint32Array,
  at: number,
  row: Uint32Array,
  hits: Uint16Array,
  start: number,
  stop: number,
  code: number,
  x: number,
  grid: DrawGrid,
): void {
  const {
    coverage,
    job: { samples },
  } = grid;
  for (let k = start; k < stop; k++) {
    const index = at + k;
    const hit = hits[k];
    let p = row[k];
    if (!hit) {
      continue;
    }
    let mix = code;
    if (hit !== 256 && code !== NORMAL) {
      p = blend(code, p, store.transparent ? into[index] : into[index] | 0xff000000);
      if (p === 0 && store.holdsAlpha && coverage.split(x + k, samples)) {
        continue;
      }

      mix = NORMAL;
    }
    if (hit !== 256 && p >>> 24) {
      const a = p >>> 24;
      const out = (a * hit) >>> 8;
      const splitX = out === 0 && coverage.split(x + k, samples);
      const scale = splitX ? samples * samples : samples;
      const r = linearChannel((p >>> 16) & 255, a, hit, out, scale);
      const g = linearChannel((p >>> 8) & 255, a, hit, out, scale);
      const b = linearChannel(p & 255, a, hit, out, scale);
      const src = ((out << 24) | (r << 16) | (g << 8) | b) >>> 0;
      if (out === 0 && mix === NORMAL) {
        // With no resolved alpha, Flash adds the linear sums.
        // A scanline cut horizontally wraps each byte.
        const dst = code !== NORMAL && !store.transparent ? into[index] | 0xff000000 : into[index];
        into[index] = splitX
          ? (((dst & RB) + (src & RB)) & RB) | (((dst & AG) + (src & AG)) & AG)
          : blend(ADD, src, dst);
      } else {
        put(store, into, index, mix, src);
      }
    } else {
      put(store, into, index, mix, hit === 256 ? p : scaleBy(p, hit));
    }
  }
}

/** How far a source point may lie for the draw kernel, whose numbers are then exact as drawBitmap's. */
const REACH = 2 ** 30;

/**
 * A draw in the normal blend mode of another store, by the draw kernel
 * (draw.zig), whose pixels are those of the paths below, to the bit, the
 * matrix's inverse already in `job.inverse`. Refuses numbers it cannot take
 * as they are, or a draw in a realm with no kernel.
 */
function drawnNatively(
  grid: DrawGrid,
  store: BitmapStore,
  source: BitmapStore,
  moved: boolean,
  area: PixelRect,
  ct: PreparedColorTransform | null,
): DrawResult {
  const { matrix: m, job, smooth, best, clearEdge } = grid;
  // A store the GPU drew last is read back only by a draw that puts a pixel, as below.
  if (store.newerOnGpu) {
    return "refused";
  }

  // The source rows the draw reads: the area's, moved; else those its corners reach, and one
  // more either way and the smoothing footprint. A point far out, or not finite, is drawn below.
  const inverse = job.inverse;
  let top: number;
  let bottom: number;
  if (moved) {
    if (Math.abs(m.tx) >= 2 ** 31 || Math.abs(m.ty) >= 2 ** 31) {
      return "refused";
    }

    top = area.y - m.ty;
    bottom = top + area.height;
  } else {
    const x0 = area.x;
    const x1 = area.x + area.width;
    const y0 = area.y;
    const y1 = area.y + area.height;
    const ia = inverse[0];
    const ib = inverse[1];
    const ic = inverse[2];
    const id = inverse[3];
    const itx = inverse[4];
    const ity = inverse[5];
    const ya = ib * x0 + id * y0 + ity;
    const yb = ib * x1 + id * y0 + ity;
    const yc = ib * x0 + id * y1 + ity;
    const yd = ib * x1 + id * y1 + ity;
    const xa = ia * x0 + ic * y0 + itx;
    const xb = ia * x1 + ic * y0 + itx;
    const xc = ia * x0 + ic * y1 + itx;
    const xd = ia * x1 + ic * y1 + itx;
    const low = Math.min(ya, yb, yc, yd);
    const high = Math.max(ya, yb, yc, yd);
    const far = Math.max(Math.abs(xa), Math.abs(xb), Math.abs(xc), Math.abs(xd));
    if (!(Math.abs(low) < REACH && Math.abs(high) < REACH && far < REACH)) {
      return "refused";
    }

    top = Math.max(0, Math.min(source.height - 1, Math.floor(low) - 1));
    const step = smooth ? Math.max(Math.abs(ib), Math.abs(id)) : 0;
    bottom = Math.max(top + 1, Math.min(source.height, Math.ceil(high + step) + 1));
  }

  if (ct) {
    const t = job.transform;
    t[0] = ct.rMul;
    t[1] = ct.gMul;
    t[2] = ct.bMul;
    t[3] = ct.aMul;
    t[4] = ct.rAdd;
    t[5] = ct.gAdd;
    t[6] = ct.bAdd;
    t[7] = ct.aAdd;
    if (!t.every(Number.isFinite)) {
      return "refused";
    }
  }

  // Copying wide source rows for a small clip can cost more than the draw.
  // Whole-pixel moves do less work per destination pixel, so their limit is lower.
  const sourcePixels = source.width * (bottom - top);
  const copiedPerPixel = moved ? 32 : 128;
  if (sourcePixels > Math.max(1024, area.width * area.height * copiedPerPixel)) {
    return "refused";
  }

  const kernel = drawKernel();
  if (!kernel) {
    return "refused";
  }

  job.source = ct && !ct.straight ? source.readable : source.drawable;
  job.sourceWidth = source.width;
  job.sourceHeight = source.height;
  job.sourceTop = top;
  job.sourceRows = bottom - top;
  job.into = store.readable;
  job.intoWidth = store.width;
  job.x = area.x;
  job.y = area.y;
  job.width = area.width;
  job.height = area.height;
  job.moved = moved;
  job.tx = moved ? m.tx : 0;
  job.ty = moved ? m.ty : 0;
  job.flags =
    (best ? DRAW_BEST : 0) |
    (clearEdge ? DRAW_CLEAR_BORDER : 0) |
    (source.transparent ? 0 : DRAW_SOURCE_OPAQUE) |
    (smooth ? DRAW_SMOOTH : 0) |
    (ct ? DRAW_TRANSFORM : 0) |
    (store.transparent || store.holdsAlpha ? 0 : DRAW_OPAQUE) |
    (ct ? (ct.snapshot ? DRAW_SKIP_ZERO_ALPHA : DRAW_BITMAP_TRANSFORM) : 0);
  const result = kernel.draw(job);
  if (result === "written") {
    kernel.writeBack(job, store.pixels);
  }

  return result;
}

const EMPTY = new Uint32Array(0);

function vectorPixel(k: number, first: number, end: number, grid: number): boolean {
  if (k < first || k >= end) {
    return false;
  }

  const block = grid + ((k - grid) & ~255);
  const start = Math.max(block, first);
  const n = Math.min(end, block + 256) - start;

  return n >= 16 && k - start < (n & ~3);
}

/**
 * The row's covered pixels composited into the store's pixels from `at` by
 * the blend mode; with `keepClear`, a clear one leaves the destination be.
 */
function blendRow(
  store: BitmapStore,
  into: Uint32Array,
  at: number,
  row: Uint32Array,
  hits: Uint16Array,
  n: number,
  mode: number,
  keepClear: boolean,
  start = 0,
  grid?: DrawGrid,
  x = 0,
): void {
  if (grid?.linear) {
    blendLinear(store, into, at, row, hits, start, n, mode, x, grid);
    return;
  }

  if (mode === NORMAL) {
    const opaque = store.transparent || store.holdsAlpha ? 0 : 0xff000000;
    for (let k = start; k < n; k++) {
      if (hits[k] === 0) {
        continue;
      }

      const p = hits[k] === 256 ? row[k] : scaleBy(row[k], hits[k]);
      const sa = p >>> 24;
      into[at + k] = sa === 255 ? p : (over(p, into[at + k]) | opaque) >>> 0;
    }

    return;
  }

  for (let k = start; k < n; k++) {
    if (hits[k] !== 0 && !(keepClear && row[k] >>> 24 === 0)) {
      const p = row[k];
      // At a partially covered pixel Flash first blends with the
      // destination, then composites the covered part over it.
      if (hits[k] < 256) {
        const dst = into[at + k];
        const mixed = blend(mode, p, store.transparent ? dst : dst | 0xff000000);
        // Resolving whole scanlines restores the destination's
        // opaque alpha even for a clear result. The horizontal
        // edge path instead skips that pixel.
        if (
          mixed !== 0 ||
          (store.holdsAlpha && grid && !grid.coverage.split(x + k, grid.job.samples))
        ) {
          put(store, into, at + k, NORMAL, scaleBy(mixed, hits[k]));
        }
      } else {
        put(store, into, at + k, mode, p);
      }
    }
  }
}

/** `source` at (tx, ty) composited into `area` of the store, a pixel each; whether it put one. */
function composite(
  grid: DrawGrid,
  store: BitmapStore,
  source: BitmapStore,
  area: PixelRect,
  ct: PreparedColorTransform | null,
  mode: number,
  keepClear: boolean,
): boolean {
  const { tx, ty } = grid.matrix;
  const from = mode === NORMAL && (!ct || ct.straight) ? source.drawable : source.readable;
  const opaque = store.transparent || store.holdsAlpha ? 0 : 0xff000000;
  // The store's pixels, taken as drawBitmap takes them: at the first pixel put.
  let into: Uint32Array | null = null;
  if (!ct && mode === NORMAL) {
    for (let y = area.y; y < area.y + area.height; y++) {
      let i = y * store.width + area.x;
      let j = (y - ty) * source.width + (area.x - tx);
      for (let x = 0; x < area.width; x++, i++, j++) {
        // Source over, inline: what blend("normal") computes.
        const p = from[j];
        const sa = p >>> 24;
        if (sa === 0) {
          continue;
        }

        into ??= store.pixels;
        into[i] = sa === 255 ? p : (over(p, into[i]) | opaque) >>> 0;
      }
    }

    return into !== null;
  }

  // A row at a time through the passes drawBitmap's rows take, every pixel covered.
  const n = area.width;
  const { pixels: row, hits } = grid.buffers(n);
  hits.fill(256, 0, n);
  into = store.pixels;

  for (let y = area.y; y < area.y + area.height; y++) {
    const j = (y - ty) * source.width + (area.x - tx);
    // A view and a copy: a loop copying it was slower, for all a view allocates.
    row.set(from.subarray(j, j + n));
    if (ct) {
      for (let k = 0; k < n; k++) {
        row[k] = transformed(row[k], ct, vectorPixel(k, 0, n, 0));
      }
    }

    blendRow(store, into, y * store.width + area.x, row, hits, n, mode, keepClear);
  }

  return true;
}

/**
 * Resolve a blend on a pixel. An opaque bitmap holds the alpha left
 * by erase or alpha and reads it back through getPixel32.
 */
function put(store: BitmapStore, into: Uint32Array, i: number, mode: number, p: number): void {
  // With a blend mode an opaque target supplies alpha 255 to the
  // next blend, even after an earlier mask lowered its stored alpha.
  const out = blend(mode, p, store.transparent ? into[i] : into[i] | 0xff000000);
  if (store.transparent) {
    into[i] = out;
  } else if (mode === ERASE || mode === ALPHA) {
    into[i] = out;
    store.holdsAlpha ||= out >>> 24 !== 255;
  } else {
    into[i] = (out | 0xff000000) >>> 0;
  }
}

// Without a layer, alpha and erase leave the covered colour as it
// was, at full alpha on opaque stores. Resolving a partial pixel
// still composites it over the store.
function drawUnlayered(grid: DrawGrid, store: BitmapStore, area: PixelRect): void {
  const { coverage, job } = grid;
  const samples = job.samples;
  const opaque = !store.transparent && store.holdsAlpha;
  if (!opaque && (samples === 1 || grid.translation)) {
    return;
  }

  let into: Uint32Array | null = null;
  for (let y = area.y; y < area.y + area.height; y++) {
    coverage.scan(job.corners, y, samples);
    for (let x = area.x; x < area.x + area.width; x++) {
      const past = coverage.pastFull(x);
      if (!opaque && past > x) {
        x = past - 1;
        continue;
      }

      const n = coverage.hits(x, samples);
      if (n > 0 && (opaque || n < 256)) {
        into ??= store.pixels;
        const i = y * store.width + x;
        const p = opaque ? into[i] | 0xff000000 : into[i];
        put(store, into, i, NORMAL, scaleBy(p, n));
      }
    }
  }

  if (into) {
    store.changed();
  }
}

function nearest(
  from: Uint32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  stride = width,
  offset = 0,
): number {
  const px = Math.min(width - 1, Math.max(0, Math.floor(x)));
  const py = Math.min(height - 1, Math.max(0, Math.floor(y)));
  return from[py * stride + px - offset];
}

/** The first texel gets the complement of the starting fraction.
 * This takes precedence over the last texel's weight if they coincide. */
function weight(i: number, start: number, end: number): number {
  const pos = i * 256;
  return start >= pos ? 255 - (start - pos) : Math.min(256, end - pos);
}

/** Reductions at the edges drop contributions outside the image. At
 * best quality interior pixels reduce too and repeat the edge texel. */
function smoothSample(
  pixels: Uint32Array,
  width: number,
  height: number,
  sx: number,
  sy: number,
  inside: boolean,
  fast: boolean,
  aligned: boolean,
  best: boolean,
  transparent: boolean,
  stepX: number,
  stepY: number,
  stride: number,
  offset: number,
): number {
  const x = sx - 0.5;
  const y = sy - 0.5;
  if ((inside && !best) || (stepX <= 1 && stepY <= 1)) {
    return bilinear(pixels, width, height, x, y, stride, offset, fast, aligned);
  }

  const left = Math.floor(x * 256);
  const top = Math.floor(y * 256);
  const right = Math.floor((x + stepX) * 256);
  const bottom = Math.floor((y + stepY) * 256);
  const endX = inside ? right : Math.min(width * 256, right);
  const endY = inside ? bottom : Math.min(height * 256, bottom);
  const first = Math.max(0, Math.floor(x));
  const firstRow = Math.max(0, Math.floor(y));
  const stop = Math.ceil(endX / 256);
  const lastRow = Math.ceil(endY / 256);
  if (
    first >= stop ||
    firstRow >= lastRow ||
    (stop - first === 1 && !weight(first, left, right)) ||
    (lastRow - firstRow === 1 && !weight(firstRow, top, bottom))
  ) {
    return nearest(pixels, width, height, x, y, stride, offset);
  }

  // Each inner texel contributes at least one unit when the other
  // axis has any weight. Larger ranges also exceed exact JS steps.
  if (stop - first > 0x1000002 || lastRow - firstRow > 0x1000002) {
    return transparent ? 0 : 0xff000000;
  }

  let a = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  // Count whole repetitions of the edge texel at once. A nearly
  // singular matrix can extend a footprint far beyond the source.
  for (let row = firstRow; row < lastRow; ) {
    const dy = weight(row, top, bottom);
    const start = Math.min(row, height - 1) * stride - offset;
    const rows = row === height ? Math.max(1, lastRow - 1 - row) : 1;
    row += rows;
    if (!dy) {
      continue;
    }

    for (let col = first; col < stop; ) {
      const columns = col === width ? Math.max(1, stop - 1 - col) : 1;
      const w = ((dy * weight(col, left, right)) >>> 8) * columns * rows;
      total += w;
      if (total > 0x1000000) {
        return transparent ? 0 : 0xff000000;
      }
      const pixel = pixels[start + Math.min(col, width - 1)];
      col += columns;
      a += (pixel >>> 24) * w;
      r += ((pixel >>> 16) & 255) * w;
      g += ((pixel >>> 8) & 255) * w;
      b += (pixel & 255) * w;
    }
  }

  if (!total) {
    return nearest(pixels, width, height, x, y, stride, offset);
  }
  const factor = Math.floor(0x1000000 / total);
  return (
    (((transparent ? (a * factor) >>> 24 : 255) << 24) |
      (((r * factor) >>> 24) << 16) |
      (((g * factor) >>> 24) << 8) |
      ((b * factor) >>> 24)) >>>
    0
  );
}

/** Interpolation drops the low byte between passes. Two pairs of
 * channels fit without a carry, even when a weight is exactly 256. */
const RB = 0x00ff00ff;
const AG = 0xff00ff00;

function lerp(p: number, q: number, t: number): number {
  const rb = (p & RB) * (256 - t) + (q & RB) * t;
  const ag = ((p >>> 8) & RB) * (256 - t) + ((q >>> 8) & RB) * t;
  return ((rb >>> 8) & RB) | (ag & AG);
}

/** adl mixes four at a time with a pair of one-dimensional filters.
 * At an edge and for a tail it assigns the remaining weight to p11. */
function bilinear(
  from: Uint32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  stride: number,
  offset: number,
  fast: boolean,
  aligned: boolean,
): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = Math.floor((x - x0) * 256);
  const fy = Math.floor((y - y0) * 256);
  const left = Math.min(width - 1, Math.max(0, x0));
  const right = Math.min(width - 1, Math.max(0, x0 + 1));
  const top = Math.min(height - 1, Math.max(0, y0)) * stride - offset;
  const bottom = Math.min(height - 1, Math.max(0, y0 + 1)) * stride - offset;
  const p = from[top + left];
  const q = from[top + right];
  const r = from[bottom + left];
  const s = from[bottom + right];
  if (fast) {
    return aligned
      ? lerp(lerp(p, r, fy), lerp(q, s, fy), fx) >>> 0
      : lerp(lerp(p, q, fx), lerp(r, s, fx), fy) >>> 0;
  }

  const a = ((256 - fx) * (256 - fy)) >> 8;
  const b = (fx * (256 - fy)) >> 8;
  const c = ((256 - fx) * fy) >> 8;
  const d = 256 - a - b - c;
  const rb = a * (p & RB) + b * (q & RB) + c * (r & RB) + d * (s & RB);
  const ag =
    a * ((p >>> 8) & RB) + b * ((q >>> 8) & RB) + c * ((r >>> 8) & RB) + d * ((s >>> 8) & RB);
  return (((rb >>> 8) & RB) | (ag & AG)) >>> 0;
}

/** At partial coverage only, the linear qualities take a Bitmap's
 * channels to premultiplied linear bytes before resolving the pixel. */
function linearChannel(
  c: number,
  a: number,
  hits: number,
  result: number,
  samples: number,
): number {
  const input = c / a;
  const light = input <= 0.04045 ? input / 12.92 : ((input + 0.055) / 1.055) ** 2.4;
  const weighted = (Math.round(a * light) * hits) / 256;
  if (result === 0) {
    return Math.floor(weighted * samples);
  }

  const v = Math.min(1, weighted / result);
  const srgb = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(srgb * result);
}

/** A premultiplied pixel with all four channels scaled by a coverage. */
function scaleBy(p: number, hits: number): number {
  const rb = (p & RB) * hits;
  const ag = ((p >>> 8) & RB) * hits;
  return (((rb >>> 8) & RB) | (ag & AG)) >>> 0;
}

/**
 * The destination alone, as erase and alpha leave it: each channel scaled
 * by k / 255, what the source's alpha leaves or is, floored, as adl's are.
 */
function scaleFloored(d: number, k: number): number {
  const a = Math.floor(((d >>> 24) * k) / 255);
  const r = Math.floor((((d >>> 16) & 0xff) * k) / 255);
  const g = Math.floor((((d >>> 8) & 0xff) * k) / 255);
  const b = Math.floor(((d & 0xff) * k) / 255);
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

/**
 * Premultiplied s over d by a blend mode, the W3C's compositing with each
 * mode's mix. Every helper takes its operands as arguments, so a pixel
 * allocates nothing: a closure over them would take a context each call.
 */
export function blend(mode: number, s: number, d: number): number {
  if (mode === NORMAL || mode === LAYER) {
    return over(s, d);
  }

  const sa = s >>> 24;
  if (mode === ERASE || mode === ALPHA) {
    return scaleFloored(d, mode === ERASE ? 255 - sa : sa);
  }

  const da = d >>> 24;
  const a =
    mode === ADD || mode === SUBTRACT
      ? Math.min(255, sa + da)
      : Math.floor((sa * 255 + da * (255 - sa)) / 255);
  return (
    ((a << 24) |
      (blendChannel(mode, (s >>> 16) & 0xff, (d >>> 16) & 0xff, sa, da) << 16) |
      (blendChannel(mode, (s >>> 8) & 0xff, (d >>> 8) & 0xff, sa, da) << 8) |
      blendChannel(mode, s & 0xff, d & 0xff, sa, da)) >>>
    0
  );
}

/**
 * Keep every product in 255ths. Flash floors once, after adding the
 * non-overlapping colours. The high half of overlay and hardlight takes
 * the lower byte at an exact multiple too, even over opaque white.
 */
function blendChannel(mode: number, cs: number, cd: number, sa: number, da: number): number {
  let b: number;
  switch (mode) {
    case MULTIPLY:
      b = cs * cd;
      break;
    case SCREEN:
      return Math.floor(((cs + cd) * 255 - cs * cd) / 255);
    case LIGHTEN:
      b = Math.max(cs * da, cd * sa);
      break;
    case DARKEN:
      b = Math.min(cs * da, cd * sa);
      break;
    case DIFFERENCE:
      b = Math.abs(cs * da - cd * sa);
      break;
    case ADD:
      return Math.min(255, cs + cd);
    case SUBTRACT:
      return Math.max(0, cd - cs);
    case INVERT:
      return Math.floor(((255 - cd) * sa + cd * (255 - sa)) / 255);
    default: {
      const low = mode === OVERLAY ? 2 * cd <= da : 2 * cs <= sa;
      b = low ? 2 * cs * cd : sa * da - 2 * (da - cd) * (sa - cs) - 1;
      break;
    }
  }

  return Math.max(0, Math.min(255, Math.floor((b + cs * (255 - da) + cd * (255 - sa)) / 255)));
}
