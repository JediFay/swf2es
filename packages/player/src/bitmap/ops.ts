// The pixel operations of BitmapData that read and write its store alone
// (bitmap.ts). Most work on unmultiplied ARGB. Some, such as threshold,
// compare the stored pixels directly, as Flash's traces under adl show.
import type { CopyOp } from "@swf2es/native/render";
import { type BitmapStore, premultiply, readColor } from "./bitmap.js";
import { bitmapKernel } from "./kernel.js";
import type { PixelRect } from "./pixel-rect.js";
import { perlinSetup } from "./turbulence.js";

const M = 2147483647;

/**
 * Flash's noise generator's first state: Park-Miller's minimal standard,
 * x * 16807 mod 2^31 - 1, a seed of 0 taken as 1 and one under 0 as
 * -seed + 1 (all 25 pixels Ruffle's bitmapdata_getvector records of
 * noise(0) match). The render module draws from it (pixels.zig).
 */
function noiseState(seed: number): number {
  let s = seed | 0;
  if (s <= 0) {
    s = -s + 1;
  }

  return s % M || 1;
}

/**
 * noise: each pixel's channels drawn in R, G, B order, then alpha, which
 * only a transparent bitmap draws; a grayscale draw is one for all three
 * colours, then alpha. A value is low + r % (high - low + 1), high capped
 * at 255 and a range upside down giving low. A colour left out is 0, an
 * alpha left out 255.
 */
export function noise(
  store: BitmapStore,
  seed: number,
  low: number,
  high: number,
  channels: number,
  gray: boolean,
): void {
  const lo = Math.max(0, Math.min(255, low));
  const hi = Math.max(0, Math.min(255, high));
  bitmapKernel()?.noise(
    store.pixels,
    noiseState(seed),
    lo,
    hi - lo + 1,
    channels & 15,
    gray,
    store.transparent,
  );
  store.changed();
}

/** The channel's shift in ARGB: 1 red, 2 green, 4 blue, 8 alpha; -1 for another value. */
function shiftOf(channel: number): number {
  switch (channel) {
    case 1:
      return 16;
    case 2:
      return 8;
    case 4:
      return 0;
    case 8:
      return 24;
    default:
      return -1;
  }
}

/** Each destination pixel's channel set from the source pixel's channel, both unmultiplied. */
export function copyChannel(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  from: number,
  to: number,
): void {
  const fromShift = shiftOf(from);
  const toShift = shiftOf(to);
  if (toShift < 0 || (toShift === 24 && !store.transparent && !store.holdsAlpha)) {
    return;
  }

  // Writing alpha to an opaque destination restores it to 255.
  // A source of more than one channel, or none, copies 0, as Flash does.
  copied(store, source, rect, dx, dy, {
    op: "channel",
    sourceOpaque: !source.transparent,
    from: fromShift,
    to: toShift,
  });
}

/**
 * Flash takes signed 16-bit coefficients, the multipliers in 256ths
 * and the offsets in whole units. For how adl rounds see pixels.zig.
 */
export function colorTransform(
  store: BitmapStore,
  rect: PixelRect,
  ct: {
    rMul: number;
    gMul: number;
    bMul: number;
    aMul: number;
    rAdd: number;
    gAdd: number;
    bAdd: number;
    aAdd: number;
  },
): void {
  const c = store.clip(rect);
  if (!c) {
    return;
  }

  const muls = [ct.rMul, ct.gMul, ct.bMul, ct.aMul].map((m) => coefficient(m * 256));
  const adds = [ct.rAdd, ct.gAdd, ct.bAdd, ct.aAdd].map(coefficient);
  bitmapKernel()?.transform(store.pixels, store.width, c, muls, adds, !store.transparent);
  // A transform can lower stored alpha even on an opaque bitmap.
  if (!store.transparent && (muls[3] < 256 || adds[3] < 0)) {
    store.holdsAlpha = true;
  }

  store.changed();
}

// adl narrows through a signed int. Values outside its range (including
// infinities) and NaN leave the low 16 bits zero.
export function coefficient(n: number): number {
  return n >= -0x80000000 && n < 0x80000000 ? (n << 16) >> 16 : 0;
}

/**
 * merge: each channel ((s * m + d * (256 - m)) >> 8) & 0xFF, unmultiplied,
 * the multiplier a uint and nothing clamped, as 18 multipliers from -257
 * to 2^32 - 1 show Flash computing it under adl; a double holds the
 * product, so the shift is a division.
 */
export function merge(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  muls: [number, number, number, number],
): void {
  copied(store, source, rect, dx, dy, { op: "merge", sourceOpaque: !source.transparent, muls });
}

/**
 * Clip both ends before applying `op`. Transparent pixels are read
 * unmultiplied. An opaque bitmap gives the raw channels, even when
 * a colour transform has lowered its alpha. In place, each pixel
 * sees earlier writes on its row and the rows above.
 */
function copied(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  op: CopyOp,
): void {
  const s = source.clip(rect);
  if (!s) {
    return;
  }

  dx += s.x - rect.x;
  dy += s.y - rect.y;
  const d = store.clip({ x: dx, y: dy, width: s.width, height: s.height });
  if (!d) {
    return;
  }

  // The store written first: if it is the source, both are then its own array.
  const into = store.pixels;
  const from = source.readable;
  const sx = s.x + (d.x - dx);
  const sy = s.y + (d.y - dy);
  bitmapKernel()?.copy(into, store.width, from, source.width, d, sx, sy, store.transparent, op);
  store.changed();
}

/**
 * paletteMap: each copied pixel the sum of its channels' entries in the
 * four tables, red, green, blue and alpha, wrapping at 32 bits, as Flash
 * makes it (Ruffle's operations.rs); a table not given maps its channel
 * to itself.
 */
export function paletteMap(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  tables: readonly [Uint32Array, Uint32Array, Uint32Array, Uint32Array],
): void {
  copied(store, source, rect, dx, dy, { op: "palette", sourceOpaque: !source.transparent, tables });
}

/**
 * compare's differing pixels, null where none differ: 0 for a pixel the
 * same in both, the colours' differences, opaque, where they differ, else
 * the alphas' difference in every channel (Ruffle's operations.rs).
 */
export function comparePixels(left: BitmapStore, right: BitmapStore): Uint32Array | null {
  const a = left.readable;
  const b = right.readable;
  // Equal stored words read alike only when both stores treat alpha the
  // same way. An opaque store can hold alpha after a draw or a transform.
  const same = left.transparent === right.transparent;
  const leftAlpha = left.transparent ? 0 : 0xff000000;
  const rightAlpha = right.transparent ? 0 : 0xff000000;
  let out: Uint32Array | null = null;
  const length = left.width * left.height;
  for (let i = 0; i < length; i++) {
    if (same && a[i] === b[i]) {
      continue;
    }

    const p = left.unmultiplied(a[i]) | leftAlpha;
    const q = right.unmultiplied(b[i]) | rightAlpha;
    if (p === q) {
      continue;
    }

    // Equal bitmaps need no output. Earlier equal words stay zero.
    out ??= new Uint32Array(length);
    if ((p & 0xffffff) !== (q & 0xffffff)) {
      out[i] =
        (0xff000000 |
          ((((p >>> 16) - (q >>> 16)) & 0xff) << 16) |
          ((((p >>> 8) - (q >>> 8)) & 0xff) << 8) |
          ((p - q) & 0xff)) >>>
        0;
    } else {
      const alpha = ((p >>> 24) - (q >>> 24)) & 0xff;
      out[i] = ((alpha << 24) | (alpha << 16) | (alpha << 8) | alpha) >>> 0;
    }
  }

  return out;
}

/**
 * perlinNoise: each pixel's channels from turbulence.ts, a channel left
 * out its least, alpha left out opaque. Each colour is capped at alpha
 * after conversion to a byte (Ruffle's operations.rs for the conversion,
 * adl's threshold for the stored bits). A channel's noise is drawn from the
 * next of the generator's four only for the channels asked for.
 */
export function perlinNoise(
  store: BitmapStore,
  base: [number, number],
  offsets: readonly [number, number][],
  seed: number,
  stitch: boolean,
  fractal: boolean,
  channels: number,
  gray: boolean,
): void {
  const { width, height } = store;
  // A base's sign is dropped (adl).
  const frequency: [number, number] = [
    base[0] === 0 ? 0 : 1 / Math.abs(base[0]),
    base[1] === 0 ? 0 : 1 / Math.abs(base[1]),
  ];
  bitmapKernel()?.perlin(store.pixels, width, {
    ...perlinSetup(seed, frequency, stitch, width, height),
    offsets,
    fractal,
    channels: channels & 15,
    gray,
    transparent: store.transparent,
  });
  store.changed();
}

/** scroll: the pixels moved by (x, y); what nothing moved onto keeps its old pixels. */
export function scroll(store: BitmapStore, x: number, y: number): void {
  const { width, height } = store;
  // Nothing moves: the pixels are left where they are, on the GPU or not, and
  // a GPU copy that holds the newest stays current, or the next move on it
  // would bring the store back and leave the CPU's copy behind.
  if (x === 0 && y === 0) {
    if (!store.onGpu(() => true)) {
      store.changed();
    }

    return;
  }

  // The pixels that stay within the store, moved on the GPU where it holds the newest.
  const moved = store.clip({ x: -x, y: -y, width, height });
  if (store.onGpu((copy) => !moved || copy.copy(store, moved, moved.x + x, moved.y + y))) {
    return;
  }

  const pixels = store.movedPixels;
  if (moved) {
    // Each row a memmove, taken in the order that reads every row before it is written over:
    // from the bottom up for a move down. Rows as wide as the store follow one another, one move.
    const at = moved.y * width + moved.x;
    const to = at + y * width + x;
    if (moved.width === width) {
      pixels.copyWithin(to, at, at + moved.height * width);
    } else {
      for (let r = 0; r < moved.height; r++) {
        const row = y > 0 ? moved.height - 1 - r : r;
        const from = at + row * width;
        pixels.copyWithin(to + row * width, from, from + moved.width);
      }
    }
  }

  store.changed();
}

/** The operations threshold takes, by name, as the codes its loop tests by. */
const OPERATIONS: Record<string, number> = { "<": 0, "<=": 1, ">": 2, ">=": 3, "==": 4, "!=": 5 };

/** Whether `op` is one threshold takes. */
export function isThresholdOperation(op: string): boolean {
  // Its own keys only: "constructor" and the rest of Object's are not operations.
  return Object.hasOwn(OPERATIONS, op);
}

/**
 * threshold compares the masked, stored pixel as an unsigned word. For
 * instance, adl tests 0x80700000 as red 0x38 under a mask of 0x00ff0000,
 * even though getPixel32 reads red 0x70. Count each match and write the
 * fill colour. A miss copies the source only with `copySource`.
 *
 * From SWF 9 on, both VMs store the fill premultiplied. SWF 8 writes
 * it as given. Both copy source words unchanged even into opaque bitmaps
 * (BitmapStore.holdsAlpha).
 */
export function threshold(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  op: string,
  value: number,
  color: number,
  mask: number,
  copySource: boolean,
  rawFill = false,
): number {
  const code = OPERATIONS[op];
  const target = (value & mask) >>> 0;
  let count = 0;
  const s = source.clip(rect);
  if (!s) {
    return 0;
  }

  dx += s.x - rect.x;
  dy += s.y - rect.y;
  const d = store.clip({ x: dx, y: dy, width: s.width, height: s.height });
  if (!d) {
    return 0;
  }

  const sx = s.x + (d.x - dx);
  const sy = s.y + (d.y - dy);
  // In place, each pixel read as the ones before it left it (copied).
  const into = store.pixels;
  const pixels = source.readable;
  const fill = rawFill ? color >>> 0 : premultiply(color >>> 0);

  // The result of an in-place operation can depend on the very last
  // write. Independent large copies can compare four words at a time.
  let start = 0;
  if (store !== source && d.width * d.height >= 4096) {
    const done = bitmapKernel()?.copyBands(
      into,
      store.width,
      pixels,
      source.width,
      d,
      sx,
      sy,
      store.transparent,
      { op: "threshold", comparison: code, mask, target, fill, copySource },
    );
    if (done) {
      count = done.matches;
      start = done.row;
    }
  }

  for (let row = start; row < d.height; row++) {
    const to = (d.y + row) * store.width + d.x;
    const from = (sy + row) * source.width + sx;
    for (let i = 0; i < d.width; i++) {
      const raw = pixels[from + i];
      const v = (raw & mask) >>> 0;
      // The same test each pixel, which the processor predicts: no call, as through a table.
      if (
        code === 2
          ? v > target
          : code === 0
            ? v < target
            : code === 3
              ? v >= target
              : code === 1
                ? v <= target
                : code === 4
                  ? v === target
                  : v !== target
      ) {
        into[to + i] = fill;
        count++;
      } else if (copySource) {
        into[to + i] = raw;
      }
    }
  }

  if (!store.transparent) {
    const canCopyAlpha =
      copySource && count < d.width * d.height && (source.transparent || source.holdsAlpha);
    store.holdsAlpha ||= (count > 0 && fill >>> 24 !== 255) || canCopyAlpha;
  }

  store.changed();
  return count;
}

/**
 * getColorBoundsRect masks the stored pixel, never the premultiplied
 * search colour. An opaque bitmap includes alpha in both, even when the
 * supplied mask omits it. The two VMs agree on this in adl.
 */
export function colorBounds(
  store: BitmapStore,
  mask: number,
  color: number,
  find: boolean,
): PixelRect {
  // Use signed words on both sides of the bitwise comparisons.
  mask = store.transparent ? mask | 0 : mask | 0xff000000;
  const target = store.premultiplied(color) | 0;
  const { width, height } = store;
  const end = width * height;
  const pixel = store.solidPixel;
  if (pixel !== null || (target & mask) !== target) {
    // A bit the mask clears on every pixel cannot match a set bit of the target.
    const match = pixel !== null && (pixel & mask) === target;
    store.lastRead = store.version;

    // As in the scan below, a lone hit at the origin gives an empty rectangle.
    return end > 1 && match === find
      ? { x: 0, y: 0, width, height }
      : { x: 0, y: 0, width: 0, height: 0 };
  }

  const pixels = store.readable;
  if (
    end > 1 &&
    ((pixels[0] & mask) === target) === find &&
    ((pixels[end - 1] & mask) === target) === find
  ) {
    return { x: 0, y: 0, width, height };
  }

  // XOR with the inverted target marks bits that match. With the target
  // itself it marks bits that differ.
  const key = find ? ~target : target;
  let first = 0;
  while (first + 8 <= end && missesEight(pixels, first, mask, key, find)) {
    first += 8;
  }

  // Mixed colours can leave an entire bitmap to scan one pixel at a time.
  // Choose the comparison outside the two long loops.
  if (find) {
    while (first < end && (pixels[first] & mask) !== target) {
      first++;
    }
  } else {
    while (first < end && (pixels[first] & mask) === target) {
      first++;
    }
  }

  let last = end - 1;
  while (last - 8 >= first && missesEight(pixels, last - 7, mask, key, find)) {
    last -= 8;
  }

  if (find) {
    while (last > first && (pixels[last] & mask) !== target) {
      last--;
    }
  } else {
    while (last > first && (pixels[last] & mask) === target) {
      last--;
    }
  }

  // adl gives an empty rect for a lone hit at the origin too.
  if (first === end || last === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  // The first and last hits give both vertical limits. Only pixels
  // outside their horizontal span can now change the answer.
  const y0 = Math.floor(first / width);
  const y1 = Math.floor(last / width);
  let x0 = Math.min(first % width, last % width);
  let x1 = Math.max(first % width, last % width);
  for (let y = y0; y <= y1 && (x0 > 0 || x1 < width - 1); y++) {
    const row = y * width;
    let lo = 0;
    let hi = width - 1;
    while (lo + 8 <= x0 && missesEight(pixels, row + lo, mask, key, find)) {
      lo += 8;
    }

    while (hi - 8 >= x1 && missesEight(pixels, row + hi - 7, mask, key, find)) {
      hi -= 8;
    }

    for (let x = lo; x < x0; x++) {
      if (((pixels[row + x] & mask) === target) === find) {
        x0 = x;
      }
    }

    for (let x = hi; x > x1; x--) {
      if (((pixels[row + x] & mask) === target) === find) {
        x1 = x;
      }
    }
  }

  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

// To find a colour, each masked bit must match somewhere in the group.
// Different pixels can supply those bits, so a possible hit still needs
// the scalar scan. To exclude a colour, any differing bit suffices.
function missesEight(
  pixels: Uint32Array,
  i: number,
  mask: number,
  key: number,
  find: boolean,
): boolean {
  const a =
    (pixels[i] ^ key) | (pixels[i + 1] ^ key) | (pixels[i + 2] ^ key) | (pixels[i + 3] ^ key);
  const b =
    (pixels[i + 4] ^ key) | (pixels[i + 5] ^ key) | (pixels[i + 6] ^ key) | (pixels[i + 7] ^ key);

  const bits = (a | b) & mask;

  return find ? bits !== mask : bits === 0;
}

/** Fill the 4-connected region of the start pixel. AVM1 asks whether anything changed. */
export function floodFill(store: BitmapStore, x: number, y: number, color: number): boolean {
  const { width, height } = store;
  if (store.disposed || x < 0 || y < 0 || x >= width || y >= height) {
    return false;
  }

  const to = store.premultiplied(color >>> 0);
  const solid = store.solidPixel;
  if (solid !== null) {
    if (solid === to) {
      return false;
    }

    store.fillRect({ x: 0, y: 0, width, height }, color);
    return true;
  }

  const pixels = store.pixels;
  const seed = y * width + x;
  const from = pixels[seed];
  if (from === to) {
    return false;
  }

  // Each span [start, end) has neighbours in the row we came from.
  // Search that row again only where a run extends past the span.
  let stack = fillStack;
  let top = 0;
  stack[top++] = seed;
  stack[top++] = seed + 1;
  stack[top++] = 0;
  while (top > 0) {
    const step = stack[--top];
    const end = stack[--top];
    const start = stack[--top];
    const row = start - (start % width);
    const limit = row + width;
    let i = start;
    while (i < end) {
      if (pixels[i] !== from) {
        i++;
        continue;
      }

      let left = i;
      while (left > row && pixels[left - 1] === from) {
        pixels[--left] = to;
      }

      do {
        pixels[i++] = to;
      } while (i < limit && pixels[i] === from);

      // At most one span ahead and two ends reaching back.
      if (top + 9 > stack.length) {
        stack = growFillStack(top + 9);
      }

      if (step <= 0 && row !== 0) {
        stack[top++] = left - width;
        stack[top++] = i - width;
        stack[top++] = -width;
      }

      if (step >= 0 && limit < pixels.length) {
        stack[top++] = left + width;
        stack[top++] = i + width;
        stack[top++] = width;
      }

      if (step !== 0 && left < start) {
        stack[top++] = left - step;
        stack[top++] = start - step;
        stack[top++] = -step;
      }

      if (step !== 0 && end < i) {
        stack[top++] = end - step;
        stack[top++] = i - step;
        stack[top++] = -step;
      }
    }
  }

  // A stack grown for a fill of a huge bitmap is not held on to.
  if (fillStack.length > KEPT_FILL_STACK) {
    fillStack = new Int32Array(KEPT_FILL_STACK);
  }

  store.changed();
  return true;
}

/** The longest stack floodFill keeps between fills. */
const KEPT_FILL_STACK = 1 << 16;
/** floodFill's stack of spans, kept for the next fill; grown as a fill needs. */
let fillStack: Int32Array = new Int32Array(1024);

function growFillStack(needed: number): Int32Array {
  let length = fillStack.length * 2;
  while (length < needed) {
    length *= 2;
  }

  const grown = new Int32Array(length);
  grown.set(fillStack);
  fillStack = grown;
  return grown;
}

// Only the returned arrays need to outlive the scan.
const histogramBins = new Uint32Array(4 * 256);

/** histogram: four arrays of 256 counts, red, green, blue and alpha, of the rect's unmultiplied pixels. */
export function histogram(store: BitmapStore, rect: PixelRect): number[][] {
  const counts = [0, 1, 2, 3].map(() => new Array<number>(256).fill(0));
  const c = store.clip(rect);
  if (!c) {
    return counts;
  }

  const [red, green, blue, alpha] = counts;
  if (store.solidPixel !== null) {
    const p = store.getPixel32(0, 0);
    const n = c.width * c.height;
    red[(p >>> 16) & 255] = n;
    green[(p >>> 8) & 255] = n;
    blue[p & 255] = n;
    alpha[p >>> 24] = n;
    return counts;
  }

  const pixels = store.readable;
  const bins = histogramBins;
  // Staging tiny or narrow crops costs more than counting them here.
  const native =
    c.width >= 32 &&
    c.width * c.height >= 4096 &&
    bitmapKernel()?.histogram(pixels, store.width, c, store.transparent, bins);
  if (!native) {
    bins.fill(0);
    const transparent = store.transparent;
    for (let y = c.y; y < c.y + c.height; y++) {
      const start = y * store.width + c.x;
      const end = start + c.width;
      for (let i = start; i < end; i++) {
        const p = transparent ? readColor(pixels[i]) : pixels[i];
        bins[(p >>> 16) & 255]++;
        bins[256 + ((p >>> 8) & 255)]++;
        bins[512 + (p & 255)]++;
        bins[768 + (p >>> 24)]++;
      }
    }
  }

  for (let k = 0; k < 256; k++) {
    red[k] = bins[k];
    green[k] = bins[256 + k];
    blue[k] = bins[512 + k];
    alpha[k] = bins[768 + k];
  }

  return counts;
}

/**
 * A point tests the whole unsigned pixel against the threshold in its
 * high byte, strictly. At equal alpha, only black misses. On an opaque
 * bitmap adl tests just the bounds, including the far edges.
 */
export function hitPoint(store: BitmapStore, least: number, x: number, y: number): boolean {
  if (!store.transparent) {
    return x >= 0 && y >= 0 && x <= store.width && y <= store.height;
  }

  return (
    x >= 0 &&
    y >= 0 &&
    x < store.width &&
    y < store.height &&
    (store.solidPixel ?? store.readable[y * store.width + x]) > least * 0x1000000
  );
}

/**
 * Whether a pixel in the overlap meets both alpha thresholds. The first
 * store is at the origin and the other bitmap or rectangle at (x, y).
 * Opaque stores always test as 255, even where a draw left a lower alpha.
 */
export function hitPixels(
  store: BitmapStore,
  least: number,
  x: number,
  y: number,
  width: number,
  height: number,
  other?: BitmapStore,
  second = 0,
): boolean {
  const x0 = Math.max(0, x);
  const x1 = Math.min(store.width, x + width);
  const y0 = Math.max(0, y);
  const y1 = Math.min(store.height, y + height);
  // Two opaque bitmaps test only their bounds, like a point against
  // an opaque bitmap. Touching edges count even without a shared pixel.
  if (!store.transparent && other && !other.transparent) {
    return x0 <= x1 && y0 <= y1;
  }

  if (!(x0 < x1 && y0 < y1)) {
    return false;
  }

  const a = store.transparent && least > 0;
  const b = other?.transparent && second > 0;
  const firstSolid = a ? store.solidPixel : null;
  if (firstSolid !== null && firstSolid >>> 24 < least) {
    return false;
  }

  const secondSolid = b ? other.solidPixel : null;
  if (secondSolid !== null && secondSolid >>> 24 < second) {
    return false;
  }

  const pixels = a && firstSolid === null ? store.readable : null;
  const w = x1 - x0;
  const h = y1 - y0;
  const first = y0 * store.width + x0;
  // A read of the other bitmap might have to wait for the GPU.
  // Stop before it if no pixel of the first bitmap qualifies.
  if (pixels && !hitsRows(pixels, first, store.width, w, h, least)) {
    return false;
  }

  if (!b || secondSolid !== null) {
    return true;
  }

  const next = (y0 - y) * other.width + x0 - x;
  return hitsRows(
    other.readable,
    next,
    other.width,
    w,
    h,
    second,
    pixels,
    first,
    store.width,
    least,
  );
}

/**
 * If even the bits of eight adjacent alphas together miss the threshold,
 * skip those pixels without reading the other image.
 */
function hitsRows(
  pixels: Uint32Array,
  start: number,
  stride: number,
  width: number,
  height: number,
  least: number,
  other: Uint32Array | null = null,
  first = 0,
  step = 0,
  second = 0,
): boolean {
  for (let row = 0; row < height; row++) {
    let i = start + row * stride;
    const end = i + width;
    const delta = first + row * step - i;
    while (i < end) {
      if (i + 8 <= end) {
        const lo = pixels[i] | pixels[i + 1] | pixels[i + 2] | pixels[i + 3];
        const hi = pixels[i + 4] | pixels[i + 5] | pixels[i + 6] | pixels[i + 7];
        if ((lo | hi) >>> 24 < least) {
          i += 8;
          continue;
        }
      }

      if (pixels[i] >>> 24 >= least && (!other || other[i + delta] >>> 24 >= second)) {
        return true;
      }

      i++;
    }
  }

  return false;
}

/**
 * Flash's pixelDissolve taps, by the state's width in bits: a Galois LFSR,
 * s >> 1, xor the tap where s was odd, read off adl for every width a
 * BitmapData can have (2 to 26 bits).
 */
const DISSOLVE_TAPS = [
  0, 0, 3, 6, 12, 20, 48, 96, 184, 272, 576, 1280, 3232, 6912, 13568, 24576, 46080, 73728, 132096,
  466944, 589824, 1310720, 3145728, 4325376, 14155776, 18874368, 59244544,
];

/** Bits to number 0..n - 1: ceil(log2(n)). */
function bitsFor(n: number): number {
  return n <= 1 ? 0 : 32 - Math.clz32(n - 1);
}

/**
 * pixelDissolve as Flash does it, fitted under adl: a state of
 * ceil(log2 w) + ceil(log2 h) bits stands for the pixel (s & (2^bw - 1),
 * s >> bw) of the rect, a state outside it skipped; each call writes
 * numPixels pixels, from the seed on, and returns the state after the
 * last, raw, so the next call goes on from there. Every call writes the
 * pixel at the origin too, which no state stands for, and so n calls of
 * 1 write n + 1 (Ruffle's bitmapdata_pixeldissolve); 0 starts at the tap,
 * and a seed past the generator's states steps down to them as any state
 * does, its bits shifted out, or to 0, which writes the origin for good. A
 * pixel takes the fill colour where the source is the destination, and
 * there it is the source rect that dissolves, the point aside, though
 * clipped as a copy's; else the source's pixel. A rect a pixel high or
 * wide dissolves nothing and gives the seed back as it came; a count of 0
 * writes the origin alone and gives the seed back, the tap for 0. AS3's
 * answers are AVM1's (the dissolve-noise case).
 */
export function pixelDissolve(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  seed: number,
  count: number,
  fill: number,
  rawFill = false,
): number {
  // Over the rect clipped to the source and then to the destination, as the copies are.
  const sc = source.clip(rect);
  if (!sc) {
    return seed;
  }

  const ox = dx + (sc.x - rect.x);
  const oy = dy + (sc.y - rect.y);
  const dc = store.clip({ x: ox, y: oy, width: sc.width, height: sc.height });
  if (!dc) {
    return seed;
  }

  const rx = sc.x + (dc.x - ox);
  const ry = sc.y + (dc.y - oy);
  dx = dc.x;
  dy = dc.y;
  const { width: w, height: h } = dc;
  if (w <= 1 || h <= 1) {
    return seed;
  }

  const bw = bitsFor(w);
  const bits = bw + bitsFor(h);
  const tap = DISSOLVE_TAPS[bits] ?? 0;
  const xMask = (1 << bw) - 1;
  // AS3 premultiplies the fill even for an opaque bitmap. AVM1 takes
  // it as given at every SWF version. A copy to an opaque destination
  // writes whole words, while one to a transparent destination sees an
  // opaque source at alpha 255.
  const into = store.pixels;
  const from = source === store ? null : source.readable;
  const color = (rawFill ? fill : premultiply(fill)) | (store.transparent ? 0 : 0xff000000);
  const opaque = store.transparent && !source.transparent ? 0xff000000 : 0;
  if (!store.transparent && from && (source.transparent || source.holdsAlpha)) {
    store.holdsAlpha = true;
  }

  // The two clips above put every state inside the rect in both stores.
  // In place, Flash fills the source rect, wherever the point is.
  const src = ry * source.width + rx;
  const dst = from ? dy * store.width + dx : src;
  const write = (x: number, y: number) => {
    into[dst + y * store.width + x] = from ? from[src + y * source.width + x] | opaque : color;
  };

  // The origin is written on every call; 0, which no state within the
  // generator's steps to (a seed past them may), starts at the tap.
  write(0, 0);
  if (seed === 0) {
    seed = tap;
  }

  if (count === 0) {
    store.changed();
    return seed;
  }

  let s = seed >>> 0;

  // The states inside the rect come round every w * h - 1 writes (state 0
  // is the origin's, which only a seed past the states steps down to, and
  // stays at), so a count past that is one full round, which writes every
  // pixel, and the remainder: the same pixels and the seed Flash returns,
  // without its seconds-long loop.
  const round = w * h - 1;
  const steps = count > round ? round + (count % round) : count;
  // A seed's bits past the states shift out, and every state then comes
  // round within 2^bits steps, so this ends.
  for (let k = 0; k < steps; ) {
    const x = s & xMask;
    const y = s >>> bw;
    if (x < w && y < h) {
      write(x, y);
      k++;
    }

    s = s & 1 ? (s >>> 1) ^ tap : s >>> 1;
  }

  store.changed();
  return s;
}
