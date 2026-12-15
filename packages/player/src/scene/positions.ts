import type { Matrix } from "@swf2es/format";
import type { DisplayObject } from "../display/displayobject.js";

interface Sample {
  parent: number;
  stamp: number;
  frame: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

/** Stage-only translations relative to the real placement, in stage pixels. */
export class Positions {
  private readonly samples = new WeakMap<DisplayObject, Sample>();
  private frame = 0;
  private halfway = false;
  moved = false;

  constructor(private readonly allowed: (o: DisplayObject) => boolean) {}

  begin(halfway: boolean): void {
    this.frame++;
    this.halfway = halfway;
    this.moved = false;
  }

  /**
   * Take the true position even on a halfway draw. Only a pure translation
   * between consecutive visits can use the previous sample. In particular
   * an object that came back into view should appear where it is now.
   */
  sample(o: DisplayObject, a: number, b: number, c: number, d: number): Sample | null {
    const parent = o.parent?.serial;
    if (parent === undefined) {
      return null;
    }

    const { tx: x, ty: y } = o.matrix;
    const stamp = o.changedInPlaceAt;
    const last = this.samples.get(o);
    if (!last) {
      this.samples.set(o, { parent, stamp, frame: this.frame, x, y, dx: 0, dy: 0 });
      return null;
    }

    // A mask can ask for its ancestors' placements before their own walk.
    if (last.frame === this.frame) {
      return last.dx || last.dy ? last : null;
    }

    const move =
      this.halfway &&
      last.frame === this.frame - 1 &&
      last.parent === parent &&
      last.stamp === stamp;
    const xStep = last.x - x;
    const yStep = last.y - y;
    last.frame = this.frame;
    last.parent = parent;
    last.stamp = stamp;
    last.x = x;
    last.y = y;
    last.dx = last.dy = 0;
    if (!move || (xStep === 0 && yStep === 0)) {
      return null;
    }

    // Let large jumps (teleports, scene changes) land in a single frame.
    const dx = a * xStep + c * yStep;
    const dy = b * xStep + d * yStep;
    const distance = dx * dx + dy * dy;
    if (!(distance > 0 && distance <= 64 * 64) || !this.allowed(o)) {
      return null;
    }

    this.moved = true;
    last.dx = dx / 2;
    last.dy = dy / 2;
    return last;
  }

  /** A script's mask is placed independently of the usual walk's stack. */
  carryMask(mask: DisplayObject, at: Matrix, toStage: (o: DisplayObject) => Matrix): void {
    if (!this.halfway) {
      return;
    }

    for (let p = mask.parent; p?.parent; p = p.parent) {
      const last = this.samples.get(p);
      if (!last) {
        continue;
      }

      if (last.frame === this.frame) {
        at.tx += last.dx;
        at.ty += last.dy;
      } else if (
        p.visible &&
        last.stamp === p.changedInPlaceAt &&
        (last.x !== p.matrix.tx || last.y !== p.matrix.ty)
      ) {
        const { a, b, c, d } = toStage(p.parent);
        const shift = this.sample(p, a, b, c, d);
        if (shift) {
          at.tx += shift.dx;
          at.ty += shift.dy;
        }
      }
    }
  }
}
