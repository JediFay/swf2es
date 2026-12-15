// A filtered layer's chain on the CPU (docs/cpu-raster.md, "Filters"): the
// frame's filter records (../filters.ts), which the player writes for the
// WebGL backend's passes, translated into the parameters of native's
// kernels, one texel per output pixel. The records keep the floats the GPU reads.
// A layer keeps that precision for a colour matrix and alternates blur
// axes between passes. BitmapData.applyFilter uses different rounding
// and pass order, even when both filters see the same pixels.
import type { BitmapKernel, BitmapRect, BitmapSource, LayerFilter } from "@swf2es/native/render";
import {
  BEVEL,
  BLUR,
  COLOR_MATRIX,
  CONVOLUTION,
  DISPLACEMENT,
  type Filters,
  GLOW,
  GRADIENT,
} from "../filters.js";
import { layerSide } from "../layer-size.js";
import type { TextureData, Textures } from "../textures.js";

/**
 * Where adl's offsets in 256ths run out, as the player's applyFilter has
 * it: an offset past an int's 256ths, or no number, is there both ways.
 */
const FAR = -(2 ** 23 + 256);

/** A gradient's texels: its 256 colours, a line. */
const GRADIENT_TEXELS = 256;

/** The largest convolution's side the kernel takes (convolve.zig). */
const CONVOLUTION_SIDE = 15;

const TYPES = ["inner", "outer", "full"];
/** A displacement's channels by the weight its record gives each: red, green, blue, alpha. */
const CHANNELS = [1, 2, 4, 8];

/**
 * Whether the CPU runs every filter of chain `chain` of `filters` as its
 * kernels do: blurs, glows and shadows, bevels and gradient ones at
 * `units` pixels per stage pixel, colour matrices, convolutions of 1 to 15 a side and
 * displacement maps; a gradient's or a map's texture gone (which the GPU
 * leaves the filter out for) or held as bytes or one colour. Not a
 * ShaderFilter, whose kernel is the GPU's, nor a filter worked out at
 * other units, whose passes the GPU runs at its target's texels.
 */
export function chainRuns(
  filters: Filters,
  chain: number,
  textures: Textures,
  needed?: number[],
  units = 1,
): boolean {
  const v = filters.values;
  for (let i = filters.chains[chain]; i < filters.chains[chain + 1]; i++) {
    const at = filters.start[i];
    switch (filters.kind[i]) {
      case BLUR:
      case GLOW:
      case BEVEL:
        if (v[at + 3] !== units) {
          return false;
        }

        break;
      case GRADIENT:
        if (
          v[at + 3] !== units ||
          !textureRuns(textures, filters.texture[i], GRADIENT_TEXELS, 1, needed)
        ) {
          return false;
        }

        break;
      case COLOR_MATRIX:
        break;
      case CONVOLUTION: {
        const cols = v[at];
        const rows = v[at + 1];
        if (
          !(Number.isInteger(cols) && Number.isInteger(rows)) ||
          cols < 1 ||
          rows < 1 ||
          cols > CONVOLUTION_SIDE ||
          rows > CONVOLUTION_SIDE
        ) {
          return false;
        }

        break;
      }

      case DISPLACEMENT:
        if (!textureRuns(textures, filters.texture[i], 0, 0, needed)) {
          return false;
        }

        break;
      default:
        return false;
    }
  }

  return true;
}

/**
 * Whether texture `id` is gone, or one whose texels the CPU reads: bytes for
 * its size, or one colour; `width` by `height` where they are not 0.
 */
function textureRuns(
  textures: Textures,
  id: number,
  width: number,
  height: number,
  needed?: number[],
): boolean {
  const data = id < 0 ? null : textures.get(id);
  if (!data) {
    return true;
  }

  // A map goes through displace.zig in tiles. Its sides can be as
  // long as a BitmapData's, past the fill sampler's 32767.
  if (
    data.source ||
    data.ramp ||
    !Number.isInteger(data.width) ||
    !Number.isInteger(data.height) ||
    !(data.width >= 1 && data.height >= 1 && data.width <= 2 ** 27 && data.height <= 2 ** 27) ||
    (width > 0 && (data.width !== width || data.height !== height))
  ) {
    return false;
  }

  const { pixels } = data;
  if (needed && !pixels && data.fill === null && data.recover) {
    needed.push(id);
    return true;
  }
  return pixels
    ? pixels instanceof Uint8Array && pixels.length >= data.width * data.height * 4
    : data.fill !== null;
}

/**
 * Chain `chain` of `filters` over `pixels`, a filtered layer `width` by
 * `height` at a pixel a unit, premultiplied ARGB, each filter's output the
 * next one's input and as large: the last's, or `pixels` where the chain
 * changed nothing. Null where a kernel refused, as out of memory.
 */
export function runChain(
  kernel: BitmapKernel,
  filters: Filters,
  chain: number,
  textures: Textures,
  pixels: Uint32Array,
  width: number,
  height: number,
): Uint32Array | null {
  let layer: Uint32Array | null = pixels;
  for (let i = filters.chains[chain]; i < filters.chains[chain + 1] && layer; i++) {
    layer = runFilter(kernel, filters, i, textures, layer, width, height);
  }

  return layer;
}

/**
 * Filter `i` of `filters` over `pixels` (runChain), or `pixels` where it
 * changes nothing.
 */
function runFilter(
  kernel: BitmapKernel,
  filters: Filters,
  i: number,
  textures: Textures,
  pixels: Uint32Array,
  width: number,
  height: number,
): Uint32Array | null {
  const v = filters.values;
  const at = filters.start[i];
  const source: BitmapSource = { width, height, transparent: true, pixels };
  const whole = { x: 0, y: 0, width, height };
  switch (filters.kind[i]) {
    case BLUR:
      return kernel.blur(source, whole, blurOf(v, at, 0), blurOf(v, at, 1), qualityOf(v[at + 2]));
    case GLOW: {
      const inner = v[at + 11] > 0.5;
      const [ox, oy] = offsetOf(v[at + 9], v[at + 10], !inner);
      // A shadow cast as far as an offset goes adl draws empty, its object too.
      if (!inner && (ox === FAR || oy === FAR)) {
        return new Uint32Array(width * height);
      }

      // A glow is a shadow cast nowhere, which hides nothing.
      return kernel.layer(
        source,
        whole,
        {
          ...layerOf(v, at, "dropShadow"),
          inner,
          invert: inner,
          knockout: v[at + 12] > 0.5,
          hideObject: v[at + 13] > 0.5,
          alpha: v[at + 7],
          strength: strengthOf(v[at + 8]),
          color: colorOf(v, at + 4),
        },
        [[-ox, -oy]],
      );
    }

    case BEVEL: {
      const [ox, oy] = offsetOf(v[at + 13], v[at + 14], false);
      return kernel.layer(
        source,
        whole,
        {
          ...layerOf(v, at, "bevel"),
          type: TYPES[v[at + 15]] ?? "full",
          knockout: v[at + 16] > 0.5,
          highlightAlpha: v[at + 10],
          shadowAlpha: v[at + 11],
          strength: strengthOf(v[at + 12]),
          highlightColor: colorOf(v, at + 4),
          shadowColor: colorOf(v, at + 7),
        },
        [
          [ox, oy],
          [-ox, -oy],
        ],
      );
    }

    case GRADIENT:
      return gradient(kernel, filters, i, textures, source);
    case COLOR_MATRIX:
      return colorMatrix(kernel, v, at, filters.start[i + 1] - at >= 24, source);
    case CONVOLUTION:
      return convolution(kernel, v, at, source);
    case DISPLACEMENT:
      return displacement(kernel, filters, i, textures, source);
    default:
      return pixels;
  }
}

/**
 * boxRuns skips an axis of one or less before scaling. A scaled
 * width past the kernel's limit must be refused, never shortened.
 */
function blurOf(v: Float32Array, at: number, axis: number): number {
  const blur = v[at + axis];
  return blur > 1 && v[at + 2] >= 1 ? Math.min(blur, 255) * v[at + 3] : 0;
}

/** Passes as applyFilter keeps them: whole, to 15. */
function qualityOf(quality: number): number {
  return Math.max(0, Math.min(15, Math.trunc(quality) || 0));
}

/** A strength as applyFilter keeps it: none under 0, 255 past it. */
function strengthOf(strength: number): number {
  return Math.max(0, Math.min(255, strength || 0));
}

/** A colour's byte from its 255ths, as the record keeps it. */
function byteOf(channel: number): number {
  return Math.max(0, Math.min(255, Math.round(channel * 255)));
}

/** A channel the record keeps as a byte already. */
function channelByte(channel: number): number {
  return Math.max(0, Math.min(255, Math.round(channel))) | 0;
}

/** The 24-bit colour of the three 255ths from `v[at]`. */
function colorOf(v: Float32Array, at: number): number {
  return (byteOf(v[at]) << 16) | (byteOf(v[at + 1]) << 8) | byteOf(v[at + 2]);
}

/** A LayerFilter of kind `kind` with a blur's values from `v[at]`, and none of the rest. */
function layerOf(v: Float32Array, at: number, kind: LayerFilter["kind"]): LayerFilter {
  return {
    kind,
    inner: false,
    knockout: false,
    hideObject: false,
    type: "",
    invert: false,
    quality: qualityOf(v[at + 2]),
    blurX: blurOf(v, at, 0),
    blurY: blurOf(v, at, 1),
    strength: 0,
    alpha: 0,
    highlightAlpha: 0,
    shadowAlpha: 0,
    color: 0,
    highlightColor: 0,
    shadowColor: 0,
    table: null,
  };
}

/**
 * A shadow, bevel or gradient offset snaps to an integer only within
 * 1e-9 of it. An invalid distance gives NaN on both axes. Outer shadows
 * put it at FAR, and the other kinds use zero.
 */
function offsetOf(x: number, y: number, outerShadow: boolean): [number, number] {
  if (Number.isNaN(x) && Number.isNaN(y)) {
    return outerShadow ? [FAR, FAR] : [0, 0];
  }

  return [partOf(x), partOf(y)];
}

function partOf(v: number): number {
  const whole = Math.round(v);
  return !(v < 2 ** 23 - 1 && v >= FAR) ? FAR : Math.abs(v - whole) < 1e-9 ? whole : v;
}

/** First pixel whose centre is at or past the edge the shader reads. */
function pixelEdge(edge: number): number {
  return Math.ceil(Math.fround(edge) - 0.5);
}

/**
 * A gradient glow or bevel (GRADIENT), its colours texture `filters.texture[i]`,
 * over its region alone, the object's bitmap grown by the filter's rect, as
 * the GPU's pass draws it: past it nothing, though the gradient may have
 * colour at 0. Where the texture is gone, nothing filtered, as on the GPU.
 */
function gradient(
  kernel: BitmapKernel,
  filters: Filters,
  i: number,
  textures: Textures,
  source: BitmapSource,
): Uint32Array | null {
  const v = filters.values;
  const at = filters.start[i];
  const data = filters.texture[i] < 0 ? null : textures.read(filters.texture[i]);
  if (!data) {
    return source.pixels;
  }

  const { width, height } = source;
  const bevel = v[at + 9] > 0.5;
  const type = TYPES[v[at + 7]] ?? "full";
  const [ox, oy] = offsetOf(v[at + 5], v[at + 6], !bevel && type !== "inner");
  const out = new Uint32Array(width * height);
  if (!bevel && type !== "inner" && (ox === FAR || oy === FAR)) {
    return out;
  }

  // The region, in whole pixels, whose centres the GPU's pass draws (uRegion): the record's box,
  // a pixel more right and down, grown by the filter's rect.
  const units = v[at + 3];
  const x0 = Math.max(0, pixelEdge(v[at + 10] - v[at + 14] * units));
  const y0 = Math.max(0, pixelEdge(v[at + 11] - v[at + 15] * units));
  const x1 = Math.min(width, pixelEdge(width - v[at + 12] + units + v[at + 16] * units));
  const y1 = Math.min(height, pixelEdge(height - v[at + 13] + units + v[at + 17] * units));
  if (!(x1 > x0 && y1 > y0)) {
    return out;
  }

  const area = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  const filtered = kernel.layer(
    source,
    area,
    {
      ...layerOf(v, at, bevel ? "gradientBevel" : "gradientGlow"),
      type,
      knockout: v[at + 8] > 0.5,
      strength: strengthOf(v[at + 4]),
      table: wordsOf(data, GRADIENT_TEXELS),
    },
    bevel
      ? [
          [ox, oy],
          [-ox, -oy],
        ]
      : [[-ox, -oy]],
  );
  if (!filtered) {
    return null;
  }

  place(out, width, filtered, area);
  return out;
}

/**
 * A colour matrix (COLOR_MATRIX) maps straight colour within the
 * layer's content and a one-pixel ring around it. The rest of the
 * record's box takes the premultiplied map of a clear pixel. Outside
 * that box, the object grown by the preceding filters, adl draws nothing.
 */
function colorMatrix(
  kernel: BitmapKernel,
  v: Float32Array,
  at: number,
  boxed: boolean,
  source: BitmapSource,
): Uint32Array | null {
  const { width, height, pixels } = source;
  // The record's columns, and its offsets over 255 made whole again where they were.
  const m = new Array<number>(20);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      m[row * 5 + col] = v[at + col * 4 + row];
    }

    const offset = v[at + 16 + row] * 255;
    const whole = Math.round(offset);
    m[row * 5 + 4] = Math.abs(offset - whole) < 1e-3 ? whole : offset;
  }

  const channel = (row: number) => {
    const c =
      m[row * 5] * 0 +
      m[row * 5 + 1] * 0 +
      m[row * 5 + 2] * 0 +
      m[row * 5 + 3] * 0 +
      m[row * 5 + 4];
    return Math.max(0, Math.min(255, Math.round(Number.isNaN(c) ? 0 : c)));
  };
  const empty = premultiply(
    ((channel(3) << 24) | (channel(0) << 16) | (channel(1) << 8) | channel(2)) >>> 0,
  );
  const content = contentOf(pixels, width, height);
  const near = content && {
    x: content.x - 1,
    y: content.y - 1,
    width: content.width + 2,
    height: content.height + 2,
  };
  const out = new Uint32Array(width * height);
  const x0 = boxed ? Math.max(0, pixelEdge(v[at + 20])) : 0;
  const y0 = boxed ? Math.max(0, pixelEdge(v[at + 21])) : 0;
  const x1 = boxed ? Math.min(width, pixelEdge(width - v[at + 22])) : width;
  const y1 = boxed ? Math.min(height, pixelEdge(height - v[at + 23])) : height;
  if (!(x1 > x0 && y1 > y0)) {
    return out;
  }

  const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  const ok = kernel.copy(out, width, pixels, width, box, x0, y0, true, {
    op: "matrix",
    matrix: m,
    near,
    empty,
  });
  return ok ? out : null;
}

/**
 * A convolution (CONVOLUTION) as applyFilter convolves a bitmap: of the
 * object's pixels, the record's box, each side's inset its own, as the GPU's
 * pass reads them (uBox), past them the nearest edge's or the filter's
 * colour; over them and as far round as the matrix reaches, nothing further.
 */
function convolution(
  kernel: BitmapKernel,
  v: Float32Array,
  at: number,
  source: BitmapSource,
): Uint32Array | null {
  const { width, height } = source;
  const cols = v[at];
  const rows = v[at + 1];
  const hx = cols >> 1;
  const hy = rows >> 1;
  const box = boxOf(v, at + 11, width, height, 0, hx, hy);
  const out = new Uint32Array(width * height);
  if (!box) {
    return out;
  }

  // What it writes, in the box's pixels, within the layer.
  const x0 = Math.max(-hx, -box.x);
  const y0 = Math.max(-hy, -box.y);
  const x1 = Math.min(box.width + hx, width - box.x);
  const y1 = Math.min(box.height + hy, height - box.y);
  if (!(x1 > x0 && y1 > y0)) {
    return out;
  }

  const area = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  // An object entirely off the target can still have padding in it
  // (measure.ts, filteredRect). Even an empty or inverted box has taps
  // within reach. Without clamping they all read the filter's colour,
  // so ask the kernel for an area wholly past the right edge. Clamping
  // to an empty axis selects its upper bound, the texel before the end.
  const clamp = v[at + 9] > 0.5;
  let input: BitmapSource;
  let border = false;
  if (box.width > 0 && box.height > 0) {
    // At a fractional scale a centre can be inside uBox but beyond
    // floor(uBox.zw). A tap outside clamps BOTH axes to that floor.
    // Supply one row and column of such taps, repeated by the kernel.
    const right = Math.floor(Math.fround(width - v[at + 13]));
    const bottom = Math.floor(Math.fround(height - v[at + 14]));
    border = clamp && (box.x + box.width > right || box.y + box.height > bottom);
    input = cut(source, box, border ? { right, bottom } : null);
    if (border) {
      area.x++;
      area.y++;
    }
  } else if (clamp) {
    input = cut(source, {
      x: box.width > 0 ? box.x : Math.max(0, box.x + box.width - 1),
      y: box.height > 0 ? box.y : Math.max(0, box.y + box.height - 1),
      width: Math.max(1, box.width),
      height: Math.max(1, box.height),
    });
  } else {
    input = source;
    area.x = width + hx;
  }

  const matrix = Array.from(v.subarray(at + 15, at + 15 + cols * rows));
  const convolved = kernel.convolve(
    input,
    area,
    {
      matrixX: cols,
      matrixY: rows,
      matrix,
      divisor: v[at + 6],
      bias: v[at + 8],
      color:
        (channelByte(v[at + 2]) << 16) | (channelByte(v[at + 3]) << 8) | channelByte(v[at + 4]),
      // The record's alpha is in whole 255ths, which the kernel floors from a fraction.
      alpha: (v[at + 5] + 0.5) / 255,
      clamp,
      preserveAlpha: v[at + 10] > 0.5,
    },
    true,
    border,
  );
  if (!convolved) {
    return null;
  }

  place(out, width, convolved, {
    x: x0 + box.x,
    y: y0 + box.y,
    width: area.width,
    height: area.height,
  });
  return out;
}

/**
 * A displacement map (DISPLACEMENT), its map texture `filters.texture[i]`,
 * as applyFilter displaces a bitmap's rect: the object's pixels, the
 * record's box and a pixel more right and down (uBox), each reading the layer where the
 * map moves it, past them as the mode says; and round them in colour mode
 * as far as the filter grows, in its colour, as adl's drawing of it does
 * and the GPU's pass draws it. Where the map's texture is gone, nothing.
 */
function displacement(
  kernel: BitmapKernel,
  filters: Filters,
  i: number,
  textures: Textures,
  source: BitmapSource,
): Uint32Array | null {
  const v = filters.values;
  const at = filters.start[i];
  const data = filters.texture[i] < 0 ? null : textures.read(filters.texture[i]);
  if (!data) {
    return source.pixels;
  }

  const { width, height } = source;
  const box = boxOf(v, at + 17, width, height, 1);
  const out = new Uint32Array(width * height);
  if (!box) {
    return out;
  }

  // The colour mode's colour, premultiplied as the record has it, and its alpha in 255ths.
  const a = byteOf(v[at + 14]);
  const straight = (c: number) => (a > 0 ? byteOf((v[at + c] * 255) / a) : 0);
  const mode = v[at + 10];
  // The colour can reach the target even when the object misses it.
  if (mode > 2.5) {
    const color =
      ((a << 24) | (byteOf(v[at + 11]) << 16) | (byteOf(v[at + 12]) << 8) | byteOf(v[at + 13])) >>>
      0;
    fillRing(out, width, height, box, v[at + 15], v[at + 16], color);
  }

  if (box.width <= 0 || box.height <= 0 || box.x >= width || box.y >= height) {
    return out;
  }

  // Wrapping and clamping use the full box, even when its extra row or
  // column lies outside the output. Only write the intersection.
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const area = {
    x: box.x,
    y: box.y,
    width: Math.min(width, right) - box.x,
    height: Math.min(height, bottom) - box.y,
  };
  const input =
    right > width || bottom > height
      ? cut(source, { x: 0, y: 0, width: Math.max(right, width), height: Math.max(bottom, height) })
      : source;
  // A map can be far larger than the draw and held as a single colour.
  // Each output pixel reads just the map texel at its offset from the
  // map point. Convert only those texels, moving the point along by the
  // rows and columns cut from the start. A point off the layer in either
  // direction may leave no map at all.
  let px = v[at + 21];
  let py = v[at + 22];
  const sx = Math.max(0, -px);
  const sy = Math.max(0, -py);
  const w = Math.min(data.width - sx, area.width - Math.max(0, px));
  const h = Math.min(data.height - sy, area.height - Math.max(0, py));
  let map: BitmapSource | null = null;
  if (w > 0 && h > 0 && Number.isInteger(px) && Number.isInteger(py)) {
    map = { width: w, height: h, transparent: true, pixels: wordsOf(data, w, h, sx, sy) };
    px += sx;
    py += sy;
  }

  const displaced = kernel.displace(
    input,
    box,
    area,
    {
      mapPoint: [px, py],
      componentX: channelOf(v, at),
      componentY: channelOf(v, at + 4),
      scaleX: v[at + 8],
      scaleY: v[at + 9],
      // Read as the GPU's pass reads it: wrapped under 0.5, clamped to 2.5, else coloured.
      mode: mode < 0.5 ? "wrap" : mode < 1.5 ? "clamp" : mode < 2.5 ? "ignore" : "color",
      color: (straight(11) << 16) | (straight(12) << 8) | straight(13),
      alpha: (a + 0.5) / 255,
    },
    map,
  );
  if (!displaced) {
    return null;
  }

  place(out, width, displaced, area);
  return out;
}

/** The channel a displacement's record picks by its four weights: 1 red, 2 green, 4 blue, 8 alpha, 0 none. */
function channelOf(v: Float32Array, at: number): number {
  for (let k = 0; k < 4; k++) {
    if (v[at + k] !== 0) {
      return CHANNELS[k];
    }
  }

  return 0;
}

/** `color` over `box` grown by (gx, gy) within the layer, past `box`. */
function fillRing(
  out: Uint32Array,
  width: number,
  height: number,
  box: { x: number; y: number; width: number; height: number },
  gx: number,
  gy: number,
  color: number,
): void {
  const x0 = Math.max(0, box.x - gx);
  const y0 = Math.max(0, box.y - gy);
  const x1 = Math.min(width, box.x + box.width + gx);
  const y1 = Math.min(height, box.y + box.height + gy);
  if (!(x1 > x0)) {
    return;
  }
  for (let y = y0; y < y1; y++) {
    out.fill(color, y * width + x0, y * width + x1);
  }
}

/**
 * The object's pixels in a layer `width` by `height`: the box the record
 * keeps from `from` on, its left, top, right and bottom insets, and `extra`
 * pixels more right and down, as a displacement's pass reads a pixel past
 * it. At a scale, adl's extra pixel can reach several texels past the
 * layer. Keep only the ones a convolution's taps can reach.
 * An object outside the target can leave a zero or negative extent
 * between the insets. Its filter's reach can still overlap the layer.
 */
function boxOf(
  v: Float32Array,
  from: number,
  width: number,
  height: number,
  extra: number,
  reachX = extra,
  reachY = extra,
): BitmapRect | null {
  const left = pixelEdge(v[from]);
  const top = pixelEdge(v[from + 1]);
  const w = Math.min(width + reachX, pixelEdge(width - v[from + 2] + extra)) - left;
  const h = Math.min(height + reachY, pixelEdge(height - v[from + 3] + extra)) - top;
  return Number.isInteger(left) &&
    Number.isInteger(top) &&
    Number.isInteger(w) &&
    Number.isInteger(h) &&
    left >= 0 &&
    top >= 0
    ? { x: left, y: top, width: w, height: h }
    : null;
}

/**
 * The shader sees the layer in a texture rounded up by layerSide. Its
 * extra pixel reads clear in the unused margin, or the nearest texel if
 * the layer fills the texture (webgl/filters.ts, withinRects).
 */
function cut(
  source: BitmapSource,
  rect: BitmapRect,
  border: { right: number; bottom: number } | null = null,
): BitmapSource {
  const { width, height, pixels } = source;
  const across = layerSide(width);
  const down = layerSide(height);
  const x = Math.min(rect.x, across - 1);
  const top = Math.min(rect.y, down - 1);
  const w = Math.max(0, Math.min(rect.width, width - x));
  const h = Math.max(0, Math.min(rect.height, height - top));
  if (!border && rect.width === width && w === width && h === rect.height) {
    const from = top * width;
    return { width, height: h, transparent: true, pixels: pixels.subarray(from, from + h * width) };
  }

  const inset = border ? 1 : 0;
  const stride = rect.width + 2 * inset;
  const rows = rect.height + 2 * inset;
  const out = new Uint32Array(stride * rows);
  const clampX = w < rect.width && width === across;
  for (let y = 0; y < h; y++) {
    const from = (top + y) * width + x;
    const at = (y + inset) * stride + inset;
    out.set(pixels.subarray(from, from + w), at);
    if (clampX) {
      out.fill(out[at + w - 1], at + w, at + rect.width);
    }
  }

  if (h < rect.height && height === down) {
    for (let y = h; y < rect.height; y++) {
      out.copyWithin((y + inset) * stride, (h - 1 + inset) * stride, (h + inset) * stride);
    }
  }

  if (border) {
    const edge = (column: number, row: number) => {
      const x = rect.x + Math.max(0, column - 1);
      const y = rect.y + Math.max(0, row - 1);
      const u = Math.max(0, Math.min(x, border.right - 1, across - 1));
      const v = Math.max(0, Math.min(y, border.bottom - 1, down - 1));
      return u < width && v < height ? pixels[v * width + u] : 0;
    };
    for (let i = 0; i < stride; i++) {
      out[i] = edge(i, 0);
      out[(rows - 1) * stride + i] = edge(i, rows - 1);
    }

    for (let j = 1; j < rows - 1; j++) {
      out[j * stride] = edge(0, j);
      out[j * stride + stride - 1] = edge(stride - 1, j);
    }
  }

  return { width: stride, height: rows, transparent: true, pixels: out };
}

/** `part`, covering `rect`, into `out`, `width` wide. */
function place(
  out: Uint32Array,
  width: number,
  part: Uint32Array,
  rect: { x: number; y: number; width: number; height: number },
): void {
  for (let y = 0; y < rect.height; y++) {
    out.set(part.subarray(y * rect.width, (y + 1) * rect.width), (rect.y + y) * width + rect.x);
  }
}

/** A rectangle of premultiplied ARGB words from a texture's RGBA bytes or its one colour. */
function wordsOf(data: TextureData, width: number, height = 1, x = 0, y = 0): Uint32Array {
  const words = new Uint32Array(width * height);
  const pixels = data.pixels as Uint8Array | null;
  if (!pixels) {
    words.fill((data.fill ?? 0) >>> 0);
    return words;
  }

  for (let j = 0, k = 0; j < height; j++) {
    let at = ((j + y) * data.width + x) * 4;
    for (let i = 0; i < width; i++, at += 4) {
      words[k++] =
        ((pixels[at + 3] << 24) | (pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2]) >>>
        0;
    }
  }

  return words;
}

/** The bounds of the pixels that are not clear: null for none. */
function contentOf(
  pixels: Uint32Array,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, at = y * width; x < width; x++, at++) {
      if (pixels[at] >>> 24) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }

  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** A straight ARGB colour premultiplied, as a transparent store premultiplies one (the player's premultiply). */
function premultiply(argb: number): number {
  const a = argb >>> 24;
  if (a === 255) {
    return argb >>> 0;
  }

  const rb = (Math.imul(argb & 0xff00ff, a) + 0x800080) | 0;
  const g = ((argb >>> 8) & 0xff) * a + 0x80;
  return (
    ((a << 24) |
      (((rb + ((rb >>> 8) & 0xff00ff)) >>> 8) & 0xff00ff) |
      ((g + (g >>> 8)) & 0xff00)) >>>
    0
  );
}
