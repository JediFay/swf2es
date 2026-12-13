// A display object's filters as the renderer's passes (@swf2es/render's
// filters.ts), worked out to match adl: each one's values in the target's
// units, how far it pads past the object, cut where the padding would not
// fit a texture, and how far in the object's pixels start for those that
// read them. The rules they share with BitmapData.applyFilter are in
// display/filters.ts and bitmap/filters.ts.
import {
  BEVEL,
  BLUR,
  COLOR_MATRIX,
  CONVOLUTION,
  DISPLACEMENT,
  GLOW,
  GRADIENT,
  SHADER,
  type TextureHandle,
} from "@swf2es/render";
import { type BitmapStore, rgbaOf } from "../bitmap/bitmap.js";
import {
  channelWeights,
  displacementAlpha,
  displacementGrowth,
  filterGrowth,
  gradientTable,
  integerKernel,
  isInner,
  paddedDistance,
} from "../bitmap/filters.js";
import type { ShaderImage } from "../bitmap/pixel-bender.js";
import { type BitmapEdges, NO_EDGES } from "../display/bounds.js";
import { emptyKernel, type Filter as FilterRecord, filterOffset } from "../display/filters.js";
import { kernelGlslOf, kernelParameters } from "./pixel-bender-glsl.js";

/**
 * A filter as the renderer runs it: its kind and values, a gradient's
 * colours with their texture, a displacement's map, whose texture the
 * view keeps as it keeps a bitmap's, and a ShaderFilter's kernel, as GLSL,
 * with the images it samples but the object, each with where in `values`
 * its texture goes.
 */
export interface Pass {
  kind: number;
  values: Float32Array;
  colors: Uint8Array | null;
  texture: TextureHandle | null;
  map: BitmapStore | null;
  kernel: string | null;
  images: { image: ShaderImage; at: number }[];
  /** A ShaderFilter's parameters' ints. */
  ints: Int32Array;
}

const NO_INTS = new Int32Array(0);

/**
 * A display object's filters worked out: their passes, how far they pad
 * the object altogether, and each one's padding as its reach asks, before
 * a cap (paddingCap) cuts it.
 */
export interface FilterPlan {
  passes: Pass[];
  padding: number;
  wanted: number[];
  /** Whether a ShaderFilter is among them, whose bitmap covers whole pixels (SceneList.wholes). */
  whole: boolean;
  /**
   * Whether their padding is that of the bitmap Flash draws them into on
   * every side, so that their layer's clear pixels are that bitmap's
   * (SceneList.solids).
   */
  solid: boolean;
  /**
   * Whether they were planned for a draw into a bitmap, and whether a plan
   * for the stage would differ from one for a draw: the filters' rects
   * grow the object otherwise on the stage (filterGrowth's `onScreen`),
   * which moves the box of a filter after one that grows it.
   */
  drawing: boolean;
  differsInDraws: boolean;
  /** How far adl's bitmap reaches past the layer's rectangles, which they were planned for (PlanFor). */
  edges: BitmapEdges;
}

/**
 * What a plan is for: a draw into a bitmap rather than the stage, and how
 * far adl's bitmap of the object reaches past the layer's rectangle right
 * and down (bitmapEdges), as a Shape's does, which a filter that reads its
 * box (Planned.box) fills or reads.
 */
export interface PlanFor {
  drawing?: boolean;
  edges?: BitmapEdges;
}

/**
 * Whether `records` draw otherwise for adl's bitmap reaching past the
 * layer's rectangle (bitmapEdges): a convolution and a ShaderFilter read
 * it, and a colour matrix fills it where its alpha offset turns a clear
 * pixel opaque; one that leaves clear pixels clear, a tint or greyscale,
 * leaves it as clear as the rest of the layer.
 */
export function needsBitmapEdges(records: readonly FilterRecord[]): boolean {
  for (const f of records) {
    switch (f.kind) {
      case "convolution":
      case "shader":
        return true;
      case "colorMatrix":
        if (f.matrix[19] > 0) {
          return true;
        }

        break;
    }
  }

  return false;
}

/**
 * A filter on its way to a pass: its kind, the padding its reach asks
 * for, then what it is cut to, and whether it reads the object's own
 * pixels, which then start `inset` in from its input's corner.
 */
interface Planned {
  record: FilterRecord;
  kind: number;
  wanted: number;
  padding: number;
  inset: number;
  /**
   * How far in from the layer's left, top, right and bottom edges the
   * filter's input lies: the object's bitmap (a pixel past it right or
   * down where a Shape reaches there) grown by the filters before it, each by its rect, a
   * shadow toward its side, as adl grows it on the stage or in a draw
   * (growthOf).
   */
  box: number[];
}

/**
 * The passes of `records` at `units` of the target to a stage pixel, none
 * padding past `cap`, for what `planFor` says: null where none is drawn,
 * as a displacement map is not yet. A gradient's texture is kept from
 * `previous` where its colours are the same, as a tween of a gradient
 * filter's blur writes them again.
 */
export function planFilters(
  records: readonly FilterRecord[],
  units: number,
  cap = Number.POSITIVE_INFINITY,
  previous: FilterPlan | null = null,
  planFor: PlanFor = {},
): FilterPlan | null {
  const drawing = planFor.drawing ?? false;
  // adl's bitmap of a Shape reaches a pixel past the object right and down, and a container's
  // past it where a Shape in it reaches its edge: past the layer's rectangle, which it pads for.
  const edges = planFor.edges ?? NO_EDGES;
  const pixel = Math.ceil(units) || 0;
  const extra = edgesPadding(edges, units);
  const planned: Planned[] = [];
  for (const record of records) {
    const kind = drawnKind(record);
    if (kind > 0) {
      const wanted = paddingOf(kind, record, units, extra);
      planned.push({ record, kind, wanted, padding: Math.min(wanted, cap), inset: 0, box: [] });
    }
  }

  if (planned.length === 0) {
    return null;
  }

  let inset = 0;
  for (let i = planned.length - 1; i >= 0; i--) {
    inset += planned[i].padding;
    planned[i].inset = inset;
  }

  const whole = planned.some((p) => p.kind === SHADER);
  const solid = planned.every((p) => p.padding === p.wanted && evenGrowth(p.kind, p.record));
  // Past the rectangle the layer is cut to (filteredRect).
  // The solid and whole rectangles of whole stage pixels; the other one's to the target's pixel,
  // which the box reaches past by a part of a stage pixel where the target has several to one.
  const right = whole
    ? edges.whole[0] * pixel
    : solid
      ? edges.solid[0] * pixel
      : edges.edge[0] * units;
  const bottom = whole
    ? edges.whole[1] * pixel
    : solid
      ? edges.solid[1] * pixel
      : edges.edge[1] * units;
  const grown = [0, 0, right, bottom];
  const other = [0, 0, right, bottom];
  let differsInDraws = false;
  for (const p of planned) {
    p.box = grown.map((g) => inset - g);
    differsInDraws ||= readsBox(p.kind) && grown.some((g, side) => g !== other[side]);
    const growth = growthOf(p, units, drawing);
    const otherGrowth = growthOf(p, units, !drawing);
    for (let side = 0; side < 4; side++) {
      grown[side] += growth[side];
      other[side] += otherGrowth[side];
    }
  }

  const passes = planned.map((p) => passOf(p, units, inset, right, bottom));
  for (const pass of passes) {
    pass.texture = pass.colors ? sameColors(pass.colors, previous) : null;
  }

  return {
    passes,
    padding: inset,
    wanted: planned.map((p) => p.wanted),
    whole,
    solid,
    drawing,
    differsInDraws,
    edges,
  };
}

/** Whether a filter of `kind` reads its box (Planned.box): where its input lies in the layer. */
function readsBox(kind: number): boolean {
  return kind !== BLUR && kind !== GLOW && kind !== BEVEL;
}

/** The padding bitmapEdges' `edges` take at `units`: the furthest adl's bitmap reaches past a rectangle of the layer's, whole. */
function edgesPadding(edges: BitmapEdges, units: number): number {
  const past = Math.max(...edges.solid, ...edges.edge, ...edges.whole);
  return Math.ceil(past - 1e-9) * (Math.ceil(units) || 0);
}

/**
 * How far `records` pad past their object altogether at `units` of the
 * target to a stage pixel, as planFilters pads them, uncut, for an object
 * whose bitmap reaches `past` stage pixels past its layer's rectangle
 * (bitmapEdges): for what needs their reach without their passes, as
 * BitmapData.draw's area does.
 */
export function filtersPadding(records: readonly FilterRecord[], units: number, past = 0): number {
  const extra = past * (Math.ceil(units) || 0);
  let padding = 0;
  for (const record of records) {
    const kind = drawnKind(record);
    if (kind > 0) {
      padding += paddingOf(kind, record, units, extra);
    }
  }

  return padding;
}

/**
 * The kind of pass `record` is drawn by, 0 for none: a displacement whose
 * map is gone leaves the object be, as does a ShaderFilter never set.
 */
function drawnKind(record: FilterRecord): number {
  const kind = kindOf(record);
  return (kind === DISPLACEMENT && !mapOf(record)) || (kind === SHADER && !record.shaderUse)
    ? 0
    : kind;
}

/** The texture of a gradient of `previous`'s with the same colours, if any. */
function sameColors(colors: Uint8Array, previous: FilterPlan | null): TextureHandle | null {
  for (const pass of previous?.passes ?? []) {
    const known = pass.colors;
    if (
      known &&
      pass.texture &&
      known.length === colors.length &&
      known.every((c, i) => c === colors[i])
    ) {
      return pass.texture;
    }
  }

  return null;
}

function kindOf(f: FilterRecord): number {
  switch (f.kind) {
    case "blur":
      return BLUR;
    case "glow":
    case "dropShadow":
      return GLOW;
    case "bevel":
      return BEVEL;
    case "gradientGlow":
    case "gradientBevel":
      return GRADIENT;
    case "colorMatrix":
      return COLOR_MATRIX;
    case "convolution":
      return CONVOLUTION;
    case "displacementMap":
      return DISPLACEMENT;
    case "shader":
      return SHADER;
    default:
      return 0;
  }
}

/**
 * A displacement's map, the copy the object took when its filters were
 * set, or the live one where none was taken; null where it is gone.
 */
function mapOf(f: FilterRecord): BitmapStore | null {
  const map = (f.mapSnapshot ?? f.mapBitmap) as { $store?: BitmapStore } | null;
  const store = map?.$store ?? null;
  return store && !store.disposed && store.width > 0 && store.height > 0 ? store : null;
}

/** Whether `records` holds a filter the renderer does not draw yet. */
export function undrawnFilter(records: readonly FilterRecord[]): boolean {
  for (const f of records) {
    if (kindOf(f) === 0) {
      return true;
    }
  }

  return false;
}

/**
 * Whether a filter drawn outside the object is a blur Flash draws into a
 * bitmap of its reach on the stage (filterGrowth's `onScreen`), not an
 * inner one, which reads past the object and draws within it. Only blurs
 * of a pass or more cast nowhere, as measured in adl: one of no passes
 * leaves the object as it is, and a shadow, bevel or gradient cast between
 * pixels reaches a pixel further than its whole pixels say.
 */
function onScreenReach(kind: number, f: FilterRecord): boolean {
  if (!(f.quality >= 1)) {
    return false;
  }

  if ((kind === BEVEL || kind === GRADIENT || f.kind === "dropShadow") && (f.distance || 0) !== 0) {
    return false;
  }

  switch (kind) {
    case BLUR:
      return true;
    case GLOW:
      return !isInner(f);
    case BEVEL:
    case GRADIENT:
      return f.type === "outer";
    default:
      return false;
  }
}

/**
 * Whether a filter grows the object alike on every side, as its padding
 * does: a colour matrix, by nothing, and a blur whose bitmap on the stage
 * reaches as far each way (onScreenReach), not a blur longer one way or a
 * shadow cast to one side.
 */
function evenGrowth(kind: number, f: FilterRecord): boolean {
  if (kind === COLOR_MATRIX) {
    return true;
  }

  if (!onScreenReach(kind, f)) {
    return false;
  }

  const [left, top, right, bottom] = filterGrowth(f, true);
  return left === top && left === right && left === bottom;
}

/**
 * How far a filter pads past the object, in the target's units: its reach
 * in stage pixels, at `units` a stage pixel and in whole units. A blur
 * drawn outside the object reaches as far as the bitmap Flash draws it
 * into on the stage (onScreenReach), which is a pixel past what a glow
 * draws, its blur's passes and the whole pixels it is cast; an inner one
 * its blur's passes and the distance it is cast; a convolution its taps'
 * and the pixel right and down adl's bitmap of the object has; a colour
 * matrix none, but the pixel past the object a Shape's bitmap has
 * (`extra`), which it maps. A reach that is no number pads nothing.
 */
function paddingOf(kind: number, f: FilterRecord, units: number, extra: number): number {
  const blur = (f.quality * Math.max(f.blurX, f.blurY)) / 2;
  let reach: number;
  switch (kind) {
    case BLUR:
    case GLOW:
    case BEVEL:
    case GRADIENT:
      if (onScreenReach(kind, f)) {
        reach = Math.max(...filterGrowth(f, true));
      } else if (kind === GRADIENT) {
        reach = Math.max(...filterGrowth(f)) + 1;
      } else {
        reach =
          blur +
          Math.abs(paddedDistance(kind === BEVEL || f.kind === "dropShadow" ? f.distance || 0 : 0));
      }

      break;
    case CONVOLUTION:
      return Math.max(f.matrixX >> 1, f.matrixY >> 1) + 1;
    case DISPLACEMENT:
      // Its colour mode's fill round the object, and the pixel right and down adl's bitmap has.
      return Math.max(...displacementGrowth(f)) + 1;
    case SHADER:
      reach = Math.max(...f.extensions);
      break;
    case COLOR_MATRIX:
      return extra;
    default:
      return 0;
  }

  const padding = Math.ceil(reach * units);
  return Number.isNaN(padding) ? 0 : padding;
}

/**
 * How far a filter grows its input each way, left, top, right and bottom,
 * in the target's units and within its padding: a blur's, glow's, bevel's
 * and gradient filter's by its rect, as applyFilter's in a draw and as its
 * bitmap on the stage (filterGrowth's `onScreen`), a convolution's by its
 * taps' reach, a ShaderFilter's by its extensions, each its side, an inner
 * one's and a colour matrix by nothing, the rest by their padding.
 */
function growthOf(p: Planned, units: number, drawing: boolean): number[] {
  switch (p.kind) {
    case COLOR_MATRIX:
      return [0, 0, 0, 0];
    case BLUR:
    case GLOW:
    case BEVEL:
    case GRADIENT:
      // An inner filter draws within what it filters.
      if (isInner(p.record)) {
        return [0, 0, 0, 0];
      }

      return filterGrowth(p.record, !drawing).map((g) => {
        const grows = Math.ceil(g * units);
        return Number.isNaN(grows) ? 0 : Math.max(0, Math.min(p.padding, grows));
      });
    case CONVOLUTION: {
      const reach = [p.record.matrixX >> 1, p.record.matrixY >> 1];
      return [0, 1, 0, 1].map((axis) => Math.min(p.padding, Math.ceil(reach[axis] * units) || 0));
    }

    case SHADER:
      return p.record.extensions.map((e) =>
        Math.max(0, Math.min(p.padding, Math.ceil(e * units) || 0)),
      );
    default:
      return [p.padding, p.padding, p.padding, p.padding];
  }
}

/**
 * A filter's values, in the order its kind lists them (@swf2es/render's
 * filters.ts). A gradient filter, a displacement and a ShaderFilter take
 * their box without the pixel past the object a Shape's bitmap has
 * (`extraRight`, `extraBottom`), as their passes add one of their own.
 */
function passOf(
  p: Planned,
  units: number,
  padding: number,
  extraRight: number,
  extraBottom: number,
): Pass {
  const f = p.record;
  const [left, top, right, bottom] = p.box;
  const plainBox = [left, top, right + extraRight, bottom + extraBottom];
  const pass: Pass = {
    kind: p.kind,
    values: new Float32Array(0),
    colors: null,
    texture: null,
    map: null,
    kernel: null,
    images: [],
    ints: NO_INTS,
  };
  const blur = [f.blurX || 0, f.blurY || 0, f.quality, units];
  switch (p.kind) {
    case BLUR:
      pass.values = Float32Array.from(blur);
      break;
    case GLOW: {
      const shadow = f.kind === "dropShadow";
      const [ox, oy] = offsetOf(f, shadow ? f.distance || 0 : 0, units);
      pass.values = Float32Array.from([
        ...blur,
        ...rgb(f.color),
        f.alpha,
        f.strength,
        ox,
        oy,
        f.inner ? 1 : 0,
        f.knockout ? 1 : 0,
        shadow && f.hideObject ? 1 : 0,
      ]);
      break;
    }

    case BEVEL: {
      const [ox, oy] = offsetOf(f, f.distance || 0, units);
      pass.values = Float32Array.from([
        ...blur,
        ...rgb(f.highlightColor),
        ...rgb(f.shadowColor),
        f.highlightAlpha,
        f.shadowAlpha,
        f.strength,
        ox,
        oy,
        typeOf(f),
        f.knockout ? 1 : 0,
      ]);
      break;
    }

    case GRADIENT: {
      const [ox, oy] = offsetOf(f, f.distance || 0, units);
      pass.values = Float32Array.from([
        ...blur,
        f.strength,
        ox,
        oy,
        typeOf(f),
        f.knockout ? 1 : 0,
        f.kind === "gradientBevel" ? 1 : 0,
        ...plainBox,
        ...filterGrowth(f),
      ]);
      pass.colors = rgbaOf(gradientTable(f));
      break;
    }

    case COLOR_MATRIX: {
      // Column-major for GLSL: column j is input channel j's part of each output.
      const values = new Float32Array(24);
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
          values[col * 4 + row] = f.matrix[row * 5 + col] || 0;
        }

        values[16 + row] = (f.matrix[row * 5 + 4] || 0) / 255;
      }

      values.set(p.box, 20);
      pass.values = values;
      break;
    }

    case CONVOLUTION: {
      const k = f.matrixX * f.matrixY > 0 ? f : emptyKernel(f);
      const count = k.matrixX * k.matrixY;
      const matrix = Array.from({ length: count }, (_, i) => k.matrix[i] || 0);
      const divisor = k.divisor || 1;
      const reciprocal = integerKernel(matrix, divisor);
      pass.values = Float32Array.from([
        k.matrixX,
        k.matrixY,
        (k.color >> 16) & 0xff,
        (k.color >> 8) & 0xff,
        k.color & 0xff,
        Math.floor(k.alpha * 255),
        divisor,
        reciprocal === null ? 0 : reciprocal / 65536,
        k.bias || 0,
        k.clamp ? 1 : 0,
        k.preserveAlpha ? 1 : 0,
        ...p.box,
        ...matrix,
      ]);
      break;
    }

    case DISPLACEMENT: {
      const map = mapOf(f) as BitmapStore;
      const alpha = displacementAlpha(f);
      pass.values = Float32Array.from([
        ...channelWeights(f.componentX),
        ...channelWeights(f.componentY),
        f.scaleX || 0,
        f.scaleY || 0,
        ["wrap", "clamp", "ignore", "color"].indexOf(f.mode),
        ...rgb(f.color).map((c) => c * alpha),
        alpha,
        ...displacementGrowth(f),
        ...plainBox,
        f.mapPoint[0],
        f.mapPoint[1],
        map.width,
        map.height,
      ]);
      pass.map = map;
      break;
    }

    case SHADER:
      shaderPass(pass, f, p.inset, plainBox, padding, units);
      break;
  }

  return pass;
}

/**
 * A ShaderFilter's values (@swf2es/render's filters.ts, SHADER): its first
 * input the object, and each other image the kernel samples a texture
 * chainOf fills in; its parameters' ints apart, which floats would round.
 */
function shaderPass(
  pass: Pass,
  f: FilterRecord,
  inset: number,
  box: number[],
  padding: number,
  units: number,
): void {
  const use = f.shaderUse as NonNullable<FilterRecord["shaderUse"]>;
  const glsl = kernelGlslOf(use.kernel);
  if (!glsl) {
    pass.values = Float32Array.from([units, inset, padding, ...f.extensions, 0, 0, ...box]);
    pass.ints = NO_INTS;
    pass.kernel = null;
    return;
  }

  const { floats, ints } = kernelParameters(glsl, use.values);
  const first = use.kernel.inputs[0]?.index ?? -1;
  const values = [units, inset, padding, ...f.extensions, glsl.textures.length];
  for (const t of glsl.textures) {
    const image = t === first ? undefined : use.images.get(t);
    if (image) {
      pass.images.push({ image, at: values.length + 1 });
    }

    values.push(t, -1, image?.floats ? 1 : 0);
  }

  values.push(floats.length, ...floats, ...box);
  pass.values = Float32Array.from(values);
  pass.ints = ints;
  pass.kernel = glsl.source;
}

function rgb(color: number): number[] {
  return [((color >> 16) & 0xff) / 255, ((color >> 8) & 0xff) / 255, (color & 0xff) / 255];
}

/** A bevel's or a gradient filter's type: inner 0, outer 1, full 2. */
function typeOf(f: FilterRecord): number {
  switch (f.type) {
    case "inner":
      return 0;
    case "outer":
      return 1;
    default:
      return 2;
  }
}

/** A filter's offset, `distance` stage pixels at its angle, in the target's units. */
function offsetOf(f: FilterRecord, distance: number, units: number): [number, number] {
  const offset: [number, number] = [0, 0];
  filterOffset(offset, f, distance, units);
  return offset;
}
