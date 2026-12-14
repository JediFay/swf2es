// The raster kernel's gradients (@swf2es/native's raster.zig) against the
// WebGL backend's snapshot, as raster-textures.ts holds its bitmap fills:
// random scenes in Chrome's software GL, SwiftShader, whose arithmetic the
// kernel's is. Ramps of 1 to 16 stops, their ratios in order, equal and
// going back, opaque, translucent and clear, spanned in RGB and in linear
// RGB, built from their records (Textures.addRamp) on the GPU and, fewer
// than 16 a frame, by rampOf; ramps given as bytes, as lines (addLine) and
// as textures of their own, as a ramp that found no line is; padded,
// reflected and repeated. Linear gradients across, along and askew, a
// sample's centre on an entry's edge, far past the ramp's ends, within a
// hair of its start, and collapsed to its middle. Radial gradients about a
// centre and about focal points to the circle itself, their places on
// entries' edges, at the focus, thousands of radii out, where a float's
// last bit is a good part of an entry, far enough out that their squares
// overflow a float, no numbers at all, and collapsed to the centre; each
// read no lower than a least entry. Vertex colours, colour transforms, snapped
// fills, at 1, 2 and 4 samples a side; several gradients over one another
// and over fills of one colour; a ramp named again by later draws, changed
// between them; and a bitmap of many rows read on a row's line.
//
// The samples, a layer 1, 2 or 4 times the bitmap's size not yet halved,
// must be the GPU's byte for byte, linear and radial alike, and the pixels
// halved from them the GPU's too. A radial gradient's place is found in
// single floats by both, in the same operations in the same order
// (radialPlace), so no entry is another even where a place lies on the
// edge between two; the scenes of ramps whose texels name their entries
// count the samples whose entries differ, and by how much.
//
// Each scene is drawn by the CPU backend as well (@swf2es/render/cpu), from
// registries of its own given what the GPU's are: the records through its
// rampOf, the rows' lines and focal points through its `supports`. Its
// samples and pixels must be the GPU's too, and no scene left out.
//
// --gpu runs on the machine's GPU, whose floats and sampler are another's:
// it reports how far the samples are apart, and asserts nothing of them.
//
//   node tests/player/raster-gradients.ts [--gpu] [cases, 3000]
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
  /** By gradient and spread: scenes, channels that differ, and the furthest apart. */
  kinds: Record<string, [cases: number, wrong: number, furthest: number]>;
  /** By where the texels lie: scenes, and channels that differ. */
  maps: Record<string, [cases: number, wrong: number]>;
  /**
   * Scenes of one opaque gradient whose ramp's texels name their entries,
   * linear and radial: their samples, those whose entry is not the GPU's,
   * and the most entries any is apart.
   */
  entryCases: [linear: number, radial: number];
  entries: [linear: number, radial: number];
  entriesApart: [linear: number, radial: number];
  entriesMost: [linear: number, radial: number];
  /** Radial samples read at their row's least entry, and those of places that are no numbers. */
  least: number;
  /** Fills of the radial program whose rows hold less than a radial gradient's focal float. */
  belowRadial: number;
  /** Ramps built from records, those built on the GPU among them, and ramps set again. */
  ramps: number;
  rampsOnGpu: number;
  refilled: number;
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
    const { RAMP_BYTES, RAMP_COUNT, RAMP_LINEAR, RAMP_RATIOS, RAMP_COLORS, TO_LINEAR, rampOf } =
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

    let seed = 23;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const below = (n) => Math.floor(rand() * n);
    const SPREADS = ["pad", "reflect", "repeat"];
    const WRAP_BITS = [R.CLAMP, R.MIRROR, R.REPEAT];
    const RASTER_BITS = [0, RASTER_MIRROR, RASTER_REPEAT];

    /** A ramp's record, as the player's rampRecord writes one: 1 to 16 stops, in RGB or linear RGB. */
    function recordOf() {
      const record = new Uint8Array(RAMP_BYTES);
      const count = [1, 2, 2, 2, 3, 3, 4, 5, 8, 15, 16, 1 + below(16)][below(12)];
      const linear = below(3) === 0;
      record[RAMP_COUNT] = count;
      record[RAMP_LINEAR] = linear ? 1 : 0;
      const ratios = [];
      for (let i = 0; i < count; i++) {
        ratios.push(below(256));
      }

      // In order, as a SWF's are; one in six as they came, some going back; ends at the ramp's own often.
      if (below(6)) {
        ratios.sort((a, b) => a - b);
      }

      if (below(2)) {
        ratios[0] = 0;
        ratios[count - 1] = count > 1 ? 255 : ratios[0];
      }

      const alphas = below(3);
      for (let i = 0; i < count; i++) {
        record[RAMP_RATIOS + i] = ratios[i];
        const at = RAMP_COLORS + i * 4;
        for (let c = 0; c < 3; c++) {
          const byte = [0, 255, below(256), below(256)][below(4)];
          record[at + c] = linear ? TO_LINEAR[byte] : byte;
        }

        record[at + 3] = alphas === 0 ? 255 : [0, 255, below(256), below(256)][below(4)];
      }

      return record;
    }

    /** A ramp whose texels name their entries: entry i opaque, its red i. */
    const INDEXED = new Uint8Array(1024);
    for (let i = 0; i < 256; i++) {
      INDEXED.set([i, 255 - i, (i * 7) & 255, 255], i * 4);
    }

    /** A record's 256 texels, RGBA bytes, as rampOf spans them. */
    function bytesOf(record) {
      const bytes = new Uint8Array(1024);
      rampOf(record, new Uint32Array(bytes.buffer), true);
      return bytes;
    }

    /**
     * A ramp in both registries: from a record (a line the backends build), as a line of bytes, or
     * as a texture of its own; "indexed", its texels its entries.
     */
    function rampOfKind(kind) {
      const record = kind === "indexed" ? null : recordOf();
      const ramp = { kind, record, version: 1, bytes: record ? bytesOf(record) : INDEXED, built: false };
      const add = (registry) => {
        if (kind === "indexed") {
          return registry.addLine(INDEXED.slice());
        }

        if (kind === "own") {
          return registry.add(256, 1, ramp.bytes.slice());
        }

        return registry.addRamp(record.slice());
      };
      ramp.handle = add(textures);
      const twin = add(cpuTextures);
      if (!ramp.handle || !twin || twin.id !== ramp.handle.id || twin.generation !== ramp.handle.generation ||
        textures.lineOf(twin.id) !== cpuTextures.lineOf(twin.id)) {
        throw new Error("the two registries' ramps are not one another's");
      }

      ramp.built = kind === "record";
      ramp.line = textures.lineOf(ramp.handle.id);
      return ramp;
    }

    /** Stage points for a fill of a w by h target: a rectangle over it, or a few triangles. */
    function pointsOf(w, h, whole) {
      const points = [];
      const indices = [];
      if (whole) {
        points.push(0, 0, w, 0, w, h, 0, h);
        indices.push(0, 1, 2, 0, 2, 3);
        return { points, indices };
      }

      if (below(3) === 0) {
        const x0 = below(Math.max(1, w - 1));
        const y0 = below(Math.max(1, h - 1));
        const x1 = x0 + 1 + below(w - x0);
        const y1 = y0 + 1 + below(h - y0);
        points.push(x0, y0, x1, y0, x1, y1, x0, y1);
        indices.push(0, 1, 2, 0, 2, 3);
        return { points, indices };
      }

      const triangles = 1 + below(3);
      for (let i = 0; i < triangles * 6; i++) {
        const size = i & 1 ? h : w;
        points.push(rand() * size * 1.4 - size * 0.2);
        if (i & 1) {
          indices.push(indices.length);
        }
      }

      return { points, indices };
    }

    /**
     * Where a linear gradient's texels lie, stage points to the ramp's 256 texels across: a b c d
     * tx ty, the second row the texel's v, which no line reads.
     */
    function linearMap(map, w, h) {
      switch (map) {
        case "edges": {
          // Samples' centres on entries' edges: which entry each takes is the last bit's to say.
          const scale = [0.5, 1, 2, 4, 256 / w][below(5)];
          return [scale, 0, 0, 1, -0.5 * scale + below(5) - 2, 0.5];
        }
        case "collapsed":
          // The ramp's middle, half a texel on (the player's COLLAPSED).
          return [0, 0, 0, 0, 128.5, 0.5];
        case "hair": {
          const hair = (rand() < 0.5 ? 1 : -1) * 10 ** -(5 + below(5));
          return [hair, 0, 0, 1, [0, 128, 255.999, 256, -hair * rand() * w][below(5)], 0.5];
        }
        case "far": {
          const scale = 0.2 + rand() * 4;
          return [scale, 0, 0, scale, (rand() - 0.5) * 10 ** (4 + below(30)), rand() * 100];
        }
        default: {
          const turn = [0, Math.PI / 2, Math.PI, rand() * Math.PI * 2][below(4)];
          const span = (0.1 + rand() * 3) * Math.max(w, h);
          const scale = 256 / span;
          return [Math.cos(turn) * scale, 0, Math.sin(turn) * scale, 0, (rand() - 0.3) * 256, 0.5];
        }
      }
    }

    /** Where a radial gradient's texels lie: stage points to its square's place, a unit its radius. */
    function radialMap(map, w, h) {
      switch (map) {
        case "edges": {
          // Centred on a sample's centre or a pixel's corner, a radius of entries a sample: places
          // along its axes on the edges between entries, and off them whatever the root rounds to.
          const radius = [32, 64, 128, 256, 51.2, 25.6][below(6)];
          const cx = below(w + 1) + [0, 0.5][below(2)];
          const cy = below(h + 1) + [0, 0.5][below(2)];
          return [1 / radius, 0, 0, 1 / radius, -cx / radius, -cy / radius];
        }
        case "collapsed":
          // The square's centre (the player's CENTRE), or any one place.
          return below(2) ? [0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, rand() * 2 - 1, rand() * 2 - 1];
        case "hair": {
          const hair = 10 ** -(5 + below(5));
          return [hair, 0, 0, hair, [0, 0.5, 1, -1][below(4)], [0, 0, 1e-7][below(3)]];
        }
        case "out": {
          // Tens to thousands of radii across, about any centre and turned: a float's last bit of
          // such a place is a good part of an entry (at 4,096 radii out, an eighth of one), so a
          // reflected or repeated ramp shows a place that is a bit off.
          const turn = rand() * Math.PI * 2;
          const radius = Math.max(w, h) / [8, 64, 512, 4096, 20000][below(5)];
          const cx = rand() * w;
          const cy = rand() * h;
          const a = Math.cos(turn) / radius;
          const b = -Math.sin(turn) / radius;
          const c = Math.sin(turn) / radius;
          const d = Math.cos(turn) / radius;
          return [a, b, c, d, -(a * cx + c * cy), -(b * cx + d * cy)];
        }
        case "far": {
          // So far out that a place's square overflows a float, as a matrix all but collapsed puts it.
          const scale = 10 ** (6 + below(32));
          return [scale * (rand() - 0.5), 0, 0, scale * (rand() - 0.5), scale * (rand() - 0.5), 0];
        }
        default: {
          const turn = rand() < 0.5 ? 0 : rand() * Math.PI * 2;
          const rx = (0.15 + rand() * 1.5) * Math.max(w, h);
          const ry = rand() < 0.6 ? rx : (0.15 + rand() * 1.5) * Math.max(w, h);
          const cx = (rand() * 1.4 - 0.2) * w;
          const cy = (rand() * 1.4 - 0.2) * h;
          const a = Math.cos(turn) / rx;
          const b = -Math.sin(turn) / ry;
          const c = Math.sin(turn) / rx;
          const d = Math.cos(turn) / ry;
          return [a, b, c, d, -(a * cx + c * cy), -(b * cx + d * cy)];
        }
      }
    }

    /** A gradient's fill: its geometry, its texels by map, its row's matrix and colours. */
    function fillOf(w, h, radial, map, whole, onLine) {
      const { points, indices } = pointsOf(w, h, whole);
      const t = radial ? radialMap(map, w, h) : linearMap(map, w, h);
      const count = points.length / 2;
      const texels = new Float32Array(points.length);
      for (let i = 0; i < points.length; i += 2) {
        texels[i] = t[0] * points[i] + t[2] * points[i + 1] + t[4];
        texels[i + 1] = t[1] * points[i] + t[3] * points[i + 1] + t[5];
      }

      // Places that are no numbers, or none finite: a vertex', or all of them.
      if (map === "none") {
        const all = below(2) === 0;
        for (let i = 0; i < points.length; i += 2) {
          if (all || below(2) === 0) {
            texels[i + below(2)] = [NaN, Infinity, -Infinity, 3e38][below(4)];
          }
        }
      }

      // No vertex of a line's fill samples the stage's pixel (TARGET_TEXEL), which the GPU would
      // read the lines' texture at, another gradient's line: the CPU backend refuses such a draw.
      for (let i = 0; i < points.length && onLine; i += 2) {
        if (texels[i] <= R.TARGET_TEXEL / 2) {
          texels[i] = -texels[i];
        }
      }

      const colors = new Uint32Array(count);
      const shade = whole ? 0 : below(5);
      const one = () => (([255, 255, 255, 128, below(256)][shade] << 24) | (shade > 1 ? below(1 << 24) : 0xffffff)) >>> 0;
      const first = one();
      for (let i = 0; i < count; i++) {
        colors[i] = shade === 4 ? one() : first;
      }

      let m = [1, 0, 0, 1, 0, 0];
      if (!whole && map !== "edges" && rand() < 0.3) {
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
      switch (whole ? 2 : below(5)) {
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
        snap: !whole && rand() < 0.2, radial, map };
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

    const MAPS = ["about", "about", "edges", "collapsed", "hair", "far", "none", "edges", "out", "out"];
    const result = { renderer, subpixelBits, cases: ${cases}, channels: 0, wrong: 0, furthest: 0, wrongCases: 0,
      drawn: 0, drawnCases: 0, halved: 0, halvedWrong: 0, kinds: {}, maps: {},
      entryCases: [0, 0], entries: [0, 0], entriesApart: [0, 0], entriesMost: [0, 0], least: 0,
      belowRadial: 0,
      ramps: 0, rampsOnGpu: 0, refilled: 0, backendWrong: 0, backendHalvedWrong: 0, backendLeftOut: 0, examples: [] };
    // A few ramps live at a time, each named by several scenes, and set again now and then.
    const live = [];
    const retire = () => {
      while (live.length > 8) {
        const gone = live.splice(below(live.length - 1), 1)[0];
        textures.remove(gone.handle.id);
        cpuTextures.remove(gone.handle.id);
        kernel.dropTexture(gone.handle.id);
      }
    };
    // A bitmap of many rows, which a row's line reads one row of.
    const rowsOfBitmap = 5 + below(20);
    const bitmap = { bytes: new Uint8Array(256 * rowsOfBitmap * 4), version: 1 };
    for (let i = 0; i < bitmap.bytes.length; i += 4) {
      const a = [255, 255, below(256)][below(3)];
      bitmap.bytes.set([Math.round((below(256) * a) / 255), Math.round((below(256) * a) / 255),
        Math.round((below(256) * a) / 255), a], i);
    }

    bitmap.handle = textures.add(256, rowsOfBitmap, bitmap.bytes.slice());
    cpuTextures.add(256, rowsOfBitmap, bitmap.bytes.slice());

    for (let k = 0; k < ${cases}; k++) {
      const n = 1 << (k % 3);
      const w = 2 + below(Math.floor(96 / n));
      const h = 2 + below(Math.floor(96 / n));
      const map = MAPS[below(MAPS.length)];
      const radial = below(2) === 1;
      const spread = below(3);
      // One scene in four is one opaque gradient over the whole target whose ramp names its
      // entries; one in sixteen draws sixteen ramps or more made in its frame, which the GPU builds.
      const entryScene = k % 4 === 1 && map !== "none";
      const many = k % 16 === 6;
      const lined = k % 32 === 20;

      const fills = [];
      const count = entryScene ? 1 : many ? 16 + below(6) : 1 + below(3);
      for (let i = 0; i < count; i++) {
        // One in five of the others of one colour, between the gradients.
        const plain = !entryScene && !many && !lined && i > 0 && rand() < 0.2;
        let ramp = null;
        if (!lined && !plain) {
          const fresh = many || entryScene || live.length < 3 || rand() < 0.4;
          if (fresh) {
            ramp = rampOfKind(entryScene ? "indexed" : many ? "record" : ["record", "record", "record", "own"][below(4)]);
            live.push(ramp);
            result.ramps += ramp.built ? 1 : 0;
            result.rampsOnGpu += ramp.built && many ? 1 : 0;
          } else {
            ramp = live[below(live.length)];
            if (ramp.built && rand() < 0.3 && !fills.some((f) => f.ramp === ramp)) {
              // Set again where it is, as a gradient under another colour is (Paints): the
              // registries told, and the kernel by the version alone.
              ramp.record = recordOf();
              ramp.bytes = bytesOf(ramp.record);
              ramp.version++;
              textures.refill(ramp.handle.id, 256, 1, ramp.record.slice());
              cpuTextures.refill(ramp.handle.id, 256, 1, ramp.record.slice());
              result.refilled++;
            }
          }
        }

        const fill = fillOf(w, h, lined ? false : radial, map, entryScene, ramp !== null && ramp.line >= 0);
        fill.plain = plain;
        fill.ramp = ramp;
        // The least entry a radial one reads: a padded, centred one's 8, or any.
        fill.focal = [0, 0, 0, 1, -1, 0.99, -0.99, rand() * 2 - 1, rand() * 2 - 1][below(9)];
        fill.least = spread === 0 && fill.focal === 0 ? 8 : [0, 0, 0, 3, 200][below(5)];
        fills.push(fill);
      }

      scene.reset();
      rows.reset();
      const ids = [];
      const rowOf = [];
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
        if (lined) {
          // A bitmap's row, read on the row's line whatever the texels' v.
          fill.line = below(rowsOfBitmap);
          rows.line(row, fill.line);
          scene.draw(handle.id, row, R.NORMAL, bitmap.handle.id, WRAP_BITS[spread] | (fill.snap ? R.SNAP : 0));
          continue;
        }

        if (fill.plain) {
          scene.draw(handle.id, row, R.NORMAL, -1, fill.snap ? R.SNAP : 0);
          continue;
        }

        if (fill.ramp.line >= 0) {
          rows.line(row, fill.ramp.line);
        }

        if (fill.radial) {
          rows.radial(row, fill.focal, fill.least);
          if (fill.ramp.line < 0 && rand() < 0.15) {
            // A row whose focal float lies below any radial gradient's, on a ramp of its own:
            // the radial program then reads the places as texels, as it reads a bitmap's.
            rows.data[row * 16 + 7] = 0.25 + rand() * 0.5;
            result.belowRadial++;
          }
        }

        scene.draw(handle.id, row, R.NORMAL, fill.ramp.handle.id,
          WRAP_BITS[spread] | (fill.radial ? R.RADIAL_FILL : 0) | (fill.snap ? R.SNAP : 0));
      }

      R.plan(scene, 0, commands);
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

      // The kernel driven by hand: each ramp a texture of its own, its 256 texels by 1.
      const view = [(2 * target.scale) / target.width, (2 * target.scale) / target.height, -1, -1];
      const stage = [0, 0, 1, 1 / target.scale];
      const namedOf = new Map();
      const named = (fill) => {
        if (lined) {
          return { id: bitmap.handle.id, generation: bitmap.handle.generation, version: 1,
            width: 256, height: rowsOfBitmap, pixels: bitmap.bytes, fill: 0 };
        }

        let texture = namedOf.get(fill.ramp);
        if (!texture) {
          texture = { id: fill.ramp.handle.id, generation: fill.ramp.handle.generation,
            version: fill.ramp.version, width: 256, height: 1, pixels: fill.ramp.bytes, fill: 0 };
          namedOf.set(fill.ramp, texture);
        }

        return texture;
      };
      const raster = (width, height, grid) => {
        const out = new Uint32Array(width * height);
        kernel.begin({ width, height, samples: grid, view, unit: target.scale / target.pixel, clear: 0, stage });
        fills.forEach((fill, i) => {
          const flags = (fill.snap ? RASTER_SNAP : 0) |
            (fill.plain ? 0 : RASTER_BITS[spread] | (fill.radial ? RASTER_RADIAL : 0));
          kernel.fill(fill.positions, fill.colors, fill.indices, rows.data, rowOf[i], flags,
            fill.plain ? null : fill.texels, fill.plain ? null : named(fill));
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
      const own = raster(w * n, h * n, 1);
      const ownPixels = raster(w, h, n);
      for (const id of ids) {
        geometries.remove(id);
        cpuGeometries.remove(id);
      }

      geometries.endFrame();
      cpuGeometries.endFrame();
      retire();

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
      if (backendWrong && !wrong && result.examples.length < 8) {
        result.examples.push("case " + k + " (" + w + "x" + h + " at " + n + "): " + backendWrong +
          " channels of the CPU backend's are not the GPU's, where the kernel's driven by hand are");
      }

      if (entryScene) {
        // Each sample's red is its entry.
        const which = radial ? 1 : 0;
        result.entryCases[which]++;
        for (let i = 0; i < own.length; i += 4) {
          if (samples[i + 3] === 0 && own[i + 3] === 0) {
            continue;
          }

          result.entries[which]++;
          const apart = Math.abs(own[i] - samples[i]);
          result.entriesApart[which] += apart ? 1 : 0;
          result.entriesMost[which] = Math.max(result.entriesMost[which], apart);
          result.least += radial && samples[i] === fills[0].least && fills[0].least > 0 ? 1 : 0;
        }
      }

      const name = lined ? "a bitmap's row by a line" : (radial ? "radial, " : "linear, ") + SPREADS[spread];
      const stats = (result.kinds[name] ??= [0, 0, 0]);
      stats[0]++;
      stats[1] += wrong;
      stats[2] = Math.max(stats[2], furthest);
      const mapped = (result.maps[map] ??= [0, 0]);
      mapped[0]++;
      mapped[1] += wrong;
      result.channels += own.length;
      result.wrong += wrong;
      result.furthest = Math.max(result.furthest, furthest);
      result.wrongCases += wrong ? 1 : 0;
      if (wrong && result.examples.length < 8) {
        const at = own.findIndex((byte, i) => byte !== samples[i]);
        result.examples.push("case " + k + " (" + name + ", " + map + ", " + w + "x" + h + " at " + n + ", " +
          fills.length + " fills, focal " + fills[0].focal + ", least " + fills[0].least + "): " + wrong +
          " channels, furthest " + furthest + ", the first at " + at + ", " + own[at] + " for the GPU's " + samples[at]);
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
  `raster kernel's gradients: ${result.cases} scenes on ${result.renderer} (${result.subpixelBits} sub-pixel bits): ${result.wrong} of ${result.channels} sample channels differ, the furthest by ${result.furthest}, in ${result.wrongCases} scenes, ${result.drawn} samples drawn in ${result.drawnCases}; ${result.halvedWrong} of ${result.halved} halved channels differ; ${result.ramps} ramps built from records, ${result.rampsOnGpu} of them on the GPU, ${result.refilled} set again; ${result.belowRadial} fills of rows below a radial gradient's`,
);
console.log(
  `  entries, by ramps whose texels name them: linear, ${result.entriesApart[0]} of ${result.entries[0]} samples in ${result.entryCases[0]} scenes read another entry than the GPU's, the furthest ${result.entriesMost[0]} apart; radial, ${result.entriesApart[1]} of ${result.entries[1]} in ${result.entryCases[1]}, the furthest ${result.entriesMost[1]} apart, ${result.least} read at their row's least entry`,
);
console.log(
  `  through the CPU backend: ${result.backendWrong} sample channels and ${result.backendHalvedWrong} halved channels differ, ${result.backendLeftOut} scenes left out or refused`,
);
for (const [kind, [count, wrong, furthest]] of Object.entries(result.kinds).sort()) {
  console.log(`  ${kind}: ${count} scenes, ${wrong} channels differ, the furthest by ${furthest}`);
}

for (const [map, [count, wrong]] of Object.entries(result.maps).sort()) {
  console.log(`  texels ${map}: ${count} scenes, ${wrong} channels differ`);
}

for (const example of result.examples) {
  console.log(`  ${example}`);
}

assert.ok(result.drawnCases > result.cases * 0.8, "most scenes drew something");
// Enough of each for the scenes drawn, that none of the above holds of nothing.
const scenes = result.cases;
assert.ok(result.entries[0] > scenes * 50 && result.entries[1] > scenes * 50, "entries were read");
assert.ok(result.least > scenes * 3, "radial gradients were read at their least entry");
assert.ok(
  result.rampsOnGpu > scenes / 10 && result.refilled > scenes / 50,
  "ramps were built on the GPU, and set again",
);
assert.equal(result.backendLeftOut, 0, "the CPU backend drew every scene");
if (!gpu) {
  assert.match(result.renderer, /SwiftShader/, "software GL is SwiftShader");
  assert.equal(result.subpixelBits, 4);
  assert.equal(result.wrong, 0, "the kernel's samples are the GPU's, linear and radial");
  assert.equal(result.halvedWrong, 0, "and its pixels the GPU's");
  assert.deepEqual(result.entriesApart, [0, 0], "no sample reads another entry than the GPU's");
  assert.equal(result.backendWrong, 0, "the CPU backend's samples are the GPU's");
  assert.equal(result.backendHalvedWrong, 0, "and its pixels");
}
