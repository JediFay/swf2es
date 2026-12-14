// Draw treats the source as a row of sampled pixels and applies the
// same colour arithmetic as BitmapData.colorTransform. Complete groups
// of four use the vector path once a run reaches sixteen pixels.
import type { ColorTransformValues } from "./composite.js";
import { coefficient } from "./ops.js";

export interface PreparedColorTransform extends ColorTransformValues {
  scale: number;
  straight: boolean;
  snapshot: boolean;
}

export function prepareColorTransform(
  ct: ColorTransformValues,
  opaque: boolean,
  snapshot: boolean,
): PreparedColorTransform {
  const narrow = snapshot ? Math.trunc : coefficient;
  const rMul = narrow(ct.rMul * 256);
  const gMul = narrow(ct.gMul * 256);
  const bMul = narrow(ct.bMul * 256);
  const aMul = narrow(ct.aMul * 256);
  const rAdd = narrow(ct.rAdd);
  const gAdd = narrow(ct.gAdd);
  const bAdd = narrow(ct.bAdd);
  const aAdd = narrow(ct.aAdd);
  const scale =
    rMul === 256 &&
    gMul === 256 &&
    bMul === 256 &&
    rAdd === 0 &&
    gAdd === 0 &&
    bAdd === 0 &&
    aAdd === 0
      ? Math.max(0, Math.min(256, aMul))
      : -1;

  return {
    rMul,
    gMul,
    bMul,
    aMul,
    rAdd,
    gAdd,
    bAdd,
    aAdd,
    scale: snapshot ? -1 : scale,
    snapshot,
    straight: opaque && aMul >= 256 && aAdd >= 0,
  };
}

// As pixels.zig's transform_reciprocal. The x64 reference approximates
// the reciprocal even for a fully opaque texel.
const reciprocal = new Float32Array([
  0, 253.96875, 127.234375, 84.875, 63.6796875, 50.9609375, 42.4765625, 36.40625, 31.85546875,
  28.3203125, 25.48828125, 23.171875, 21.24609375, 19.609375, 18.2109375, 16.9921875, 15.9296875,
  14.994140625, 14.162109375, 13.41796875, 12.74609375, 12.140625, 11.587890625, 11.0859375,
  10.623046875, 10.197265625, 9.806640625, 9.443359375, 9.10546875, 8.79296875, 8.498046875,
  8.224609375, 7.966796875, 7.7255859375, 7.4990234375, 7.2841796875, 7.08203125, 6.890625,
  6.7099609375, 6.537109375, 6.375, 6.21875, 6.0712890625, 5.9296875, 5.794921875, 5.666015625,
  5.5439453125, 5.4248046875, 5.3125, 5.203125, 5.099609375, 4.9990234375, 4.904296875, 4.810546875,
  4.72265625, 4.6357421875, 4.5537109375, 4.47265625, 4.396484375, 4.3212890625, 4.25, 4.1796875,
  4.1123046875, 4.046875, 3.9833984375, 3.9228515625, 3.86376953125, 3.8056640625, 3.74951171875,
  3.69580078125, 3.64306640625, 3.59130859375, 3.541015625, 3.49267578125, 3.44580078125,
  3.39990234375, 3.35498046875, 3.3115234375, 3.26904296875, 3.2275390625, 3.1875, 3.1484375,
  3.1103515625, 3.07177734375, 3.03564453125, 3, 2.96533203125, 2.9306640625, 2.8974609375,
  2.865234375, 2.83349609375, 2.80224609375, 2.77197265625, 2.7421875, 2.712890625, 2.68408203125,
  2.65625, 2.62890625, 2.60205078125, 2.5751953125, 2.5498046875, 2.52490234375, 2.5, 2.4755859375,
  2.4521484375, 2.4287109375, 2.40576171875, 2.3828125, 2.361328125, 2.33984375, 2.318359375,
  2.29736328125, 2.27685546875, 2.2568359375, 2.23681640625, 2.21728515625, 2.1982421875,
  2.17919921875, 2.16064453125, 2.142578125, 2.125, 2.107421875, 2.09033203125, 2.07275390625,
  2.05615234375, 2.0400390625, 2.02392578125, 2.0078125, 1.99169921875, 1.976318359375,
  1.96142578125, 1.946533203125, 1.931884765625, 1.91748046875, 1.9033203125, 1.888671875,
  1.874755859375, 1.861328125, 1.847900390625, 1.834716796875, 1.821533203125, 1.808837890625,
  1.796142578125, 1.783203125, 1.7705078125, 1.75830078125, 1.746337890625, 1.734619140625,
  1.722900390625, 1.71142578125, 1.7001953125, 1.688720703125, 1.677490234375, 1.66650390625,
  1.65576171875, 1.64501953125, 1.634521484375, 1.624267578125, 1.614013671875, 1.603759765625,
  1.59375, 1.583984375, 1.57421875, 1.564697265625, 1.55517578125, 1.545654296875, 1.536376953125,
  1.52685546875, 1.517822265625, 1.5087890625, 1.5, 1.4912109375, 1.482666015625, 1.47412109375,
  1.465576171875, 1.45703125, 1.44873046875, 1.440673828125, 1.4326171875, 1.424560546875,
  1.416748046875, 1.408935546875, 1.4013671875, 1.393310546875, 1.385986328125, 1.37841796875,
  1.37109375, 1.36376953125, 1.3564453125, 1.349365234375, 1.34228515625, 1.3349609375, 1.328125,
  1.321044921875, 1.314453125, 1.3076171875, 1.301025390625, 1.29443359375, 1.287841796875, 1.28125,
  1.27490234375, 1.2685546875, 1.262451171875, 1.256103515625, 1.25, 1.243896484375, 1.238037109375,
  1.231689453125, 1.22607421875, 1.22021484375, 1.21435546875, 1.208740234375, 1.202880859375,
  1.197265625, 1.191650390625, 1.18603515625, 1.1806640625, 1.17529296875, 1.169921875,
  1.16455078125, 1.1591796875, 1.154052734375, 1.14892578125, 1.143310546875, 1.138427734375,
  1.13330078125, 1.12841796875, 1.12353515625, 1.118408203125, 1.113525390625, 1.10888671875,
  1.103759765625, 1.09912109375, 1.09423828125, 1.089599609375, 1.0849609375, 1.080322265625,
  1.075927734375, 1.0712890625, 1.06689453125, 1.0625, 1.05810546875, 1.0537109375, 1.049560546875,
  1.045166015625, 1.041015625, 1.03662109375, 1.0322265625, 1.028076171875, 1.02392578125,
  1.02001953125, 1.015869140625, 1.011962890625, 1.0078125, 1.00390625, 0.999755859375,
]);

function byte(n: number): number {
  return Math.max(0, Math.min(255, n));
}

function component(v: number, inv: number, mul: number, add: number, opacity: number): number {
  const c = byte(Math.fround(Math.fround(Math.fround(v * inv) * (mul / 256)) + add));

  return Math.trunc(Math.fround(c * opacity));
}

function fixed(v: number, inv: number, mul: number, add: number, opacity: number): number {
  const c = ((v * inv) >>> 8) & 255;

  return (byte(Math.floor((c * mul) / 256) + add) * opacity) >>> 8;
}

// A display object arrives as a rasterised layer. The bitmap sampler's
// approximate reciprocal darkens even a channel with no tint on that layer.
function tint(v: number, alpha: number, mul: number, add: number, out: number): number {
  const c = Math.min(255, Math.floor((v * 255) / alpha));

  return (byte(Math.floor((c * mul) / 256) + add) * (out + 1)) >>> 8;
}

export function transformed(p: number, ct: PreparedColorTransform, wide: boolean): number {
  if (ct.scale >= 0) {
    const rb = (p & 0x00ff00ff) * ct.scale;
    const ag = ((p >>> 8) & 0x00ff00ff) * ct.scale;
    return ((rb >>> 8) & 0x00ff00ff) | (ag & 0xff00ff00);
  }

  const a0 = p >>> 24;
  if (!a0 && !ct.straight) {
    return 0;
  }

  const a = byte((a0 * ct.aMul) / 256 + ct.aAdd);
  const r = (p >>> 16) & 255;
  const g = (p >>> 8) & 255;
  const b = p & 255;
  if (ct.snapshot) {
    const out = Math.floor(a);

    return (
      ((out << 24) |
        (tint(r, a0, ct.rMul, ct.rAdd, out) << 16) |
        (tint(g, a0, ct.gMul, ct.gAdd, out) << 8) |
        tint(b, a0, ct.bMul, ct.bAdd, out)) >>>
      0
    );
  }

  if (wide) {
    const inv = ct.straight ? 1 : reciprocal[a0];
    const opacity = ct.straight ? 1 : Math.fround(a * Math.fround(1 / 255));

    return (
      ((a << 24) |
        (component(r, inv, ct.rMul, ct.rAdd, opacity) << 16) |
        (component(g, inv, ct.gMul, ct.gAdd, opacity) << 8) |
        component(b, inv, ct.bMul, ct.bAdd, opacity)) >>>
      0
    );
  }

  const inv = ct.straight ? 256 : Math.floor(65280 / a0);
  const opacity = ct.straight ? 256 : Math.floor(a) + 1;

  return (
    (((a0 === 0 ? 0 : a) << 24) |
      (fixed(r, inv, ct.rMul, ct.rAdd, opacity) << 16) |
      (fixed(g, inv, ct.gMul, ct.gAdd, opacity) << 8) |
      fixed(b, inv, ct.bMul, ct.bAdd, opacity)) >>>
    0
  );
}
