// Cost of one part of a CPU bitmap draw at a time in the tests' Chrome.
// Give two built checkouts to time them interleaved. The ordinary player
// benchmark (--readback) has the rest of the frame and the script's work.
//
//   node tests/player/raster-bench.ts [--before DIR] [--runs N] [case...]
//   geometry moves a drawing of 16,384 quads. geometry4096, geometry1024
//   and geometry256 move smaller drawings over the same bitmap.
//   narrow and narrow4 move 4,096 triangles at one and four samples per side.
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { withPage } from "./chrome.ts";

const args = process.argv.slice(2);
const beforeAt = args.indexOf("--before");
const runsAt = args.indexOf("--runs");
const runs = runsAt < 0 ? 5 : Number(args[runsAt + 1]);
if (beforeAt >= 0 && !args[beforeAt + 1]) {
  throw new Error("--before needs a built checkout");
}

const before = beforeAt < 0 ? null : resolve(args[beforeAt + 1]);
const cases = args.filter(
  (arg, i) => !arg.startsWith("--") && !["--before", "--runs"].includes(args[i - 1] ?? ""),
);
const names = [
  "tile",
  "geometry",
  "geometry4096",
  "geometry1024",
  "geometry256",
  "clear",
  "solid",
  "solid2",
  "narrow",
  "narrow4",
  "nearest",
  "nearestAlpha",
  "nearestSliver",
  "varied",
  "varied2",
  "filtered",
  "filtered4",
  "map",
  "overlap",
  "overlap4",
  "into",
  "into4",
  "intoSmall",
  "intoInset",
  "intoStrip",
  "intoLarge",
  "intoOpaque",
  "intoSparse",
  "small",
  "small2",
];

interface Result {
  name: string;
  ms: number;
  digest: number;
}

async function measure(dir: string | null): Promise<Result[]> {
  const mounts: [string, string][] = dir
    ? ["native", "render", "player"].map((pkg) => [
        `/${pkg}/`,
        `${resolve(dir, "packages", pkg, "dist")}${sep}`,
      ])
    : [];
  const { value, exception } = await withPage(
    "runSwf",
    (evaluate) =>
      evaluate<Result[]>(`(async () => {
      const { RenderView } = await import("@swf2es/player/scene");
      const { CpuBackend } = await import("@swf2es/render/cpu");
      const { cpuDrawer } = await import("@swf2es/player/cpu");
      const { BitmapObject } = await import("/player/display/bitmapobject.js");
      const { BitmapStore } = await import("/player/bitmap/bitmap.js");
      const { ShapeObject, CONTENT } = await import("/player/display/display.js");
      const { Drawing } = await import("/player/display/drawing.js");
      const { drawDisplayObject } = await import("/player/bitmap/draw.js");
      const { Geometries, Textures, Keeps, Commands, Filters, Rows, SceneList, NORMAL, plan } =
        await import("@swf2es/render");
      const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
      const out = [];
      const measure = (name, count, draw) => {
        let digest = 0x811c9dc5;
        const hash = pixels => {
          for (const word of pixels) {
            digest = Math.imul(digest ^ word, 16777619) >>> 0;
          }
        };
        hash(draw(0));
        for (let i = 0; i < count * 2; i++) {
          draw(i);
        }
        const times = [];
        for (let j = 0; j < 11; j++) {
          const start = performance.now();
          for (let i = 0; i < count; i++) {
            draw(i);
          }
          times.push((performance.now() - start) / count);
        }
        hash(draw(1));
        times.sort((a, b) => a - b);
        out.push({ name, ms: times[5], digest });
      };
      for (const name of ${JSON.stringify(cases.length ? cases : names)}) {
        if (name === "tile") {
          // A different tile of a large store every time. WebGL has
          // uploaded it already and let the upload bytes go.
          const view = new RenderView({ drawer: "gpu", width: 32, height: 32 });
          const cpu = new CpuBackend({ drainsRegistries: false });
          view.shareDraws(cpu);
          const store = new BitmapStore(512, 512, true, 0);
          const pixels = store.pixels;
          for (let i = 0; i < pixels.length; i++) {
            pixels[i] = 0xff000000 | i;
          }
          store.changed();
          const source = new BitmapObject(store);
          view.render(source);
          measure(name, 100, i => {
            m.tx = -(i % 480);
            const tile = view.snapshot(source, m, 32, 32, 1);
            if (tile[0] !== (0xff000000 + i % 480)) {
              throw new Error("wrong tile");
            }
            return tile;
          });
          if (cpu.unsupported || cpu.refused || cpu.textureCopies !== 1) {
            throw new Error("unexpected fallback or stale texture");
          }
          m.tx = 0;
          view.destroy();
        } else if (name === "narrow" || name === "narrow4") {
          // Move a grid of narrow triangles so repeated draws still rasterize.
          const { RasterKernel } = await import("@swf2es/native/render");
          const kernel = new RasterKernel();
          const count = 64 * 64;
          const positions = new Float32Array(count * 6);
          const colors = new Uint32Array(count * 3);
          const indices = new Uint32Array(count * 3);

          for (let i = 0; i < count; i++) {
            const x = (i % 64) * 8;
            const y = Math.floor(i / 64) * 8;
            const w = 1 + i % 9;
            positions.set([x, y, x + w, y + 1, x, y + 12], i * 6);
            colors.fill(0xff000000 | Math.imul(i, 0x369daf), i * 3, i * 3 + 3);
            indices.set([i * 3, i * 3 + 1, i * 3 + 2], i * 3);
          }

          const row = new Float32Array([1,0,0,1,0,0,0,0,1,1,1,1,0,0,0,0]);
          const samples = name === "narrow4" ? 4 : 1;
          const target = { width: 512, height: 512, samples, view: [2/512,2/512,-1,-1], unit: 1, clear: 0 };
          const result = new Uint32Array(512 * 512);
          let offset = 0;
          measure(name, samples === 4 ? 1 : 4, () => {
            row[4] = (offset++ % 8) / 8;
            kernel.begin(target);
            kernel.fill(positions, colors, indices, row, 0, 0);
            if (!kernel.finish(result)) {
              throw new Error("narrow triangle draw refused");
            }
            return result;
          });
          if (!result.some(Boolean)) {
            throw new Error("empty triangle grid");
          }

          kernel.dispose();
        } else if (name === "nearestSliver") {
          // Each diagonal triangle covers four samples thousands of columns
          // apart. Building a full column table here dwarfs the draw.
          const { RasterKernel, RASTER_REPEAT } = await import("@swf2es/native/render");
          const kernel = new RasterKernel();
          const xy = new Float32Array([0, 0, 4, 0, 8192, 2]);
          const colors = new Uint32Array(3).fill(0xffffffff);
          const indices = new Uint32Array(128 * 3);
          for (let i = 0; i < indices.length; i++) {
            indices[i] = i % 3;
          }
          const row = new Float32Array([1,0,0,1,0,0,0,0,1,1,1,1,0,0,0,0]);
          const pixels = new Uint8Array(4 * 2 * 4).fill(255);
          const texture = { id: 1, version: 1, generation: 1, width: 4, height: 2, pixels, fill: 0 };
          const target = { width: 8192, height: 2, samples: 1, view: [2/8192,1,-1,-1], unit: 1, clear: 0 };
          const result = new Uint32Array(8192 * 2);
          measure(name, 100, () => {
            kernel.begin(target);
            kernel.fill(xy, colors, indices, row, 0, RASTER_REPEAT, xy, texture);
            if (!kernel.finish(result)) {
              throw new Error("bitmap draw refused");
            }
            return result;
          });
          if (result.filter(Boolean).length !== 4) {
            throw new Error("wrong triangle coverage");
          }
          kernel.dispose();
        } else if (name === "nearest" || name === "nearestAlpha") {
          // A moving window wide enough to cross several strips. At four
          // samples a side only the opaque bitmap can reuse a previous row.
          const cpu = cpuDrawer();
          const store = new BitmapStore(1288, 64, true, 0);
          const pixels = store.pixels;
          const alpha = name === "nearestAlpha" ? 0x80000000 : 0xff000000;
          for (let i = 0; i < pixels.length; i++) {
            pixels[i] = alpha | (Math.imul(i, 0x369daf) & 0x7f7f7f);
          }
          store.changed();
          const source = new BitmapObject(store);
          const move = { ...m };
          measure(name, 4, i => {
            move.tx = -i;
            return cpu.snapshot(source, move, 1280, 64, 4);
          });
          if (cpu.unsupported || cpu.refused) {
            throw new Error("bitmap draw refused");
          }
          cpu.destroy();
        } else if (name === "varied" || name === "varied2") {
          // A control for the 4 by 4 resolve. A smoothed bitmap sample
          // generally differs from all its neighbours.
          const size = 128;
          const cpu = cpuDrawer();
          const store = new BitmapStore(size, size, false, 0);
          const pixels = store.pixels;
          for (let i = 0; i < pixels.length; i++) {
            pixels[i] = 0xff000000 | Math.imul(i, 0x369daf);
          }
          store.changed();
          const source = new BitmapObject(store);
          const n = name === "varied2" ? 2 : 4;
          // A bitmap at its own size is snapped and read nearest even
          // when it asks for smoothing. Scale it and check both samplers.
          const scale = { ...m, a: 1.125, d: 1.125 };
          const draw = () => cpu.snapshot(source, scale, size, size, n);
          const nearest = draw();
          source.smoothing = true;
          source.invalidate(CONTENT);
          if (draw().every((p, i) => p === nearest[i])) {
            throw new Error("smoothing made no difference");
          }
          measure(name, n === 2 ? 12 : 3, draw);
          if (cpu.unsupported || cpu.refused) {
            throw new Error("bitmap draw refused");
          }
          cpu.destroy();
        } else if (name === "overlap" || name === "overlap4") {
          // A stack of six filtered layers with intersecting bounds.
          const { Container } = await import("/player/display/container.js");
          const { filterDefaults } = await import("/player/display/filters.js");
          const cpu = cpuDrawer();
          const source = new Container();
          for (const x of [112, 52, 172, 142, 82, 202]) {
            const shape = new ShapeObject(null);
            const ink = shape.drawing = new Drawing();
            ink.beginFill({ type: "solid", color: 0x80208090 });
            ink.drawRect(x, 128, 256, 256);
            ink.endFill();
            shape.invalidate(CONTENT);
            shape.filters = [{ ...filterDefaults("blur"), blurX: 2, blurY: 2 }];
            source.addChildAt(shape, 0);
          }
          const n = name === "overlap4" ? 4 : 1;
          measure(name, n === 4 ? 1 : 4, () => cpu.snapshot(source, m, 512, 512, n));
          if (cpu.refused || cpu.unsupported || cpu.filteredRects.length !== 24) {
            throw new Error("expected six filtered layers");
          }
          cpu.destroy();
        } else if (name.startsWith("geometry")) {
          // Many immutable triangles in one drawing, only a small
          // moving part of it inside the destination.
          const cpu = new CpuBackend();
          const gs = new Geometries();
          const ts = new Textures();
          const rows = new Rows();
          const scene = new SceneList();
          const commands = new Commands();
          const filters = new Filters();
          const keeps = new Keeps();
          const count = Number(name.slice("geometry".length)) || 16384;
          const positions = new Float32Array(count * 8);
          const colors = new Uint32Array(count * 4);
          const indices = new Uint32Array(count * 6);
          for (let i = 0; i < count; i++) {
            const x = (i % 128) * 2;
            const y = Math.floor(i / 128) * 2;
            positions.set([x,y,x+1,y,x+1,y+1,x,y+1], i * 8);
            colors.fill(0xff00ffff + i * 65536, i * 4, i * 4 + 4);
            const b = i * 4;
            indices.set([b,b+1,b+2,b,b+2,b+3], i * 6);
          }
          const id = gs.add({ positions, colors, indices }).id;
          const target = { width:32, height:32, scale:1, x:0, y:0, pixel:1, filterPixel:1, resolution:1 };
          measure(name, 163840 / count, i => {
            i %= 128;
            rows.reset();
            scene.reset();
            scene.draw(id, rows.add(1,0,0,1,-i,0,null), NORMAL);
            plan(scene,0,commands);
            const drawn = cpu.trySnapshotArgb(commands,scene,rows,gs,ts,filters,keeps,target,32,32,1);
            if (!drawn || !drawn[i % 2]) {
              throw new Error("geometry missing");
            }
            return drawn;
          });
          cpu.destroy();
        } else {
          const small = name === "small" || name === "small2";
          const over = name.startsWith("into");
          const size = small || name === "intoSmall" ? 16 : name === "map" ? 32 : name === "intoLarge" ? 1024 : 512;
          const cpu = cpuDrawer();
          const o = new ShapeObject(null);
          const ink = o.drawing = new Drawing();
          const opaque = name === "intoOpaque" || name === "intoSparse";
          ink.beginFill({ type: "solid", color: over && !opaque ? 0x80208090 : 0xff602099 });
          const side = name === "clear" ? 32 : size;
          if (name === "intoSparse") {
            // Opaque corners keep the full bounds with long clear stretches in between.
            ink.drawRect(0, 0, 128, 128);
            ink.drawRect(size - 128, size - 128, 128, 128);
          } else {
            ink.drawRect(0, 0, side, side);
          }
          ink.endFill();
          o.invalidate(CONTENT);
          if (name === "filtered" || name === "filtered4" || name === "map") {
            const { Container } = await import("/player/display/container.js");
            const { filterDefaults } = await import("/player/display/filters.js");
            const container = new Container();
            // The map stays a single colour. Only a small part of it
            // shifts the shape left by one pixel.
            o.filters = name === "map" ? [{
              ...filterDefaults("displacementMap"),
              mapBitmap: { $store: new BitmapStore(1024, 1024, true, 0xffc08000) },
              mapPoint: [-128, -512], componentX: 1, scaleX: 4,
            }] : [{ ...filterDefaults("blur"), blurX: 4, blurY: 4 }];
            container.addChildAt(o, 0);
            const n = name === "filtered4" ? 4 : 1;
            const draw = () => cpu.snapshot(container, m, size, size, n);
            if (name === "map") {
              const pixels = draw();
              if (pixels[size - 2] !== 0xff602099 || pixels[size - 1] !== 0) {
                throw new Error("map did not shift the shape");
              }
            }
            measure(name, name === "map" ? 24 : 4, draw);
            if (cpu.filteredRects.length !== 4) {
              throw new Error("expected one filtered output");
            }
          } else if (over) {
            // Time the composition too, with a known opaque destination.
            // Inset and strip exercise shorter rows with a stride.
            const dst = new BitmapStore(size, size, false, 0xff809040);
            const clip = name === "intoInset" ? {x: 40, y: 40, width: 432, height: 432}
              : name === "intoStrip" ? {x: 1, y: 0, width: 16, height: 512} : null;
            const count = size === 16 ? 1000 : name === "intoStrip" ? 100 : name === "into4" ? 2 : size === 1024 ? 4 : 16;
            measure(name, count, () => {
              drawDisplayObject(cpu, dst, o, m, null, "normal", clip, name === "into4" ? 4 : 1);
              return dst.readable;
            });
          } else {
            const n = name.endsWith("2") ? 2 : 4;
            measure(name, small ? 1000 : 6, () => cpu.snapshot(o, m, size, size, n));
          }
          if (cpu.unsupported || cpu.refused) {
            throw new Error("CPU draw refused");
          }
          cpu.destroy();
        }
      }
      return out;
    })()`),
    false,
    { mounts },
  );
  assert.equal(exception, null, exception ?? "browser exception");
  assert.ok(value);
  return value;
}

for (const name of cases) {
  assert.ok(names.includes(name), `unknown case ${name}`);
}
assert.ok(Number.isInteger(runs) && runs >= 1);
const series = new Map<string, { before: number[]; after: number[]; digest: number }>();
for (let run = 0; run < runs; run++) {
  for (const dir of before ? (run % 2 ? [null, before] : [before, null]) : [null]) {
    const results = await measure(dir);
    for (const { name, ms, digest } of results) {
      let row = series.get(name);
      if (!row) {
        row = { before: [], after: [], digest };
        series.set(name, row);
      }
      assert.equal(digest, row.digest, name);
      row[dir ? "before" : "after"].push(ms);
    }
  }
}

function times(values: number[]): string {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return `${(median * 1000).toFixed(2)} µs [${values.map((v) => (v * 1000).toFixed(2)).join(", ")}]`;
}
for (const [name, row] of series) {
  console.log(
    `${name}  ${row.digest.toString(16)}  ${before ? `${times(row.before)} → ` : ""}${times(row.after)}`,
  );
}
