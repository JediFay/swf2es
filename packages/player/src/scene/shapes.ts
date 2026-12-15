// A shape layer's fills as geometries of the renderer's (@swf2es/render): each fill tessellated
// (fills.ts), in order, a geometry for each stretch of solid fills, each stretch of fills of one
// bitmap sampled alike, and each gradient fill, its vertices carrying where they sample in texels;
// then drawTriangles' textured triangles, a geometry each mesh. What is left out is counted.

import { IDENTITY, type Matrix } from "@swf2es/format";
import { type GeometryData, TARGET_TEXEL } from "@swf2es/render";
import { invert } from "../display/geometry.js";
import type {
  GradientFill,
  ImageFill,
  LinePaint,
  ShaderPaint,
  ShapeLayer,
  TriangleMesh,
} from "../display/shapes.js";
import { type FillTessellator, resolveFills } from "./fills.js";

/**
 * What the renderer cannot draw yet, counted as it is met, for a test or a
 * probe to read: advanced text drawn as normal; clips within masks left
 * out; displacement maps and other filters it has no pass for, ignored.
 */
export const unsupported = {
  /** Texts with advanced anti-aliasing, drawn as normal. */
  advancedTexts: 0,
  /**
   * Masks that mask nothing, a 3D one or one inside what it masks; and what
   * would clip a mask's own coverage (its mask, scrollRect, clip layer or
   * gutter), which it is drawn without.
   */
  masks: 0,
  /** Blend modes no blend is drawn for, a Pixel Bender shader's, drawn as normal. */
  blendModes: 0,
  filters: 0,
};

/**
 * A layer's geometry for one paint: a stretch of solid fills (null), a
 * stretch of fills of one bitmap (the first's paint), a gradient fill, or
 * drawTriangles' mesh, whose texels are its u and v and which carries its
 * t (MESH).
 */
/**
 * What a bitmap part is sampled by, all the view reads of its paint
 * (paintTexture, paintSampler): fills of one bitmap that sample it alike
 * (samplesAlike) share a part, each through its own matrix, which its
 * vertices' texels hold.
 */
export type BitmapSampling = Pick<ImageFill, "type" | "image" | "smooth" | "repeat">;

/** Whether `a` and `b` sample one bitmap alike, and so may share a part. */
function samplesAlike(a: BitmapSampling, b: BitmapSampling): boolean {
  return a.image === b.image && a.smooth === b.smooth && a.repeat === b.repeat;
}

export interface PartPaint {
  /** A shader fill's part has its kernel's coordinates for texels, and a depth of 1 for each vertex (MESH's). */
  paint: BitmapSampling | GradientFill | ShaderPaint | null;
  mesh: TriangleMesh | null;
}

export interface Part extends PartPaint {
  geometry: GeometryData;
  /**
   * The layer's fills a part of several holds, from the index `fillsFrom`
   * up to `fillsTo`, each of them in it: flat only if they do not overlap,
   * which is found out only for a part drawn alone in a blend mode
   * (Parts.markFlat). Left out for a part of one fill, or of fills with
   * others between that it leaves out.
   */
  fillsFrom?: number;
  fillsTo?: number;
}

const WHITE = 0xffffffff;
/** The texels a linear gradient's ramp has: 256 across the gradient square, -819.2 to 819.2. */
const RAMP = 256;

/** A straight ARGB colour as a vertex carries it: its bytes red, green, blue and alpha from the lowest. */
export function vertexColor(argb: number): number {
  return (
    (((argb >>> 16) & 0xff) | (argb & 0xff00) | ((argb & 0xff) << 16) | (argb & 0xff000000)) >>> 0
  );
}

/**
 * What the part open is gathered in, grown as it needs and kept for the
 * next: a drawing redrawn on every frame made each part's numbers in lists
 * and copied them out, garbage on every frame. A part copies out what it used.
 */
const SCRATCH_VERTICES = 512;
/** The vertices past which scratch grown for a large drawing is let go of after it, not kept. */
const MOST_KEPT_VERTICES = 65536;
let scratchPositions = new Float32Array(SCRATCH_VERTICES * 2);
let scratchColors = new Uint32Array(SCRATCH_VERTICES);
let scratchTexels = new Float32Array(SCRATCH_VERTICES * 2);
let scratchIndices = new Uint32Array(SCRATCH_VERTICES * 3);

/** `array` with room for `n` elements, its first `used` kept. */
function roomy<T extends Float32Array | Uint32Array>(array: T, n: number, used: number): T {
  if (n <= array.length) {
    return array;
  }

  const grown = new (array.constructor as new (n: number) => T)(Math.max(n, array.length * 2));
  grown.set(array.subarray(0, used));

  return grown;
}

/** The scratch back at its usual size, where a large drawing grew it. */
function shrinkScratch(): void {
  if (scratchColors.length > MOST_KEPT_VERTICES) {
    scratchPositions = new Float32Array(SCRATCH_VERTICES * 2);
    scratchColors = new Uint32Array(SCRATCH_VERTICES);
    scratchTexels = new Float32Array(SCRATCH_VERTICES * 2);
  }

  if (scratchIndices.length > MOST_KEPT_VERTICES * 3) {
    scratchIndices = new Uint32Array(SCRATCH_VERTICES * 3);
  }
}

/** The parts being gathered: positions, colours, texels and indices of the part open. */
class Gathered {
  readonly parts: Part[] = [];
  private vertices = 0;
  private corners = 0;
  private paint: ImageFill | GradientFill | ShaderPaint | null = null;
  /** The fills in the part open: flat (GeometryData.flat) with one alone. */
  private fills = 0;
  /** The index in the layer of the part open's first fill and of its last. */
  private firstFill = 0;
  private lastFill = 0;
  /** Whether a fill the part open leaves out came between two it holds. */
  private gapped = false;

  /**
   * Open a part for `paint`, the one open first closed, unless both are
   * solid, or both sample one bitmap alike (samplesAlike): a drawing of a
   * bitmap fill a triangle so draws in a few parts. A shader fill is a part
   * of its own.
   */
  open(paint: ImageFill | GradientFill | ShaderPaint | null): void {
    if (paint === null && this.paint === null) {
      return;
    }

    const open = this.paint;
    if (paint?.type === "image" && open?.type === "image" && samplesAlike(paint, open)) {
      return;
    }

    this.close();
    this.paint = paint;
  }

  /** Room for `vertices` more vertices and `corners` more indices, which add takes. */
  reserve(vertices: number, corners: number): void {
    const n = this.vertices + vertices;
    scratchPositions = roomy(scratchPositions, n * 2, this.vertices * 2);
    scratchColors = roomy(scratchColors, n, this.vertices);
    scratchTexels = roomy(scratchTexels, n * 2, this.vertices * 2);
    scratchIndices = roomy(scratchIndices, this.corners + corners, this.corners);
  }

  /**
   * A fill's triangles in the part open, in room reserve made: its
   * `vertices` in `color`, sampling where `how` puts them, and its
   * `indices`, which count from `offset`: the layer's fill `fill`. The
   * loops are over the arrays themselves: a call a vertex and a triangle
   * showed in a drawing made again on every frame.
   */
  add(
    vertices: Float32Array | Float64Array,
    indices: Uint16Array | Uint32Array,
    offset: number,
    color: number,
    how: Sampling | null,
    fill: number,
  ): void {
    const first = this.vertices;
    const count = vertices.length >> 1;
    const positions = scratchPositions;
    const colors = scratchColors;
    for (let k = 0; k < count; k++) {
      positions[(first + k) * 2] = vertices[k * 2];
      positions[(first + k) * 2 + 1] = vertices[k * 2 + 1];
      colors[first + k] = color;
    }

    // A part of solid fills has no texels, and reads none.
    if (how) {
      const texels = scratchTexels;
      for (let k = 0; k < count; k++) {
        how.at(vertices[k * 2], vertices[k * 2 + 1]);
        texels[(first + k) * 2] = how.u;
        texels[(first + k) * 2 + 1] = how.v;
      }
    }

    const corners = this.corners;
    const length = indices.length;
    const out = scratchIndices;
    const base = first - offset;
    for (let k = 0; k < length; k++) {
      out[corners + k] = indices[k] + base;
    }

    this.vertices = first + count;
    this.corners = corners + length;
    if (this.fills === 0) {
      this.firstFill = fill;
    } else if (fill !== this.lastFill + 1) {
      this.gapped = true;
    }

    this.lastFill = fill;
    this.fills++;
  }

  close(): void {
    const n = this.vertices;
    const corners = this.corners;
    const shader = this.paint?.type === "shader";
    if (corners > 0) {
      // One buffer for the part's arrays, as each array's own costs more than filling it.
      const colored = shader ? 0 : n;
      const sampled = this.paint ? n * 2 : 0;
      const deep = shader ? n : 0;
      const buffer = new ArrayBuffer((n * 2 + colored + sampled + deep + corners) * 4);
      const positions = new Float32Array(buffer, 0, n * 2);
      positions.set(scratchPositions.subarray(0, n * 2));
      let at = n * 8;
      let colors = NO_COLORS;
      // A shader fill's vertices carry a depth where others carry their colour (MESH's).
      if (!shader) {
        colors = new Uint32Array(buffer, at, n);
        colors.set(scratchColors.subarray(0, n));
        at += n * 4;
      }

      let texels: Float32Array | undefined;
      if (this.paint) {
        texels = new Float32Array(buffer, at, n * 2);
        texels.set(scratchTexels.subarray(0, n * 2));
        at += n * 8;
      }

      let depths: Float32Array | undefined;
      if (shader) {
        depths = new Float32Array(buffer, at, n).fill(1);
        at += n * 4;
      }

      const indices = new Uint32Array(buffer, at, corners);
      indices.set(scratchIndices.subarray(0, corners));
      const several = this.fills > 1;
      const looked = several && !this.gapped;
      this.parts.push({
        geometry: {
          positions,
          colors,
          texels,
          depths,
          indices,
          // One fill's triangles cover each point of it once; fills of a drawing may overlap.
          flat: !several,
          multipleFills: several,
        },
        paint: this.paint,
        mesh: null,
        fillsFrom: looked ? this.firstFill : undefined,
        fillsTo: looked ? this.lastFill + 1 : undefined,
      });
    }

    this.vertices = 0;
    this.corners = 0;
    this.fills = 0;
    this.gapped = false;
  }
}

/**
 * Where a textured fill samples, in texels, at (x, y) of the shape. A
 * bitmap: through its matrix's inverse. A linear gradient: across its ramp,
 * half a pixel back so that a pixel's centre reads what Flash reads at its
 * corner. A radial one: the gradient square's place, a unit its radius, half
 * a pixel back as well, which the fill program takes to the ramp for each
 * fragment (programs.ts, radialPlace).
 * at() leaves the texel in u and v, not in a pair made for each vertex,
 * and one is set again for each fill (sampling), not made for each.
 */
class Sampling {
  u = 0;
  v = 0;
  private kind: "image" | "linear" | "radial" = "image";
  private m: Matrix = IDENTITY;

  set(paint: ImageFill | GradientFill | ShaderPaint): this {
    // A shader's coordinates are its matrix's inverse of the shape's, as a bitmap's texels are.
    this.kind = paint.type !== "gradient" ? "image" : paint.radial ? "radial" : "linear";
    // A gradient whose matrix collapses the plane takes every point to its square's centre; a
    // bitmap's, to its last texel where it is clipped, the stage's pixel where it repeats.
    this.m =
      invert(paint.matrix) ??
      (this.kind === "radial"
        ? CENTRE
        : paint.type !== "image"
          ? COLLAPSED
          : paint.repeat
            ? ON_STAGE
            : LAST_TEXEL);
    return this;
  }

  at(x: number, y: number): void {
    const m = this.m;
    switch (this.kind) {
      case "image":
        this.u = m.a * x + m.c * y + m.tx;
        this.v = m.b * x + m.d * y + m.ty;
        break;
      case "linear": {
        const sx = m.a * (x - 0.5) + m.c * (y - 0.5) + m.tx;
        const sy = m.b * (x - 0.5) + m.d * (y - 0.5) + m.ty;
        this.u = ((sx + 819.2) * RAMP) / 1638.4;
        this.v = (sy + 819.2) / 1638.4;
        break;
      }
      default:
        this.u = (m.a * (x - 0.5) + m.c * (y - 0.5) + m.tx) / 819.2;
        this.v = (m.b * (x - 0.5) + m.d * (y - 0.5) + m.ty) / 819.2;
    }
  }
}

/**
 * Where a gradient whose matrix collapses the plane maps the shape: to its
 * square's centre, as Flash draws one in the colour there (gradients.ts).
 * For a linear one, half a texel on, to the middle of the ramp's entry 128,
 * not the edge between two entries a sampler could round either way.
 */
const COLLAPSED: Matrix = { a: 0, b: 0, c: 0, d: 0, tx: 1638.4 / RAMP / 2, ty: 0 };

/** Where a radial one whose matrix collapses the plane maps the shape: its centre. */
const CENTRE: Matrix = { a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 };

/**
 * Where a clipped bitmap whose matrix collapses the plane samples: past its
 * last texel, which the clamp at its edges gives, as adl fills it in the
 * bottom right texel whatever the matrix, smoothed or not.
 */
const LAST_TEXEL: Matrix = { a: 0, b: 0, c: 0, d: 0, tx: 1 << 24, ty: 1 << 24 };

/**
 * Where a repeating one samples: the stage's pixel, a texel each, read at
 * its centre (TARGET_TEXEL), as adl repeats it from the stage's corner,
 * unturned and unscaled and not smoothed, whatever the matrix and the
 * transform.
 */
const ON_STAGE: Matrix = { a: 0, b: 0, c: 0, d: 0, tx: TARGET_TEXEL, ty: TARGET_TEXEL };

function collapses(m: Matrix): boolean {
  return m.a * m.d - m.b * m.c === 0;
}

/** The one Sampling fillParts sets for each textured fill. */
const sampling = new Sampling();

/**
 * `layer`'s fills as geometries in order, positions in the shape's pixels,
 * then its meshes, drawn after the fills, as drawTriangles' are. A fill of
 * a bitmap the SWF lacks is red, as Flash draws it. Where `outcome` is
 * given, its `refused` tells whether the tessellator refused any fill.
 */
export function layerParts(
  layer: ShapeLayer,
  tessellator: FillTessellator,
  masking = false,
  outcome?: { refused: boolean },
): Part[] {
  const parts = layer.fills.length > 0 ? fillParts(layer, tessellator, masking, outcome) : [];

  for (const mesh of layer.meshes ?? []) {
    const part = meshPart(mesh);
    if (part) {
      parts.push(part);
    }
  }

  return parts;
}

const NO_COLORS = new Uint32Array(0);

/** A mesh's triangles, three vertices each, as a geometry: its u and v the texels, its t their depths. */
function meshPart(mesh: TriangleMesh): Part | null {
  // Three vertices a triangle, as drawTriangles keeps them.
  const count = mesh.positions.length / 2;
  if (count === 0) {
    return null;
  }

  const texels = new Float32Array(count * 2);
  const depths = new Float32Array(count);

  for (let k = 0; k < count; k++) {
    texels[k * 2] = mesh.uvt[k * 3];
    texels[k * 2 + 1] = mesh.uvt[k * 3 + 1];
    depths[k] = mesh.uvt[k * 3 + 2];
  }

  const indices = new Uint32Array(count);

  for (let k = 0; k < count; k++) {
    indices[k] = k;
  }

  return {
    geometry: { positions: mesh.positions, colors: NO_COLORS, texels, depths, indices },
    paint: null,
    mesh,
  };
}

/** `layer`'s fills as geometries in order. */
function fillParts(
  layer: ShapeLayer,
  tessellator: FillTessellator,
  masking: boolean,
  outcome?: { refused: boolean },
): Part[] {
  // A drawing used as a mask fills non-zero, whatever its winding (fills.ts, resolveFills).
  // Read below before the tessellator is called again, so borrowed from it.
  const geometries = resolveFills(layer, masking, tessellator, true);
  if (outcome) {
    outcome.refused = geometries.includes(null);
  }
  const out = new Gathered();
  for (let i = 0; i < layer.fills.length; i++) {
    const { fill } = layer.fills[i];
    const textured =
      fill.type === "image" || fill.type === "gradient" || fill.type === "shader" ? fill : null;
    // A shader whose matrix collapses the plane is left out; a gradient or a bitmap is drawn
    // (COLLAPSED, LAST_TEXEL, ON_STAGE).
    if (textured?.type === "shader" && collapses(textured.matrix)) {
      continue;
    }

    const how = textured ? sampling.set(textured) : null;
    out.open(textured);
    const color = textured ? WHITE : vertexColor(fill.type === "solid" ? fill.color : 0xffff0000);

    // A fill refused, or of nothing, adds no vertex.
    const geometry = geometries[i];
    if (geometry && geometry.vertices.length > 0) {
      const { vertices, indices, indexOffset = 0 } = geometry;
      out.reserve(vertices.length / 2, indices.length);
      out.add(vertices, indices, indexOffset, color, how, i);
    }
  }

  out.close();
  shrinkScratch();

  return out.parts;
}

/**
 * A painted line's outline as the line builder made it (strokes.ts),
 * through the linear transform (a b c d), white: a part sampling `paint`
 * where each vertex lies in the shape's space, as a fill's do, so that the
 * paint is mapped as Flash maps a line's, a collapsed matrix's as a fill's.
 */
export function strokePart(
  data: GeometryData,
  a: number,
  b: number,
  c: number,
  d: number,
  paint: LinePaint,
): Part | null {
  // Back into the shape's space, which the builder left by (a b c d), never collapsed there.
  const det = a * d - b * c;
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  const positions = data.positions;
  const count = positions.length >> 1;
  const how = sampling.set(paint);
  const texels = new Float32Array(count * 2);
  for (let k = 0; k < count; k++) {
    const px = positions[k * 2];
    const py = positions[k * 2 + 1];
    how.at(ia * px + ic * py, ib * px + id * py);
    texels[k * 2] = how.u;
    texels[k * 2 + 1] = how.v;
  }

  return {
    geometry: { positions, colors: data.colors, texels, indices: data.indices },
    paint,
    mesh: null,
  };
}

/** A bitmap's quad, `width` by `height` pixels, its texels its pixels. */
export function bitmapQuad(width: number, height: number): GeometryData {
  return {
    positions: Float32Array.of(0, 0, width, 0, width, height, 0, height),
    colors: Uint32Array.of(WHITE, WHITE, WHITE, WHITE),
    texels: Float32Array.of(0, 0, width, 0, width, height, 0, height),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    flat: true,
  };
}
