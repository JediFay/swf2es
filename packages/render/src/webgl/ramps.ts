// Ramps built on the GPU (Textures.addRamp): the lines a frame set from
// records drawn into the lines' texture at once, each texel its entry as
// ramps.ts's rampOf finds it on the CPU, in the same integers, so that the
// bytes are the same. One instanced draw for all of them, each instance a
// run of lines one after another, each texel's record read from a texture of
// them by its row, uploaded from the first line set to the last; no uniform
// array, nothing indexed by gl_DrawID.
import { type GlState, linkProgram } from "@swf2es/context3d/device";
import {
  RAMP_BYTES,
  RAMP_COLORS,
  RAMP_COUNT,
  RAMP_LINEAR,
  RAMP_RATIOS,
  RAMP_STOPS,
  TO_SRGB,
} from "../ramps.js";
import { LINE_TEXELS } from "../textures.js";
import type { GpuTextures } from "./gpu-textures.js";
import { BACK_UNIT, LAYER_UNIT, TEXTURE_UNIT } from "./programs.js";

/** Texels of a record, RGBA: the records' texture's width. */
const RECORD_TEXELS = RAMP_BYTES / 4;

/** The most lines built at once: the lines' texture's most, the runs' texture's width. */
const BUILDS_MOST = 2048;

/**
 * Each instance a run of lines, from its first to past its last, two
 * triangles across them in a viewport of the lines' texture. Drawn a quad
 * each, 240 lines took SwiftShader 2.4 ms with a fragment shader that wrote
 * a constant; one quad of as many texels took it 0.1 ms.
 * @public tests/player/ramps.ts imports it into Chrome by name.
 */
export const RAMP_VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform highp isampler2D uRuns;
uniform highp usampler2D uRecords;

void main(void) {
  ivec2 run = texelFetch(uRuns, ivec2(gl_InstanceID, 0), 0).rg;
  int c = gl_VertexID;
  float x = c == 1 || c == 2 || c == 4 ? 1.0 : 0.0;
  int row = c == 2 || c == 4 || c == 5 ? run.y : run.x;
  // The records' texture has a row for each of the lines' texture's.
  float room = float(textureSize(uRecords, 0).y);
  gl_Position = vec4(x * 2.0 - 1.0, float(row) / room * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * Each texel the entry of its line's ramp at its column, as rampOf finds it:
 * the stop's colour, or the span's c0 + floor(d * j / w) in integers, the
 * colour channels back through TO_SRGB in linear light, premultiplied. The
 * ratios are read four a fetch, as the walk comes to them, and the quotient
 * is found in floats and put right by its remainder: a fetch for each stop
 * and four integer divisions an entry took SwiftShader a quarter more.
 * @public tests/player/ramps.ts imports it into Chrome by name.
 */
export const RAMP_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uRecords;
uniform highp usampler2D uSrgb;
out vec4 finalColor;
int line;

ivec4 colorOf(int i) {
  return ivec4(texelFetch(uRecords, ivec2(${RAMP_COLORS / 4} + i, line), 0));
}

int srgb(int l) {
  return int(texelFetch(uSrgb, ivec2(l, 0), 0).r);
}

void main(void) {
  line = int(gl_FragCoord.y);
  int k = int(gl_FragCoord.x);
  uvec4 head = texelFetch(uRecords, ivec2(0, line), 0);
  int count = int(head[${RAMP_COUNT}]);
  bool linear = head[${RAMP_LINEAR}] != 0u;
  uvec4 ratios = texelFetch(uRecords, ivec2(${RAMP_RATIOS / 4}, line), 0);
  int from = int(ratios.x);
  ivec4 c;
  if (k <= from) {
    c = colorOf(0);
  } else {
    // The span k lies in, as rampOf walks them: each one entry wide at least.
    int span = 0;
    int w = 0;
    int at = from + 1;
    for (int i = 1; i < ${RAMP_STOPS}; i++) {
      if (i >= count || at > 255) {
        break;
      }

      if ((i & 3) == 0) {
        ratios = texelFetch(uRecords, ivec2(${RAMP_RATIOS / 4} + (i >> 2), line), 0);
      }

      int to = int(ratios[i & 3]);
      w = to - from;
      int end = w <= 0 ? at : max(at, min(to, 255));
      if (k <= end) {
        span = i;
        break;
      }

      at = end + 1;
      from = to;
    }

    if (span == 0) {
      c = colorOf(count - 1);
    } else {
      ivec4 x = colorOf(span - 1);
      c = x;
      if (w > 0) {
        ivec4 d = colorOf(span) - x;
        int j = k - from;
        // floor(n / w) exactly: n is within 255 * 255 of 0, so (n + 0.5) / w is
        // at least 0.5 / w from a whole number, which a division up to about 16 ULP
        // out cannot cross; the remainder puts the quotient right on a GPU that
        // divides worse.
        ivec4 n = d * j;
        ivec4 q = ivec4(floor((vec4(n) + 0.5) / float(w)));
        ivec4 r = n - q * w;
        q += ivec4(greaterThanEqual(r, ivec4(w))) - ivec4(lessThan(r, ivec4(0)));
        c = (x + q) & 255;
      }
    }
  }

  ivec3 rgb = c.rgb;
  if (linear) {
    rgb = ivec3(srgb(c.r), srgb(c.g), srgb(c.b));
  }

  rgb = (rgb * (c.a + 1)) >> 8;
  finalColor = vec4(vec3(rgb), float(c.a)) / 255.0;
}
`;

/**
 * Builds the lines GpuTextures marked (builds) from their records: the
 * records uploaded, then drawn into the lines' texture through a
 * framebuffer of its own, blending off.
 */
export class RampBuilder {
  private readonly gl: WebGL2RenderingContext;
  private readonly state: GlState;
  private program: WebGLProgram | null = null;
  private records: WebGLTexture | null = null;
  private recordRoom = 0;
  private srgb: WebGLTexture | null = null;
  private runList: WebGLTexture | null = null;
  private readonly sorted = new Int32Array(BUILDS_MOST);
  private readonly runs = new Int32Array(BUILDS_MOST * 2);
  private framebuffer: WebGLFramebuffer | null = null;
  private target: WebGLTexture | null = null;

  constructor(gl: WebGL2RenderingContext, state: GlState) {
    this.gl = gl;
    this.state = state;
  }

  /**
   * As the context comes or comes back, and once what it made is deleted:
   * nothing made yet, the program included, which link makes. Nothing here
   * touches the context, so that destroy works on a lost one.
   */
  setUp(): void {
    this.program = null;
    this.records = null;
    this.recordRoom = 0;
    this.srgb = null;
    this.runList = null;
    this.framebuffer = null;
    this.target = null;
  }

  /**
   * The program linked, its samplers told their units: the last of the
   * backend's setUp, so that a context lost meanwhile throws here with all
   * else made, for destroy, and a frame or a BitmapData drawn while links
   * would fail needs none.
   */
  link(): void {
    const gl = this.gl;
    const program = linkProgram(gl, RAMP_VERTEX, RAMP_FRAGMENT);
    this.state.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "uRecords"), TEXTURE_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, "uSrgb"), LAYER_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, "uRuns"), BACK_UNIT);
    this.program = program;
  }

  /** What it made on the context, deleted. */
  destroy(): void {
    const gl = this.gl;
    for (const texture of [this.records, this.srgb, this.runList]) {
      if (texture) {
        this.state.dropTexture(texture);
        gl.deleteTexture(texture);
      }
    }

    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteProgram(this.program);
    this.setUp();
  }

  /** The lines `gpu` marked built into its lines' texture, and marked done. */
  build(gpu: GpuTextures, nearest: WebGLSampler): void {
    const gl = this.gl;
    const state = this.state;
    const program = this.program;
    const lines = gpu.lines;
    if (!program || !lines || gpu.builds.length === 0) {
      gpu.builtAll();
      return;
    }

    // The lines in order, into runs of lines one after another, each [first, past its last).
    const count = Math.min(gpu.builds.length, BUILDS_MOST);
    const sorted = this.sorted;
    for (let i = 0; i < count; i++) {
      sorted[i] = gpu.builds[i];
    }

    sorted.subarray(0, count).sort();
    const runs = this.runs;
    let made = 0;
    for (let i = 0; i < count; ) {
      const first = sorted[i];
      let past = first + 1;
      i++;
      while (i < count && sorted[i] === past) {
        past++;
        i++;
      }

      runs[made * 2] = first;
      runs[made * 2 + 1] = past;
      made++;
    }

    // The records from the first line built to the last, uploaded in one call.
    this.upload(gpu, sorted[0], sorted[count - 1] + 1);

    state.bindTexture(BACK_UNIT, this.runList);
    state.activeTexture(BACK_UNIT);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, made, 1, gl.RG_INTEGER, gl.INT, runs);

    if (this.target !== lines) {
      if (this.framebuffer) {
        gl.deleteFramebuffer(this.framebuffer);
      }

      this.framebuffer = gl.createFramebuffer() as WebGLFramebuffer;
      state.bindFramebuffer(this.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lines, 0);
      this.target = lines;
    }

    state.bindFramebuffer(this.framebuffer);
    state.viewport(0, 0, LINE_TEXELS, gpu.lineRoom);
    state.scissor(null);
    state.colorMask(15);
    state.stencil(null);
    state.setBlend(null);
    state.useProgram(program);
    state.bindVertexArray(null);
    state.bindTexture(TEXTURE_UNIT, this.records);
    state.bindSampler(TEXTURE_UNIT, nearest);
    state.bindTexture(LAYER_UNIT, this.srgb);
    state.bindSampler(LAYER_UNIT, nearest);
    state.bindSampler(BACK_UNIT, nearest);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, made);
    // Integer textures left on units a float sampler of the next program names, whether it reads
    // them or not, fail its draws (INVALID_OPERATION).
    state.bindTexture(TEXTURE_UNIT, null);
    state.bindTexture(LAYER_UNIT, null);
    state.bindTexture(BACK_UNIT, null);
    gpu.builtAll();
  }

  /** Records `from` up to `to` uploaded; the textures made first where there are none or too few rows. */
  private upload(gpu: GpuTextures, from: number, to: number): void {
    const gl = this.gl;
    const state = this.state;
    if (!this.srgb) {
      this.srgb = gl.createTexture() as WebGLTexture;
      state.bindTexture(LAYER_UNIT, this.srgb);
      state.activeTexture(LAYER_UNIT);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8UI,
        256,
        1,
        0,
        gl.RED_INTEGER,
        gl.UNSIGNED_BYTE,
        TO_SRGB,
      );
      this.runList = gl.createTexture() as WebGLTexture;
      state.bindTexture(BACK_UNIT, this.runList);
      state.activeTexture(BACK_UNIT);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32I, BUILDS_MOST, 1, 0, gl.RG_INTEGER, gl.INT, null);
    }

    const made = !this.records || this.recordRoom !== gpu.lineRoom;
    this.records ??= gl.createTexture() as WebGLTexture;
    state.bindTexture(TEXTURE_UNIT, this.records);
    state.activeTexture(TEXTURE_UNIT);
    if (made) {
      this.recordRoom = gpu.lineRoom;
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8UI,
        RECORD_TEXELS,
        this.recordRoom,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_BYTE,
        gpu.rampRecords,
      );
      return;
    }

    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      from,
      RECORD_TEXELS,
      to - from,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_BYTE,
      gpu.rampRecords,
      from * RAMP_BYTES,
    );
  }
}
