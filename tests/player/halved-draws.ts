// A draw into a bitmap at 2 or 4 samples a side, as BitmapData.draw takes it
// at medium and high quality, halved to the bitmap's pixels on the GPU
// (WebGLBackend.snapshot, FilterRunner's halve and planChain's HALVE_PASS):
// every halving must give each pixel floor((sum + 2) / 4) of the four
// premultiplied bytes it covers, a half rounded up, whatever texture the
// samples lie in; and so the same draw the same bytes on a renderer that has
// drawn nothing as on one whose pool holds the layers of other draws, of
// other sizes, which it then lands in.
//
// One linear read at the corner four texels share weighed them by the float
// the corner's coordinate came to, which the texture's size decides: a sum
// that was a half rounded either way, and a draw after others came out a
// level off the same draw alone.
//
// Scenes of translucent triangles, some under a blur or a glow, whose layers
// are halved to the bitmap's pixels before their filters run. Each is drawn
// alone on a new renderer, and on another after three larger draws. The
// halvings are checked as they are drawn, their input and output read back.
//
//   node tests/player/halved-draws.ts [--gpu]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  scenes: number;
  /** The scenes whose samples lay in other textures after other draws than alone, and those whose bytes differed. */
  moved: number;
  differ: number;
  /** The same of the scenes with no filter, whose every pass is a halving. */
  plainMoved: number;
  plainDiffer: number;
  /** The halvings checked, those among them a filtered layer's, and their output's channels. */
  halvings: number;
  planned: number;
  channels: number;
  /** The channels whose four bytes' mean is a half, and those that are not the mean a half rounded up. */
  ties: number;
  inexact: number;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const { RenderView } = await import("@swf2es/player/scene");
    const { Container, TRANSFORM } = await import("/player/display/display.js");
    const { Drawing } = await import("/player/display/drawing.js");
    const { filterDefaults } = await import("/player/display/filters.js");
    const { HALVE_PASS } = await import("/render/filter-plan.js");
    const result = { renderer: "", scenes: 0, moved: 0, differ: 0, plainMoved: 0, plainDiffer: 0,
      halvings: 0, planned: 0, channels: 0, ties: 0, inexact: 0, examples: [] };
    const note = (text) => {
      if (result.examples.length < 6) {
        result.examples.push(text);
      }
    };

    const random = (seed) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const FILTERS = [
      { ...filterDefaults("blur"), blurX: 4, blurY: 3, quality: 1 },
      { ...filterDefaults("glow"), blurX: 5, blurY: 5, quality: 2, strength: 1.5, color: 0x40c0ff },
    ];
    // Translucent triangles over one another in a w by h bitmap, every third filtered if any is.
    const sceneOf = (seed, w, h, filtered) => {
      const rand = random(seed);
      const root = new Container();
      for (let i = 0; i < 7; i++) {
        const object = new Container();
        const drawing = new Drawing();
        const alpha = 48 + Math.floor(rand() * 208);
        drawing.beginFill({ type: "solid", color: ((alpha << 24) | Math.floor(rand() * 0x1000000)) >>> 0 });
        const x = rand() * w;
        const y = rand() * h;
        drawing.moveTo(x, y);
        drawing.lineTo(x + (rand() - 0.5) * w * 1.5, y + (rand() - 0.5) * h * 1.5);
        drawing.lineTo(x + (rand() - 0.5) * w * 1.5, y + (rand() - 0.5) * h * 1.5);
        drawing.lineTo(x, y);
        drawing.endFill();
        object.drawing = drawing;
        if (filtered && i % 3 === 1) {
          object.filters = [FILTERS[(i >> 1) % FILTERS.length]];
          object.invalidate(TRANSFORM);
        }

        root.addChildAt(object, i);
      }

      return root;
    };

    // A renderer whose halvings are checked as it draws them, each one's textures listed in
    // \`lands\`: the input's and the output's size, and where in them the rectangles lie.
    const viewOf = (lands) => {
      const view = new RenderView({ drawer: "gpu", width: 32, height: 32, resolution: 1, transparent: true, samples: 1 });
      const gl = view.gl;
      const names = gl.getExtension("WEBGL_debug_renderer_info");
      result.renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      const read = (target, x, y, w, h) => {
        const bytes = new Uint8Array(w * h * 4);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.framebuffer);
        gl.readPixels((target.x ?? 0) + x, (target.y ?? 0) + y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      };
      const check = (what, from, to, w, h) => {
        // Bound back after, so the renderer's state cache holds.
        const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        const samples = read(from, 0, 0, w * 2, h * 2);
        const pixels = read(to, 0, 0, w, h);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
        if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) {
          throw new Error("a halving could not be read back");
        }

        lands.push([from.textureWidth, from.textureHeight, from.width, from.height, from.x ?? 0, from.y ?? 0,
          to.textureWidth, to.textureHeight, to.width, to.height, to.x ?? 0, to.y ?? 0].join());
        result.halvings++;
        result.channels += pixels.length;
        for (let i = 0; i < pixels.length; i++) {
          const at = (Math.floor(i / (w * 4)) * 4 * w + (Math.floor(i / 4) % w) * 2) * 4 + (i & 3);
          const sum = samples[at] + samples[at + 4] + samples[at + w * 8] + samples[at + w * 8 + 4];
          result.ties += (sum & 3) === 2 ? 1 : 0;
          if (pixels[i] !== (sum + 2) >> 2) {
            result.inexact++;
            note(what + " " + w + "x" + h + ": " + pixels[i] + " for a sum of " + sum + " at channel " + i);
          }
        }
      };
      const runner = view.backend.filters;
      const halve = runner.halve;
      runner.halve = function (input, width, height) {
        const out = halve.call(this, input, width, height);
        check("a draw's halving", input, out, width, height);
        return out;
      };
      const drawPass = runner.drawPass;
      runner.drawPass = function (plan, k, targets, clear) {
        drawPass.call(this, plan, k, targets, clear);
        const pass = plan.passes[k];
        if (pass.program === HALVE_PASS) {
          result.planned++;
          check("a filtered layer's halving", targets[pass.input], targets[pass.output], pass.width, pass.height);
        }
      };

      return view;
    };

    const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    let seed = 1;
    for (const [w, h] of [[23, 19], [37, 29], [61, 45], [100, 60], [150, 97]]) {
      for (const n of [2, 4]) {
        for (const filtered of [false, true]) {
          const at = seed++;
          const alone = [];
          const first = viewOf(alone);
          let expected;
          try {
            expected = first.snapshot(sceneOf(at, w, h, filtered), identity, w, h, n);
          } finally {
            first.destroy();
          }

          // After draws a layer's step wider, higher and both, whose layers the pool then holds:
          // the smallest that fits is taken, larger than the one made for the draw alone.
          const after = [];
          const second = viewOf(after);
          let pixels;
          try {
            const step = (side) => Math.ceil((side * n <= 128 ? 16 : 128) / n);
            for (const [dw, dh] of [[step(w), step(h)], [step(w), 0], [0, step(h)]]) {
              second.snapshot(sceneOf(1000 + at, w + dw, h + dh, filtered), identity, w + dw, h + dh, n);
            }

            // The textures of the scene's own halvings alone.
            after.length = 0;
            pixels = second.snapshot(sceneOf(at, w, h, filtered), identity, w, h, n);
          } finally {
            second.destroy();
          }

          result.scenes++;
          let differ = 0;
          for (let i = 0; i < expected.length; i++) {
            differ += expected[i] !== pixels[i] ? 1 : 0;
          }

          const moved = alone.join(";") !== after.join(";");
          result.moved += moved ? 1 : 0;
          result.differ += differ ? 1 : 0;
          result.plainMoved += moved && !filtered ? 1 : 0;
          result.plainDiffer += differ && !filtered ? 1 : 0;
          if (differ) {
            note("scene " + at + " (" + w + "x" + h + " at " + n + (filtered ? ", filtered" : "") + "): " + differ +
              " of " + expected.length + " pixels differ after other draws");
          }

          if (!expected.some((pixel) => pixel !== 0)) {
            throw new Error("scene " + at + " drew nothing");
          }
        }
      }
    }

    return result;
  })()`),
  gpu,
  { timeout: 180_000 },
);
if (exception) {
  throw new Error(exception);
}

const result = value as Result;
console.log(
  `halved-draws: ${result.scenes} scenes on ${result.renderer}: ${result.halvings} halvings (${result.planned} of filtered layers), ${result.inexact} of ${result.channels} channels not their four's mean a half up, ${result.ties} of them halves; after other draws ${result.moved} scenes lay in other textures (${result.plainMoved} unfiltered), ${result.differ} differ (${result.plainDiffer} unfiltered)`,
);
for (const example of result.examples) {
  console.log(`  ${example}`);
}

assert.ok(result.ties > 1000, "halves were met");
assert.ok(result.planned > 0, "filtered layers were halved");
assert.ok(result.plainMoved >= 8, "draws after others lay in other textures");
assert.equal(result.inexact, 0, "a halving is the mean of four bytes, a half up");
assert.equal(result.differ, 0, "a draw's bytes are the same whatever texture it lies in");
