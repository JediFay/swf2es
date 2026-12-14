// The raster kernel (@swf2es/native's raster.zig) against the WebGL backend's
// snapshot, which BitmapData.draw takes on the GPU, on random scenes in
// Chrome's software GL, SwiftShader, whose arithmetic the kernel's is:
// triangles within the target, across its sides and far past them, on the
// sub-pixel grid and off it, slivers, and fans that share edges; flat
// colours, opaque and translucent, and three to a triangle; rows that scale,
// turn and mirror, colour transforms, snapped fills; several fills over one
// another; and triangles on quarter pixels with vertices at one height at
// half alpha, where the vertex SwiftShader starts a triangle's colours from
// decides which way a half rounds. Both draw from the same geometries and
// the same rows.
//
// The samples themselves, a layer 1, 2 or 4 times the bitmap's size not yet
// halved, must be the GPU's byte for byte. Halved, each pixel must be its
// four samples' premultiplied bytes summed, floor((sum + 2) / 4), at each
// halving, on the GPU as in the kernel: a half rounded up, which the scenes
// meet often (how often is printed), and so where the samples agree the
// kernel's pixels are the GPU's.
//
// --gpu runs on the machine's GPU, whose rasterizer is another: it reports
// how far the samples are apart, a rounding's one or a sample's coverage,
// and asserts only the halving, which is integer arithmetic on any GPU.
//
//   node tests/player/raster-kernel.ts [--gpu] [cases, 4000]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  subpixelBits: number;
  cases: number;
  /** The samples' channels compared, those that differ, and those that do by more than one. */
  channels: number;
  wrong: number;
  far: number;
  wrongCases: number;
  /** The halved pixels' channels, and those not their GPU samples halved as the kernel halves. */
  halved: number;
  halvedWrong: number;
  /** The channels of every halving whose four bytes' mean was a half. */
  ties: number;
  kinds: Record<string, [cases: number, wrong: number]>;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");
const cases = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 4000);

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const R = await import("/render/index.js");
    const { WebGLBackend } = await import("/render/webgl/index.js");
    const { RasterKernel, RASTER_SNAP } = await import("@swf2es/native/render");
    const backend = WebGLBackend.onCanvas(undefined, { antialias: false, stencil: true, alpha: true });
    const gl = backend.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const subpixelBits = gl.getParameter(gl.SUBPIXEL_BITS);
    const kernel = new RasterKernel({ subpixelBits: subpixelBits === 4 ? 4 : 8 });
    const geometries = new R.Geometries();
    const rows = new R.Rows();
    const scene = new R.SceneList();
    const commands = new R.Commands();
    const textures = new R.Textures();
    const filters = new R.Filters();
    const keeps = new R.Keeps();

    let seed = 3;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const below = (n) => Math.floor(rand() * n);
    const KINDS = ["within", "across", "on the grid", "far past", "slivers", "fan", "about", "level"];

    /** A fill: stage points by its kind, taken back through its row, its colours and its row. */
    function fillOf(w, h, kind) {
      const points = [];
      const indices = [];
      const size = (i) => (i & 1 ? h : w);
      if (kind === 5) {
        // A fan about a point, its triangles sharing edges, its rim within the target or past it.
        const rim = 4 + below(6);
        const reach = (0.2 + rand()) * Math.min(w, h);
        points.push((0.2 + rand() * 0.6) * w, (0.2 + rand() * 0.6) * h);
        for (let i = 0; i < rim; i++) {
          const turn = ((i + rand() * 0.5) * 2 * Math.PI) / rim;
          const far = reach * (0.3 + rand() * 0.7);
          points.push(points[0] + Math.cos(turn) * far, points[1] + Math.sin(turn) * far);
          indices.push(0, 1 + i, 1 + ((i + 1) % rim));
        }
      } else {
        const triangles = 1 + below(3);
        const step = [1, 2, 4, 16, 20, 32, 64, 256][below(8)];
        for (let i = 0; i < triangles * 6; i++) {
          let v;
          switch (kind) {
            case 0:
              v = rand() * size(i);
              break;
            case 1:
            case 4:
              v = rand() * size(i) * 3 - size(i);
              break;
            case 2:
              v = Math.round((rand() * size(i) * 2 - size(i) / 2) * step) / step;
              break;
            case 3:
              v = rand() * size(i) * 40 - size(i) * 20;
              break;
            case 7:
              // On quarters of a pixel, two of a triangle's vertices often at one height: which
              // vertex the planes are set up from shows where a half is rounded.
              v = Math.round((rand() * size(i) * 1.4 - size(i) * 0.2) * 4) / 4;
              if (i % 6 === 3 + 2 * below(2) && rand() < 0.7) {
                v = points[i - 2 - 2 * below(i % 6 === 5 ? 2 : 1)];
              }
              break;
            default:
              v = rand() < 0.3 ? Math.round(rand() * size(i)) : rand() * size(i) * 1.5 - size(i) * 0.25;
          }

          points.push(v);
          if (i & 1) {
            indices.push(indices.length);
          }

          // A third vertex by the line of the first two.
          if (kind === 4 && i % 6 === 5) {
            const along = rand() * 1.4 - 0.2;
            for (let c = 5; c >= 4; c--) {
              const from = points[i - c];
              points[i - c + 4] = from + (points[i - c + 2] - from) * along + (rand() - 0.5) * 0.6;
            }
          }
        }
      }

      const count = points.length / 2;
      const colors = new Uint32Array(count);
      const shade = kind === 7 ? 0 : below(4);
      const one = () => (([255, 128, below(256), below(256)][shade] << 24) | below(1 << 24)) >>> 0;
      const first = one();
      for (let i = 0; i < count; i++) {
        // Three to a triangle, or one to a triangle, or to the fan.
        colors[i] = shade === 3 ? one() : kind === 5 || i % 3 ? (i ? colors[i - 1] : first) : one();
      }

      let m = [1, 0, 0, 1, 0, 0];
      if (kind !== 7 && rand() < 0.4) {
        const turn = rand() * Math.PI * 2;
        const sx = (0.5 + rand() * 1.5) * (rand() < 0.3 ? -1 : 1);
        const sy = 0.5 + rand() * 1.5;
        m = [Math.cos(turn) * sx, Math.sin(turn) * sx, -Math.sin(turn) * sy, Math.cos(turn) * sy,
          (rand() - 0.5) * 20, (rand() - 0.5) * 20];
      }

      const det = m[0] * m[3] - m[1] * m[2];
      const positions = new Float32Array(points.length);
      for (let i = 0; i < points.length; i += 2) {
        const x = points[i] - m[4];
        const y = points[i + 1] - m[5];
        positions[i] = (m[3] * x - m[2] * y) / det;
        positions[i + 1] = (m[0] * y - m[1] * x) / det;
      }

      let ct = null;
      switch (kind === 7 ? 0 : below(4)) {
        case 0:
          // Half alpha, where a blend lies on a rounding's turn again and again.
          ct = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
          break;
        case 1:
          ct = { rMul: rand() * 2, gMul: rand(), bMul: rand() * 1.5, aMul: rand() * 1.2,
            rAdd: Math.round(rand() * 200 - 100), gAdd: Math.round(rand() * 40 - 20),
            bAdd: Math.round(rand() * 100), aAdd: Math.round(rand() * 60 - 20) };
          break;
        default:
      }

      return { positions, colors, indices: Uint32Array.from(indices), m, ct, snap: rand() < 0.25 };
    }

    /** The samples' channels halved, a half rounded up: RGBA bytes. */
    function halve(samples, width, height) {
      const w = width / 2;
      const out = new Uint8Array(w * (height / 2) * 4);
      for (let i = 0; i < out.length; i++) {
        const at = (Math.floor(i / (w * 4)) * 2 * width + (Math.floor(i / 4) % w) * 2) * 4 + (i & 3);
        const sum = samples[at] + samples[at + 4] + samples[at + width * 4] + samples[at + width * 4 + 4];
        result.ties += (sum & 3) === 2 ? 1 : 0;
        out[i] = (sum + 2) >> 2;
      }

      return out;
    }

    const result = { renderer, subpixelBits, cases: ${cases}, channels: 0, wrong: 0, far: 0, wrongCases: 0,
      halved: 0, halvedWrong: 0, ties: 0, kinds: {}, examples: [] };
    for (let k = 0; k < ${cases}; k++) {
      const n = 1 << (k % 3);
      const w = 2 + below(Math.floor(96 / n));
      const h = 2 + below(Math.floor(96 / n));
      const kind = k % KINDS.length;
      const fills = [];
      for (let i = 1 + below(3); i > 0; i--) {
        fills.push(fillOf(w, h, kind));
      }

      scene.reset();
      rows.reset();
      const ids = [];
      const rowOf = [];
      for (const fill of fills) {
        const handle = geometries.add({ positions: fill.positions, colors: fill.colors, indices: fill.indices });
        ids.push(handle.id);
        const row = rows.add(fill.m[0], fill.m[1], fill.m[2], fill.m[3], fill.m[4], fill.m[5], fill.ct);
        rowOf.push(row);
        scene.draw(handle.id, row, R.NORMAL, -1, fill.snap ? R.SNAP : 0);
      }

      R.plan(scene, 0, commands);
      // BitmapData.draw's target (the player's drawAlone): the stage n samples a pixel.
      const target = { width: w * n, height: h * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n };
      const snapshot = (width, height, samples) => backend.snapshot(
        commands, scene, rows, geometries, textures, filters, keeps, target, width, height, samples);
      const samples = snapshot(w * n, h * n, 1);
      const pixels = n > 1 ? snapshot(w, h, n) : samples;

      // The view the backend's drawInto sets for that target, and its unit.
      const view = [(2 * target.scale) / target.width, (2 * target.scale) / target.height, -1, -1];
      const raster = (width, height, grid) => {
        const out = new Uint32Array(width * height);
        kernel.begin({ width, height, samples: grid, view, unit: target.scale / target.pixel, clear: 0 });
        fills.forEach((fill, i) => {
          kernel.fill(fill.positions, fill.colors, fill.indices, rows.data, rowOf[i], fill.snap ? RASTER_SNAP : 0);
        });
        if (!kernel.finish(out)) {
          throw new Error("the kernel refused case " + k);
        }

        // Premultiplied ARGB words as the snapshot's RGBA bytes.
        const bytes = new Uint8Array(out.length * 4);
        for (let i = 0; i < out.length; i++) {
          bytes[i * 4] = out[i] >>> 16;
          bytes[i * 4 + 1] = out[i] >>> 8;
          bytes[i * 4 + 2] = out[i];
          bytes[i * 4 + 3] = out[i] >>> 24;
        }

        return bytes;
      };
      const own = raster(w * n, h * n, 1);
      const ownPixels = raster(w, h, n);
      for (const id of ids) {
        geometries.remove(id);
      }

      geometries.endFrame();

      let wrong = 0;
      for (let i = 0; i < own.length; i++) {
        wrong += own[i] !== samples[i] ? 1 : 0;
        result.far += Math.abs(own[i] - samples[i]) > 1 ? 1 : 0;
      }

      const stats = (result.kinds[KINDS[kind]] ??= [0, 0]);
      stats[0]++;
      stats[1] += wrong;
      result.channels += own.length;
      result.wrong += wrong;
      result.wrongCases += wrong ? 1 : 0;
      if (wrong && result.examples.length < 4) {
        const at = own.findIndex((byte, i) => byte !== samples[i]);
        result.examples.push("case " + k + " (" + KINDS[kind] + ", " + w + "x" + h + " at " + n + "): " + wrong +
          " channels, the first at " + at + ", " + own[at] + " for the GPU's " + samples[at]);
      }

      // The GPU's own samples halved as the kernel halves its own, a half up at every halving.
      let halved = samples;
      for (let side = n; side > 1; side /= 2) {
        halved = halve(halved, w * side, h * side);
      }

      for (let i = 0; i < pixels.length && n > 1; i++) {
        result.halved++;
        if (pixels[i] !== halved[i]) {
          result.halvedWrong++;
          if (result.examples.length < 4) {
            result.examples.push("case " + k + " (" + KINDS[kind] + ", " + w + "x" + h + " at " + n +
              "): the GPU halved channel " + i + " to " + pixels[i] + ", not " + halved[i]);
          }
        }

        if (!wrong && ownPixels[i] !== pixels[i]) {
          throw new Error("case " + k + ": the kernel halved to " + ownPixels[i] + ", the GPU to " + pixels[i]);
        }
      }
    }

    return result;
  })()`),
  gpu,
);
if (exception) {
  throw new Error(exception);
}

const result = value as Result;
console.log(
  `raster kernel: ${result.cases} scenes on ${result.renderer} (${result.subpixelBits} sub-pixel bits): ${result.wrong} of ${result.channels} sample channels differ, ${result.far} by more than one, in ${result.wrongCases} scenes; ${result.halvedWrong} of ${result.halved} halved channels not their samples halved, ${result.ties} halvings' channels a half`,
);
for (const [kind, [count, wrong]] of Object.entries(result.kinds)) {
  console.log(`  ${kind}: ${count} scenes, ${wrong} channels differ`);
}

for (const example of result.examples) {
  console.log(`  ${example}`);
}

assert.equal(result.halvedWrong, 0, "the GPU halves its samples as the kernel does, a half up");
assert.ok(result.ties > 1000, "halves were met");
if (!gpu) {
  assert.match(result.renderer, /SwiftShader/, "software GL is SwiftShader");
  assert.equal(result.subpixelBits, 4);
  assert.equal(result.wrong, 0, "the kernel's samples are the GPU's");
}
