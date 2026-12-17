// A script can draw the same icon into a fresh bitmap on every use. The
// source is independent of the destination, blend and colour transform.
import { IDENTITY, type Matrix } from "@swf2es/format";
import { Container } from "../display/container.js";
import type { DisplayObject } from "../display/displayobject.js";
import { isProjective, sameLinear } from "../display/geometry.js";
import { ShapeObject } from "../display/shapeobject.js";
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
  pixels: Uint32Array = EMPTY;
}

export class SnapshotCache {
  private readonly slots: Snapshot[] = [];
  private next = 0;
  private left = 0;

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
      o.drawing ||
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

    if (!o.shape || o.morph || o.stale) {
      return false;
    }

    for (const layer of o.shape.layers) {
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

  get(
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
      slot.matrix.ty !== m.ty ||
      !this.unchanged(o, slot.epoch)
    ) {
      return null;
    }

    // A caller owns the returned pixels and can edit them.
    return slot.pixels.slice();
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
    this.left = CHECKS;
    if (
      pixels.length > PIXELS ||
      !(o instanceof Container) ||
      !o.children.length ||
      isProjective(m) ||
      !this.unchanged(o, epoch)
    ) {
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
    if (slot.pixels.length === pixels.length) {
      slot.pixels.set(pixels);
    } else {
      slot.pixels = pixels.slice();
    }
  }
}
