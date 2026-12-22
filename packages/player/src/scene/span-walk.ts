// Spans as the walk (walk.ts) takes and writes them (spans.ts): an
// unchanged object's span of the frame before copied in place of its walk,
// checked against a walk of it where the view is `checked`, and what makes
// an object plain enough for its span to stand for it.
import type { ColorTransform } from "@swf2es/format";
import { firstDifference, type Span, spanDifference } from "@swf2es/render";
import { BitmapObject } from "../display/bitmapobject.js";
import type { Container } from "../display/container.js";
import { CLEAN, type DisplayObject } from "../display/displayobject.js";
import type { ShapeObject } from "../display/shapeobject.js";
import { TextLineObject } from "../display/textline.js";
import { type Context, clean, type ObjectSpan } from "./spans.js";
import type { RenderView } from "./view.js";

/** What an object's span is as its walk begins (spanBegun). */
export const STANDING = 1;
export const TAKEN = 2;

/**
 * `o`'s span, as its walk begins at entry `first` and row `rowsFirst` in
 * the colour `tint`: TAKEN where its span of the frame before was taken
 * in its stead (RenderView.copySpan); STANDING where it stands under what it did the
 * frame before, where alone a span written for it may be taken, so that
 * one under a parent that moves each frame is not written; else none, 0.
 * An object that is not plain is counted unkept (plain).
 */
export function spanBegun(
  view: RenderView,
  o: DisplayObject,
  tint: ColorTransform | null,
  isContainer: boolean,
  isShape: boolean,
  first: number,
  rowsFirst: number,
): number {
  const context = spanContext(view) ? view.contexts[view.walkDepth] : null;
  if (view.checking > 0) {
    // Not of a hidden object, which draws nothing, as the comparison sees: a video's new picture
    // flags its object and ancestors up to the first hidden one only (VideoObject), so that a
    // hidden video playing does not wake the stage.
    if (o.visible && !clean(o)) {
      throw new Error(
        `the span of an object above ${describe(o)} was taken as unchanged, but it changed`,
      );
    }

    view.checkedObjects.push(o);
    view.checkedFirsts.push(first, rowsFirst);
  }

  // Plain now, as well as when its span was written: a mask walked before its place on the list
  // had its flags cleared there (Masks.walkMask), and becomes no plain object unflagged.
  if (!plain(o, isContainer, isShape)) {
    view.unkept++;
    return 0;
  }

  if (context === null || context.frame < 0) {
    return 0;
  }

  if (o.dirty === CLEAN && !(isContainer && (o as Container).descendantsDirty)) {
    const s = view.spans.kept(o, context, view.geometries, view.textures);
    if (s) {
      view.copySpan(o, s, tint);
      return TAKEN;
    }
  }

  return STANDING;
}

/** The context of the children of the object walked at `depth` - 1 (contexts), made if new. */
export function contextAt(view: RenderView, depth: number): Context {
  const contexts = view.contexts;
  while (contexts.length <= depth) {
    contexts.push({ frame: -1, entries: 0, rows: 0 });
  }

  return contexts[depth];
}

/**
 * Whether the walk is where spans are kept: the stage's, and not inside an
 * alpha mask, a sliced owner or a blend's only child, whose objects draw
 * by more than their own flags and transform.
 */
export function spanContext(view: RenderView): boolean {
  return (
    view.checking === 0 &&
    view.drawRoot === null &&
    !view.inAlphaMask &&
    view.sliceOwner === null &&
    view.soleBlended === null
  );
}

/**
 * `o`'s span `s` of the frame before taken in place of its walk: its draws
 * and rows written after what this frame's walk wrote, the rows moved to
 * where they land, every geometry and texture they name used, as a walk
 * would use them, and the span noted where it now lies. Checked
 * (`checked`), `o` is walked in full after it as well, its flags all clear
 * or the walk throws, the two compared and the walk taken off again.
 */
export function takeSpan(
  view: RenderView,
  o: DisplayObject,
  s: ObjectSpan,
  tint: ColorTransform | null,
): void {
  const spans = view.spans;
  const scene = view.scene;
  const rows = view.rows;
  const first = scene.length;
  const from = spans.from;
  const rowsFrom = spans.rowsFrom;
  const rowsFirst = rows.append(spans.rows, rowsFrom, rowsFrom + s.rowsEnd - s.rowsFirst);
  scene.appendDraws(spans.scene, from, from + s.end - s.first, rowsFirst - rowsFrom);
  const end = scene.length;
  const rowsEnd = rows.count;
  const geometry = scene.geometry;
  const texture = scene.texture;
  for (let e = first; e < end; e++) {
    view.geometries.use(geometry[e]);
    if (texture[e] >= 0) {
      view.textures.use(texture[e]);
    }
  }

  if (view.checked) {
    // The copy's own uses, before the walk below makes them too and would hide one left out.
    for (let e = first; e < end; e++) {
      const t = texture[e];
      if (
        view.geometries.usedIn(geometry[e]) !== view.geometries.frame ||
        (t >= 0 && view.textures.usedIn(t) !== view.textures.frame)
      ) {
        throw new Error(`the span of ${describe(o)} names entry ${e - first} unused`);
      }
    }

    // Walked where no span is taken nor written, as the frame would walk it without spans.
    const unkept = view.unkept;
    view.checking++;
    view.checkedObjects.length = 0;
    view.checkedFirsts.length = 0;
    try {
      view.walk(o, tint, false);
    } finally {
      view.checking--;
      view.unkept = unkept;
    }

    const copied: Span = { first, end, rowsFirst, rowsEnd };
    const walked: Span = {
      first: end,
      end: scene.length,
      rowsFirst: rowsEnd,
      rowsEnd: rows.count,
    };
    const difference = spanDifference(
      "the span kept from the frame before",
      scene,
      rows,
      copied,
      "the walk",
      scene,
      rows,
      walked,
    );
    if (difference) {
      const at = firstDifference(scene, rows, copied, scene, rows, walked);
      throw new Error(
        `the span of ${describe(o)} is stale, first at ${describe(checkedAt(view, at.entry < 0 ? -1 : end + at.entry, at.row < 0 ? -1 : rowsEnd + at.row))}: ${difference}`,
      );
    }

    scene.truncate(end);
    rows.truncate(rowsEnd);
    view.checkedObjects.length = 0;
    view.checkedFirsts.length = 0;
  }

  spans.moved(s, first, end, rowsFirst, rowsEnd);
}

/**
 * The deepest object the last check's walk walked whose own draws hold
 * entry `entry`, or else whose rows hold row `row` (-1 for neither): the
 * last to begin at or before it, as an object draws its own before its
 * children.
 */
function checkedAt(view: RenderView, entry: number, row: number): DisplayObject {
  const objects = view.checkedObjects;
  const firsts = view.checkedFirsts;
  const by = entry >= 0 ? 0 : 1;
  const at = entry >= 0 ? entry : row;
  let found = objects[0];
  for (let k = 0; k < objects.length; k++) {
    if (firsts[k * 2 + by] <= at) {
      found = objects[k];
    }
  }

  return found;
}

/**
 * Whether what `o` draws of its own follows its flags, its transform and
 * its colour alone, which its span keeps (Spans): a container, a shape or a
 * bitmap, with no filter, blend, mask, scroll rectangle, 9-slice grid, 3D
 * transform, bitmap cache, clip depth, nor a mask's part to play. Text,
 * video and the rest draw by more, and are walked. `isContainer` and
 * `isShape` are what the walk found it is.
 */
function plain(o: DisplayObject, isContainer: boolean, isShape: boolean): boolean {
  return (
    (isShape ? (o as ShapeObject).stale === null : isContainer || o instanceof BitmapObject) &&
    o.filters.length === 0 &&
    o.blendMode === "normal" &&
    plainPlacement(o) &&
    !(o instanceof TextLineObject)
  );
}

/** A glow or an additive blend travels with its shape or bitmap. Its
 * layer uses the stage walk's placement, including when kept and reused.
 * Keep masks, cached parents and effects with other inputs out of this. */
export function movableLayer(o: DisplayObject, isShape: boolean): boolean {
  if (isShape ? (o as ShapeObject).stale !== null : !(o instanceof BitmapObject)) {
    return false;
  }

  if ((o.blendMode !== "normal" && o.blendMode !== "add") || !plainPlacement(o)) {
    return false;
  }

  for (const filter of o.filters) {
    if (filter.kind !== "glow" && filter.kind !== "blur" && filter.kind !== "dropShadow") {
      return false;
    }
  }

  return true;
}

function plainPlacement(o: DisplayObject): boolean {
  return (
    o.mask === null &&
    o.maskOf === null &&
    o.scroll === null &&
    o.scale9Grid === null &&
    o.space === null &&
    o.clipDepth === 0 &&
    !o.cachedAsBitmap
  );
}

/** Cached layers, masks and projections need the exact placements of their contents. */
export function plainParents(o: DisplayObject): boolean {
  for (let p = o.parent; p; p = p.parent) {
    if (!plain(p, true, false)) {
      return false;
    }
  }

  return true;
}

/** `o` as an error names it: the names, or else the indices, of it and its ancestors. */
function describe(o: DisplayObject): string {
  const path: string[] = [];
  for (let p: DisplayObject | null = o; p; p = p.parent) {
    path.push(p.name || (p.parent ? `[${p.parent.children.indexOf(p)}]` : "root"));
  }

  return `${path.reverse().join(".")} (${o.constructor.name})`;
}
