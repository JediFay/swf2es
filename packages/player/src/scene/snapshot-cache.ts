// A script can draw the same icon into a fresh bitmap on every use. The
// source is independent of the destination, blend and colour transform.
import { IDENTITY, type Matrix } from "@swf2es/format";
import { Container } from "../display/container.js";
import type { DisplayObject } from "../display/displayobject.js";
import { isProjective, sameLinear } from "../display/geometry.js";
import { ShapeObject } from "../display/shapeobject.js";
import type { ShapeLayer } from "../display/shapes.js";
import { TextLineObject } from "../display/textline.js";
import { TextObject } from "../display/textobjects.js";

// At most 128 KiB of pixels per view. A small output can still have a
// large display list, so limit the work to check it too.
const SLOTS = 8;
const PIXELS = 4096;
const CHECKS = 128;
const EMPTY = new Uint32Array(0);

class Snapshot {
  serial = 0;
  epoch = 0;
  readonly matrix = { ...IDENTITY };
  width = 0;
  samples = 0;
  quality = "";
  /** The sum of the versions of the drawings in the tree, as saved. */
  inks = 0;
  pixels: Uint32Array = EMPTY;
}

export class SnapshotCache {
  private readonly slots: Snapshot[] = [];
  private next = 0;
  private left = 0;
  /** The versions of the drawings `unchanged` walked, summed. */
  private inks = 0;

  clear(): void {
    this.slots.length = 0;
    this.next = 0;
  }

  // The serial identifies the object without keeping the clip or its SWF alive.
  private find(o: DisplayObject): number {
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i].serial === o.serial) {
        return i;
      }
    }

    return -1;
  }

  // A stage render can clear dirty flags between draws. Check the change
  // stamps down to the leaves even when the root still looks clean.
  private unchanged(o: DisplayObject, epoch: number): boolean {
    // All inputs must be local. A clip depth lies within the timeline,
    // whereas a script mask can move with a parent outside the tree.
    this.left -= 1 + o.filters.length;
    if (
      this.left < 0 ||
      o.changedAt > epoch ||
      o.mask ||
      o.maskOf ||
      o.space ||
      o.projection ||
      o.blendShader ||
      o.scroll ||
      o.scale9Grid
    ) {
      return false;
    }

    for (const f of o.filters) {
      if (f.kind === "shader" || f.kind === "displacementMap") {
        return false;
      }
    }

    // A script's drawing changes in place. Each change marks its owner, and
    // counts in its version too, which the sum the slot keeps holds to.
    const { drawing } = o;
    if (drawing) {
      if (!this.paintsKept(drawing.layers)) {
        return false;
      }

      this.inks += drawing.version + 1;
    }

    if (o instanceof Container) {
      if (o instanceof TextLineObject) {
        return false;
      }

      for (const child of o.children) {
        if (!this.unchanged(child, epoch)) {
          return false;
        }
      }

      return true;
    }

    if (!(o instanceof ShapeObject)) {
      // An unused label may sit beside the art. Showing it marks a change.
      return o instanceof TextObject && !o.visible && !o.clipDepth;
    }

    if (o.morph || o.stale) {
      return false;
    }

    // A script's Shape has its drawing alone.
    return o.shape ? this.paintsKept(o.shape.layers) : drawing !== null;
  }

  /** Whether layers draw the same each time: solid and gradient paints, no triangles. */
  private paintsKept(layers: readonly ShapeLayer[]): boolean {
    for (const layer of layers) {
      this.left -= 1 + layer.fills.length + layer.strokes.length;
      if (this.left < 0 || layer.meshes?.length || layer.mirrored) {
        return false;
      }

      for (const { fill } of layer.fills) {
        if (fill.type !== "solid" && fill.type !== "gradient") {
          return false;
        }
      }

      for (const { paint } of layer.strokes) {
        if (paint?.type === "image") {
          return false;
        }
      }
    }

    return true;
  }

  /** Whether draws of `o` of `pixels` pixels could be kept, by their size and what it is alone. */
  holds(o: DisplayObject, pixels: number): boolean {
    return (
      pixels <= PIXELS && o instanceof Container && (o.children.length > 0 || o.drawing !== null)
    );
  }

  /** The pixels kept of a draw of `o` that would give the same: the caller's own copy. */
  get(
    o: DisplayObject,
    m: Matrix,
    width: number,
    height: number,
    samples: number,
    quality: string,
  ): Uint32Array | null {
    return this.peek(o, m, width, height, samples, quality)?.slice() ?? null;
  }

  /** As `get`, but the cache's own pixels, only to be read and only till the next draw. */
  peek(
    o: DisplayObject,
    m: Matrix,
    width: number,
    height: number,
    samples: number,
    quality: string,
  ): Uint32Array | null {
    const i = this.find(o);
    if (i < 0) {
      return null;
    }

    const slot = this.slots[i];
    this.left = CHECKS;
    if (
      slot.width !== width ||
      slot.pixels.length !== width * height ||
      slot.samples !== samples ||
      slot.quality !== quality ||
      isProjective(m) ||
      !sameLinear(slot.matrix, m) ||
      slot.matrix.tx !== m.tx ||
      slot.matrix.ty !== m.ty
    ) {
      return null;
    }

    this.inks = 0;
    if (!this.unchanged(o, slot.epoch) || this.inks !== slot.inks) {
      return null;
    }

    return slot.pixels;
  }

  /** Whether `save` would keep a draw of `o` of `pixels` pixels. */
  keeps(o: DisplayObject, m: Matrix, pixels: number, epoch: number): boolean {
    this.left = CHECKS;
    this.inks = 0;
    return this.holds(o, pixels) && !isProjective(m) && this.unchanged(o, epoch);
  }

  save(
    o: DisplayObject,
    m: Matrix,
    width: number,
    samples: number,
    quality: string,
    epoch: number,
    pixels: Uint32Array,
  ): void {
    if (!this.keeps(o, m, pixels.length, epoch)) {
      return;
    }

    let i = this.find(o);
    if (i < 0) {
      i = this.next;
      this.next = (this.next + 1) % SLOTS;
    }

    this.slots[i] ??= new Snapshot();
    const slot = this.slots[i];
    slot.serial = o.serial;
    slot.epoch = epoch;
    slot.matrix.a = m.a;
    slot.matrix.b = m.b;
    slot.matrix.c = m.c;
    slot.matrix.d = m.d;
    slot.matrix.tx = m.tx;
    slot.matrix.ty = m.ty;
    slot.width = width;
    slot.samples = samples;
    slot.quality = quality;
    slot.inks = this.inks;
    if (slot.pixels.length === pixels.length) {
      slot.pixels.set(pixels);
    } else {
      slot.pixels = pixels.slice();
    }
  }
}
