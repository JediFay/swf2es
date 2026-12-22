// Draws of display objects into a BitmapData's store (RenderView.drawInto,
// drawTinted, drawBlended), where its pixels stay, on the GPU in the store's texture or
// on the CPU where the automatic drawer chose it, and a repeated draw's
// pixels kept to be composited again.
import { ALPHA, BLEND_NAMES, ERASE, NORMAL, type Tint, tintFits } from "@swf2es/render";
import type { BitmapStore } from "../bitmap/bitmap.js";
import type { ColorTransformValues } from "../bitmap/composite.js";
import { drawKept, drawsKeptQuickly } from "../bitmap/kept.js";
import { type DisplayObject, pickWork } from "../display/displayobject.js";
import { drawAlone, snapshotOnCpu } from "./snapshots.js";
import type { RenderView } from "./view.js";

export function drawStore(
  view: RenderView,
  store: BitmapStore,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  x: number,
  y: number,
  width: number,
  height: number,
  samples: number,
  ct: ColorTransformValues | null,
): boolean {
  if (!takesDraws(view, store)) {
    return false;
  }

  const choice = view.paints.choice;
  const timed = choice !== null && !view.checked;
  const repeat = repeatsLastDraw(view, o, m, width, height, samples);
  // A draw's pixels on the CPU are kept as a snapshot's are, untinted (snapshot).
  if (timed && reuseKept(view, store, o, m, x, y, width, height, samples, ct)) {
    return true;
  }

  // Defer the destination upload in auto mode. Writing the CPU pixels
  // needs no texture, unless the draw itself samples the destination.
  const handle = choice ? null : view.paints.storeTexture(store);
  let cpu = false;
  let area = 0;
  let keep: Uint32Array | null = null;
  const epoch = pickWork.changes;
  const start = timed ? performance.now() : 0;
  if (choice) {
    choice.into = store;
  }

  const drawn = drawAlone(view, o, m, width, height, samples, (n) => {
    area = width * height * n * n;
    if (
      choice &&
      view.companion &&
      choice.prefers(o, store, area, view.paints, view.scene.length)
    ) {
      store.drawnByChoice = true;
      const output = choice.output(store, x, y);
      const fits = output.fits(width, height);
      // A plain draw is drawn into the store where it lands, which leaves nothing to keep.
      // One that repeats the draw before it is drawn alone, so that the next is composited
      // from it: a game may stamp one object into its bitmaps thousands of times a frame.
      // Kept only where the next could be reused (reuseKept) and the cache would keep it,
      // so that a bitmap, a moving object or a fresh store pays nothing for it.
      const keepPlain =
        !ct &&
        timed &&
        repeat &&
        fits &&
        view.paints.needsPixelUpload(store) &&
        choice.cache.keeps(o, m, width * height, pickWork.changes);
      // A tinted draw is tinted as it is composited: the rasterizer cannot composite it itself.
      const pixels = snapshotOnCpu(
        view,
        view.companion,
        o,
        width,
        height,
        n,
        !ct && !keepPlain && fits ? output : undefined,
      );
      if (pixels) {
        output.complete(pixels, width, height, ct);
        if (keepPlain || (ct && timed && performance.now() - start >= 1)) {
          keep = pixels;
        }

        cpu = true;
        return true;
      }

      choice.refusedDraw(o, store, area);
    }

    const destination = handle ?? view.paints.storeTexture(store);
    view.uploadOutlines();
    return view.backend.drawIntoTexture(
      view.commands,
      view.scene,
      view.rows,
      view.geometries,
      view.textures,
      view.filters,
      view.keeps,
      view.target,
      width,
      height,
      n,
      destination.id,
      x,
      y,
      !store.transparent,
      0,
      ct ? tintOf(ct) : null,
    );
  });
  if (choice) {
    choice.into = null;
    store.drawnByChoice = false;
  }

  if (!drawn) {
    return false;
  }

  if (!cpu) {
    view.paints.drawn(store);
  }

  choice?.wrote(o, store, cpu, start ? area : 0, start ? performance.now() - start : 0);
  if (keep && choice) {
    choice.cache.save(o, m, width, samples, view.stageQuality, epoch, keep);
  }

  return true;
}

/**
 * A draw in a blend mode other than normal, composited in the store's
 * texture and left there (RenderView.drawBlended). The CPU draws none of
 * them here: one it would draw is a snapshot's, composited by the caller.
 */
export function blendStore(
  view: RenderView,
  store: BitmapStore,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  x: number,
  y: number,
  width: number,
  height: number,
  samples: number,
  ct: ColorTransformValues | null,
  blend: string,
): boolean {
  const mode = BLEND_NAMES.indexOf(blend);
  const tint = ct ? tintOf(ct) : null;
  if (
    mode <= NORMAL ||
    ((mode === ERASE || mode === ALPHA) && !store.transparent) ||
    (tint && !tintFits(tint)) ||
    !takesDraws(view, store)
  ) {
    return false;
  }

  const choice = view.paints.choice;
  if (
    choice &&
    !view.checked &&
    stampKept(view, store, o, m, x, y, width, height, samples, ct, blend)
  ) {
    return true;
  }

  const area = width * height * samples * samples;
  if (choice && !choice.leavesBlended(o, store, width * height, area, mode)) {
    return false;
  }

  if (choice) {
    choice.into = store;
  }

  let entries = 0;
  const start = choice ? performance.now() : 0;
  const handle = view.paints.storeTexture(store);
  const drawn = drawAlone(view, o, m, width, height, samples, (n) => {
    entries = view.scene.length;
    if (choice && !choice.composites(o, store, area, entries, mode)) {
      return false;
    }

    view.uploadOutlines();
    return view.backend.drawIntoTexture(
      view.commands,
      view.scene,
      view.rows,
      view.geometries,
      view.textures,
      view.filters,
      view.keeps,
      view.target,
      width,
      height,
      n,
      handle.id,
      x,
      y,
      !store.transparent,
      0,
      tint,
      mode,
    );
  });
  if (choice) {
    choice.into = null;
  }

  if (!drawn) {
    return false;
  }

  view.paints.drawn(store);
  choice?.wroteBlended(o, store, width * height, area, mode, entries, performance.now() - start);
  return true;
}

/**
 * The most pixels of a stamp in a mode without a loop of its own, or tinted:
 * those take up to 33 ns a pixel, and WebGL some 45 us for a stamp of any size.
 */
const SLOWLY = 1024;

/**
 * A small object drawn just so before, many times a frame into one bitmap
 * (Stamps): its pixels kept, from a draw on the CPU if there are none, and
 * composited into the store there; whether they were.
 */
function stampKept(
  view: RenderView,
  store: BitmapStore,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  x: number,
  y: number,
  width: number,
  height: number,
  samples: number,
  ct: ColorTransformValues | null,
  blend: string,
): boolean {
  const { choice } = view.paints;
  if (!choice) {
    return false;
  }

  const pixels = width * height;
  if (
    !view.companion ||
    view.backend.stale ||
    !choice.cache.holds(o, pixels) ||
    (pixels > SLOWLY && !drawsKeptQuickly(blend, ct))
  ) {
    choice.stamps.repeated = false;
    return false;
  }

  const round = choice.stamps.take(o, store, m, width, height, samples, choice.frames);
  if (!round) {
    return false;
  }

  const { cache } = choice;
  const quality = view.stageQuality;
  let kept = cache.peek(o, m, width, height, samples, quality);
  if (kept) {
    choice.reused++;
  } else {
    const epoch = pickWork.changes;
    if (!choice.stamps.missed(round) || !cache.keeps(o, m, pixels, epoch)) {
      choice.stamps.fail(round);
      return false;
    }

    const { companion } = view;
    kept = drawAlone(view, o, m, width, height, samples, (n) =>
      snapshotOnCpu(view, companion, o, width, height, n),
    );
    if (!kept) {
      choice.stamps.fail(round);
      return false;
    }

    // The bounds of one object can round a pixel apart at some places: those few keep out of
    // the way of the others.
    if (choice.stamps.repeated) {
      cache.save(o, m, width, samples, quality, epoch, kept);
    }
  }

  store.drawnByChoice = true;
  try {
    drawKept(store, kept, x, y, width, height, ct, blend);
  } finally {
    store.drawnByChoice = false;
  }

  return true;
}

/** Whether `store`'s texture can be drawn into: not lost, too large for one, or opaque and holding alpha. */
function takesDraws(view: RenderView, store: BitmapStore): boolean {
  return (
    !store.disposed &&
    !store.holdsAlpha &&
    Math.max(store.width, store.height) <= view.backend.textureLimit &&
    !view.backend.lost
  );
}

/**
 * Whether this draw repeats the one before it: the same object, matrix,
 * size and samples. Noted as the one before the next.
 */
function repeatsLastDraw(
  view: RenderView,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  width: number,
  height: number,
  samples: number,
): boolean {
  const last = view.lastDraw;
  const same =
    last.serial === o.serial &&
    last.a === m.a &&
    last.b === m.b &&
    last.c === m.c &&
    last.d === m.d &&
    last.tx === m.tx &&
    last.ty === m.ty &&
    last.width === width &&
    last.height === height &&
    last.samples === samples;
  last.serial = o.serial;
  last.a = m.a;
  last.b = m.b;
  last.c = m.c;
  last.d = m.d;
  last.tx = m.tx;
  last.ty = m.ty;
  last.width = width;
  last.height = height;
  last.samples = samples;
  return same;
}

/**
 * A draw's pixels kept from before (SnapshotCache), tinted by `ct` where
 * given, composited into `store` on the CPU, where its pixels are; whether
 * they were. Nothing is drawn or read back, as with a snapshot taken again.
 */
function reuseKept(
  view: RenderView,
  store: BitmapStore,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  x: number,
  y: number,
  width: number,
  height: number,
  samples: number,
  ct: ColorTransformValues | null,
): boolean {
  const choice = view.paints.choice;
  if (!choice || view.backend.lost || view.backend.stale) {
    return false;
  }

  const output = choice.output(store, x, y);
  if (!output.fits(width, height)) {
    return false;
  }

  // A plain draw into a store whose texture is current goes to the GPU's
  // choice: composited here, the whole store would be uploaded again.
  if (!ct && !view.paints.needsPixelUpload(store)) {
    return false;
  }

  const saved = choice.cache.get(o, m, width, height, samples, view.stageQuality);
  if (!saved) {
    return false;
  }

  // As a snapshot's reuse, it leaves what the choice has timed as it was.
  choice.reused++;
  store.drawnByChoice = true;
  output.complete(saved, width, height, ct);
  store.drawnByChoice = false;
  return true;
}

/** `ct` as a backend tints by it: BitmapData.draw's colour transform truncated to whole numbers. */
function tintOf(ct: ColorTransformValues): Tint {
  return [
    Math.trunc(ct.rMul * 256),
    Math.trunc(ct.gMul * 256),
    Math.trunc(ct.bMul * 256),
    Math.trunc(ct.aMul * 256),
    Math.trunc(ct.rAdd),
    Math.trunc(ct.gAdd),
    Math.trunc(ct.bAdd),
    Math.trunc(ct.aAdd),
  ];
}
