// BitmapData.draw's draws of display objects (RenderView.snapshot): an
// object walked and planned alone, in lists of its own apart from the
// stage's, then drawn by the backend or by the CPU drawer beside it, which
// the automatic drawer chooses between, and read back as ARGB.
import { type Backend, DRAW } from "@swf2es/render";
import { argbOf } from "../bitmap/bitmap.js";
import type { BitmapOutput } from "../bitmap/output.js";
import { type DisplayObject, pickWork } from "../display/displayobject.js";
import { shifted } from "../display/geometry.js";
import { allowResets, MOST, resetSegments, store as saffronStore } from "../text/saffron.js";
import type { RenderView } from "./view.js";

/** A second backend for bitmap draws. The GPU still owns the stage and registry lists. */
export interface BitmapBackend {
  readonly drainsRegistries: boolean;
  readonly filteredRects: readonly number[];
  dropTexture(id: number): void;
  uploadOutlines: Backend["uploadOutlines"];
  trySnapshotArgb(
    ...args: [...Parameters<NonNullable<Backend["snapshotArgb"]>>, BitmapOutput?]
  ): Uint32Array | null;
  destroy(): void;
}

/** RenderView.snapshot's draw. */
export function takeSnapshot(
  view: RenderView,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  width: number,
  height: number,
  samples: number,
): Uint32Array {
  const choice = view.paints.choice;
  const timed = choice && !view.checked;
  const epoch = pickWork.changes;
  const blended = choice?.startSnapshot() ?? false;
  if (timed && !view.backend.lost && !view.backend.stale) {
    const saved = choice.cache.get(o, m, width, height, samples, view.stageQuality);
    if (saved) {
      choice.reused++;
      return saved;
    }
  }

  let keep = false;
  const pixels = drawAlone(view, o, m, width, height, samples, (n) => {
    const area = width * height * n * n;
    const entries = view.scene.length;
    const start = timed ? performance.now() : 0;
    const companion = !choice || choice.prefersSnapshot(o, area, entries) ? view.companion : null;
    if (companion) {
      const cpu = snapshotOnCpu(view, companion, o, width, height, n);
      if (cpu) {
        if (timed) {
          const ms = performance.now() - start;
          choice.snapshotTime(o, area, entries, true, ms, blended);
          // One drawn just so before is likely to be again.
          keep = ms >= 1 || (blended && choice.stamps.repeated);
        }
        return cpu;
      }
      // A refused CPU draw breaks the timing streak. Its fallback includes
      // the failed CPU attempt and cannot measure an independent GPU trial.
      if (timed) {
        choice.refusedSnapshot(o);
      }
    }

    const gpu = snapshotOnBackend(view, width, height, n);
    if (timed && !view.backend.lost && !view.backend.stale) {
      if (!companion) {
        choice.snapshotTime(o, area, entries, false, performance.now() - start, blended);
      }

      // A changed source can move to WebGL and then settle again. A
      // refused CPU draw, on the other hand, may be waiting on a source.
      keep = !companion;
    }
    return gpu;
  });

  if (keep && choice && pixels) {
    choice.cache.save(o, m, width, samples, view.stageQuality, epoch, pixels);
  }

  return pixels ?? new Uint32Array(Math.max(0, width * height));
}

function snapshotOnBackend(
  view: RenderView,
  width: number,
  height: number,
  n: number,
): Uint32Array {
  const backend = view.backend;
  view.uploadOutlines();
  // ARGB as the backend has it where it does (the CPU's), else its RGBA swapped.
  if (backend.snapshotArgb) {
    return backend.snapshotArgb(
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
    );
  }

  return argbOf(
    backend.snapshot(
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
    ),
  );
}

export function runCpu(
  view: RenderView,
  cpu: BitmapBackend,
  width: number,
  height: number,
  n: number,
  output?: BitmapOutput,
): Uint32Array | null {
  cpu.uploadOutlines(saffronStore.data, saffronStore.used, saffronStore.epoch);
  return cpu.trySnapshotArgb(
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
    output,
  );
}

/**
 * A GPU upload can have released a geometry's arrays. Remove every
 * released geometry the pass named, invalidate spans naming those ids
 * and let the owners build them again in one more walk. If that still
 * leaves an unavailable source, the GPU draws the same plan.
 */
export function snapshotOnCpu(
  view: RenderView,
  cpu: BitmapBackend,
  o: DisplayObject,
  width: number,
  height: number,
  n: number,
  output?: BitmapOutput,
): Uint32Array | null {
  const choice = view.paints.choice;
  if (choice && (view.backend.lost || view.backend.stale)) {
    return null;
  }

  const { scene, geometries } = view;
  let rebuild = false;
  for (let i = 0; i < scene.length; i++) {
    if (scene.kind[i] === DRAW && geometries.rebuild(scene.geometry[i])) {
      rebuild = true;
    }
  }

  if (rebuild) {
    view.drawnRoot = null;
    view.spans.drop();
    view.planAlone(o);
  }

  // A checked draw still needs the separate source to compare to WebGL.
  const pixels = runCpu(view, cpu, width, height, n, view.checked ? undefined : output);
  if (pixels) {
    if (choice && view.checked) {
      const reference = snapshotOnBackend(view, width, height, n);
      // A context lost during the reference returns clear pixels. Keep
      // WebGL's usual fallback, since there is no draw to compare with.
      if (view.backend.lost || view.backend.stale) {
        return null;
      }

      choice.check(pixels, reference, width, height, cpu.filteredRects);
    }

    choice?.drawnOnCpu();
    for (let i = 0; i < scene.length; i++) {
      if (scene.kind[i] === DRAW) {
        geometries.hold(scene.geometry[i]);
      }
    }
  } else if (choice) {
    choice.refused(width * height * n * n);
  }

  return pixels;
}

/**
 * `o` drawn as `drawInto` draws it, through `m` in a store's pixels at
 * `zoom` texels a pixel, into `width` by `height` texels of texture `id`
 * at (x, y): a store's draw at display resolution (DisplayBitmaps), drawn
 * `margin` texels wider each way for filters to read past its edges.
 */
export function drawTexels(
  view: RenderView,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  x: number,
  y: number,
  width: number,
  height: number,
  samples: number,
  zoom: number,
  id: number,
  opaque: boolean,
  margin: number,
): boolean {
  if (view.backend.lost) {
    return false;
  }

  // Drawn `margin` texels wider each way, only what lies within composited.
  const across = width + 2 * margin;
  const down = height + 2 * margin;
  const shifted = margin ? { ...m, tx: m.tx + margin / zoom, ty: m.ty + margin / zoom } : m;
  const drawn = drawAlone(
    view,
    o,
    shifted,
    across,
    down,
    samples,
    (n) => {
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
        across,
        down,
        n,
        id,
        x,
        y,
        opaque,
        margin,
      );
    },
    zoom,
  );
  return !!drawn;
}

/**
 * `o` walked and planned alone, through `m` into a `width` by `height`
 * bitmap at `samples` a side, as few as a texture holds, then `draw`n
 * with the samples taken; null for a size no texture holds. At `zoom`
 * texels a pixel, `width` and `height` in texels, as on a stage shown
 * that much larger.
 */
export function drawAlone<T>(
  view: RenderView,
  o: DisplayObject,
  m: { a: number; b: number; c: number; d: number; tx: number; ty: number },
  width: number,
  height: number,
  samples: number,
  draw: (samples: number) => T,
  zoom = 1,
): T | null {
  // As many samples as a texture holds, halved as BitmapData.draw's are.
  let n = Math.max(1, samples);
  const limit = view.backend.textureLimit;
  while (n > 1 && Math.max(width, height) * n > limit) {
    n /= 2;
  }

  if (width <= 0 || height <= 0 || Math.max(width, height) > limit) {
    return null;
  }

  // Into lists of its own: the stage's hold the frame before's, which its spans name.
  const stage = view.passState();
  view.scene = view.drawScene;
  view.rows = view.drawRows;
  // Flash filters what it draws into a bitmap at the bitmap's pixels, whatever it samples their
  // edges at: at a texel a pixel a filtered layer is drawn at the samples, halved to the pixels
  // as the draw is, and filtered there, at a unit a pixel (WebGLBackend, planChain). At a zoom
  // it is the stage shown that much larger, filtered as that is.
  const whole = zoom === 1;
  view.target = {
    width: width * n,
    height: height * n,
    scale: n * zoom,
    x: 0,
    y: 0,
    resolution: 1,
    pixel: n,
    filterPixel: whole ? n : 1,
  };
  view.filterUnits = whole ? 1 : null;
  view.scale = n * zoom;
  view.resolution = 1;
  view.screenScale = zoom;
  view.drawRoot = o;
  view.snapshotting = true;
  view.drawMatrix = o.scroll ? shifted(m, o.scroll) : m;
  view.paints.choice?.begin();
  try {
    if (saffronStore.used > MOST * 0.75) {
      resetSegments();
    }

    allowResets(false);
    view.planAlone(o);
    return draw(n);
  } finally {
    view.paints.choice?.end();
    allowResets(true);
    view.restorePass(stage);
    // Even if there is no stage frame between two draws, the next
    // draw must have room for a different set of projected objects.
    const drawn = view.planes.drawnBitmaps;
    for (let i = 0; i < drawn.length; i++) {
      view.keeps.remove(drawn[i]);
    }
    drawn.length = 0;
    // What the pass named is drawn: none of it is named by a draw to come (usedSinceDrawn).
    view.textures.executed();
    view.textItems.endDraw();
  }
}
