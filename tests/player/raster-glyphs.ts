// The glyph program against SwiftShader. Synthetic quads with holes and
// slanted edges, two tables with different cutoffs, grid fitting, turns,
// reflections and colour transforms. Each scene is drawn both before and
// after the resolve. A glyph used as a stencil must discard the rest of
// the quad, even when the ink itself is transparent.
//
//   node tests/player/raster-glyphs.ts [--gpu] [cases, 600]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  masks: number;
  refused: number;
  ink: number;
  channels: number;
  wrong: number;
  furthest: number;
  examples: string[];
}

const gpu = process.argv.includes("--gpu");
const cases = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 600);
const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const R = await import("@swf2es/render");
    const { WebGLBackend } = await import("@swf2es/render/webgl");
    const { CpuBackend } = await import("@swf2es/render/cpu");
    const web = WebGLBackend.onCanvas(undefined, { antialias: false, stencil: true, alpha: true });
    const gl = web.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const cpu = new CpuBackend({ subpixelBits: gl.getParameter(gl.SUBPIXEL_BITS) === 4 ? 4 : 8 });
    const result = { renderer, masks: 0, refused: 0, ink: 0, channels: 0, wrong: 0, furthest: 0, examples: [] };
    const scene = new R.SceneList();
    const rows = new R.Rows();
    const commands = new R.Commands();
    const textures = new R.Textures();
    const filters = new R.Filters();
    const keeps = new R.Keeps();
    const geometries = new R.Geometries();
    const local = new R.Geometries();
    const indices = Uint32Array.of(0, 1, 2, 0, 2, 3);
    const outlines = new Float32Array(2 * 1024 * 4);
    // Across a texture row. The next epoch moves the triangle inside the box.
    const start = 1021;
    const w = 36;
    const h = 32;
    const add = (data) => {
      const id = geometries.add(data).id;
      if (local.add(data).id !== id) throw new Error("geometry ids differ");
      return id;
    };
    const box = add({
      positions: Float32Array.of(0, 0, w, 0, w, h, 0, h),
      colors: new Uint32Array(4).fill(0xff443322),
      indices
    });
    const other = add({
      positions: Float32Array.of(0, 0, w, 0, w, h, 0, h),
      colors: new Uint32Array(4).fill(0xffccdde0),
      indices
    });
    let seed = 169;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    for (let k = 0; k < ${cases}; k++) {
      const n = [1, 2, 4][k % 3];
      const mask = k % 5 === 0;
      const epoch = Math.floor(k / 20) + 1;
      const tip = 2 + epoch % 6;
      outlines.set([
        0,0,10,0, 10,0,10,12, 10,12,0,12, 0,12,0,0,
        2,2,tip,10, tip,10,8,2, 8,2,2,2,
      ], start * 4);
      web.uploadOutlines(outlines, start + 7, epoch);
      cpu.uploadOutlines(outlines, start + 7, epoch);
      rows.reset();
      scene.reset();
      const vertices = new Float32Array(4 * 18);
      const table = new Float32Array(48 * 4);
      table.set([8, 0.35, -0.22, 0, 16, 0.25, -0.71, 0, 24, 0.1, -0.25, 0, 12, 0.8, -0.3, 0]);
      const mode = Float32Array.of(Math.floor(k / 3) % 3, 440 * rand() - 220, 840 * rand() - 420, 0);
      const alpha = mask ? 0 : rand();
      const rgb = k % 4 === 0 ? [1, 1, 1] : [rand(), rand(), rand()];
      const size = 6 + rand() * 22;
      const pen = [rand(), rand()];
      for (let i = 0; i < 4; i++) {
        const right = i === 1 || i === 2;
        const bottom = i >= 2;
        vertices.set([
          0, 0, ...pen, 192, 67, right ? 10 : 0, bottom ? 12 : 0,
          right ? 1 : -1, bottom ? 1 : -1, start, 7, size / 12, size, ...rgb, alpha,
        ], 18 * i);
      }
      const id = add({
        positions: Float32Array.of(0,0,10,0,10,12,0,12),
        colors: new Uint32Array(0), indices, glyphs: { vertices, mode, table }
      });
      const flip = k % 7 === 0;
      const turned = k % 2 !== 0;
      const ct = k % 4 === 1 ? {
        rMul: 1.2, gMul: 0.78, bMul: 1, aMul: 0.75,
        rAdd: 0.1, gAdd: -0.1, bAdd: 0, aAdd: 0
      } : null;
      const row = rows.add(
        (flip ? -1 : 1) * (rand() + 0.5), turned ? rand() * 0.8 - 0.4 : 0,
        turned ? rand() * 0.9 - 0.45 : 0, rand() + 0.5,
        (flip ? 27 : 5) + rand(), 4 + rand(), ct);
      if (mask) {
        result.masks++;
        scene.marker(R.MASK_BEGIN);
        scene.draw(id, row, R.NORMAL);
        scene.marker(R.MASK_USE, 1, 1);
        scene.draw(box, rows.add(1, 0, 0, 1, 0, 0, null), R.NORMAL);
        scene.marker(R.MASK_POP, 1, 1);
        // A fresh mask. Counts left behind by a missed pop would
        // draw the second colour through the first mask as well.
        scene.marker(R.MASK_BEGIN);
        const first = scene.length;
        scene.draw(box, rows.add(0.1, 0, 0, 1, 0, 0, null), R.NORMAL);
        scene.marker(R.MASK_USE, first, 1);
        scene.draw(other, rows.add(1, 0, 0, 1, 0, 0, null), R.NORMAL);
        scene.marker(R.MASK_POP, first, 1);
      } else {
        const clipped = k % 7 === 3;
        if (clipped) {
          scene.marker(R.MASK_BEGIN);
          scene.draw(box, rows.add(0.5, 0, 0, 1, 0, 0, null), R.NORMAL);
          scene.marker(R.MASK_USE, 1, 1);
        }
        scene.draw(id, row, R.NORMAL);
        // Same outline a second time, under another row.
        scene.draw(id, rows.add(1, 0, 0, 1, 13, 9, null), R.NORMAL);
        if (clipped) scene.marker(R.MASK_POP, 1, 1);
      }
      R.plan(scene, 0, commands);
      const target = { width: w * n, height: h * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n, filterPixel: n };
      for (const resolve of n > 1 ? [1, n] : [1]) {
        const draw = (backend, gs) => backend.snapshot(
          commands, scene, rows, gs, textures, filters, keeps, target, w * n / resolve, h * n / resolve, resolve
        );
        const expected = draw(web, geometries);
        const actual = draw(cpu, local);
        result.channels += expected.length;
        if (expected.some(x => x)) result.ink++;
        for (let i = 0; i < expected.length; i++) {
          const delta = Math.abs(actual[i] - expected[i]);
          if (delta) {
            if (result.examples.length < 8) result.examples.push(
              "case " + k + " at " + n + "x, resolve " + resolve + ", byte " + i +
              ": " + actual[i] + " for " + expected[i]);
            result.wrong++;
            result.furthest = Math.max(result.furthest, delta);
          }
        }
      }
      geometries.remove(id);
      local.remove(id);
      geometries.use(box);
      local.use(box);
      geometries.use(other);
      local.use(other);
      geometries.endFrame();
      local.endFrame();
    }
    result.refused = cpu.unsupported + cpu.refused;
    cpu.destroy();
    web.destroy();
    return result;
  })()`),
  gpu,
);
if (exception) {
  throw new Error(exception);
}

const result = value as Result;
console.log(
  `advanced text on ${result.renderer}, ${cases} scenes (${result.masks} masks), ` +
    `${result.wrong} of ${result.channels} channels differ, furthest by ${result.furthest}`,
);
assert.equal(result.refused, 0);
assert.ok(result.ink >= cases, "expected ink from the glyph program");
if (result.wrong) {
  console.log(result.examples.join("\n"));
  if (!gpu) {
    assert.fail("glyphs differed from SwiftShader");
  }
}
