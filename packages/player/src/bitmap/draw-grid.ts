// BitmapData.draw uses different grids for rasterisation and sampling.
// Keep the two separate even for a rotation about the origin.
import { DrawKernel } from "@swf2es/native/render";
import type { BitmapStore } from "./bitmap.js";
import type { Affine, BitmapQuality } from "./composite.js";
import { DrawRow } from "./draw-row.js";
import { nearest as even, type PixelRect } from "./pixel-rect.js";

/** The outline, in subpixels, in drawing order. Translation is snapped separately. */
function project(
  m: Affine,
  w: number,
  h: number,
  samples: number,
  points: Float64Array,
  bounds: PixelRect,
): void {
  const x = m.tx * samples;
  const y = m.ty * samples;
  // Round each scaled axis before adding them at the far corner.
  // Cancellation there can put an intersection on the other side of a tie.
  const a = Math.fround(samples * Math.fround(m.a / 20) * 20 * w);
  const b = Math.fround(samples * Math.fround(m.b / 20) * 20 * w);
  const c = Math.fround(samples * Math.fround(m.c / 20) * 20 * h);
  const d = Math.fround(samples * Math.fround(m.d / 20) * 20 * h);
  points[0] = x;
  points[1] = y;
  points[2] = x + even(a);
  points[3] = y + even(b);
  points[4] = x + even(Math.fround(a + c));
  points[5] = y + even(Math.fround(b + d));
  points[6] = x + even(c);
  points[7] = y + even(d);

  const left = Math.floor(Math.min(x, points[2], points[4], points[6]) / samples);
  const top = Math.floor(Math.min(y, points[3], points[5], points[7]) / samples);
  bounds.x = left;
  bounds.y = top;
  bounds.width = Math.ceil(Math.max(x, points[2], points[4], points[6]) / samples) - left;
  bounds.height = Math.ceil(Math.max(y, points[3], points[5], points[7]) / samples) - top;
}

function samplesOf(quality: BitmapQuality): number {
  switch (quality) {
    case "best":
      return 4;
    case "8x8linear":
      return 8;
    case "16x16linear":
      return 16;
    default:
      return quality;
  }
}

const UNIT = 65536;

/** Both rows and both columns of the 16.16 inverse must span two
 * pixels for each halving. A shear can shorten just one of them. */
function footprintOf(m: Affine, det: number): number {
  const a = even((m.a * UNIT) / det);
  const b = even((m.b * UNIT) / det);
  const c = even((m.c * UNIT) / det);
  const d = even((m.d * UNIT) / det);

  return Math.min(a * a + b * b, c * c + d * d, a * a + c * c, b * b + d * d) / (UNIT * UNIT);
}

/** A row of the inverse, at integer destination pixels. adl offsets its
 * first sample by half the length of the step and corrects for reversal.
 * Return whether the origin was integral before this correction. */
function sampleAxis(
  out: Float64Array,
  axis: number,
  p: number,
  q: number,
  tx: number,
  ty: number,
  factor: number,
): boolean {
  // The original 16.16 steps and translation are rounded once,
  // then divided towards zero for the selected level.
  const scale = UNIT * factor;
  const dx = Math.trunc(even(scale * p) / factor);
  const dy = Math.trunc(even(scale * q) / factor);
  const origin = Math.trunc(even(-scale * (p * tx + q * ty)) / factor);
  const reach = even(Math.hypot(dx, dy) / 2);
  out[axis] = dx / UNIT;
  out[axis + 2] = dy / UNIT;
  out[axis + 4] = (origin + Math.min(dx, dy, 0) + reach) / UNIT;

  return origin % UNIT === 0;
}

/** One horizontal span on each scanline. A scanline samples the top
 * of each subpixel. Its intersections round to even. */
class Coverage {
  private readonly left = new Float64Array(16);
  private readonly right = new Float64Array(16);
  private fullFrom = 0;
  private fullTo = 0;

  scan(points: Float64Array, y: number, samples: number): void {
    let fullFrom = Number.NEGATIVE_INFINITY;
    let fullTo = Number.POSITIVE_INFINITY;
    for (let k = 0; k < samples; k++) {
      const row = samples * y + k;
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < 8; i += 2) {
        const j = (i + 2) & 7;
        const a = points[i + 1];
        const b = points[j + 1];
        if (row < a !== row < b) {
          // Scan each edge from the top in single precision. At half
          // steps the other direction can round to a different column.
          const left = a < b ? points[i] : points[j];
          const right = a < b ? points[j] : points[i];
          const slope = Math.fround((right - left) / Math.abs(b - a));
          const advance = Math.fround(slope * (row - Math.min(a, b)));
          const x = even(Math.fround(left + advance));
          lo = Math.min(lo, x);
          hi = Math.max(hi, x);
        }
      }

      this.left[k] = lo;
      this.right[k] = hi;
      fullFrom = Math.max(fullFrom, lo);
      fullTo = Math.min(fullTo, hi);
    }

    this.fullFrom = Math.ceil(fullFrom / samples);
    this.fullTo = Math.floor(fullTo / samples);
  }

  /** A rotated layer begins a fresh run at each edge crossing. A draw
   * into the same bitmap can then read back the preceding run. */
  nextBreak(x: number, end: number, samples: number): number {
    for (let k = 0; k < samples; k++) {
      if (this.left[k] >= this.right[k]) {
        continue;
      }

      const a = Math.floor(this.left[k] / samples);
      const b = Math.floor(this.right[k] / samples);
      if (a > x && a < end) {
        end = a;
      }

      if (b > x && b < end) {
        end = b;
      }
    }

    return end;
  }

  /** At the finer grids two scanlines beginning on the same
   * pixel boundary can resolve an earlier split pixel. */
  coincident(x: number, samples: number): boolean {
    if (samples <= 4) {
      return false;
    }

    const at = samples * x;
    let seen = false;
    for (let k = 0; k < samples; k++) {
      if (this.left[k] === at && this.right[k] > at) {
        if (seen) {
          return true;
        }

        seen = true;
      }
    }

    return false;
  }

  /** Skip a solid run when only partially covered pixels can change. */
  pastFull(x: number): number {
    return x >= this.fullFrom && x < this.fullTo ? this.fullTo : x;
  }

  /** Whether any of this pixel's covered scanlines is cut horizontally. */
  split(x: number, samples: number): boolean {
    const at = samples * x;
    for (let k = 0; k < samples; k++) {
      const n = Math.min(this.right[k], at + samples) - Math.max(this.left[k], at);
      if (n > 0 && n < samples) {
        return true;
      }
    }

    return false;
  }

  /** Covered fraction in 256ths, exact even with sixteen samples to a side. */
  hits(x: number, samples: number): number {
    if (x >= this.fullFrom && x < this.fullTo) {
      return 256;
    }

    const at = samples * x;
    let total = 0;
    for (let k = 0; k < samples; k++) {
      total += Math.max(0, Math.min(this.right[k], at + samples) - Math.max(this.left[k], at));
    }

    return total * (256 / (samples * samples));
  }
}

// AIR checks a Bitmap's border on the first unturned draw through
// the sampler. Other Bitmaps of the data share that decision even
// after writes. Only a clear border found before reducing the image
// also applies to the samples of the reduced levels.
type Border = "filled" | "clear" | "reduced";
const borders = new WeakMap<BitmapStore, Border>();

function borderOf(source: BitmapStore, straight: boolean, factor: number): Border {
  const { width, height } = source;
  if ((!source.transparent && !source.holdsAlpha) || width * height > 512 * 512) {
    return "filled";
  }

  const known = borders.get(source);
  if (known !== undefined || !straight) {
    return known ?? "filled";
  }

  const solid = source.solidPixel;
  const clear = solid !== null ? solid === 0 : clearBorder(source.readable, width);
  const border = !clear ? "filled" : factor === 1 ? "clear" : "reduced";
  borders.set(source, border);

  return border;
}

function clearBorder(pixels: Uint32Array, width: number): boolean {
  const last = pixels.length - width;
  for (let x = 0; x < width; x++) {
    if (pixels[x] || pixels[last + x]) {
      return false;
    }
  }

  for (let i = width; i < last; i += width) {
    if (pixels[i] || pixels[i + width - 1]) {
      return false;
    }
  }

  return true;
}

// A renderer can call back into the player while fetching pixels. Each
// active draw has its own grid. The outer draw keeps its numeric buffers
// for reuse, never the source or destination pixels.
export class DrawGrid {
  readonly job = DrawKernel.job();
  readonly coverage = new Coverage();
  readonly matrix: Affine = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  private readonly bounds: PixelRect = { x: 0, y: 0, width: 0, height: 0 };
  private row = new DrawRow(0);

  width = 0;
  height = 0;
  factor = 1;
  smooth = false;
  best = false;
  linear = false;
  translation = false;
  moved = false;
  clearEdge = false;

  /** Keep at most a row of 8,192 pixels between draws. */
  buffers(n: number): DrawRow {
    if (n > 8192) {
      return new DrawRow(n);
    }

    if (this.row.pixels.length < n) {
      this.row = new DrawRow(n);
    }

    return this.row;
  }

  /** First project the outline at the original size, then invert the
   * matrix at the level the sampler will read. The two grids differ
   * even on some translations, e.g. a Bitmap with snapping disabled. */
  place(
    input: Affine,
    source: Pick<BitmapStore, "width" | "height">,
    quality: BitmapQuality,
    smooth: boolean,
    snapping: string | undefined,
    reduce: boolean,
  ): PixelRect | null {
    const { matrix: m, job, bounds } = this;
    this.linear = snapping !== undefined && (quality === "8x8linear" || quality === "16x16linear");
    this.best = quality === "best";
    const samples = samplesOf(quality);
    job.samples = samples;
    m.a = Math.fround(input.a);
    m.b = Math.fround(input.b);
    m.c = Math.fround(input.c);
    m.d = Math.fround(input.d);
    m.tx = Math.trunc((Math.trunc(input.tx * 20) * samples) / 20) / samples;
    m.ty = Math.trunc((Math.trunc(input.ty * 20) * samples) / 20) / samples;

    // A Bitmap can snap even when its data, drawn directly, would keep
    // a fractional translation. "never" leaves the outline in place.
    const tolerance = 1 / (65536 * samples);
    const plain =
      snapping !== undefined &&
      m.a - 1 >= -200 * tolerance &&
      m.a - 1 < 200 * tolerance &&
      m.d - 1 >= -200 * tolerance &&
      m.d - 1 < 200 * tolerance &&
      Math.abs(m.b) <= 320 * tolerance &&
      Math.abs(m.c) <= 320 * tolerance;
    if (snapping === "always" || (plain && snapping === "auto")) {
      m.tx = Math.round(m.tx);
      m.ty = Math.round(m.ty);
    }

    if (plain) {
      m.a = m.d = 1;
      m.b = m.c = 0;
      smooth = false;
    }

    const movedExactly = Number.isInteger(m.tx) && Number.isInteger(m.ty);
    project(m, source.width, source.height, samples, job.corners, bounds);

    // Flash goes through twips before inverting the matrix. Each
    // conversion rounds to single precision, visible on longer rows.
    m.a = Math.fround(20 * Math.fround(m.a / 20));
    m.b = Math.fround(20 * Math.fround(m.b / 20));
    m.c = Math.fround(20 * Math.fround(m.c / 20));
    m.d = Math.fround(20 * Math.fround(m.d / 20));
    let det = m.a * m.d - m.b * m.c;
    if (!Number.isFinite(det) || det === 0) {
      return null;
    }

    if (plain) {
      m.tx = Math.trunc(m.tx);
      m.ty = Math.trunc(m.ty);
    }

    // Flash takes another level while a destination pixel spans at least two source pixels
    // on both axes and both dimensions halve exactly. Translation and coverage stay in place.
    let width = source.width;
    let height = source.height;
    let factor = 1;
    if (reduce) {
      let footprint = footprintOf(m, det);
      while (footprint >= 4 && width > 1 && height > 1 && !(width & 1 || height & 1)) {
        width /= 2;
        height /= 2;
        footprint /= 4;
        factor *= 2;
      }

      if (factor > 1) {
        m.a *= factor;
        m.b *= factor;
        m.c *= factor;
        m.d *= factor;
        det *= factor * factor;
      }
    }

    this.width = width;
    this.height = height;
    this.factor = factor;
    this.translation = movedExactly && m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1;
    this.moved = this.translation && !(plain && snapping === "never");
    if (this.translation) {
      // Whole-pixel moves copy rows directly. Projecting a large width
      // or height in single precision can round past the last texel.
      bounds.x = m.tx;
      bounds.y = m.ty;
      bounds.width = width;
      bounds.height = height;
      // A Bitmap with snapping disabled and a move over the source
      // still use the outline. Keep its far edges exact as well.
      job.corners[2] = job.corners[4] = (m.tx + width) * samples;
      job.corners[5] = job.corners[7] = (m.ty + height) * samples;
    }

    const inverse = job.inverse;
    const xWhole = sampleAxis(inverse, 0, m.d / det, -m.c / det, m.tx, m.ty, factor);
    const yWhole = sampleAxis(inverse, 1, -m.b / det, m.a / det, m.tx, m.ty, factor);
    // AIR takes whole rows when the source starts on a texel and
    // the horizontal step is one pixel, even under vertical scaling.
    const aligned =
      xWhole && yWhole && Math.abs(inverse[0]) === 1 && inverse[1] === 0 && inverse[2] === 0;
    this.smooth = smooth && !aligned;

    return inverse.every(Number.isFinite) ? bounds : null;
  }

  /** Only a Bitmap has pixel snapping and a border decision. Check
   * the pixels after clipping, so a missed draw cannot force a read. */
  edges(source: BitmapStore, snapping: string | undefined, plain: boolean): void {
    const { matrix: m, smooth, factor } = this;
    const straight = m.b === 0 && m.c === 0;
    // A plain move can bypass the sampler. It does not prime the
    // decision for a subsequent draw, even with snapping disabled.
    const inspect = snapping !== undefined && !(plain && this.translation && factor === 1);
    const border = inspect ? borderOf(source, straight, factor) : "filled";
    this.clearEdge = border === "clear" || (factor === 1 && border === "reduced");

    // A smoothing Bitmap reduced on both axes with transparency
    // supplies the edge's alpha itself.
    const fullEdge =
      straight &&
      (border !== "filled" ||
        (snapping !== undefined &&
          smooth &&
          source.transparent &&
          m.a > 0 &&
          m.a < 1 &&
          m.d > 0 &&
          m.d < 1));

    // AIR snaps a border without antialiasing to whole pixels.
    // Round the endpoints in drawing order. A reflection can make
    // this rectangle smaller or even empty.
    if (fullEdge) {
      const { corners, samples } = this.job;
      corners[0] = corners[6] = Math.floor(corners[0] / samples) * samples;
      corners[1] = corners[3] = Math.floor(corners[1] / samples) * samples;
      corners[2] = corners[4] = Math.ceil(corners[2] / samples) * samples;
      corners[5] = corners[7] = Math.ceil(corners[5] / samples) * samples;
    }
  }

  /** A two-texel margin keeps crop boundaries out of bilinear sampling. */
  window(area: PixelRect): PixelRect | null {
    const { width, height, smooth } = this;
    const inverse = this.job.inverse;
    const ia = inverse[0];
    const ib = inverse[1];
    const ic = inverse[2];
    const id = inverse[3];
    const itx = inverse[4];
    const ity = inverse[5];
    const x0 = area.x;
    const x1 = x0 + area.width;
    const y0 = area.y;
    const y1 = y0 + area.height;
    const xa = Math.min(ia * x0, ia * x1) + Math.min(ic * y0, ic * y1) + itx;
    const xb = Math.max(ia * x0, ia * x1) + Math.max(ic * y0, ic * y1) + itx;
    const ya = Math.min(ib * x0, ib * x1) + Math.min(id * y0, id * y1) + ity;
    const yb = Math.max(ib * x0, ib * x1) + Math.max(id * y0, id * y1) + ity;
    const x = Math.max(0, Math.min(width - 1, Math.floor(xa) - 2));
    const y = Math.max(0, Math.min(height - 1, Math.floor(ya) - 2));
    const right = Math.min(
      width,
      Math.max(x + 1, Math.ceil(xb + (smooth ? Math.max(Math.abs(ia), Math.abs(ic)) : 0)) + 2),
    );
    const bottom = Math.min(
      height,
      Math.max(y + 1, Math.ceil(yb + (smooth ? Math.max(Math.abs(ib), Math.abs(id)) : 0)) + 2),
    );
    const w = right - x;
    const h = bottom - y;

    return w * h * 4 < width * height ? { x, y, width: w, height: h } : null;
  }
}
