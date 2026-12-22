// BitmapData.draw of a display object in a blend mode other than normal,
// composited in the store's texture (RenderView.drawBlended), against the
// snapshot the CPU composites (bitmap/composite.ts): the same bytes, with
// nothing read back. Random sources, smoothed or not, matrices, tints, clips
// and destinations in every mode, opaque ones too; then images of random
// pixels one to one, for each mode's arithmetic; then each formula of the
// shader changed in turn, which those images must notice. Last the automatic
// drawer, which takes a snapshot of what a script reads and leaves on WebGL
// what is only shown, the bytes the same throughout.
//
//   node tests/player/blended-draws.ts [cases, 1300] [seed, 1] [--gpu]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

const gpu = process.argv.includes("--gpu");
const [cases = 1300, seed = 1] = process.argv
  .slice(2)
  .filter((a) => a !== "--gpu")
  .map(Number);

/** A formula changed: what of the shader, what it becomes, and the mode that must then differ. */
const MUTATIONS: [from: string, to: string, mode: string][] = [
  ["(d * (255 - s.a)) / 255", "(d * (255 - s.a) + 127) / 255", "erase"],
  ["s.a == 0 ? d : (d * s.a) / 255", "(d * s.a) / 255", "alpha"],
  ["(d * s.a) / 255", "(d * s.a) >> 8", "alpha"],
  ["min(ivec4(255), s + d)", "min(ivec4(254), s + d)", "add"],
  ["max(ivec3(0), d.rgb - s.rgb)", "abs(d.rgb - s.rgb)", "subtract"],
  ["min(255, s.a + d.a)", "a", "subtract"],
  [
    "((s.rgb + d.rgb) * 255 - s.rgb * d.rgb) / 255",
    "s.rgb + d.rgb - s.rgb * d.rgb / 255",
    "screen",
  ],
  ["(255 - d.rgb) * s.a", "(d.a - d.rgb) * s.a", "invert"],
  ["b = s.rgb * d.rgb;", "b = s.rgb * d.rgb + 1;", "multiply"],
  ["b = max(s.rgb * d.a, d.rgb * s.a)", "b = max(s.rgb, d.rgb) * s.a", "lighten"],
  ["b = min(s.rgb * d.a, d.rgb * s.a)", "b = min(s.rgb, d.rgb) * s.a", "darken"],
  ["b = abs(s.rgb * d.a - d.rgb * s.a)", "b = abs(s.rgb - d.rgb) * s.a", "difference"],
  ["(s.a - s.rgb) - 1)", "(s.a - s.rgb))", "overlay"],
  ["(s.a - s.rgb) - 1)", "(s.a - s.rgb))", "hardlight"],
  ["lessThanEqual(2 * d.rgb, ivec3(d.a))", "lessThanEqual(2 * s.rgb, ivec3(s.a))", "overlay"],
  ["lessThanEqual(2 * d.rgb, ivec3(d.a))", "lessThan(2 * d.rgb, ivec3(d.a))", "overlay"],
  ["lessThanEqual(2 * s.rgb, ivec3(s.a))", "lessThan(2 * s.rgb, ivec3(s.a))", "hardlight"],
  ["s.rgb * (255 - d.a)", "s.rgb * (256 - d.a)", "multiply"],
  ["d.rgb * (255 - s.a)) / 255, 0", "d.rgb * (256 - s.a)) / 255, 0", "darken"],
  ["(s.a * 255 + d.a * (255 - s.a)) / 255", "s.a + ((d.a * (256 - s.a)) >> 8)", "lighten"],
];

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
    const MODES = ["layer", "multiply", "screen", "lighten", "darken", "difference", "add",
      "subtract", "invert", "alpha", "erase", "overlay", "hardlight"];
    const MUTATIONS = ${JSON.stringify(MUTATIONS)};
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
    // One in 16 with colours past its alpha, which setPixels can leave in a store.
    const pixel = (opaque) => {
      const a = opaque ? 255 : pick(0, 255, 1, 128, below(256), below(256), below(256), below(256));
      const most = below(16) ? a : 255;
      const c = () => pick(below(most + 1), below(most + 1), below(most + 1), most, 0, most >> 1);
      return ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
    };
    const pixels = (width, height, opaque) =>
      Uint32Array.from({ length: width * height }, () => pixel(opaque));
    const tint = () => {
      const mul = () => pick(1, 0, 0.5, random() * 2, random() * 4 - 1.5, 1.2);
      const add = () => pick(0, 0, below(511) - 255, random() * 600 - 300);
      return {
        rMul: mul(), gMul: below(20) ? mul() : 1e7, bMul: mul(), aMul: pick(1, 0.4, random() * 1.5),
        rAdd: add(), gAdd: add(), bAdd: add(), aAdd: pick(0, 0, below(256) - 128),
      };
    };
    const matrix = () => {
      const angle = pick(0, 0, random() * Math.PI * 2);
      const scale = pick(1, 0.5 + random() * 1.5);
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;
      const by = pick(0, 1);
      return {
        a: cos, b: sin, c: -sin, d: cos,
        tx: by ? below(24) - 4 : random() * 24 - 4,
        ty: by ? below(24) - 4 : random() * 24 - 4,
      };
    };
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
    const image = (width, height, smoothing) => {
      const o = new BitmapObject(new BitmapStore(width, height, true, 0, pixels(width, height, false)));
      o.smoothing = smoothing;
      return o;
    };
    // Art of one to three parts, one of them blending within it.
    const art = () => {
      const root = new Container();
      const parts = 1 + below(3);
      for (let i = 0; i < parts; i++) {
        const part = below(2) ? shape() : image(3 + below(14), 3 + below(14), below(2) === 1);
        if (i > 0 && below(3) === 0) {
          part.setBlendMode(pick(...MODES));
        }
        root.addChildAt(part, i);
      }
      return root;
    };
    const copy = (s) => new BitmapStore(s.width, s.height, s.transparent, 0, s.readable.slice());
    // A drawer that composites no blend itself, so that each is a snapshot the CPU composites.
    const snapshots = (view) => ({
      snapshot: (...args) => view.snapshot(...args),
      drawInto: (...args) => view.drawInto(...args),
      drawTinted: (...args) => view.drawTinted(...args),
    });
    const differs = (a, b) => {
      if (a.holdsAlpha !== b.holdsAlpha) {
        return "holdsAlpha";
      }
      const x = a.readable;
      const y = b.readable;
      for (let i = 0; i < x.length; i++) {
        if (x[i] !== y[i]) {
          return "pixel " + i + ": " + x[i].toString(16) + " against " + y[i].toString(16);
        }
      }
      return null;
    };
    let reads = 0;
    const watched = (view) => {
      const { gl } = view;
      const readPixels = gl.readPixels.bind(gl);
      gl.readPixels = (...args) => {
        reads++;
        return readPixels(...args);
      };
      return view;
    };
    const options = { width: 64, height: 64, checked: false };
    const still = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    // The view's context lost and given back.
    const loseContext = async (view) => {
      const canvas = view.gl.canvas;
      const told = (event) => new Promise((resolve) => canvas.addEventListener(event, () => setTimeout(resolve, 0), { once: true }));
      const extension = view.gl.getExtension("WEBGL_lose_context");
      const lost = told("webglcontextlost");
      extension.loseContext();
      await lost;
      const restored = told("webglcontextrestored");
      extension.restoreContext();
      await restored;
    };

    const view = watched(new RenderView({ ...options, drawer: "gpu" }));
    const info = view.gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? view.gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
    const counts = { onGpu: {}, kept: 0, clipped: 0, tinted: 0, opaque: 0, holed: 0 };
    for (let i = 0; i < ${cases}; i++) {
      const mode = MODES[i % MODES.length];
      const opaque = below(4) === 0;
      const width = 8 + below(24);
      const height = 8 + below(24);
      const destination = new BitmapStore(width, height, !opaque, 0, pixels(width, height, opaque));
      const o = below(4) ? art() : image(3 + below(14), 3 + below(14), below(2) === 1);
      const m = matrix();
      const ct = below(2) ? tint() : null;
      const clip = below(3) === 0
        ? { x: below(width) - 2, y: below(height) - 2, width: 1 + below(width), height: 1 + below(height) }
        : null;
      const samples = pick(1, 2, 4);
      const actual = copy(destination);
      const expected = copy(destination);
      // An opaque bitmap with a hole: it holds alpha that is not to be seen, which a texture cannot.
      const holed = opaque && below(3) === 0;
      if (holed) {
        const hole = image(width, height, false);
        for (const store of [actual, expected]) {
          drawDisplayObject(snapshots(view), store, hole, still, null, "erase", null, 1);
        }
        assert(actual.holdsAlpha, "case " + i + " holds no alpha");
      }
      const version = actual.version;
      reads = 0;
      drawDisplayObject(view, actual, o, m, ct, mode, clip, samples);
      const onGpu = actual.newerOnGpu;
      const drawnReads = reads;
      drawDisplayObject(snapshots(view), expected, o, m, ct, mode, clip, samples);
      const drew = expected.version > version;
      const what = "case " + i + ", " + mode + " " + JSON.stringify({ m, ct, clip, samples, opaque, holed });
      assert(actual.version === expected.version, what + ": version " + actual.version + " against " + expected.version);
      const wrong = differs(actual, expected);
      assert(!wrong, what + ": " + wrong);
      const refused = holed || (opaque && (mode === "alpha" || mode === "erase")) || (ct && ct.gMul > 1e6);
      assert(onGpu === (drew && !refused), what + ": on the GPU " + onGpu);
      if (onGpu) {
        assert(drawnReads === 0, what + ": read back " + drawnReads + " times");
        counts.onGpu[mode] = (counts.onGpu[mode] ?? 0) + 1;
        counts.clipped += clip ? 1 : 0;
        counts.tinted += ct ? 1 : 0;
        counts.opaque += opaque ? 1 : 0;
      } else if (drew) {
        counts.kept++;
        counts.holed += holed ? 1 : 0;
      }
    }
    for (const mode of MODES) {
      assert(counts.onGpu[mode] > ${cases} / MODES.length / 4, "few in " + mode + " on the GPU: " + counts.onGpu[mode]);
    }

    // Images of random pixels one to one: 65,536 pairs of a source and a destination in each mode.
    const SIDE = 256;
    const from = image(SIDE, SIDE, false);
    const onto = new BitmapStore(SIDE, SIDE, true, 0, pixels(SIDE, SIDE, false));
    const solid = new BitmapStore(SIDE, SIDE, false, 0, pixels(SIDE, SIDE, true));
    const images = (drawer, mode, destination, ct = null) => {
      const store = copy(destination);
      drawDisplayObject(drawer, store, from, still, ct, mode, null, 1);
      return store;
    };
    const half = { rMul: 0.5, gMul: 1.3, bMul: 1, aMul: 0.7, rAdd: 40, gAdd: -20, bAdd: 0, aAdd: 9 };
    const references = {};
    for (const mode of MODES) {
      for (const destination of mode === "alpha" || mode === "erase" ? [onto] : [onto, solid]) {
        for (const ct of [null, half]) {
          const expected = images(snapshots(view), mode, destination, ct);
          const actual = images(view, mode, destination, ct);
          assert(actual.newerOnGpu, mode + " of an image left the GPU");
          const wrong = differs(actual, expected);
          assert(!wrong, mode + " of an image" + (destination === solid ? " onto an opaque one" : "") + ": " + wrong);
          if (destination === onto && !ct) {
            references[mode] = expected;
          }
        }
      }
    }

    // Again in a context given back, whose programs are new.
    await loseContext(view);
    for (const mode of ["normal", ...MODES]) {
      const actual = images(view, mode, onto);
      assert(actual.newerOnGpu, mode + " left the GPU after a lost context");
      const wrong = differs(actual, references[mode] ?? images(snapshots(view), mode, onto));
      assert(!wrong, mode + " after a lost context: " + wrong);
    }
    assert(view.gl.getError() === 0, "a WebGL error after a lost context");
    view.destroy();

    // Each formula changed: the images must tell.
    const proto = WebGL2RenderingContext.prototype;
    const shaderSource = proto.shaderSource;
    let changed = 0;
    for (const [was, is, mode] of MUTATIONS) {
      let found = 0;
      proto.shaderSource = function (shader, source) {
        if (source.includes("uBelow") && source.includes("uMode")) {
          found += source.split(was).length - 1;
          source = source.replace(was, () => is);
        }
        return shaderSource.call(this, shader, source);
      };
      try {
        const mutant = new RenderView({ ...options, drawer: "gpu" });
        const actual = images(mutant, mode, onto);
        assert(actual.newerOnGpu, "a mutant did not draw: " + is);
        const noticed = differs(actual, references[mode]) !== null;
        mutant.destroy();
        assert(found === 1, "found " + found + " times: " + was);
        assert(noticed, mode + " did not notice " + was + " as " + is);
        changed++;
      } finally {
        proto.shaderSource = shaderSource;
      }
    }

    // The automatic drawer: small draws and read are snapshots; shown unread for a while, WebGL again.
    // An image one to one, which the CPU and WebGL draw alike on any machine.
    const auto = watched(new RenderView({ ...options, drawer: "auto" }));
    assert(await auto.drawerReady, "no automatic drawer");
    // As beside a GPU: with SwiftShader every such draw is a snapshot.
    auto.paints.choice.software = false;
    const placed = { ...still, tx: 3, ty: 2 };
    const habit = { read: "", shown: "", fresh: "" };
    let kept = null;
    const draw = (o, mode) => {
      const destination = new BitmapStore(40, 40, true, 0, pixels(40, 40, false));
      const actual = copy(destination);
      const expected = copy(destination);
      drawDisplayObject(auto, actual, o, placed, null, mode, null, 4);
      const where = actual.newerOnGpu ? "g" : "s";
      return { actual, where, check: () => {
        drawDisplayObject(snapshots(auto), expected, o, placed, null, mode, null, 4);
        const wrong = differs(actual, expected);
        assert(!wrong, "automatic " + mode + ": " + wrong);
      } };
    };
    for (const o of [image(30, 30, false), null]) {
      const key = o ? "read" : "fresh";
      for (let i = 0; i < 8; i++) {
        const { where, check } = draw(o ?? image(30, 30, false), o ? "screen" : "add");
        habit[key] += where;
        check();
      }
      kept ??= o;
    }
    // Compared once all have gone, as comparing them reads them.
    const later = [];
    for (let i = 0; i < 24; i++) {
      const { actual, where, check } = draw(kept, "screen");
      habit.shown += where;
      auto.paints.storeTexture(actual);
      auto.paints.choice.frame();
      later.push(check);
    }
    for (const check of later) {
      check();
    }
    // What draws may be another renderer in the context given back, as this told otherwise is.
    await loseContext(auto);
    assert(auto.paints.choice.software === auto.webgl.software, "not told what draws after a lost context");
    auto.destroy();
    assert(habit.read === "ssssssss", "read draws went " + habit.read);
    assert(habit.fresh === "ssssssss", "new objects' read draws went " + habit.fresh);
    assert(/^s{4,20}g{4,}$/.test(habit.shown), "shown draws went " + habit.shown);
    return JSON.stringify({ renderer, changed, ...counts });
  })()`),
  gpu,
);

assert.equal(exception, null, exception ?? "browser exception");
const counts = JSON.parse(value as string);
const onGpu = Object.values(counts.onGpu as Record<string, number>).reduce((a, b) => a + b, 0);
console.log(
  `${counts.renderer}: blended draws: ${onGpu} on the GPU unread (${counts.tinted} tinted, ` +
    `${counts.clipped} clipped, ${counts.opaque} opaque), ${counts.kept} left to the CPU (${counts.holed} into holed ones), all as the ` +
    `CPU composites them; ${counts.changed} formulas changed, each noticed`,
);
