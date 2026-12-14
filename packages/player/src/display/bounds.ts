// A display object's bounds and hit tests (docs/architecture/rendering.md, "Bounds
// and hit tests"): a SWF shape's recorded rectangles, a drawing's true
// extent, a container's children's through their matrices.
import type { Matrix } from "@swf2es/format";
import { hitsGlyph } from "../text/static.js";
import {
  BitmapObject,
  Clips,
  Container,
  type DisplayObject,
  pickWork,
  ShapeObject,
  StaticTextObject,
  TextObject,
  VideoObject,
} from "./display.js";
import {
  apply,
  behindEye,
  boxThrough,
  concat,
  contains,
  invert,
  isProjective,
  overlaps,
  type Rect,
  transformRect,
  union,
} from "./geometry.js";
import { sliceFor, sliceLayers, withinMask } from "./scale9.js";
import {
  facing,
  flatten,
  inside,
  orientation,
  type Path,
  pointsOf,
  type ShapeLayer,
} from "./shapes.js";
import { TagShape } from "./tag-shapes.js";
import { TextLineObject } from "./textline.js";

const TWIPS = 20;
const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** The matrix from `d`'s space to the stage's (`stage` itself excluded), through every parent, scroll shifts and all. */
export function toStage(d: DisplayObject, stage: DisplayObject | null): Matrix {
  let m = d.placed;
  for (let p = d.parent; p && p !== stage; p = p.parent) {
    m = concat(m, p.placed);
  }

  return m;
}

/**
 * What `d` itself draws, in its own space: null for nothing. `lines` counts
 * the lines' widths. `reported`, what scripts are told: a MorphShape's start,
 * whatever its ratio, and the extent of unpainted paths. Flash includes these in
 * getBounds, width and hitTestObject (the `morph-bounds` and `unpainted-bounds` cases).
 */
export function ownBounds(d: DisplayObject, lines: boolean, reported = false): Rect | null {
  if (d.drawing) {
    return d.drawing.bounds(lines, reported);
  }

  if (d instanceof BitmapObject) {
    const store = d.store;
    return store && (reported || !store.disposed)
      ? { xMin: 0, yMin: 0, xMax: store.width, yMax: store.height }
      : null;
  }

  if (d instanceof TextObject) {
    d.settle();
    const right = d.left + d.width;
    const bottom = d.top + d.height;
    return {
      xMin: Math.min(d.left, right),
      yMin: Math.min(d.top, bottom),
      xMax: Math.max(d.left, right),
      yMax: Math.max(d.top, bottom),
    };
  }

  if (d instanceof TextLineObject) {
    return d.line.bounds;
  }

  if (d instanceof VideoObject) {
    return { xMin: 0, yMin: 0, xMax: d.boxWidth, yMax: d.boxHeight };
  }

  if (d instanceof StaticTextObject) {
    const r = d.definition.definition.bounds;
    return {
      xMin: r.xMin / TWIPS,
      yMin: r.yMin / TWIPS,
      xMax: r.xMax / TWIPS,
      yMax: r.yMax / TWIPS,
    };
  }

  const morph = reported && d instanceof ShapeObject ? d.morph?.morph : null;
  if (morph) {
    const r = (lines ? null : morph.startEdgeBounds) ?? morph.startBounds;
    return {
      xMin: r.xMin / TWIPS,
      yMin: r.yMin / TWIPS,
      xMax: r.xMax / TWIPS,
      yMax: r.yMax / TWIPS,
    };
  }

  if (d instanceof ShapeObject && d.shape) {
    const r = (lines ? null : d.shape.shape.edgeBounds) ?? d.shape.shape.bounds;
    return {
      xMin: r.xMin / TWIPS,
      yMin: r.yMin / TWIPS,
      xMax: r.xMax / TWIPS,
      yMax: r.yMax / TWIPS,
    };
  }

  return null;
}

/**
 * `d`'s bounds in its own space, its children's included: null for an
 * object with nothing in it. A scrolled object's are its scroll's size at
 * (0, 0), whatever it draws, as Flash reports them; masks clip none.
 * `drawn` takes a 3D object in another as drawn, not as reported
 * (placedRect), for the bitmap the other is drawn into. These are the
 * bounds of what is drawn; reportedBounds gives scripts theirs.
 */
export function bounds(d: DisplayObject, lines: boolean, drawn = false): Rect | null {
  return measure(d, lines, drawn, "bounds");
}

/**
 * bounds as scripts are told them: each MorphShape in it measured by its
 * start (ownBounds), for getBounds, getRect, width and height and their
 * setters, hit tests by bounds and hitTestObject, and pixelBounds.
 */
export function reportedBounds(d: DisplayObject, lines: boolean): Rect | null {
  return measure(d, lines, false, "reported");
}

/** Extents for an offscreen render, including glyphs painted below a short embedded field. */
export function paintBounds(d: DisplayObject, lines: boolean, drawn = false): Rect | null {
  return measure(d, lines, drawn, "paint");
}

function measure(
  d: DisplayObject,
  lines: boolean,
  drawn: boolean,
  kind: "bounds" | "reported" | "paint",
): Rect | null {
  const scroll = d.scroll;
  if (scroll) {
    return { xMin: 0, yMin: 0, xMax: scroll.xMax - scroll.xMin, yMax: scroll.yMax - scroll.yMin };
  }

  let r = ownBounds(d, lines, kind === "reported");
  if (kind === "paint" && r && d instanceof TextObject && d.embedFonts && d.model.text) {
    r.yMax = Math.max(r.yMax, d.top + d.textClipBottom(d.scrollV - 1));
  }

  if (d instanceof Container) {
    for (const child of d.children) {
      const b = measure(child, lines, drawn, kind);
      // A 3D child with a corner behind the eye is not drawn, and counts for nothing.
      if (b && !(child.space && behindEye(b, child.placed))) {
        // A scrolled child's rectangle lies where the child does, not where its scroll shifts
        // what it draws to (`placed`): Flash's bounds of the parent hold it there, and it is
        // drawn there.
        const flat = child.scroll && !child.space;
        r = union(r, flat ? transformRect(b, child.matrix) : placedRect(child, b, drawn));
      }
    }
  }

  return r;
}

/**
 * `r`, in the space of `d`, through `d`'s matrix into its parent's space.
 * A 3D object's is the box around what its plane draws in its projector's
 * space, out to whole pixels, taken back to its parent's as a box, as Flash
 * measures it: so under a rotated 2D parent its box there is the box of a
 * box, larger than what is drawn (the `three-d-bounds` case). In a 3D
 * parent, it is its box through its matrix3D's x and y rows, without
 * perspective, as its width is in adl; or, `drawn`, its plane's there,
 * which the parent's bitmap must hold.
 */
export function placedRect(d: DisplayObject, r: Rect, drawn = false): Rect {
  if (!d.space) {
    return transformRect(r, d.placed);
  }

  if (d.parent?.space) {
    return transformRect(r, drawn ? d.placed : d.flatPlaced);
  }

  const { own, back } = d.planes();
  const box = transformRect(r, own);
  return back ? boxThrough(box, back) : box;
}

// Scratch matrices for boundsIn's flat case: getRect and getBounds are asked of every moved
// sprite, every frame, by some movies, and these leave nothing behind for the collector.
const scratchUp: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const scratchDown: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const scratchBoth: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** `m` set to `p`'s six numbers. */
function copyInto(m: Matrix, p: Matrix): void {
  m.a = p.a;
  m.b = p.b;
  m.c = p.c;
  m.d = p.d;
  m.tx = p.tx;
  m.ty = p.ty;
}

/** `m` then `p` into `out`, as concat multiplies two flat matrices; `out` may be `m`. */
function concatInto(out: Matrix, m: Matrix, p: Matrix): void {
  const a = m.a * p.a + m.b * p.c;
  const b = m.a * p.b + m.b * p.d;
  const c = m.c * p.a + m.d * p.c;
  const d = m.c * p.b + m.d * p.d;
  const tx = m.tx * p.a + m.ty * p.c + p.tx;
  const ty = m.tx * p.b + m.ty * p.d + p.ty;
  out.a = a;
  out.b = b;
  out.c = c;
  out.d = d;
  out.tx = tx;
  out.ty = ty;
}

// `placed` of one with a scrollRect, shifted as geometry's shifted shifts it, without a new matrix.
const scratchPlaced: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** `d.placed` if flat, into scratchPlaced where a scroll shifts it; null for a projective one. */
function flatPlaced(d: DisplayObject): Matrix | null {
  if (d.space) {
    const m = d.placed;
    return isProjective(m) ? null : m;
  }

  const m = d.matrix;
  if (isProjective(m)) {
    return null;
  }

  const r = d.scroll;
  if (!r) {
    return m;
  }

  copyInto(scratchPlaced, m);
  scratchPlaced.tx = m.tx - m.a * r.xMin - m.c * r.yMin;
  scratchPlaced.ty = m.ty - m.b * r.xMin - m.d * r.yMin;
  return scratchPlaced;
}

/** toStage into `out`, if every matrix on the way is flat; false, `out` spoilt, otherwise. */
function flatToStage(d: DisplayObject, stage: DisplayObject | null, out: Matrix): boolean {
  const own = flatPlaced(d);
  if (!own) {
    return false;
  }

  copyInto(out, own);
  for (let p = d.parent; p && p !== stage; p = p.parent) {
    const m = flatPlaced(p);
    if (!m) {
      return false;
    }

    concatInto(out, out, m);
  }

  return true;
}

/** `m` inverted in place, as invert does; left as it is, as invert's null is, when flat. */
function invertFlat(m: Matrix): boolean {
  const det = m.a * m.d - m.b * m.c;
  if (det === 0) {
    return false;
  }

  const a = m.d / det;
  const b = -m.b / det;
  const c = -m.c / det;
  const d = m.a / det;
  const tx = (m.c * m.ty - m.d * m.tx) / det;
  const ty = (m.b * m.tx - m.a * m.ty) / det;
  m.a = a;
  m.b = b;
  m.c = c;
  m.d = d;
  m.tx = tx;
  m.ty = ty;
  return true;
}

/**
 * How far adl's bitmap of a filtered object reaches past each rectangle its
 * layer may be cut to (filteredRect in @swf2es/render), right and bottom,
 * in stage pixels: `solid`, a solid layer's, from the pixel the left edge
 * lies on as wide as the object rounded up; `edge`, another's, out to the
 * target's pixel the right edge lies on, a part of a stage pixel where the
 * target has several; `whole`, a ShaderFilter's, a pixel past the one the
 * right edge lies on (wholeBitmap).
 */
export interface BitmapEdges {
  solid: readonly number[];
  edge: readonly number[];
  whole: readonly number[];
}

export const NO_EDGES: BitmapEdges = { solid: [0, 0], edge: [0, 0], whole: [0, 0] };

/** Whether `a` and `b` reach as far past every rectangle. */
export function sameEdges(a: BitmapEdges, b: BitmapEdges): boolean {
  return (
    a === b ||
    (a.solid[0] === b.solid[0] &&
      a.solid[1] === b.solid[1] &&
      a.edge[0] === b.edge[0] &&
      a.edge[1] === b.edge[1] &&
      a.whole[0] === b.whole[0] &&
      a.whole[1] === b.whole[1])
  );
}

/** What bitmapEdges gathers: where all of the object reaches, and where its Shapes do. */
const edges = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  shapeRight: 0,
  shapeBottom: 0,
  any: false,
};

const SNAP = 1e-6;

/**
 * Each object's bitmapEdges, as of the change it was measured at
 * (pickWork.changes) and for the transform and target it was measured for.
 */
const keptEdges = new WeakMap<
  DisplayObject,
  { at: number; key: readonly number[]; edges: BitmapEdges }
>();

/**
 * How far adl's bitmap of `o`, for its filters, reaches past the
 * rectangles its layer may be cut to (BitmapEdges), with `o` drawn through
 * a, b, c and d, its transform to the target in stage pixels, at a whole
 * pixel, into a target of `resolution` pixels a stage pixel. adl's bitmap
 * runs from the pixel its left edge lands on to the one its right edge
 * does, and a Shape's a pixel further right and down (a part of a pixel
 * past 5/8 counts: 0.6 drops, 0.7 holds), which a container holds where
 * its Shape reaches its edge (the `filter-chain-edges` case); where an
 * edge lands is where it is drawn, so a turned or scaled object's edges
 * are measured turned or scaled (`filter-edges-turned`).
 */
export function bitmapEdges(
  o: DisplayObject,
  a = 1,
  b = 0,
  c = 0,
  d = 1,
  resolution = 1,
): BitmapEdges {
  const kept = keptEdges.get(o);
  const key = kept?.key;
  if (
    kept !== undefined &&
    kept.at === pickWork.changes &&
    key?.[0] === a &&
    key[1] === b &&
    key[2] === c &&
    key[3] === d &&
    key[4] === resolution
  ) {
    return kept.edges;
  }

  const measured = measureEdges(o, a, b, c, d, resolution);
  keptEdges.set(o, { at: pickWork.changes, key: [a, b, c, d, resolution], edges: measured });
  return measured;
}

function measureEdges(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  resolution: number,
): BitmapEdges {
  edges.any = false;
  edges.left = Number.POSITIVE_INFINITY;
  edges.top = Number.POSITIVE_INFINITY;
  edges.right = Number.NEGATIVE_INFINITY;
  edges.bottom = Number.NEGATIVE_INFINITY;
  edges.shapeRight = Number.NEGATIVE_INFINITY;
  edges.shapeBottom = Number.NEGATIVE_INFINITY;
  gatherEdges(o, a, b, c, d, 0, 0);
  if (!edges.any) {
    return NO_EDGES;
  }

  const r = pastBases(edges.left, edges.right, edges.shapeRight, resolution);
  const v = pastBases(edges.top, edges.bottom, edges.shapeBottom, resolution);
  return { solid: [r[0], v[0]], edge: [r[1], v[1]], whole: [r[2], v[2]] };
}

/** One axis of bitmapEdges, from `low` to `high` and a Shape's to `shape`: past the solid, the other and the whole rectangle. */
function pastBases(low: number, high: number, shape: number, resolution: number): number[] {
  const bitmap = Math.max(Math.ceil(high - SNAP), Math.floor(shape + 0.375 + SNAP) + 1);
  const r = Number.isFinite(resolution) && resolution > 0 ? resolution : 1;
  return [
    pastBy(bitmap - Math.floor(low + SNAP) - Math.ceil(high - low - SNAP)),
    pastBy(bitmap - Math.ceil(high * r - SNAP) / r),
    pastBy(bitmap - Math.floor(high + SNAP) - 1),
  ];
}

function pastBy(pixels: number): number {
  return Math.min(3, Math.max(0, pixels)) || 0;
}

/** `r`, in the space a to ty takes to the target, into `edges`; a Shape's too where `shape`. */
function addEdges(
  r: Rect,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
  shape: boolean,
): void {
  const x0 = a * r.xMin + c * r.yMin;
  const x1 = a * r.xMax + c * r.yMin;
  const x2 = a * r.xMin + c * r.yMax;
  const x3 = a * r.xMax + c * r.yMax;
  const y0 = b * r.xMin + d * r.yMin;
  const y1 = b * r.xMax + d * r.yMin;
  const y2 = b * r.xMin + d * r.yMax;
  const y3 = b * r.xMax + d * r.yMax;
  const right = Math.max(x0, x1, x2, x3) + tx;
  const bottom = Math.max(y0, y1, y2, y3) + ty;
  edges.any = true;
  edges.left = Math.min(edges.left, Math.min(x0, x1, x2, x3) + tx);
  edges.top = Math.min(edges.top, Math.min(y0, y1, y2, y3) + ty);
  edges.right = Math.max(edges.right, right);
  edges.bottom = Math.max(edges.bottom, bottom);
  if (shape) {
    edges.shapeRight = Math.max(edges.shapeRight, right);
    edges.shapeBottom = Math.max(edges.shapeBottom, bottom);
  }
}

/**
 * `o`'s and its visible children's bounds through a to ty into `edges`,
 * passed as numbers so that the walk makes no matrix for each object.
 */
function gatherEdges(
  o: DisplayObject,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
): void {
  const scroll = o.scroll;
  if (scroll) {
    // Its scroll's size at its origin, as measure has it, of no Shape.
    const r = {
      xMin: 0,
      yMin: 0,
      xMax: scroll.xMax - scroll.xMin,
      yMax: scroll.yMax - scroll.yMin,
    };
    addEdges(r, a, b, c, d, tx, ty, false);
    return;
  }

  const own = ownBounds(o, true);
  if (own) {
    addEdges(own, a, b, c, d, tx, ty, o instanceof ShapeObject);
  }

  if (!(o instanceof Container)) {
    return;
  }

  const children = o.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.visible) {
      continue;
    }

    // A 3D child is measured as a box of its own, and holds no Shape's pixel.
    if (child.space) {
      const r = bounds(child, true, true);
      if (r) {
        addEdges(placedRect(child, r, true), a, b, c, d, tx, ty, false);
      }

      continue;
    }

    // A scrolled child's rectangle lies where the child does, as measure has it.
    const m = child.scroll ? child.matrix : child.placed;
    gatherEdges(
      child,
      m.a * a + m.b * c,
      m.a * b + m.b * d,
      m.c * a + m.d * c,
      m.c * b + m.d * d,
      m.tx * a + m.ty * c + tx,
      m.tx * b + m.ty * d + ty,
    );
  }
}

/** `d`'s bounds in `target`'s space (its own for null), through the stage; `reported`, as scripts are told them. */
export function boundsIn(
  d: DisplayObject,
  target: DisplayObject | null,
  stage: DisplayObject | null,
  lines: boolean,
  reported: boolean,
): Rect {
  const own = (reported ? reportedBounds(d, lines) : bounds(d, lines)) ?? {
    xMin: 0,
    yMin: 0,
    xMax: 0,
    yMax: 0,
  };
  if (!target || target === d) {
    return own;
  }

  // Flat all the way, the common case, the same arithmetic as below's in scratch matrices.
  if (flatToStage(d, stage, scratchUp)) {
    if (target === stage) {
      copyInto(scratchDown, IDENTITY);
    } else if (!flatToStage(target, stage, scratchDown)) {
      return boundsInThrough(d, target, stage, own);
    } else if (!invertFlat(scratchDown)) {
      copyInto(scratchDown, IDENTITY);
    }

    concatInto(scratchBoth, scratchUp, scratchDown);
    return transformRect(own, scratchBoth);
  }

  return boundsInThrough(d, target, stage, own);
}

/** boundsIn where a plane is on the way: up or down through a projective matrix. */
function boundsInThrough(
  d: DisplayObject,
  target: DisplayObject,
  stage: DisplayObject | null,
  own: Rect,
): Rect {
  const up = toStage(d, stage);
  const down = target === stage ? IDENTITY : (invert(toStage(target, stage)) ?? IDENTITY);
  if (!isProjective(up)) {
    return transformRect(own, concat(up, down));
  }

  // Through a plane: a 2D object's only up to where it and the target meet, so that a plane and
  // its inverse do not both go into it, out to whole pixels where they cancel.
  if (!d.space) {
    let common: DisplayObject | null = target;
    while (common && !common.encloses(d)) {
      common = common.parent;
    }

    if (!common || common === stage) {
      return transformRect(own, concat(up, down));
    }

    const toTarget = target === common ? IDENTITY : invert(toStage(target, common));
    return toTarget
      ? transformRect(own, concat(toStage(d, common), toTarget))
      : transformRect(own, concat(up, down));
  }

  // A 3D object's, as Flash measures it: the box on the stage, out to whole pixels, then that
  // box taken into the target's space, a box of a box (the `three-d-bounds` case).
  const box = transformRect(own, up);
  return target === stage ? box : boxThrough(box, down);
}

/**
 * Whether the point (x, y) is within `d`'s bounds, or, for `shape`, on what
 * it or its children draw. The point is in the main root's space, as Flash
 * has it (the corpus's `displayobject_hittestpoint_root`): moving the root
 * moves nothing under the point, moving a loaded SWF's root does. The
 * shape test asks for a root above `d`, the bounds test does not.
 * `pointer`, for the pointer's own pick (Probe).
 */
export function hitsPoint(
  d: DisplayObject,
  x: number,
  y: number,
  shape: boolean,
  root: DisplayObject | null,
  pointer = false,
): boolean {
  const up = toStage(d, root);
  if (isProjective(up) && inHidden3D(d)) {
    return false;
  }

  // In 3D, the bounds are the box around what is drawn on the stage, as Flash tests them.
  if (!shape && isProjective(up)) {
    const r = reportedBounds(d, true);
    return r !== null && !behindEye(r, up) && contains(transformRect(r, up), x, y);
  }

  const toLocal = invert(up);
  if (!toLocal) {
    return false;
  }

  if (!shape) {
    const [lx, ly] = apply(toLocal, x, y);
    const r = reportedBounds(d, true);
    return r !== null && contains(r, lx, ly);
  }

  // A mask is not drawn, and adl hits nothing of it, a script's or a timeline's, nor of what
  // is in it. Nor the stage's shape test, though the stage is a root for what a script puts
  // on it: the one root with no parent.
  if (!underRoot(d) || withinMask(d) || (d.parent === null && d.loaderInfo !== null)) {
    return false;
  }

  // Flash samples half a pixel to the left of the point and on its row: a
  // point on a shape's right edge hits, one on its left, top or bottom edge
  // does not (the corpus's displayobject_hittestpoint_boundary).
  const [lx, ly] = apply(toLocal, x - 0.5, y);
  const probe = { x: x - 0.5, y, root, pointer };
  return drawnAt(d, lx, ly, probe, false) && !clippedAbove(d, probe);
}

/**
 * What this object itself draws under a pointer, without asking its
 * children. For the pointer's own pick (`clips`), the timeline's masks
 * above it clip it too, as Flash picks (the corpus's `mouse_pick_masking`):
 * a list scrolled under a mask layer takes no click where it is hidden.
 */
export function hitsOwnPoint(
  d: DisplayObject,
  x: number,
  y: number,
  root: DisplayObject,
  clips = false,
): boolean {
  if (!underRoot(d) || d.maskOf) {
    return false;
  }

  const toLocal = invert(toStage(d, root));
  if (!toLocal) {
    return false;
  }

  const probe = { x: x - 0.5, y, root, pointer: clips };
  const [lx, ly] = apply(toLocal, probe.x, probe.y);
  return hitsOwnLocal(d, lx, ly, probe, clips);
}

/**
 * hitsOwnPoint with the probe already in `d`'s own space, at (`lx`, `ly`):
 * the pointer's pick carries it down the list, making no matrix per object.
 */
export function hitsOwnLocal(
  d: DisplayObject,
  lx: number,
  ly: number,
  probe: Probe,
  clips = false,
): boolean {
  if (!underRoot(d) || d.maskOf) {
    return false;
  }

  let hit: boolean;
  if (d instanceof TextObject) {
    const r = ownBounds(d, true);
    const scroll = d.scroll;
    hit =
      !!r &&
      contains(r, lx, ly) &&
      (!scroll || contains(scroll, lx, ly)) &&
      (!d.mask || inMask(d.mask, probe));
  } else {
    hit = drawnAt(d, lx, ly, probe, false, false);
  }

  // What clips it is asked only of a hit: a pick tests every object under its
  // containers, and finding the mask layers over one walks its siblings.
  return hit && !clippedAbove(d, probe) && !(clips && clippedByLayers(d, probe));
}

/**
 * Whether a mask or a scroll on `d` or above it, or for the pointer's own
 * pick (`clips`) a timeline's mask layer over it, leaves the probe out:
 * what clips a button clips its hit test state, tested as its child, which
 * a state that holds the button does not meet on its own way up.
 */
export function clippedAt(d: DisplayObject, probe: Probe, clips = false): boolean {
  return clippedFrom(d, probe) || (clips && clippedByLayers(d, probe));
}

/** Whether a mask or a scroll above `d` leaves the probe out. */
function clippedAbove(d: DisplayObject, probe: Probe): boolean {
  return clippedFrom(d.parent, probe);
}

/** Whether a mask or a scroll on `first` or above it leaves the probe out. */
function clippedFrom(first: DisplayObject | null, probe: Probe): boolean {
  for (let p = first; p; p = p.parent) {
    if (p.mask && !p.maskOf && !p.mask.encloses(p) && !inMask(p.mask, probe)) {
      return true;
    }

    const scroll = p.scroll;
    const toLocal = scroll && invert(toStage(p, probe.root));
    if (scroll && toLocal) {
      const [x, y] = apply(toLocal, probe.x, probe.y);
      if (!(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
        return true;
      }
    }
  }

  return false;
}

/** Whether any of the first `n` clip layers open leaves the probe out. */
function outsideLayers(clips: Clips, n: number, probe: Probe): boolean {
  for (let i = 0; i < n; i++) {
    if (!inMask(clips.masks[i], probe)) {
      return true;
    }
  }

  return false;
}

/** Whether a timeline's mask over `d` or over a container above it leaves the probe out. */
function clippedByLayers(d: DisplayObject, probe: Probe): boolean {
  for (let o = d; o.parent; o = o.parent) {
    const clips = new Clips();
    for (const child of o.parent.children) {
      const n = clips.enter(child);
      if (child !== o) {
        continue;
      }

      if (outsideLayers(clips, n, probe)) {
        return true;
      }

      break;
    }
  }

  return false;
}

/** The point a shape test asks of, in the root's space: masks are found from it. */
export interface Probe {
  x: number;
  y: number;
  root: DisplayObject | null;
  /**
   * Whether the pointer's own pick asks, which meets a blending MorphShape's
   * last blend, as Flash's pointer does; a script's test meets nothing of it.
   */
  pointer?: boolean;
}

/**
 * What a shape test meets of `d`: a MorphShape placed at another ratio since
 * the last frame passed is hit nowhere by a script's test, as in adl, and by
 * the pointer's where it was last blended; otherwise its ratio's blend,
 * made now where no frame drawn made it.
 */
function morphLayers(d: ShapeObject, probe: Probe): ShapeLayer[] | undefined {
  if (!d.blending) {
    return d.drawn()?.layers;
  }

  return probe.pointer ? d.shape?.layers : undefined;
}

/** Whether the probe is on `mask`'s fills, where it is: its lines clip nothing; a 3D mask's, all of it. */
function inMask(mask: DisplayObject, probe: Probe): boolean {
  // A 3D mask clips nothing, as Flash draws it.
  if (mask.space) {
    return true;
  }

  const toLocal = invert(toStage(mask, probe.root));
  if (!toLocal) {
    return false;
  }

  const [x, y] = apply(toLocal, probe.x, probe.y);
  return drawnAt(mask, x, y, probe, true);
}

/** Whether a SWF's root, the main one's or a loaded one's, is `d` or above it. */
function underRoot(d: DisplayObject): boolean {
  for (let o: DisplayObject | null = d; o; o = o.parent) {
    if (o.loaderInfo || o.avm1Root) {
      return true;
    }
  }

  return false;
}

/**
 * Whether (x, y), in `d`'s space, is on a fill or a line of `d` or of a
 * child, within the scroll and the masks that clip it. As a mask (`mask`)
 * its lines count for nothing and its own mask is not asked, so that two
 * masks of each other end.
 */
function drawnAt(
  d: DisplayObject,
  x: number,
  y: number,
  probe: Probe,
  mask: boolean,
  children = true,
): boolean {
  const scroll = d.scroll;
  if (scroll && !(x >= scroll.xMin && x < scroll.xMax && y >= scroll.yMin && y < scroll.yMax)) {
    return false;
  }

  if (!mask && d.mask && !d.maskOf && !d.mask.encloses(d) && !inMask(d.mask, probe)) {
    return false;
  }

  // A Bitmap is hit, and masks, over its whole rectangle, transparent pixels and all.
  if (d instanceof BitmapObject) {
    const store = d.store;
    return !!store && !store.disposed && x >= 0 && x < store.width && y >= 0 && y < store.height;
  }

  if (d instanceof StaticTextObject) {
    return hitsGlyph(d.definition, d.glyphs.glyphs, x, y, mask);
  }

  // Device text contributes no stencil coverage. Its children can still mask.
  if (!mask && d instanceof TextLineObject && contains(d.line.bounds, x, y)) {
    return true;
  }

  const drawing = d.drawing;
  let layers: ShapeLayer[] = drawing
    ? facing(drawing.layers, drawing.culled && turnedOver(d), drawing.version)
    : d instanceof ShapeObject
      ? (morphLayers(d, probe) ?? [])
      : [];
  // A 9-slice is hit where it is drawn, its layers as the renderer moves them, and only within
  // its own bounds as drawn unsliced: adl misses an owner's fill that a wider child stretched
  // past them. A mask is not sliced.
  const own =
    layers.length > 0 && !mask && (d.scale9Grid || d.parent?.scale9Grid) ? sliceFor(d) : null;
  if (own) {
    const r = ownBounds(d, true);
    layers =
      r && contains(r, x, y) ? sliceLayers(layers, own.slice, own.m, d.drawing?.version) : [];
  }

  // A library shape's paths, which it may have let go of (tag-shapes.ts), read only for a point
  // near them: a script's or AVM1's shape test of a container asks every shape in it.
  const tag = d instanceof ShapeObject ? d.shape : null;
  if (!own && tag instanceof TagShape && layers === tag.layers && tag.outside(x, y)) {
    layers = [];
  }

  for (const layer of layers) {
    for (const { contours, winding } of layer.fills) {
      // Inside by the fill's rule: an odd number of its contours around the
      // point for even-odd, a non-zero sum of their orientations for non-zero.
      let crossings = 0;
      let sum = 0;
      for (const contour of contours) {
        const box = boxOf(contour);
        if (!near(box, x, y, 0)) {
          continue;
        }

        const flat = flatOf(contour, box);
        if (inside(flat.points, x, y)) {
          crossings++;
          sum += flat.orientation;
        }
      }

      if (winding === "nonZero" ? sum !== 0 : crossings % 2) {
        return true;
      }
    }

    if (layer.meshes?.some((mesh) => inMesh(mesh.positions, x, y))) {
      return true;
    }

    if (mask) {
      continue;
    }

    for (const { line, paths } of layer.strokes) {
      const half = Math.max(line.width / TWIPS, 1) / 2;
      for (const path of paths) {
        const box = boxOf(path);
        if (near(box, x, y, half) && nearPolyline(flatOf(path, box).points, x, y, half)) {
          return true;
        }
      }
    }
  }

  if (children && d instanceof Container) {
    // Masks are not drawn; a timeline's clip no hit test, as Flash's do not. What a clip
    // layer clips is hit only where the layer covers the probe: a clip that plays its mask
    // to an empty frame hides a part from a shape test too (adl, avm1-hit-test-under-mask).
    let clips: Clips | null = null;
    for (const child of d.children) {
      if (child.clipDepth > 0) {
        clips ??= new Clips();
      }

      const n = clips ? clips.enter(child) : 0;
      if (child.clipDepth !== 0 || child.maskOf !== null) {
        continue;
      }

      const toChild = invert(child.placed);
      if (
        toChild &&
        !(child.space && hidden3D(child)) &&
        !(clips && !mask && outsideLayers(clips, n, probe)) &&
        drawnAt(child, ...apply(toChild, x, y), probe, mask)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Whether `d` is turned over on the stage, which decides the triangles a
 * culled drawTriangles keeps there: as the renderer draws it, within a 3D
 * object's own space.
 */
function turnedOver(d: DisplayObject): boolean {
  let turned = false;
  for (let o: DisplayObject | null = d; o && !o.space; o = o.parent) {
    const m = o.matrix;
    if (m.a * m.d - m.b * m.c < 0) {
      turned = !turned;
    }
  }

  return turned;
}

/** Whether (x, y) is in any of the triangles, three points of `positions` each. */
function inMesh(positions: Float32Array, x: number, y: number): boolean {
  const triangle = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < positions.length; i += 6) {
    for (let k = 0; k < 6; k++) {
      triangle[k] = positions[i + k];
    }

    if (inside(triangle, x, y)) {
      return true;
    }
  }

  return false;
}

/** Whether `d` or a 3D object above it has a corner behind the eye, so that none of `d` is drawn. */
function inHidden3D(d: DisplayObject): boolean {
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.space && hidden3D(p)) {
      return true;
    }
  }

  return false;
}

/** Whether a 3D object has a corner behind the eye, which Flash draws none of, and hits none of. */
export function hidden3D(d: DisplayObject): boolean {
  const r = bounds(d, true);
  return r !== null && behindEye(r, d.placed);
}

/** The box around a path, as of its length: a drawing's paths grow as lineTo adds to them. */
interface Box {
  length: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

/** A path as hit tests read it: its polygon, the polygon's orientation, and the box around it. */
interface Flat extends Box {
  points: number[];
  orientation: number;
}

/**
 * The boxes of paths not flattened: their points' and control points',
 * which hold their curves, made with nothing flattened. A drawing redrawn on
 * every frame has new paths each time, most of them far from the pointer,
 * which were flattened for their box alone.
 */
const hulls = new WeakMap<Path, Box>();

/** The path's box: its flattening's where that was made, else its points' and control points'. */
function boxOf(path: Path): Box {
  const flat = flats.get(path);
  if (flat && flat.length === path.length) {
    return flat;
  }

  const kept = hulls.get(path);
  if (kept && kept.length === path.length) {
    return kept;
  }

  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < path.length; ) {
    const end = i + 1 + pointsOf(path[i]) * 2;
    for (let k = i + 1; k < end; k += 2) {
      xMin = Math.min(xMin, path[k]);
      xMax = Math.max(xMax, path[k]);
      yMin = Math.min(yMin, path[k + 1]);
      yMax = Math.max(yMax, path[k + 1]);
    }

    i = end;
  }

  const box = { length: path.length, xMin, yMin, xMax, yMax };
  hulls.set(path, box);

  return box;
}

/** The path flattened: `box` itself where boxOf gave its flattening. */
function flatOf(path: Path, box: Box): Flat {
  return "points" in box ? (box as Flat) : flattened(path);
}

/** Whether (x, y) is within `half` of the box, as it must be to be in or on its path. */
function near(box: Box, x: number, y: number, half: number): boolean {
  // Negated, so a box made NaN by a drawing's NaN point rules nothing out:
  // the full test then skips only the NaN edges, as it did.
  return !(
    x < box.xMin - half ||
    x > box.xMax + half ||
    y < box.yMin - half ||
    y > box.yMax + half
  );
}

/**
 * Paths flattened once, not on every hit test: the pointer asks on every
 * move, of every shape under the point's ancestors, and a curve's chords
 * cost more than a box test that rules most of them out.
 */
const flats = new WeakMap<Path, Flat>();

function flattened(path: Path): Flat {
  const cached = flats.get(path);
  if (cached && cached.length === path.length) {
    return cached;
  }

  const points = flatten(path);
  let [xMin, yMin, xMax, yMax] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 2) {
    xMin = Math.min(xMin, points[i]);
    xMax = Math.max(xMax, points[i]);
    yMin = Math.min(yMin, points[i + 1]);
    yMax = Math.max(yMax, points[i + 1]);
  }

  const flat = {
    length: path.length,
    points,
    orientation: orientation(points),
    xMin,
    yMin,
    xMax,
    yMax,
  };
  flats.set(path, flat);
  return flat;
}

/** Whether (px, py) is within `half` of any segment of the open polyline. */
function nearPolyline(points: number[], px: number, py: number, half: number): boolean {
  for (let i = 2; i < points.length; i += 2) {
    const ax = points[i - 2];
    const ay = points[i - 1];
    const bx = points[i];
    const by = points[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const length2 = dx * dx + dy * dy;
    const t =
      length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
    if (Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= half) {
      return true;
    }
  }

  return false;
}

/** Whether the two objects' bounds in the stage's space overlap. */
export function hitsObject(
  a: DisplayObject,
  b: DisplayObject,
  stage: DisplayObject | null,
): boolean {
  const ra = reportedBounds(a, true);
  const rb = reportedBounds(b, true);
  if (!ra || !rb) {
    return false;
  }

  return overlaps(transformRect(ra, toStage(a, stage)), transformRect(rb, toStage(b, stage)));
}
