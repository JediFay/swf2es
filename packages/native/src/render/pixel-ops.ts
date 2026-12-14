// BitmapData's pixel operations in the render module (pixels.zig), over a
// store's pixels a band of rows at a time, so that the scratch stays near
// BAND_BYTES whatever the bitmap's size. Each band is copied in, worked on
// and copied back before the next, which reads what the bands before it
// wrote, as the one loop over the rows did: where the source is the
// destination and a band's rows of the two overlap, they are copied in as
// one block, so that a pixel reads what the pixels before it wrote.
// A band that traps is copied back never, and `Progress` lets the call made
// again in a new instance (BitmapKernel) take up at that band.

/** What pixels.zig's wrapper (bitmap.zig) exports for these. */
export interface PixelExports {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  channelPixels(params: number): number;
  mergePixels(params: number): number;
  thresholdPixels(params: number): number;
  histogramPixels(address: number, count: number, transparent: number): number;
  overPixels(params: number, mask: number, replace: number): number;
  palettePixels(params: number): number;
  matrixPixels(params: number): number;
  transformPixels(params: number, opaque: number): number;
  noisePixels(params: number): number;
  perlinPixels(params: number): number;
  wordsPixels(params: number): number;
}

/** The rows of a band's work: about this much of the pixels it copies in. */
const BAND_BYTES = 1 << 20;
/** The params' room at the input's start, before tables and blocks. */
const HEAD = 256;
/** paletteMap's four tables of 256 entries, after the params. */
const TABLES = 4096;

/** A rect of a store's pixels. */
export interface PixelRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How far a call got: the next band to do, and noise's generator. */
export interface Progress {
  row: number;
  state: number;
}

/** Rows written and, for threshold, hits in those rows alone. */
export interface CopyProgress {
  row: number;
  matches: number;
}

/** Which copy, and what it writes into the params after pixels.zig's Rows. */
export type CopyOp =
  | {
      op: "threshold";
      comparison: number;
      mask: number;
      target: number;
      fill: number;
      copySource: boolean;
    }
  | { op: "channel"; sourceOpaque?: boolean; from: number; to: number }
  | { op: "merge"; sourceOpaque?: boolean; muls: readonly [number, number, number, number] }
  | {
      op: "over";
      mask?: { pixels: Uint32Array; width: number; x: number; y: number; replace: boolean };
    }
  | {
      op: "palette";
      sourceOpaque?: boolean;
      tables: readonly [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
    }
  | {
      op: "bitmapMatrix";
      sourceTransparent: boolean;
      matrix: readonly number[];
      empty: number;
    }
  | {
      op: "matrix";
      matrix: readonly number[];
      near: PixelRegion | null;
      empty: number;
    };

// Enough for a pair of tile sheets and the scratch they share. Keep
// each table under its buffer's weak key so neither outlives that buffer.
const SHEET_ROWS = 4096;
const SCRATCH_ROWS = 256;
const ROW_BUDGET = 2 * SHEET_ROWS + SCRATCH_ROWS;

interface Sheet {
  start: number;
  width: number;
  slots: number;
  seen: number;
  views: Uint32Array[] | null;
}

let sheets = new WeakMap<ArrayBufferLike, Sheet>();
let room = ROW_BUDGET;

/**
 * Repeated crops of a tile sheet or consecutive rows from the same
 * scratch address. Key by the byte address in that particular buffer.
 * Wasm growth can replace the buffer. Writing new pixels at the same
 * address, including in recycled scratch, changes what these views see.
 */
function rowViews(
  from: Uint32Array,
  src: number,
  stride: number,
  width: number,
  rows: number,
): Uint32Array[] | null {
  const packed = stride === width;
  const slots = packed ? rows : from.length / width;
  if (
    rows < 8 ||
    width < 24 ||
    slots > (packed ? SCRATCH_ROWS : SHEET_ROWS) ||
    (!packed && (!Number.isInteger(slots) || src % width !== 0 || stride % width !== 0))
  ) {
    return null;
  }

  const buffer = from.buffer;
  const start = from.byteOffset + (packed ? 4 * src : 0);

  const known = sheets.get(buffer);
  if (!known || known.start !== start || known.width !== width || known.slots !== slots) {
    sheets.set(buffer, { start, width, slots, seen: rows, views: null });
    return null;
  }

  if (known.views !== null) {
    return known.views;
  }

  // Wait for this much reuse before reserving a table. Sheets passed
  // through only once and crops of changing widths need none.
  known.seen += rows;
  if (known.seen < Math.max(24, 2 * slots)) {
    return null;
  }

  if (room < slots) {
    sheets = new WeakMap();
    sheets.set(buffer, known);
    room = ROW_BUDGET;
  }

  room -= slots;
  known.views = new Array<Uint32Array>(slots);
  return known.views;
}

/**
 * Copy a band between pixel buffers, including the module's scratch.
 * Full rows form one span and need at most one temporary view. Cropped
 * rows skip each side's padding. Overlapping views keep row order.
 */
export function transferRows(
  into: Uint32Array,
  dst: number,
  dstStride: number,
  from: Uint32Array,
  src: number,
  srcStride: number,
  width: number,
  rows: number,
): void {
  if (width === dstStride && width === srcStride && rows > 0 && into.buffer !== from.buffer) {
    const length = width * rows;
    if (src >= 0 && dst >= 0 && src + length <= from.length && dst + length <= into.length) {
      into.set(src === 0 && length === from.length ? from : from.subarray(src, src + length), dst);
      return;
    }
  }

  // A fixed typed view of each source row costs less than asking
  // subarray to clip both ends. Retain its clipping for partial inputs.
  if (
    src >= 0 &&
    Number.isInteger(src) &&
    srcStride >= width &&
    Number.isInteger(srcStride) &&
    width > 0 &&
    Number.isInteger(width) &&
    Number.isInteger(rows) &&
    src + (rows - 1) * srcStride + width <= from.length
  ) {
    if (
      width < 24 &&
      into.buffer !== from.buffer &&
      dst >= 0 &&
      Number.isInteger(dst) &&
      dstStride >= width &&
      Number.isInteger(dstStride) &&
      dst + (rows - 1) * dstStride + width <= into.length
    ) {
      // A short row moves more cheaply without making a view.
      for (let r = 0; r < rows; r++) {
        const to = dst + r * dstStride;
        const start = src + r * srcStride;
        for (let i = 0; i < width; i++) {
          into[to + i] = from[start + i];
        }
      }

      return;
    }

    const buffer = from.buffer;
    const offset = from.byteOffset + 4 * src;
    const cache = rowViews(from, src, srcStride, width, rows);
    if (cache) {
      let i = srcStride === width ? 0 : src / width;
      const step = srcStride / width;
      for (let row = 0; row < rows; row++, i += step) {
        cache[i] ??= new Uint32Array(buffer, offset + 4 * row * srcStride, width);
        into.set(cache[i], dst + row * dstStride);
      }

      return;
    }

    for (let row = 0; row < rows; row++) {
      into.set(new Uint32Array(buffer, offset + 4 * row * srcStride, width), dst + row * dstStride);
    }
    return;
  }

  for (let row = 0; row < rows; row++) {
    const at = src + row * srcStride;
    into.set(from.subarray(at, at + width), dst + row * dstStride);
  }
}

/** Keep the counts in the arena until the last band succeeds. A retry or
 * a scan in JS after a trap must count every pixel exactly once. */
export function histogramRows(
  wasm: PixelExports,
  pixels: Uint32Array,
  stride: number,
  region: PixelRegion,
  transparent: boolean,
  bins: Uint32Array,
): boolean {
  const { x, y, width, height } = region;
  const rows = Math.min(height, Math.floor(BAND_BYTES / (4 * width)));
  if (!rows) {
    return false;
  }

  const at = wasm.resetArena(4 * (1024 + rows * width));
  if (!at) {
    return false;
  }

  const memory = new Uint32Array(wasm.memory.buffer, at, 1024 + rows * width);
  const counts = memory.subarray(0, 1024);
  counts.fill(0);
  for (let r = 0; r < height; r += rows) {
    const n = Math.min(rows, height - r);
    transferRows(memory, 1024, width, pixels, (y + r) * stride + x, stride, width, n);
    if (!wasm.histogramPixels(at, n * width, Number(transparent))) {
      return false;
    }
  }

  bins.set(counts);
  return true;
}

/**
 * `region` of `into` (`intoWidth` wide) made by the copy `op` of the rows of
 * `from` (`fromWidth` wide) starting at (sx, sy), band by band; false where
 * the module refused a band.
 */
export function copyRows(
  wasm: PixelExports,
  into: Uint32Array,
  intoWidth: number,
  from: Uint32Array,
  fromWidth: number,
  region: PixelRegion,
  sx: number,
  sy: number,
  transparent: boolean,
  op: CopyOp,
  progress: CopyProgress,
): boolean {
  const { x: dx, y: dy, width: w, height: h } = region;
  const same = into === from;
  if (op.op === "threshold" && into.buffer === from.buffer) {
    return false;
  }

  const sourceOpaque = "sourceOpaque" in op && !!op.sourceOpaque;
  const mask = op.op === "over" ? op.mask : undefined;
  if (
    mask &&
    (into.buffer === from.buffer ||
      into.buffer === mask.pixels.buffer ||
      !Number.isInteger(mask.x) ||
      !Number.isInteger(mask.y) ||
      !Number.isInteger(mask.width) ||
      mask.x < 0 ||
      mask.y < 0 ||
      mask.x + w > mask.width ||
      (mask.y + h) * mask.width > mask.pixels.length)
  ) {
    return false;
  }

  // A band's blocks: where the source is the destination, both in one block as wide as their union.
  const wide = same ? w + Math.abs(sx - dx) : w;
  const band = Math.max(1, Math.floor(BAND_BYTES / (wide * (mask ? 12 : 8))));
  for (; progress.row < h; progress.row += band) {
    const r0 = progress.row;
    const rows = Math.min(band, h - r0);
    const dy0 = dy + r0;
    const sy0 = sy + r0;
    const joined = same && dy0 < sy0 + rows && sy0 < dy0 + rows;
    const ux = joined ? Math.min(dx, sx) : 0;
    const uy = joined ? Math.min(dy0, sy0) : 0;
    const uw = joined ? Math.max(dx, sx) + w - ux : w;
    const uh = joined ? Math.max(dy0, sy0) + rows - uy : rows;
    const blocks = joined ? uw * uh : (mask ? 3 : 2) * rows * w;
    const at = wasm.resetArena(HEAD + TABLES + blocks * 4);
    if (!at) {
      return false;
    }

    const memory = new Uint32Array(wasm.memory.buffer);
    const base = (at + HEAD + TABLES) >> 2;
    let dst: number;
    let src: number;
    let stride: number;
    if (joined) {
      transferRows(memory, base, uw, into, uy * intoWidth + ux, intoWidth, uw, uh);

      dst = base + (dy0 - uy) * uw + (dx - ux);
      src = base + (sy0 - uy) * uw + (sx - ux);
      stride = uw;
    } else {
      dst = base;
      src = base + rows * w;
      stride = w;
      // paletteMap's and a colour matrix's pixels are the source's alone: the destination's are not read.
      const reads =
        op.op === "channel" ||
        op.op === "merge" ||
        (op.op === "over" && !mask?.replace) ||
        (op.op === "threshold" && !op.copySource);
      if (reads) {
        transferRows(memory, dst, w, into, dy0 * intoWidth + dx, intoWidth, w, rows);
      }

      transferRows(memory, src, w, from, sy0 * fromWidth + sx, fromWidth, w, rows);
    }

    const params = new DataView(wasm.memory.buffer, at, HEAD);
    const words = [
      w,
      rows,
      dst * 4,
      stride,
      src * 4,
      stride,
      Number(transparent),
      Number(sourceOpaque),
    ];
    for (let k = 0; k < 8; k++) {
      params.setUint32(k * 4, words[k], true);
    }

    let ok = 0;
    switch (op.op) {
      case "threshold":
        params.setUint32(32, op.comparison, true);
        params.setUint32(36, op.mask, true);
        params.setUint32(40, op.target, true);
        params.setUint32(44, op.fill, true);
        params.setUint32(48, Number(op.copySource), true);
        ok = wasm.thresholdPixels(at);
        break;
      case "channel":
        params.setInt32(32, op.from, true);
        params.setUint32(36, op.to, true);
        ok = wasm.channelPixels(at);
        break;
      case "merge":
        for (let k = 0; k < 4; k++) {
          params.setUint32(32 + k * 4, op.muls[k] >>> 0, true);
        }

        ok = wasm.mergePixels(at);
        break;
      case "over": {
        const offset = src + rows * w;
        if (mask) {
          const start = (mask.y + r0) * mask.width + mask.x;
          transferRows(memory, offset, w, mask.pixels, start, mask.width, w, rows);
        }

        ok = wasm.overPixels(at, mask ? offset * 4 : 0, mask?.replace ? 1 : 0);
        break;
      }
      case "palette": {
        params.setUint32(32, at + HEAD, true);
        params.setUint32(36, 0, true);
        const tables = new Uint32Array(wasm.memory.buffer, at + HEAD, 1024);
        for (let k = 0; k < 4; k++) {
          tables.set(op.tables[k], k * 256);
        }

        ok = wasm.palettePixels(at);
        break;
      }
      case "bitmapMatrix":
      case "matrix": {
        // Only a display layer takes the clear colour outside its content.
        const layer = op.op === "matrix";
        if (layer) {
          const near = op.near;
          params.setInt32(32, sx, true);
          params.setInt32(36, sy0, true);
          params.setInt32(40, near?.x ?? 0, true);
          params.setInt32(44, near?.y ?? 0, true);
          params.setUint32(48, near?.width ?? 0, true);
          params.setUint32(52, near?.height ?? 0, true);
        }

        params.setUint32(56, op.empty >>> 0, true);
        params.setUint32(60, layer ? 0 : op.sourceTransparent ? 2 : 1, true);
        for (let k = 0; k < 20; k++) {
          const v = op.matrix[k];
          params.setFloat64(64 + k * 8, layer ? v : Math.fround(v || 0), true);
        }

        ok = wasm.matrixPixels(at);
        break;
      }
    }

    if (!ok) {
      return false;
    }

    // Read again: the call may have grown the memory.
    const out = new Uint32Array(wasm.memory.buffer);
    transferRows(into, dy0 * intoWidth + dx, intoWidth, out, dst, stride, w, rows);
    if (op.op === "threshold") {
      progress.matches += ok - 1;
    }
  }

  return true;
}

/**
 * colorTransform over `region` of `pixels` (`width` wide), in place, band by
 * band: each channel's multiplier in 256ths and offset, red, green, blue,
 * alpha; false where the module refused a band.
 */
export function transformRows(
  wasm: PixelExports,
  pixels: Uint32Array,
  width: number,
  region: PixelRegion,
  muls: readonly number[],
  adds: readonly number[],
  opaque: boolean,
  progress: Progress,
): boolean {
  const { x, y, width: w, height: h } = region;
  const band = Math.max(1, Math.floor(BAND_BYTES / (w * 4)));
  for (; progress.row < h; progress.row += band) {
    const rows = Math.min(band, h - progress.row);
    const at = wasm.resetArena(HEAD + rows * w * 4);
    if (!at) {
      return false;
    }

    const block = (at + HEAD) >> 2;
    const memory = new Uint32Array(wasm.memory.buffer);
    const atPixel = (y + progress.row) * width + x;
    transferRows(memory, block, w, pixels, atPixel, width, w, rows);

    const params = new DataView(wasm.memory.buffer, at, HEAD);
    const words = [w, rows, block * 4, w];
    for (let k = 0; k < words.length; k++) {
      params.setUint32(k * 4, words[k], true);
    }

    for (let k = 0; k < 4; k++) {
      params.setFloat64(16 + k * 8, muls[k], true);
      params.setFloat64(48 + k * 8, adds[k], true);
    }

    if (!wasm.transformPixels(at, Number(opaque))) {
      return false;
    }

    const out = new Uint32Array(wasm.memory.buffer);
    transferRows(pixels, atPixel, width, out, block, w, w, rows);
  }

  return true;
}

/**
 * noise over every pixel, `count` a band: Park-Miller's generator from
 * `progress.state`, which it moves on; false where the module refused a band.
 */
export function noiseRows(
  wasm: PixelExports,
  pixels: Uint32Array,
  lo: number,
  span: number,
  channels: number,
  gray: boolean,
  transparent: boolean,
  progress: Progress,
): boolean {
  const band = BAND_BYTES >> 2;
  for (; progress.row < pixels.length; progress.row += band) {
    const count = Math.min(band, pixels.length - progress.row);
    const at = wasm.resetArena(HEAD + count * 4);
    if (!at) {
      return false;
    }

    const params = new DataView(wasm.memory.buffer, at, HEAD);
    const words = [count, at + HEAD, progress.state, lo, span, channels, Number(gray)];
    words.push(Number(transparent));
    for (let k = 0; k < words.length; k++) {
      params.setUint32(k * 4, words[k] >>> 0, true);
    }

    const state = wasm.noisePixels(at);
    if (!state) {
      return false;
    }

    pixels.set(new Uint32Array(wasm.memory.buffer, at + HEAD, count), progress.row);
    progress.state = state;
  }

  return true;
}

/** What `wordRuns` makes of each word: pixels.zig's WordKind. */
export const WORDS_SOLID = 0;
export const WORDS_PREMULTIPLY = 1;
export const WORDS_UNMULTIPLY = 2;
export const WORDS_PLAIN = 3;

/**
 * The words of `from`, four bytes each in the module's order, made the
 * pixels of values or the values of pixels (`kind`) into `into`, as long,
 * which may be `from`: bytes reversed, where `swap`, as the values' order
 * asks. Band by band, which nothing but their size bounds: a word is made
 * of itself alone. False where the module refused a band.
 */
export function wordRuns(
  wasm: PixelExports,
  into: Uint8Array,
  from: Uint8Array,
  kind: number,
  swap: boolean,
  progress: Progress,
): boolean {
  for (; progress.row < from.length; progress.row += BAND_BYTES) {
    const bytes = Math.min(BAND_BYTES, from.length - progress.row);
    const at = wasm.resetArena(HEAD + bytes);
    if (!at) {
      return false;
    }

    const block = at + HEAD;
    new Uint8Array(wasm.memory.buffer).set(
      from.subarray(progress.row, progress.row + bytes),
      block,
    );
    const params = new DataView(wasm.memory.buffer, at, HEAD);
    params.setUint32(0, bytes >> 2, true);
    params.setUint32(4, block, true);
    params.setUint32(8, kind, true);
    params.setUint32(12, Number(swap), true);
    if (!wasm.wordsPixels(at)) {
      return false;
    }

    into.set(new Uint8Array(wasm.memory.buffer, block, bytes), progress.row);
  }

  return true;
}

/** perlinNoise's set-up, as turbulence.ts makes it of the seed and the call's arguments. */
export interface PerlinSetup {
  lattice: Int32Array;
  /** Four channels' gradients, x and y interleaved, one after another. */
  gradients: Float64Array;
  offsets: readonly (readonly [number, number])[];
  fx: number;
  fy: number;
  stitch: boolean;
  stitchWidth: number;
  stitchHeight: number;
  fractal: boolean;
  channels: number;
  gray: boolean;
  transparent: boolean;
}

/** perlinNoise over every pixel of a `width`-wide store, band by band; false where the module refused one. */
export function perlinRows(
  wasm: PixelExports,
  pixels: Uint32Array,
  width: number,
  setup: PerlinSetup,
  progress: Progress,
): boolean {
  const height = pixels.length / width;
  const octaves = setup.offsets.length;
  const band = Math.min(height, Math.max(1, Math.floor(BAND_BYTES / (width * 4))));
  // The tables once, and a band's block, which each band uses again.
  const at = wasm.resetArena(HEAD + 2056 + 8 + 32896 + octaves * 16 + band * width * 4);
  if (!at) {
    return false;
  }

  const lattice = at + HEAD;
  const gradients = lattice + 2056 + 8 - ((lattice + 2056) & 7);
  const offsets = gradients + 32896;
  const block = offsets + octaves * 16;
  new Int32Array(wasm.memory.buffer, lattice, 514).set(setup.lattice);
  new Float64Array(wasm.memory.buffer, gradients, 4112).set(setup.gradients);
  const list = new Float64Array(wasm.memory.buffer, offsets, octaves * 2);
  for (let k = 0; k < octaves; k++) {
    list[k * 2] = setup.offsets[k][0];
    list[k * 2 + 1] = setup.offsets[k][1];
  }

  for (; progress.row < height; progress.row += band) {
    const rows = Math.min(band, height - progress.row);
    const params = new DataView(wasm.memory.buffer, at, HEAD);
    const words = [width, rows, progress.row, block, lattice, gradients, offsets, octaves];
    words.push(setup.channels, Number(setup.gray), Number(setup.fractal), Number(setup.stitch));
    words.push(Number(setup.transparent), 0);
    for (let k = 0; k < words.length; k++) {
      params.setUint32(k * 4, words[k] >>> 0, true);
    }

    params.setFloat64(56, setup.fx, true);
    params.setFloat64(64, setup.fy, true);
    params.setFloat64(72, setup.stitchWidth, true);
    params.setFloat64(80, setup.stitchHeight, true);
    if (!wasm.perlinPixels(at)) {
      return false;
    }

    pixels.set(new Uint32Array(wasm.memory.buffer, block, rows * width), progress.row * width);
  }

  return true;
}
