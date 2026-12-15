// A filtered object's layer (RenderView): its filters worked out for the
// units it is drawn at, again only as they change, and cut to what fits a
// texture; their passes added to the frame's filters; and their output
// kept, to be composited again where nothing it was made of changed.
import type { Matrix } from "@swf2es/format";
import {
  BLEND,
  drawnArea,
  type Filters,
  filteredRect,
  type Geometries,
  type KeepHandle,
  type Keeps,
  type MeasureTarget,
  type Rows,
  type SceneList,
  type TextureHandle,
  type Textures,
} from "@swf2es/render";
import { rgbaInto } from "../bitmap/bitmap.js";
import type { ShaderImage, ShaderUse } from "../bitmap/pixel-bender.js";
import { type BitmapEdges, bitmapEdges, NO_EDGES, sameEdges } from "../display/bounds.js";
import { Container } from "../display/container.js";
import { type DisplayObject, pickWork, TRANSFORM } from "../display/displayobject.js";
import {
  type Filter as FilterRecord,
  filterRoom,
  paddingCap,
  sameFilterRecords,
} from "../display/filters.js";
import { type FilterPlan, needsBitmapEdges, planFilters } from "./filters.js";
import { GRADIENT_IDLE_FRAMES, type Paints } from "./paints.js";
import { kernelGlslOf, kernelParameters } from "./pixel-bender-glsl.js";

/**
 * How far, in stage pixels, a mask's offset from its object may differ from the one its output was
 * made at and still be the same: the difference of two places on the stage rounds otherwise from
 * frame to frame where both moved, by far less than a twip, a 20th of a pixel, which moves it.
 */
const SAME_OFFSET = 1e-6;

/**
 * A filtered object's output as last made: whether it was kept, as which
 * kept output, for which plan and generation; its scale and turn on the
 * stage and its place there in target pixels; its area as measured and
 * its rectangle; the mask that clipped what it filtered, if any, whether by
 * its alpha, where it stood against the object and the changes it was made
 * after; and how many
 * frames in a row it changed. `reused` and `keeping` say what this frame
 * does with it.
 */
export interface KeptOutput {
  handle: KeepHandle | null;
  plan: FilterPlan;
  generation: number;
  /** The stage's frame it was last drawn on, whether it scrolled then, and whether it was measured. */
  seenAt: number;
  /** The key of the 9-slice that reshaped what it drew, or "". */
  sliceKey: string;
  scrolled: boolean;
  measured: boolean;
  kept: boolean;
  reused: boolean;
  keeping: boolean;
  /** Device text missing from the pixels, also reported when composited again. */
  undrawnTexts: number;
  changing: number;
  linear: number[];
  x: number;
  y: number;
  pad: number;
  /** Whether its layer was the bitmap of its filters (SceneList.solids). */
  solid: boolean;
  area: Float64Array;
  rect: Int32Array;
  mask: DisplayObject | null;
  /** Whether the mask clipped by its alpha rather than its shape. */
  byAlpha: boolean;
  /** The mask's transform on the stage, its move less the object's (a b c d tx ty). */
  maskPlace: Float64Array;
  /** pickWork.changes as it was made: a change in its mask since makes it anew. */
  madeAt: number;
}

/**
 * A filtered object's filters worked out for its records at its units,
 * and cut to the last cap its padding needed, if any.
 */
interface KeptPlan {
  records: readonly FilterRecord[];
  /** The edges adl's bitmap of the object has a pixel past, which it was planned for (bitmapEdges). */
  edges: BitmapEdges;
  units: number;
  plan: FilterPlan | null;
  cap: number;
  capped: FilterPlan | null;
}

export class FilterLayers {
  /** Each filtered object's filters worked out, for the records, units and room they were for. */
  private readonly filterPlans = new WeakMap<DisplayObject, KeptPlan>();
  /** A filtered object's drawn area, measured where its padding may not fit (fitFilters). */
  private readonly drawn: number[] = [];
  /** What each filtered object's output was kept for. */
  private readonly outputs = new WeakMap<DisplayObject, KeptOutput>();
  /** The filtered layers drawn this frame, each its output's record and its layer number. */
  private readonly ran: (KeptOutput | number)[] = [];
  private readonly movedArea = new Float64Array(4);
  /** The textures of the images ShaderFilters' kernels sample, by image. */
  private readonly images = new WeakMap<ShaderImage, TextureHandle>();
  /** Each blend shader's or shader fill's values and kernel, and where in them its images' textures go. */
  private readonly kernels = new WeakMap<
    ShaderUse,
    {
      values: Float32Array;
      ints: Int32Array;
      kernel: string | null;
      images: { image: ShaderImage; at: number }[];
      /** The chain it was added as last: in which filters, at which generation, blending whole. */
      filters: Filters | null;
      generation: number;
      whole: boolean;
      chain: number;
    }
  >();
  /** A reused output's rectangle (keptOutput). */
  readonly keptRect = new Int32Array(4);

  constructor(
    private readonly geometries: Geometries,
    private readonly textures: Textures,
    private readonly keeps: Keeps,
    private readonly paints: Paints,
  ) {}

  /**
   * Whether `o`'s filters' output kept last can be drawn again, its rectangle then in keptRect;
   * else whether to keep what they make now. Kept while nothing they ran on changed but where it is
   * on the stage: not past a change in `o` but a move, in what is in it, in its scale or turn on
   * the stage (a b c d of its transform there, read from `places[at]` with tx ty so that none is
   * boxed passing it), a move of what it scrolls, its filters, or the screen's scale; and drawn
   * again only while its rectangle moved with it, its size the same and its corner within a pixel.
   * One that changes frame after frame is not kept, as keeping it would cost a target for nothing.
   * `frames` and `generation` are the view's: the stage's frames drawn, and what outputs are kept
   * at; `whole` how its layer covers whole pixels (@swf2es/render's SceneList.wholes). `mask`,
   * placed on the stage at `maskPlace`, clips what they run on, by its alpha where `byAlpha` says:
   * kept while it clips as it did, stands as it did against the object and nothing in it changed
   * but where it stands.
   * Whether it clips by alpha follows where it is on the list, which moves nothing in it.
   */
  keptOutput(
    o: DisplayObject,
    plan: FilterPlan,
    sliceKey: string,
    places: Float64Array,
    at: number,
    target: MeasureTarget,
    frames: number,
    generation: number,
    whole: number,
    mask: DisplayObject | null,
    maskPlace: Matrix | null,
    byAlpha: boolean,
  ): KeptOutput {
    const a = places[at];
    const b = places[at + 1];
    const c = places[at + 2];
    const d = places[at + 3];
    let k = this.outputs.get(o);
    if (!k) {
      k = {
        handle: null,
        plan,
        generation,
        seenAt: -1,
        sliceKey,
        scrolled: false,
        measured: false,
        kept: false,
        reused: false,
        keeping: false,
        undrawnTexts: 0,
        changing: 0,
        linear: [a, b, c, d],
        x: 0,
        y: 0,
        pad: 0,
        solid: false,
        area: new Float64Array(4),
        rect: new Int32Array(4),
        mask: null,
        byAlpha: false,
        maskPlace: new Float64Array(6),
        madeAt: 0,
      };
      this.outputs.set(o, k);
    }

    const x = places[at + 4] * target.scale;
    const y = places[at + 5] * target.scale;
    const l = k.linear;
    const mp = k.maskPlace;
    const mx = maskPlace ? maskPlace.tx - places[at + 4] : 0;
    const my = maskPlace ? maskPlace.ty - places[at + 5] : 0;
    const masked =
      k.mask !== mask ||
      k.byAlpha !== byAlpha ||
      (maskPlace !== null &&
        (mp[0] !== maskPlace.a ||
          mp[1] !== maskPlace.b ||
          mp[2] !== maskPlace.c ||
          mp[3] !== maskPlace.d ||
          !(Math.abs(mp[4] - mx) <= SAME_OFFSET) ||
          !(Math.abs(mp[5] - my) <= SAME_OFFSET))) ||
      (mask !== null && maskChangedSince(mask, k.madeAt));
    // One not drawn on the frame before was hidden, or off the list, where a walk cleared its flags
    // and its children's without it hearing of a change.
    // A slice moves what it draws as its owner's other children change, which its flags miss.
    const changed =
      k.seenAt !== frames - 1 ||
      k.sliceKey !== sliceKey ||
      k.plan !== plan ||
      k.generation !== generation ||
      (o.dirty & ~TRANSFORM) !== 0 ||
      (o.dirty & TRANSFORM && (o.scroll !== null || k.scrolled)) ||
      (o instanceof Container && o.descendantsDirty) ||
      l[0] !== a ||
      l[1] !== b ||
      l[2] !== c ||
      l[3] !== d ||
      masked;
    k.seenAt = frames;
    k.sliceKey = sliceKey;
    k.scrolled = o.scroll !== null;
    let same = false;
    if (!changed && k.measured) {
      // Its area as measured, moved as it moved, measured into a rectangle again.
      const moved = this.movedArea;
      moved[0] = k.area[0] + x - k.x;
      moved[1] = k.area[1] + y - k.y;
      moved[2] = k.area[2] + x - k.x;
      moved[3] = k.area[3] + y - k.y;
      const rect = this.keptRect;
      filteredRect(moved, 0, k.pad, target, rect, 0, whole, null, k.solid);
      same =
        rect[2] === k.rect[2] &&
        rect[3] === k.rect[3] &&
        Math.abs(rect[0] - x - (k.rect[0] - k.x)) <= 1 &&
        Math.abs(rect[1] - y - (k.rect[1] - k.y)) <= 1;
    }

    k.reused = !changed && same && k.kept && k.handle !== null && this.keeps.alive(k.handle);
    if (k.reused) {
      k.changing = 0;
      return k;
    }

    // Unchanged but not kept, as after it was filtered without keeping: kept now.
    k.changing = changed || !same ? k.changing + 1 : 0;
    k.keeping = k.changing <= 1;
    k.kept = false;
    k.plan = plan;
    k.generation = generation;
    l[0] = a;
    l[1] = b;
    l[2] = c;
    l[3] = d;
    k.x = x;
    k.y = y;
    k.mask = mask;
    k.byAlpha = byAlpha;
    if (maskPlace) {
      mp[0] = maskPlace.a;
      mp[1] = maskPlace.b;
      mp[2] = maskPlace.c;
      mp[3] = maskPlace.d;
      mp[4] = mx;
      mp[5] = my;
    }

    k.madeAt = pickWork.changes;
    // Let go of at the end of the first frame it is not drawn: one whose object was not drawn on
    // the frame before is drawn anew (`changed`), and a timeline makes filtered objects anew as it
    // plays, whose outputs, kept for a second, held hundreds of MB.
    if (k.keeping && (!k.handle || !this.keeps.alive(k.handle))) {
      k.handle = this.keeps.add(0);
    }

    if (k.keeping) {
      this.keeps.use((k.handle as KeepHandle).id);
    }

    return k;
  }

  /** `output`'s object's filters drawn this frame as layer `layer`, for noteKept to measure. */
  ranLayer(output: KeptOutput, layer: number): void {
    this.ran.push(output, layer);
  }

  /** What the filtered layers drawn this frame measured, for their outputs kept to be drawn again. */
  noteKept(scene: SceneList): void {
    const ran = this.ran;
    for (let i = 0; i < ran.length; i += 2) {
      const k = ran[i] as KeptOutput;
      const layer = ran[i + 1] as number;
      for (let j = 0; j < 4; j++) {
        k.area[j] = scene.areas[layer * 4 + j];
        k.rect[j] = scene.layers[layer * 4 + j];
      }

      // Kept where its output was: a layer of no size draws nothing, and keeps nothing, nor does one
      // in a layer of no size, which the planner leaves out with all in it.
      k.measured = k.rect[2] > 0 && k.rect[3] > 0;
      k.kept = k.keeping && k.measured && drawnWithin(scene, layer);
    }

    ran.length = 0;
  }

  /**
   * `o`'s filters worked out for the units they are drawn at and the room a
   * texture has, again only as one of those or their values change: null
   * where it has none drawn. a, b, c and d are its transform to the target
   * in stage pixels, and `resolution` the pixels its layers are cut to a
   * stage pixel, which where its edges land goes by (bitmapEdges).
   */
  filterPlan(
    o: DisplayObject,
    filterUnits: number | null,
    scale: number,
    drawing: boolean,
    a = 1,
    b = 0,
    c = 0,
    d = 1,
    resolution = 1,
  ): FilterPlan | null {
    const records = o.filters;
    const units = unitsOf(filterUnits, scale);
    const edges = needsBitmapEdges(records) ? bitmapEdges(o, a, b, c, d, resolution) : NO_EDGES;
    const kept = this.filterPlans.get(o);
    // A draw for BitmapData plans at its own units, leaving the stage's plans be: the stage's
    // only where it is of these filters at these units and boxes them as a draw does, as a draw
    // of what the stage shows as it is finds it. Filters set since the stage's last frame are not
    // the ones it planned.
    if (drawing) {
      return kept &&
        kept.units === units &&
        sameEdges(kept.edges, edges) &&
        !kept.plan?.differsInDraws &&
        (kept.records === records || sameFilterRecords(records, kept.records))
        ? kept.plan
        : planFilters(records, units, Number.POSITIVE_INFINITY, kept?.plan ?? null, {
            drawing: true,
            edges,
          });
    }

    if (kept && kept.units === units && sameEdges(kept.edges, edges)) {
      if (kept.records === records) {
        return kept.plan;
      }

      // Set again with the same values, as a tween writes them on each frame.
      if (sameFilterRecords(records, kept.records)) {
        kept.records = records;
        return kept.plan;
      }
    }

    const plan = planFilters(records, units, Number.POSITIVE_INFINITY, kept?.plan ?? null, {
      edges,
    });
    this.filterPlans.set(o, {
      records,
      edges,
      units,
      plan,
      cap: Number.POSITIVE_INFINITY,
      capped: null,
    });
    return plan;
  }

  /**
   * The CPU holds all the filtered layers at once. Keep the resolve but
   * omit a shadow's invisible margins. An offset beyond even a full
   * texture already needs cutting, so allow at most another stage each
   * side. Choose before testing reuse, as a blend above can change.
   */
  forCpuStage(
    o: DisplayObject,
    plan: FilterPlan,
    target: MeasureTarget,
    limit: number,
  ): FilterPlan {
    if (plan.padding > 0 && unseenShadow(o, plan)) {
      return this.cappedPlan(o, plan, 0);
    }

    if (plan.padding > limit) {
      const side = Math.max(target.width, target.height) / (target.filterPixel ?? 1);
      return this.cappedPlan(o, plan, paddingCap(plan.wanted, side));
    }

    return plan;
  }

  /**
   * `plan`, `o`'s, with its padding cut where it would not fit a texture
   * round what `o` drew, the scene's entries from `from` on: its area cut
   * to the target, as PixiJS's filter system measures it (measure.ts in
   * @swf2es/render). Only a padding past what fits round the whole target asks
   * for the area. `textureLimit` is the view's, the largest texture side the context makes.
   * The padding is in the pixels the filters run at, each several of the
   * target's in a draw into a bitmap (MeasureTarget.filterPixel), where the
   * layer's texture takes that many texels for each.
   */
  fitFilters(
    o: DisplayObject,
    plan: FilterPlan,
    from: number,
    scene: SceneList,
    rows: Rows,
    target: MeasureTarget,
    resolution: number,
    scale: number,
    filterUnits: number | null,
    drawing: boolean,
    textureLimit: number,
  ): FilterPlan {
    const res = resolution * (target.filterPixel ?? 1);
    const width = target.width / res;
    const height = target.height / res;
    if (plan.padding <= filterRoom(textureLimit, res, width, height)) {
      return plan;
    }

    const area = this.drawn;
    drawnArea(scene, rows, this.geometries, from, target.scale, area);
    const room = filterRoom(
      textureLimit,
      res,
      Math.min(area[2] / res, width) - Math.max(area[0] / res, 0),
      Math.min(area[3] / res, height) - Math.max(area[1] / res, 0),
    );
    const cap = paddingCap(plan.wanted, room);
    if (cap === Number.POSITIVE_INFINITY) {
      return plan;
    }

    // A draw for BitmapData's own plan, at its own units, which the stage's kept plan is not at.
    if (drawing) {
      const planFor = { drawing: true, edges: plan.edges };
      return planFilters(o.filters, unitsOf(filterUnits, scale), cap, plan, planFor) ?? plan;
    }

    return this.cappedPlan(o, plan, cap);
  }

  private cappedPlan(o: DisplayObject, plan: FilterPlan, cap: number): FilterPlan {
    const kept = this.filterPlans.get(o);
    if (!kept) {
      return plan;
    }

    if (kept.cap !== cap || !kept.capped) {
      kept.cap = cap;
      kept.capped =
        planFilters(kept.records, kept.units, cap, kept.capped ?? plan, {
          edges: kept.edges,
        }) ?? plan;
    }

    return kept.capped;
  }

  /** `plan`'s passes added to the frame's filters as a chain, their gradients' textures uploaded: its number. */
  chainOf(plan: FilterPlan, filters: Filters): number {
    for (const pass of plan.passes) {
      let texture = -1;
      if (pass.colors) {
        if (!pass.texture || !this.textures.alive(pass.texture)) {
          // A copy, in bytes Textures lends, as the backend lets the pixels it uploads go.
          const bytes = this.textures.bytes(pass.colors.length);
          bytes.set(pass.colors);
          pass.texture = this.textures.add(256, 1, bytes, GRADIENT_IDLE_FRAMES);
          if (this.textures.shared) {
            const colors = pass.colors;
            this.textures.provide(pass.texture.id, () => colors);
          }
        }

        texture = pass.texture.id;
        this.textures.use(texture);
      } else if (pass.map) {
        // Its map as it is now, a texture of its pixels kept as a bitmap's is.
        if (pass.map.disposed) {
          continue;
        }

        // A map set anew is a copy anew, as a tween writing the filters takes one each frame:
        // its texture goes soon once the next one takes its place.
        texture = this.paints.storeTexture(pass.map, GRADIENT_IDLE_FRAMES).id;
        this.textures.use(texture);
      }

      for (const { image, at } of pass.images) {
        pass.values[at] = this.imageTexture(image).id;
      }

      filters.add(pass.kind, pass.values, texture, pass.kernel, pass.ints);
    }

    return filters.close();
  }

  /**
   * A kernel used outside the filters added to the frame's filters as a
   * chain of its own (@swf2es/render's BLEND, which a layer's KERNEL mode
   * names, or FILL_SHADER, which a SHADED draw does), once a frame: its
   * number. A blend shader's first input is what is below and its second
   * the layer, as adl binds them; `whole` blends over the layer's whole
   * rectangle, as adl blends a filtered object's bitmap, rather than where
   * it covers anything. A shader fill's inputs are all images.
   */
  kernelChain(use: ShaderUse, filters: Filters, kind: number, whole = false): number {
    let made = this.kernels.get(use);
    if (!made) {
      const glsl = kernelGlslOf(use.kernel);
      // Past the GLSL caps there is no kernel: no textures nor parameters, and nothing drawn.
      const { floats, ints } = glsl
        ? kernelParameters(glsl, use.values)
        : { floats: new Float32Array(0), ints: new Int32Array(0) };
      const textures = glsl?.textures ?? [];
      const bound = kind === BLEND ? use.kernel.inputs.slice(0, 2).map((i) => i.index) : [];
      // As a ShaderFilter's values (@swf2es/render's SHADER), whether it blends whole first.
      const values = [0, 0, 0, 0, 0, 0, 0, textures.length];
      const images: { image: ShaderImage; at: number }[] = [];
      for (const t of textures) {
        const image = bound.includes(t) ? undefined : use.images.get(t);
        if (image) {
          images.push({ image, at: values.length + 1 });
        }

        values.push(t, image ? 0 : t === bound[0] ? -1 : -2, image?.floats ? 1 : 0);
      }

      values.push(floats.length, ...floats);
      made = {
        values: Float32Array.from(values),
        ints,
        kernel: glsl?.source ?? null,
        images,
        filters: null,
        generation: -1,
        whole: false,
        chain: -1,
      };
      this.kernels.set(use, made);
    }

    // Once a frame: a fill drawn in many parts, or by many instances, names one chain.
    if (
      made.filters === filters &&
      made.generation === filters.generation &&
      made.whole === whole
    ) {
      return made.chain;
    }

    for (const { image, at } of made.images) {
      made.values[at] = this.imageTexture(image).id;
    }

    made.values[0] = whole ? 1 : 0;
    filters.add(kind, made.values, -1, made.kernel, made.ints);
    made.filters = filters;
    made.generation = filters.generation;
    made.whole = whole;
    made.chain = filters.close();
    return made.chain;
  }

  /** An image a kernel samples as a texture, made once, again only after a lost context took it. */
  private imageTexture(image: ShaderImage): TextureHandle {
    let handle = this.images.get(image);
    if (!handle || !this.textures.alive(handle)) {
      handle = this.textures.add(
        image.width,
        image.height,
        imageTexels(image, this.textures),
        GRADIENT_IDLE_FRAMES,
      );
      this.images.set(image, handle);
    }

    this.textures.use(handle.id);
    return handle;
  }
}

/**
 * An image's texels: a BitmapData's premultiplied RGBA bytes, or floats
 * as they are, four a texel, the channels they lack 0, as the CPU samples
 * them.
 */
function imageTexels(image: ShaderImage, textures: Textures): Uint8Array | Float32Array {
  if (image.pixels) {
    // In bytes Textures lends: an input that changes every frame is a new image each frame.
    const bytes = textures.bytes(image.pixels.length * 4);
    rgbaInto(image.pixels, bytes);
    return bytes;
  }

  const floats = image.floats as Float32Array;
  const c = image.channels;
  const n = image.width * image.height;
  if (c === 4) {
    return floats.subarray(0, n * 4);
  }

  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < c; k++) {
      out[i * 4 + k] = floats[i * c + k];
    }
  }

  return out;
}

/** Whether every layer `layer` is in has a size, as the planner draws only such. */
function drawnWithin(scene: SceneList, layer: number): boolean {
  const r = scene.layers;
  for (let p = scene.parents[layer]; p >= 0; p = scene.parents[p]) {
    if (r[p * 4 + 2] <= 0 || r[p * 4 + 3] <= 0) {
      return false;
    }
  }

  return true;
}

/**
 * The units filters are worked out at: `filterUnits` where a pass has its
 * own, else the scale; a stage scaled to nothing filters at a unit a pixel
 * rather than not at all.
 */
function unitsOf(filterUnits: number | null, scale: number): number {
  return filterUnits ?? (Number.isFinite(scale) && scale > 0 ? scale : 1);
}

/** Another filter or a blend layer above could make clear padding visible. */
function unseenShadow(o: DisplayObject, plan: FilterPlan): boolean {
  const shadow = o.filters[0];
  if (
    plan.solid ||
    o.filters.length !== 1 ||
    shadow.kind !== "dropShadow" ||
    shadow.alpha !== 0 ||
    shadow.inner ||
    shadow.knockout ||
    shadow.hideObject ||
    o.blendMode === "alpha" ||
    o.blendMode === "shader"
  ) {
    return false;
  }

  for (let parent = o.parent; parent; parent = parent.parent) {
    if (parent.filters.length || parent.blendMode !== "normal") {
      return false;
    }
  }

  return true;
}

/**
 * Whether mask `mask` or anything in it changed after `stamp`, a pickWork.changes, but by a move of
 * its own: where it stands on the stage is compared apart, against the object, so that a mask moved
 * with what it masks keeps its output. A move in it changes what it clips.
 */
function maskChangedSince(mask: DisplayObject, stamp: number): boolean {
  if (mask.changedInPlaceAt > stamp) {
    return true;
  }

  if (mask instanceof Container) {
    const children = mask.children;
    for (let i = 0; i < children.length; i++) {
      if (changedSince(children[i], stamp)) {
        return true;
      }
    }
  }

  return false;
}

/** Whether `o` or anything in it changed after `stamp`, a pickWork.changes (DisplayObject.changedAt). */
function changedSince(o: DisplayObject, stamp: number): boolean {
  if (o.changedAt > stamp) {
    return true;
  }

  if (o instanceof Container) {
    const children = o.children;
    for (let i = 0; i < children.length; i++) {
      if (changedSince(children[i], stamp)) {
        return true;
      }
    }
  }

  return false;
}
