// The geometries the view draws shapes, bitmaps and glyphs with (RenderView),
// made once and kept while drawn: a shape layer's parts, each for its
// layer's version, a drawing used as a mask's apart; a bitmap's quad of
// each size; a glyph's fill. A drawing drawn again lets go of the parts
// of the layers it no longer draws (dropUndrawn). A layer slow to tessellate
// keeps its triangles past its geometries' expiry, to add them again
// (kept-parts.ts).
import type { Glyph } from "@swf2es/format";
import { type Geometries, type GeometryHandle, RELEASE_FRAMES } from "@swf2es/render";
import type { DisplayObject } from "../display/displayobject.js";
import { SLICES_KEPT } from "../display/scale9.js";
import { type ShapeLayer, shapeLayers } from "../display/shapes.js";
import { moveLast } from "../display/value-lists.js";
import { type FillTessellator, fillsApart, type PartArea, partArea } from "./fills.js";
import { Grown, maskedApart } from "./grown-fills.js";
import { type KeptEntry, type KeptParts, keptParts } from "./kept-parts.js";
import type { LineCache } from "./lines.js";
import { bitmapQuad, layerParts, type PartPaint } from "./shapes.js";
import { glyphShape } from "./text.js";

/** Quads made, past which those let go of are looked for and forgotten. */
const QUAD_KEYS = 512;

/**
 * Frames a part of several fills stands unchanged before it is looked into
 * (markFlat), drawn through its layer until then: a drawing made again on
 * every frame, as a burst of particles in add is, would otherwise
 * tessellate its fills together on every frame, at several times what
 * tessellating them apart costs. Each look at an object's part doubles what
 * its next parts must stand, up to MOST_STANDING_FRAMES: one drawn again
 * every second or third frame stands a frame or two, and is looked into a
 * few times, not every time.
 */
const STANDING_FRAMES = 1;
const MOST_STANDING_FRAMES = 64;

/**
 * A part as made: its geometry's handle, the frame it was made on, and the
 * layer's fills of a part of several not yet looked into (markFlat), from
 * `fillsFrom` up to `fillsTo`, none once they have been, with what the look
 * weighs of its triangles (partArea), taken from its arrays before the
 * registry lets go of them (RELEASE_FRAMES), and only for a part asked to
 * be looked into (markFlat).
 */
export interface MadePart extends PartPaint {
  handle: GeometryHandle;
  madeAt: number;
  fillsFrom: number;
  fillsTo: number;
  area: PartArea | null;
  /** Found flat (markFlat): kept triangles added again are flat too, their arrays' flag unset. */
  flat: boolean;
}

/** A layer's parts as made, for its version, as a drawing changes its last layer in place. */
export interface Made {
  parts: MadePart[];
  version: number;
  checkedAt: number;
  /**
   * Its parts' geometries, where they were slow to make (SLOW_PARTS_MS)
   * and are among those kept (kept-parts.ts): added again when theirs
   * expire, rather than tessellated again.
   */
  kept: KeptEntry | null;
  /**
   * Its last fill, where it is of many contours, to be kept apart once it
   * grows, and the layers it is then drawn as, whose parts these are.
   */
  grown: Grown | null;
  apart: ShapeLayer[] | null;
}

/**
 * The layers an object's drawing was last drawn as (dropUndrawn).
 * A drawing refills its own list in place, so keep a copy. Mirroring
 * and slicing give lists of their own that stay as drawn.
 */
interface DrawnLayers {
  version: number;
  source: ShapeLayer[];
  plain: ShapeLayer[] | null;
  variants: ShapeLayer[][] | null;
}

/** A mirrored list and the recent slices of each facing. */
const VARIANTS = 1 + 2 * SLICES_KEPT;

export class Parts {
  private readonly made = new WeakMap<ShapeLayer, Made>();
  private readonly maskMade = new WeakMap<ShapeLayer, Made>();
  /**
   * The layers each object's drawing (Graphics) was last drawn as, and of
   * which version: those its next version leaves out are let go of then.
   */
  private readonly drawnLayers = new WeakMap<DisplayObject, DrawnLayers>();
  /** The frames each object's next part must stand before it is looked into (markFlat). */
  private readonly standing = new WeakMap<DisplayObject, number>();
  /** Quads by their width, then their height: numbers, not a key formatted from them. */
  private readonly quads = new Map<number, Map<number, GeometryHandle>>();
  /** Quads made since the last were let go of, which past QUAD_KEYS looks for those gone. */
  private quadsMade = 0;
  /** Each glyph's fill, made once for every text drawn in it; null for an empty glyph. */
  private readonly glyphs = new WeakMap<Glyph, GeometryHandle | null>();

  constructor(
    private readonly geometries: Geometries,
    private readonly tessellator: FillTessellator,
    private readonly lineCache: LineCache,
    /** Where slow layers' triangles are kept: every view's store, or a test's. */
    private readonly kept: KeptParts = keptParts,
  ) {}

  /** The view destroyed: its kept triangles let go of, which another view's budget may use. */
  destroy(): void {
    this.kept.forgetView(this.geometries);
  }

  /** A frame drawn, its geometries' frame ended: the kept triangles whose geometries expired counted. */
  endFrame(): void {
    this.kept.settle(this.geometries);
  }

  /**
   * `o`'s drawing drawn as `layers` of `version`: the parts of the layers it
   * was last drawn as and is no more let go of now. A drawing cleared and
   * drawn again on every frame, as a software 3D engine draws its
   * triangles, makes new layers each time, whose old parts the idle frames
   * would otherwise keep for hundreds of frames.
   */
  dropUndrawn(o: DisplayObject, layers: ShapeLayer[], version: number): void {
    // An AVM1 load can replace the drawing of the same clip, starting
    // the new drawing's version count over.
    const source = o.drawing?.layers ?? layers;
    let last = this.drawnLayers.get(o);
    if (!last || last.source !== source || last.version !== version) {
      o.drawing?.shown();
      if (last?.plain) {
        this.dropMissing(last.plain, layers);
      }

      for (const variant of last?.variants ?? []) {
        this.dropMissing(variant, layers);
      }

      last = { version, source, plain: null, variants: null };
      this.drawnLayers.set(o, last);
    }

    if (layers === source) {
      last.plain ??= layers.slice();
      return;
    }

    // Resizing does not advance the drawing's version. Forget old lists
    // without invalidating geometry a command in this frame may still
    // name. The registry ages those handles as usual.
    last.variants ??= [];
    const variants = last.variants;
    const at = variants.lastIndexOf(layers);
    if (at >= 0) {
      moveLast(variants, at);
    } else {
      if (variants.length === VARIANTS) {
        variants.shift();
      }

      variants.push(layers);
    }
  }

  /** The parts of those of `layers` that are not in `now` let go of. */
  private dropMissing(layers: ShapeLayer[], now: ShapeLayer[]): void {
    // A drawing added to has all it had where it was, or all but its last layers.
    let same = 0;
    while (same < layers.length && layers[same] === now[same]) {
      same++;
    }

    if (same === layers.length) {
      return;
    }

    const left = new Set(now);
    for (let i = same; i < layers.length; i++) {
      const layer = layers[i];
      if (!left.has(layer)) {
        this.dropParts(this.made, layer);
        this.dropParts(this.maskMade, layer);
        this.lineCache.drop(layer);
      }
    }
  }

  /** `layer`'s parts in `cache` let go of. */
  private dropParts(cache: WeakMap<ShapeLayer, Made>, layer: ShapeLayer): void {
    const made = cache.get(layer);
    if (!made) {
      return;
    }

    if (made.apart) {
      for (const own of made.apart) {
        this.dropParts(cache, own);
      }
    } else {
      this.removeAll(made.parts);
    }

    this.kept.forget(made);
    cache.delete(layer);
  }

  /** The geometries of `parts` let go of, those still kept. */
  private removeAll(parts: MadePart[]): void {
    for (const { handle } of parts) {
      if (this.geometries.alive(handle)) {
        this.geometries.remove(handle.id);
      }
    }
  }

  /**
   * `layer`'s parts, made if they were not, or one was let go of, or it
   * changed since; a drawing used as a mask's apart, filled non-zero.
   */
  partsOf(layer: ShapeLayer, masking = false): Made["parts"] {
    const version = layer.version ?? 0;
    const cache = masking ? this.maskMade : this.made;
    const made = cache.get(layer);
    // Additions and frame advances cannot invalidate handles; removals can, even mid-frame.
    if (made && made.version === version) {
      const removalVersion = this.geometries.removalVersion;
      if (made.checkedAt === removalVersion) {
        return made.parts;
      }

      let alive = true;

      for (let i = 0; alive && i < made.parts.length; i++) {
        alive = this.geometries.alive(made.parts[i].handle);
      }

      if (alive) {
        made.checkedAt = removalVersion;
        return made.parts;
      }
    }

    const apart = made?.version === version ? made.apart : (made?.grown?.layers(layer) ?? null);
    if (made && apart) {
      return this.partsApart(cache, made, apart, version, masking);
    }

    if (made?.apart) {
      this.dropParts(cache, layer);
    } else {
      this.removeAll(made?.parts ?? []);
    }

    if (made?.kept && made.version === version) {
      const kept = made.kept.geometries;
      const madeAt = this.geometries.frame;
      // Looked into or not (markFlat) as they were, and standing again from now before a look.
      made.parts = made.parts.map((part, i) => {
        // Found flat once its arrays were the store's alone, which the registry had let go of.
        if (part.flat) {
          kept[i].flat = true;
        }

        return { ...part, handle: this.geometries.add(kept[i]), madeAt };
      });
      made.checkedAt = this.geometries.removalVersion;
      this.kept.added(made);
      return made.parts;
    }

    if (made) {
      this.kept.forget(made);
    }

    const outcome = { refused: false };
    const started = this.kept.now();
    const filled = masking ? maskedApart(layer) : layer;
    const fresh = layerParts(filled, this.tessellator, masking, outcome);
    const ms = this.kept.now() - started;
    // The layer can outlive its handle. Let the registry release the tessellated buffers on expiry,
    // unless they were slow to make.
    const parts = fresh.map(({ geometry, paint, mesh, fillsFrom = 0, fillsTo = 0 }) => ({
      handle: this.geometries.add(geometry),
      paint,
      mesh,
      madeAt: this.geometries.frame,
      fillsFrom,
      fillsTo,
      area: null,
      flat: false,
    }));
    const entry: Made = {
      parts,
      version,
      checkedAt: this.geometries.removalVersion,
      kept: null,
      // A layer that never changes never grows.
      grown: layer.version === undefined ? null : Grown.of(layer, masking),
      apart: null,
    };
    cache.set(layer, entry);
    // A fill refused is tried again when the geometries expire, as it would be otherwise.
    if (!outcome.refused) {
      this.kept.keep(
        layer,
        entry,
        fresh.map((part) => part.geometry),
        ms,
        this.geometries,
      );
    }

    return parts;
  }

  /**
   * The parts of a layer, `made` in `cache` for a version of it before,
   * whose last fill grew since: those of the layers it is now drawn as,
   * `apart`, one after another, the ones it no longer is let go of.
   */
  private partsApart(
    cache: WeakMap<ShapeLayer, Made>,
    made: Made,
    apart: ShapeLayer[],
    version: number,
    masking: boolean,
  ): MadePart[] {
    if (!made.apart) {
      this.removeAll(made.parts);
      this.kept.forget(made);
      made.kept = null;
    } else if (made.apart !== apart) {
      const now = new Set(apart);
      for (const own of made.apart) {
        if (!now.has(own)) {
          this.dropParts(cache, own);
        }
      }
    }

    made.parts = apart.flatMap((own) => this.partsOf(own, masking));
    made.apart = apart;
    made.version = version;
    made.checkedAt = this.geometries.removalVersion;
    return made.parts;
  }

  /**
   * `part` of `layer`, of several fills, drawn by `o`, marked flat
   * (Geometries.markFlat) if they do not overlap: for a part drawn alone in
   * a blend mode, which is then drawn without a layer of its own. Looked
   * into once, and only once it has stood as long as `o`'s parts must
   * (STANDING_FRAMES). Asked of every part of several, it would tessellate
   * each such layer twice.
   */
  markFlat(o: DisplayObject, layer: ShapeLayer, part: MadePart): void {
    const { fillsFrom, fillsTo } = part;
    const standing = this.standing.get(o) ?? STANDING_FRAMES;
    const stood = this.geometries.frame - part.madeAt;
    if (fillsTo <= fillsFrom) {
      return;
    }

    // Weighed from its arrays on its last frame before the registry may let go of them, or as it
    // is looked into while they are held: a part drawn anew each frame is never weighed.
    if (!part.area && (stood >= RELEASE_FRAMES - 1 || stood >= standing)) {
      const data = this.geometries.alive(part.handle) ? this.geometries.get(part.handle.id) : null;
      part.area = data ? partArea(data.positions, data.indices) : null;
    }

    if (stood < standing) {
      return;
    }

    part.fillsTo = fillsFrom;
    this.standing.set(o, Math.min(standing * 2, MOST_STANDING_FRAMES));
    const area =
      part.area ?? (this.geometries.alive(part.handle) ? this.lateArea(layer, part) : null);
    part.area = null;
    // A handle a loss or an expiry let go of may name another geometry by now.
    if (
      area &&
      this.geometries.alive(part.handle) &&
      fillsApart(layer, fillsFrom, fillsTo, area, this.tessellator)
    ) {
      part.flat = true;
      this.geometries.markFlat(part.handle.id);
    }
  }

  /**
   * The PartArea of `part` of `layer`, asked to be looked into first after
   * the registry let go of its arrays, as a shape drawn for a while becomes
   * alone in a blend mode: from its layer's kept triangles, or its layer
   * tessellated again for the weighing alone, its geometry left as it is.
   * Asking for the arrays again (Geometries.rebuild) would draw the part
   * through a blend layer till it was made again and had stood.
   */
  private lateArea(layer: ShapeLayer, part: MadePart): PartArea | null {
    const made = this.made.get(layer);
    const index = made ? made.parts.indexOf(part) : -1;
    const kept = index >= 0 ? made?.kept?.geometries[index] : undefined;
    if (kept) {
      return partArea(kept.positions, kept.indices);
    }

    const again = layerParts(layer, this.tessellator).find(
      (p) => p.fillsFrom === part.fillsFrom && (p.fillsTo ?? 0) > (p.fillsFrom ?? 0),
    );
    return again ? partArea(again.geometry.positions, again.geometry.indices) : null;
  }

  /** A glyph's outline as a white fill, in the font's units over 20, as shapeLayers takes twips. */
  glyphGeometry(glyph: Glyph): GeometryHandle | null {
    const known = this.glyphs.get(glyph);
    if (known === null || (known && this.geometries.alive(known))) {
      return known;
    }

    const layers = shapeLayers(glyphShape(glyph));
    const part = layers.length > 0 ? layerParts(layers[0], this.tessellator)[0] : undefined;
    const handle = part ? this.geometries.add(part.geometry) : null;
    this.glyphs.set(glyph, handle);
    return handle;
  }

  /** A white square of a pixel, for a row to scale to a rectangle. */
  unitQuad(): GeometryHandle {
    return this.quad(1, 1);
  }

  /** A bitmap's quad of its size, made once for every bitmap of that size. */
  quad(width: number, height: number): GeometryHandle {
    let byHeight = this.quads.get(width);
    const known = byHeight?.get(height);
    if (known && this.geometries.alive(known)) {
      return known;
    }

    // Device text makes quads of many sizes: those let go of are forgotten.
    if (++this.quadsMade > QUAD_KEYS) {
      this.quadsMade = 0;
      for (const [w, heights] of this.quads) {
        for (const [h, handle] of heights) {
          if (!this.geometries.alive(handle)) {
            heights.delete(h);
          } else {
            this.quadsMade++;
          }
        }

        if (heights.size === 0) {
          this.quads.delete(w);
        }
      }

      // Its width's map, which the sweep may have let go of.
      byHeight = this.quads.get(width);
    }

    if (!byHeight) {
      byHeight = new Map();
      this.quads.set(width, byHeight);
    }

    const handle = this.geometries.add(bitmapQuad(width, height));
    byHeight.set(height, handle);
    return handle;
  }
}
