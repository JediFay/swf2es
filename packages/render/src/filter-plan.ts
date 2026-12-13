// A filtered layer's chain of Flash's filters as passes planned ahead of the
// GPU: for each pass, its program, the targets it reads and draws into, by
// slot, their frames, and its uniforms' values, as the backend's runner
// (webgl/filters.ts) draws them. Pure, so that a frame's chains can be
// planned all at once and their passes run in any order their slots allow.
import {
  BEVEL,
  BLUR,
  blurShrink,
  COLOR_MATRIX,
  CONVOLUTION,
  DISPLACEMENT,
  type Filters,
  GLOW,
  GRADIENT,
  SHADER,
} from "./filters.js";
import {
  filterKernel,
  type KernelImage,
  kernelImagesFit,
  PIXELS_BACK,
  PIXELS_DOWN,
} from "./kernel-shaders.js";

/** The passes' programs, each a fragment shader of filter-shaders.ts. */
export const BOX_PASS = 1;
export const SHRINK_PASS = 2;
export const READ_BACK_PASS = 3;
export const GLOW_PASS = 4;
export const BEVEL_PASS = 5;
export const GRADIENT_PASS = 6;
export const MATRIX_PASS = 7;
export const CONVOLUTION_PASS = 8;
export const DISPLACE_PASS = 9;
/** A Pixel Bender kernel's pass, its program FilterPass.kernel. */
export const KERNEL_PASS = 10;
/** The input at half its size each way, each texel the mean of the four it covers. */
export const HALVE_PASS = 11;
/** The input over a frame a whole number of times its size, each texel that of the one it lies in. */
export const BACK_PASS = 12;

/**
 * How a uniform's values are set: one to four floats, an array of vec4s, a
 * 4 by 4 matrix, an array of ivec4s, a sampler, its value the texture of
 * the frame's it reads, or a sampler of a line of floats, its values, for a
 * shader that reads them at a varying index (as a uniform array read so
 * hangs some GPUs).
 */
export const FLOATS = 1;
export const VEC4S = 2;
export const MATRIX4 = 3;
export const IVEC4S = 4;
export const SAMPLER = 5;
export const FLOAT_LINE = 6;

/** A pass's blurred input (FilterPass.blurred): none read, or the pass's input itself. */
export const NO_BLUR = -2;
export const INPUT_BLUR = -1;

/** The most floats a convolution's matrix takes in its shader: 15 by 15. */
const CONVOLUTION_FLOATS = 15 * 15;

/** One pass: a program drawn from slot `input` into slot `output`, its uniforms in its plan's. */
export interface FilterPass {
  program: number;
  input: number;
  /** The input's texels read, from its corner: its frame, or more of it for a shrink. */
  readWidth: number;
  readHeight: number;
  output: number;
  width: number;
  height: number;
  /** The slot read as the blur (NO_BLUR, INPUT_BLUR), and how much coarser it is each way. */
  blurred: number;
  across: number;
  down: number;
  /** A texture of the frame's it reads, a gradient's colours or a map, or -1. */
  texture: number;
  /** A kernel's pass's fragment shader (KERNEL_PASS), or null. */
  kernel: string | null;
  /** Its uniforms in the plan's (uniformName and the rest), from `first` to before `end`. */
  first: number;
  end: number;
}

/**
 * A chain's passes, its targets by slot, each a frame of a width and
 * height, slot 0 the layer it runs on, and the slot its output is left
 * in. Kept from chain to chain, its records reused.
 */
export class FilterPlan {
  readonly passes: FilterPass[] = [];
  count = 0;
  readonly slotWidth: number[] = [];
  readonly slotHeight: number[] = [];
  slots = 0;
  result = 0;
  /** The target's pixels a unit of its own, which the shaders read their input's size in. */
  resolution = 1;
  /** The uniforms: each one's name, how it is set, where its values start and how many. */
  readonly uniformName: string[] = [];
  readonly uniformKind: number[] = [];
  readonly uniformAt: number[] = [];
  readonly uniformCount: number[] = [];
  uniforms = 0;
  values = new Float32Array(1024);
  valueCount = 0;
  /** The ints of the IVEC4S uniforms, which floats would round: their uniformAt is in here. */
  ints = new Int32Array(64);
  intCount = 0;

  /** Empty, for a chain run at `resolution` on a layer of `width` by `height`. */
  reset(width: number, height: number, resolution: number): void {
    this.count = 0;
    this.slots = 0;
    this.uniforms = 0;
    this.valueCount = 0;
    this.intCount = 0;
    this.resolution = resolution;
    this.result = this.slot(width, height);
  }

  /** A new slot, a target of `width` by `height`. */
  slot(width: number, height: number): number {
    this.slotWidth[this.slots] = width;
    this.slotHeight[this.slots] = height;
    return this.slots++;
  }

  /** A pass begun, its uniforms the ones set after it until the next. */
  pass(
    program: number,
    input: number,
    readWidth: number,
    readHeight: number,
    output: number,
    width: number,
    height: number,
  ): FilterPass {
    let pass = this.passes[this.count];
    if (!pass) {
      pass = {
        program: 0,
        input: 0,
        readWidth: 0,
        readHeight: 0,
        output: 0,
        width: 0,
        height: 0,
        blurred: NO_BLUR,
        across: 1,
        down: 1,
        texture: -1,
        kernel: null,
        first: 0,
        end: 0,
      };
      this.passes[this.count] = pass;
    }

    this.count++;
    pass.program = program;
    pass.input = input;
    pass.readWidth = readWidth;
    pass.readHeight = readHeight;
    pass.output = output;
    pass.width = width;
    pass.height = height;
    pass.blurred = NO_BLUR;
    pass.across = 1;
    pass.down = 1;
    pass.texture = -1;
    pass.kernel = null;
    pass.first = this.uniforms;
    pass.end = this.uniforms;
    return pass;
  }

  /** A uniform of `count` floats of the pass begun last, `x` and those after. */
  uniform(name: string, count: number, x: number, y = 0, z = 0, w = 0): void {
    const four = this.four;
    four[0] = x;
    four[1] = y;
    four[2] = z;
    four[3] = w;
    this.uniformFrom(name, FLOATS, four, 0, count);
  }

  /** uniform's values, passed on without an array of their own. */
  private readonly four = new Float64Array(4);

  /** A uniform of the pass begun last, set `kind` from `count` of `source` from `at`. */
  uniformFrom(name: string, kind: number, source: ArrayLike<number>, at: number, count: number) {
    const u = this.uniforms++;
    this.uniformName[u] = name;
    this.uniformKind[u] = kind;
    this.uniformAt[u] = this.valueCount;
    this.uniformCount[u] = count;
    if (this.valueCount + count > this.values.length) {
      const grown = new Float32Array(Math.max(this.values.length * 2, this.valueCount + count));
      grown.set(this.values);
      this.values = grown;
    }

    for (let k = 0; k < count; k++) {
      this.values[this.valueCount + k] = source[at + k];
    }

    this.valueCount += count;
    this.passes[this.count - 1].end = this.uniforms;
  }
  /** An array of ivec4s of the pass begun last, `count` ints of `source` from `at`. */
  uniformInts(name: string, source: Int32Array, at: number, count: number): void {
    const u = this.uniforms++;
    this.uniformName[u] = name;
    this.uniformKind[u] = IVEC4S;
    this.uniformAt[u] = this.intCount;
    this.uniformCount[u] = count;
    if (this.intCount + count > this.ints.length) {
      const grown = new Int32Array(Math.max(this.ints.length * 2, this.intCount + count));
      grown.set(this.ints);
      this.ints = grown;
    }

    this.ints.set(source.subarray(at, at + count), this.intCount);
    this.intCount += count;
    this.passes[this.count - 1].end = this.uniforms;
  }
}

/** What a blur made of a slot: the slot it is in, and how much coarser it is each way. */
interface Blurred {
  slot: number;
  across: number;
  down: number;
}

/**
 * Where a filtered layer's object lies in it, in texels from its corner,
 * and its size: Flash's bitmap of the object, which a ShaderFilter's
 * coordinates start at, though the layer was cut to the target. Null for
 * the layer less its padding each way.
 */
export interface KernelObject {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Chain `chain` of `filters` planned into `plan` over a layer of `width` by
 * `height` texels at `resolution`, `hasTexture` telling which of the
 * frame's textures there are: a filter whose texture is not leaves its
 * input as it is, as one that changes nothing does; `links` whether a
 * kernel's pass's fragment shader links, as one that does not leaves it
 * too; `object` where the layer's object lies in it.
 *
 * A layer of `pixel` texels a side to a pixel its filters run at (a draw
 * into a bitmap at its samples, or a stage whose host averages each
 * screen pixel's samples: Target.filterPixel), a power of two and its
 * sides multiples of it, is halved to those pixels first, as the samples
 * are averaged; the chain runs over them, at `resolution` of them a unit;
 * and its output is drawn back over the layer's frame, each texel its
 * pixel's, which the averaging then gives back as it is. Flash filters a
 * bitmap's or the screen's pixels, a pixel covered in part once.
 */
export function planChain(
  plan: FilterPlan,
  filters: Filters,
  chain: number,
  width: number,
  height: number,
  resolution: number,
  hasTexture: (id: number) => boolean,
  links: (fragment: string) => boolean = () => true,
  object: KernelObject | null = null,
  pixel = 1,
): void {
  plan.reset(width, height, resolution);
  let w = width;
  let h = height;
  let within = object;

  for (let k = pixel; k > 1; k /= 2) {
    w = Math.ceil(w / 2);
    h = Math.ceil(h / 2);
    const half = plan.slot(w, h);
    plan.pass(HALVE_PASS, plan.result, w * 2, h * 2, half, w, h);
    plan.result = half;
  }

  if (pixel > 1 && object) {
    coarseObject.x = object.x / pixel;
    coarseObject.y = object.y / pixel;
    coarseObject.width = object.width / pixel;
    coarseObject.height = object.height / pixel;
    within = coarseObject;
  }

  const end = filters.chains[chain + 1];
  for (let i = filters.chains[chain]; i < end; i++) {
    plan.result =
      filters.kind[i] === SHADER
        ? shader(plan, filters, i, plan.result, w, h, hasTexture, links, within)
        : planFilter(
            plan,
            filters.kind[i],
            filters.values,
            filters.start[i],
            filters.start[i + 1],
            filters.texture[i],
            plan.result,
            w,
            h,
            hasTexture,
          );
  }

  if (pixel > 1) {
    const out = plan.slot(width, height);
    plan.pass(BACK_PASS, plan.result, w, h, out, width, height);
    plan.result = out;
  }
}

/** A layer's object in the pixels its filters run at (planChain's `pixel`). */
const coarseObject: KernelObject = { x: 0, y: 0, width: 0, height: 0 };

/** One filter, its values from `v[at]` to `v[end]`, over slot `input`: the slot it drew into, or `input`. */
function planFilter(
  plan: FilterPlan,
  kind: number,
  v: Float32Array,
  at: number,
  end: number,
  texture: number,
  input: number,
  width: number,
  height: number,
  hasTexture: (id: number) => boolean,
): number {
  switch (kind) {
    case BLUR:
      return blurFilter(plan, v, at, input, width, height);
    case GLOW:
      return glow(plan, v, at, input, width, height);
    case BEVEL:
      return bevel(plan, v, at, input, width, height);
    case GRADIENT:
      return hasTexture(texture) ? gradient(plan, v, at, texture, input, width, height) : input;
    case COLOR_MATRIX:
      return colorMatrix(plan, v, at, end, input, width, height);
    case CONVOLUTION:
      return convolution(plan, v, at, input, width, height);
    case DISPLACEMENT:
      return hasTexture(texture) ? displacement(plan, v, at, texture, input, width, height) : input;
    default:
      return input;
  }
}

/** A blur: the box's runs, done coarser and drawn back between their texels where that is close enough. */
function blurFilter(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  input: number,
  width: number,
  height: number,
): number {
  const blurX = v[at];
  const blurY = v[at + 1];
  const quality = v[at + 2];
  if (!(quality > 0 && (blurX > 1 || blurY > 1))) {
    return input;
  }

  const texels = plan.resolution * v[at + 3];
  const across = blurShrink(blurX, quality, 1, texels);
  const down = blurShrink(blurY, quality, 1, texels);
  if (across === 1 && down === 1) {
    const out = plan.slot(width, height);
    boxRuns(plan, input, width, height, out, blurX, blurY, quality, texels, texels);
    return out;
  }

  const blurred = blurredOf(
    plan,
    input,
    width,
    height,
    blurX,
    blurY,
    quality,
    texels,
    across,
    down,
  );
  const out = plan.slot(width, height);
  readBlurred(plan.pass(READ_BACK_PASS, input, width, height, out, width, height), blurred);
  return out;
}

/** A glow or a drop shadow: the input's alpha blurred, coarser where close enough, in its colour. */
function glow(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  input: number,
  width: number,
  height: number,
): number {
  const blurX = v[at];
  const blurY = v[at + 1];
  const quality = v[at + 2];
  const strength = v[at + 8];
  const texels = plan.resolution * v[at + 3];
  const across = blurShrink(blurX, quality, strength, texels);
  const down = blurShrink(blurY, quality, strength, texels);
  const blurred = blurredOf(
    plan,
    input,
    width,
    height,
    blurX,
    blurY,
    quality,
    texels,
    across,
    down,
  );
  const out = plan.slot(width, height);
  readBlurred(plan.pass(GLOW_PASS, input, width, height, out, width, height), blurred);
  plan.uniformFrom("uColor", FLOATS, v, at + 4, 3);
  plan.uniform("uAlpha", 1, v[at + 7]);
  plan.uniform("uStrength", 1, strength);
  plan.uniformFrom("uOffset", FLOATS, v, at + 9, 2);
  plan.uniform("uInner", 1, v[at + 11]);
  plan.uniform("uKnockout", 1, v[at + 12]);
  plan.uniform("uHide", 1, v[at + 13]);
  return out;
}

/** A bevel: the input's alpha blurred, read on and back by its offset. */
function bevel(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  input: number,
  width: number,
  height: number,
): number {
  const texels = plan.resolution * v[at + 3];
  const blurred = blurredOf(plan, input, width, height, v[at], v[at + 1], v[at + 2], texels, 1, 1);
  const out = plan.slot(width, height);
  readBlurred(plan.pass(BEVEL_PASS, input, width, height, out, width, height), blurred);
  plan.uniformFrom("uHighlight", FLOATS, v, at + 4, 3);
  plan.uniformFrom("uShadow", FLOATS, v, at + 7, 3);
  plan.uniform("uHighlightAlpha", 1, v[at + 10]);
  plan.uniform("uShadowAlpha", 1, v[at + 11]);
  plan.uniform("uStrength", 1, v[at + 12]);
  plan.uniformFrom("uOffset", FLOATS, v, at + 13, 2);
  plan.uniform("uType", 1, v[at + 15]);
  plan.uniform("uKnockout", 1, v[at + 16]);
  return out;
}

/** A gradient glow or bevel: the blurred alpha picking a colour of its gradient, texture `id`. */
function gradient(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  id: number,
  input: number,
  width: number,
  height: number,
): number {
  const units = v[at + 3];
  const texels = plan.resolution * units;
  const blurred = blurredOf(plan, input, width, height, v[at], v[at + 1], v[at + 2], texels, 1, 1);
  const out = plan.slot(width, height);
  const pass = plan.pass(GRADIENT_PASS, input, width, height, out, width, height);
  readBlurred(pass, blurred);
  pass.texture = id;
  plan.uniform("uStrength", 1, v[at + 4]);
  plan.uniformFrom("uOffset", FLOATS, v, at + 5, 2);
  plan.uniform("uType", 1, v[at + 7]);
  plan.uniform("uKnockout", 1, v[at + 8]);
  plan.uniform("uBevel", 1, v[at + 9]);
  plan.uniform(
    "uRegion",
    4,
    v[at + 10] - v[at + 14] * units,
    v[at + 11] - v[at + 15] * units,
    width / plan.resolution - v[at + 12] + units + v[at + 16] * units,
    height / plan.resolution - v[at + 13] + units + v[at + 17] * units,
  );
  return out;
}

/** A colour matrix over its box (filters.ts), the whole layer where its record has none. */
function colorMatrix(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  end: number,
  input: number,
  width: number,
  height: number,
): number {
  const boxed = end - at >= 24;
  const out = plan.slot(width, height);
  plan.pass(MATRIX_PASS, input, width, height, out, width, height);
  plan.uniformFrom("uMatrix", MATRIX4, v, at, 16);
  plan.uniformFrom("uOffset", FLOATS, v, at + 16, 4);
  plan.uniform(
    "uBox",
    4,
    boxed ? v[at + 20] : 0,
    boxed ? v[at + 21] : 0,
    width / plan.resolution - (boxed ? v[at + 22] : 0),
    height / plan.resolution - (boxed ? v[at + 23] : 0),
  );
  return out;
}

/** A convolution's weights, its matrix by rows padded to the shader's line. */
const weights = new Float32Array(CONVOLUTION_FLOATS);

function convolution(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  input: number,
  width: number,
  height: number,
): number {
  const columns = v[at];
  const rows = v[at + 1];
  weights.fill(0);
  weights.set(v.subarray(at + 15, at + 15 + Math.min(columns * rows, weights.length)));
  const out = plan.slot(width, height);
  plan.pass(CONVOLUTION_PASS, input, width, height, out, width, height);
  plan.uniformFrom("uWeights", FLOAT_LINE, weights, 0, weights.length);
  plan.uniform("uSize", 2, columns, rows);
  plan.uniformFrom("uEdge", FLOATS, v, at + 2, 4);
  plan.uniform("uDivisor", 1, v[at + 6]);
  plan.uniform("uReciprocal", 1, v[at + 7]);
  plan.uniform("uBias", 1, v[at + 8]);
  plan.uniform("uClamp", 1, v[at + 9]);
  plan.uniform("uPreserve", 1, v[at + 10]);
  plan.uniform(
    "uBox",
    4,
    v[at + 11],
    v[at + 12],
    width / plan.resolution - v[at + 13],
    height / plan.resolution - v[at + 14],
  );
  return out;
}

/** A displacement map: each of the object's pixels read from where its map, texture `id`, moves it. */
function displacement(
  plan: FilterPlan,
  v: Float32Array,
  at: number,
  id: number,
  input: number,
  width: number,
  height: number,
): number {
  const out = plan.slot(width, height);
  const pass = plan.pass(DISPLACE_PASS, input, width, height, out, width, height);
  pass.texture = id;
  plan.uniformFrom("uComponentX", FLOATS, v, at, 4);
  plan.uniformFrom("uComponentY", FLOATS, v, at + 4, 4);
  plan.uniformFrom("uScale", FLOATS, v, at + 8, 2);
  plan.uniform("uMode", 1, v[at + 10]);
  plan.uniformFrom("uColor", FLOATS, v, at + 11, 4);
  plan.uniformFrom("uGrow", FLOATS, v, at + 15, 2);
  plan.uniform(
    "uBox",
    4,
    v[at + 17],
    v[at + 18],
    width / plan.resolution - v[at + 19] + 1,
    height / plan.resolution - v[at + 20] + 1,
  );
  plan.uniform(
    "uMapAt",
    4,
    v[at + 17] + v[at + 21],
    v[at + 18] + v[at + 22],
    v[at + 23],
    v[at + 24],
  );
  return out;
}

/** A kernel's images, read as the plan's of a ShaderFilter are: each one's number and kind. */
const kernelImages: KernelImage[] = [];

/**
 * A ShaderFilter, filter `i` of `filters`: its kernel (kernel-shaders.ts,
 * filterKernel) over the input, the bitmap it reads lying where the
 * object's does, grown by the filters before it, and its output that
 * grown by its extensions; its images and parameters as uniforms. Run
 * once a stage pixel, as Flash runs it over its bitmap of the object:
 * where a whole number of the input's texels make a stage pixel and the
 * bitmap starts on a texel, the input is shrunk to one a pixel on the
 * bitmap's grid, the mean of its texels within the frame, run, and drawn
 * back, each texel its pixel's; else run at each texel. One of whose
 * images there is no texture, of more images than a program binds, or
 * whose shader will not link, leaves its input be.
 */
function shader(
  plan: FilterPlan,
  filters: Filters,
  i: number,
  input: number,
  width: number,
  height: number,
  hasTexture: (id: number) => boolean,
  links: (fragment: string) => boolean,
  object: KernelObject | null,
): number {
  const v = filters.values;
  const at = filters.start[i];
  const kernel = filters.kernels[i];
  const units = v[at];
  const inset = v[at + 1];
  const padding = v[at + 2];
  const count = v[at + 7];
  kernelImages.length = 0;
  for (let k = 0; k < count; k++) {
    const id = v[at + 9 + k * 3];
    if (id >= 0 && !hasTexture(id)) {
      return input;
    }

    kernelImages.push({ texture: v[at + 8 + k * 3], layer: id < 0, float: v[at + 10 + k * 3] > 0 });
  }

  const fragment = kernel ? filterKernel(kernel, kernelImages) : null;
  if (!fragment || !kernelImagesFit(kernelImages) || !links(fragment)) {
    return input;
  }

  // The bitmap this filter reads: the object's, grown by the filters before it, each side as far
  // as its box (filters.ts, SHADER) says, or all as far as its inset where its record has none.
  const res = plan.resolution;
  const texels = units * res;
  const floatsAt = at + 8 + count * 3;
  const boxAt = floatsAt + 1 + v[floatsAt];
  const boxed = filters.start[i + 1] - boxAt >= 4;
  const side = (k: number) => (padding - (boxed ? v[boxAt + k] : inset)) * res;
  const x = (object ? object.x : padding * res) - side(0);
  const y = (object ? object.y : padding * res) - side(1);
  const bitmapWidth = (object ? object.width : width - padding * res * 2) + side(0) + side(2);
  const bitmapHeight = (object ? object.height : height - padding * res * 2) + side(1) + side(3);
  const shrink =
    texels > 1 &&
    texels <= 16 &&
    Number.isInteger(texels) &&
    Number.isInteger(x) &&
    Number.isInteger(y)
      ? texels
      : 1;
  // The grid's first pixel from the frame's corner, at or before it, a line of it on the bitmap's.
  const startX = x - shrink * Math.ceil(x / shrink);
  const startY = y - shrink * Math.ceil(y / shrink);
  let from = input;
  let w = width;
  let h = height;
  if (shrink > 1) {
    w = Math.ceil((width - startX) / shrink);
    h = Math.ceil((height - startY) / shrink);
    from = plan.slot(w, h);
    plan.pass(KERNEL_PASS, input, width, height, from, w, h).kernel = PIXELS_DOWN;
    plan.uniform("uDown", 3, shrink, startX, startY);
    plan.uniform("uKernelFrame", 2, width, height);
  }

  let out = plan.slot(w, h);
  const pass = plan.pass(KERNEL_PASS, from, w, h, out, w, h);
  pass.kernel = fragment;
  plan.uniform("uKernelAt", 3, (x - startX) / shrink, (y - startY) / shrink, texels / shrink);
  plan.uniform("uKernelFrame", 2, w, h);
  plan.uniform(
    "uKernelRegion",
    4,
    -v[at + 3],
    -v[at + 4],
    bitmapWidth / texels + v[at + 5],
    bitmapHeight / texels + v[at + 6],
  );
  for (let k = 0; k < count; k++) {
    if (v[at + 9 + k * 3] >= 0) {
      plan.uniformFrom(`pbImage${v[at + 8 + k * 3]}`, SAMPLER, v, at + 9 + k * 3, 1);
    }
  }

  if (v[floatsAt] > 0) {
    plan.uniformFrom("pbFloats", VEC4S, v, floatsAt + 1, v[floatsAt]);
  }

  const intsAt = filters.intStart[i];
  const ints = filters.intStart[i + 1] - intsAt;
  if (ints > 0) {
    plan.uniformInts("pbInts", filters.ints, intsAt, ints);
  }

  if (shrink > 1) {
    const pixels = out;
    out = plan.slot(width, height);
    plan.pass(KERNEL_PASS, pixels, w, h, out, width, height).kernel = PIXELS_BACK;
    plan.uniform("uDown", 3, shrink, startX, startY);
  }

  return out;
}

/** `pass` reading `blurred` as its blur, or its input where nothing blurred it. */
function readBlurred(pass: FilterPass, blurred: Blurred | null): void {
  pass.blurred = blurred ? blurred.slot : INPUT_BLUR;
  pass.across = blurred ? blurred.across : 1;
  pass.down = blurred ? blurred.down : 1;
}

/**
 * The box's runs over `input`'s frame into a new slot, `across` times
 * narrower and `down` times lower (blurShrink); null where no run would
 * change it.
 */
function blurredOf(
  plan: FilterPlan,
  input: number,
  width: number,
  height: number,
  blurX: number,
  blurY: number,
  quality: number,
  texels: number,
  across: number,
  down: number,
): Blurred | null {
  if (!(quality > 0 && (blurX > 1 || blurY > 1))) {
    return null;
  }

  let source = input;
  let w = width;
  let h = height;
  if (across > 1 || down > 1) {
    w = Math.ceil(width / across);
    h = Math.ceil(height / down);
    source = plan.slot(w, h);
    plan.pass(SHRINK_PASS, input, w * across, h * down, source, w, h);
    plan.uniform("uFactor", 2, across, down);
  }

  const out = plan.slot(w, h);
  boxRuns(plan, source, w, h, out, blurX, blurY, quality, texels / across, texels / down);
  blurredScratch.slot = out;
  blurredScratch.across = across;
  blurredScratch.down = down;
  return blurredScratch;
}

/** What blurredOf gives, read before it is asked again. */
const blurredScratch: Blurred = { slot: 0, across: 1, down: 1 };

/**
 * The box's runs over slot `input`'s frame into slot `output`'s, through
 * slots between them, the second only where a third run needs one:
 * `texelsX` and `texelsY` to a stage pixel each way, which the blur is in,
 * each step a texel of the input.
 */
function boxRuns(
  plan: FilterPlan,
  input: number,
  width: number,
  height: number,
  output: number,
  blurX: number,
  blurY: number,
  quality: number,
  texelsX: number,
  texelsY: number,
): void {
  const step = 1 / plan.resolution;
  const across = blurX > 1;
  const down = blurY > 1;
  const runs = quality * ((across ? 1 : 0) + (down ? 1 : 0));
  if (runs === 0) {
    plan.pass(BOX_PASS, input, width, height, output, width, height);
    plan.uniform("uDirection", 2, 1, 0);
    plan.uniform("uWidth", 1, 1);
    return;
  }

  const first = runs > 1 ? plan.slot(width, height) : -1;
  const second = runs > 2 ? plan.slot(width, height) : -1;
  let from = input;
  for (let k = 0; k < runs; k++) {
    const to = k === runs - 1 ? output : k % 2 === 0 ? first : second;
    plan.pass(BOX_PASS, from, width, height, to, width, height);
    if (across && (!down || k % 2 === 0)) {
      plan.uniform("uDirection", 2, step, 0);
      plan.uniform("uWidth", 1, blurX * texelsX);
    } else {
      plan.uniform("uDirection", 2, 0, step);
      plan.uniform("uWidth", 1, blurY * texelsY);
    }

    from = to;
  }
}
