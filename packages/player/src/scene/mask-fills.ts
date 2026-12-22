// What a drawing (Graphics) covers as a stencil mask. Flash fills a mask
// whole, by the non-zero rule, whatever its fills' windings: where two of
// its fills wound opposite ways overlap, neither covers. The lines drawPath
// and drawTriangles draw count too, as the outlines Flash strokes them
// into, wound counter-clockwise on the screen, so that over a fill wound
// clockwise they leave a hole; every other line is left out. Here a
// drawing's fills and such outlines are one fill. Flash's sum goes on
// through a mask's children, whose drawings cover here each on its own.
import type { Matrix } from "@swf2es/format";
import { outlineStroke, Writer } from "../display/graphicsdata.js";
import { MOVE, type Path, pointsOf, type ShapeLayer, type Stroke } from "../display/shapes.js";
import { same } from "../display/value-lists.js";
import { strokeWidth } from "./strokes.js";

/** Outlines are worked out in whole 320ths of a stage pixel, finer than the twips Writer divides by. */
const FINE = 16;
const TWIPS = 20;

/**
 * What the points filled together are rounded to, in parts of a pixel, a
 * power of two: edges that fall on each other but for the last bits, as an
 * outline's and its fill's do taken back through a turn, have made libtess2
 * fill what they should leave out.
 */
const GRID = 1024;

/** A drawing's layers as a mask: with lines in it, for the transform (a b c d) and least width. */
interface Covered {
  version: number;
  lined: boolean;
  a: number;
  b: number;
  c: number;
  d: number;
  least: number;
  layers: ShapeLayer[];
}

const covered = new WeakMap<ShapeLayer[], Covered>();

/** Whether a mask takes `stroke` in. */
function counts(stroke: Stroke): boolean {
  return Boolean(stroke.path || stroke.triangles) && stroke.paths.some((p) => p.length > 3);
}

/**
 * The layers a mask draws of a drawing's `layers`, as of its `version`,
 * seen through the linear transform (a b c d), a line at least `least`
 * wide: its fills and the lines that count as one, its meshes after them;
 * or `layers`, where one fill alone draws. The same until they change.
 */
export function maskLayers(
  layers: ShapeLayer[],
  version: number,
  a: number,
  b: number,
  c: number,
  d: number,
  least: number,
): ShapeLayer[] {
  const known = covered.get(layers);
  if (
    known?.version === version &&
    (!known.lined ||
      (same(known.a, a) &&
        same(known.b, b) &&
        same(known.c, c) &&
        same(known.d, d) &&
        same(known.least, least)))
  ) {
    return known.layers;
  }

  let fills = 0;
  let lined = false;
  for (const layer of layers) {
    fills += layer.fills.length;
    lined ||= layer.strokes.some(counts);
  }

  const made = fills > 1 || lined ? [together(layers, a, b, c, d, least)] : layers;
  covered.set(layers, { version, lined, a, b, c, d, least, layers: made });
  return made;
}

function together(
  layers: readonly ShapeLayer[],
  a: number,
  b: number,
  c: number,
  d: number,
  least: number,
): ShapeLayer {
  const contours: Path[] = [];
  const meshes: ShapeLayer["meshes"] = [];
  for (const layer of layers) {
    for (const fill of layer.fills) {
      for (const contour of fill.contours) {
        contours.push(rounded(contour, GRID));
      }
    }

    for (const mesh of layer.meshes ?? []) {
      meshes.push(mesh);
    }

    // Through a transform that flattens the plane, a mask covers nothing.
    if (a * d - b * c !== 0) {
      for (const stroke of layer.strokes) {
        if (counts(stroke)) {
          outlines(contours, stroke, a, b, c, d, least);
        }
      }
    }
  }

  return {
    fills: [{ fill: { type: "solid", color: 0xffffffff }, contours, winding: "nonZero" }],
    strokes: [],
    meshes,
  };
}

/** `path`, its points to whole parts of a pixel, `grid` of them. */
function rounded(path: Path, grid: number): Path {
  const out = path.slice();
  for (let i = 0; i < path.length; ) {
    const end = i + 1 + 2 * pointsOf(path[i]);
    for (i++; i < end; i++) {
      out[i] = Math.round(path[i] * grid) / grid;
    }
  }

  return out;
}

/** `stroke`'s outlines as it is drawn through (a b c d), back in the drawing's space, onto `out`. */
function outlines(
  out: Path[],
  stroke: Stroke,
  a: number,
  b: number,
  c: number,
  d: number,
  least: number,
): void {
  const m: Matrix = { a: a * FINE, b: b * FINE, c: c * FINE, d: d * FINE, tx: 0, ty: 0 };
  const w = new Writer();
  outlineStroke(w, stroke, m, (strokeWidth(stroke.line, a, b, c, d, least) / 2) * FINE * TWIPS);
  const det = (a * d - b * c) * FINE;
  // Finer where the drawing is shown larger.
  const grid = GRID * 2 ** Math.max(0, Math.ceil(Math.log2(Math.hypot(a, b, c, d))));
  let path: Path = [];
  let at = 0;
  for (const command of w.commands) {
    if (command === MOVE) {
      path = [];
      out.push(path);
    }

    path.push(command);
    for (let points = pointsOf(command); points > 0; points--) {
      const x = w.data[at++];
      const y = w.data[at++];
      path.push(
        Math.round(((d * x - c * y) / det) * grid) / grid,
        Math.round(((a * y - b * x) / det) * grid) / grid,
      );
    }
  }
}
