// Gradients a script begins whose matrices collapse the plane, as a box of
// no height does. Flash inverts such a matrix together with the transform
// its object is drawn through, on the stage or into a BitmapData, and
// keeps a row where the product has one left (adl and Flash Player 32): a
// linear gradient still runs along the target's x where the product has a
// scale along it and b or c is 0, and a padded radial one is its last stop
// where both are 0. Any other, and every one of a SWF's own shapes, is the
// colour at its square's centre (scene/shapes.ts).
import type { Matrix } from "@swf2es/format";
import {
  type GradientFill,
  type LinePaint,
  type Paint,
  type Remade,
  remade,
  type ShapeLayer,
} from "./shapes.js";

/** Less than Flash's fixed point holds, as the cosine of an object's quarter turn is. */
const NOTHING = 1 / 65536;

/** Whether `paint` is a gradient whose matrix collapses the plane. */
export function collapsesGradient(paint: Paint): boolean {
  if (paint.type !== "gradient") {
    return false;
  }

  const m = paint.matrix;
  return m.a * m.d - m.b * m.c === 0;
}

/** Layers as last settled, through a transform's linear part: `drawn`, or themselves. */
interface Settled {
  through: Float64Array;
  made: Remade;
  drawn: ShapeLayer[];
}

const settled = new WeakMap<ShapeLayer[], Settled>();

/**
 * `layers` as they draw through the linear transform (a b c d), each
 * gradient of theirs whose matrix collapses the plane one that draws what
 * Flash does there; themselves where all draw as they are. `version` is
 * their drawing's, whose layers change in place.
 */
export function settleGradients(
  layers: ShapeLayer[],
  a: number,
  b: number,
  c: number,
  d: number,
  version: number,
): ShapeLayer[] {
  // Every scale is alike along the axes, so that an object that grows is settled once.
  const upright = still(b) === 0 && still(c) === 0 && still(a) !== 0 && still(d) !== 0;
  const through = Float64Array.of(
    upright ? 1 : still(a),
    upright ? 0 : still(b),
    upright ? 0 : still(c),
    upright ? 1 : still(d),
  );
  const kept = settled.get(layers);
  const before = kept && through.every((n, i) => n === kept.through[i]) ? kept : null;
  if (before?.made.version === version) {
    return before.drawn;
  }

  const made = remade(before?.made, layers, version, (layer) => settleLayer(layer, through));
  const drawn = made.layers.some((layer, i) => layer !== layers[i]) ? made.layers : layers;
  settled.set(layers, { through, made, drawn });
  return drawn;
}

/** `layer` with its gradients settled, itself where each draws as it is. */
function settleLayer(layer: ShapeLayer, through: Float64Array): ShapeLayer {
  const fills = layer.fills.map((f) => settle(f.fill, through));
  const lines = layer.strokes.map((s) => s.paint && settle(s.paint, through));
  if (
    fills.every((fill, i) => fill === layer.fills[i].fill) &&
    lines.every((paint, i) => paint === layer.strokes[i].paint)
  ) {
    return layer;
  }

  return {
    ...layer,
    fills: layer.fills.map((f, i) => ({ ...f, fill: fills[i] })),
    strokes: layer.strokes.map((s, i) => ({ ...s, paint: lines[i] })),
  };
}

function still(n: number): number {
  return Math.abs(n) < NOTHING ? 0 : Math.fround(n);
}

/** `paint` as it draws through `t`, itself unless it is a gradient Flash keeps a row of. */
function settle<P extends Paint | LinePaint>(paint: P, t: Float64Array): P | GradientFill {
  if (paint.type !== "gradient" || !collapsesGradient(paint)) {
    return paint;
  }

  // b and c by floats, where a box turned by half of Math.PI is not quite 0, as in Flash. An a as
  // small overflows Flash's inverse, whose colour then follows the place: here it is the centre's.
  const m = paint.matrix;
  const [ma, mb, mc, md] = [m.a, m.b, m.c, m.d].map(Math.fround);
  const a = still(ma * t[0] + mb * t[2]);
  const b = ma * t[1] + mb * t[3];
  const c = mc * t[0] + md * t[2];
  if (paint.radial) {
    const last = b === 0 && c === 0 && paint.spread === 0 && paint.focal === 0;
    return last ? { ...paint, stops: paint.stops.slice(-1) } : paint;
  }

  return a !== 0 && (b === 0 || c === 0)
    ? { ...paint, matrix: along(t[0] / a, t[2] / a, m) }
    : paint;
}

/** A matrix whose inverse takes (x, y) to x · `x` + y · `y` across the square, about `m`'s centre. */
function along(x: number, y: number, m: Matrix): Matrix {
  const n = x * x + y * y;
  return { a: x / n, b: y / n, c: -y / n, d: x / n, tx: m.tx, ty: m.ty };
}
