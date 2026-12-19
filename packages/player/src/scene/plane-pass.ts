// 3D objects as the walk (walk.ts) draws them, as Flash does (display/plane.ts):
// what each one and its children draw walked in a pass of its own into a
// bitmap kept while nothing in it changes, which a quad then places in
// perspective. planes.ts keeps what each one was drawn of.
import type { ColorTransform } from "@swf2es/format";
import { measureLayers, NORMAL, PLANE, plan } from "@swf2es/render";
import { sameColor } from "../display/color.js";
import type { DisplayObject } from "../display/displayobject.js";
import { shifted } from "../display/geometry.js";
import { bitmapScale, drawnRect, placeQuad } from "../display/plane.js";
import { planeUnchanged } from "./planes.js";
import type { RenderView } from "./view.js";

/** No transform, where a walk starts: the stage's (RenderView.walkFrom), or a pass's. */
export const UNIT_PLACE = [1, 0, 0, 1, 0, 0];

/**
 * A 3D object drawn as Flash draws it (display/plane.ts): what it and its
 * children draw, in its own space, a texel a pixel at `samples` a side
 * and averaged down, into a bitmap kept as a kept output, in a pass of
 * its own before the frame's (drawPlaneContent), in its colour `full`,
 * filtered; then the bitmap's quad, placed by its plane in its parent's
 * space (a b c d tx ty on the stage), smoothed at each pixel of Flash's.
 * The bitmap is kept while nothing it holds changes (unchanged). Nothing
 * where its quad has a corner behind the eye, or it draws nothing, or a
 * 3D object masks it, which leaves nothing of it in Flash. Whether all in
 * it was walked, or needs no walk, its flags clear.
 */
export function drawPlane(
  view: RenderView,
  o: DisplayObject,
  full: ColorTransform | null,
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
): boolean {
  if (o.mask?.space) {
    return false;
  }

  // Counted in another's bitmap, placed by what moves with all above it.
  view.planes.place();

  // What it draws, measured again only where something in it may have changed.
  const k = view.planes.state(o);
  const unchanged = planeUnchanged(o, k, view.frames, view.snapshotting);
  const rect = unchanged && k.rect ? k.rect : drawnRect(o);
  const quad = view.planes.quad;
  if (
    !rect ||
    !placeQuad(o.placed, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, quad)
  ) {
    return false;
  }

  const { samples, texels } = bitmapScale(quad.width, quad.height, view.backend.textureLimit);
  const width = Math.max(1, Math.ceil(quad.width * texels));
  const height = Math.max(1, Math.ceil(quad.height * texels));
  // Let go of on the first frame it is not drawn: one not drawn on the frame before is drawn
  // anew, and a timeline makes 3D objects anew as it plays. BitmapData.draw's apart, in its
  // colour and at its quality, which the stage's bitmap must not take.
  let keep = view.snapshotting ? undefined : view.planes.keptBitmaps.get(o);
  const alive = keep !== undefined && view.keeps.alive(keep);
  if (!keep || !alive) {
    keep = view.keeps.add(0);
    if (view.snapshotting) {
      view.planes.drawnBitmaps.push(keep.id);
    } else {
      view.planes.keptBitmaps.set(o, keep);
    }
  }

  view.keeps.use(keep.id);

  // Its quad, made before its content's pass, in which a 3D object inside it works out its own in
  // `quad`.
  const handle = view.planes.quadGeometry(o, width, height);
  view.geometries.use(handle.id);
  const row = view.rows.add(a, b, c, d, tx, ty, null);
  const left = quad.x;
  const top = quad.y;
  // Its bitmap kept where it holds what it would draw now: nothing in it has a flag to clear.
  const same =
    alive &&
    unchanged &&
    k.generation === view.keptGeneration &&
    k.mask === o.mask &&
    (!o.mask || o.encloses(o.mask)) &&
    k.left === left &&
    k.top === top &&
    k.texels === texels &&
    k.samples === samples &&
    k.width === width &&
    k.height === height &&
    (full ? k.colored && sameColor(k.color, full) : !k.colored);
  if (same) {
    view.keptUndrawn += k.undrawnTexts;
  } else {
    const before = view.undrawnTexts;
    const unkeepable = drawPlaneContent(
      view,
      o,
      full,
      left,
      top,
      texels,
      samples,
      width,
      height,
      keep.id,
    );
    if (!view.snapshotting) {
      k.undrawnTexts = view.undrawnTexts - before;
      k.unkeepable = unkeepable || view.textItems.retryMissing(k.undrawnTexts);
    }
  }

  if (!view.snapshotting) {
    k.seenAt = view.frames;
    k.generation = view.keptGeneration;
    k.rect = rect;
    k.scrolled = o.scroll !== null;
    k.filters = o.filters;
    k.mask = o.mask;
    k.left = left;
    k.top = top;
    k.texels = texels;
    k.samples = samples;
    k.width = width;
    k.height = height;
    k.colored = full !== null;
    if (full) {
      Object.assign(k.color, full);
    }
  }

  view.scene.draw(handle.id, row, NORMAL, keep.id, PLANE);
  return true;
}

/**
 * A 3D object's content drawn into its bitmap, kept as kept output `keep`:
 * walked with the object as the root of a pass of its own, as
 * BitmapData.draw walks its object, placed by its own space's pixels from
 * the bitmap's corner (left, top) at `texels` a pixel, at `samples` target pixels
 * each, with lists of its own, which a 3D object in it nests in again.
 */
function drawPlaneContent(
  view: RenderView,
  o: DisplayObject,
  full: ColorTransform | null,
  left: number,
  top: number,
  texels: number,
  samples: number,
  width: number,
  height: number,
  keep: number,
): boolean {
  const pass = view.planes.enter();

  const outer = view.passState();
  const target = {
    width: width * samples,
    height: height * samples,
    scale: samples,
    x: 0,
    y: 0,
    resolution: 1,
    pixel: samples,
    filterPixel: 1,
    planeUnits: samples * texels,
  };
  view.scene = pass.scene;
  view.rows = pass.rows;
  view.filters = pass.filters;
  view.commands = pass.commands;
  view.target = target;
  view.scale = samples;
  // Filters at the bitmap's units of the object's pixels, which a large object has fewer of.
  view.filterUnits = target.planeUnits;
  view.resolution = 1;
  view.screenScale = 1;
  view.drawRoot = o;
  // Its scroll's rectangle at its bitmap's origin, as its bounds have it.
  const m = { a: texels, b: 0, c: 0, d: texels, tx: -left * texels, ty: -top * texels };
  view.drawMatrix = o.scroll ? shifted(m, o.scroll) : m;
  view.sliceOwner = null;
  view.ownerSlice = null;
  let placed = false;
  try {
    view.scene.reset();
    view.rows.reset();
    view.filters.reset();
    // A walk from a slot of its own above the object's own in the frame's, as from the stage's
    // origin.
    const at = view.walkDepth + 1;
    view.walkDepth = at;
    if ((at + 2) * 6 > view.places.length) {
      const grown = new Float64Array(view.places.length * 2);
      grown.set(view.places);
      view.places = grown;
    }

    view.places.set(UNIT_PLACE, at * 6);
    view.walk(o, full, false);
    measureLayers(view.scene, view.rows, view.geometries, target);
    plan(view.scene, 0, view.commands);
    // This pass runs before the outer frame uploads its outlines.
    view.uploadOutlines();
    view.backend.drawPlane(
      keep,
      view.commands,
      view.scene,
      view.rows,
      view.geometries,
      view.textures,
      view.filters,
      view.keeps,
      target,
      width,
      height,
      samples,
    );
  } finally {
    placed = view.planes.leave();
    view.restorePass(outer);
  }

  return placed;
}
