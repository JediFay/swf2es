// The CPU backend's filtered layers (@swf2es/render/cpu, docs/cpu-raster.md
// slice 4c) against the WebGL backend's snapshot: random filtered draws in
// Chrome's software GL, SwiftShader. Each a draw into a bitmap at 1, 2 or 4
// samples a side, over fills of its own, of a layer of fills with a chain of
// one to three filters as the player plans them at a unit a pixel
// (planFilters): blurs, glows, drop shadows, bevels, gradient glows and
// bevels, colour matrices, convolutions and displacement maps, of random
// values; held (HOLD_PUSH, HELD) or under FILTER where it holds a layer of
// its own, now and then a filtered one, composited in a blend mode, now and
// then colour-transformed. The CPU draws the layer, halves it to the
// bitmap's pixels and runs the chain through native's kernels, as
// applyFilter runs them; the GPU through its passes.
//
// It measures how far the CPU's pixels are from the GPU's: the furthest
// channel, and the channels further than FILTERED_TOLERANCE as a share of
// the filtered layers' pixels, of each kind of filter and by what the
// chain does; and asserts PLAIN_OUTLIERS and PLAIN_FURTHEST of the draws
// with no filter that reads straight colour. The rest it reports: a colour
// matrix, a convolution or a displacement divides by alpha, which makes a
// level at a low alpha tens, after another filter or at the object's
// anti-aliased edges. ALPHA on a non-solid layer keeps what is below
// at zero alpha and drops nearly all of it at one.
//
// --threads N draws the CPU's bands on N Web Workers besides the page's,
// however small the draw, and prints a digest of every CPU draw's pixels,
// which must be the same as without.
//
// --gpu runs on the machine's GPU, whose passes round otherwise: it reports,
// and asserts nothing of the pixels. --bench times instead a draw of one
// filtered layer of a few chains at a few sizes, at 1 and 4 samples, by each
// backend: the median of --runs (15) after a warm-up, the GPU's with its
// read back, as a snapshot is.
//
//   node tests/player/raster-filters.ts [--gpu] [--threads N] [cases, 600]
//   node tests/player/raster-filters.ts --bench [--gpu] [--runs N]
import assert from "node:assert/strict";
import { FILTERED_OUTLIERS, FILTERED_TOLERANCE } from "./check-drawer.ts";
import { withPage } from "./chrome.ts";

interface Measure {
  draws: number;
  pixels: number;
  /** Channels past FILTERED_TOLERANCE, the largest share of a draw's filtered pixels they came to. */
  outliers: number;
  share: number;
  furthest: number;
  /** At each of LEVELS, the largest share of a draw's filtered pixels its channels past it came to. */
  shares: number[];
}

/**
 * Channels past FILTERED_TOLERANCE per filtered pixel, and maximum
 * channel difference, for the plain group. The original 600 draws
 * reached 33.1 per 1,000 pixels. With the current filter boxes they
 * reach 31.7. A shadow's strength can amplify the blur's rounding,
 * and a gradient glow can jump to a different colour when two stops
 * are close (case 61, a difference of 35).
 */
const PLAIN_OUTLIERS = 34 / 1000;
const PLAIN_FURTHEST = 35;

/** The tolerances the share of outliers is measured at, besides FILTERED_TOLERANCE. */
const LEVELS = [1, 2, 3, 4, 6, 8, 16, 32];

interface Result {
  renderer: string;
  /** FNV-1a of every CPU draw's pixels, which threads must not change. */
  digest: number;
  threadBands: number;
  cases: number;
  leftOut: number;
  probes: number;
  edges: string[];
  held: number;
  nested: number;
  modes: Record<string, number>;
  /** All draws, and those whose chain holds a filter of each kind. */
  all: Measure;
  /**
   * The draws with no filter reading straight colour (a colour matrix, a
   * convolution, a displacement), a nested layer's filter counted first,
   * which would magnify another's rounding, or the object's own at its
   * edges' low alpha, composited otherwise than `stepped`'s.
   */
  plain: Measure;
  /** Those whose one filter reading straight colour comes first, before any other. */
  first: Measure;
  /** And those with one after another filter. */
  after: Measure;
  /** The draws with no straight-colour filter in ALPHA or ERASE mode. */
  stepped: Measure;
  kinds: Record<string, Measure>;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");
const bench = process.argv.includes("--bench");
const runsAt = process.argv.indexOf("--runs");
const runs = runsAt < 0 ? 15 : Number(process.argv[runsAt + 1]);
const threadsAt = process.argv.indexOf("--threads");
const threads = threadsAt < 0 ? 0 : Number(process.argv[threadsAt + 1]);
const cases = bench
  ? 0
  : Number(
      process.argv.find((arg, i) => /^\d+$/.test(arg) && i !== runsAt + 1 && i !== threadsAt + 1) ??
        600,
    );

interface Timing {
  chain: string;
  side: number;
  samples: number;
  gpu: number;
  cpu: number;
}

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const R = await import("/render/index.js");
    const { WebGLBackend } = await import("/render/webgl/index.js");
    const { CpuBackend } = await import("/render/cpu/index.js");
    const { planFilters } = await import("/player/scene/filters.js");
    const { filterDefaults } = await import("/player/display/filters.js");
    const { BitmapStore, rgbaOf } = await import("/player/bitmap/bitmap.js");
    const backend = WebGLBackend.onCanvas(undefined, { antialias: false, stencil: true, alpha: true });
    const gl = backend.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const subpixelBits = gl.getParameter(gl.SUBPIXEL_BITS);
    const { webRasterThreads } = await import("/player-hosts/workers.js");
    const threads = ${threads}
      ? webRasterThreads({ url: "/worker/player-hosts/web-raster-thread.js", threads: ${threads}, minSamples: 0 })
      : undefined;
    const cpu = new CpuBackend({ subpixelBits: subpixelBits === 4 ? 4 : 8, threads });
    if (${threads} && (await cpu.startThreads()) !== ${threads}) {
      throw new Error("fewer than ${threads} threads loaded");
    }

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

    let seed = 4103;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const below = (n) => Math.floor(rand() * n);
    const pick = (values) => values[below(values.length)];
    // The filters that read straight colour, which magnifies a difference at a low alpha.
    const STRAIGHT = ["colorMatrix", "convolution", "displacementMap"];
    const KINDS = ["blur", "glow", "dropShadow", "bevel", "gradientGlow", "gradientBevel", "colorMatrix",
      "convolution", "displacementMap"];
    const MODES = [R.NORMAL, R.NORMAL, R.LAYER, R.MULTIPLY, R.SCREEN, R.ADD, R.DIFFERENCE, R.ERASE, R.ALPHA,
      R.OVERLAY, R.HARDLIGHT];
    const ALPHAS = [0, 0.25, 0.5, 1, 1];

    function both(add) {
      const handle = add(textures);
      const twin = add(cpuTextures);
      if (!handle || !twin || twin.id !== handle.id || twin.generation !== handle.generation) {
        throw new Error("the two registries' textures are not one another's");
      }

      return handle;
    }

    // A bitmap fills read, of random premultiplied texels, some clear.
    const bitmapBytes = new Uint8Array(6 * 5 * 4);
    for (let i = 0; i < bitmapBytes.length; i += 4) {
      const a = pick([255, 255, 0, below(256)]);
      bitmapBytes.set([0, 1, 2].map(() => Math.round((below(256) * a) / 255)).concat([a]), i);
    }

    const bitmap = both((registry) => registry.add(6, 5, bitmapBytes.slice()));

    /** A filter of \`kind\`, of random values a filter object may hold. */
    function filterOf(kind) {
      const f = filterDefaults(kind);
      f.blurX = pick([0, 1, 2, 3.5, 4, 6, 9]);
      f.blurY = rand() < 0.5 ? f.blurX : pick([0, 1, 2, 4, 7.25]);
      f.quality = pick([1, 1, 2, 3]);
      f.strength = pick([0.5, 1, 1, 2, 3.5]);
      f.alpha = pick(ALPHAS.slice(1));
      f.color = below(1 << 24);
      f.distance = pick([0, 1, 2, 3, 4.5, 5]);
      f.angle = pick([0, 45, 90, 135, 180, 225, 270, 315, 30, 60]);
      if (kind === "glow" || kind === "dropShadow") {
        f.inner = rand() < 0.3;
        f.knockout = rand() < 0.2;
        f.hideObject = rand() < 0.2;
      } else {
        f.knockout = rand() < 0.2;
        f.type = pick(["inner", "outer", "full"]);
      }

      f.highlightColor = below(1 << 24);
      f.shadowColor = below(1 << 24);
      f.highlightAlpha = pick(ALPHAS);
      f.shadowAlpha = pick(ALPHAS);
      const stops = 2 + below(3);
      f.colors = Array.from({ length: stops }, () => below(1 << 24));
      f.alphas = Array.from({ length: stops }, () => pick(ALPHAS));
      f.ratios = Array.from({ length: stops }, () => below(256)).sort((a, b) => a - b);
      if (kind === "colorMatrix") {
        f.matrix = Array.from({ length: 20 }, (_, k) =>
          k % 5 === 4 ? below(201) - 100 : (below(25) - 8) / 8);
      } else if (kind === "convolution") {
        f.matrixX = 1 + below(5);
        f.matrixY = 1 + below(5);
        f.matrix = Array.from({ length: f.matrixX * f.matrixY }, () => (below(9) - 2) / 2);
        f.divisor = pick([0, 1, 2, 4, 9]);
        f.bias = pick([0, 0, 16, -32]);
        f.clamp = rand() < 0.5;
        f.preserveAlpha = rand() < 0.3;
        f.color = below(1 << 24);
        f.alpha = pick(ALPHAS);
      } else if (kind === "displacementMap") {
        const map = new BitmapStore(4 + below(20), 4 + below(20), true, 0);
        for (let i = 0; i < map.pixels.length; i++) {
          const a = pick([255, 255, 128, below(256)]);
          const c = () => Math.floor((below(256) * a) / 255);
          map.pixels[i] = ((a << 24) | (c() << 16) | (c() << 8) | c()) >>> 0;
        }

        f.mapBitmap = { $store: map };
        f.mapPoint = [below(9) - 4, below(9) - 4];
        f.componentX = pick([0, 1, 2, 4, 8]);
        f.componentY = pick([0, 1, 2, 4, 8]);
        f.scaleX = (below(81) - 40) / 2;
        f.scaleY = (below(81) - 40) / 2;
        f.mode = pick(["wrap", "clamp", "ignore", "color"]);
        f.alpha = pick(ALPHAS);
      }

      return f;
    }

    /** \`records\`' chain added to the frame's filters, its textures to both registries: its number. */
    function chainOf(plan) {
      for (const pass of plan.passes) {
        let texture = -1;
        if (pass.colors) {
          const colors = pass.colors;
          texture = both((registry) => registry.add(256, 1, colors.slice())).id;
        } else if (pass.map) {
          const map = pass.map;
          texture = both((registry) => registry.add(map.width, map.height, rgbaOf(map.pixels))).id;
        }

        filters.add(pass.kind, pass.values, texture, pass.kernel, pass.ints);
      }

      return filters.close();
    }

    /** A fill over (x0, y0) to (x1, y1) of the stage: of one colour, three, or the bitmap. */
    function fill(x0, y0, x1, y1, ids) {
      const points = [x0, y0, x1, y0, x1, y1, x0, y1];
      const indices = [0, 1, 2, 0, 2, 3];
      if (rand() < 0.4) {
        points.push(x0 + rand() * (x1 - x0), y0 - 1, x1 + 1, y1 + rand() * 2, x0 - 1, y1 - rand() * 3);
        indices.push(4, 5, 6);
      }

      const count = points.length / 2;
      const kind = below(3);
      const alpha = pick([255, 255, 128, below(256)]);
      const one = () => ((alpha << 24) | below(1 << 24)) >>> 0;
      const first = kind === 2 ? ((alpha << 24) | 0xffffff) >>> 0 : one();
      const colors = new Uint32Array(count);
      for (let i = 0; i < count; i++) {
        colors[i] = kind === 1 ? one() : first;
      }

      const data = { positions: Float32Array.from(points), colors, indices: Uint32Array.from(indices) };
      if (kind === 2) {
        const scale = 0.5 + rand() * 2;
        data.texels = Float32Array.from(points.map((v, i) => (v - (i % 2 ? y0 : x0)) / scale));
      }

      const handle = geometries.add(data);
      const twin = cpuGeometries.add({ ...data });
      if (twin.id !== handle.id) {
        throw new Error("the two registries' geometries are not one another's");
      }

      ids.push(handle.id);
      const row = rows.add(1, 0, 0, 1, 0, 0, null);
      scene.draw(handle.id, row, R.NORMAL, kind === 2 ? bitmap.id : -1,
        kind === 2 ? R.REPEAT | (below(2) ? R.SMOOTH : 0) : 0);
    }

    if (${bench}) {
      // One filtered layer over most of a square bitmap, of a few fills, each chain at each size.
      const CHAINS = {
        "blur 8, 2 passes": () => [Object.assign(filterDefaults("blur"), { blurX: 8, blurY: 8, quality: 2 })],
        "glow 6 + shadow 4": () => [Object.assign(filterDefaults("glow"), { blurX: 6, blurY: 6, strength: 2 }),
          Object.assign(filterDefaults("dropShadow"), { blurX: 4, blurY: 4, distance: 4 })],
        "bevel 4": () => [Object.assign(filterDefaults("bevel"), { blurX: 4, blurY: 4, distance: 4 })],
        "convolution 3x3": () => [Object.assign(filterDefaults("convolution"), { matrixX: 3, matrixY: 3,
          matrix: [1, 2, 1, 2, 4, 2, 1, 2, 1], divisor: 16 })],
        "colour matrix": () => [Object.assign(filterDefaults("colorMatrix"), {
          matrix: [0.5, 0, 0, 0, 100, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, -64] })],
      };
      const timings = [];
      const median = (times) => times.sort((a, b) => a - b)[times.length >> 1];
      for (const [chain, records] of Object.entries(CHAINS)) {
        for (const side of [64, 256, 512]) {
          for (const n of [1, 4]) {
            const ids = [];
            scene.reset();
            rows.reset();
            filters.reset();
            const plan = planFilters(records(), 1);
            const pad = plan.padding;
            const layer = scene.layerBegin(pad);
            scene.layerRect(layer, 0, 0, side * n, side * n);
            for (let i = 0; i < 4; i++) {
              const x0 = pad + (i * (side - 2 * pad)) / 6;
              fill(x0, pad + 0.5, side - pad - x0 / 2, side - pad - 0.25 - i, ids);
            }

            scene.layerEnd(R.NORMAL, -1, chainOf(plan));
            R.plan(scene, 0xff336699, commands);
            const target = { width: side * n, height: side * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n,
              filterPixel: n };
            const time = (draw) => {
              const times = [];
              for (let r = 0; r < ${runs} + 3; r++) {
                const start = performance.now();
                draw();
                if (r >= 3) {
                  times.push(performance.now() - start);
                }
              }

              return median(times);
            };
            const gpuTime = time(() => backend.snapshot(commands, scene, rows, geometries, textures, filters, keeps,
              target, side, side, n));
            const left = cpu.unsupported + cpu.refused;
            const cpuTime = time(() => cpu.snapshot(commands, scene, rows, cpuGeometries, cpuTextures, filters,
              cpuKeeps, target, side, side, n));
            if (cpu.unsupported + cpu.refused !== left) {
              throw new Error(chain + " at " + side + " was left out");
            }

            timings.push({ chain, side, samples: n, gpu: gpuTime, cpu: cpuTime });
            for (const id of ids) {
              geometries.remove(id);
              cpuGeometries.remove(id);
            }

            geometries.endFrame();
            cpuGeometries.endFrame();
          }
        }
      }

      return { renderer, timings };
    }

    const LEVELS = ${JSON.stringify(LEVELS)};
    const measure = () => ({ draws: 0, pixels: 0, outliers: 0, share: 0, furthest: 0, shares: LEVELS.map(() => 0) });
    const result = { renderer, cases: ${cases}, leftOut: 0, held: 0, nested: 0, modes: {}, all: measure(), plain: measure(), first: measure(), after: measure(), stepped: measure(),
      kinds: {}, examples: [], probes: 0, edges: [], digest: 0x811c9dc5, threadBands: 0 };

    const digest = (pixels) => {
      for (let i = 0; i < pixels.length; i++) {
        result.digest = Math.imul(result.digest ^ pixels[i], 16777619) >>> 0;
      }
    };
    for (let k = 0; k < ${cases}; k++) {
      const n = 1 << (k % 3);
      const ids = [];
      scene.reset();
      rows.reset();
      filters.reset();
      const records = Array.from({ length: 1 + below(3) }, () => filterOf(pick(KINDS)));
      const plan = planFilters(records, 1);
      if (!plan) {
        continue;
      }

      const pad = plan.padding;
      // The object, of whole pixels, its filters' padding round it, and the bitmap round that.
      const ow = 3 + below(24);
      const oh = 3 + below(24);
      const lw = ow + 2 * pad;
      const lh = oh + 2 * pad;
      const w = lw + below(12);
      const h = lh + below(12);
      if (w * h * n * n > 400 * 400) {
        continue;
      }

      const lx = below(w - lw + 1);
      const ly = below(h - lh + 1);
      const ox = lx + pad;
      const oy = ly + pad;
      const background = pick([0, 0xff336699, 0x80ffffff]);
      // Under the layer, a fill of the bitmap's.
      if (rand() < 0.6) {
        fill(rand() * w * 0.5, rand() * h * 0.5, w * (0.5 + rand() * 0.6), h * (0.5 + rand() * 0.6), ids);
      }

      const layer = scene.layerBegin(pad);
      scene.layerRect(layer, lx * n, ly * n, lw * n, lh * n);
      for (let i = 1 + below(3); i > 0; i--) {
        const x0 = ox + rand() * ow * 0.6;
        const y0 = oy + rand() * oh * 0.6;
        fill(x0, y0, Math.min(ox + ow, x0 + 1 + rand() * ow), Math.min(oy + oh, y0 + 1 + rand() * oh), ids);
      }

      // A layer of its own in it, which makes its FILTER, and now and then a filtered one.
      const inner = below(3);
      // The kinds in the order they filter: a nested layer's first.
      const sequence = records.map((f) => f.kind);
      if (inner > 0) {
        result.nested++;
        let innerPlan = null;
        if (inner === 2) {
          const kind = pick(["blur", "glow", "dropShadow", "colorMatrix"]);
          sequence.unshift(kind);
          innerPlan = planFilters([filterOf(kind)], 1);
        }

        const ip = innerPlan ? innerPlan.padding : 0;
        const iw = Math.max(1, Math.floor(ow / 2));
        const ih = Math.max(1, Math.floor(oh / 2));
        const ix = ox + below(ow - iw + 1);
        const iy = oy + below(oh - ih + 1);
        const nestedLayer = scene.layerBegin(innerPlan ? ip : -1, -1, undefined, !innerPlan);
        scene.layerRect(nestedLayer, (ix - ip) * n, (iy - ip) * n, (iw + 2 * ip) * n, (ih + 2 * ip) * n);
        fill(ix, iy, ix + iw - rand(), iy + ih - rand(), ids);
        scene.layerEnd(pick([R.NORMAL, R.MULTIPLY, R.SCREEN]), -1, innerPlan ? chainOf(innerPlan) : -1);
      }

      const mode = pick(MODES);
      const ct = rand() < 0.25 ? { rMul: rand() * 1.5, gMul: 1, bMul: rand(), aMul: 0.3 + rand() * 0.7,
        rAdd: below(60) - 30, gAdd: 0, bAdd: below(40), aAdd: 0 } : null;
      scene.layerEnd(mode, ct ? rows.add(1, 0, 0, 1, 0, 0, ct) : -1, chainOf(plan));
      R.plan(scene, background, commands);
      let held = false;
      for (let c = 0; c < commands.length; c++) {
        held ||= commands.ops[c * 4] === R.HELD;
      }

      result.held += held ? 1 : 0;
      result.modes[R.BLEND_NAMES[mode]] = (result.modes[R.BLEND_NAMES[mode]] ?? 0) + 1;

      const target = { width: w * n, height: h * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n, filterPixel: n };
      const pixels = backend.snapshot(commands, scene, rows, geometries, textures, filters, keeps, target, w, h, n);
      const leftOut = cpu.unsupported + cpu.refused;
      const filteredBefore = cpu.filteredPixels;
      const own = cpu.snapshot(commands, scene, rows, cpuGeometries, cpuTextures, filters, cpuKeeps, target, w, h, n);
      const filtered = cpu.filteredPixels - filteredBefore;
      digest(own);
      const missed = cpu.unsupported + cpu.refused - leftOut;
      if (missed && result.examples.length < 12) {
        result.examples.push("case " + k + " left out: " + records.map((f) => f.kind).join(", "));
      }

      for (const id of ids) {
        geometries.remove(id);
        cpuGeometries.remove(id);
      }

      geometries.endFrame();
      cpuGeometries.endFrame();
      textures.endFrame?.();
      cpuTextures.endFrame?.();
      if (missed) {
        continue;
      }

      let outliers = 0;
      let furthest = 0;
      let at = -1;
      const past = LEVELS.map(() => 0);
      for (let i = 0; i < pixels.length; i++) {
        const d = Math.abs(own[i] - pixels[i]);
        for (let l = 0; l < LEVELS.length; l++) {
          past[l] += d > LEVELS[l] ? 1 : 0;
        }

        if (d > ${FILTERED_TOLERANCE}) {
          outliers++;
          at = at < 0 ? i : at;
        }

        furthest = Math.max(furthest, d);
      }

      const share = filtered > 0 ? outliers / filtered : outliers;
      const add = (m) => {
        m.draws++;
        m.pixels += filtered;
        m.outliers += outliers;
        m.share = Math.max(m.share, share);
        m.furthest = Math.max(m.furthest, furthest);
        for (let l = 0; l < LEVELS.length; l++) {
          m.shares[l] = Math.max(m.shares[l], filtered > 0 ? past[l] / filtered : past[l]);
        }
      };
      add(result.all);
      const readers = sequence.map((kind) => STRAIGHT.includes(kind));
      if (readers.some((reads, i) => reads && i > 0)) {
        add(result.after);
      } else if (readers[0]) {
        add(result.first);
      } else if (mode === R.ALPHA || mode === R.ERASE) {
        add(result.stepped);
      } else {
        add(result.plain);
        if (furthest > 8 && result.examples.length < 24) {
          result.examples.push("case " + k + " of no straight colour (" + w + "x" + h + " at " + n + ", " +
            sequence.join(", ") + ", " + R.BLEND_NAMES[mode] + "): furthest " + furthest + ", " + outliers +
            " channels past " + ${FILTERED_TOLERANCE});
        }
      }
      for (const kind of new Set(records.map((f) => f.kind + (f.inner || f.type === "inner" ? " inner" : "")))) {
        add((result.kinds[kind] ??= measure()));
      }

      if (share > ${FILTERED_OUTLIERS} && result.examples.length < 12) {
        result.examples.push("case " + k + " (" + w + "x" + h + " at " + n + (held ? ", held" : "") + "): " +
          outliers + " channels past " + ${FILTERED_TOLERANCE} + " of " + filtered + " filtered pixels, furthest " +
          furthest + ", the first at pixel " + (at >> 2) + " channel " + (at & 3) + ", " + own[at] +
          " for the GPU's " + pixels[at] + "; " + JSON.stringify(records.map((f) => {
            const { mapBitmap, ...rest } = f;
            return Object.fromEntries(Object.entries(rest).filter(([key]) => key in filterDefaults(f.kind)));
          })));
      }
    }

    // No room to pad the layer. The Shape's logical box still reaches one
    // pixel past its right and bottom. Probe both a texture edge and a
    // clear margin on each axis, with filters that read that extra pixel.
    const edges = { solid: [1,1], edge: [1,1], whole: [1,1] };
    for (const [w,h] of [[10,10], [11,12], [16,10], [10,16], [16,16], [129,128]]) {
      const map = new BitmapStore(w, h, true, 0xffc0c080);
      const shift = (scaleX, scaleY, mode) => ({
        ...filterDefaults("displacementMap"), mapBitmap: { $store: map },
        componentX: 1, componentY: 2, scaleX, scaleY, mode, color: 0x00ff00, alpha: 1,
      });
      const tap = (matrixX, matrixY) => ({
        ...filterDefaults("convolution"), matrixX, matrixY, matrix: [0,0,1], divisor: 1,
        preserveAlpha: false, clamp: true,
      });
      // Two pixels from the last texel is exactly one period. On the
      // 11 by 12 layer both periods (12 and 13) test inexact reciprocals.
      const probes = [tap(3,1), tap(1,3), shift(4,4,"wrap"), shift(-4,0,"wrap"), shift(8,8,"wrap"),
        shift(8,0,"clamp"), shift(8,0,"ignore"), shift(8,0,"color")];
      for (const n of [1,2,4]) {
        for (const probe of probes) {
          scene.reset();
          rows.reset();
          filters.reset();
          const plan = planFilters([probe], 1, 0, null, { drawing: true, edges });
          const layer = scene.layerBegin(0);
          scene.layerRect(layer, 0, 0, w*n, h*n);
          const data = {
            positions: Float32Array.of(0,0,w,0,w,h,0,h), colors: new Uint32Array(4).fill(0xff0000ff),
            indices: Uint32Array.of(0,1,2,0,2,3),
          };
          const id = geometries.add({ ...data }).id;
          if (cpuGeometries.add({ ...data }).id !== id) {
            throw new Error("edge geometry ids differ");
          }
          scene.draw(id, rows.add(1,0,0,1,0,0,null), R.NORMAL);
          scene.layerEnd(R.NORMAL, -1, chainOf(plan));
          R.plan(scene, 0, commands);
          const target = { width:w*n, height:h*n, scale:n, x:0, y:0, resolution:1, pixel:n, filterPixel:n };
          const pixels = backend.snapshot(commands, scene, rows, geometries, textures, filters, keeps, target, w, h, n);
          const own = cpu.snapshot(commands, scene, rows, cpuGeometries, cpuTextures, filters, cpuKeeps, target, w, h, n);
          digest(own);
          const at = own.findIndex((byte, i) => byte !== pixels[i]);
          if (at >= 0) {
            result.edges.push(w + "x" + h + " at " + n + ", " + probe.kind + ", byte " + at +
              " got " + own[at] + " for " + pixels[at]);
          }
          result.probes++;
          geometries.remove(id);
          cpuGeometries.remove(id);
          geometries.endFrame();
          cpuGeometries.endFrame();
          textures.endFrame();
          cpuTextures.endFrame();
        }
      }
    }

    result.leftOut = cpu.unsupported + cpu.refused;
    result.threadBands = cpu.threadBands;
    return result;
  })()`),
  gpu,
);
if (exception) {
  throw new Error(exception);
}

if (bench) {
  const { renderer, timings } = value as unknown as { renderer: string; timings: Timing[] };
  console.log(`filtered draws on ${renderer}, the median of ${runs} (ms):`);
  console.log("  chain                  side  samples      GPU      CPU   CPU/GPU");
  for (const t of timings) {
    console.log(
      `  ${t.chain.padEnd(20)} ${String(t.side).padStart(6)} ${String(t.samples).padStart(8)} ` +
        `${t.gpu.toFixed(2).padStart(8)} ${t.cpu.toFixed(2).padStart(8)} ${(t.cpu / t.gpu).toFixed(2).padStart(9)}`,
    );
  }

  process.exit(0);
}

const result = value as Result;
const line = (name: string, m: Measure) =>
  `${name}: ${m.draws} draws of ${m.pixels} filtered pixels, ${m.outliers} channels past ` +
  `${FILTERED_TOLERANCE}, at most ${(m.share * 1000).toFixed(3)} per 1,000 filtered pixels in one draw, furthest ${m.furthest}; ` +
  `past ${LEVELS.map((level, l) => `${level} ${(m.shares[l] * 1000).toFixed(1)}`).join(", ")} per 1,000 filtered pixels`;
console.log(
  `raster kernel's filtered layers: ${result.cases} draws on ${result.renderer}, ${result.held} held, ` +
    `${result.nested} holding a layer; ${result.leftOut} left out or refused`,
);
console.log(
  `  CPU pixels' digest ${result.digest.toString(16).padStart(8, "0")}` +
    (threads ? `, ${result.threadBands} bands drawn on the ${threads} threads` : ""),
);
console.log(`  ${line("all", result.all)}`);
console.log(`  ${line("no straight colour", result.plain)}`);
console.log(`  ${line("straight colour first", result.first)}`);
console.log(`  ${line("straight colour after a filter", result.after)}`);
console.log(`  ${line("no straight colour, ALPHA or ERASE", result.stepped)}`);
for (const [kind, m] of Object.entries(result.kinds).sort()) {
  console.log(`  ${line(kind, m)}`);
}

console.log(
  `  composites: ${Object.entries(result.modes)
    .sort()
    .map(([name, count]) => `${count} ${name}`)
    .join(", ")}`,
);
for (const example of result.examples) {
  console.log(`  ${example}`);
}

console.log(`  unpadded layers, ${result.probes} draws, ${result.edges.length} differ`);
assert.equal(result.probes, 144, "six layer sizes at three rates with eight filters");
assert.equal(result.leftOut, 0, "the CPU backend drew every draw");
assert.ok(result.held > result.cases / 10 && result.nested > result.cases / 3, "held and nested");
for (const kind of [
  "blur",
  "glow",
  "dropShadow",
  "bevel",
  "gradientGlow",
  "gradientBevel",
  "colorMatrix",
  "convolution",
  "displacementMap",
]) {
  assert.ok((result.kinds[kind]?.draws ?? 0) > result.cases / 40, `draws of ${kind}`);
}

if (!gpu) {
  assert.match(result.renderer, /SwiftShader/, "software GL is SwiftShader");
  assert.deepEqual(result.edges, [], "unpadded convolutions and displacement maps");
}

if (!gpu) {
  // Report the straight-colour readers and ALPHA or ERASE separately.
  assert.ok(
    result.plain.share <= PLAIN_OUTLIERS,
    `no straight colour: ${(result.plain.share * 1000).toFixed(3)} channels past ${FILTERED_TOLERANCE} per 1,000 filtered pixels`,
  );
  assert.ok(
    result.plain.furthest <= PLAIN_FURTHEST,
    `no straight colour: ${result.plain.furthest} apart`,
  );
}
