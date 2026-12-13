/**
 * Blend modes as a scene list names them, in Flash's order: the separable
 * ones blend straight colours, the rest have formulas of their own.
 */
export const NORMAL = 0;
export const LAYER = 1;
export const MULTIPLY = 2;
export const SCREEN = 3;
export const LIGHTEN = 4;
export const DARKEN = 5;
export const DIFFERENCE = 6;
export const ADD = 7;
export const SUBTRACT = 8;
export const INVERT = 9;
export const ALPHA = 10;
export const ERASE = 11;
export const OVERLAY = 12;
export const HARDLIGHT = 13;
/**
 * A Pixel Bender blend shader's, from KERNEL on: KERNEL + k blends by the
 * kernel of chain k of the frame's filters (filters.ts, BLEND). A layer
 * alone takes it, never a draw or a kept layer, whose modes are bytes.
 */
export const KERNEL = 14;

/**
 * In a layer drawn for its blend mode alone (SceneList.fresh), adl shows a
 * pixel one object alone drew as that object is, in any mode, but what is
 * drawn over it later reads it as the object's mode would have left it over
 * nothing: an invert's as white (BELOW_INVERTED), a subtract's as black
 * (BELOW_SUBTRACTED), an erase's or alpha's as clear (BELOW_CLEARED), each
 * at the object's alpha. SceneList.below.
 */
export const BELOW_INVERTED = 1;
export const BELOW_SUBTRACTED = 2;
export const BELOW_CLEARED = 3;
/**
 * Not Flash's: an alpha mask's layer composited onto the unfiltered layer
 * that ends after it, the layer of what it masks, keeping only what the
 * mask covers, scaled by the mask's alpha. measureLayers cuts that layer to
 * the mask's rectangle, past which nothing of it shows. A LAYER_END alone
 * takes it; negative, as no blend mode's number is.
 */
export const ALPHA_MASK = -2;

/**
 * Whether a layer of one flat geometry (GeometryData.flat) in blend mode
 * `mode` may be drawn straight onto what is below instead: each pixel's
 * blend of what covers it in part then is that of its layer's pixel, as
 * adl's is (WebGLBackend.blendDirect).
 */
export function blendsDirect(mode: number): boolean {
  switch (mode) {
    case ADD:
    case SCREEN:
    case MULTIPLY:
    case LIGHTEN:
    case DARKEN:
    case DIFFERENCE:
    case OVERLAY:
    case HARDLIGHT:
    case INVERT:
      return true;
    default:
      return false;
  }
}

/**
 * Whether blend mode `mode` reads what is below, which GL's blending does
 * not compute, onto a target `opaque` throughout or not. Over an opaque
 * one, multiply's src × (1 − da) term is none, and premultiplied it is
 * s × d + d × (1 − sa), alpha as normal's: GL's blending (setModeBlend).
 * An alpha mask reads it too, as Flash's (d × m) >> 8 is no blending's
 * (maskedCompositeFragment). Any mode reads what is below in
 * a layer drawn for its blend mode alone where that reads otherwise than
 * it is stored (`below`, SceneList.below), which GL's blending cannot.
 */
export function readsBelow(mode: number, opaque = false, below = 0): boolean {
  return !(
    below === 0 &&
    (mode === NORMAL ||
      mode === LAYER ||
      mode === ADD ||
      mode === SCREEN ||
      (mode === MULTIPLY && opaque))
  );
}

/** Flash's blend mode names, by their number here. */
export const BLEND_NAMES = [
  "normal",
  "layer",
  "multiply",
  "screen",
  "lighten",
  "darken",
  "difference",
  "add",
  "subtract",
  "invert",
  "alpha",
  "erase",
  "overlay",
  "hardlight",
];

/**
 * What an entry is: a draw, or a mask's marker. A mask's own draws lie
 * between its MASK_BEGIN and its MASK_USE, which names them (its geometry
 * the first, its row how many) for the planner to push them into the
 * stencil; what it masks follows, up to the MASK_POP that names them again
 * to take them out.
 */
export const DRAW = 0;
export const MASK_BEGIN = 1;
export const MASK_USE = 2;
export const MASK_POP = 3;
/**
 * A layer: what lies between LAYER_BEGIN and LAYER_END is drawn into a
 * target of its own over a rectangle of the target, then composited onto
 * what is below in the END's blend mode (its geometry), its colour
 * transform the END's row, or none (-1), after the END's chain of filters
 * (its texture, or none, -1) runs over it. The BEGIN's geometry is the
 * layer's number, whose rectangle measureLayers finds.
 */
export const LAYER_BEGIN = 4;
export const LAYER_END = 5;
/**
 * A layer kept from a frame before (Keeps) composited again, over the
 * rectangle of its layer number (its geometry), in its blend mode, its
 * colour transform its row; its texture the kept one's id.
 */
export const KEPT = 6;

/** How an entry samples its texture: smoothed, and clamped, repeated or mirrored past its edges. */
export const SMOOTH = 1;
export const CLAMP = 0;
export const REPEAT = 2;
export const MIRROR = 4;
/**
 * Drawn as drawTriangles' textured triangles are: its texels each
 * vertex's u and v from 0 to 1, interpolated in perspective by the depth
 * (t) it carries (GeometryData.depths), and the texture read as Flash
 * reads it, once a pixel of Flash's (webgl/programs.ts, meshFragment).
 */
export const MESH = 8;
/**
 * A 3D object's quad: drawn by the mesh program, its texture the kept
 * output (Keeps) its bitmap was drawn into (WebGLBackend.drawPlane), its
 * texels in that bitmap's texels, read smoothed at the centre of each pixel
 * of Flash's, as Flash reads it.
 */
export const PLANE = 16;
/**
 * Its vertices placed on quarters of a pixel of Flash's, ties to even, as
 * Flash places a glyph's outline (the `legacy-static-text` case, drawn in
 * adl): a pixel of the screen, a BitmapData's in a draw, a texel of a 3D
 * object's bitmap.
 */
export const SNAP = 32;
/**
 * A shader fill's part: its texels the kernel's coordinates, carried as a
 * mesh's are with a depth of 1, and its texture the chain of the frame's
 * filters that holds the kernel (filters.ts, FILL_SHADER); drawn by a
 * program of the kernel's, once a pixel of Flash's, at its centre, as adl
 * draws one.
 */
export const SHADED = 64;
/**
 * A radial gradient's draw, whose row says so (Rows.radial): drawn by a
 * fill program that finds each fragment's place on its ramp, which the
 * plain fill program leaves out (webgl/programs.ts, radialFillFragment).
 */
export const RADIAL_FILL = 128;

/**
 * Which pixels a filtered layer's object covers (SceneList.wholes): those
 * of the target its drawing touches; or whole units, as Flash's bitmap of
 * an object is, antialiased those its edges touch and one more right and
 * down where an edge lies on one, aliased those whose centres it covers.
 */
export const NO_WHOLE = 0;
export const WHOLE_SMOOTH = 1;
export const WHOLE_ALIASED = 2;

/**
 * Draws of a span from which SceneList.appendDraws copies its columns
 * through views: below it, copying by index costs less than making them.
 */
const SPAN_VIEW_DRAWS = 64;

/**
 * A frame's drawing in order: each entry a geometry drawn under a row with
 * a blend mode, and the texture it samples (-1 for none) and how. Boundaries
 * (filters, masks, blend layers) come with the features that need them.
 */
export class SceneList {
  geometry = new Int32Array(1024);
  row = new Int32Array(1024);
  blend = new Uint8Array(1024);
  texture = new Int32Array(1024);
  sampler = new Uint8Array(1024);
  kind = new Uint8Array(1024);
  length = 0;
  /** Each layer's rectangle of the target, in its pixels from the top left: x, y, width, height. */
  layers = new Int32Array(64);
  /**
   * Each layer's padding, as its filters reach past what is drawn: in the
   * target's units (its pixels over the resolution), or -1 for an
   * unfiltered layer, which covers what is drawn alone.
   */
  pads = new Int32Array(16);
  /**
   * Whether each filtered layer covers whole units of the target, as Flash
   * places the bitmap a ShaderFilter's kernel runs over, its coordinates
   * from its corner: NO_WHOLE, WHOLE_SMOOTH or WHOLE_ALIASED.
   */
  wholes = new Uint8Array(16);
  /**
   * Whether each layer is drawn as a layer whatever it holds, never straight
   * onto what is below (WebGLBackend.blendDirect): a blend over what Flash
   * keeps a bitmap of, which it blends as one picture.
   */
  groups = new Uint8Array(16);
  /**
   * Whether each layer is one Flash draws for its blend mode alone, of no
   * filters, alpha mask or bitmap of its own: there a pixel nothing in it
   * has drawn takes what is blended onto it as it is, in any mode
   * (programs.ts, BLEND_FRONT).
   */
  fresh = new Uint8Array(16);
  /**
   * How a layer in a fresh one reads the pixels below it there, where all
   * that lies under it there are blends each alone on its pixels and in one
   * of the modes whose pixel adl reads otherwise than it shows it
   * (BELOW_INVERTED and the rest, measureLayers); else 0, as it is stored.
   */
  below = new Uint8Array(16);
  /**
   * Whether each filtered layer, or kept output, covers the bitmap Flash
   * draws its object's filters into, as their padding is that bitmap's on
   * every side: its clear pixels are then that bitmap's, which an alpha
   * blend clears what is below by and a blend over a fresh layer reads it
   * through (programs.ts, BLEND_FRONT), as it does a pixel it draws.
   */
  solids = new Uint8Array(16);
  /**
   * Each whole layer's object, Flash's bitmap of it, uncut by the target:
   * x, y, width and height in target pixels, as measureLayers finds it.
   */
  objects = new Float64Array(64);
  /** Each layer's kept output, which its output becomes (Keeps), or -1. */
  keeps = new Int32Array(16);
  /** The layer each layer is in, or -1. */
  parents = new Int32Array(16);
  /** The layers begun and not yet ended, innermost last. */
  private readonly open: number[] = [];
  /**
   * Each filtered layer's area as measured, before it was rounded and
   * padded: least x and y, greatest x and y, in target pixels.
   */
  areas = new Float64Array(64);
  layerCount = 0;

  reset(): void {
    this.length = 0;
    this.layerCount = 0;
    this.open.length = 0;
  }

  draw(geometry: number, row: number, blend: number, texture = -1, sampler = 0): void {
    this.push(DRAW, geometry, row, blend, texture, sampler);
  }

  /**
   * Entries `first` to `end` of `from`, draws alone, written after these as
   * they were, each naming its row `rowShift` on: a span a frame before
   * wrote, its rows put elsewhere (docs/renderer.md, "Spans"). A boundary
   * names layers and draws by number, which a span does not move yet.
   */
  appendDraws(from: SceneList, first: number, end: number, rowShift: number): void {
    const at = this.length;
    const length = at + end - first;
    while (length > this.geometry.length) {
      this.geometry = grow(this.geometry);
      this.row = grow(this.row);
      this.blend = grow(this.blend);
      this.texture = grow(this.texture);
      this.sampler = grow(this.sampler);
      this.kind = grow(this.kind);
    }

    const kinds = from.kind;
    const rows = from.row;
    const kind = this.kind;
    const row = this.row;
    if (end - first >= SPAN_VIEW_DRAWS) {
      // A long span's other columns through views, which copy them much faster than by index.
      for (let e = first, to = at; e < end; e++, to++) {
        if (kinds[e] !== DRAW) {
          throw new Error(`entry ${e} of a span is no draw, which a span cannot move`);
        }

        kind[to] = DRAW;
        row[to] = rows[e] + rowShift;
      }

      this.geometry.set(from.geometry.subarray(first, end), at);
      this.blend.set(from.blend.subarray(first, end), at);
      this.texture.set(from.texture.subarray(first, end), at);
      this.sampler.set(from.sampler.subarray(first, end), at);
      this.length = length;
      return;
    }

    // Column by column, by index: a view of each to copy whole was most of what a frame of
    // spans allocated, most spans being short.
    const geometries = from.geometry;
    const blends = from.blend;
    const textures = from.texture;
    const samplers = from.sampler;
    const geometry = this.geometry;
    const blend = this.blend;
    const texture = this.texture;
    const sampler = this.sampler;
    for (let e = first, to = at; e < end; e++, to++) {
      if (kinds[e] !== DRAW) {
        throw new Error(`entry ${e} of a span is no draw, which a span cannot move`);
      }

      kind[to] = DRAW;
      row[to] = rows[e] + rowShift;
      geometry[to] = geometries[e];
      blend[to] = blends[e];
      texture[to] = textures[e];
      sampler[to] = samplers[e];
    }

    this.length = length;
  }

  /**
   * The entries from `length` on taken off, as draws written only to be
   * compared are: draws alone, as a layer begun among them would stay
   * counted.
   */
  truncate(length: number): void {
    this.length = length;
  }

  /**
   * A layer begun, padded for its filters (or -1), over whole units as
   * `whole` says (wholes), drawn as a layer whatever it holds where
   * `grouped` (groups), drawn for its blend mode alone where `fresh`
   * (fresh), its rectangle none till measured (layerRect): its number.
   */
  layerBegin(padding = -1, keep = -1, whole = NO_WHOLE, grouped = false, fresh = false): number {
    const layer = this.newLayer(padding, keep);
    this.wholes[layer] = whole;
    this.groups[layer] = grouped ? 1 : 0;
    this.fresh[layer] = fresh ? 1 : 0;
    this.push(LAYER_BEGIN, layer, 0, 0, -1, 0);
    this.open.push(layer);
    return layer;
  }

  /**
   * Kept output `keep` composited again over the rectangle x y width height
   * of the target, in blend mode `mode`, coloured by `row`, the bitmap of
   * its filters where `solid` (solids).
   */
  keptLayer(
    keep: number,
    mode: number,
    row: number,
    x: number,
    y: number,
    width: number,
    height: number,
    solid = false,
  ): void {
    const layer = this.newLayer(-1, keep);
    this.solids[layer] = solid ? 1 : 0;
    this.layerRect(layer, x, y, width, height);
    this.push(KEPT, layer, row, mode, keep, 0);
  }

  private newLayer(padding: number, keep: number): number {
    const layer = this.layerCount++;
    if (layer >= this.pads.length) {
      this.layers = grow(this.layers);
      this.pads = grow(this.pads);
      this.wholes = grow(this.wholes);
      this.groups = grow(this.groups);
      this.fresh = grow(this.fresh);
      this.below = grow(this.below);
      this.solids = grow(this.solids);
      const objects = new Float64Array(this.objects.length * 2);
      objects.set(this.objects);
      this.objects = objects;
      this.keeps = grow(this.keeps);
      this.parents = grow(this.parents);
      const areas = new Float64Array(this.areas.length * 2);
      areas.set(this.areas);
      this.areas = areas;
    }

    this.pads[layer] = padding;
    this.wholes[layer] = NO_WHOLE;
    this.groups[layer] = 0;
    this.fresh[layer] = 0;
    this.below[layer] = 0;
    this.solids[layer] = 0;
    this.keeps[layer] = keep;
    this.parents[layer] = this.open.at(-1) ?? -1;
    this.layerRect(layer, 0, 0, 0, 0);
    return layer;
  }

  /**
   * Filtered layer `layer` padded by `padding` after all, as its filters
   * were fitted once it was drawn, the bitmap of its filters where `solid`
   * (solids).
   */
  padLayer(layer: number, padding: number, solid = false): void {
    this.pads[layer] = padding;
    this.solids[layer] = solid ? 1 : 0;
  }

  /** The layer begun last ended: filtered by `chain` (or -1), composited in `mode`, coloured by `row`. */
  layerEnd(mode: number, row: number, chain = -1): void {
    this.open.pop();
    this.push(LAYER_END, mode, row, 0, chain, 0);
  }

  /**
   * Layer `layer` covers the rectangle x y width height of the target, in
   * its pixels from the top left; one of no size shows nothing.
   */
  layerRect(layer: number, x: number, y: number, width: number, height: number): void {
    const r = this.layers;
    r[layer * 4] = x;
    r[layer * 4 + 1] = y;
    r[layer * 4 + 2] = width;
    r[layer * 4 + 3] = height;
  }

  /**
   * A mask's marker, with two numbers in its geometry and row: MASK_USE
   * and MASK_POP name the mask's draws, from the first, so many of them.
   */
  marker(kind: number, a = 0, b = 0): void {
    this.push(kind, a, b, 0, -1, 0);
  }

  private push(
    kind: number,
    geometry: number,
    row: number,
    blend: number,
    texture: number,
    sampler: number,
  ): void {
    if (this.length === this.geometry.length) {
      this.geometry = grow(this.geometry);
      this.row = grow(this.row);
      this.blend = grow(this.blend);
      this.texture = grow(this.texture);
      this.sampler = grow(this.sampler);
      this.kind = grow(this.kind);
    }

    const at = this.length++;
    this.kind[at] = kind;
    this.geometry[at] = geometry;
    this.row[at] = row;
    this.blend[at] = blend;
    this.texture[at] = texture;
    this.sampler[at] = sampler;
  }
}

function grow<T extends Int32Array | Uint8Array>(array: T): T {
  const grown = new (array.constructor as new (length: number) => T)(array.length * 2);
  grown.set(array);
  return grown;
}
