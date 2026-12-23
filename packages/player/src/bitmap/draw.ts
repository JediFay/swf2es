// A display object drawn into a bitmap: rendered by the host's renderer
// over its own bounds alone, then composited as a bitmap is
// (composite.ts). AS3's BitmapData.draw and AVM1's share it.

import { paintBounds } from "../display/bounds.js";
import { Container } from "../display/container.js";
import { type DisplayObject, pickWork } from "../display/display.js";
import { transformRect } from "../display/geometry.js";
import { drawnAsStage } from "../display/perspective.js";
import { VideoObject } from "../display/videoobject.js";
import type { Drawer } from "../hosts.js";
import { filtersPadding, needsBitmapEdges } from "../scene/filters.js";
import { BitmapStore, noticesRead } from "./bitmap.js";
import { type Affine, type ColorTransformValues, drawBitmap } from "./composite.js";
import type { PixelRect } from "./pixel-rect.js";

/** Samples a side on Flash's stage grid, also used by AVM1's BitmapData.draw. */
export function stageSamples(quality: string): number {
  switch (quality) {
    case "LOW":
      return 1;
    case "MEDIUM":
      return 2;
    default:
      return 4;
  }
}

/** Effects keep the existing display-list compositor, including its mask placement. */
export function videoNeedsRenderer(video: VideoObject): boolean {
  return video.filters.length > 0 || video.mask !== null || video.scroll !== null;
}

/** A plain Video copies its host's CPU frame without rendering or reading back a texture. */
export function drawVideo(
  store: BitmapStore,
  video: VideoObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  smoothing: boolean,
): void {
  const frame = video.picture ? video.source?.bitmap() : null;
  if (!frame) {
    return;
  }

  const sx = video.boxWidth / frame.width;
  const sy = video.boxHeight / frame.height;
  const placed = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
  drawBitmap(store, frame, placed, c, blend, r, smoothing, false, "bitmap");
}

/** `d` drawn into `store` through `m`, as drawInto draws a display object. */
function drawObject(
  drawer: Drawer,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  samples: number,
): void {
  // Only the part the object can reach: its bounds through the matrix, a
  // pixel wider for anti-aliasing and as far as its filters draw past it,
  // within the clip and the bitmap; the snapshot's cost is then the
  // object's size, not the bitmap's.
  const local = paintBounds(d, true);
  if (!local) {
    return;
  }

  const reach = transformRect(local, m);
  const past = 1 + filtersReach(d);
  const x0 = Math.max(0, Math.floor(reach.xMin) - past, r ? r.x : 0);
  const y0 = Math.max(0, Math.floor(reach.yMin) - past, r ? r.y : 0);
  const x1 = Math.min(store.width, Math.ceil(reach.xMax) + past, r ? r.x + r.width : store.width);
  const y1 = Math.min(
    store.height,
    Math.ceil(reach.yMax) + past,
    r ? r.y + r.height : store.height,
  );
  if (x1 <= x0 || y1 <= y0) {
    return;
  }

  const placed = { ...m, tx: m.tx - x0, ty: m.ty - y0 };
  // What the renderer follows of the draw, where it keeps stores at the display's resolution.
  const follows = drawer.displayDraws === true;
  const before = follows ? store.version : 0;
  const solid = follows ? store.solidPixel : null;

  // Erase and alpha go by where the object is, not how much of a pixel it covers: adl draws
  // them unsmoothed, as low quality draws.
  const grid = blend === "erase" || blend === "alpha" ? 1 : samples;

  // A renderer can composite the draw itself, tinted where it tints: the result then stays
  // where it was drawn, a GPU's read back only if a script reads it.
  const transform = c && !unchanging(c) ? c : null;
  const width = x1 - x0;
  const height = y1 - y0;
  if (
    blend !== "normal"
      ? drawer.drawBlended?.(store, d, placed, x0, y0, width, height, grid, transform, blend)
      : transform
        ? drawer.drawTinted?.(store, d, placed, x0, y0, width, height, samples, transform)
        : drawer.drawInto(store, d, placed, x0, y0, width, height, samples)
  ) {
    if (follows) {
      const plain = blend === "normal" && !transform;
      drawer.drawn?.(store, d, placed, x0, y0, width, height, samples, plain, before, solid);
    }

    return;
  }

  const drawn = new BitmapStore(width, height, true, 0);
  try {
    drawn.pixels = drawer.snapshot(d, placed, width, height, grid);
    const at = { a: 1, b: 0, c: 0, d: 1, tx: x0, ty: y0 };
    // Not where compositing reads back what is below first.
    const timed = drawer.snapshotComposited && blend !== "normal" && !store.newerOnGpu;
    const start = timed ? performance.now() : 0;
    drawBitmap(store, drawn, at, transform, blend, r, false, false, "drawing");
    if (timed) {
      drawer.snapshotComposited?.(width * height, performance.now() - start);
    }
  } finally {
    // As the drawer may have marked it (DrawChoice.snapshotBlended).
    store.drawnByChoice = false;
  }

  if (follows) {
    const plain = blend === "normal" && !transform;
    drawer.drawn?.(store, d, placed, x0, y0, width, height, samples, plain, before, solid);
  }
}

/**
 * How far past `d`'s bounds its filters, and those of what it holds, draw
 * in a bitmap, in the bitmap's pixels, which a draw filters at whatever
 * its matrix: each object's padding (filtersPadding) past the furthest of
 * those in it. A glow drawn into a bitmap is drawn whole, as adl draws it.
 */
function filtersReach(d: DisplayObject): number {
  let within = 0;
  if (d instanceof Container) {
    const children = d.children;
    for (let i = 0; i < children.length; i++) {
      within = Math.max(within, filtersReach(children[i]));
    }
  }

  if (d.filters.length === 0) {
    return within;
  }

  // As far as adl's bitmap may reach past the object, whatever the draw's matrix (bitmapEdges).
  return within + filtersPadding(d.filters, 1, needsBitmapEdges(d.filters) ? 2 : 0);
}

/** Whether `c` leaves every colour as it is, as a layer's own colour transform often does. */
function unchanging(c: ColorTransformValues): boolean {
  return (
    c.rMul === 1 &&
    c.gMul === 1 &&
    c.bMul === 1 &&
    c.aMul === 1 &&
    c.rAdd === 0 &&
    c.gAdd === 0 &&
    c.bAdd === 0 &&
    c.aAdd === 0
  );
}

/**
 * A display object drawn into `store` through `m` by `drawer`, the host's
 * renderer, over its own bounds alone, then composited as a bitmap is: an
 * AS3 BitmapData's draw, and an AVM1 one's.
 */
export function drawDisplayObject(
  drawer: Drawer | null,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  samples: number,
): void {
  // What a draw keeps by the Bitmaps' marks, the stores' changes after it mark again (noticesRead).
  noticesRead();
  try {
    drawDisplayObjectNow(drawer, store, d, m, c, blend, r, samples);
  } finally {
    noticesRead();
  }
}

function drawDisplayObjectNow(
  drawer: Drawer | null,
  store: BitmapStore,
  d: DisplayObject,
  m: Affine,
  c: ColorTransformValues | null,
  blend: string,
  r: PixelRect | null,
  samples: number,
): void {
  if (d instanceof VideoObject && !videoNeedsRenderer(d)) {
    drawVideo(store, d, m, c, blend, r, d.smoothing);
    return;
  }

  if (!drawer) {
    throw new Error("A renderer is required for this display-object copy");
  }

  // What is in 3D in an object on no stage projects as on a stage the bitmap's size.
  let top: DisplayObject = d;
  while (top.parent) {
    top = top.parent;
  }

  const restore = drawnAsStage(top, store.width, store.height);
  if (!restore) {
    drawObject(drawer, store, d, m, c, blend, r, samples);
    return;
  }

  // Planes in perspective made before are made again, for that stage and after it; only then,
  // as each change picks the pointer's hover again and remakes every plane.
  pickWork.changes++;
  try {
    drawObject(drawer, store, d, m, c, blend, r, samples);
  } finally {
    restore();
    pickWork.changes++;
  }
}
