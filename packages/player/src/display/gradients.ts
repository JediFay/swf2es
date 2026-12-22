// Gradients as Flash draws them, fitted to adl pixel by pixel: a ramp of
// 256 colours spanned between the stops in Flash's integers, which
// @swf2es/render's ramps.ts builds from a record of them, on the GPU and
// the CPU alike (rampRecord, ramp). A pixel takes a linear gradient's entry
// floor(256 * t), t its place along the gradient at the pixel's top left
// corner, not its centre: x across the gradient square for a linear one,
// the distance out from the focal point to the circle for a radial one,
// whose entry is rounded instead (radialIndex), the last stop at a focal
// point off the centre itself. Pad clamps t, repeat wraps it, and reflect
// mirrors it, as a texture's clamp, repeat and mirrored repeat do with a
// ramp of 256 texels. A gradient whose matrix collapses the plane, which
// has no inverse, is drawn whole in the colour at its square's centre: the
// ramp's middle for a linear one, its first entry for a radial one, and
// for a focal one the centre's place seen from the focus. Flash's fixed
// point drifts a few entries from there across the stage; that drift is
// not followed. One a script begins may keep a row of its matrix, which
// collapsed-gradients.ts settles before it is drawn.
import type { ColorTransform, GradientStop } from "@swf2es/format";
import {
  RAMP_BYTES,
  RAMP_COLORS,
  RAMP_COUNT,
  RAMP_LINEAR,
  RAMP_RATIOS,
  RAMP_STOPS,
  rampOf,
  TO_LINEAR,
} from "@swf2es/render/ramps";

/**
 * A ramp's 256 entries, premultiplied ARGB, of `stops` (at most RAMP_STOPS,
 * as a gradient has): their record (rampRecord) built as the GPU builds it
 * (@swf2es/render's rampOf). Written into `out` where it is given; with
 * `swapped`, each entry's red and blue swapped, the word a little-endian
 * machine keeps a texel's red, green, blue and alpha bytes in.
 */
export function ramp(
  stops: readonly GradientStop[],
  linearRgb: boolean,
  out: Uint32Array = new Uint32Array(256),
  swapped = false,
): Uint32Array {
  rampRecord(RECORD, stops, linearRgb, null);
  return rampOf(RECORD, out, swapped);
}

/** The record ramp builds its entries from. */
const RECORD = new Uint8Array(RAMP_BYTES);

/**
 * The record of a ramp of `stops` into `record` (@swf2es/render's ramps.ts),
 * each stop's straight colour transformed by `ct` first and clamped, as
 * Flash spans them, unless null, and its colour channels taken into 8-bit
 * linear light for `linearRgb`; no stops, one black. Nothing is made: a
 * gradient under a colour transform that changes every frame writes its
 * record in place.
 */
export function rampRecord(
  record: Uint8Array,
  stops: readonly GradientStop[],
  linearRgb: boolean,
  ct: ColorTransform | null,
): void {
  const count = Math.min(stops.length, RAMP_STOPS);
  record[RAMP_COUNT] = Math.max(count, 1);
  record[RAMP_LINEAR] = linearRgb ? 1 : 0;
  if (count === 0) {
    record[RAMP_RATIOS] = 0;
    record.set(BLACK, RAMP_COLORS);
    return;
  }

  for (let i = 0; i < count; i++) {
    const c = stops[i].color;
    let a = c >>> 24;
    let r = (c >>> 16) & 0xff;
    let g = (c >>> 8) & 0xff;
    let b = c & 0xff;
    if (ct) {
      a = toByte(a * ct.aMul + ct.aAdd);
      r = toByte(r * ct.rMul + ct.rAdd);
      g = toByte(g * ct.gMul + ct.gAdd);
      b = toByte(b * ct.bMul + ct.bAdd);
    }

    const x = RAMP_COLORS + i * 4;
    record[RAMP_RATIOS + i] = stops[i].ratio;
    record[x] = linearRgb ? TO_LINEAR[r] : r;
    record[x + 1] = linearRgb ? TO_LINEAR[g] : g;
    record[x + 2] = linearRgb ? TO_LINEAR[b] : b;
    record[x + 3] = a;
  }
}

/** An opaque black stop's colour in a record. */
const BLACK = Uint8Array.of(0, 0, 0, 255);

/**
 * Whether `ct` must be taken into a gradient's stops. Flash transforms a
 * gradient's stops and spans the ramp between them, where a colour
 * transform on the GPU takes each pixel of the ramp: the two agree but
 * where a stop is clamped (`gradient-color-transforms`), or, spanned in
 * linear light (`linearRgb`), where the colour changes at all, as a ramp
 * through linear light is no straight line in the colour transformed.
 */
export function transformsStops(
  stops: readonly GradientStop[],
  linearRgb: boolean,
  ct: ColorTransform,
): boolean {
  if (
    linearRgb &&
    (ct.rMul !== 1 || ct.gMul !== 1 || ct.bMul !== 1 || ct.rAdd || ct.gAdd || ct.bAdd)
  ) {
    return true;
  }

  for (let i = 0; i < stops.length; i++) {
    const c = stops[i].color;
    if (
      outOfByte(((c >>> 24) & 0xff) * ct.aMul + ct.aAdd) ||
      outOfByte(((c >>> 16) & 0xff) * ct.rMul + ct.rAdd) ||
      outOfByte(((c >>> 8) & 0xff) * ct.gMul + ct.gAdd) ||
      outOfByte((c & 0xff) * ct.bMul + ct.bAdd)
    ) {
      return true;
    }
  }

  return false;
}

function outOfByte(v: number): boolean {
  return v < 0 || v > 255;
}

function toByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.floor(v);
}

/** How far out Flash draws a focal point at most, one on the circle too. */
const FOCAL_MOST = 250 / 256;

/** A radial gradient's focal point as Flash draws it, a SWF's or a script's. */
export function drawnFocal(focal: number): number {
  return Math.max(-FOCAL_MOST, Math.min(FOCAL_MOST, focal));
}

/** A region of a shape, in its pixels: where radialPixels computes a radial gradient. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A radial gradient over `region` of the shape, `columns` by `rows` pixels,
 * as premultiplied ARGB: each the ramp's entry (radialIndex) at its top left
 * corner, where Flash samples a pixel. `m` maps the gradient square to the
 * shape. The fill program finds the same place for each fragment
 * (programs.ts, radialPlace); this is the reference its numbers are held
 * to, adl's.
 */
export function radialPixels(
  colors: Uint32Array,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  focal: number,
  spread: number,
  region: Region,
  columns: number,
  rows: number,
): Uint32Array {
  const out = new Uint32Array(columns * rows);
  const f = drawnFocal(focal);
  // The inverse, from the shape to the unit circle (the square is 819.2 a half side); a matrix
  // that collapses the plane, its determinant taken as infinite, takes every point to the centre.
  const det = m.a * m.d - m.b * m.c || Number.POSITIVE_INFINITY;
  const ia = m.d / det / 819.2;
  const ib = -m.b / det / 819.2;
  const ic = -m.c / det / 819.2;
  const id = m.a / det / 819.2;

  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const x = region.x + (i * region.width) / columns - m.tx;
      const y = region.y + (j * region.height) / rows - m.ty;
      const t = radialPlace(ia * x + ic * y, ib * x + id * y, f);
      out[j * columns + i] = colors[radialIndex(t, spread, f)];
    }
  }

  return out;
}

/** Where (px, py) lies from the focal point (f, 0) to the unit circle along the ray through it: 0 at the focus, 1 on the circle. */
export function radialPlace(px: number, py: number, f: number): number {
  const dx = px - f;
  const dy = py;
  const dd = dx * dx + dy * dy;
  // At a focal point off the centre Flash draws the last stop, as though it
  // were on the circle; at the centre of one centred, the first. Within
  // rounding, as the point comes through the matrix's inverse.
  if (dd < 1e-12) {
    return f !== 0 ? 1 : 0;
  }

  // The ray f + s (p - f) meets the circle where s solves |f + s d|^2 = 1.
  const fd = f * dx;
  const s = (-fd + Math.sqrt(fd * fd - dd * (f * f - 1))) / dd;
  return s > 0 ? 1 / s : 1;
}

/** The ramp's entry for place t, spread: 0 pad, 1 reflect, 2 repeat. */
export function index(t: number, spread: number): number {
  return spreadEntry(Math.floor(t * 256), spread);
}

/**
 * A radial gradient's entry for place t, spread as index's, about a focal
 * point at `focal`. adl rounds a radial's place to the nearest entry where
 * it floors a linear one's, and pads one centred with entry 8 out to where
 * its place reaches it: a disc of 8, not a point of 0, at its centre, the
 * same width in entries however large it is drawn. A focus off the centre
 * reads down to 0 beside it.
 */
export function radialIndex(t: number, spread: number, focal: number): number {
  const p = Math.floor(t * 256 + 0.5);
  return Math.max(leastEntry({ radial: true, spread, focal }), spreadEntry(p, spread));
}

/** The least entry a padded radial gradient centred on its circle reads (radialIndex). */
const RADIAL_LEAST = 8;

/** The least entry `fill`'s ramp is read at, a radial one's (radialIndex), 0 for the rest. */
export function leastEntry(fill: { radial: boolean; spread: number; focal: number }): number {
  return fill.radial && fill.spread === 0 && fill.focal === 0 ? RADIAL_LEAST : 0;
}

/** Entry p of a ramp spread as index's: clamped, wrapped or mirrored into it. */
function spreadEntry(p: number, spread: number): number {
  if (spread === 2) {
    return ((p % 256) + 256) % 256;
  }

  if (spread === 1) {
    const m = ((p % 512) + 512) % 512;
    return m < 256 ? m : 511 - m;
  }

  return Math.max(0, Math.min(255, p));
}
