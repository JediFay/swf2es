// The raster kernel's textured fills (@swf2es/native's raster.zig) against
// the WebGL backend's snapshot, as raster-kernel.ts holds its untextured
// ones: random scenes in Chrome's software GL, SwiftShader, whose sampler
// the kernel's is. Textures a texel to several hundred a side, wider than
// the 256 texels its unsmoothed reading resolves a texel within, clear,
// translucent and opaque texels; read unsmoothed and smoothed, clamped,
// repeated and mirrored; texels a sample each on their centres and on their
// edges, magnified, minified, turned, far past the texture's edges, and
// within a hair of its first edge; vertex colours, colour transforms,
// snapped fills; fills that sample the stage's pixel (TARGET_TEXEL), on
// targets the stage lies on at any scale and offset, as a draw's never does
// but the stage's pixel is found by; several fills, textured and not, over
// one another; and a texture named again by later draws, changed between
// them, which the kernel must copy in again by its version alone, or
// dropped. One texture in eight is of one colour and no bytes, as a
// BitmapData just made is (Textures.addFilled): the GPU clears it, and the
// kernel holds it as one texel.
//
// The samples themselves, a layer 1, 2 or 4 times the bitmap's size not yet
// halved, must be the GPU's byte for byte, for every sampler; and the
// pixels halved from them the GPU's too.
//
// Each scene is drawn by the CPU backend as well (@swf2es/render/cpu), from
// registries of its own given what the GPU's are, as a view of its own
// has them: the same scene list, rows and commands through its `supports`,
// its flags, its textures by the registry's lists and the uStage it sets.
// Its samples and its pixels must be the GPU's too, none of the scenes
// left out or refused, and its textures copied in as often as the kernel
// driven by hand copies them.
//
// A mesh of textured triangles that share edges, translucent, must cover
// each sample once: every sample of it one layer of the texture's one
// colour, on the GPU and in the kernel alike.
//
// --gpu runs on the machine's GPU, whose sampler is another: it reports
// how far the samples are apart by sampler, and asserts nothing of them.
//
//   node tests/player/raster-textures.ts [--gpu] [cases, 3000]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  subpixelBits: number;
  cases: number;
  /** The samples' channels compared, those that differ, and the furthest any is apart. */
  channels: number;
  wrong: number;
  furthest: number;
  wrongCases: number;
  /** The GPU's samples that are not clear, and the scenes that drew any. */
  drawn: number;
  drawnCases: number;
  /** The halved pixels' channels, and those that differ where the samples agree. */
  halved: number;
  halvedWrong: number;
  /** By sampler: scenes, channels that differ, and the furthest apart. */
  kinds: Record<string, [cases: number, wrong: number, furthest: number]>;
  /** Meshes drawn translucent, their samples, and those not one layer on the GPU and in the kernel. */
  meshes: number;
  meshSamples: number;
  meshWrong: number;
  /** Textures copied into the kernel's instance, and draws that named one it held already. */
  refreshed: number;
  reused: number;
  /** Scenes whose texture is of one colour and no bytes, and the samples the GPU drew in them. */
  solidCases: number;
  solidDrawn: number;
  /**
   * The CPU backend's: its samples' and its halved pixels' channels that are
   * not the GPU's, the scenes it left out or refused, and the textures it
   * and the kernel driven by hand copied in.
   */
  backendWrong: number;
  backendHalvedWrong: number;
  backendLeftOut: number;
  backendCopies: number;
  kernelCopies: number;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");
const cases = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 3000);

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const R = await import("/render/index.js");
    const { WebGLBackend } = await import("/render/webgl/index.js");
    const { RasterKernel, RASTER_SNAP, RASTER_SMOOTH, RASTER_REPEAT, RASTER_MIRROR } =
      await import("@swf2es/native/render");
    const { CpuBackend } = await import("/render/cpu/index.js");
    const backend = WebGLBackend.onCanvas(undefined, { antialias: false, stencil: true, alpha: true });
    const gl = backend.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const subpixelBits = gl.getParameter(gl.SUBPIXEL_BITS);
    const kernel = new RasterKernel({ subpixelBits: subpixelBits === 4 ? 4 : 8 });
    // The CPU backend, and the registries of a view of its own: what the GPU's are given, given.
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

    let seed = 7;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const below = (n) => Math.floor(rand() * n);
    // Which textures are of one colour is drawn from numbers of its own, so the scenes are
    // otherwise what they were before any was.
    let solidSeed = 11;
    const solidBelow = (n) =>
      Math.floor(((solidSeed = (Math.imul(solidSeed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
    const WRAPS = ["clamp", "repeat", "mirror"];
    const WRAP_BITS = [R.CLAMP, R.REPEAT, R.MIRROR];
    const RASTER_BITS = [0, RASTER_REPEAT, RASTER_MIRROR];

    /**
     * A texture of random premultiplied texels: some clear, some opaque, a few of one colour;
     * or, unless bytes are asked for, one in eight of one colour and no bytes at all.
     */
    function textureOf(kind, bytes) {
      const side = () => {
        switch (below(6)) {
          case 0:
            return 1 + below(3);
          case 1:
            return 257 + below(500);
          case 2:
            return [2, 4, 8, 16, 32, 64, 128, 256, 512][below(9)];
          default:
            return 2 + below(40);
        }
      };
      let width = side();
      let height = side();
      // Never so many texels that a run takes long.
      if (width * height > 40000) {
        height = Math.max(1, Math.floor(40000 / width));
      }

      const pixels = new Uint8Array(width * height * 4);
      const style = kind === "mesh" ? 3 : below(4);
      const one = [below(256), below(256), below(256), 1 + below(255)];
      for (let i = 0; i < pixels.length; i += 4) {
        const a = style === 3 ? one[3] : style === 0 ? 255 : [0, 255, below(256), below(256)][below(4)];
        for (let c = 0; c < 3; c++) {
          const straight = style === 3 ? one[c] : below(256);
          pixels[i + c] = Math.round((straight * a) / 255);
        }

        pixels[i + 3] = a;
      }

      if (!bytes && solidBelow(8) === 0) {
        const a = kind === "mesh" ? 1 + solidBelow(255) : [255, 1 + solidBelow(255)][solidBelow(2)];
        const channel = () => Math.round((solidBelow(256) * a) / 255);
        const fill = ((a << 24) | (channel() << 16) | (channel() << 8) | channel()) >>> 0;
        return { width, height, pixels: null, fill, version: 1 };
      }

      return { width, height, pixels, fill: 0, version: 1 };
    }

    /** A texture added to a registry as it is: its bytes, a copy the registry's own, or its one colour. */
    const addTo = (registry, texture) => texture.pixels
      ? registry.add(texture.width, texture.height, texture.pixels.slice())
      : registry.addFilled(texture.width, texture.height, texture.fill);

    /** A fill: stage points, taken back through its row, each vertex' texel, its colours and row. */
    function fillOf(w, h, texture, kind) {
      const points = [];
      const indices = [];
      if (kind === "mesh") {
        // A fan about a point: its triangles share edges, and cover each sample once.
        const rim = 5 + below(6);
        const reach = (0.3 + rand() * 0.6) * Math.min(w, h);
        points.push((0.3 + rand() * 0.4) * w, (0.3 + rand() * 0.4) * h);
        for (let i = 0; i < rim; i++) {
          const turn = ((i + rand() * 0.5) * 2 * Math.PI) / rim;
          const far = reach * (0.4 + rand() * 0.6);
          points.push(points[0] + Math.cos(turn) * far, points[1] + Math.sin(turn) * far);
          indices.push(0, 1 + i, 1 + ((i + 1) % rim));
        }
      } else if (kind === "whole" || kind === "edges" || kind === "hair") {
        // A rectangle on whole pixels, as a Bitmap's quad is.
        const x0 = below(Math.max(1, w - 1));
        const y0 = below(Math.max(1, h - 1));
        const x1 = x0 + 1 + below(w - x0);
        const y1 = y0 + 1 + below(h - y0);
        points.push(x0, y0, x1, y0, x1, y1, x0, y1);
        indices.push(0, 1, 2, 0, 2, 3);
      } else {
        const triangles = 1 + below(3);
        for (let i = 0; i < triangles * 6; i++) {
          const size = i & 1 ? h : w;
          points.push(kind === "across" ? rand() * size * 3 - size : rand() * size * 1.2 - size * 0.1);
          if (i & 1) {
            indices.push(indices.length);
          }
        }
      }

      const count = points.length / 2;
      // Texels from the stage's points by a matrix of the fill's, as a bitmap fill's are.
      let t;
      switch (kind) {
        case "whole":
          // A texel a pixel, their centres the samples' at a sample a pixel.
          t = [1, 0, 0, 1, -below(4), -below(4)];
          break;
        case "edges": {
          // Samples' centres on texels' edges, the texture's own at 0 and at its size among
          // them, and past them: which texel each takes is the last bit's to say.
          const scale = [0.5, 1, 2][below(3)];
          t = [scale, 0, 0, scale, -(below(6) + 0.5) * scale, -(below(6) + 0.5) * scale];
          break;
        }
        case "hair": {
          // A hair either side of the texture's edge at 0, far less than a texel's 65536th
          // across the fill: below it, a repeated texture's last texel smoothed and its
          // first unsmoothed.
          const hair = (rand() < 0.5 ? 1 : -1) * 10 ** -(7 + below(4));
          const down = rand() < 0.5 ? hair : 0.2 + rand() * 2;
          t = [hair, 0, 0, down, -hair * rand() * w, -down * rand() * h];
          break;
        }
        case "far": {
          const scale = 0.2 + rand() * 4;
          t = [scale, 0, 0, scale, (rand() - 0.5) * 4000 * texture.width, (rand() - 0.5) * 4000 * texture.height];
          break;
        }
        default: {
          const turn = rand() < 0.5 ? 0 : rand() * Math.PI * 2;
          const sx = (rand() < 0.5 ? 0.05 + rand() : 1 + rand() * 12) * (rand() < 0.2 ? -1 : 1);
          const sy = rand() < 0.5 ? Math.abs(sx) : 0.05 + rand() * 6;
          t = [Math.cos(turn) * sx, Math.sin(turn) * sx, -Math.sin(turn) * sy, Math.cos(turn) * sy,
            (rand() - 0.3) * texture.width * 2, (rand() - 0.3) * texture.height * 2];
        }
      }

      const texels = new Float32Array(points.length);
      for (let i = 0; i < points.length; i += 2) {
        texels[i] = t[0] * points[i] + t[2] * points[i + 1] + t[4];
        texels[i + 1] = t[1] * points[i] + t[3] * points[i + 1] + t[5];
      }

      // The stage's pixel under each sample in place of a texel: every vertex', or some.
      if (kind === "stage") {
        const some = rand() < 0.3;
        for (let i = 0; i < points.length; i += 2) {
          if (!some || rand() < 0.5) {
            texels[i] = R.TARGET_TEXEL;
            texels[i + 1] = 0;
          }
        }
      }

      const colors = new Uint32Array(count);
      const shade = kind === "mesh" ? 4 : below(4);
      const one = () => (([255, 255, 128, below(256), 128][shade] << 24) | (shade ? below(1 << 24) : 0xffffff)) >>> 0;
      const first = one();
      for (let i = 0; i < count; i++) {
        colors[i] = shade === 3 ? one() : first;
      }

      let m = [1, 0, 0, 1, 0, 0];
      if (kind !== "whole" && kind !== "edges" && kind !== "hair" && kind !== "stage" && rand() < 0.3) {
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
      switch (kind === "mesh" ? 2 : below(5)) {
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

      return { positions, texels, colors, indices: Uint32Array.from(indices), m, ct,
        snap: kind !== "mesh" && rand() < 0.2 };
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

    const KINDS = ["about", "whole", "edges", "across", "far", "stage", "mesh", "hair"];
    const result = { renderer, subpixelBits, cases: ${cases}, channels: 0, wrong: 0, furthest: 0, wrongCases: 0,
      drawn: 0, drawnCases: 0,
      halved: 0, halvedWrong: 0, kinds: {}, meshes: 0, meshSamples: 0, meshWrong: 0, refreshed: 0, reused: 0,
      solidCases: 0, solidDrawn: 0, backendWrong: 0, backendHalvedWrong: 0, backendLeftOut: 0,
      backendCopies: 0, kernelCopies: 0, examples: [] };
    // A few textures live at a time, each named by several scenes, and changed now and then.
    const live = [];
    for (let k = 0; k < ${cases}; k++) {
      const n = 1 << (k % 3);
      const w = 2 + below(Math.floor(96 / n));
      const h = 2 + below(Math.floor(96 / n));
      const kind = KINDS[k % KINDS.length];
      const smooth = below(2) === 1;
      const wrap = kind === "stage" && rand() < 0.7 ? 1 : below(3);

      let texture;
      if (kind !== "mesh" && live.length && rand() < 0.5) {
        texture = live[below(live.length)];
        if (rand() < 0.3) {
          // Changed where it is: the registries told, and the kernel by the version alone. One
          // of one colour is given bytes, of another size.
          const next = textureOf(kind, true);
          const resized = !(rand() < 0.5 && texture.pixels && next.pixels.length >= texture.pixels.length);
          texture.pixels = resized ? next.pixels : next.pixels.slice(0, texture.pixels.length);
          if (resized) {
            texture.width = next.width;
            texture.height = next.height;
          }

          texture.fill = 0;
          texture.version++;
          textures.set(texture.handle.id, texture.width, texture.height, texture.pixels.slice());
          cpuTextures.set(texture.handle.id, texture.width, texture.height, texture.pixels.slice());
        }
      } else {
        texture = textureOf(kind, false);
        texture.handle = addTo(textures, texture);
        const twin = addTo(cpuTextures, texture);
        if (twin.id !== texture.handle.id || twin.generation !== texture.handle.generation) {
          throw new Error("case " + k + ": the two registries' textures are not one another's");
        }

        live.push(texture);
        if (live.length > 6) {
          const gone = live.splice(below(live.length - 1), 1)[0];
          textures.remove(gone.handle.id);
          cpuTextures.remove(gone.handle.id);
          kernel.dropTexture(gone.handle.id);
        }
      }

      const fills = [];
      for (let i = kind === "mesh" ? 1 : 1 + below(3); i > 0; i--) {
        const fill = fillOf(w, h, texture, kind);
        // One in five of the others untextured, between the textured ones.
        fill.textured = kind === "mesh" || fills.length === 0 || rand() < 0.8;
        fills.push(fill);
      }

      scene.reset();
      rows.reset();
      const ids = [];
      const rowOf = [];
      const sampler = (smooth ? R.SMOOTH : 0) | WRAP_BITS[wrap];
      const flags = (smooth ? RASTER_SMOOTH : 0) | RASTER_BITS[wrap];
      for (const fill of fills) {
        const handle = geometries.add({ positions: fill.positions, texels: fill.texels, colors: fill.colors,
          indices: fill.indices });
        const twin = cpuGeometries.add({ positions: fill.positions, texels: fill.texels, colors: fill.colors,
          indices: fill.indices });
        if (twin.id !== handle.id) {
          throw new Error("case " + k + ": the two registries' geometries are not one another's");
        }

        ids.push(handle.id);
        const row = rows.add(fill.m[0], fill.m[1], fill.m[2], fill.m[3], fill.m[4], fill.m[5], fill.ct);
        rowOf.push(row);
        scene.draw(handle.id, row, R.NORMAL, fill.textured ? texture.handle.id : -1,
          (fill.textured ? sampler : 0) | (fill.snap ? R.SNAP : 0));
      }

      R.plan(scene, 0, commands);
      // BitmapData.draw's target (the player's drawAlone): the stage n samples a pixel, at its
      // corner. A scene in four lies on it otherwise, as the stage does on the display's
      // bitmaps: zoomed, to scales that put samples' centres on whole stage pixels too, and moved.
      const target = { width: w * n, height: h * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n };
      if (kind === "stage" ? rand() < 0.8 : rand() < 0.15) {
        target.scale = n * [0.1, 0.25, 0.5, 0.5, 1, 1.5, 3, 0.3 + rand() * 2][below(8)];
        target.x = [0, 0.5, below(8), rand() * 8 - 2][below(4)];
        target.y = [0, 0.5, below(8), rand() * 8 - 2][below(4)];
      }

      const snapshot = (width, height, samples) => backend.snapshot(
        commands, scene, rows, geometries, textures, filters, keeps, target, width, height, samples);
      const samples = snapshot(w * n, h * n, 1);
      const pixels = n > 1 ? snapshot(w, h, n) : samples;
      // The same commands by the CPU backend, from its own registries.
      const leftOut = cpu.unsupported + cpu.refused;
      const cpuSnapshot = (width, height, samples) => cpu.snapshot(
        commands, scene, rows, cpuGeometries, cpuTextures, filters, cpuKeeps, target, width, height, samples);
      const cpuSamples = cpuSnapshot(w * n, h * n, 1);
      const cpuPixels = n > 1 ? cpuSnapshot(w, h, n) : cpuSamples;
      result.backendLeftOut += cpu.unsupported + cpu.refused - leftOut;

      // The view and the stage's place the backend's drawInto sets for that target.
      const view = [(2 * target.scale) / target.width, (2 * target.scale) / target.height,
        -1 + (2 * target.x) / target.width, -(1 - (2 * target.y) / target.height)];
      const stage = [-target.x, -target.y, 1, 1 / target.scale];
      const named = { id: texture.handle.id, generation: texture.handle.generation, version: texture.version,
        width: texture.width, height: texture.height, pixels: texture.pixels, fill: texture.fill };
      const raster = (width, height, grid) => {
        const out = new Uint32Array(width * height);
        kernel.begin({ width, height, samples: grid, view, unit: target.scale / target.pixel, clear: 0, stage });
        fills.forEach((fill, i) => {
          kernel.fill(fill.positions, fill.colors, fill.indices, rows.data, rowOf[i],
            (fill.snap ? RASTER_SNAP : 0) | (fill.textured ? flags : 0),
            fill.textured ? fill.texels : null, fill.textured ? named : null);
        });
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
      const held = kernel.holdsTexture(named.id, named.generation, named.version);
      result.refreshed += held ? 0 : 1;
      result.reused += held ? 1 : 0;
      const own = raster(w * n, h * n, 1);
      if (!kernel.holdsTexture(named.id, named.generation, named.version)) {
        throw new Error("case " + k + ": the kernel does not hold the texture it drew");
      }

      const ownPixels = raster(w, h, n);
      for (const id of ids) {
        geometries.remove(id);
        cpuGeometries.remove(id);
      }

      geometries.endFrame();
      cpuGeometries.endFrame();

      let wrong = 0;
      let furthest = 0;
      let drawn = 0;
      let backendWrong = 0;
      for (let i = 0; i < own.length; i++) {
        wrong += own[i] !== samples[i] ? 1 : 0;
        furthest = Math.max(furthest, Math.abs(own[i] - samples[i]));
        drawn += (i & 3) === 3 && samples[i] !== 0 ? 1 : 0;
        backendWrong += cpuSamples[i] !== samples[i] ? 1 : 0;
      }

      result.drawn += drawn;
      result.drawnCases += drawn ? 1 : 0;
      result.backendWrong += backendWrong;
      if (texture.pixels === null) {
        result.solidCases++;
        result.solidDrawn += drawn;
      }

      if (backendWrong && !wrong && result.examples.length < 6) {
        result.examples.push("case " + k + " (" + kind + ", " + w + "x" + h + " at " + n + "): " + backendWrong +
          " channels of the CPU backend's are not the GPU's, where the kernel's driven by hand are");
      }

      const name = (kind === "stage" ? "stage, " : "") + (smooth ? "smoothed, " : "unsmoothed, ") + WRAPS[wrap];
      const stats = (result.kinds[name] ??= [0, 0, 0]);
      stats[0]++;
      stats[1] += wrong;
      stats[2] = Math.max(stats[2], furthest);
      result.channels += own.length;
      result.wrong += wrong;
      result.furthest = Math.max(result.furthest, furthest);
      result.wrongCases += wrong ? 1 : 0;
      if (wrong && result.examples.length < 6) {
        const at = own.findIndex((byte, i) => byte !== samples[i]);
        result.examples.push("case " + k + " (" + kind + ", " + name + ", " + w + "x" + h + " at " + n +
          ", a texture " + texture.width + "x" + texture.height + "): " + wrong + " channels, furthest " +
          furthest + ", the first at " + at + ", " + own[at] + " for the GPU's " + samples[at]);
      }

      if (kind === "mesh") {
        // One layer of the texture's one colour at the fill's alpha, or nothing, at every sample.
        result.meshes++;
        let layer = -1;
        for (let i = 0; i < samples.length; i += 4) {
          const word = (samples[i] << 24) | (samples[i + 1] << 16) | (samples[i + 2] << 8) | samples[i + 3];
          const mine = (own[i] << 24) | (own[i + 1] << 16) | (own[i + 2] << 8) | own[i + 3];
          if (word === 0 && mine === 0) {
            continue;
          }

          result.meshSamples++;
          layer = layer === -1 ? word : layer;
          result.meshWrong += word !== layer || mine !== layer ? 1 : 0;
        }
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

    result.backendCopies = cpu.textureCopies;
    result.kernelCopies = kernel.textureCopies;
    return result;
  })()`),
  gpu,
);
if (exception) {
  throw new Error(exception);
}

const result = value as Result;
console.log(
  `raster kernel's textures: ${result.cases} scenes on ${result.renderer} (${result.subpixelBits} sub-pixel bits): ${result.wrong} of ${result.channels} sample channels differ, the furthest by ${result.furthest}, in ${result.wrongCases} scenes, ${result.drawn} samples drawn in ${result.drawnCases}; ${result.halvedWrong} of ${result.halved} halved channels differ; ${result.meshWrong} of ${result.meshSamples} samples of ${result.meshes} meshes not one layer; ${result.refreshed} textures copied in, ${result.reused} held already; ${result.solidCases} scenes of a texture of one colour and no bytes, ${result.solidDrawn} samples drawn in them`,
);
console.log(
  `  through the CPU backend: ${result.backendWrong} sample channels and ${result.backendHalvedWrong} halved channels differ, ${result.backendLeftOut} scenes left out or refused, ${result.backendCopies} textures copied in for the kernel's ${result.kernelCopies} driven by hand`,
);
for (const [kind, [count, wrong, furthest]] of Object.entries(result.kinds).sort()) {
  console.log(`  ${kind}: ${count} scenes, ${wrong} channels differ, the furthest by ${furthest}`);
}

for (const example of result.examples) {
  console.log(`  ${example}`);
}

assert.ok(result.meshSamples > 10000, "meshes were drawn");
assert.ok(result.drawnCases > result.cases * 0.8, "most scenes drew something");
assert.ok(result.reused > 100 && result.refreshed > 100, "textures were held, and copied in again");
assert.ok(
  result.solidCases * 20 > result.cases && result.solidDrawn > result.cases * 10,
  "textures of one colour were drawn",
);
assert.equal(result.backendLeftOut, 0, "the CPU backend drew every scene");
assert.equal(
  result.backendCopies,
  result.kernelCopies,
  "and copied a texture in only as it changed",
);
if (!gpu) {
  assert.match(result.renderer, /SwiftShader/, "software GL is SwiftShader");
  assert.equal(result.subpixelBits, 4);
  assert.equal(result.wrong, 0, "the kernel's samples are the GPU's, whatever the sampler");
  assert.equal(result.halvedWrong, 0, "and its pixels the GPU's");
  assert.equal(result.meshWrong, 0, "a textured mesh covers each of its samples once");
  assert.equal(result.backendWrong, 0, "the CPU backend's samples are the GPU's");
  assert.equal(result.backendHalvedWrong, 0, "and its pixels");
}
