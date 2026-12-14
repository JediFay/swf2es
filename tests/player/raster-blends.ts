// The CPU backend's layers (@swf2es/render/cpu over native's raster.zig)
// against the WebGL backend's snapshot: random scenes in Chrome's software
// GL, SwiftShader. Layers as the view makes them, between LAYER_BEGIN and
// LAYER_END, planned into LAYER_PUSH and LAYER_POP: in every blend mode and
// as alpha masks, nested, under colour transforms, drawn for their blend
// mode alone (fresh) and reading what is below as such a layer does
// (below), the bitmaps of their filters (solid), within masks and holding
// masks, over rectangles within the target, across its sides and past
// them, and over targets of more samples than the kernel draws at a time;
// filtered layers of no filters, halved to the bitmap's pixels and back,
// some held (HOLD_PUSH, HELD); a layer of one flat fill in a mode that
// blendsDirect, drawn straight onto what is below. Within them, fills of
// one colour, of three, of a bitmap read each way, of linear and radial
// gradients, at 1, 2 and 4 samples a side. Other scenes are of commands no
// planner writes, which both backends draw: any mode with any of the
// flags, an alpha mask reading below, a layer never popped.
//
// The samples, a layer 1, 2 or 4 times the bitmap's size not yet halved,
// must be the GPU's byte for byte, and the pixels halved from them too.
// Each formula is mutated in turn, the scene drawn again on the CPU with
// one of its modes or flags changed: a mutation must change the samples in
// a good part of the scenes that hold it, or the scenes do not test it.
//
// --gpu runs on the machine's GPU, whose rasterizer is another: it reports
// how far the samples are apart, and asserts nothing of them.
//
//   node tests/player/raster-blends.ts [--gpu] [cases, 1500]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  subpixelBits: number;
  cases: number;
  /** The samples' channels compared, those that differ, the furthest apart, the scenes with any. */
  channels: number;
  wrong: number;
  furthest: number;
  wrongCases: number;
  /** The halved pixels' channels, and those that differ. */
  halved: number;
  halvedWrong: number;
  halvedFurthest: number;
  /** Scenes left out by `supports` or refused by the kernel. */
  leftOut: number;
  /** Composites by mode name, layers drawn straight, held and halved ones, and their flags. */
  modes: Record<string, number>;
  direct: Record<string, number>;
  held: number;
  coarse: number;
  fresh: number;
  belows: number;
  solid: number;
  colored: number;
  masked: number;
  maskedWithin: number;
  nested: number;
  crossing: number;
  banded: number;
  unpopped: number;
  /** Fills drawn in layers, by paint. */
  paints: Record<string, number>;
  /** By formula mutated: scenes that held it, and those whose samples the mutation changed. */
  mutations: Record<string, [held: number, changed: number]>;
  kinds: Record<string, [cases: number, wrong: number]>;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");
const cases = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 1500);

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const R = await import("/render/index.js");
    const { RAMP_BYTES, RAMP_COUNT, RAMP_LINEAR, RAMP_RATIOS, RAMP_COLORS } = await import("/render/ramps.js");
    const { WebGLBackend } = await import("/render/webgl/index.js");
    const { CpuBackend } = await import("/render/cpu/index.js");
    const backend = WebGLBackend.onCanvas(undefined, { antialias: false, stencil: true, alpha: true });
    const gl = backend.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const subpixelBits = gl.getParameter(gl.SUBPIXEL_BITS);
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

    let seed = 47;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const below = (n) => Math.floor(rand() * n);
    const WRAP_BITS = [R.CLAMP, R.REPEAT, R.MIRROR];
    // The stage's pixel, read by the stage fill program, compares a layer's stage row.
    const PAINTS = ["one colour", "three colours", "bitmap", "linear", "radial", "stage's pixel"];
    const MODES = R.BLEND_NAMES.map((_, mode) => mode).concat([R.ALPHA_MASK]);
    const nameOf = (mode) => (mode === R.ALPHA_MASK ? "alpha mask" : R.BLEND_NAMES[mode]);
    const DIRECT = MODES.filter((mode) => R.blendsDirect(mode)).map((mode) => "direct " + nameOf(mode));
    // The formulas mutated, a scene of its own each in turn.
    const FORMULAS = [...MODES.map(nameOf), ...DIRECT, "below 1", "below 2", "below 3", "fresh", "solid",
      "colour transform", "halved"];
    let formulas = 0;

    function both(add) {
      const handle = add(textures);
      const twin = add(cpuTextures);
      if (!handle || !twin || twin.id !== handle.id || twin.generation !== handle.generation) {
        throw new Error("the two registries' textures are not one another's");
      }

      return handle;
    }

    // A bitmap of random premultiplied texels, some clear, and two gradients' ramps.
    const bitmap = { width: 7, height: 5, bytes: new Uint8Array(7 * 5 * 4) };
    for (let i = 0; i < bitmap.bytes.length; i += 4) {
      const a = [255, 255, 0, below(256)][below(4)];
      bitmap.bytes.set([Math.round((below(256) * a) / 255), Math.round((below(256) * a) / 255),
        Math.round((below(256) * a) / 255), a], i);
    }

    bitmap.handle = both((registry) => registry.add(bitmap.width, bitmap.height, bitmap.bytes.slice()));
    const ramps = [];
    for (let k = 0; k < 2; k++) {
      const record = new Uint8Array(RAMP_BYTES);
      const count = 2 + below(3);
      record[RAMP_COUNT] = count;
      record[RAMP_LINEAR] = 0;
      for (let i = 0; i < count; i++) {
        record[RAMP_RATIOS + i] = Math.round((i * 255) / (count - 1));
        record.set([below(256), below(256), below(256), [255, 255, 0, below(256)][below(4)]], RAMP_COLORS + i * 4);
      }

      const handle = both((registry) => registry.addRamp(record.slice()));
      ramps.push({ handle, line: textures.lineOf(handle.id) });
    }

    /** A colour transform, or none, as a row's. */
    function transform() {
      switch (below(4)) {
        case 0:
          return { rMul: 1, gMul: 1, bMul: 1, aMul: 0.5, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
        case 1:
          return { rMul: rand() * 2, gMul: rand(), bMul: rand() * 1.5, aMul: rand() * 1.2,
            rAdd: Math.round(rand() * 200 - 100), gAdd: Math.round(rand() * 40 - 20),
            bAdd: Math.round(rand() * 100), aAdd: Math.round(rand() * 60 - 20) };
        default:
          return null;
      }
    }

    /**
     * A draw of \`paint\` over (x0, y0) to (x1, y1) of the stage, a rectangle's two triangles or,
     * \`flat\` false, a few triangles about it; under a row that may turn it.
     */
    function drawOf(x0, y0, x1, y1, paint, flat) {
      const points = [];
      const indices = [];
      if (flat || below(2) === 0) {
        points.push(x0, y0, x1, y0, x1, y1, x0, y1);
        indices.push(0, 1, 2, 0, 2, 3);
      } else {
        for (let i = 0, n = 1 + below(3); i < n; i++) {
          for (let v = 0; v < 3; v++) {
            points.push(x0 + rand() * (x1 - x0) * 1.4 - (x1 - x0) * 0.2, y0 + rand() * (y1 - y0) * 1.4 - (y1 - y0) * 0.2);
            indices.push(indices.length);
          }
        }
      }

      let m = [1, 0, 0, 1, 0, 0];
      if (!flat && rand() < 0.3) {
        const turn = rand() * Math.PI * 2;
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        m = [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), cx, cy];
        for (let i = 0; i < points.length; i += 2) {
          points[i] -= cx;
          points[i + 1] -= cy;
        }
      }

      const name = PAINTS[paint];
      const count = points.length / 2;
      const colors = new Uint32Array(count);
      const alpha = [255, 255, 128, below(256)][below(4)];
      const one = () => ((alpha << 24) | below(1 << 24)) >>> 0;
      const first = name === "one colour" || name === "three colours" ? one() : ((alpha << 24) | 0xffffff) >>> 0;
      for (let i = 0; i < count; i++) {
        colors[i] = name === "three colours" ? one() : first;
      }

      const draw = { positions: Float32Array.from(points), colors, indices: Uint32Array.from(indices), m,
        ct: transform(), paint: name, snap: rand() < 0.2, texels: null, texture: -1, sampler: 0, ramp: null,
        focal: 0, least: 0, flat };
      const stage = new Float32Array(points.length);
      for (let i = 0; i < points.length; i += 2) {
        stage[i] = m[0] * points[i] + m[2] * points[i + 1] + m[4];
        stage[i + 1] = m[1] * points[i] + m[3] * points[i + 1] + m[5];
      }

      const mapped = (t) => {
        draw.texels = new Float32Array(points.length);
        for (let i = 0; i < points.length; i += 2) {
          draw.texels[i] = t[0] * stage[i] + t[2] * stage[i + 1] + t[4];
          draw.texels[i + 1] = t[1] * stage[i] + t[3] * stage[i + 1] + t[5];
        }
      };
      const wrap = below(3);
      const w = Math.max(1, x1 - x0);
      switch (name) {
        case "bitmap": {
          const scale = (0.3 + rand() * 2) * (bitmap.width / w);
          mapped([scale, rand() - 0.5, rand() - 0.5, scale, (rand() - 0.5) * 8, (rand() - 0.5) * 8]);
          draw.texture = bitmap.handle.id;
          draw.sampler = WRAP_BITS[wrap] | (below(2) ? R.SMOOTH : 0);
          break;
        }

        case "linear": {
          const turn = rand() * Math.PI * 2;
          const scale = 256 / ((0.3 + rand() * 2) * w);
          mapped([Math.cos(turn) * scale, 0, Math.sin(turn) * scale, 0, (rand() - 0.3) * 256, 0.5]);
          draw.ramp = ramps[below(ramps.length)];
          draw.texture = draw.ramp.handle.id;
          draw.sampler = WRAP_BITS[wrap];
          break;
        }

        case "radial": {
          const radius = (0.2 + rand() * 1.2) * w;
          const cx = x0 + rand() * w;
          const cy = y0 + rand() * Math.max(1, y1 - y0);
          mapped([1 / radius, 0, 0, 1 / radius, -cx / radius, -cy / radius]);
          draw.ramp = ramps[below(ramps.length)];
          draw.texture = draw.ramp.handle.id;
          draw.focal = [0, 0, 0.6, -0.9][below(4)];
          draw.least = wrap === 0 && draw.focal === 0 ? 8 : 0;
          draw.sampler = WRAP_BITS[wrap] | R.RADIAL_FILL;
          break;
        }

        case "stage's pixel":
          // A collapsed repeating bitmap's fill, which the stage fill program alone draws.
          draw.texels = new Float32Array(points.length).fill(R.TARGET_TEXEL);
          draw.texture = bitmap.handle.id;
          draw.sampler = R.REPEAT;
          break;
        default:
      }

      return draw;
    }

    /** \`draw\` added to both registries, under a new row, and named by the scene list. */
    function enter(draw, ids) {
      const data = { positions: draw.positions, colors: draw.colors, indices: draw.indices };
      if (draw.texels) {
        data.texels = draw.texels;
      }

      if (draw.flat) {
        data.flat = true;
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

      scene.draw(handle.id, draw.row, R.NORMAL, draw.texture, draw.sampler | (draw.snap ? R.SNAP : 0));
    }

    function halve(samples, width, height) {
      const w = width / 2;
      const out = new Uint8Array(w * (height / 2) * 4);
      for (let i = 0; i < out.length; i++) {
        const at = (Math.floor(i / (w * 4)) * 2 * width + (Math.floor(i / 4) % w) * 2) * 4 + (i & 3);
        out[i] = (samples[at] + samples[at + 4] + samples[at + width * 4] + samples[at + width * 4 + 4] + 2) >> 2;
      }

      return out;
    }

    const result = { renderer, subpixelBits, cases: ${cases}, channels: 0, wrong: 0, furthest: 0, wrongCases: 0,
      halved: 0, halvedWrong: 0, halvedFurthest: 0, leftOut: 0, modes: {}, direct: {}, held: 0, coarse: 0,
      fresh: 0, belows: 0, solid: 0, colored: 0, masked: 0, maskedWithin: 0, nested: 0, crossing: 0, banded: 0,
      unpopped: 0, paints: {}, mutations: {}, kinds: {}, examples: [] };

    for (let k = 0; k < ${cases}; k++) {
      const n = 1 << (k % 3);
      let formula = "";
      let mutation = -1;
      const kind = k % 6 === 5 ? "by hand" : k % 6 === 4 ? "formula" : "planned";
      // One scene in five of more samples than the kernel draws at a time.
      const large = k % 5 === 2;
      const w = large ? Math.floor((270 + below(60)) / n) : 4 + below(Math.floor(80 / n));
      const h = large ? Math.floor((270 + below(60)) / n) : 4 + below(Math.floor(80 / n));
      const W = w * n;
      const H = h * n;
      const ids = [];
      scene.reset();
      rows.reset();
      filters.reset();
      const background = [0, 0xff336699, 0x80ffffff, 0xff000000][below(4)];
      let deepest = 0;
      let held = false;

      /**
       * A layer's rectangle of the target's samples about an area, the layer's it is in or the
       * target's: within it, across its sides, now and then past them; on whole pixels where halved.
       */
      const rectOf = (pixel, area = [0, 0, W, H]) => {
        const [ax, ay, aw, ah] = area;
        const at = (v) => Math.floor(v / pixel) * pixel;
        const x = at(ax + rand() * aw * 0.9 - aw * 0.25);
        const y = at(ay + rand() * ah * 0.9 - ah * 0.25);
        const width = Math.max(pixel, at(pixel + aw * (0.25 + rand())));
        const height = Math.max(pixel, at(pixel + ah * (0.25 + rand())));
        if (x < 0 || y < 0 || x + width > W || y + height > H) {
          result.crossing++;
        }

        // The kernel's bands: whole pixels' rows of samples, as many as fit in 65536 samples.
        const band = Math.max(1, Math.floor(65536 / (W * n))) * n;
        if (Math.floor(Math.max(0, y) / band) !== Math.floor((Math.min(H, y + height) - 1) / band)) {
          result.banded++;
        }

        return [x, y, width, height];
      };
      // Fills and masks about an area of the stage, a layer's where they are in one.
      const whole = [0, 0, w, h];
      const fill = (area = whole) => {
        const [ax, ay, aw, ah] = area;
        const x0 = ax + rand() * aw * 1.2 - aw * 0.2;
        const y0 = ay + rand() * ah * 1.2 - ah * 0.2;
        const paint = below(PAINTS.length);
        const draw = drawOf(x0, y0, x0 + 1 + rand() * aw, y0 + 1 + rand() * ah, paint, false);
        result.paints[draw.paint] = (result.paints[draw.paint] ?? 0) + 1;
        enter(draw, ids);
      };
      const maskOf = (area = whole) => {
        const [ax, ay, aw, ah] = area;
        scene.marker(R.MASK_BEGIN);
        const first = scene.length;
        const x0 = ax + rand() * aw * 0.8 - aw * 0.1;
        const y0 = ay + rand() * ah * 0.8 - ah * 0.1;
        enter(drawOf(x0, y0, x0 + 2 + rand() * aw * 0.8, y0 + 2 + rand() * ah * 0.8, 0, false), ids);
        const count = scene.length - first;
        scene.marker(R.MASK_USE, first, count);
        return [first, count];
      };

      if (kind === "planned") {
        let budget = 14;
        const within = (level, inLayer, area) => {
          for (let i = 1 + below(3); i > 0 && budget > 0; i--) {
            budget--;
            const what = below(10);
            if (what < 4 && level < 4) {
              // A layer: its mode, flags and colour transform, and what it holds.
              const mode = MODES[below(MODES.length)];
              const direct = R.blendsDirect(mode) && below(3) === 0;
              const filtered = !direct && mode !== R.ALPHA_MASK && below(4) === 0;
              const fresh = below(4) === 0;
              const layer = scene.layerBegin(filtered ? 0 : -1, -1, undefined, !direct && below(3) === 0, fresh);
              const rect = rectOf(filtered ? n : 1, area.map((v) => v * n));
              scene.layerRect(layer, ...rect);
              const inner = rect.map((v) => v / n);
              scene.below[layer] = below(3) === 0 ? 1 + below(3) : 0;
              scene.solids[layer] = filtered && below(2) ? 1 : 0;
              const ct = below(3) === 0 ? transform() : null;
              const row = ct ? rows.add(1, 0, 0, 1, 0, 0, ct) : -1;
              deepest = Math.max(deepest, level + 1);
              if (direct) {
                // One flat fill alone: a bitmap's quad, or a rectangle of one colour.
                const x0 = inner[0] + rand() * inner[2] * 1.2 - inner[2] * 0.2;
                const y0 = inner[1] + rand() * inner[3] * 1.2 - inner[3] * 0.2;
                const paint = [0, 2, 2, 3][below(4)];
                const draw = drawOf(x0, y0, x0 + 1 + rand() * inner[2], y0 + 1 + rand() * inner[3], paint, true);
                result.paints[draw.paint] = (result.paints[draw.paint] ?? 0) + 1;
                enter(draw, ids);
              } else {
                within(level + 1, true, inner);
              }

              let chain = -1;
              if (filtered) {
                chain = filters.close();
              }

              scene.layerEnd(mode, row, chain);
              result.colored += row >= 0 ? 1 : 0;
            } else if (what < 6 && level < 4) {
              const [first, count] = maskOf(area);
              if (inLayer) {
                result.maskedWithin++;
              } else {
                result.masked++;
              }

              within(level + 1, inLayer, area);
              scene.marker(R.MASK_POP, first, count);
            } else {
              fill(area);
            }
          }
        };

        within(0, false, whole);
        R.plan(scene, background, commands);
      } else if (kind === "formula") {
        // One formula in a scene that shows it: what is below a fill of the whole target or of
        // part of it, a layer over most of the target holding fills about it, composited in
        // the formula's mode, and the command it turns on to be mutated (mutation).
        commands.reset();
        formula = FORMULAS[formulas++ % FORMULAS.length];
        const [x, y, width, height] = rectOf(formula === "halved" ? n : 1, [W * 0.1, H * 0.1, W * 0.8, H * 0.8]);
        const area = [x / n, y / n, width / n, height / n];
        const under = scene.length;
        const part = [rand() * w * 0.5, rand() * h * 0.5, w * 0.5, h * 0.5];
        // Rectangles, the whole target's and the part's, which the layer surely meets.
        for (const [px, py, pw, ph] of [[-1, -1, w + 2, h + 2], part]) {
          // Not the stage's pixel, whose texel may be clear, which no formula reads otherwise.
          const paint = below(PAINTS.length - 1);
          enter(drawOf(px, py, px + pw, py + ph, paint, true), ids);
          result.paints[PAINTS[paint]] = (result.paints[PAINTS[paint]] ?? 0) + 1;
        }

        const inside = scene.length;
        const count = 1 + below(3);
        for (let i = 0; i < count; i++) {
          fill(area);
        }

        const flatAt = scene.length;
        const paint = [0, 2, 2, 3][below(4)];
        enter(drawOf(area[0] + rand() * area[2] * 0.3, area[1] + rand() * area[3] * 0.3,
          area[0] + area[2] * (0.6 + rand() * 0.5), area[1] + area[3] * (0.6 + rand() * 0.5), paint, true), ids);
        result.paints[PAINTS[paint]] = (result.paints[PAINTS[paint]] ?? 0) + 1;
        const alpha = (background >>> 24) / 255;
        commands.push(R.CLEAR, commands.param4((((background >> 16) & 0xff) / 255) * alpha,
          (((background >> 8) & 0xff) / 255) * alpha, ((background & 0xff) / 255) * alpha, alpha));
        commands.opaqueStage = alpha === 1;
        const reading = [R.MULTIPLY, R.LIGHTEN, R.DARKEN, R.DIFFERENCE, R.SUBTRACT, R.INVERT, R.ALPHA, R.ERASE,
          R.OVERLAY, R.HARDLIGHT];
        const layer = (flags, c) => commands.push(R.LAYER_PUSH, commands.param8(x, y, width, height, 0, 0, -1, -1), flags, c);
        const outer = (c) => {
          // A layer of the whole target, holding part of what is below.
          commands.push(R.LAYER_PUSH, commands.param8(0, 0, W, H, 0, 0, -1, -1), 2, c);
          commands.push(R.RUN, under + 1, 1, R.NORMAL);
        };
        const ct = transform() ?? { rMul: 0.5, gMul: 1.5, bMul: 1, aMul: 0.7, rAdd: 20, gAdd: -10, bAdd: 0, aAdd: 0 };
        const mode = MODES.find((m) => nameOf(m) === formula.replace("direct ", ""));
        if (mode !== undefined && formula.startsWith("direct ")) {
          commands.push(R.RUN, under, 2, R.NORMAL);
          layer(0, below(4) === 0 ? 1 : 0);
          commands.push(R.RUN, flatAt, 1, R.NORMAL);
          commands.push(R.LAYER_POP, mode, below(3) === 0 ? rows.add(1, 0, 0, 1, 0, 0, ct) : -1, -1);
          mutation = commands.length - 1;
        } else if (mode !== undefined) {
          commands.push(R.RUN, under, 2, R.NORMAL);
          layer(2, 0);
          commands.push(R.RUN, inside, count, R.NORMAL);
          commands.push(R.LAYER_POP, mode, -1, -1);
          mutation = commands.length - 1;
        } else {
          switch (formula) {
            case "below 1":
            case "below 2":
            case "below 3":
              outer(1);
              layer(2, Number(formula.slice(-1)) << 1);
              mutation = commands.length - 1;
              // The flat rectangle too, over most of the layer, and so over what is below.
              commands.push(R.RUN, inside, count + 1, R.NORMAL);
              // What is below inverted or subtracted keeps its alpha, which is all alpha and
              // erase read of it: those show only what is below cleared.
              {
                const modes = formula === "below 3" ? reading : reading.filter((m) => m !== R.ALPHA && m !== R.ERASE);
                commands.push(R.LAYER_POP, modes[below(modes.length)], -1, -1);
              }
              commands.push(R.LAYER_POP, R.NORMAL, -1, -1);
              break;
            case "fresh":
              outer(1);
              mutation = commands.length - 2;
              layer(2, 0);
              commands.push(R.RUN, inside, count + 1, R.NORMAL);
              commands.push(R.LAYER_POP, [R.INVERT, R.SUBTRACT, R.ALPHA, R.ERASE][below(4)], -1, -1);
              commands.push(R.LAYER_POP, R.NORMAL, -1, -1);
              break;
            case "solid":
              commands.push(R.RUN, under, 2, R.NORMAL);
              layer(R.LAYER_SOLID, 0);
              mutation = commands.length - 1;
              commands.push(R.RUN, inside, count, R.NORMAL);
              commands.push(R.LAYER_POP, R.ALPHA, -1, -1);
              break;
            case "colour transform":
              commands.push(R.RUN, under, 2, R.NORMAL);
              layer(2, 0);
              commands.push(R.RUN, inside, count, R.NORMAL);
              commands.push(R.LAYER_POP, MODES[below(MODES.length)], rows.add(1, 0, 0, 1, 0, 0, ct), -1);
              mutation = commands.length - 1;
              break;
            default:
              // Halved: a filtered layer of no filters.
              commands.push(R.RUN, under, 2, R.NORMAL);
              layer(R.LAYER_FILTERED, 0);
              commands.push(R.RUN, inside, count, R.NORMAL);
              commands.push(R.FILTER, filters.close());
              mutation = commands.length - 1;
              commands.push(R.LAYER_POP, MODES[below(MODES.length)], -1, -1);
          }
        }
      } else {
        // Commands no planner writes: layers in any mode with any flags, an alpha mask reading
        // below, some never popped, masks between, a CLEAR at the target's level.
        commands.reset();
        const pool = 4 + below(5);
        const first = scene.length;
        for (let i = 0; i < pool; i++) {
          fill();
        }

        const flatAt = scene.length;
        const x0 = rand() * w * 0.5;
        const y0 = rand() * h * 0.5;
        enter(drawOf(x0, y0, x0 + 1 + rand() * w, y0 + 1 + rand() * h, 0, true), ids);
        const alpha = (background >>> 24) / 255;
        commands.push(R.CLEAR, commands.param4((((background >> 16) & 0xff) / 255) * alpha,
          (((background >> 8) & 0xff) / 255) * alpha, ((background & 0xff) / 255) * alpha, alpha));
        commands.opaqueStage = alpha === 1;
        let open = 0;
        let masks = [0];
        for (let step = 6 + below(10); step > 0; step--) {
          const what = below(12);
          if (what < 3) {
            commands.push(R.RUN, first + below(pool), 1, R.NORMAL);
          } else if (what < 6 && open < 4) {
            const [x, y, width, height] = rectOf(1);
            const flags = [0, 0, 2, R.LAYER_SOLID, R.LAYER_FILTERED | R.LAYER_SOLID][below(5)];
            commands.push(R.LAYER_PUSH, commands.param8(x, y, width, height, 0, 0, -1, -1),
              flags & R.LAYER_FILTERED ? 0 : flags, below(2) | (below(4) << 1));
            open++;
            masks.push(0);
            deepest = Math.max(deepest, open);
          } else if (what < 8 && open > 0) {
            const mode = MODES[below(MODES.length)];
            const ct = below(3) === 0 ? transform() : null;
            commands.push(R.LAYER_POP, mode, ct ? rows.add(1, 0, 0, 1, 0, 0, ct) : -1, -1);
            open--;
            masks.pop();
          } else if (what < 9) {
            // A layer of one flat fill, drawn straight where its mode blendsDirect.
            const [x, y, width, height] = rectOf(1);
            commands.push(R.LAYER_PUSH, commands.param8(x, y, width, height, 0, 0, -1, -1), 0, below(2) | (below(4) << 1));
            commands.push(R.RUN, flatAt, 1, R.NORMAL);
            commands.push(R.LAYER_POP, MODES[below(MODES.length)], -1, -1);
          } else if (what < 11) {
            const [at, count] = [first + below(pool), 1];
            const top = masks.length - 1;
            if (masks[top] > 0 && below(2)) {
              commands.push(R.STENCIL_POP, at, count);
              masks[top]--;
            } else {
              commands.push(R.STENCIL_PUSH, at, count);
              masks[top]++;
            }
          } else if (open === 0) {
            commands.push(R.CLEAR, commands.param4(0.1, 0.2, 0.3, 0.5));
          }
        }

        result.unpopped += open > 0 ? 1 : 0;
      }

      // What the commands hold, by what each composite reads.
      {
        const ops = commands.ops;
        const stack = [];
        for (let c = 0; c < commands.length; c++) {
          const op = ops[c * 4];
          if (op === R.LAYER_PUSH) {
            const a = c * 4;
            const direct = ops[a + 2] === 0 && c + 2 < commands.length && ops[a + 4] === R.RUN &&
              ops[a + 6] === 1 && ops[a + 8] === R.LAYER_POP && R.blendsDirect(ops[a + 9]);
            stack.push({ direct, below: ops[a + 3] >> 1, fresh: ops[a + 3] & 1 });
            result.belows += ops[a + 3] >> 1 ? 1 : 0;
            result.solid += ops[a + 2] & R.LAYER_SOLID ? 1 : 0;
            result.nested += stack.length > 1 ? 1 : 0;
          } else if (op === R.FILTER) {
            result.coarse += n > 1 ? 1 : 0;
          } else if (op === R.LAYER_POP) {
            const open = stack.pop();
            const name = nameOf(ops[c * 4 + 1]);
            const top = stack[stack.length - 1];
            result.fresh += top && top.fresh ? 1 : 0;
            if (open && open.direct) {
              result.direct[name] = (result.direct[name] ?? 0) + 1;
            } else {
              result.modes[name] = (result.modes[name] ?? 0) + 1;
            }
          } else if (op === R.HELD) {
            held = true;
            result.held++;
            result.coarse += n > 1 ? 1 : 0;
            const name = nameOf(R.operandMode(ops[c * 4 + 2]));
            result.modes[name] = (result.modes[name] ?? 0) + 1;
          }
        }
      }

      const target = { width: W, height: H, scale: n, x: 0, y: 0, resolution: 1, pixel: n, filterPixel: n };
      const snapshot = (width, height, samples) => backend.snapshot(
        commands, scene, rows, geometries, textures, filters, keeps, target, width, height, samples);
      const cpuSnapshot = (width, height, samples) => cpu.snapshot(
        commands, scene, rows, cpuGeometries, cpuTextures, filters, cpuKeeps, target, width, height, samples);
      const samples = snapshot(W, H, 1);
      const pixels = n > 1 ? snapshot(w, h, n) : samples;
      const leftOut = cpu.unsupported + cpu.refused;
      const own = cpuSnapshot(W, H, 1);
      const ownPixels = n > 1 ? cpuSnapshot(w, h, n) : own;
      const missed = cpu.unsupported + cpu.refused - leftOut;
      result.leftOut += missed;
      if (missed && result.examples.length < 10) {
        result.examples.push("case " + k + " (" + kind + ", " + w + "x" + h + " at " + n + ") left out");
      }

      // The formula's command mutated, the scene drawn again on the CPU: its samples must change.
      if (formula && !(formula === "halved" && n === 1)) {
        const ops = commands.ops;
        const at = mutation * 4;
        const saved = ops.slice(0, commands.length * 4);
        switch (ops[at]) {
          case R.LAYER_POP: {
            const mode = ops[at + 1];
            if (formula === "colour transform") {
              ops[at + 2] = -1;
            } else if (formula.startsWith("direct ")) {
              // Another mode drawn straight, whose formula is another.
              ops[at + 1] = mode === R.MULTIPLY ? R.SCREEN : R.MULTIPLY;
            } else {
              ops[at + 1] = mode === R.NORMAL || mode === R.LAYER ? R.MULTIPLY : mode === R.MULTIPLY ? R.SCREEN : R.NORMAL;
            }

            break;
          }

          case R.LAYER_PUSH:
            if (formula === "solid") {
              ops[at + 2] &= ~R.LAYER_SOLID;
            } else if (formula === "fresh") {
              ops[at + 3] &= ~1;
            } else {
              ops[at + 3] &= 1;
            }

            break;
          default:
            // A FILTER left out: the layer composited unhalved, as one of no filters.
            ops[at] = R.RUN;
            ops[at + 1] = 0;
            ops[at + 2] = 0;
            ops[at + 3] = R.NORMAL;
        }

        const stats = (result.mutations[formula] ??= [0, 0]);
        stats[0]++;
        const mutated = cpuSnapshot(W, H, 1);
        stats[1] += mutated.some((byte, i) => byte !== samples[i]) ? 1 : 0;
        ops.set(saved);
      }

      for (const id of ids) {
        geometries.remove(id);
        cpuGeometries.remove(id);
      }

      geometries.endFrame();
      cpuGeometries.endFrame();

      let wrong = 0;
      let furthest = 0;
      for (let i = 0; i < samples.length; i++) {
        wrong += own[i] !== samples[i] ? 1 : 0;
        furthest = Math.max(furthest, Math.abs(own[i] - samples[i]));
      }

      const stats = (result.kinds[kind + (held ? ", held" : "")] ??= [0, 0]);
      stats[0]++;
      stats[1] += wrong;
      result.channels += samples.length;
      result.wrong += wrong;
      result.furthest = Math.max(result.furthest, furthest);
      result.wrongCases += wrong ? 1 : 0;
      if (wrong && result.examples.length < 10) {
        const at = own.findIndex((byte, i) => byte !== samples[i]);
        result.examples.push("case " + k + " (" + kind + ", " + w + "x" + h + " at " + n + ", " + deepest +
          " deep): " + wrong + " channels, furthest " + furthest + ", the first at sample " + (at >> 2) +
          " channel " + (at & 3) + ", " + own[at] + " for the GPU's " + samples[at]);
      }

      let halved = samples;
      for (let side = n; side > 1; side /= 2) {
        halved = halve(halved, w * side, h * side);
      }

      for (let i = 0; i < pixels.length && n > 1; i++) {
        result.halved++;
        result.halvedWrong += ownPixels[i] !== pixels[i] ? 1 : 0;
        result.halvedFurthest = Math.max(result.halvedFurthest, Math.abs(ownPixels[i] - pixels[i]));
        if (!wrong && pixels[i] !== halved[i] && result.examples.length < 10) {
          result.examples.push("case " + k + ": the GPU's pixels are not its samples halved");
          break;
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
const counts = (record: Record<string, number>) =>
  Object.entries(record)
    .sort()
    .map(([name, count]) => `${count} ${name}`)
    .join(", ");
console.log(
  `raster kernel's layers: ${result.cases} scenes on ${result.renderer} (${result.subpixelBits} sub-pixel bits): ${result.wrong} of ${result.channels} sample channels differ, the furthest by ${result.furthest}, in ${result.wrongCases} scenes; ${result.halvedWrong} of ${result.halved} halved channels differ, the furthest by ${result.halvedFurthest}; ${result.leftOut} scenes left out or refused`,
);
console.log(`  composites: ${counts(result.modes)}`);
console.log(`  drawn straight: ${counts(result.direct)}`);
console.log(
  `  ${result.held} held, ${result.coarse} halved to pixels, ${result.nested} nested, ${result.fresh} onto fresh layers, ${result.belows} reading below, ${result.solid} solid, ${result.colored} colour-transformed; ${result.masked} masks over layers, ${result.maskedWithin} within them; ${result.crossing} layers across the target's sides, ${result.banded} over several bands; ${result.unpopped} scenes with a layer never popped`,
);
console.log(`  fills: ${counts(result.paints)}`);
for (const [kind, [count, wrong]] of Object.entries(result.kinds).sort()) {
  console.log(`  ${kind}: ${count} scenes, ${wrong} channels differ`);
}

for (const [key, [held, changed]] of Object.entries(result.mutations).sort()) {
  console.log(`  mutated ${key}: ${changed} of ${held} scenes changed`);
}

for (const example of result.examples) {
  console.log(`  ${example}`);
}

const scenes = result.cases;
const names = [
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
  "alpha",
  "erase",
  "overlay",
  "hardlight",
  "alpha mask",
];
for (const name of names) {
  assert.ok((result.modes[name] ?? 0) > scenes / 40, `layers were composited in ${name}`);
}

for (const name of [
  "multiply",
  "screen",
  "lighten",
  "darken",
  "difference",
  "add",
  "overlay",
  "hardlight",
  "invert",
]) {
  assert.ok((result.direct[name] ?? 0) > scenes / 200, `layers in ${name} were drawn straight`);
}

// Each formula's scenes see it: mutated, most of them draw otherwise.
const formulas = Object.keys(result.mutations);
assert.equal(formulas.length, names.length + 9 + 7, "every formula was mutated");
for (const [key, [held, changed]] of Object.entries(result.mutations)) {
  assert.ok(held >= Math.min(4, scenes / 400) && changed > held * 0.6, `a change of ${key} shows`);
}

for (const paint of [
  "one colour",
  "three colours",
  "bitmap",
  "linear",
  "radial",
  "stage's pixel",
]) {
  assert.ok((result.paints[paint] ?? 0) > scenes / 4, `fills of ${paint} were drawn`);
}

assert.ok(result.held > scenes / 100, "layers were held");
assert.ok(
  result.nested > scenes / 4 && result.crossing > scenes,
  "layers nested and crossed the target's sides",
);
assert.ok(result.banded > scenes / 50, "layers spanned bands");
assert.ok(
  result.masked > scenes / 4 && result.maskedWithin > scenes / 4,
  "masks lay over and within layers",
);
assert.ok(result.unpopped > scenes / 100, "layers were left unpopped");
assert.equal(result.leftOut, 0, "the CPU backend drew every scene");
if (!gpu) {
  assert.match(result.renderer, /SwiftShader/, "software GL is SwiftShader");
  assert.equal(result.subpixelBits, 4);
  assert.equal(result.wrong, 0, "the CPU backend's samples are the GPU's");
  assert.equal(result.halvedWrong, 0, "and its pixels");
}
