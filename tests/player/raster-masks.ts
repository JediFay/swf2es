// The raster kernel's masks (@swf2es/native's raster.zig) against the WebGL
// backend's snapshot, as raster-kernel.ts holds its fills: random scenes in
// Chrome's software GL, SwiftShader, whose stencil the kernel's counts are.
// Masks as the view makes them (scene/masks.ts), their draws between
// MASK_BEGIN and MASK_USE and what they mask up to MASK_POP, planned into
// STENCIL_PUSH and STENCIL_POP: a mask of rectangles on whole pixels and
// off them, as a scroll rectangle's and a text's gutter are, the unit quad
// under a row that scales, turns and moves it; of triangles within the
// target, across its sides and far past them, slivers and fans that share
// edges; of several draws that overlap, snapped or not; of nothing at
// all; and of draws of every paint, which a mask reads no colour of: one
// colour and three, a bitmap read each way, a linear and a radial
// gradient's ramp, a texture that is gone, a mesh's triangles and its
// flags, and a fill that samples the stage. Masks within masks, as deep as
// a view goes and, some scenes, to the 255 a stencil's byte counts and
// past it, where the masks pushed past it are left out and their pops
// with them. Within and between them, fills of one colour, opaque and
// translucent, of three, of bitmaps smoothed and not under each wrap, and
// of gradients linear and radial, under rows that transform and colour
// them, at 1, 2 and 4 samples a side.
//
// Other scenes are of commands no planner writes, which both backends
// still draw: a mask never popped, one popped by other draws than pushed
// it, which leaves counts behind, and a CLEAR between a push and its pop,
// which clears the counts while the masks stay pushed.
//
// The samples, a layer 1, 2 or 4 times the bitmap's size not yet halved,
// must be the GPU's byte for byte, and the pixels halved from them the
// GPU's too: by the kernel driven by hand from the commands, its masks
// counted here as the WebGL backend counts its own, and by the CPU backend
// (@swf2es/render/cpu) from registries of its own given what the GPU's
// are, which must leave no scene out.
//
// --gpu runs on the machine's GPU, whose rasterizer is another: it reports
// how far the samples are apart, and asserts nothing of them.
//
//   node tests/player/raster-masks.ts [--gpu] [cases, 3000]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  subpixelBits: number;
  stencilBits: number;
  cases: number;
  /** The samples' channels compared, those that differ, and the furthest any is apart. */
  channels: number;
  wrong: number;
  furthest: number;
  wrongCases: number;
  /** The GPU's samples that are not clear, and the scenes that drew any. */
  drawn: number;
  drawnCases: number;
  /** Samples that are another colour with the scene's masks left out, and the scenes with any. */
  kept: number;
  keptCases: number;
  /** The halved pixels' channels, and those that differ where the samples agree. */
  halved: number;
  halvedWrong: number;
  /** Masks pushed, those of no triangles, the draws of masks, and the masks left out past 255. */
  masks: number;
  empty: number;
  maskDraws: number;
  past: number;
  /** Scenes by their deepest mask: none, 1, 2, 3 to 8, 9 to 254, and 255 or more. */
  depths: number[];
  /** Fills drawn within masks, by paint, and masks' draws by theirs. */
  within: Record<string, number>;
  maskPaints: Record<string, number>;
  /** By the kind of scene: scenes, and channels that differ. */
  kinds: Record<string, [cases: number, wrong: number]>;
  /** Commands written by hand: masks never popped, popped by other draws, and cleared under. */
  unpopped: number;
  crossed: number;
  cleared: number;
  /** Masks whose draws span bands of the kernel's. */
  banded: number;
  /** The CPU backend's: channels not the GPU's, scenes left out or refused. */
  backendWrong: number;
  backendHalvedWrong: number;
  backendLeftOut: number;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");
const cases = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 3000);

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const R = await import("/render/index.js");
    const { RAMP_BYTES, RAMP_COUNT, RAMP_LINEAR, RAMP_RATIOS, RAMP_COLORS, rampOf } =
      await import("/render/ramps.js");
    const { WebGLBackend } = await import("/render/webgl/index.js");
    const { RasterKernel, RASTER_SNAP, RASTER_SMOOTH, RASTER_REPEAT, RASTER_MIRROR, RASTER_RADIAL } =
      await import("@swf2es/native/render");
    const { CpuBackend } = await import("/render/cpu/index.js");
    const backend = WebGLBackend.onCanvas(undefined, { antialias: false, stencil: true, alpha: true });
    const gl = backend.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const subpixelBits = gl.getParameter(gl.SUBPIXEL_BITS);
    const kernel = new RasterKernel({ subpixelBits: subpixelBits === 4 ? 4 : 8 });
    const cpu = new CpuBackend({ subpixelBits: subpixelBits === 4 ? 4 : 8 });
    const cpuGeometries = new R.Geometries();
    const cpuTextures = new R.Textures();
    const cpuKeeps = new R.Keeps();
    const geometries = new R.Geometries();
    const rows = new R.Rows();
    const scene = new R.SceneList();
    const commands = new R.Commands();
    const textures = new R.Textures();
    const filters = new R.Filters();
    const keeps = new R.Keeps();

    let seed = 31;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const below = (n) => Math.floor(rand() * n);
    const WRAP_BITS = [R.CLAMP, R.REPEAT, R.MIRROR];
    const RASTER_BITS = [0, RASTER_REPEAT, RASTER_MIRROR];
    const PAINTS = ["one colour", "three colours", "bitmap", "linear", "radial"];
    const MASK_PAINTS = [...PAINTS, "texture gone", "mesh", "plane", "shaded", "stage's pixel"];

    /** A texture in both registries, which must name it alike. */
    function both(add) {
      const handle = add(textures);
      const twin = add(cpuTextures);
      if (!handle || !twin || twin.id !== handle.id || twin.generation !== handle.generation ||
        textures.lineOf(twin.id) !== cpuTextures.lineOf(twin.id)) {
        throw new Error("the two registries' textures are not one another's");
      }

      return handle;
    }

    // A bitmap of random premultiplied texels, some clear, and three gradients' ramps, built from
    // their records by the backends and by rampOf here.
    const bitmap = { width: 7, height: 5, bytes: new Uint8Array(7 * 5 * 4) };
    for (let i = 0; i < bitmap.bytes.length; i += 4) {
      const a = [255, 255, 0, below(256)][below(4)];
      bitmap.bytes.set([Math.round((below(256) * a) / 255), Math.round((below(256) * a) / 255),
        Math.round((below(256) * a) / 255), a], i);
    }

    bitmap.handle = both((registry) => registry.add(bitmap.width, bitmap.height, bitmap.bytes.slice()));
    bitmap.named = { id: bitmap.handle.id, generation: bitmap.handle.generation, version: 1,
      width: bitmap.width, height: bitmap.height, pixels: bitmap.bytes, fill: 0 };
    const ramps = [];
    for (let k = 0; k < 3; k++) {
      const record = new Uint8Array(RAMP_BYTES);
      const count = 2 + below(4);
      record[RAMP_COUNT] = count;
      record[RAMP_LINEAR] = 0;
      for (let i = 0; i < count; i++) {
        record[RAMP_RATIOS + i] = Math.round((i * 255) / (count - 1));
        record.set([below(256), below(256), below(256), k === 0 ? 255 : [255, 255, 0, below(256)][below(4)]],
          RAMP_COLORS + i * 4);
      }

      const handle = both((registry) => registry.addRamp(record.slice()));
      const bytes = new Uint8Array(1024);
      rampOf(record, new Uint32Array(bytes.buffer), true);
      ramps.push({ handle, line: textures.lineOf(handle.id),
        named: { id: handle.id, generation: handle.generation, version: 1, width: 256, height: 1,
          pixels: bytes, fill: 0 } });
    }

    // A texture let go of, which a mask's draw may still name: the GPU draws its triangles into
    // the stencil whatever its texture, and nothing of a fill of it.
    const gone = both((registry) => registry.add(2, 2, new Uint8Array(16).fill(255)));
    textures.remove(gone.id);
    cpuTextures.remove(gone.id);

    const SHAPES = ["within", "across", "on the grid", "far past", "slivers", "fan", "about",
      "rectangle", "whole", "unit quad", "nothing"];

    /** Stage points of a shape, and their triangles; a unit quad's are its own, under a row of \`m\`. */
    function shapeOf(w, h, shape) {
      const points = [];
      const indices = [];
      const size = (i) => (i & 1 ? h : w);
      let m = null;
      switch (shape) {
        case 5: {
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

          break;
        }

        case 7: {
          // A rectangle, as a scroll rectangle is: on whole pixels, on halves and quarters, where
          // its edges pass through samples' centres, or anywhere; within the target or across it.
          const step = [1, 1, 2, 4, 0][below(5)];
          const at = (v) => (step ? Math.round(v * step) / step : v);
          const x0 = at(rand() * w * 1.2 - w * 0.2);
          const y0 = at(rand() * h * 1.2 - h * 0.2);
          const x1 = at(x0 + 1 + rand() * w);
          const y1 = at(y0 + 1 + rand() * h);
          points.push(x0, y0, x1, y0, x1, y1, x0, y1);
          indices.push(0, 1, 2, 0, 2, 3);
          break;
        }

        case 8:
          points.push(-1, -1, w + 1, -1, w + 1, h + 1, -1, h + 1);
          indices.push(0, 1, 2, 0, 2, 3);
          break;
        case 9: {
          // The unit quad under a row that makes it a rectangle of its object's space, as the
          // view's rectMask draws a scroll rectangle and a text's gutter.
          const turn = rand() < 0.6 ? 0 : rand() * Math.PI * 2;
          const sx = (0.2 + rand() * 0.9) * w * (rand() < 0.15 ? -1 : 1);
          const sy = (0.2 + rand() * 0.9) * h;
          const whole = rand() < 0.5;
          const tx = whole ? below(w) : rand() * w * 0.8 - w * 0.1;
          const ty = whole ? below(h) : rand() * h * 0.8 - h * 0.1;
          m = [Math.cos(turn) * (whole && !turn ? Math.round(sx) : sx), Math.sin(turn) * sx,
            -Math.sin(turn) * sy, Math.cos(turn) * (whole && !turn ? Math.round(sy) : sy), tx, ty];
          points.push(0, 0, 1, 0, 1, 1, 0, 1);
          indices.push(0, 1, 2, 0, 2, 3);
          break;
        }

        case 10:
          // No triangle, one of no area, or one wholly past a side.
          if (below(3) === 1) {
            points.push(1, 1, 3, 3, 5, 5);
            indices.push(0, 1, 2);
          } else if (below(2) === 1) {
            points.push(w + 2, 0, w + 9, 0, w + 2, h);
            indices.push(0, 1, 2);
          }

          break;
        default: {
          const triangles = 1 + below(3);
          const step = [1, 2, 4, 16, 20, 32, 64, 256][below(8)];
          for (let i = 0; i < triangles * 6; i++) {
            let v;
            switch (shape) {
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
              default:
                v = rand() < 0.3 ? Math.round(rand() * size(i)) : rand() * size(i) * 1.5 - size(i) * 0.25;
            }

            points.push(v);
            if (i & 1) {
              indices.push(indices.length);
            }

            // A third vertex by the line of the first two.
            if (shape === 4 && i % 6 === 5) {
              const along = rand() * 1.4 - 0.2;
              for (let c = 5; c >= 4; c--) {
                const from = points[i - c];
                points[i - c + 4] = from + (points[i - c + 2] - from) * along + (rand() - 0.5) * 0.6;
              }
            }
          }
        }
      }

      return { points, indices, m };
    }

    /**
     * A draw: a shape under a row, painted as \`paint\` says. Its stage points are taken back
     * through its row, so that the row places them where they were.
     */
    function drawOf(w, h, shape, paint) {
      const { points, indices, m: own } = shapeOf(w, h, shape);
      let m = own ?? [1, 0, 0, 1, 0, 0];
      if (!own && rand() < 0.35) {
        const turn = rand() * Math.PI * 2;
        const sx = (0.5 + rand() * 1.5) * (rand() < 0.3 ? -1 : 1);
        const sy = 0.5 + rand() * 1.5;
        m = [Math.cos(turn) * sx, Math.sin(turn) * sx, -Math.sin(turn) * sy, Math.cos(turn) * sy,
          (rand() - 0.5) * 20, (rand() - 0.5) * 20];
      }

      const count = points.length / 2;
      const positions = new Float32Array(points.length);
      const stage = new Float32Array(points.length);
      if (own) {
        positions.set(points);
        for (let i = 0; i < points.length; i += 2) {
          stage[i] = m[0] * points[i] + m[2] * points[i + 1] + m[4];
          stage[i + 1] = m[1] * points[i] + m[3] * points[i + 1] + m[5];
        }
      } else {
        const det = m[0] * m[3] - m[1] * m[2];
        stage.set(points);
        for (let i = 0; i < points.length; i += 2) {
          const x = points[i] - m[4];
          const y = points[i + 1] - m[5];
          positions[i] = (m[3] * x - m[2] * y) / det;
          positions[i + 1] = (m[0] * y - m[1] * x) / det;
        }
      }

      const name = MASK_PAINTS[paint];
      const meshes = name === "mesh" || name === "plane" || name === "shaded";
      const colors = new Uint32Array(meshes ? 0 : count);
      const alpha = [255, 255, 128, below(256)][below(4)];
      const one = () => ((alpha << 24) | below(1 << 24)) >>> 0;
      const first = name === "one colour" || name === "three colours" ? one() : (alpha << 24 | 0xffffff) >>> 0;
      for (let i = 0; i < colors.length; i++) {
        colors[i] = name === "three colours" ? one() : first;
      }

      let ct = null;
      switch (below(5)) {
        case 0:
          ct = { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
          break;
        case 1:
          ct = { rMul: rand() * 2, gMul: rand(), bMul: rand() * 1.5, aMul: rand() * 1.2,
            rAdd: Math.round(rand() * 200 - 100), gAdd: Math.round(rand() * 40 - 20),
            bAdd: Math.round(rand() * 100), aAdd: Math.round(rand() * 60 - 20) };
          break;
        default:
      }

      const draw = { positions, colors, indices: Uint32Array.from(indices), m, ct, paint: name,
        snap: rand() < 0.2, texels: null, depths: null, texture: -1, sampler: 0, flags: 0, named: null,
        ramp: null, focal: 0, least: 0, stage };
      const wrap = below(3);
      // Where the texels lie: the stage's points through a map of the paint's own.
      const mapped = (t) => {
        draw.texels = new Float32Array(points.length);
        for (let i = 0; i < points.length; i += 2) {
          draw.texels[i] = t[0] * stage[i] + t[2] * stage[i + 1] + t[4];
          draw.texels[i + 1] = t[1] * stage[i] + t[3] * stage[i + 1] + t[5];
        }
      };
      switch (name) {
        case "bitmap":
        case "texture gone": {
          const smooth = below(2) === 1;
          const scale = (0.3 + rand() * 2) * (bitmap.width / w);
          mapped([scale, rand() - 0.5, rand() - 0.5, scale, (rand() - 0.5) * 8, (rand() - 0.5) * 8]);
          draw.texture = name === "bitmap" ? bitmap.handle.id : gone.id;
          draw.sampler = WRAP_BITS[wrap] | (smooth ? R.SMOOTH : 0);
          draw.flags = RASTER_BITS[wrap] | (smooth ? RASTER_SMOOTH : 0);
          draw.named = bitmap.named;
          break;
        }

        case "linear": {
          const turn = rand() * Math.PI * 2;
          const scale = 256 / ((0.3 + rand() * 2) * Math.max(w, h));
          mapped([Math.cos(turn) * scale, 0, Math.sin(turn) * scale, 0, (rand() - 0.3) * 256, 0.5]);
          draw.ramp = ramps[below(ramps.length)];
          draw.texture = draw.ramp.handle.id;
          draw.sampler = WRAP_BITS[wrap];
          draw.flags = RASTER_BITS[wrap];
          draw.named = draw.ramp.named;
          break;
        }

        case "radial": {
          const radius = (0.2 + rand() * 1.2) * Math.max(w, h);
          const cx = (rand() * 1.4 - 0.2) * w;
          const cy = (rand() * 1.4 - 0.2) * h;
          mapped([1 / radius, 0, 0, 1 / radius, -cx / radius, -cy / radius]);
          draw.ramp = ramps[below(ramps.length)];
          draw.texture = draw.ramp.handle.id;
          draw.focal = [0, 0, 0.6, -0.9, rand() * 2 - 1][below(5)];
          draw.least = wrap === 0 && draw.focal === 0 ? 8 : [0, 0, 3][below(3)];
          draw.sampler = WRAP_BITS[wrap] | R.RADIAL_FILL;
          draw.flags = RASTER_BITS[wrap] | RASTER_RADIAL;
          draw.named = draw.ramp.named;
          break;
        }

        case "mesh":
        case "plane":
        case "shaded":
          // drawTriangles' triangles: its u, v and t, no colours, and the flag of the mesh
          // program, of a mesh read from a kept output, or of a shader's.
          draw.texels = new Float32Array(points.length);
          draw.depths = new Float32Array(count).fill(1);
          for (let i = 0; i < points.length; i++) {
            draw.texels[i] = rand();
          }

          draw.texture = bitmap.handle.id;
          draw.sampler = name === "plane" ? R.PLANE : name === "shaded" ? R.SHADED : [R.MESH, R.MESH | R.SMOOTH][below(2)];
          break;
        case "stage's pixel":
          // A collapsed repeating bitmap's fill, which the stage fill program alone draws.
          draw.texels = new Float32Array(points.length).fill(R.TARGET_TEXEL);
          draw.texture = bitmap.handle.id;
          draw.sampler = R.REPEAT;
          draw.flags = RASTER_REPEAT;
          draw.named = bitmap.named;
          break;
        default:
      }

      return draw;
    }

    /** A fill, of a paint a run draws on both backends. */
    function fillOf(w, h) {
      const shape = [0, 1, 2, 3, 4, 5, 6, 6, 7, 8, 8, 8][below(12)];
      return drawOf(w, h, shape, below(PAINTS.length));
    }

    /** A mask's draws: mostly rectangles and shapes about the target, of any paint, a few of nothing. */
    function maskOf(w, h, wide) {
      const draws = [];
      const count = [1, 1, 1, 2, 3, 0][below(wide ? 5 : 6)];
      for (let i = 0; i < count; i++) {
        const shape = wide ? [7, 8, 9, 5, 6][below(5)] : [0, 1, 2, 3, 4, 5, 5, 6, 6, 7, 7, 7, 8, 9, 9, 9, 10][below(17)];
        draws.push(drawOf(w, h, shape, below(MASK_PAINTS.length)));
      }

      return draws;
    }

    /** \`draw\` added to both registries, under a new row, and named by the scene list. */
    function enter(draw, ids) {
      const data = { positions: draw.positions, colors: draw.colors, indices: draw.indices };
      if (draw.texels) {
        data.texels = draw.texels;
      }

      if (draw.depths) {
        data.depths = draw.depths;
      }

      const handle = geometries.add(data);
      const twin = cpuGeometries.add({ ...data });
      if (twin.id !== handle.id) {
        throw new Error("the two registries' geometries are not one another's");
      }

      ids.push(handle.id);
      const m = draw.m;
      draw.row = rows.add(m[0], m[1], m[2], m[3], m[4], m[5], draw.ct);
      if (draw.ramp && draw.ramp.line >= 0) {
        rows.line(draw.row, draw.ramp.line);
      }

      if (draw.paint === "radial") {
        rows.radial(draw.row, draw.focal, draw.least);
      }

      draw.entry = scene.length;
      scene.draw(handle.id, draw.row, R.NORMAL, draw.texture, draw.sampler | (draw.snap ? R.SNAP : 0));
    }

    /** The samples' channels halved, a half rounded up: RGBA bytes. */
    function halve(samples, width, height) {
      const w = width / 2;
      const out = new Uint8Array(w * (height / 2) * 4);
      for (let i = 0; i < out.length; i++) {
        const at = (Math.floor(i / (w * 4)) * 2 * width + (Math.floor(i / 4) % w) * 2) * 4 + (i & 3);
        out[i] = (samples[at] + samples[at + 4] + samples[at + width * 4] + samples[at + width * 4 + 4] + 2) >> 2;
      }

      return out;
    }

    const result = { renderer, subpixelBits, stencilBits: gl.getParameter(gl.STENCIL_BITS), cases: ${cases},
      channels: 0, wrong: 0, furthest: 0, wrongCases: 0, drawn: 0, drawnCases: 0, kept: 0, keptCases: 0,
      halved: 0, halvedWrong: 0, masks: 0, empty: 0, maskDraws: 0, past: 0, depths: [0, 0, 0, 0, 0, 0],
      within: {}, maskPaints: {}, kinds: {}, unpopped: 0, crossed: 0, cleared: 0, banded: 0,
      backendWrong: 0, backendHalvedWrong: 0, backendLeftOut: 0, examples: [] };

    for (let k = 0; k < ${cases}; k++) {
      const n = 1 << (k % 3);
      // One scene in forty nests masks to the stencil's last counts and past them; one in eight
      // is of commands written by hand; the rest are a view's, planned.
      const kind = k % 40 === 17 ? "to 255 and past" : k % 8 === 5 ? "by hand" : "planned";
      // One in three of those by hand, and one in sixteen planned, is of more samples than the
      // kernel draws at a time, so that what its masks leave counted in one band meets the next
      // band's.
      const large = kind === "by hand" ? (k >> 3) % 3 === 0 : kind === "planned" && k % 16 === 3;
      const w = large ? Math.floor((260 + below(60)) / n) : 2 + below(Math.floor(96 / n));
      const h = large ? Math.floor((260 + below(60)) / n) : 2 + below(Math.floor(96 / n));
      const draws = [];
      const ids = [];
      scene.reset();
      rows.reset();
      const background = [0, 0, 0xff336699, 0x80ffffff][below(4)];
      let deepest = 0;

      if (kind === "by hand") {
        // A pool of draws, and commands over stretches of them in any order: runs, masks pushed,
        // masks popped, by the draws that pushed them or by others, some never, and a CLEAR.
        const pool = 4 + below(6);
        for (let i = 0; i < pool; i++) {
          const draw = i % 2 ? maskOf(w, h, true)[0] ?? fillOf(w, h) : fillOf(w, h);
          enter(draw, ids);
          draws.push(draw);
        }

        // A mask's stretch may hold draws of paints a run does not draw on both: runs take fills'.
        const runnable = (first, count) => draws.slice(first, first + count).every((d) => PAINTS.includes(d.paint));
        commands.reset();
        commands.push(R.CLEAR, commands.param4(0, 0, 0, 0));
        const pushed = [];
        let crossed = false;
        let cleared = false;
        let total = pool;
        if (below(2) === 0) {
          // Two masks of the whole target, the second popped by a narrower draw: the samples that
          // one leaves count two under one mask, and the fill of the whole target after it is
          // drawn only where it took them back to one, the stencil's test being for equality.
          for (const draw of [drawOf(w, h, 8, 0), drawOf(w, h, 8, 0), drawOf(w, h, [7, 9, 5][below(3)], 0),
            drawOf(w, h, 8, below(PAINTS.length))]) {
            enter(draw, ids);
            draws.push(draw);
          }

          commands.push(R.STENCIL_PUSH, pool, 1);
          commands.push(R.STENCIL_PUSH, pool + 1, 1);
          commands.push(R.STENCIL_POP, pool + 2, 1);
          commands.push(R.RUN, pool + 3, 1, R.NORMAL);
          pushed.push([pool, 1]);
          result.masks += 2;
          crossed = true;
          deepest = 2;
          total = pool + 4;
        }

        for (let step = 5 + below(12); step > 0; step--) {
          const first = below(total);
          const count = 1 + below(Math.min(3, total - first));
          const what = below(10);
          if (what < 4 && runnable(first, count)) {
            commands.push(R.RUN, first, count, R.NORMAL);
          } else if (what < 7 && pushed.length < 4) {
            commands.push(R.STENCIL_PUSH, first, count);
            pushed.push([first, count]);
            result.masks++;
          } else if (what < 9 && pushed.length > 0) {
            const own = pushed.pop();
            // Popped by the draws that pushed it, or half the time by these, which leaves counts
            // above the masks pushed where these do not cover: what is drawn next is not drawn
            // there, the stencil's test being for equality.
            const other = below(2) === 0;
            crossed = crossed || other;
            commands.push(R.STENCIL_POP, other ? first : own[0], other ? count : own[1]);
          } else if (what === 9 && pushed.length > 0 && !cleared) {
            const c = [0, 1, 0.6][below(3)];
            commands.push(R.CLEAR, commands.param4(c * 0.2, c * 0.4, c * 0.6, c));
            cleared = true;
          }

          deepest = Math.max(deepest, pushed.length);
        }

        result.unpopped += pushed.length ? 1 : 0;
        result.crossed += crossed ? 1 : 0;
        result.cleared += cleared ? 1 : 0;
      } else {
        // A view's scene: fills, and masks with fills and masks within them.
        let budget = 10;
        const within = (level, most) => {
          for (let i = 1 + below(3); i > 0 && budget > 0; i--) {
            budget--;
            if (level < most && rand() < (level === 0 ? 0.75 : 0.4)) {
              scene.marker(R.MASK_BEGIN);
              const first = scene.length;
              for (const draw of maskOf(w, h, level < 2 && rand() < 0.6)) {
                enter(draw, ids);
                draws.push(draw);
              }

              const count = scene.length - first;
              scene.marker(R.MASK_USE, first, count);
              result.masks++;
              deepest = Math.max(deepest, level + 1);
              within(level + 1, most);
              scene.marker(R.MASK_POP, first, count);
            } else {
              const draw = fillOf(w, h);
              enter(draw, ids);
              draws.push(draw);
            }
          }
        };

        if (kind === "planned") {
          within(0, [1, 2, 3, 3, 4, 8][below(6)]);
        } else {
          // Masks of the whole target one within another up to the last counts, then narrower
          // ones on either side of 255, so that the last mask counted and the first left out each
          // keep something from samples the ones before cover; a fill within each, and a view's
          // scene inside them all.
          const deep = 250 + below(10);
          const open = [];
          for (let level = 0; level < deep; level++) {
            scene.marker(R.MASK_BEGIN);
            const first = scene.length;
            const draw = drawOf(w, h, level < 253 ? 8 : [7, 9, 5][below(3)], below(2));
            enter(draw, ids);
            draws.push(draw);
            scene.marker(R.MASK_USE, first, 1);
            open.push(first);
            result.masks++;
            if (level >= 248) {
              const fill = drawOf(w, h, 8, below(PAINTS.length));
              enter(fill, ids);
              draws.push(fill);
            }
          }

          deepest = deep;
          budget = 5;
          within(deep, deep + 2);
          while (open.length > 0) {
            scene.marker(R.MASK_POP, open.pop(), 1);
            if (open.length >= 248) {
              const fill = drawOf(w, h, 8, below(PAINTS.length));
              enter(fill, ids);
              draws.push(fill);
            }
          }
        }

        R.plan(scene, background, commands);
      }

      result.depths[deepest === 0 ? 0 : deepest < 3 ? deepest : deepest < 9 ? 3 : deepest < 255 ? 4 : 5]++;

      const target = { width: w * n, height: h * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n };
      const snapshot = (width, height, samples) => backend.snapshot(
        commands, scene, rows, geometries, textures, filters, keeps, target, width, height, samples);
      const samples = snapshot(w * n, h * n, 1);
      const pixels = n > 1 ? snapshot(w, h, n) : samples;
      const leftOut = cpu.unsupported + cpu.refused;
      const cpuSnapshot = (width, height, samples) => cpu.snapshot(
        commands, scene, rows, cpuGeometries, cpuTextures, filters, cpuKeeps, target, width, height, samples);
      const cpuSamples = cpuSnapshot(w * n, h * n, 1);
      const cpuPixels = n > 1 ? cpuSnapshot(w, h, n) : cpuSamples;
      result.backendLeftOut += cpu.unsupported + cpu.refused - leftOut;

      // The kernel driven by hand from the commands, its masks counted as the WebGL backend
      // counts them (Masks): those pushed, and those pushed past the 255 a stencil counts, which
      // are left out, and their pops with them. With \`masked\` false, every mask is left out.
      const view = [(2 * target.scale) / target.width, (2 * target.scale) / target.height, -1, -1];
      const stage = [0, 0, 1, 1 / target.scale];
      const byEntry = new Map(draws.map((draw) => [draw.entry, draw]));
      const count = { masks: 0 };
      const raster = (width, height, grid, masked) => {
        const out = new Uint32Array(width * height);
        const begin = (clear) => kernel.begin(
          { width, height, samples: grid, view, unit: target.scale / target.pixel, clear, stage });
        begin(0);
        let depth = 0;
        let past = 0;
        const ops = commands.ops;
        for (let c = 0; c < commands.length; c++) {
          const op = ops[c * 4];
          const first = ops[c * 4 + 1];
          const end = first + ops[c * 4 + 2];
          if (op === R.CLEAR) {
            const p = commands.params;
            const byte = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
            begin(((byte(p[first + 3]) << 24) | (byte(p[first]) << 16) | (byte(p[first + 1]) << 8) |
              byte(p[first + 2])) >>> 0);
            continue;
          }

          if (op === R.STENCIL_PUSH || op === R.STENCIL_POP) {
            const push = op === R.STENCIL_PUSH;
            if (!masked) {
              continue;
            }

            if (push ? depth >= 255 || past > 0 : past > 0) {
              past += push ? 1 : -1;
              count.masks += push ? 1 : 0;
              continue;
            }

            depth -= push ? 0 : 1;
            for (let i = first; i < end; i++) {
              const draw = byEntry.get(i);
              if (draw) {
                kernel.mask(draw.positions, draw.indices, rows.data, draw.row, draw.snap ? RASTER_SNAP : 0,
                  depth, push);
              }
            }

            depth += push ? 1 : 0;
            continue;
          }

          for (let i = first; i < end; i++) {
            const draw = byEntry.get(i);
            if (!draw) {
              continue;
            }

            kernel.fill(draw.positions, draw.colors, draw.indices, rows.data, draw.row,
              (draw.snap ? RASTER_SNAP : 0) | draw.flags, draw.named ? draw.texels : null, draw.named,
              masked ? depth : 0);
          }
        }

        if (!kernel.finish(out)) {
          throw new Error("the kernel refused case " + k);
        }

        const bytes = new Uint8Array(out.length * 4);
        for (let i = 0; i < out.length; i++) {
          bytes[i * 4] = out[i] >>> 16;
          bytes[i * 4 + 1] = out[i] >>> 8;
          bytes[i * 4 + 2] = out[i];
          bytes[i * 4 + 3] = out[i] >>> 24;
        }

        return bytes;
      };
      const own = raster(w * n, h * n, 1, true);
      result.past += count.masks;
      const ownPixels = raster(w, h, n, true);
      const unmasked = raster(w * n, h * n, 1, false);

      // What the scene held: masks' draws by paint and those of no triangles, fills within masks.
      {
        let depth = 0;
        const ops = commands.ops;
        for (let c = 0; c < commands.length; c++) {
          const op = ops[c * 4];
          const first = ops[c * 4 + 1];
          const end = first + ops[c * 4 + 2];
          if (op === R.STENCIL_PUSH) {
            depth++;
            let triangles = 0;
            for (let i = first; i < end; i++) {
              const draw = byEntry.get(i);
              if (draw) {
                result.maskDraws++;
                result.maskPaints[draw.paint] = (result.maskPaints[draw.paint] ?? 0) + 1;
                triangles += draw.indices.length;
              }
            }

            result.empty += triangles === 0 ? 1 : 0;
            // Whether its draws span bands: the kernel draws whole pixels' rows of samples, as
            // many as fit in 65536 samples, at a time (raster.zig's begin).
            const band = Math.max(1, Math.floor(65536 / (w * n * n))) * n;
            let top = Infinity;
            let bottom = -Infinity;
            for (let i = first; i < end; i++) {
              const draw = byEntry.get(i);
              for (let v = 1; draw && v < draw.stage.length; v += 2) {
                top = Math.min(top, draw.stage[v] * n);
                bottom = Math.max(bottom, draw.stage[v] * n);
              }
            }

            top = Math.max(0, top);
            bottom = Math.min(h * n - 1, bottom);
            result.banded += top < bottom && Math.floor(top / band) !== Math.floor(bottom / band) ? 1 : 0;
          } else if (op === R.STENCIL_POP) {
            depth--;
          } else if (op === R.RUN && depth > 0) {
            for (let i = first; i < end; i++) {
              const draw = byEntry.get(i);
              if (draw) {
                result.within[draw.paint] = (result.within[draw.paint] ?? 0) + 1;
              }
            }
          }
        }
      }

      for (const id of ids) {
        geometries.remove(id);
        cpuGeometries.remove(id);
      }

      geometries.endFrame();
      cpuGeometries.endFrame();

      let wrong = 0;
      let furthest = 0;
      let drawn = 0;
      let kept = 0;
      let backendWrong = 0;
      for (let i = 0; i < own.length; i++) {
        wrong += own[i] !== samples[i] ? 1 : 0;
        furthest = Math.max(furthest, Math.abs(own[i] - samples[i]));
        backendWrong += cpuSamples[i] !== samples[i] ? 1 : 0;
      }

      for (let i = 0; i < own.length; i += 4) {
        drawn += samples[i + 3] !== 0 ? 1 : 0;
        kept += unmasked[i] !== own[i] || unmasked[i + 1] !== own[i + 1] || unmasked[i + 2] !== own[i + 2] ||
          unmasked[i + 3] !== own[i + 3] ? 1 : 0;
      }

      result.drawn += drawn;
      result.drawnCases += drawn ? 1 : 0;
      result.kept += kept;
      result.keptCases += kept ? 1 : 0;
      result.backendWrong += backendWrong;
      if (backendWrong && !wrong && result.examples.length < 8) {
        result.examples.push("case " + k + " (" + kind + ", " + w + "x" + h + " at " + n + ", " + deepest +
          " deep): " + backendWrong + " channels of the CPU backend's are not the GPU's, where the kernel's driven by hand are");
      }

      const stats = (result.kinds[kind] ??= [0, 0]);
      stats[0]++;
      stats[1] += wrong;
      result.channels += own.length;
      result.wrong += wrong;
      result.furthest = Math.max(result.furthest, furthest);
      result.wrongCases += wrong ? 1 : 0;
      if (wrong && result.examples.length < 8) {
        const at = own.findIndex((byte, i) => byte !== samples[i]);
        result.examples.push("case " + k + " (" + kind + ", " + w + "x" + h + " at " + n + ", " + deepest +
          " deep, " + draws.length + " draws): " + wrong + " channels, furthest " + furthest + ", the first at " +
          at + ", " + own[at] + " for the GPU's " + samples[at]);
      }

      let halved = samples;
      for (let side = n; side > 1; side /= 2) {
        halved = halve(halved, w * side, h * side);
      }

      for (let i = 0; i < pixels.length && n > 1; i++) {
        result.halved++;
        result.halvedWrong += !wrong && (ownPixels[i] !== pixels[i] || pixels[i] !== halved[i]) ? 1 : 0;
        result.backendHalvedWrong += !backendWrong && cpuPixels[i] !== pixels[i] ? 1 : 0;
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
  `raster kernel's masks: ${result.cases} scenes on ${result.renderer} (${result.subpixelBits} sub-pixel bits, ${result.stencilBits} of stencil): ${result.wrong} of ${result.channels} sample channels differ, the furthest by ${result.furthest}, in ${result.wrongCases} scenes, ${result.drawn} samples drawn in ${result.drawnCases}; ${result.halvedWrong} of ${result.halved} halved channels differ`,
);
console.log(
  `  ${result.masks} masks of ${result.maskDraws} draws, ${result.empty} of no triangles, ${result.past} left out past 255; ${result.kept} samples another colour without the masks, in ${result.keptCases} scenes; scenes by their deepest mask: ${result.depths[0]} of none, ${result.depths[1]} of 1, ${result.depths[2]} of 2, ${result.depths[3]} of 3 to 8, ${result.depths[4]} of 9 to 254, ${result.depths[5]} of 255 or more`,
);
console.log(
  `  commands by hand: ${result.unpopped} scenes with a mask never popped, ${result.crossed} with one popped by other draws, ${result.cleared} cleared under a mask; ${result.banded} masks across bands`,
);
console.log(
  `  through the CPU backend: ${result.backendWrong} sample channels and ${result.backendHalvedWrong} halved channels differ, ${result.backendLeftOut} scenes left out or refused`,
);
for (const [kind, [count, wrong]] of Object.entries(result.kinds).sort()) {
  console.log(`  ${kind}: ${count} scenes, ${wrong} channels differ`);
}

const paints = (counts: Record<string, number>) =>
  Object.entries(counts)
    .sort()
    .map(([paint, count]) => `${count} of ${paint}`)
    .join(", ");
console.log(`  fills within masks: ${paints(result.within)}`);
console.log(`  masks' draws: ${paints(result.maskPaints)}`);
for (const example of result.examples) {
  console.log(`  ${example}`);
}

// Enough of each for the scenes drawn, that none of the above holds of nothing.
const scenes = result.cases;
assert.ok(result.drawnCases > scenes * 0.6, "most scenes drew something");
assert.ok(
  result.keptCases > scenes * 0.4,
  "masks kept fills from samples in a good part of the scenes",
);
assert.ok(result.kept > scenes * 300, "and from many samples");
assert.ok(
  result.masks > scenes * 2 && result.empty > scenes / 100,
  "masks were pushed, some of nothing",
);
assert.ok(
  scenes < 200 || (result.depths[3] > scenes / 20 && result.depths[5] > scenes / 200),
  "masks lay within masks, to 255 and past",
);
assert.ok(scenes < 200 || result.past > scenes / 100, "masks were left out past 255");
assert.ok(
  scenes < 200 || [result.unpopped, result.crossed, result.cleared].every((n) => n > scenes / 200),
  "masks were left pushed, popped by other draws, and cleared under",
);
for (const paint of ["one colour", "three colours", "bitmap", "linear", "radial"]) {
  assert.ok((result.within[paint] ?? 0) > scenes / 10, `fills of ${paint} were drawn within masks`);
}

for (const paint of ["bitmap", "linear", "radial", "texture gone", "stage's pixel"]) {
  assert.ok((result.maskPaints[paint] ?? 0) > scenes / 10, `masks were of ${paint}`);
}

for (const paint of ["mesh", "plane", "shaded"]) {
  assert.ok((result.maskPaints[paint] ?? 0) > scenes / 20, `masks were of ${paint}`);
}

assert.ok(scenes < 200 || result.banded > scenes / 6, "masks spanned bands");

assert.equal(result.backendLeftOut, 0, "the CPU backend drew every scene");
if (!gpu) {
  assert.match(result.renderer, /SwiftShader/, "software GL is SwiftShader");
  assert.equal(result.subpixelBits, 4);
  assert.equal(result.wrong, 0, "the kernel's samples within masks are the GPU's");
  assert.equal(result.halvedWrong, 0, "and its pixels the GPU's");
  assert.equal(result.backendWrong, 0, "the CPU backend's samples are the GPU's");
  assert.equal(result.backendHalvedWrong, 0, "and its pixels");
}
