import { type GlState, linkProgram } from "@swf2es/context3d/device";
import {
  BACK_PASS,
  BEVEL_PASS,
  BOX_PASS,
  CONVOLUTION_PASS,
  DISPLACE_PASS,
  FilterPlan,
  FLOAT_LINE,
  FLOATS,
  GLOW_PASS,
  GRADIENT_PASS,
  HALVE_PASS,
  IVEC4S,
  KERNEL_PASS,
  type KernelObject,
  MATRIX_PASS,
  MATRIX4,
  NO_BLUR,
  planChain,
  READ_BACK_PASS,
  SAMPLER,
  SHRINK_PASS,
  VEC4S,
} from "../filter-plan.js";
import * as shaders from "../filter-shaders.js";
import type { Filters } from "../filters.js";
import { CLAMP, SMOOTH } from "../scene.js";
import type { KernelPrograms } from "./kernels.js";
import type { ProgramQueue } from "./precompile.js";

/**
 * A texture a pass draws into through its framebuffer, and reads: at least
 * its frame's size; or a rectangle of one, `width` by `height` from texel
 * (x, y), read as if it were a texture of its own, its edges clamped.
 */
export interface FilterTarget {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
  x?: number;
  y?: number;
}

/** Where the runner takes its targets from and gives them back, and finds textures and samplers. */
export interface FilterHost<T extends FilterTarget> {
  /**
   * A target for a frame of `width` by `height`, of the one size the host
   * gives every such frame: two targets for one frame are alike, and a
   * filter that reads two at one coordinate reads them alike.
   */
  take(width: number, height: number): T;
  give(target: T): void;
  texture(id: number): WebGLTexture | null;
  sampler(bits: number): WebGLSampler;
}

/**
 * The units a pass reads its input, the blur it combines with, and a
 * gradient from; a kernel's images take KernelPrograms' own (KERNEL_UNIT).
 */
const INPUT_UNIT = 4;
const BLURRED_UNIT = 5;
const EXTRA_UNIT = 6;
/** A pass's line of floats (FLOAT_LINE): a convolution's weights, which reads no gradient nor map. */
const LINE_UNIT = EXTRA_UNIT;

/**
 * A triangle over the output's frame, the viewport, reading its input
 * from 0 to uCoord: the input's frame over its texture's size, or more of
 * it for a shrink.
 */
const VERTEX = `#version 300 es
uniform vec2 uCoord;
out vec2 vTextureCoord;
void main(void) {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  vTextureCoord = p * uCoord;
}
`;

// High ints and samplers: the filters' sums in 255ths reach some 16.6 million, past a mediump
// int's 16 bits where a driver keeps them, and a mediump sampler may read 16-bit floats.
const HEADER =
  "#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n";

/**
 * The input and the blur read within their rectangles (FilterTarget), as a
 * texture of their own size clamped to its edges reads, linearly: a texel
 * coordinate kept half a texel in from each edge reads the edge texel, as
 * the edge's clamp does.
 */
const READS = `uniform vec4 uTextureRect;
uniform vec4 uBlurredRect;
vec4 within(sampler2D t, vec4 rect, vec2 at) {
  vec2 texel = clamp(at * rect.zw, vec2(0.5), rect.zw - 0.5);
  return texture(t, (rect.xy + texel) / vec2(textureSize(t, 0)));
}
`;

/** A filter's fragment shader reading its input and its blur within their rectangles (READS). */
function withinRects(fragment: string): string {
  const reads = fragment
    .replaceAll("texture(uTexture,", "within(uTexture, uTextureRect,")
    .replaceAll("texture(uBlurred,", "within(uBlurred, uBlurredRect,");
  // A read left as it was would read past its rectangle, into another's on a page: refused.
  if (/\b(texture\w*|texelFetch\w*)\s*\(\s*u(Texture|Blurred)\b/.test(reads)) {
    throw new Error("a filter shader reads its input other than as texture(uTexture, at)");
  }

  // After the samplers' declarations, which READS's function takes.
  const at = reads.lastIndexOf("uniform sampler2D");
  const end = reads.indexOf("\n", at) + 1;
  return reads.slice(0, end) + READS + reads.slice(end);
}

/** The input as it is, read where the vertex shader says. */
const COPY = `in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
void main(void) {
  finalColor = texture(uTexture, vTextureCoord);
}`;

/**
 * The input at half its size each way (halve, HALVE_PASS): each texel the
 * mean of the four it covers, their premultiplied bytes summed and a half
 * rounded up, floor((sum + 2) / 4), as the CPU rasterizer will halve.
 * Fetched texel by texel within the input's rectangle, a texel past its
 * edge the edge's: one linear read at the corner the four share weighs them
 * by the float the corner's coordinate comes to, which the texture's size
 * and the driver decide, and a sum that is a half then rounds either way.
 * Each texel's bytes are rounded to whole numbers before they are summed,
 * which is exact at any precision a sampler reads at, 16-bit floats too:
 * summed as floats at a sampler's own, low, four texels came out a level
 * off on an RTX 4060. The sampler's high precision is kept besides.
 */
const HALVE = `precision highp int;
out vec4 finalColor;
uniform highp sampler2D uTexture;
uniform vec4 uTextureRect;
uniform vec2 uOutputAt;
ivec4 bytes(ivec2 at) {
  return ivec4(round(texelFetch(uTexture, at, 0) * 255.0));
}
void main(void) {
  ivec2 first = ivec2(uTextureRect.xy);
  ivec2 last = first + ivec2(uTextureRect.zw) - 1;
  ivec2 at = first + 2 * ivec2(gl_FragCoord.xy - uOutputAt);
  ivec4 sum = bytes(min(at, last)) + bytes(min(at + ivec2(1, 0), last))
    + bytes(min(at + ivec2(0, 1), last)) + bytes(min(at + 1, last));
  finalColor = vec4((sum + 2) >> 2) / 255.0;
}`;

/**
 * The input over a frame a whole number of times its size (BACK_PASS): each
 * texel that of the one it lies in, read at its centre, which a linear read
 * gives as it is.
 */
const BACK = `in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uInputPixel;
void main(void) {
  vec2 texel = floor(vTextureCoord * uInputPixel.xy) + 0.5;
  finalColor = texture(uTexture, texel * uInputPixel.zw);
}`;

/**
 * Every pass a chain may run, by name, and its fragment shader, reading its
 * input within its rectangle: all linked ahead (ProgramQueue).
 */
const PASSES = {
  copy: withinRects(COPY),
  // Its fetches are within the rectangle as written.
  halve: HALVE,
  back: withinRects(BACK),
  box: withinRects(shaders.BOX),
  shrink: withinRects(shaders.SHRINK),
  readBack: withinRects(shaders.READ_BACK),
  glow: withinRects(shaders.GLOW),
  bevel: withinRects(shaders.BEVEL),
  gradient: withinRects(shaders.GRADIENT),
  colorMatrix: withinRects(shaders.MATRIX),
  convolution: withinRects(shaders.CONVOLUTION),
  displacement: withinRects(shaders.DISPLACE),
} as const;

type PassName = keyof typeof PASSES;

interface Pass {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
  /** The values of up to four floats it was last told for each uniform, by name (set). */
  told: Map<string, Float32Array>;
}

/**
 * Runs a layer's chain of Flash's filters, each a pass or a few over
 * targets the host lends: the shaders of filter-shaders.ts, reading their
 * input's size in the target's units, uInputSize, and its texels,
 * uInputPixel. Every target's rows run down, so the shaders' offsets keep
 * their sense. Each pass clears its whole output, which its
 * successor may read past the frame.
 */
export class FilterRunner<T extends FilterTarget> {
  private readonly gl: WebGL2RenderingContext;
  private readonly state: GlState;
  private readonly host: FilterHost<T>;
  private readonly passes = new Map<PassName, Pass>();
  /** The kernel image units a kernel's pass has bound so far. */
  private samplers = 0;
  /** Whether a kernel's fragment shader links (planChain's `links`), linking it now if not yet. */
  readonly links = (fragment: string) => this.kernel(fragment) !== null;
  /** The chain being run, planned (filter-plan.ts), each slot's target and the last pass using it. */
  private readonly plan = new FilterPlan();
  private readonly targets: (T | null)[] = [];
  private readonly lastUse: number[] = [];
  private readonly hasTexture = (id: number) => id >= 0 && this.host.texture(id) !== null;
  /** The target's pixels a unit of its own, for the chain running. */
  private resolution = 1;
  /** The texture of a pass's line of floats (FLOAT_LINE), its width, and the floats' bits it holds. */
  private line: WebGLTexture | null = null;
  private lineWidth = 0;
  private lineBits = new Uint32Array(0);

  constructor(
    gl: WebGL2RenderingContext,
    state: GlState,
    host: FilterHost<T>,
    private readonly kernels: KernelPrograms,
    private readonly queue: ProgramQueue,
  ) {
    this.gl = gl;
    this.state = state;
    this.host = host;
    for (const name of Object.keys(PASSES) as PassName[]) {
      queue.add(
        `filter:${name}`,
        VERTEX,
        HEADER + PASSES[name],
        [INPUT_UNIT, BLURRED_UNIT, EXTRA_UNIT],
        (program) => this.made(name, program),
        () => this.warm(name),
      );
    }
  }

  /**
   * Chain `chain` of `filters` run over `input`'s first `width` by `height`
   * texels: the target its last pass drew into, `input` itself where none
   * changed it. Every other target, `input` too where it was replaced, goes
   * back to the host. `object` is where the layer's object lies in it, and
   * `pixel` its texels a side to a pixel its filters run at (planChain).
   */
  run(
    filters: Filters,
    chain: number,
    input: T,
    width: number,
    height: number,
    resolution: number,
    object: KernelObject | null = null,
    pixel = 1,
  ): T {
    const plan = this.plan;
    planChain(
      plan,
      filters,
      chain,
      width,
      height,
      resolution,
      this.hasTexture,
      this.links,
      object,
      pixel,
    );
    return this.execute(plan, input);
  }

  /**
   * `input`'s first `width` by `height` texels at half the size each way,
   * each texel the mean of the four it covers, a half rounded up (HALVE): a
   * target the host lends, which the caller gives back. Not a filter's
   * pass, so at a texel a unit.
   */
  halve(input: T, width: number, height: number): T {
    this.resolution = 1;
    const out = this.host.take(width, height);
    this.draw(this.use("halve"), input, width * 2, height * 2, out, width, height);
    return out;
  }

  /**
   * `plan`'s passes drawn in order, its slot 0 `input`: each slot's target
   * taken as a pass first draws into it and given back after the last pass
   * that reads it, but the one the plan leaves its output in.
   */
  private execute(plan: FilterPlan, input: T): T {
    const targets = this.targets;
    const last = this.lastUse;
    targets.length = plan.slots;
    last.length = plan.slots;
    targets.fill(null);
    last.fill(-1);
    targets[0] = input;
    for (let k = 0; k < plan.count; k++) {
      const pass = plan.passes[k];
      last[pass.input] = k;
      last[pass.output] = k;
      if (pass.blurred >= 0) {
        last[pass.blurred] = k;
      }
    }

    for (let k = 0; k < plan.count; k++) {
      const pass = plan.passes[k];
      if (!targets[pass.output]) {
        targets[pass.output] = this.host.take(
          plan.slotWidth[pass.output],
          plan.slotHeight[pass.output],
        );
      }

      this.drawPass(plan, k, targets, true);
      for (let slot = 0; slot < plan.slots; slot++) {
        const target = targets[slot];
        if (target && last[slot] === k && slot !== plan.result) {
          this.host.give(target);
          targets[slot] = null;
        }
      }
    }

    return targets[plan.result] as T;
  }

  /**
   * Pass `k` of `plan` drawn from and into `targets`, by slot, which hold
   * every one it reads and draws into; its output's rectangle cleared first
   * where `clear`, else left as it is, as a rectangle no pass drew into yet is.
   */
  drawPass(
    plan: FilterPlan,
    k: number,
    targets: readonly (FilterTarget | null)[],
    clear: boolean,
  ): void {
    this.resolution = plan.resolution;
    const pass = plan.passes[k];
    const from = targets[pass.input] as FilterTarget;
    const to = targets[pass.output] as FilterTarget;
    // A kernel that will not link was left out as the chain was planned (links).
    const program =
      pass.program === KERNEL_PASS
        ? (this.kernel(pass.kernel as string) ?? this.use("copy"))
        : this.program(pass.program);
    this.samplers = 0;
    for (let u = pass.first; u < pass.end; u++) {
      this.setUniform(program, plan, u);
    }

    if (pass.texture >= 0) {
      this.state.bindTexture(EXTRA_UNIT, this.host.texture(pass.texture));
      this.state.bindSampler(EXTRA_UNIT, this.host.sampler(CLAMP));
    }

    if (pass.blurred !== NO_BLUR) {
      // The blur, or the input where nothing blurred it, with the scale between them.
      const blurred = pass.blurred >= 0 ? (targets[pass.blurred] as FilterTarget) : from;
      this.state.bindTexture(BLURRED_UNIT, blurred.texture);
      this.state.bindSampler(BLURRED_UNIT, this.host.sampler(SMOOTH | CLAMP));
      this.set(
        program,
        "uBlurredScale",
        2,
        from.width / (blurred.width * pass.across),
        from.height / (blurred.height * pass.down),
      );
      this.set(
        program,
        "uBlurredRect",
        4,
        blurred.x ?? 0,
        blurred.y ?? 0,
        blurred.width,
        blurred.height,
      );
    }

    this.draw(program, from, pass.readWidth, pass.readHeight, to, pass.width, pass.height, clear);
  }

  /**
   * `pass`'s uniform `name`, of `count` floats, set to `x` and those after,
   * unless it was told them last: a frame's glows alike tell their passes
   * the same values over and over.
   */
  private set(pass: Pass, name: string, count: number, x: number, y = 0, z = 0, w = 0): void {
    let told = pass.told.get(name);
    if (!told) {
      told = new Float32Array(4).fill(Number.NaN);
      pass.told.set(name, told);
    }

    // Compared as the floats the uniform holds.
    if (
      told[0] === Math.fround(x) &&
      told[1] === Math.fround(y) &&
      told[2] === Math.fround(z) &&
      told[3] === Math.fround(w)
    ) {
      return;
    }

    told[0] = x;
    told[1] = y;
    told[2] = z;
    told[3] = w;
    const gl = this.gl;
    const location = this.at(pass, name);
    switch (count) {
      case 1:
        gl.uniform1f(location, x);
        break;
      case 2:
        gl.uniform2f(location, x, y);
        break;
      case 3:
        gl.uniform3f(location, x, y, z);
        break;
      default:
        gl.uniform4f(location, x, y, z, w);
    }
  }

  /** Uniform `u` of `plan` set on `pass`, in use. */
  private setUniform(pass: Pass, plan: FilterPlan, u: number): void {
    const gl = this.gl;
    const location = this.at(pass, plan.uniformName[u]);
    const values = plan.values;
    const at = plan.uniformAt[u];
    const count = plan.uniformCount[u];
    switch (plan.uniformKind[u]) {
      case MATRIX4:
        gl.uniformMatrix4fv(location, false, values, at, 16);
        break;
      case VEC4S:
        gl.uniform4fv(location, values, at, count);
        break;
      case IVEC4S:
        this.kernels.setInts(location, plan.ints, at, count);
        break;
      case SAMPLER:
        // As many as KERNEL_IMAGES, which the plan holds a kernel to.
        this.kernels.bindImage(location, this.samplers++, values[at], this.host);
        break;
      case FLOAT_LINE:
        gl.uniform1i(location, LINE_UNIT);
        this.bindLine(values, at, count);
        break;
      case FLOATS:
        this.set(
          pass,
          plan.uniformName[u],
          count,
          values[at],
          count > 1 ? values[at + 1] : 0,
          count > 2 ? values[at + 2] : 0,
          count > 3 ? values[at + 3] : 0,
        );
    }
  }

  /**
   * `count` of `values` from `at` bound on LINE_UNIT as a line of floats,
   * uploaded where they are not the ones it holds: a frame's filters alike
   * take the same.
   */
  private bindLine(values: Float32Array, at: number, count: number): void {
    const gl = this.gl;
    const bits = new Uint32Array(values.buffer, values.byteOffset + at * 4, count);
    let same = this.line !== null && count === this.lineBits.length;
    for (let k = 0; same && k < count; k++) {
      same = bits[k] === this.lineBits[k];
    }

    if (!same) {
      if (!this.line || count > this.lineWidth) {
        if (this.line) {
          this.state.dropTexture(this.line);
          gl.deleteTexture(this.line);
        }

        this.line = gl.createTexture() as WebGLTexture;
        this.lineWidth = count;
        this.state.bindTexture(LINE_UNIT, this.line);
        this.state.activeTexture(LINE_UNIT);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, count, 1);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }

      this.state.bindTexture(LINE_UNIT, this.line);
      this.state.activeTexture(LINE_UNIT);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, count, 1, gl.RED, gl.FLOAT, values, at);
      this.lineBits = bits.slice();
    }

    this.state.bindTexture(LINE_UNIT, this.line);
    this.state.bindSampler(LINE_UNIT, null);
  }

  /** The pass of program `id` (filter-plan.ts), in use. */
  private program(id: number): Pass {
    switch (id) {
      case BOX_PASS:
        return this.use("box");
      case SHRINK_PASS:
        return this.use("shrink");
      case READ_BACK_PASS:
        return this.use("readBack");
      case GLOW_PASS:
        return this.use("glow");
      case BEVEL_PASS:
        return this.use("bevel");
      case GRADIENT_PASS:
        return this.use("gradient");
      case MATRIX_PASS:
        return this.use("colorMatrix");
      case CONVOLUTION_PASS:
        return this.use("convolution");
      case DISPLACE_PASS:
        return this.use("displacement");
      case HALVE_PASS:
        return this.use("halve");
      case BACK_PASS:
        return this.use("back");
    }

    throw new Error(`no filter pass ${id}`);
  }

  /**
   * `pass` drawn into `output`'s first `width` by `height` texels, the rest
   * of it cleared, reading `input` from its corner over `readWidth` by
   * `readHeight` texels.
   */
  private draw(
    pass: Pass,
    input: FilterTarget,
    readWidth: number,
    readHeight: number,
    output: FilterTarget,
    width: number,
    height: number,
    clear = true,
  ): void {
    const gl = this.gl;
    const state = this.state;
    const x = output.x ?? 0;
    const y = output.y ?? 0;
    state.bindFramebuffer(output.framebuffer);
    state.viewport(x, y, width, height);
    state.colorMask(15);
    state.stencil(null);
    state.setBlend(null);
    if (clear) {
      state.scissor([x, y, output.width, output.height]);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    state.scissor(null);
    state.useProgram(pass.program);
    state.bindVertexArray(null);
    state.bindTexture(INPUT_UNIT, input.texture);
    state.bindSampler(INPUT_UNIT, this.host.sampler(SMOOTH | CLAMP));
    const res = this.resolution;
    this.set(
      pass,
      "uInputSize",
      4,
      input.width / res,
      input.height / res,
      res / input.width,
      res / input.height,
    );
    this.set(pass, "uInputPixel", 4, input.width, input.height, 1 / input.width, 1 / input.height);
    this.set(pass, "uCoord", 2, readWidth / input.width, readHeight / input.height);
    this.set(pass, "uTextureRect", 4, input.x ?? 0, input.y ?? 0, input.width, input.height);
    // A kernel's and the halving's alone: the others need not be told.
    if (this.at(pass, "uOutputAt")) {
      this.set(pass, "uOutputAt", 2, x, y);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * Pass `name` of PASSES, in use: linked ahead (ProgramQueue), its link
   * finished now if it is not yet, or linked now where it would not link
   * ahead, which throws why.
   */
  private use(name: PassName): Pass {
    let pass = this.passes.get(name);
    if (!pass && !this.queue.take(`filter:${name}`)) {
      const program = linkProgram(this.gl, VERTEX, HEADER + PASSES[name]);
      this.state.useProgram(program);
      this.made(name, program);
    }

    pass ??= this.passes.get(name) as Pass;
    this.state.useProgram(pass.program);
    return pass;
  }

  /**
   * Pass `name`, in use, told the texel its warming draw reads and the one
   * it draws into (ProgramQueue), as a draw tells it its input's rectangle
   * and its output's corner: the halving fetches its input's texels by
   * them, and those of no draw yet, or of one since it was linked, are not
   * the texel's.
   */
  private warm(name: PassName): void {
    const pass = this.passes.get(name) as Pass;
    this.set(pass, "uTextureRect", 4, 0, 0, 1, 1);
    if (this.at(pass, "uOutputAt")) {
      this.set(pass, "uOutputAt", 2, 0, 0);
    }
  }

  /** Pass `name` of `program`, linked and in use, its samplers told their units. */
  private made(name: PassName, program: WebGLProgram): void {
    const gl = this.gl;
    this.passes.set(name, { program, uniforms: new Map(), told: new Map() });
    gl.uniform1i(gl.getUniformLocation(program, "uTexture"), INPUT_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, "uBlurred"), BLURRED_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, "uGradient"), EXTRA_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, "uMap"), EXTRA_UNIT);
  }

  /** The pass of a kernel's fragment shader (KernelPrograms), in use; null where it would not link. */
  private kernel(fragment: string): Pass | null {
    return this.kernels.use(VERTEX, fragment, (program) => {
      this.gl.uniform1i(this.gl.getUniformLocation(program, "uTexture"), INPUT_UNIT);
    });
  }

  /** Where `pass` takes uniform `name`, asked once. */
  private at(pass: Pass, name: string): WebGLUniformLocation | null {
    let location = pass.uniforms.get(name);
    if (location === undefined) {
      location = this.gl.getUniformLocation(pass.program, name);
      pass.uniforms.set(name, location);
    }

    return location;
  }

  destroy(): void {
    for (const pass of this.passes.values()) {
      this.gl.deleteProgram(pass.program);
    }

    this.passes.clear();
    if (this.line) {
      this.state.dropTexture(this.line);
      this.gl.deleteTexture(this.line);
      this.line = null;
    }
  }
}
