// The fills AVM1's beginGradientFill, lineGradientStyle and beginBitmapFill
// take, read as Flash reads them (adl). It looks at an object's own members
// alone, never at a prototype's, calls no getter, and has a member with one
// for undefined. A clip, a button or a text field is no object to it. All a
// call has is read, in one order, before any of it can refuse the call.
import type { GradientStop, Matrix } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import type { GradientFill } from "../../display/shapes.js";

type Value = avm1.Value;

/** The side of the square a gradient's matrix maps to the shape. */
const SQUARE = 1638.4;

/** A gradient matrix's members, in the order they are read. */
const GRADIENT_MEMBERS = ["a", "b", "c", "d", "e", "g", "h", "r", "w", "x", "y", "tx", "ty"];
const BOX = ["x", "y", "w", "h", "r"];
const MATRIX = ["a", "b", "c", "d", "tx", "ty"];
/** The members used of a 3 by 3 matrix of rows a b c, d e f and g h i, which need no c, f or i. */
const ROWS = ["a", "b", "d", "e", "g", "h"];

/** A number as x87 makes an int of it: cut, or the least one where none holds it. */
export function integer(n: number): number {
  return n > -2147483649 && n < 2147483648 ? Math.trunc(n) : -2147483648;
}

/** An alpha in percent as the byte Flash keeps, in single precision. */
export function alphaByte(alpha: number): number {
  const percent = Math.fround(Math.max(0, Math.min(100, alpha)));
  return Math.fround(Math.fround(percent / 100) * 255) | 0;
}

function plainObject(value: Value): avm1.Avm1Object | null {
  return value instanceof avm1.Avm1Object && value.display === null ? value : null;
}

/** Those of `names` that `value` has of its own, as numbers. */
function members(value: Value, names: readonly string[], version: number): Map<string, number> {
  const object = plainObject(value);
  const found = new Map<string, number>();
  for (const name of names) {
    const own = object?.own(name, version);
    if (own !== undefined) {
      found.set(name, avm1.toNumber(own.value, version));
    }
  }

  return found;
}

/** The numbers of all of `names`, or null where one is missing. */
function all(found: Map<string, number>, names: readonly string[]): number[] | null {
  const numbers: number[] = [];
  for (const name of names) {
    const n = found.get(name);
    if (n === undefined) {
      return null;
    }

    numbers.push(n);
  }

  return numbers;
}

/** A matrix as Flash keeps one: scales within 16.16, NaN left, and the translation cut to twips. */
function matrixOf(a: number, b: number, c: number, d: number, tx: number, ty: number): Matrix {
  const scale = (n: number) => Math.max(-32768, Math.min(32768, n));
  // Past an int's twips, as NaN, it is 0.
  const twips = (n: number) => (Math.abs(n * 20) < 2147483648 ? Math.trunc(n * 20) / 20 : 0);
  return { a: scale(a), b: scale(b), c: scale(c), d: scale(d), tx: twips(tx), ty: twips(ty) };
}

/** Whether a matrix maps nothing anywhere, as one with a NaN among its scales. */
export function isNowhere(m: Matrix): boolean {
  return Number.isNaN(m.a + m.b + m.c + m.d);
}

/**
 * beginBitmapFill's matrix, the identity for anything without all six
 * members. One that moves by NaN, as a `new Matrix(2, 0, 0, 2)` does, or
 * past an int's twips draws as one of no scale.
 */
export function bitmapMatrix(value: Value, version: number): Matrix {
  const [a, b, c, d, tx, ty] = all(members(value, MATRIX, version), MATRIX) ?? [1, 0, 0, 1, 0, 0];
  const matrix = matrixOf(a, b, c, d, tx, ty);
  const lost = !(Math.abs(tx * 20) < 2147483648 && Math.abs(ty * 20) < 2147483648);
  return lost && !isNowhere(matrix) ? matrixOf(0, 0, 0, 0, 0, 0) : matrix;
}

/**
 * A gradient's matrix, whatever the SWF's version: a box of matrixType
 * "box", else a flash.geom.Matrix's six members, else, only where there is
 * no matrixType, a 3 by 3 one's, in pixels across the whole square. Null
 * for anything else.
 */
function gradientMatrix(value: Value, version: number): Matrix | null {
  const found = members(value, GRADIENT_MEMBERS, version);
  const type = plainObject(value)?.own("matrixType", version);
  const isBox = type !== undefined && avm1.stringOf(type.value, version) === "box";
  const box = isBox ? all(found, BOX) : null;
  if (box) {
    const [x, y, w, h, r] = box;
    const cos = Math.cos(r) / SQUARE;
    const sin = Math.sin(r) / SQUARE;
    return matrixOf(w * cos, h * sin, -w * sin, h * cos, x + w / 2, y + h / 2);
  }

  const matrix = all(found, MATRIX);
  if (matrix) {
    const [a, b, c, d, tx, ty] = matrix;
    return matrixOf(a, b, c, d, tx, ty);
  }

  const rows = type === undefined ? all(found, ROWS) : null;
  if (rows) {
    const [a, b, d, e, g, h] = rows;
    return matrixOf(a / SQUARE, b / SQUARE, d / SQUARE, e / SQUARE, g, h);
  }

  return null;
}

/** A primitive as a number, and an object as NaN: its valueOf is not called. */
function primitive(value: Value, version: number): number {
  return avm1.isPrimitive(value) ? avm1.toNumber(value, version) : Number.NaN;
}

/**
 * A gradient's stops, the first 8 of them before SWF 8 and 16 from it, or
 * null for lists that are none or of different lengths, or a ratio out of a
 * byte. Before SWF 8 only a number counts, any other element is 0, and an
 * alpha is a whole percentage.
 */
function stopsOf(
  colors: Value,
  alphas: Value,
  ratios: Value,
  version: number,
): GradientStop[] | null {
  const lists = [colors, alphas, ratios].map(plainObject);
  const lengths = lists.map((o) => primitive(o?.own("length", version)?.value, version) | 0);
  const [length] = lengths;
  if (lists.includes(null) || length < 0 || lengths.some((n) => n !== length)) {
    return null;
  }

  const element = (list: number, i: number) => {
    const value = lists[list]?.own(String(i), version)?.value;
    if (version >= 8) {
      return primitive(value, version);
    }

    return typeof value === "number" ? integer(value) : 0;
  };
  const stops: GradientStop[] = [];
  for (let i = 0; i < Math.min(length, version < 8 ? 8 : 16); i++) {
    const ratio = element(2, i) | 0;
    if (ratio < 0 || ratio > 255) {
      return null;
    }

    const color = ((alphaByte(element(1, i)) << 24) | (element(0, i) & 0xffffff)) >>> 0;
    stops.push({ ratio, color });
  }

  return stops;
}

/** A focal point as Flash keeps it, 255ths cut and taken for 256ths; NaN is the left edge. */
function focalOf(value: Value, version: number): number {
  const n = integer(avm1.toNumber(value, version) * 255);
  return Math.max(-255, Math.min(255, n)) / 256;
}

/**
 * The gradient of beginGradientFill's or lineGradientStyle's arguments, or
 * null where Flash refuses the call: five, and from SWF 8 up to eight, of
 * which none past the matrix refuses it.
 */
export function gradientOf(args: Value[], version: number): GradientFill | null {
  if (args.length < 5 || args.length > (version < 8 ? 5 : 8)) {
    return null;
  }

  const type = avm1.stringOf(args[0], version);
  const matrix = gradientMatrix(args[4], version);
  const spread = args.length > 5 ? avm1.stringOf(args[5], version) : "pad";
  const interpolation = args.length > 6 ? avm1.stringOf(args[6], version) : "RGB";
  const focal = args.length > 7 ? focalOf(args[7], version) : 0;
  const stops = stopsOf(args[1], args[2], args[3], version);
  if ((type !== "linear" && type !== "radial") || !matrix || !stops) {
    return null;
  }

  const radial = type === "radial";
  const gradient: GradientFill = {
    type: "gradient",
    radial,
    focal: radial ? focal : 0,
    stops,
    spread: spread === "reflect" ? 1 : spread === "repeat" ? 2 : 0,
    linearRgb: interpolation === "linearRGB",
    matrix,
  };
  if (isNowhere(matrix)) {
    // Flash's varies, mostly one colour: a linear one's first stop, a radial one's last.
    gradient.stops = radial ? stops.slice(-1) : stops.slice(0, 1);
    gradient.matrix = matrixOf(1, 0, 0, 1, 0, 0);
  }

  return gradient;
}
