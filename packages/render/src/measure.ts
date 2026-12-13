import type { Geometries } from "./geometry.js";
import { ROW_FLOATS, type Rows } from "./rows.js";
import {
  ALPHA,
  ALPHA_MASK,
  BELOW_CLEARED,
  BELOW_INVERTED,
  BELOW_SUBTRACTED,
  DRAW,
  ERASE,
  INVERT,
  KEPT,
  KERNEL,
  LAYER_BEGIN,
  LAYER_END,
  MASK_BEGIN,
  MASK_POP,
  MASK_USE,
  NO_WHOLE,
  type SceneList,
  SUBTRACT,
  WHOLE_ALIASED,
} from "./scene.js";

/**
 * What measuring a frame's layers needs of its target: its size in pixels,
 * its pixels a stage pixel, and its pixels a unit of its own (resolution),
 * which a filtered layer is padded in.
 */
export interface MeasureTarget {
  width: number;
  height: number;
  scale: number;
  resolution: number;
  /**
   * Its pixels a side of a pixel its filters run at, where that is more
   * than one: the samples of a draw into a bitmap, or of a stage whose
   * host averages each screen pixel, whose filtered layers are halved to
   * those pixels before their chains run. A filtered layer then covers
   * whole such pixels, and is padded in them.
   */
  filterPixel?: number;
}

/** A hair, which keeps a padded edge on the pixel it lies on at any resolution. */
const TEXEL_SNAP = 1e-6;

/**
 * A scratch stack of areas, four numbers each: least x and y, greatest x
 * and y, in target pixels. Typed and grown by doubling, never shortened,
 * so that a frame neither boxes its numbers nor makes its store again.
 */
class Areas {
  data = new Float64Array(64);
  /** Numbers in use, four an area. */
  top = 0;

  /** Room for one more area. */
  room(): Float64Array {
    if (this.top + 4 > this.data.length) {
      const grown = new Float64Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }

    return this.data;
  }

  /** An area of nothing, its least past its greatest. */
  pushEmpty(): void {
    this.push(
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    );
  }

  push(left: number, top: number, right: number, bottom: number): void {
    const data = this.room();
    const n = this.top;
    data[n] = left;
    data[n + 1] = top;
    data[n + 2] = right;
    data[n + 3] = bottom;
    this.top = n + 4;
  }

  /** The top area moved onto `to`. */
  moveTop(to: Areas): void {
    const data = to.room();
    const from = this.data;
    const n = this.top - 4;
    const t = to.top;
    data[t] = from[n];
    data[t + 1] = from[n + 1];
    data[t + 2] = from[n + 2];
    data[t + 3] = from[n + 3];
    to.top = t + 4;
    this.top = n;
  }
}

const areas = new Areas();
const clips = new Areas();
// Each open layer's cut, as an area: an alpha mask's rectangle in it (ALPHA_MASK).
const cuts = new Areas();
// The open layers by number, innermost last, `openTop` of them.
let open = new Int32Array(16);
let openTop = 0;
// drawnArea's area as it is measured.
const drawn = new Float64Array(4);
// A draw's own area, as a fresh layer's items take it.
const own = new Float64Array(4);

/**
 * What each open fresh layer has had drawn in it, in order (belowOf): five
 * numbers an item, the whole pixels it may touch, least x and y and past
 * the greatest, then what a pixel it alone drew reads as (BELOW_INVERTED
 * and the rest, 0 for as it is stored).
 */
let items = new Float64Array(80);
let itemTop = 0;
// Where each open layer's items begin, as `open`.
let itemFrom = new Int32Array(16);
// The most items a layer keeps apart, past which they are taken as one drawn as it is stored.
const MOST_ITEMS = 32;
// Pixels an item is taken to reach past its box each way, as layers are: a snapped vertex may lie
// a part of a pixel past it, and a sample there may make two items share the pixel.
const ITEM_SLACK = 1;
// How deep in a mask's own draws, which draw nothing, the walk is.
let maskDraws = 0;

/**
 * Each layer's rectangle of the target (SceneList.layerRect), from what is
 * drawn in it: its draws' geometries placed by their rows, a mask's own
 * draws apart, what a mask clips cut to that mask's draws as it pops, and
 * the rectangles of the layers in it; out to whole pixels and a pixel more
 * each way, cut to the target. An alpha mask's layer is no part of the
 * unfiltered layer it ends, which it cuts to its own rectangle instead, as
 * nothing of that layer shows past it. What is drawn is what is measured,
 * so a layer covers its draws however they came to be where they are. A
 * filtered layer is measured as PixiJS's filter system measures it, which
 * the filters' exactness rules were found with: cut to the target, out to
 * whole pixels, then padded, not cut again; where nothing is drawn in it,
 * it draws nothing.
 */
export function measureLayers(
  scene: SceneList,
  rows: Rows,
  geometries: Geometries,
  target: MeasureTarget,
): void {
  if (scene.layerCount === 0) {
    return;
  }

  areas.top = 0;
  clips.top = 0;
  cuts.top = 0;
  openTop = 0;
  itemTop = 0;
  maskDraws = 0;
  areas.pushEmpty();
  const k = target.scale;
  const box = geometries.box;
  const m = rows.data;

  for (let i = 0; i < scene.length; i++) {
    switch (scene.kind[i]) {
      case DRAW:
        if (maskDraws === 0 && openTop > 0 && scene.fresh[open[openTop - 1]] === 1) {
          own[0] = Number.POSITIVE_INFINITY;
          own[1] = Number.POSITIVE_INFINITY;
          own[2] = Number.NEGATIVE_INFINITY;
          own[3] = Number.NEGATIVE_INFINITY;
          placeDraw(scene, i, box, m, k, own, 4);
          if (own[2] >= own[0] && own[3] >= own[1]) {
            unionTop(own[0], own[1], own[2], own[3]);
            addItem(itemFrom[openTop - 1], own[0], own[1], own[2], own[3], 0);
          }
        } else {
          placeDraw(scene, i, box, m, k, areas.data, areas.top);
        }

        break;

      case MASK_BEGIN:
        // The mask's own draws, measured apart.
        areas.pushEmpty();
        maskDraws++;
        break;
      case LAYER_BEGIN:
        if (openTop === open.length) {
          const grown = new Int32Array(open.length * 2);
          grown.set(open);
          open = grown;
          const from = new Int32Array(itemFrom.length * 2);
          from.set(itemFrom);
          itemFrom = from;
        }

        itemFrom[openTop] = itemTop;
        open[openTop++] = scene.geometry[i];
        areas.pushEmpty();
        cuts.push(
          Number.NEGATIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          Number.POSITIVE_INFINITY,
          Number.POSITIVE_INFINITY,
        );
        break;
      case MASK_USE:
        // The mask's draws clip what follows, measured apart till it pops.
        areas.moveTop(clips);
        areas.pushEmpty();
        maskDraws--;
        break;
      case MASK_POP: {
        const a = areas.data;
        const n = areas.top;
        const cl = clips.data;
        const c = clips.top;
        const left = Math.max(a[n - 4], cl[c - 4]);
        const top = Math.max(a[n - 3], cl[c - 3]);
        const right = Math.min(a[n - 2], cl[c - 2]);
        const bottom = Math.min(a[n - 1], cl[c - 1]);
        areas.top = n - 4;
        clips.top = c - 4;
        if (right > left && bottom > top) {
          unionTop(left, top, right, bottom);
        }

        break;
      }

      case LAYER_END: {
        const a = areas.data;
        const n = areas.top;
        itemTop = itemFrom[openTop - 1];
        const layer = open[--openTop];
        const parent = openTop > 0 ? open[openTop - 1] : -1;
        const pad = scene.pads[layer];
        const cut = cuts.data;
        const c = cuts.top - 4;
        if (pad < 0) {
          const left = Math.max(0, Math.floor(a[n - 4]) - 1, cut[c]);
          const top = Math.max(0, Math.floor(a[n - 3]) - 1, cut[c + 1]);
          const right = Math.min(target.width, Math.ceil(a[n - 2]) + 1, cut[c + 2]);
          const bottom = Math.min(target.height, Math.ceil(a[n - 1]) + 1, cut[c + 3]);
          if (parent >= 0) {
            const x0 = Math.floor(a[n - 4]);
            const y0 = Math.floor(a[n - 3]);
            belowOf(
              scene,
              scene.geometry[i],
              layer,
              parent,
              x0,
              y0,
              Math.ceil(a[n - 2]) - x0,
              Math.ceil(a[n - 1]) - y0,
            );
          }

          areas.top = n - 4;
          cuts.top = c;
          if (scene.geometry[i] === ALPHA_MASK) {
            // Not taken into the layer it ends, which it cuts to its rectangle: to nothing, where it
            // has none.
            if (right > left && bottom > top) {
              scene.layerRect(layer, left, top, right - left, bottom - top);
            }

            const p = c - 4;
            if (p >= 0) {
              cut[p] = Math.max(cut[p], left);
              cut[p + 1] = Math.max(cut[p + 1], top);
              cut[p + 2] = Math.min(cut[p + 2], right);
              cut[p + 3] = Math.min(cut[p + 3], bottom);
            }

            break;
          }

          if (right > left && bottom > top) {
            scene.layerRect(layer, left, top, right - left, bottom - top);
            unionTop(left, top, right, bottom);
          }

          break;
        }

        // The view puts no alpha mask straight in a filtered layer, which would run its filters on
        // what the mask left (cuts).
        cuts.top = c;
        const kept = scene.areas;
        for (let k = 0; k < 4; k++) {
          kept[layer * 4 + k] = a[n - 4 + k];
        }

        filteredRect(
          scene.areas,
          layer * 4,
          pad,
          target,
          scene.layers,
          layer * 4,
          scene.wholes[layer],
          scene.objects,
          scene.solids[layer] === 1,
        );
        areas.top = n - 4;
        const r = scene.layers;
        const at = layer * 4;
        if (r[at + 2] > 0) {
          unionTop(r[at], r[at + 1], r[at] + r[at + 2], r[at + 1] + r[at + 3]);
        }

        if (parent >= 0) {
          belowOf(scene, scene.geometry[i], layer, parent, r[at], r[at + 1], r[at + 2], r[at + 3]);
        }

        break;
      }

      case KEPT: {
        // A kept output covers its rectangle, which its owner placed.
        const r = scene.layers;
        const at = scene.geometry[i] * 4;
        if (r[at + 2] > 0 && r[at + 3] > 0) {
          unionTop(r[at], r[at + 1], r[at] + r[at + 2], r[at + 1] + r[at + 3]);
          if (openTop > 0) {
            const layer = scene.geometry[i];
            belowOf(
              scene,
              scene.blend[i],
              layer,
              open[openTop - 1],
              r[at],
              r[at + 1],
              r[at + 2],
              r[at + 3],
            );
          }
        }

        break;
      }
    }
  }
}

/**
 * The rectangle a filtered layer padded by `pad` units covers, from its
 * area (least x and y, greatest x and y in target pixels, from `area[at]`)
 * as PixiJS's filter system has it (FilterSystem's _calculateFilterArea): in
 * units, the area cut to the target, out to whole pixels at the
 * resolution, or to whole stage pixels as `whole` says (SceneList.wholes),
 * padded; nothing where it has no size then; its edges snapped to the
 * pixels they lie on. Into `out` from `to`: x, y, width, height, of no
 * size for nothing. A whole layer's object, uncut, goes into `objects` at
 * `to` too (SceneList.objects). The bitmap of a display object's filters
 * (`solid`, SceneList.solids) starts on the stage pixel its object's left
 * edge lies on and is as many pixels wide as the object, rounded up, as
 * adl's is: a square of 10 at x + 0.3 covers x to x + 10, one of 10.9 at x
 * covers x to x + 11. Padded by the reach, a pixel at least, its edge
 * texels are clear, which the filters' clamped reads take past it. On a
 * target whose filters run at pixels of several of its own
 * (MeasureTarget.filterPixel), all of it is in those, the rectangle whole
 * ones.
 */
export function filteredRect(
  area: ArrayLike<number>,
  at: number,
  pad: number,
  target: MeasureTarget,
  out: Int32Array,
  to: number,
  whole = NO_WHOLE,
  objects: Float64Array | null = null,
  solid = false,
): void {
  const f = target.filterPixel ?? 1;
  if (f > 1) {
    // Measured in the pixels its filters run at, as a target of them would have it: then every
    // edge lies on one, and the layer halves to them whole.
    for (let k = 0; k < 4; k++) {
      coarseArea[k] = area[at + k] / f;
    }

    coarse.width = target.width / f;
    coarse.height = target.height / f;
    coarse.scale = target.scale / f;
    coarse.resolution = target.resolution;
    filteredRect(coarseArea, 0, pad, coarse, out, to, whole, objects, solid);
    // Its object's rectangle too, written where the area has a size.
    const placed =
      objects !== null &&
      whole !== NO_WHOLE &&
      coarseArea[2] > coarseArea[0] &&
      coarseArea[3] > coarseArea[1];

    for (let k = 0; k < 4; k++) {
      out[to + k] *= f;
      if (placed) {
        objects[to + k] *= f;
      }
    }

    return;
  }

  const res = target.resolution;
  let x0 = area[at] / res;
  let y0 = area[at + 1] / res;
  let x1 = area[at + 2] / res;
  let y1 = area[at + 3] / res;
  out[to] = 0;
  out[to + 1] = 0;
  out[to + 2] = 0;
  out[to + 3] = 0;
  if (!(x1 > x0 && y1 > y0)) {
    return;
  }

  if (whole !== NO_WHOLE) {
    // Flash's bitmap of the object, of whole stage pixels, whatever the stage's scale; cut to the
    // target only after.
    const k = target.scale;
    const object = wholeBitmap(
      area[at] / k,
      area[at + 1] / k,
      area[at + 2] / k,
      area[at + 3] / k,
      whole,
    );
    const ox0 = object[0] * k;
    const oy0 = object[1] * k;
    const ox1 = object[2] * k;
    const oy1 = object[3] * k;
    if (objects) {
      objects[to] = ox0;
      objects[to + 1] = oy0;
      objects[to + 2] = ox1 - ox0;
      objects[to + 3] = oy1 - oy0;
    }

    x0 = Math.max(ox0, 0) / res - pad;
    y0 = Math.max(oy0, 0) / res - pad;
    x1 = Math.min(ox1, target.width) / res + pad;
    y1 = Math.min(oy1, target.height) / res + pad;
  } else if (solid) {
    // In stage pixels, whatever the stage's scale; cut to the target only after.
    const k = target.scale;
    const sx = Math.floor(area[at] / k + TEXEL_SNAP);
    const sy = Math.floor(area[at + 1] / k + TEXEL_SNAP);
    const sw = Math.ceil((area[at + 2] - area[at]) / k - TEXEL_SNAP);
    const sh = Math.ceil((area[at + 3] - area[at + 1]) / k - TEXEL_SNAP);
    x0 = Math.max(sx * k, 0) / res - pad;
    y0 = Math.max(sy * k, 0) / res - pad;
    x1 = Math.min((sx + sw) * k, target.width) / res + pad;
    y1 = Math.min((sy + sh) * k, target.height) / res + pad;
  } else {
    // Each edge moved in alone, as Bounds.fitBounds does: an area off the target turns inside out,
    // and its padding may yet give it a size.
    x0 = Math.floor(Math.max(x0, 0) * res) / res - pad;
    y0 = Math.floor(Math.max(y0, 0) * res) / res - pad;
    x1 = Math.ceil(Math.min(x1, target.width / res) * res) / res + pad;
    y1 = Math.ceil(Math.min(y1, target.height / res) * res) / res + pad;
  }

  if (!(x1 - x0 > 0 && y1 - y0 > 0)) {
    return;
  }

  const left = Math.floor(x0 * res + TEXEL_SNAP);
  const top = Math.floor(y0 * res + TEXEL_SNAP);
  out[to] = left;
  out[to + 1] = top;
  out[to + 2] = Math.ceil(x1 * res - TEXEL_SNAP) - left;
  out[to + 3] = Math.ceil(y1 * res - TEXEL_SNAP) - top;
}

/** A filtered layer's area and target in the pixels its filters run at (MeasureTarget.filterPixel). */
const coarseArea = new Float64Array(4);
const coarse: MeasureTarget = { width: 0, height: 0, scale: 1, resolution: 1 };

/** What wholeBitmap gives, read before it is asked again. */
const bitmap = [0, 0, 0, 0];

/**
 * Flash's bitmap of an object of bounds x0, y0 to x1, y1 in stage pixels:
 * the bounds out to twips, then antialiased (WHOLE_SMOOTH) the pixels its
 * edges touch and one more right and down where an edge lies on one,
 * aliased (WHOLE_ALIASED) those whose centres it covers.
 */
export function wholeBitmap(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  whole: number,
): number[] {
  x0 = Math.floor(x0 * 20 + TEXEL_SNAP) / 20;
  y0 = Math.floor(y0 * 20 + TEXEL_SNAP) / 20;
  x1 = Math.ceil(x1 * 20 - TEXEL_SNAP) / 20;
  y1 = Math.ceil(y1 * 20 - TEXEL_SNAP) / 20;
  if (whole === WHOLE_ALIASED) {
    bitmap[0] = Math.ceil(x0 - 0.5);
    bitmap[1] = Math.ceil(y0 - 0.5);
    bitmap[2] = Math.ceil(x1 - 0.5);
    bitmap[3] = Math.ceil(y1 - 0.5);
  } else {
    bitmap[0] = Math.floor(x0);
    bitmap[1] = Math.floor(y0);
    bitmap[2] = Math.floor(x1) + 1;
    bitmap[3] = Math.floor(y1) + 1;
  }

  return bitmap;
}

/**
 * The area of the target the draws from entry `from` on cover, at `scale`
 * target pixels a stage pixel, masks' own draws apart and nothing cut by
 * the masks: into `out`, its least x and y, then its greatest, in target
 * pixels; nothing drawn leaves the least past the greatest.
 */
export function drawnArea(
  scene: SceneList,
  rows: Rows,
  geometries: Geometries,
  from: number,
  scale: number,
  out: number[],
): void {
  drawn[0] = Number.POSITIVE_INFINITY;
  drawn[1] = Number.POSITIVE_INFINITY;
  drawn[2] = Number.NEGATIVE_INFINITY;
  drawn[3] = Number.NEGATIVE_INFINITY;
  let defining = 0;
  for (let i = from; i < scene.length; i++) {
    switch (scene.kind[i]) {
      case DRAW:
        if (defining === 0) {
          placeDraw(scene, i, geometries.box, rows.data, scale, drawn, 4);
        }

        break;
      case MASK_BEGIN:
        defining++;
        break;
      case MASK_USE:
        defining--;
        break;
    }
  }

  out[0] = drawn[0];
  out[1] = drawn[1];
  out[2] = drawn[2];
  out[3] = drawn[3];
}

/**
 * Entry `i`'s geometry box placed by its row at `k` target pixels a stage
 * pixel, taken into the area that ends before `stack[n]`.
 */
function placeDraw(
  scene: SceneList,
  i: number,
  box: Float32Array,
  m: Float32Array,
  k: number,
  stack: Float64Array,
  n: number,
): void {
  const g = scene.geometry[i] * 4;
  const x0 = box[g];
  const y0 = box[g + 1];
  const x1 = box[g + 2];
  const y1 = box[g + 3];
  if (!(x1 >= x0 && y1 >= y0)) {
    return;
  }

  const r = scene.row[i] * ROW_FLOATS;
  const a = m[r] * k;
  const b = m[r + 1] * k;
  const c = m[r + 2] * k;
  const d = m[r + 3] * k;
  const tx = m[r + 4] * k;
  const ty = m[r + 5] * k;
  // The box's corners placed: each of the least and greatest a coordinate takes, by sign.
  stack[n - 4] = Math.min(stack[n - 4], tx + Math.min(a * x0, a * x1) + Math.min(c * y0, c * y1));
  stack[n - 3] = Math.min(stack[n - 3], ty + Math.min(b * x0, b * x1) + Math.min(d * y0, d * y1));
  stack[n - 2] = Math.max(stack[n - 2], tx + Math.max(a * x0, a * x1) + Math.max(c * y0, c * y1));
  stack[n - 1] = Math.max(stack[n - 1], ty + Math.max(b * x0, b * x1) + Math.max(d * y0, d * y1));
}

/**
 * How what is drawn in mode `mode` over a fresh layer's pixel nothing drew
 * reads to what is drawn over it later (SceneList.below).
 */
function itemReads(mode: number): number {
  switch (mode) {
    case INVERT:
      return BELOW_INVERTED;
    case SUBTRACT:
      return BELOW_SUBTRACTED;
    case ERASE:
    case ALPHA:
      return BELOW_CLEARED;
    default:
      return 0;
  }
}

/**
 * An item drawn into the open fresh layer whose items begin at `from`, the
 * last, over the area from `left`, `top` to `right`, `bottom` in target
 * pixels, read as `reads` says (itemReads): taken in with the last where
 * both read as they are stored, as only items that read otherwise tell
 * blends anything (belowOf); all its items taken as one so read past
 * MOST_ITEMS.
 */
function addItem(
  from: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
  reads: number,
): void {
  if (!(right > left && bottom > top)) {
    return;
  }

  const x0 = Math.floor(left) - ITEM_SLACK;
  const y0 = Math.floor(top) - ITEM_SLACK;
  const x1 = Math.ceil(right) + ITEM_SLACK;
  const y1 = Math.ceil(bottom) + ITEM_SLACK;
  const last = itemTop - 5;
  if (reads === 0 && last >= from && items[last + 4] === 0) {
    items[last] = Math.min(items[last], x0);
    items[last + 1] = Math.min(items[last + 1], y0);
    items[last + 2] = Math.max(items[last + 2], x1);
    items[last + 3] = Math.max(items[last + 3], y1);
    return;
  }

  if (itemTop - from >= MOST_ITEMS * 5) {
    for (let at = from + 5; at < itemTop; at += 5) {
      items[from] = Math.min(items[from], items[at]);
      items[from + 1] = Math.min(items[from + 1], items[at + 1]);
      items[from + 2] = Math.max(items[from + 2], items[at + 2]);
      items[from + 3] = Math.max(items[from + 3], items[at + 3]);
    }

    items[from + 4] = 0;
    itemTop = from + 5;
    addItem(from, left, top, right, bottom, 0);
    return;
  }

  if (itemTop + 5 > items.length) {
    const grown = new Float64Array(items.length * 2);
    grown.set(items);
    items = grown;
  }

  items[itemTop] = x0;
  items[itemTop + 1] = y0;
  items[itemTop + 2] = x1;
  items[itemTop + 3] = y1;
  items[itemTop + 4] = reads;
  itemTop += 5;
}

/**
 * The layer `layer`, of blend mode `mode`, ended or a kept output's, in
 * layer `parent`, over the whole pixels from `x`, `y`, `width` by `height`
 * that it may touch: where `parent` is fresh, how what lies under it there
 * reads (SceneList.below), and it an item of `parent`'s. adl shows a pixel
 * one object alone drew in a fresh layer as the object is, but blends what
 * is drawn over it later with what the object's mode would have left over
 * nothing. A pixel's own colour cannot tell which, so a blend is told from
 * what was drawn before it: where all under it are of one mode that reads
 * otherwise than it is stored, and none of them meets another there, each
 * pixel under it that was drawn was drawn by one of them alone. Anything
 * else under it, and it reads them as they are stored.
 */
function belowOf(
  scene: SceneList,
  mode: number,
  layer: number,
  parent: number,
  x0: number,
  y0: number,
  width: number,
  height: number,
): void {
  if (scene.fresh[parent] !== 1 || mode === ALPHA_MASK || !(width > 0 && height > 0)) {
    return;
  }

  const x1 = x0 + width;
  const y1 = y0 + height;
  const from = itemFrom[openTop - 1];
  let reads = 0;
  if (mode < KERNEL) {
    for (let a = from; a < itemTop; a += 5) {
      if (!(items[a] < x1 && x0 < items[a + 2] && items[a + 1] < y1 && y0 < items[a + 3])) {
        continue;
      }

      if (items[a + 4] === 0 || (reads !== 0 && items[a + 4] !== reads)) {
        reads = 0;
        break;
      }

      reads = items[a + 4];
      for (let b = from; b < a; b += 5) {
        if (
          items[b + 4] !== 0 &&
          Math.max(items[a], items[b], x0) < Math.min(items[a + 2], items[b + 2], x1) &&
          Math.max(items[a + 1], items[b + 1], y0) < Math.min(items[a + 3], items[b + 3], y1)
        ) {
          reads = -1;
          break;
        }
      }

      if (reads < 0) {
        reads = 0;
        break;
      }
    }
  }

  scene.below[layer] = reads;
  addItem(from, x0, y0, x1, y1, itemReads(mode));
}

/** The open area on top grown to take in the rectangle. */
function unionTop(left: number, top: number, right: number, bottom: number): void {
  const a = areas.data;
  const n = areas.top;
  a[n - 4] = Math.min(a[n - 4], left);
  a[n - 3] = Math.min(a[n - 3], top);
  a[n - 2] = Math.max(a[n - 2], right);
  a[n - 1] = Math.max(a[n - 1], bottom);
}
