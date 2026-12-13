// The pixel operations of BitmapData that read and write its store alone
// (bitmap.ts): each on unmultiplied ARGB as Flash's results show it works,
// the store premultiplying again as it writes. The rules are the ones
// Flash traces under adl and records in Ruffle's corpus.
import type { CopyOp } from "@swf2es/native/render";
import { type BitmapStore, premultiply, unmultiply } from "./bitmap.js";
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
  if (toShift < 0 || (toShift === 24 && !store.transparent)) {
    return;
  }

  // A source of more than one channel, or none, copies 0, as Flash does.
  copied(store, source, rect, dx, dy, { op: "channel", from: fromShift, to: toShift });
}

/**
 * colorTransform as Flash computes it, fitted under adl: each channel read
 * back as p * 255 / a, floored; then (c * floor(mul * 256) >> 8) +
 * trunc(offset), clamped to 0..255, the alpha alike; and written
 * premultiplied as c * (a + 1) >> 8, not as setPixel32 rounds. A pixel
 * of alpha 0 is left as it is; an opaque bitmap's alpha is transformed
 * like a transparent one's.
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

  const fixed = (m: number) => Math.trunc(m * 256);
  const muls = [ct.rMul, ct.gMul, ct.bMul, ct.aMul].map(fixed);
  const adds = [ct.rAdd, ct.gAdd, ct.bAdd, ct.aAdd].map(Math.trunc);
  bitmapKernel()?.transform(store.pixels, store.width, c, muls, adds);
  store.changed();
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
  copied(store, source, rect, dx, dy, { op: "merge", muls });
}

/**
 * The source rect's pixels against the destination's at the point, both
 * clipped and unmultiplied, each destination pixel made by `op` of the
 * pair (pixel-ops.ts). In place, rows down and pixels along, each read as
 * the ones before it left it, as Flash does: a move down or right repeats
 * what it wrote.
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
  copied(store, source, rect, dx, dy, { op: "palette", tables });
}

/**
 * compare's differing pixels, null where none differ: 0 for a pixel the
 * same in both, the colours' differences, opaque, where they differ, else
 * the alphas' difference in every channel (Ruffle's operations.rs).
 */
export function comparePixels(left: BitmapStore, right: BitmapStore): Uint32Array | null {
  const out = new Uint32Array(left.width * left.height);
  let different = false;
  for (let i = 0; i < out.length; i++) {
    const p = left.unmultiplied(left.readable[i]);
    const q = right.unmultiplied(right.readable[i]);
    if (p === q) {
      continue;
    }

    different = true;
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

  return different ? out : null;
}

/**
 * perlinNoise: each pixel's channels from turbulence.ts, a channel left
 * out its least, alpha left out opaque, written as they come, not
 * premultiplied, as Flash writes them (Ruffle's operations.rs, whose
 * conversion to a byte is Flash's). A channel's noise is drawn from the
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

  const pixels = store.pixels;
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
 * threshold: each source pixel, unmultiplied and masked, compared with the
 * masked threshold as unsigned numbers; where the test holds the
 * destination pixel becomes `color`, elsewhere the source pixel if
 * `copySource`; how many held. With `premultiplied`, as AVM1's
 * BitmapData has it (Ruffle's operations.rs), the pixel is compared as it
 * is kept, premultiplied, and `color` and the source pixel are written as
 * a transparent bitmap keeps them, the colour's channels premultiplied by
 * its alpha. Flash leaves an opaque bitmap's alpha as written there too,
 * which its getPixel32 then reads; here an opaque store keeps every alpha
 * at 255, which its drawing, copies and filters take it to have, so its
 * getPixel32 alone differs from Flash's (its getPixel does not).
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
  premultiplied = false,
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
  const opaque = store.transparent ? 0 : 0xff000000;
  const fill = premultiplied
    ? (premultiply(color >>> 0) | opaque) >>> 0
    : store.premultiplied(color >>> 0);
  // Flash compares an opaque source's stored pixel as it is, not unmultiplied, even where
  // colorTransform left its alpha below 255 (adl); one that holds alpha from a draw or a readback
  // is unmultiplied, as a transparent one is. Under a mask of alpha alone, unmultiplying changes
  // nothing compared.
  const kept =
    premultiplied || (!source.transparent && !source.holdsAlpha) || (mask & 0xffffff) === 0;
  for (let row = 0; row < d.height; row++) {
    const to = (d.y + row) * store.width + d.x;
    const from = (sy + row) * source.width + sx;
    for (let i = 0; i < d.width; i++) {
      const raw = pixels[from + i];
      const v = ((kept ? raw : unmultiply(raw)) & mask) >>> 0;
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
        into[to + i] = (raw | opaque) >>> 0;
      }
    }
  }

  store.changed();
  return count;
}

/**
 * getColorBoundsRect: the smallest rect holding every pixel whose
 * unmultiplied value, masked, is `color` (or is not, without findColor);
 * empty where none is, and where the one found is the pixel at the
 * origin alone, as Flash has it (Ruffle's bitmap_data). With
 * `premultiplied`, as AVM1's BitmapData has it (Ruffle's operations.rs),
 * the pixel is compared as it is kept, premultiplied, masked, with the
 * colour premultiplied and not masked, and an opaque bitmap's alpha is
 * in the mask.
 */
export function colorBounds(
  store: BitmapStore,
  mask: number,
  color: number,
  find: boolean,
  premultiplied = false,
): PixelRect {
  let x0 = store.width;
  let y0 = store.height;
  let x1 = -1;
  let y1 = -1;
  if (premultiplied && !store.transparent) {
    mask = (mask | 0xff000000) >>> 0;
  }

  const target = premultiplied ? store.premultiplied(color >>> 0) : (color & mask) >>> 0;
  // Read once, as they are, which never copies shared pixels: each read checks for a newer GPU
  // copy. A mask of alpha alone needs no unmultiply, which keeps alpha.
  const pixels = store.readable;
  const raw = premultiplied || (mask & 0xffffff) === 0;
  const width = store.width;
  // A row's first pixel found from the left and its last from the right bound it: what lies
  // between, often most of it, is never read.
  for (let y = 0; y < store.height; y++) {
    const row = y * width;
    let first = -1;
    for (let x = 0; x < width; x++) {
      const pixel = pixels[row + x];
      if ((((raw ? pixel : unmultiply(pixel)) & mask) >>> 0 === target) === find) {
        first = x;
        break;
      }
    }

    if (first < 0) {
      continue;
    }

    let last = first;
    for (let x = width - 1; x > first; x--) {
      const pixel = pixels[row + x];
      if ((((raw ? pixel : unmultiply(pixel)) & mask) >>> 0 === target) === find) {
        last = x;
        break;
      }
    }

    x0 = Math.min(x0, first);
    x1 = Math.max(x1, last);
    y0 = Math.min(y0, y);
    y1 = y;
  }

  // Flash takes extents that end at the origin for none found: a lone hit at (0, 0) gives an empty rect.
  return x1 <= 0 && y1 <= 0
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** floodFill: the 4-connected region of the start pixel's exact value set to `color`. */
export function floodFill(store: BitmapStore, x: number, y: number, color: number): void {
  const { width, height } = store;
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return;
  }

  const pixels = store.pixels;
  const from = pixels[y * width + x];
  const to = store.premultiplied(color >>> 0);
  if (from === to) {
    return;
  }

  // A scanline fill: each run of the start's value found from a pixel of it is filled whole,
  // and the rows above and below it searched for the runs it touches, whose first pixels are
  // pushed as (x, y). The same region as a pixel at a time, as `to` is not `from`.
  let stack = fillStack;
  let top = 0;
  stack[top++] = x;
  stack[top++] = y;
  while (top > 0) {
    const sy = stack[--top];
    const sx = stack[--top];
    const row = sy * width;
    if (pixels[row + sx] !== from) {
      continue;
    }

    let left = sx;
    while (left > 0 && pixels[row + left - 1] === from) {
      left--;
    }

    let right = sx + 1;
    while (right < width && pixels[row + right] === from) {
      right++;
    }

    pixels.fill(to, row + left, row + right);
    // At most a run start for every other pixel of the span, in each of two rows.
    if (top + (right - left + 1) * 2 > stack.length) {
      stack = growFillStack(top + (right - left + 1) * 2);
    }

    for (let ny = sy - 1; ny <= sy + 1; ny += 2) {
      if (ny < 0 || ny >= height) {
        continue;
      }

      const next = ny * width;
      let inRun = false;
      for (let nx = left; nx < right; nx++) {
        if (pixels[next + nx] === from) {
          if (!inRun) {
            stack[top++] = nx;
            stack[top++] = ny;
            inRun = true;
          }
        } else {
          inRun = false;
        }
      }
    }
  }

  // A stack grown for a fill of a huge bitmap is not held on to.
  if (fillStack.length > KEPT_FILL_STACK) {
    fillStack = new Int32Array(KEPT_FILL_STACK);
  }

  store.changed();
}

/** The longest stack floodFill keeps between fills. */
const KEPT_FILL_STACK = 1 << 16;
/** floodFill's stack of (x, y) pairs, kept for the next fill; grown as a fill needs. */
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

/** histogram: four arrays of 256 counts, red, green, blue and alpha, of the rect's unmultiplied pixels. */
export function histogram(store: BitmapStore, rect: PixelRect): number[][] {
  const counts = [0, 1, 2, 3].map(() => new Array<number>(256).fill(0));
  const c = store.clip(rect);
  if (!c) {
    return counts;
  }

  for (let y = c.y; y < c.y + c.height; y++) {
    for (let x = c.x; x < c.x + c.width; x++) {
      const p = unmultiply(store.pixels[y * store.width + x]);
      counts[0][(p >>> 16) & 0xff]++;
      counts[1][(p >>> 8) & 0xff]++;
      counts[2][p & 0xff]++;
      counts[3][p >>> 24]++;
    }
  }

  return counts;
}

/** The unmultiplied alpha at (x, y), as a hit test reads it: an opaque bitmap's 255; -1 outside. */
export function alphaAt(store: BitmapStore, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= store.width || y >= store.height) {
    return -1;
  }

  return store.transparent ? store.readable[y * store.width + x] >>> 24 : 255;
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
  const color = store.premultiplied(fill >>> 0);
  // An opaque store keeps every alpha at 255, as threshold's copies have it.
  const opaque = store.transparent ? 0 : 0xff000000;
  const next = (s: number) => (s & 1 ? (s >>> 1) ^ tap : s >>> 1);

  // A position of the rect, written where it lies in both bitmaps.
  const write = (state: number) => {
    const px = state & xMask;
    const py = Math.floor(state / 2 ** bw);
    const sx = rx + px;
    const sy = ry + py;
    // In place, Flash fills the source rect's pixels, wherever the point is.
    const tx = source === store ? sx : dx + px;
    const ty = source === store ? sy : dy + py;
    if (
      sx < 0 ||
      sy < 0 ||
      sx >= source.width ||
      sy >= source.height ||
      tx < 0 ||
      ty < 0 ||
      tx >= store.width ||
      ty >= store.height
    ) {
      return;
    }

    store.pixels[ty * store.width + tx] =
      source === store ? color : (source.pixels[sy * source.width + sx] | opaque) >>> 0;
  };
  const inside = (state: number) => (state & xMask) < w && Math.floor(state / 2 ** bw) < h;

  // The origin is written on every call; 0, which no state within the
  // generator's steps to (a seed past them may), starts at the tap.
  write(0);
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
  for (let k = 0; k < steps; k++) {
    // A seed's bits past the states shift out, and every state then comes
    // round within 2^bits steps, so this ends.
    while (!inside(s)) {
      s = next(s);
    }

    write(s);
    s = next(s);
  }

  store.changed();
  return s;
}
