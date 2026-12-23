// Masks as the walk (walk.ts) places them: where a mask stands to what it
// masks, on the stage, in a draw for BitmapData or in a 3D object's bitmap,
// pushed there as a stencil, or walked into a layer of its own as an alpha
// mask, which the walk then composites what it masks through.
import type { Matrix } from "@swf2es/format";
import { ALPHA_MASK } from "@swf2es/render";
import type { DisplayObject } from "../display/displayobject.js";
import { concat, invert } from "../display/geometry.js";
import { outsideMaskMap } from "../display/plane.js";
import type { RenderView } from "./view.js";

/**
 * `mask`, an alpha mask, drawn into a layer of its own as it would be
 * drawn where it stands on the stage, though it is a mask: in its own
 * colour but not its ancestors', as adl draws it, its filters run, from
 * a slot of the walk's above the object it masks. The layer is
 * composited onto that object's (ALPHA_MASK), which ends after it.
 */
export function drawAlphaMask(view: RenderView, mask: DisplayObject): void {
  const w = placedMask(view, mask);
  const depth = view.walkDepth;
  const at = depth + 1;
  if ((at + 2) * 6 > view.places.length) {
    const grown = new Float64Array(view.places.length * 2);
    grown.set(view.places);
    view.places = grown;
  }

  const places = view.places;
  places[at * 6] = w.a;
  places[at * 6 + 1] = w.b;
  places[at * 6 + 2] = w.c;
  places[at * 6 + 3] = w.d;
  places[at * 6 + 4] = w.tx;
  places[at * 6 + 5] = w.ty;
  const placed = view.placedAlphaMask;
  const inMask = view.inAlphaMask;
  view.walkDepth = at;
  view.placedAlphaMask = mask;
  view.inAlphaMask = true;
  view.scene.layerBegin();
  view.walk(mask, null, false);
  view.scene.layerEnd(ALPHA_MASK, -1);
  view.placedAlphaMask = placed;
  view.inAlphaMask = inMask;
  view.walkDepth = depth;
}

/** `mask` pushed as a stencil, drawn at `w`, its place on the stage (placedMask). */
export function pushMask(view: RenderView, mask: DisplayObject, w: Matrix): void {
  const first = view.masks.maskBegin(view.scene);
  view.masks.walkMask(
    view.scene,
    view.rows,
    view.snapshotting,
    view.leastWidth,
    mask,
    w.a,
    w.b,
    w.c,
    w.d,
    w.tx,
    w.ty,
    true,
  );
  view.masks.maskUse(view.scene, first);
}

/**
 * Where a mask is drawn: on the stage, or, in a draw for BitmapData, in
 * the bitmap, where it stands to what is drawn as it stands on the stage.
 */
export function placedMask(view: RenderView, mask: DisplayObject): Matrix {
  const root = view.drawRoot;
  // In a 3D object's bitmap by the matrices up to it, or Flash's rule for one outside it.
  if (root && view.planes.inPass) {
    return planeMask(view, root, mask);
  }

  const onStage = (!root && view.positions?.maskPlace(mask)) || toStageFlat(mask);
  if (!root) {
    // Moved by the viewport, as the stage's walk is (walkFrom).
    return view.viewX === 0 && view.viewY === 0
      ? onStage
      : { ...onStage, tx: onStage.tx - view.viewX, ty: onStage.ty - view.viewY };
  }

  // One drawn through no inverse, scaled to nothing on the stage, has no place to measure the mask
  // from: it masks as it stands on the stage.
  const rootInverse = invert(toStageFlat(root));
  return rootInverse ? concat(concat(onStage, rootInverse), view.drawMatrix) : onStage;
}

/**
 * Where a mask is drawn in the bitmap of `o`, a 3D object, the root of its
 * bitmap's pass: one in the object by its matrices up to it; one outside
 * it by Flash's rule for that (display/plane.ts, outsideMaskMap).
 */
function planeMask(view: RenderView, o: DisplayObject, mask: DisplayObject): Matrix {
  let m: Matrix;
  if (o.encloses(mask)) {
    m = mask.flatPlaced;
    for (let p = mask.parent; p && p !== o; p = p.parent) {
      m = concat(m, p.flatPlaced);
    }
  } else {
    m = outsideMaskMap(o, mask);
    view.planes.place();
  }

  return concat(m, view.drawMatrix);
}

/** Where `o` stands on the stage, its matrices as the walk takes them, after their scroll's shift. */
function toStageFlat(o: DisplayObject): Matrix {
  let m = o.flatPlaced;
  for (let p = o.parent; p; p = p.parent) {
    m = concat(m, p.flatPlaced);
  }

  return m;
}
