// BitmapData.draw of one display object again and again, as a game stamps a
// tile into its bitmaps: from the second draw on the CPU, the pixels kept
// from drawing it alone are composited in its place (drawStore, scene/store-draws.ts).
// Each draw against a view that keeps nothing, byte for byte: random vector
// art, matrices, sample counts and destinations, opaque ones too, and draws
// that move or change between repeats. Then the same in the other blend modes
// (scene/stamps.ts), whose draws the automatic drawer leaves on WebGL but where
// an object is stamped many times a frame, held by counts of what drew them.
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
    const { BitmapObject } = await import("/player/display/bitmapobject.js");
    const { ShapeObject } = await import("/player/display/shapeobject.js");
    const MODES = ["layer", "multiply", "screen", "lighten", "darken", "difference", "add",
      "subtract", "invert", "alpha", "erase", "overlay", "hardlight"];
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
    const leaf = (whole = false) => {
      const place = whole ? () => below(17) : () => random() * 16;
      const points = Array.from({ length: 3 + below(4) }, () => [place(), place()]);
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

    // Stamps in a blend mode: the automatic drawer beside a GPU, against snapshots composited anew.
    const stamped = async () => {
      const v = new RenderView({ width: 64, height: 64, drawer: "auto", checked: false });
      const anew = new RenderView({ width: 64, height: 64, drawer: "auto", checked: false });
      assert((await v.drawerReady) && (await anew.drawerReady), "no automatic drawer");
      const { choice } = v.paints;
      choice.software = false;
      anew.paints.choice.stamps.take = () => null;
      anew.paints.choice.cache.get = () => null;
      const { gl } = v;
      const readPixels = gl.readPixels.bind(gl);
      let reads = 0;
      gl.readPixels = (...args) => {
        reads++;
        return readPixels(...args);
      };
      const counts = () => ({ ...v.drawerCounts, reads });
      const since = (a) => {
        const b = counts();
        return { cpu: b.cpu - a.cpu, gpu: b.gpu - a.gpu, reused: b.reused - a.reused, reads: b.reads - a.reads };
      };
      const tint = { rMul: 0.5, gMul: 1, bMul: 1, aMul: 0.7, rAdd: 20, gAdd: 0, bAdd: 0, aAdd: 0 };
      const whole = { x: 0, y: 0, width: 64, height: 64 };
      const at = (tx, ty) => ({ a: 1, b: 0, c: 0, d: 1, tx, ty });
      // Frames of stamps into two bitmaps, compared at the end as that reads them.
      const play = (frames, draws, what) => {
        const stores = [v, anew].map(() => new BitmapStore(64, 64, true, 0));
        const made = [];
        for (let f = 0; f < frames; f++) {
          const before = counts();
          for (const [i, store] of stores.entries()) {
            store.fillRect(whole, 0x40302010 + f);
            for (const [o, m, mode, ct, change] of draws) {
              change?.();
              drawDisplayObject(i ? anew : v, store, o, m, ct, mode, null, 2);
            }
          }
          made.push(since(before));
          v.paints.storeTexture(stores[0]);
          choice.frame();
        }
        const wrong = differs(...stores);
        assert(!wrong, what + ": " + wrong);
        return made;
      };
      const told = (made) => JSON.stringify(made);
      try {
        // At whole pixels off the edges, each draw's rectangle is the same size.
        const tile = () => {
          const root = new Container();
          root.addChildAt(leaf(true), 0);
          return root;
        };
        // An object and a mode for each case, as what was read of others tells the drawer of new ones.
        const times = (n, m, o, mode) => Array.from({ length: n }, (_, i) => [o, m(i), mode, null]);
        const o = tile();
        const apart = (i) => at(2 + (i * 7) % 40, 2 + (i * 5) % 40);

        // Stamped 60 times a frame: from the second frame on, kept pixels and nothing of WebGL's.
        let made = play(6, times(60, apart, o, "add"), "stamps");
        for (const f of made.slice(1)) {
          assert(f.gpu === 0 && f.reads === 0 && f.reused >= 58, "stamps went " + told(made));
        }

        // Five a frame are too few for the upload: WebGL's again.
        made = play(14, times(5, apart, o, "add"), "a few");
        for (const f of made.slice(-4)) {
          assert(f.gpu === 5 && f.reused === 0, "a few went " + told(made));
        }

        // A place of its own for each leaves nothing to keep: WebGL's but for a few tried.
        made = play(16, times(60, (i) => at(i / 3 + i / 64, 3), tile(), "screen"), "moving");
        assert(made.every((f) => f.reused === 0), "moving ones went " + told(made));
        assert(made.slice(-3).every((f) => f.gpu === 60), "moving ones went " + told(made));

        // An object of WebGL's among them each frame: read back for the stamps once, not each time.
        const large = new BitmapObject(new BitmapStore(64, 64, true, 0x30405060));
        made = play(12, [[large, at(0, 0), "screen", null], ...times(40, apart, tile(), "multiply")], "over another");
        const back = made.reduce((sum, f) => sum + f.reads, 0);
        assert(back <= 2, "over another read back " + back + " times: " + told(made));

        // More objects in turn than are kept: a few tried, then WebGL's.
        const many = Array.from({ length: 12 }, tile);
        const turns = Array.from({ length: 60 }, (_, i) => [many[i % 12], apart(i), "difference", null]);
        made = play(6, turns, "many in turn");
        assert(made.slice(-3).every((f) => f.gpu === 60), "many in turn went " + told(made));

        // WebGL's draws in the midst of so many as would pay for one: not read back after each.
        const heap = times(150, apart, tile(), "lighten");
        for (const i of [120, 80, 40]) {
          heap.splice(i, 0, [large, at(0, 0), "screen", null]);
        }
        made = play(12, heap, "others among them");
        const midst = made.reduce((sum, f) => sum + f.reads, 0);
        assert(midst <= 4, "others among them read back " + midst + " times: " + told(made));

        // Every mode, whole and tinted, at any matrix, the art changed under way.
        const seen = v.drawerCounts.reused;
        for (const mode of MODES) {
          for (const ct of [null, tint]) {
            const root = shape();
            const m = matrix();
            const placed = [at(0, 0), at(below(5), 1)];
            const draws = Array.from({ length: 50 }, (_, i) => [
              root, { ...m, tx: m.tx + i % 32, ty: m.ty + i % 9 }, mode, ct,
              i % 30 === 0 ? () => root.children[0].setMatrix(placed[i / 30]) : undefined,
            ]);
            play(3, draws, mode + (ct ? " tinted" : ""));
          }
        }
        const reused = v.drawerCounts.reused - seen;
        assert(reused > MODES.length * 100, "few stamps reused: " + reused);
        return reused;
      } finally {
        v.destroy();
        anew.destroy();
      }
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
      const stamps = await stamped();
      const reused = keeping.drawerCounts.reused;
      assert(reused > ${cases}, "few repeated draws reused: " + reused);
      assert(plain.drawerCounts.reused === 0, "the plain view reused");
      return JSON.stringify({ reused, cpu: keeping.drawerCounts.cpu, stamps });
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
    `${counts.stamps} stamped in blend modes, all as drawn alone`,
);
