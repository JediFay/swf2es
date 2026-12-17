// BitmapData.draw of a display object through a colour transform, drawn
// tinted where it is drawn (RenderView.drawTinted), against the snapshot the
// player tinted on the CPU before: the same bytes, on the GPU with nothing
// read back, and on the CPU, the pixels kept for reuse among them. Random
// sources, matrices, tints and destinations, opaque ones too; tints past
// what the GPU's whole numbers hold fall back to the snapshot.
//
//   node tests/player/tinted-draws.ts [cases, 300] [seed, 1] [--gpu]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

const gpu = process.argv.includes("--gpu");
const [cases = 300, seed = 1] = process.argv
  .slice(2)
  .filter((a) => a !== "--gpu")
  .map(Number);

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<string>(`(async () => {
    const { RenderView } = await import("@swf2es/player/scene");
    const { BitmapObject } = await import("/player/display/bitmapobject.js");
    const { BitmapStore } = await import("/player/bitmap/bitmap.js");
    const { drawDisplayObject } = await import("/player/bitmap/draw.js");
    const { Container } = await import("/player/display/container.js");
    const { ShapeObject } = await import("/player/display/shapeobject.js");
    const assert = (ok, message) => {
      if (!ok) {
        throw new Error(message);
      }
    };
    let state = ${seed} >>> 0 || 1;
    const random = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
    const below = (n) => Math.floor(random() * n);
    const pick = (...values) => values[below(values.length)];
    const premultiplied = (opaque) => {
      const a = opaque ? 255 : pick(0, 255, 1, below(256), below(256));
      const c = () => (a ? below(a + 1) : 0);
      return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
    };
    const pixels = (width, height, opaque) =>
      Uint32Array.from({ length: width * height }, () => premultiplied(opaque));
    const tint = () => {
      const mul = () => pick(1, 0, 0.5, random() * 2, random() * 4 - 1.5, 1.2);
      const add = () => pick(0, 0, below(511) - 255, random() * 600 - 300);
      const ct = {
        rMul: mul(), gMul: mul(), bMul: mul(), aMul: pick(1, 0.4, random() * 1.5),
        rAdd: add(), gAdd: add(), bAdd: add(), aAdd: pick(0, 0, below(256) - 128),
      };
      // Past what the GPU's whole numbers hold: drawn by the snapshot.
      if (below(20) === 0) {
        ct.gMul = pick(1e7, -3e6);
      }
      return ct;
    };
    const matrix = () => {
      const angle = pick(0, 0, random() * Math.PI * 2);
      const scale = pick(1, 0.5 + random() * 1.5);
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;
      return { a: cos, b: sin, c: -sin, d: cos, tx: random() * 24 - 4, ty: random() * 24 - 4 };
    };
    // Vector art, which the CPU's draws keep (SnapshotCache): a polygon of a translucent colour.
    const shape = () => {
      const points = Array.from({ length: 3 + below(4) }, () => [random() * 16, random() * 16]);
      const contour = [1, ...points[0]];
      for (const p of [...points.slice(1), points[0]]) {
        contour.push(2, ...p);
      }
      const xs = points.map((p) => p[0]);
      const ys = points.map((p) => p[1]);
      const bounds = {
        xMin: Math.min(...xs) * 20, yMin: Math.min(...ys) * 20,
        xMax: Math.max(...xs) * 20, yMax: Math.max(...ys) * 20,
      };
      const color = ((pick(255, 255, 128, 1 + below(255)) << 24) | below(1 << 24)) >>> 0;
      const leaf = new ShapeObject({
        type: "shape",
        id: 1,
        shape: { bounds, edgeBounds: null },
        layers: [{
          fills: [{ fill: { type: "solid", color }, contours: [contour], winding: "evenOdd" }],
          strokes: [],
        }],
      });
      const root = new Container();
      root.addChildAt(leaf, 0);
      return root;
    };
    const copy = (s) => new BitmapStore(s.width, s.height, s.transparent, 0, s.readable.slice());
    // The drawer the player had: no drawTinted, so a tinted draw is a snapshot tinted on the CPU.
    const untinted = (view) => ({
      snapshot: (...args) => view.snapshot(...args),
      drawInto: (...args) => view.drawInto(...args),
    });
    const differs = (a, b) => {
      const x = a.readable;
      const y = b.readable;
      for (let i = 0; i < x.length; i++) {
        if (x[i] !== y[i]) {
          return "pixel " + i + ": " + x[i].toString(16) + " against " + y[i].toString(16);
        }
      }
      return null;
    };
    const one = () => {
      const width = 3 + below(14);
      const height = 3 + below(14);
      const source = new BitmapStore(width, height, true, 0, pixels(width, height, false));
      const opaque = below(4) === 0;
      const size = 8 + below(24);
      const destination = new BitmapStore(size, size, !opaque, 0, pixels(size, size, opaque));
      return {
        o: below(2) ? shape() : new BitmapObject(source),
        m: matrix(),
        ct: tint(),
        destination,
        samples: pick(1, 2, 4),
      };
    };

    // On the GPU: what the snapshot's tint gives, with nothing read back.
    const gpu = new RenderView({ width: 64, height: 64, drawer: "gpu", checked: false });
    const gl = gpu.gl;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
    const readPixels = gl.readPixels.bind(gl);
    let reads = 0;
    gl.readPixels = (...args) => {
      reads++;
      return readPixels(...args);
    };
    let onGpu = 0;
    let refused = 0;
    try {
      for (let i = 0; i < ${cases}; i++) {
        const { o, m, ct, destination, samples } = one();
        const fits = Math.abs(ct.gMul) < 1e6;
        const actual = copy(destination);
        const expected = copy(destination);
        reads = 0;
        drawDisplayObject(gpu, actual, o, m, ct, "normal", null, samples);
        const drawnReads = reads;
        const kept = actual.newerOnGpu;
        drawDisplayObject(untinted(gpu), expected, o, m, ct, "normal", null, samples);
        const wrong = differs(actual, expected);
        assert(!wrong, "GPU case " + i + ": " + wrong + " " + JSON.stringify({ m, ct, samples, opaque: !destination.transparent }));
        if (fits && kept) {
          assert(drawnReads === 0, "GPU case " + i + " read back " + drawnReads + " times");
          onGpu++;
        } else if (!fits) {
          assert(!kept, "GPU case " + i + " drew a tint past the limit on the GPU");
          refused++;
        }
      }
    } finally {
      gpu.destroy();
    }
    assert(onGpu > ${cases} / 2, "few draws stayed on the GPU: " + onGpu);
    assert(refused > 0, "no tint past the limit");

    // On the CPU, each draw timed as slow enough to keep: the same object drawn again under
    // other tints is tinted from the pixels kept, as the snapshot it replaced was.
    const auto = new RenderView({ width: 64, height: 64, drawer: "auto", checked: false });
    assert(await auto.drawerReady, "no automatic drawer");
    const now = performance.now.bind(performance);
    let skew = 0;
    performance.now = () => now() + (skew += 2);
    try {
      const choice = auto.paints.choice;
      choice.prefers = () => true;
      for (let i = 0; i < ${cases} / 4; i++) {
        const { m, destination, samples } = one();
        const o = shape();
        for (let k = 0; k < 3; k++) {
          const ct = tint();
          const actual = copy(destination);
          const expected = copy(destination);
          drawDisplayObject(auto, actual, o, m, ct, "normal", null, samples);
          assert(!actual.newerOnGpu, "CPU case " + i + " drew on the GPU");
          drawDisplayObject(untinted(auto), expected, o, m, ct, "normal", null, samples);
          const wrong = differs(actual, expected);
          assert(!wrong, "CPU case " + i + "." + k + ": " + wrong + " " + JSON.stringify({ m, ct, samples }));
        }
      }
      assert(auto.drawerCounts.reused > 0, "kept no tinted draw's pixels");
      return JSON.stringify({ onGpu, refused, reused: auto.drawerCounts.reused, renderer });
    } finally {
      performance.now = now;
      auto.destroy();
    }
  })()`),
  gpu,
);

assert.equal(exception, null, exception ?? "browser exception");
const counts = JSON.parse(value as string);
console.log(
  `${counts.renderer}: tinted draws: ${counts.onGpu} on the GPU unread, ${counts.refused} past the limit, ` +
    `${counts.reused} reused on the CPU, all as the snapshot tinted them`,
);
