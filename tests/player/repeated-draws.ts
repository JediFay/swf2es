// BitmapData.draw of one display object again and again, as a game stamps a
// tile into its bitmaps: from the second draw on the CPU, the pixels kept
// from drawing it alone are composited in its place (drawStore, scene/store-draws.ts).
// Each draw against a view that keeps nothing, byte for byte: random vector
// art, matrices, sample counts and destinations, opaque ones too, and draws
// that move or change between repeats.
//
//   node tests/player/repeated-draws.ts [cases, 200] [seed, 1]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

const [cases = 200, seed = 1] = process.argv.slice(2).map(Number);

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const { RenderView } = await import("@swf2es/player/scene");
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
    const matrix = () => {
      const angle = pick(0, 0, random() * Math.PI * 2);
      const scale = pick(1, 0.5 + random() * 1.5);
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;
      return { a: cos, b: sin, c: -sin, d: cos, tx: pick(0, random() * 24 - 4), ty: random() * 24 - 4 };
    };
    const leaf = () => {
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
      return new ShapeObject({
        type: "shape",
        id: 1,
        shape: { bounds, edgeBounds: null },
        layers: [{
          fills: [{ fill: { type: "solid", color }, contours: [contour], winding: "evenOdd" }],
          strokes: [],
        }],
      });
    };
    const shape = () => {
      const root = new Container();
      for (let k = 1 + below(3); k > 0; k--) {
        root.addChildAt(leaf(), 0);
      }
      return root;
    };
    const copy = (s) => new BitmapStore(s.width, s.height, s.transparent, 0, s.readable.slice());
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
    const view = async (keeps) => {
      const v = new RenderView({ width: 64, height: 64, drawer: "auto", checked: false });
      assert(await v.drawerReady, "no automatic drawer");
      // Every draw on the CPU, where draws are kept.
      v.paints.choice.prefers = () => true;
      if (!keeps) {
        // Nothing kept, so every draw is rasterized straight into the store.
        v.paints.choice.cache.get = () => null;
        v.paints.choice.cache.save = () => {};
        v.paints.choice.cache.keeps = () => false;
      }
      return v;
    };

    const keeping = await view(true);
    const plain = await view(false);
    try {
      for (let i = 0; i < ${cases}; i++) {
        const o = shape();
        let m = matrix();
        const samples = pick(1, 2, 4);
        const opaque = below(4) === 0;
        const size = 8 + below(24);
        const destination = new BitmapStore(size, size, !opaque, 0, pixels(size, size, opaque));
        const actual = copy(destination);
        const expected = copy(destination);
        for (let k = 0; k < 6; k++) {
          // Now and then the draw moves, or the art changes, which must not be reused.
          switch (below(8)) {
            case 0:
              m = matrix();
              break;
            case 1:
              o.children[0].setVisible(!o.children[0].visible);
              break;
            case 2:
              o.children[0].setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: 1 + below(4), ty: 0 });
              break;
          }
          drawDisplayObject(keeping, actual, o, m, null, "normal", null, samples);
          assert(!actual.newerOnGpu, "case " + i + " drew on the GPU");
          drawDisplayObject(plain, expected, o, m, null, "normal", null, samples);
          const wrong = differs(actual, expected);
          assert(!wrong, "case " + i + "." + k + ": " + wrong + " " + JSON.stringify({ m, samples, opaque }));
        }
      }
      // A store whose texture is current is left to the drawer's choice: composited from kept
      // pixels on the CPU, it would be uploaded again whole.
      {
        const o = shape();
        const m = { a: 1, b: 0, c: 0, d: 1, tx: 2, ty: 3 };
        const shown = new BitmapStore(32, 32, true, 0);
        for (let k = 0; k < 3; k++) {
          drawDisplayObject(keeping, shown, o, m, null, "normal", null, 2);
        }
        const before = keeping.drawerCounts.reused;
        assert(before > 0, "the shown store's draws were not reused before its upload");
        keeping.paints.storeTexture(shown);
        drawDisplayObject(keeping, shown, o, m, null, "normal", null, 2);
        assert(keeping.drawerCounts.reused === before, "reused into a store whose texture is current");
      }
      // A tile stamped into a fresh bitmap each time, which reuse would refuse, is never kept.
      {
        const o = shape();
        const m = { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 1 };
        const cache = keeping.paints.choice.cache;
        const save = cache.save;
        let saves = 0;
        cache.save = (...args) => {
          saves++;
          return save.apply(cache, args);
        };
        try {
          for (let k = 0; k < 4; k++) {
            drawDisplayObject(keeping, new BitmapStore(24, 24, true, 0), o, m, null, "normal", null, 2);
          }
        } finally {
          cache.save = save;
        }
        assert(saves === 0, "kept " + saves + " draws into fresh bitmaps");
      }
      const reused = keeping.drawerCounts.reused;
      assert(reused > ${cases}, "few repeated draws reused: " + reused);
      assert(plain.drawerCounts.reused === 0, "the plain view reused");
      return JSON.stringify({ reused, cpu: keeping.drawerCounts.cpu });
    } finally {
      keeping.destroy();
      plain.destroy();
    }
  })()`),
);

assert.equal(exception, null, exception ?? "browser exception");
const counts = JSON.parse(value as string);
console.log(
  `repeated draws: ${counts.reused} composited from kept pixels, ${counts.cpu} drawn, ` +
    `all as drawn alone`,
);
