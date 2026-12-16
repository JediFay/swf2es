import type { Matrix } from "@swf2es/format";
import { type DisplayObject, LOCAL_MATRIX } from "../display/displayobject.js";
import { concat, sameLinear } from "../display/geometry.js";

/** The six matrix fields are scratch for the midpoint, never the object's own matrix. */
interface Sample extends Matrix {
  parent: number;
  stamp: number;
  frame: number;
  actual: Matrix;
  moving: boolean;
}

// SWFs round a matrix's four linear terms to 16.16. Allow that much
// departure from perpendicular, without trying to interpolate skew.
function orthogonal(m: Matrix): boolean {
  const dot = m.a * m.c + m.b * m.d;
  return Math.abs(dot) <= 0.0001 * Math.abs(m.a * m.d - m.b * m.c);
}

/** Bisect each axis along the shorter arc, at the mean of its two lengths.
 * Averaging the matrix entries directly would shrink a turning object. */
function turn(out: Matrix, from: Matrix, to: Matrix): boolean {
  if (!orthogonal(from) || !orthogonal(to)) {
    return false;
  }

  for (let i = 0; i < 2; i++) {
    const x = i ? from.c : from.a;
    const y = i ? from.d : from.b;
    const u = i ? to.c : to.a;
    const v = i ? to.d : to.b;
    const before = Math.sqrt(x * x + y * y);
    const after = Math.sqrt(u * u + v * v);
    const ratio = after / before;
    const cosine = (x * u + y * v) / (before * after);
    // Snap on a flip, a collapsed axis, a turn over 30° or a scale jump over 1.5×.
    if (!(ratio >= 2 / 3 && ratio <= 1.5 && cosine >= Math.sqrt(3) / 2)) {
      return false;
    }

    const a = x / before + u / after;
    const b = y / before + v / after;
    const scale = (before + after) / (2 * Math.sqrt(a * a + b * b));
    if (i === 0) {
      out.a = a * scale;
      out.b = b * scale;
    } else {
      out.c = a * scale;
      out.d = b * scale;
    }
  }

  return true;
}

/** Stage-only placements relative to each object's parent. */
export class Positions {
  private readonly samples = new WeakMap<DisplayObject, Sample>();
  private readonly ancestors: DisplayObject[] = [];
  private frame = 0;
  private halfway = false;
  moved = false;
  /** Mask placements during the halfway draw, for enclosing filtered layers. */
  masks = 0;

  constructor(private readonly allowed: (o: DisplayObject) => boolean) {}

  begin(halfway: boolean): void {
    this.frame++;
    this.halfway = halfway;
    this.moved = false;
    this.masks = 0;
  }

  /** A 2D placement replaces the matrix. Keep the true one even on a halfway draw. */
  sample(o: DisplayObject, a: number, b: number, c: number, d: number): Matrix | null {
    const parent = o.parent?.serial;
    if (parent === undefined) {
      return null;
    }

    const m = o[LOCAL_MATRIX];
    const stamp = o.changedBeyondMatrixAt;
    const last = this.samples.get(o);
    if (!last) {
      this.samples.set(o, {
        parent,
        stamp,
        frame: this.frame,
        actual: m,
        moving: false,
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        tx: 0,
        ty: 0,
      });
      return null;
    }

    // A mask can ask for its ancestors' placements before their own walk.
    if (last.frame === this.frame) {
      return last.moving ? last : null;
    }

    const move =
      this.halfway &&
      last.frame === this.frame - 1 &&
      last.parent === parent &&
      last.stamp === stamp;
    const from = last.actual;
    last.frame = this.frame;
    last.parent = parent;
    last.stamp = stamp;
    last.actual = m;
    last.moving = false;
    if (!move || from === m) {
      return null;
    }

    const x = from.tx - m.tx;
    const y = from.ty - m.ty;
    const shift = sameLinear(from, m);
    if (shift && x === 0 && y === 0) {
      return null;
    }

    // Keep the jump limit in stage pixels even under a scaled parent.
    const dx = a * x + c * y;
    const dy = b * x + d * y;
    if (!(dx * dx + dy * dy <= 64 * 64) || !this.allowed(o)) {
      return null;
    }

    if (shift) {
      last.a = m.a;
      last.b = m.b;
      last.c = m.c;
      last.d = m.d;
    } else if (!turn(last, from, m)) {
      return null;
    }

    last.tx = m.tx + x / 2;
    last.ty = m.ty + y / 2;
    this.moved = true;
    last.moving = true;
    return last;
  }

  /** Follow the same parent scales as the walk for the jump limit, even
   * when a script's mask is requested before the walk reaches its parents. */
  maskPlace(mask: DisplayObject): Matrix | null {
    if (!this.halfway) {
      return null;
    }

    this.masks++;
    if (!mask.parent) {
      return null;
    }

    const path = this.ancestors;
    let root = mask.parent;
    while (root.parent) {
      path.push(root);
      root = root.parent;
    }

    let world = root.flatPlaced;
    while (path.length) {
      const o = path.pop() as DisplayObject;
      const last = this.samples.get(o);
      const midpoint =
        o.visible && last && last.stamp === o.changedBeyondMatrixAt
          ? this.sample(o, world.a, world.b, world.c, world.d)
          : null;
      world = concat(midpoint ?? o.flatPlaced, world);
    }

    return concat(mask.flatPlaced, world);
  }
}
