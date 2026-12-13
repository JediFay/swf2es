import { type SamplerSource, type ShaderSource, translateShader } from "../agal.js";
import type { Profile } from "../backend.js";
import { linkProgram as link, ShaderError } from "../device/programs.js";
import { Context3DError } from "../errors.js";

export interface ProgramState {
  handle: WebGLProgram | null;
  targetY: WebGLUniformLocation | null;
  targetYValue: number;
  attributes: number[];
  attributeMask: number;
  vertex: (WebGLUniformLocation | null)[];
  vertexBank: WebGLUniformLocation | null;
  /** The colour outputs its fragment program writes. */
  outputs: number;
  fragment: (WebGLUniformLocation | null)[];
  samplers: { source: SamplerSource; location: WebGLUniformLocation | null }[];
  samplerMask: number;
  samplersSet: boolean;
  /** The samplers its conditionals read at level 0 alone (ShaderSource.level). */
  level: number;
  /**
   * What it was translated from, where a sampler state may yet ask for another translation
   * or has asked for one, which the same program uploaded again keeps.
   */
  agal: ProgramSource | null;
  vertexVersions: Float64Array;
  fragmentVersions: Float64Array;
  vertexValues: Uint32Array;
  fragmentValues: Uint32Array;
  vertexVersion: number;
  fragmentVersion: number;
}

/** A program's vertex shader and its fragment program, for translating the latter again. */
interface ProgramSource {
  vertex: ShaderSource;
  fragment: Uint8Array;
  profile: Profile;
  /**
   * The samplers read with derivatives though their flags ask for none, and those it was
   * tried with, whether or not that linked.
   */
  derivatives: number;
}

export interface CopyProgram {
  handle: WebGLProgram;
  size: WebGLUniformLocation | null;
  face: WebGLUniformLocation | null;
}

export function uploadProgram(
  gl: WebGL2RenderingContext,
  state: ProgramState,
  vertex: Uint8Array,
  fragment: Uint8Array,
  profile: Profile,
): void {
  // Translate both before allocating anything on the GPU.
  const vs = translateShader(vertex, "vertex", profile, 0, true);
  // The fragment program it already is keeps the samplers its draws found with mip levels or
  // anisotropy: an engine that uploads its programs again and again links each once, not
  // once here and once more at its next draw.
  const kept = state.agal;
  const same = kept !== null && kept.profile === profile && equal(kept.fragment, fragment);
  const derivatives = same ? kept.derivatives : 0;
  const fs = translateShader(fragment, "fragment", profile, derivatives, true);
  for (let i = 0; i < fs.varyings.length; i++) {
    if (fs.varyings[i] & ~(vs.varyings[i] ?? 0)) {
      throw new Context3DError(
        "agalVaryingMissing",
        "Fragment program reads an unwritten varying component",
      );
    }
  }
  for (let i = 0; i < vs.varyings.length; i++) {
    if (vs.varyings[i] && vs.varyings[i] !== 15) {
      throw new Context3DError(
        "agalVaryingPartial",
        "Vertex program only partially writes a varying",
      );
    }
  }

  install(gl, state, vs, fs);
  // The bytes are the caller's, which may write them again.
  state.agal =
    fs.level || derivatives
      ? { vertex: vs, fragment: same ? kept.fragment : fragment.slice(), profile, derivatives }
      : null;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

/**
 * The program linked again with the samplers of `mask` read as any state reads them, with
 * derivatives: a draw found them filtering between mip levels or anisotropic, which their
 * flags said they were not (ShaderSource.level). Its uniforms start afresh, as an upload's.
 */
export function deriveSamplers(
  gl: WebGL2RenderingContext,
  state: ProgramState,
  mask: number,
): void {
  const agal = state.agal;
  if (!agal) {
    return;
  }

  const derivatives = agal.derivatives | mask;
  const fs = translateShader(agal.fragment, "fragment", agal.profile, derivatives, true);
  // Before it is linked: one that does not link is not compiled again at every draw, and
  // goes on reading level 0.
  agal.derivatives = derivatives;
  state.level &= ~mask;
  install(gl, state, agal.vertex, fs);
}

/** `state` as the program of `vs` and `fs`, linked; the program it was if they do not link. */
function install(
  gl: WebGL2RenderingContext,
  state: ProgramState,
  vs: ShaderSource,
  fs: ShaderSource,
): void {
  const handle = linkProgram(gl, vs.source, fs.source);
  if (state.handle && gl.getParameter(gl.CURRENT_PROGRAM) === state.handle) {
    gl.useProgram(null);
  }

  gl.deleteProgram(state.handle);
  state.handle = handle;
  state.targetY = gl.getUniformLocation(handle, "targetY");
  state.targetYValue = Number.NaN;
  state.attributes = vs.attributes;
  state.attributeMask = 0;
  for (const slot of state.attributes) {
    state.attributeMask |= 1 << slot;
  }

  state.vertex = [];
  state.vertexBank = vs.indirect ? gl.getUniformLocation(handle, "vc[0]") : null;
  state.outputs = fs.outputs;
  state.fragment = [];
  state.samplers = [];
  state.samplerMask = 0;
  state.samplersSet = false;
  state.level = fs.level;
  for (let i = 0; i < vs.constants.length; i++) {
    const index = vs.constants[i];
    state.vertex[index] = gl.getUniformLocation(handle, `vcDirect[${i}]`);
  }

  for (let i = 0; i < fs.constants.length; i++) {
    const index = fs.constants[i];
    state.fragment[index] = gl.getUniformLocation(handle, `fcDirect[${i}]`);
  }

  for (let i = 0; i < fs.samplers.length; i++) {
    const source = fs.samplers[i];
    state.samplerMask |= 1 << source.index;
    state.samplers.push({
      source,
      location: gl.getUniformLocation(handle, `fs${source.index}`),
    });
  }

  // A fresh link has GL's defaults, even when the context's constants were never written.
  state.vertexVersions = new Float64Array(state.vertex.length).fill(-1);
  state.fragmentVersions = new Float64Array(state.fragment.length).fill(-1);
  state.vertexValues = new Uint32Array(state.vertex.length * 4);
  state.fragmentValues = new Uint32Array(state.fragment.length * 4);
  state.vertexVersion = -1;
  state.fragmentVersion = -1;
}

/** A program linked as the device links one, its failures Context3D's errors as before. */
function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  try {
    return link(gl, vertex, fragment);
  } catch (e) {
    if (!(e instanceof ShaderError)) {
      throw e;
    }

    // Lost meanwhile, as a script sees a context that is: disposed, not a shader it got wrong.
    // Not flagged lost, a failure that says nothing is the shader's (#3613), even from a GPU
    // process that died, till the loss that follows disposes the context.
    if (gl.isContextLost()) {
      throw new Context3DError("disposed", "Context3D experiment: context disposed or lost");
    }

    switch (e.stage) {
      case "allocate":
        throw new Context3DError("operation", "Context3D experiment: cannot allocate shader");
      case "compile":
        throw new Context3DError("nativeShader", `Context3D shader: ${e.log}`);
      default:
        throw new Context3DError("nativeShader", `Context3D link: ${e.log}`);
    }
  }
}

export function createCopyProgram(gl: WebGL2RenderingContext, cube: boolean): CopyProgram {
  const vertex = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
  const fragment = cube
    ? `#version 300 es
precision highp float;
uniform samplerCube uSource;
uniform vec2 uSize;
uniform int uFace;
out vec4 color;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0 / uSize - 1.0;
  vec3 direction;
  switch (uFace) {
    case 0: direction = vec3(1.0, -p.y, -p.x); break;
    case 1: direction = vec3(-1.0, -p.y, p.x); break;
    case 2: direction = vec3(p.x, 1.0, p.y); break;
    case 3: direction = vec3(p.x, -1.0, -p.y); break;
    case 4: direction = vec3(p.x, -p.y, 1.0); break;
    default: direction = vec3(-p.x, -p.y, -1.0); break;
  }
  color = textureLod(uSource, direction, 0.0);
}`
    : `#version 300 es
precision highp float;
uniform sampler2D uSource;
out vec4 color;
void main() {
  color = texelFetch(uSource, ivec2(gl_FragCoord.xy), 0);
}`;
  const handle = linkProgram(gl, vertex, fragment);
  const program = {
    handle,
    size: gl.getUniformLocation(handle, "uSize"),
    face: gl.getUniformLocation(handle, "uFace"),
  };
  gl.useProgram(handle);
  gl.uniform1i(gl.getUniformLocation(handle, "uSource"), 0);

  return program;
}
