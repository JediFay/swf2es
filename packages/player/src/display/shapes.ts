// A shape's records as paths to draw: for each layer (a new set of styles
// starts one), each fill's closed contours and each line's strokes, in
// pixels. Flash fills a region on both sides of an edge: the edge belongs to
// its fill1 as it goes and to its fill0 reversed, so that each fill's edges
// join end to start into closed contours, filled even-odd. An edge with
// one fill on both sides bounds none. Lines stroke the edges they are set
// on, joined where one edge starts where the last ended.
import type { Fill, GradientStop, Line, Matrix, Shape } from "@swf2es/format";
import type { BitmapStore } from "../bitmap/bitmap.js";
import type { ShaderUse } from "../bitmap/pixel-bender.js";
import type { BitmapCharacter } from "./timeline.js";

/**
 * Path commands, flat: 1 x y (move), 2 x y (line), 3 cx cy x y (quadratic
 * curve), 4 c1x c1y c2x c2y x y (cubic curve, which only a Graphics
 * draws), in pixels.
 */
export type Path = number[];

export const MOVE = 1;
export const LINE = 2;
export const CURVE = 3;
export const CUBIC = 4;

/** How many points a command takes. */
export function pointsOf(command: number): number {
  return command === CUBIC ? 3 : command === CURVE ? 2 : 1;
}

/** How a fill's contours decide what is inside: by parity, or by the winding number, as drawPath may ask. */
export type Winding = "evenOdd" | "nonZero";

/** The path as a polygon's points, x y x y..., its curves as eight chords each. */
export function flatten(path: Path): number[] {
  const points: number[] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < path.length; ) {
    const command = path[i];
    if (command === CUBIC) {
      const [c1x, c1y, c2x, c2y, ax, ay] = path.slice(i + 1, i + 7);
      for (let k = 1; k <= 8; k++) {
        const t = k / 8;
        const u = 1 - t;
        points.push(
          u * u * u * x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ax,
          u * u * u * y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ay,
        );
      }

      x = ax;
      y = ay;
      i += 7;
    } else if (command === CURVE) {
      const [cx, cy, ax, ay] = path.slice(i + 1, i + 5);
      for (let k = 1; k <= 8; k++) {
        const t = k / 8;
        const u = 1 - t;
        points.push(
          u * u * x + 2 * u * t * cx + t * t * ax,
          u * u * y + 2 * u * t * cy + t * t * ay,
        );
      }

      x = ax;
      y = ay;
      i += 5;
    } else {
      x = path[i + 1];
      y = path[i + 2];
      points.push(x, y);
      i += 3;
    }
  }

  return points;
}

/** Whether (px, py) is inside the polygon, by the even-odd rule. */
export function inside(points: number[], px: number, py: number): boolean {
  let hit = false;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
    const xi = points[i];
    const yi = points[i + 1];
    const xj = points[j];
    const yj = points[j + 1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      hit = !hit;
    }
  }

  return hit;
}

// The running box of extent: one for every call, as bounds are asked of every drawn shape.
const box = new Float64Array(4);

function take(x: number, y: number): void {
  box[0] = Math.min(box[0], x);
  box[1] = Math.min(box[1], y);
  box[2] = Math.max(box[2], x);
  box[3] = Math.max(box[3], y);
}

/** The quadratic curve from (x, y) through (cx, cy) to (ax, ay), at `t`, into the box. */
function takeCurveAt(
  t: number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  ax: number,
  ay: number,
): void {
  const u = 1 - t;
  take(u * u * x + 2 * u * t * cx + t * t * ax, u * u * y + 2 * u * t * cy + t * t * ay);
}

/** The cubic curve from (x, y) by (c1x, c1y) and (c2x, c2y) to (ax, ay), at `t`, into the box. */
function takeCubicAt(
  t: number,
  x: number,
  y: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  ax: number,
  ay: number,
): void {
  if (!(t > 0 && t < 1)) {
    return;
  }

  const u = 1 - t;
  take(
    u * u * u * x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ax,
    u * u * u * y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ay,
  );
}

/**
 * Where the cubic's derivative on one axis, from p0 by c1 and c2 to p3, is
 * zero within it: the roots of a t² + b t + c, each into the box.
 */
function takeCubicTurns(
  p0: number,
  c1: number,
  c2: number,
  p3: number,
  x: number,
  y: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  ax: number,
  ay: number,
): void {
  const a = -p0 + 3 * c1 - 3 * c2 + p3;
  const b = 2 * (p0 - 2 * c1 + c2);
  const c = c1 - p0;
  if (a === 0) {
    if (b !== 0) {
      takeCubicAt(-c / b, x, y, c1x, c1y, c2x, c2y, ax, ay);
    }

    return;
  }

  const d = b * b - 4 * a * c;
  if (d < 0) {
    return;
  }

  const s = Math.sqrt(d);
  takeCubicAt((-b + s) / (2 * a), x, y, c1x, c1y, c2x, c2y, ax, ay);
  takeCubicAt((-b - s) / (2 * a), x, y, c1x, c1y, c2x, c2y, ax, ay);
}

/**
 * The path's extent, each curve at its true extremes, as [xMin, yMin,
 * xMax, yMax]; null for a path with no points. It allocates only its
 * answer: the bounds of every shape drawn, a pen's redrawn each frame
 * among them, are asked again and again.
 */
export function extent(path: Path): [number, number, number, number] | null {
  box[0] = Number.POSITIVE_INFINITY;
  box[1] = Number.POSITIVE_INFINITY;
  box[2] = Number.NEGATIVE_INFINITY;
  box[3] = Number.NEGATIVE_INFINITY;
  let x = 0;
  let y = 0;
  for (let i = 0; i < path.length; ) {
    const command = path[i];
    if (command === MOVE) {
      // A move alone has no extent: the pen's place counts once a segment leaves it.
      x = path[i + 1];
      y = path[i + 2];
      i += 3;
      continue;
    }

    take(x, y);
    if (command === CURVE) {
      const cx = path[i + 1];
      const cy = path[i + 2];
      const ax = path[i + 3];
      const ay = path[i + 4];
      take(ax, ay);
      // Where the derivative is zero on either axis, if within the curve.
      const dx = x - 2 * cx + ax;
      const tx = dx === 0 ? -1 : (x - cx) / dx;
      if (tx > 0 && tx < 1) {
        takeCurveAt(tx, x, y, cx, cy, ax, ay);
      }

      const dy = y - 2 * cy + ay;
      const ty = dy === 0 ? -1 : (y - cy) / dy;
      if (ty > 0 && ty < 1) {
        takeCurveAt(ty, x, y, cx, cy, ax, ay);
      }

      x = ax;
      y = ay;
      i += 5;
    } else if (command === CUBIC) {
      const c1x = path[i + 1];
      const c1y = path[i + 2];
      const c2x = path[i + 3];
      const c2y = path[i + 4];
      const ax = path[i + 5];
      const ay = path[i + 6];
      take(ax, ay);
      takeCubicTurns(x, c1x, c2x, ax, x, y, c1x, c1y, c2x, c2y, ax, ay);
      takeCubicTurns(y, c1y, c2y, ay, x, y, c1x, c1y, c2x, c2y, ax, ay);
      x = ax;
      y = ay;
      i += 7;
    } else {
      x = path[i + 1];
      y = path[i + 2];
      take(x, y);
      i += 3;
    }
  }

  return box[0] <= box[2] ? [box[0], box[1], box[2], box[3]] : null;
}

/**
 * A bitmap fill the player resolved: of a SWF's bitmap character, or of a
 * BitmapData's store through beginBitmapFill, the matrix in pixels.
 */
export interface ImageFill {
  type: "image";
  image: BitmapCharacter | BitmapStore;
  matrix: Matrix;
  repeat: boolean;
  smooth: boolean;
}

/**
 * A gradient fill, of a SWF's shape or beginGradientFill: radial or not,
 * its stops, at most 16, and its matrix in pixels, which maps the gradient
 * square, -819.2 to 819.2 a side, to the shape.
 */
export interface GradientFill {
  type: "gradient";
  radial: boolean;
  /** Where the focal point lies across the circle, -1 to 1; 0 for one centred. */
  focal: number;
  stops: GradientStop[];
  /** 0 pad, 1 reflect, 2 repeat. */
  spread: number;
  linearRgb: boolean;
  matrix: Matrix;
}

/**
 * A shader fill, of beginShaderFill or lineShaderStyle: its kernel as it
 * was when set, with its parameters and images then, and its matrix in
 * pixels, which maps the kernel's coordinates to the shape's.
 */
export interface ShaderPaint {
  type: "shader";
  use: ShaderUse;
  matrix: Matrix;
}

/**
 * A fill as the player paints it: a solid colour, a bitmap fill of a
 * bitmap the SWF lacks, or a resolved bitmap, gradient or shader.
 */
export type Paint = Fill | ImageFill | GradientFill | ShaderPaint;

/**
 * What fills a line in place of its colour: lineGradientStyle's or
 * lineBitmapStyle's, or a DefineShape4 line's fill, mapped in the shape's
 * space as a fill's paint is.
 */
export type LinePaint = GradientFill | ImageFill;

/**
 * A line and the paths it strokes. `triangles` marks drawTriangles'
 * outlines, each path closed and joined at its start; `path` the lines of
 * drawPath. Flash keeps either's paths as one, drawn once where they
 * overlap, read back together, and counted in a mask, where every other
 * line is left out (scene/mask-fills.ts). A `paint` fills the line's
 * outline, its colour then unused.
 */
export interface Stroke {
  line: Line;
  paths: Path[];
  closes?: Close[];
  triangles?: boolean;
  path?: boolean;
  paint?: LinePaint;
}

/** A fill's contours, filled together with one paint by one rule. */
export interface ShapeFill {
  fill: Paint;
  contours: Path[];
  winding: Winding;
}

export interface ShapeLayer {
  /**
   * The version of the drawing (Graphics) it is of as it last changed, what
   * is made of the layer going by it; none for a layer that never changes,
   * a SWF's or one made of another.
   */
  version?: number;
  fills: ShapeFill[];
  strokes: Stroke[];
  /** drawTriangles' triangles textured through u, v and t, drawn after the fills, under the lines. */
  meshes?: TriangleMesh[];
  /**
   * Where drawTriangles' triangles of the layer lie, drawn or not, as
   * xMin, yMin, xMax, yMax, and the half width of the line set as they
   * were drawn: the bounds count them all, the line's width too.
   */
  extent?: [number, number, number, number, number];
  /**
   * What a culled drawTriangles draws where its object is mirrored on the
   * screen or in a BitmapData's draw, as adl culls there; readGraphicsData
   * reads the layer's own, culled in the drawing's space.
   */
  mirrored?: TriangleParts;
}

/** drawTriangles' fills, one a triangle, its textured triangles and the line around them. */
export interface TriangleParts {
  fills: ShapeLayer["fills"];
  meshes?: TriangleMesh[];
  stroke?: ShapeLayer["strokes"][number];
}

/**
 * A drawing's layers each made into another, as of a version of the drawing:
 * the layers they were made of, as of what version of each (remade).
 */
export interface Remade {
  version: number;
  from: ShapeLayer[];
  versions: (number | undefined)[];
  layers: ShapeLayer[];
}

/**
 * Each of `layers`, as of its drawing's `version`, made into another by
 * `make`; one not changed since `before` as it was made then, so that what
 * is kept of it, tessellated and uploaded, stays.
 */
export function remade(
  before: Remade | null | undefined,
  layers: ShapeLayer[],
  version: number,
  make: (layer: ShapeLayer) => ShapeLayer,
): Remade {
  return {
    version,
    from: layers.slice(),
    versions: layers.map((layer) => layer.version),
    layers: layers.map((layer, i) =>
      before?.from[i] === layer && before.versions[i] === layer.version
        ? before.layers[i]
        : make(layer),
    ),
  };
}

/** Layers as they draw mirrored: the renderer and the hit tests ask on each redraw. */
const mirroredLayers = new WeakMap<ShapeLayer[], Remade>();

/**
 * `layers` as they draw where a transform turns them over (`mirrored`),
 * each culled drawTriangles' the triangles it keeps there. `version` is the
 * drawing's, whose layers change in place.
 */
export function facing(layers: ShapeLayer[], mirrored: boolean, version = 0): ShapeLayer[] {
  if (!mirrored || !layers.some((layer) => layer.mirrored)) {
    return layers;
  }

  const kept = mirroredLayers.get(layers);
  if (kept?.version === version) {
    return kept.layers;
  }

  const made = remade(kept, layers, version, (layer) => {
    const parts = layer.mirrored;
    if (!parts) {
      return layer;
    }

    // The triangles' line is the layer's first; a line set after them goes on in it.
    const rest = layer.strokes.filter((s) => !s.triangles);
    return {
      fills: parts.fills,
      strokes: parts.stroke ? [parts.stroke, ...rest] : rest,
      meshes: parts.meshes,
      extent: layer.extent,
    };
  });
  mirroredLayers.set(layers, made);
  return made.layers;
}

/**
 * Triangles a bitmap fill textures by each vertex's u and v, interpolated
 * in perspective by its t, as drawTriangles draws them: three vertices a
 * triangle, x y each in pixels, and u v t each, t 1 where none was given.
 */
export interface TriangleMesh {
  image: BitmapStore;
  repeat: boolean;
  smooth: boolean;
  positions: Float32Array;
  uvt: Float32Array;
}

/**
 * A line a drawing strokes on from the end of its path `at` to (`x`, `y`),
 * closing a fill's open contour: drawn joined to the path, as Flash draws
 * it, but no part of the drawing's bounds or hit tests, as in Flash.
 */
export interface Close {
  at: number;
  x: number;
  y: number;
}

/** The polygon's orientation: 1 clockwise on a y-down screen, -1 the other way, 0 for no area. */
export function orientation(points: number[]): number {
  let area = 0;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
    area += points[j] * points[i + 1] - points[i] * points[j + 1];
  }

  return Math.sign(area);
}

interface Edge {
  x0: number;
  y0: number;
  /** A curve's control point, or NaN for a straight edge. */
  cx: number;
  cy: number;
  x1: number;
  y1: number;
}

const TWIPS = 20;

function reversed(e: Edge): Edge {
  return { x0: e.x1, y0: e.y1, cx: e.cx, cy: e.cy, x1: e.x0, y1: e.y0 };
}

// If the edges already follow the contour, the next unused edge is always
// the next one in record order. Its path needs no endpoint index.
function orderedContour(edges: Edge[]): Path | null {
  const start = edges[0];
  let x = start.x0;
  let y = start.y0;
  let length = 3;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.x0 !== x || e.y0 !== y || (i > 0 && x === start.x0 && y === start.y0)) {
      return null;
    }

    length += Number.isNaN(e.cx) ? 3 : 5;
    x = e.x1;
    y = e.y1;
  }

  const path = new Array<number>(length);
  path[0] = MOVE;
  path[1] = start.x0 / TWIPS;
  path[2] = start.y0 / TWIPS;
  let i = 3;
  for (const e of edges) {
    if (Number.isNaN(e.cx)) {
      path[i++] = LINE;
    } else {
      path[i++] = CURVE;
      path[i++] = e.cx / TWIPS;
      path[i++] = e.cy / TWIPS;
    }
    path[i++] = e.x1 / TWIPS;
    path[i++] = e.y1 / TWIPS;
  }

  return path;
}

/** Each fill's edges joined into contours: from an edge, the next one that starts where it ends. */
function contours(edges: Edge[]): Path[] {
  const ordered = orderedContour(edges);
  if (ordered) {
    return [ordered];
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let numeric = true;
  for (const e of edges) {
    if (
      !Number.isSafeInteger(e.x0) ||
      !Number.isSafeInteger(e.y0) ||
      !Number.isSafeInteger(e.x1) ||
      !Number.isSafeInteger(e.y1)
    ) {
      numeric = false;
      break;
    }

    minX = Math.min(minX, e.x0, e.x1);
    minY = Math.min(minY, e.y0, e.y1);
    maxX = Math.max(maxX, e.x0, e.x1);
    maxY = Math.max(maxY, e.y0, e.y1);
  }

  const height = maxY - minY + 1;
  // Integer coordinates fit one exact numeric key only while the whole grid fits a safe integer.
  numeric &&= Number.isSafeInteger((maxX - minX + 1) * height);
  const key = (x: number, y: number): number | string =>
    numeric ? (x - minX) * height + (y - minY) : `${x},${y}`;
  const from = new Map<number | string, number>();
  // Links are index + 1, leaving zero for the end; reverse insertion preserves record order.
  const next = new Uint32Array(edges.length);
  for (let i = edges.length - 1; i >= 0; i--) {
    const e = edges[i];
    const at = key(e.x0, e.y0);
    next[i] = from.get(at) ?? 0;
    from.set(at, i + 1);
  }

  const used = new Uint8Array(edges.length);
  const paths: Path[] = [];
  for (let first = 0; first < edges.length; first++) {
    if (used[first]) {
      continue;
    }

    const start = edges[first];
    const path: Path = [MOVE, start.x0 / TWIPS, start.y0 / TWIPS];
    let e = start;
    let i = first;
    for (;;) {
      used[i] = 1;
      if (Number.isNaN(e.cx)) {
        path.push(LINE, e.x1 / TWIPS, e.y1 / TWIPS);
      } else {
        path.push(CURVE, e.cx / TWIPS, e.cy / TWIPS, e.x1 / TWIPS, e.y1 / TWIPS);
      }

      if (e.x1 === start.x0 && e.y1 === start.y0) {
        break;
      }

      const at = key(e.x1, e.y1);
      let candidate = from.get(at) ?? 0;
      while (candidate !== 0 && used[candidate - 1]) {
        candidate = next[candidate - 1];
      }

      if (candidate === 0) {
        from.delete(at);
        break;
      }

      from.set(at, next[candidate - 1]);
      i = candidate - 1;
      e = edges[i];
    }

    paths.push(path);
  }

  return paths;
}

/** The layers a shape draws, in order: each layer's fills, then its lines. */
export function shapeLayers(
  shape: Shape,
  bitmap: (id: number) => BitmapCharacter | null = () => null,
): ShapeLayer[] {
  const layers: ShapeLayer[] = [];
  // A bitmap fill's bitmap, its matrix from twips to pixels; one the SWF lacks stays the SWF's fill.
  const paint = (fill: Fill): Paint => {
    if (fill.type === "linear" || fill.type === "radial" || fill.type === "focal") {
      const g = fill.gradient;
      const m = g.matrix;
      return {
        type: "gradient",
        radial: fill.type !== "linear",
        focal: fill.type === "focal" ? g.focal : 0,
        stops: g.stops.slice(0, 16),
        spread: g.spread <= 2 ? g.spread : 0,
        linearRgb: g.interpolation === 1,
        // The square is in twips as the shape is, so only the translation goes to pixels.
        matrix: { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx / 20, ty: m.ty / 20 },
      };
    }

    const image = fill.type === "bitmap" ? bitmap(fill.bitmap) : null;
    if (fill.type !== "bitmap" || !image) {
      return fill;
    }

    const m = fill.matrix;
    return {
      type: "image",
      image,
      matrix: { a: m.a / 20, b: m.b / 20, c: m.c / 20, d: m.d / 20, tx: m.tx / 20, ty: m.ty / 20 },
      repeat: fill.repeat,
      smooth: fill.smooth,
    };
  };
  // A line's fill painted as a fill is; a solid one, or a bitmap the SWF lacks, is the line's colour.
  const linePaint = (line: Line): LinePaint | undefined => {
    const p = line.fill ? paint(line.fill) : null;
    return p?.type === "gradient" || p?.type === "image" ? p : undefined;
  };
  let fills = shape.fills.map(paint);
  let lines = shape.lines;
  let linePaints = lines.map(linePaint);
  let fillEdges: Edge[][] = fills.map(() => []);
  let strokes: Path[][] = lines.map(() => []);
  let fill0 = 0;
  let fill1 = 0;
  let line = 0;
  let x = 0;
  let y = 0;
  // The stroke being extended, and where it ends.
  let stroke: Path | null = null;
  let strokeX = Number.NaN;
  let strokeY = Number.NaN;

  const flush = () => {
    const layer: ShapeLayer = { fills: [], strokes: [] };
    for (const [i, fill] of fills.entries()) {
      if (fillEdges[i].length) {
        layer.fills.push({ fill, contours: contours(fillEdges[i]), winding: "evenOdd" });
      }
    }

    for (const [i, l] of lines.entries()) {
      if (strokes[i].length) {
        const p = linePaints[i];
        layer.strokes.push(
          p ? { line: l, paths: strokes[i], paint: p } : { line: l, paths: strokes[i] },
        );
      }
    }

    if (layer.fills.length || layer.strokes.length) {
      layers.push(layer);
    }
  };

  const edge = (e: Edge) => {
    // An edge with one fill on both sides is inside it and bounds nothing.
    // Given to it both ways, it would join its fill's contours across that
    // fill, into contours that cross and that the containment tree misfills.
    if (fill0 !== fill1 && fill1 > 0 && fill1 <= fills.length) {
      fillEdges[fill1 - 1].push(e);
    }

    if (fill0 !== fill1 && fill0 > 0 && fill0 <= fills.length) {
      fillEdges[fill0 - 1].push(reversed(e));
    }

    if (line > 0 && line <= lines.length) {
      if (!stroke || strokeX !== e.x0 || strokeY !== e.y0) {
        stroke = [MOVE, e.x0 / TWIPS, e.y0 / TWIPS];
        strokes[line - 1].push(stroke);
      }

      if (Number.isNaN(e.cx)) {
        stroke.push(LINE, e.x1 / TWIPS, e.y1 / TWIPS);
      } else {
        stroke.push(CURVE, e.cx / TWIPS, e.cy / TWIPS, e.x1 / TWIPS, e.y1 / TWIPS);
      }

      strokeX = e.x1;
      strokeY = e.y1;
    }
  };

  for (const r of shape.records) {
    if (r.type === "style") {
      if (r.styles) {
        // New styles: what came before is a layer of its own, drawn first.
        flush();
        fills = r.styles.fills.map(paint);
        lines = r.styles.lines;
        linePaints = lines.map(linePaint);
        fillEdges = fills.map(() => []);
        strokes = lines.map(() => []);
        fill0 = 0;
        fill1 = 0;
        line = 0;
      }

      if (r.moveTo) {
        x = r.moveTo.x;
        y = r.moveTo.y;
      }

      if (r.fill0 !== null) {
        fill0 = r.fill0;
      }

      if (r.fill1 !== null) {
        fill1 = r.fill1;
      }

      if (r.line !== null) {
        line = r.line;
      }

      // A style change or a move starts a new stroke.
      stroke = null;
    } else if (r.type === "line") {
      const e = { x0: x, y0: y, cx: Number.NaN, cy: Number.NaN, x1: x + r.dx, y1: y + r.dy };
      x = e.x1;
      y = e.y1;
      edge(e);
    } else {
      const cx = x + r.cx;
      const cy = y + r.cy;
      const e = { x0: x, y0: y, cx, cy, x1: cx + r.ax, y1: cy + r.ay };
      x = e.x1;
      y = e.y1;
      edge(e);
    }
  }

  flush();
  return layers;
}

/** What a shape keeps of its DefineShape once drawn into layers. */
export type ShapeBounds = Pick<Shape, "bounds" | "edgeBounds">;

/**
 * A shape's bounds alone: its records and styles, hundreds of thousands
 * of objects across a large application's SWFs, go once drawn into layers.
 */
export function boundsOf(shape: Shape): ShapeBounds {
  return { bounds: shape.bounds, edgeBounds: shape.edgeBounds };
}
