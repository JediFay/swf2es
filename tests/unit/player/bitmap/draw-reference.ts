// A slow reference for a BitmapData drawn without a layer. Build a full
// supersampled mask, then sample and blend a pixel at a time. Kept separate
// from the player's scanlines, row scratch and native draw kernel.
import { BitmapStore, over } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { colorTransform } from "../../../../packages/player/dist/bitmap/ops.js";
import type { PixelRect } from "../../../../packages/player/dist/bitmap/pixel-rect.js";

export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

export interface ColorTransformValues {
  rMul: number;
  gMul: number;
  bMul: number;
  aMul: number;
  rAdd: number;
  gAdd: number;
  bAdd: number;
  aAdd: number;
}

const MODES = new Set([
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
  "overlay",
  "hardlight",
]);

export function referenceDraw(
  store: BitmapStore,
  source: BitmapStore,
  matrix: Affine,
  ct: ColorTransformValues | null,
  mode: string,
  clip: PixelRect | null,
  smooth: boolean,
  _rows = false,
): void {
  if (!MODES.has(mode)) {
    return;
  }

  const twips = (v: number) => Math.fround(Math.fround(v) / 20);
  const m = {
    a: Math.fround(20 * twips(matrix.a)),
    b: Math.fround(20 * twips(matrix.b)),
    c: Math.fround(20 * twips(matrix.c)),
    d: Math.fround(20 * twips(matrix.d)),
    tx: Math.trunc(matrix.tx * 4) / 4,
    ty: Math.trunc(matrix.ty * 4) / 4,
  };
  if (
    m.a === 1 &&
    m.b === 0 &&
    m.c === 0 &&
    m.d === 1 &&
    Number.isInteger(m.tx) &&
    Number.isInteger(m.ty)
  ) {
    smooth = false;
  }
  const det = m.a * m.d - m.b * m.c;
  const area = store.clip(clip ?? { x: 0, y: 0, width: store.width, height: store.height });
  if (!Number.isFinite(det) || det === 0 || !area) {
    return;
  }

  const even = (x: number) => {
    const n = Math.round(x);
    return n - x === 0.5 && n % 2 !== 0 ? n - 1 : n;
  };
  const outline = [
    [0, 0],
    [source.width, 0],
    [source.width, source.height],
    [0, source.height],
  ].map(([x, y]) => [
    even(
      Math.fround(Math.fround(80 * twips(matrix.a) * x) + Math.fround(80 * twips(matrix.c) * y)),
    ) +
      4 * m.tx,
    even(
      Math.fround(Math.fround(80 * twips(matrix.b) * x) + Math.fround(80 * twips(matrix.d) * y)),
    ) +
      4 * m.ty,
  ]);

  // Colour in a 4x supersampled mask, then count samples, including on
  // scanlines that cross a vertex exactly.
  const mask = new Uint8Array(area.width * area.height);
  const boundaries = new Uint8Array(mask.length);
  for (let j = 0; j < area.height * 4; j++) {
    const y = area.y * 4 + j;
    const crossings: number[] = [];
    for (const [k, [x1, y1]] of outline.entries()) {
      const [x2, y2] = outline[(k + 1) % 4];
      if (Math.min(y1, y2) <= y && y < Math.max(y1, y2)) {
        const from = y1 < y2 ? x1 : x2;
        const to = y1 < y2 ? x2 : x1;
        const step = Math.fround((to - from) / Math.abs(y1 - y2));
        crossings.push(even(Math.fround(from + Math.fround((y - Math.min(y1, y2)) * step))));
      }
    }

    if (Math.min(...crossings) < Math.max(...crossings)) {
      for (const point of crossings) {
        const col = Math.floor(point / 4) - area.x;
        if (col >= 0 && col < area.width) {
          // A crossing inside a pixel leaves a pending sample.
          boundaries[(j >> 2) * area.width + col] |= point % 4 === 0 ? 1 : 2;
        }
      }
    }

    for (let i = 0; i < area.width * 4; i++) {
      const x = area.x * 4 + i;
      if (x >= Math.min(...crossings) && x < Math.max(...crossings)) {
        mask[(j >> 2) * area.width + (i >> 2)]++;
      }
    }
  }

  const axis = (p: number, q: number) => {
    const stepX = even(p * 65536);
    const stepY = even(q * 65536);
    const half = even(Math.sqrt(stepX ** 2 + stepY ** 2) * 0.5);
    const t = even(-(p * m.tx + q * m.ty) * 65536) + Math.min(0, stepX, stepY) + half;
    return {
      value: (x: number, y: number) => (stepX * x + stepY * y + t) / 65536,
      step: Math.max(Math.abs(stepX), Math.abs(stepY)) / 65536,
    };
  };
  const u = axis(m.d / det, -m.c / det);
  const v = axis(-m.b / det, m.a / det);
  const into = store.pixels;
  const from = source.readable;
  const direct =
    !source.transparent &&
    mode === "normal" &&
    (!ct || (Math.trunc(ct.aMul * 256) >= 256 && Math.trunc(ct.aAdd) >= 0));
  const channels = ct ? new BitmapStore(16, 1, source.transparent, 0) : null;
  const row: number[] = [];
  const flush = () => {
    for (let k = 0; k < row.length; k += 2) {
      into[row[k]] = row[k + 1];
    }
    row.length = 0;
  };
  for (let y = area.y; y < area.y + area.height; y++) {
    row.length = 0;
    const samples = Array.from({ length: area.width }, (_, k) => {
      const sx = u.value(area.x + k, y);
      const sy = v.value(area.x + k, y);
      const hits = mask[(y - area.y) * area.width + k];
      const inside =
        hits === 16 &&
        sx >= (smooth ? 1.5 : 0) &&
        sy >= (smooth ? 1.5 : 0) &&
        sx < source.width - (smooth ? 0.5 : 0) &&
        sy < source.height - (smooth ? 0.5 : 0);
      return { sx, sy, hits, inside, pair: false, wide: false };
    });

    let prior = -1;
    let value = 0;
    const first = samples.findIndex((p) => p.hits === 16);
    for (let i = 0; i + 3 < samples.length; i++) {
      if (!direct && (i - first) % 256 > 252) {
        continue;
      }

      const four = samples.slice(i, i + 4);
      if (four.every((p) => p.inside)) {
        for (const item of four) {
          item.pair = true;
        }

        i += 3;
      }
    }

    if (ct && first >= 0) {
      for (let pos = first; pos < samples.length; pos += 256) {
        const groups = samples.slice(pos, pos + 256).filter((entry) => entry.inside);
        if (groups.length >= 16) {
          for (let i = 0; i < groups.length - (groups.length % 4); i++) {
            groups[i].wide = true;
          }
        }
      }
    }

    const order = [...samples.keys()];
    if (direct && source === store) {
      // Write the clamped texels, starting at each end, before the middle.
      const begin = samples.findIndex((s) => s.inside);
      if (begin >= 0) {
        const last = samples.map((s) => s.inside).lastIndexOf(true);
        const end = samples.map((s) => s.hits).lastIndexOf(16);
        const right = order.splice(last + 1, end - last);
        order.splice(begin, 0, ...right.reverse());
      }
    }

    for (const k of order) {
      const { sx, sy, hits, inside, pair, wide } = samples[k];
      if (!hits) {
        continue;
      }

      const horizontal = even((65536 * m.b) / det) === 0;
      const turned = !horizontal || even((65536 * m.c) / det) !== 0;
      const edge = boundaries[(y - area.y) * area.width + k];
      if (
        (direct && k > 0 && hits < 16 && samples[k - 1].hits === 16) ||
        ((!direct || hits < 16) && turned && edge)
      ) {
        flush();
      }
      const x = area.x + k;
      let p = nearest(source, from, sx, sy);
      if (smooth) {
        p =
          !inside && (u.step > 1 || v.step > 1)
            ? reduce(source, from, sx - 0.5, sy - 0.5, u.step, v.step, direct)
            : bilinear(source, from, sx - 0.5, sy - 0.5, pair, horizontal);
      }

      if (ct && channels) {
        // Use the independently tested pixel operation on a run of
        // one or sixteen to select the same arithmetic for this texel.
        channels.pixels[0] = p;
        colorTransform(channels, { x: 0, y: 0, width: wide ? 16 : 1, height: 1 }, ct);
        p = channels.readable[0];
      }

      const i = y * store.width + x;
      let out = mode === "normal" || mode === "layer" ? over(p, into[i]) : blend(mode, p, into[i]);
      if (hits < 16) {
        out = over(scaleBy(mode === "normal" ? p : out, hits / 16), into[i]);
      }

      if (!store.transparent) {
        out |= 0xff000000;
      }

      if (source === store && edge & 2) {
        if (prior >= 0) {
          into[prior] = value;
        }

        prior = i;
        value = out;
        continue;
      }

      row.push(i, out);
      if (direct && !smooth && (!inside || (!ct && !horizontal)) && hits === 16) {
        flush();
      }

      if (direct && smooth && hits === 16 && source === store) {
        // An opaque draw writes two samples at a time horizontally,
        // four at a time on a slope. Each tail sample sees the last.
        const buffered = ct ? inside : pair && row.length < (horizontal ? 4 : 8);
        if (!buffered) {
          flush();
        }
      }
    }

    flush();
    if (prior >= 0) {
      into[prior] = value;
    }
  }
}

function nearest(source: BitmapStore, from: Uint32Array, x: number, y: number): number {
  const px = Math.min(source.width - 1, Math.max(0, Math.floor(x)));
  const py = Math.min(source.height - 1, Math.max(0, Math.floor(y)));
  return from[py * source.width + px];
}

function reduce(
  store: BitmapStore,
  from: Uint32Array,
  x: number,
  y: number,
  w: number,
  h: number,
  direct: boolean,
): number {
  const wOf = (i: number, start: number, end: number) => {
    if (i === Math.floor(start)) {
      return 255 - Math.floor((start - i) * 256);
    }
    return i === Math.floor(end) ? Math.floor((end - i) * 256) : 256;
  };
  let total = 0;
  const sum = [0, 0, 0, 0];
  for (let j = Math.max(0, Math.floor(y)); j < Math.min(y + h, store.height); j++) {
    for (let i = Math.max(0, Math.floor(x)); i < Math.min(x + w, store.width); i++) {
      const weight = Math.floor((wOf(i, x, x + w) * wOf(j, y, y + h)) / 256);
      const p = from[j * store.width + i];
      total += weight;
      for (let k = 0; k < 4; k++) {
        sum[k] += ((p >>> (8 * k)) & 255) * weight;
      }
    }
  }
  if (!total) {
    return nearest(store, from, x, y);
  }
  const scale = Math.floor(2 ** 24 / total) / 2 ** 24;
  if (direct) {
    sum[3] = 0;
  }
  return sum.reduce((v, n, k) => v + Math.floor(n * scale) * 256 ** k, direct ? 0xff000000 : 0);
}

function bilinear(
  source: BitmapStore,
  from: Uint32Array,
  x: number,
  y: number,
  pair: boolean,
  aligned: boolean,
): number {
  const [a, b, c, d] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ].map(([i, j]) => nearest(source, from, x + i, y + j));
  const u = Math.floor((x - Math.floor(x)) * 256) / 256;
  const v = Math.floor((y - Math.floor(y)) * 256) / 256;
  const mix = (p: number, q: number, t: number) => Math.floor(p + (q - p) * t);
  const s = Math.floor(256 * (1 - u) * (1 - v));
  const t = Math.floor(256 * u * (1 - v));
  const r = Math.floor(256 * (1 - u) * v);
  let out = 0;
  for (let shift = 0; shift < 32; shift += 8) {
    const [p, q, h, k] = [a, b, c, d].map((pixel) => (pixel >>> shift) & 255);
    let g = Math.floor((p * s + q * t + h * r + k * (256 - s - t - r)) / 256);
    if (pair) {
      g = aligned ? mix(mix(p, h, v), mix(q, k, v), u) : mix(mix(p, q, u), mix(h, k, u), v);
    }

    out |= g << shift;
  }

  return out >>> 0;
}

function scaleBy(p: number, f: number): number {
  let out = 0;
  for (const shift of [24, 16, 8, 0]) {
    out |= Math.floor(((p >>> shift) & 0xff) * f) << shift;
  }

  return out >>> 0;
}

function blend(mode: string, s: number, d: number): number {
  const sa = s >>> 24;
  const da = d >>> 24;
  const channel = (shift: number) => {
    const cs = (s >>> shift) & 0xff;
    const cd = (d >>> shift) & 0xff;
    const sum = (cs + cd) * 255;
    const x = cs * da;
    const y = cd * sa;
    const product = cs * cd;
    let v: number;
    switch (mode) {
      case "multiply":
        v = sum - x - y + product;
        break;
      case "screen":
        v = sum - product;
        break;
      case "lighten":
        v = sum - Math.min(x, y);
        break;
      case "darken":
        v = sum - Math.max(x, y);
        break;
      case "difference":
        v = sum - 2 * Math.min(x, y);
        break;
      case "add":
        return Math.min(255, cs + cd);
      case "subtract":
        return Math.max(0, cd - cs);
      case "invert":
        v = 255 * sa + cd * (255 - 2 * sa);
        break;
      default: {
        const high = mode === "overlay" ? cd > da / 2 : cs > sa / 2;
        v = high ? sum + x + y - sa * da - 2 * product - 1 : sum - x - y + 2 * product;
        break;
      }
    }

    return Math.max(0, Math.min(255, Math.floor(v / 255)));
  };
  const a =
    mode === "add" || mode === "subtract"
      ? Math.min(255, sa + da)
      : sa + da - Math.ceil((sa * da) / 255);
  return ((a << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)) >>> 0;
}

/** A store of its own with `pixels`, premultiplied already. */
export function storeOf(
  width: number,
  height: number,
  transparent: boolean,
  pixels: ArrayLike<number>,
): BitmapStore {
  const store = new BitmapStore(width, height, transparent, 0);
  store.pixels.set(pixels);
  return store;
}
