// Perspective-correct drawTriangles and 3D planes against the WebGL mesh program. Compare
// every sample too, so differences cannot disappear in the final resolve.
//
//   node tests/player/raster-mesh.ts [--gpu] [cases, 600]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  renderer: string;
  refused: number;
  drawn: number;
  channels: number;
  wrong: number;
  beyondOne: number;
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
    const result = { renderer, refused: 0, drawn: 0, channels: 0, wrong: 0, beyondOne: 0, furthest: 0, examples: [] };
    const scene = new R.SceneList();
    const rows = new R.Rows();
    const commands = new R.Commands();
    const filters = new R.Filters();
    const host = backend => {
      const keeps = new R.Keeps();
      return { backend, gs: new R.Geometries(), ts: new R.Textures(), keeps, keep: keeps.add().id };
    };
    const a = host(web);
    const b = host(cpu);
    const indices = Uint32Array.of(0, 1, 2, 0, 2, 3);
    const w = 28;
    const h = 20;
    let seed = 169;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const int = n => Math.floor(rand() * n);
    // Draw the plane's changing content through a real offscreen pass.
    function content({backend, gs, ts, keeps, keep, tid}, width, height, samples) {
      const positions = Float32Array.of(0, 0, width, 0, width, height, 0, height);
      const id = gs.add({
        positions, indices, colors: new Uint32Array(4).fill(0xffffffff), texels: positions
      }).id;
      scene.reset();
      rows.reset();
      scene.draw(id, rows.add(1, 0, 0, 1, 0, 0, null), R.NORMAL, tid);
      R.plan(scene, 0, commands);
      const target = {
        width: width * samples, height: height * samples, scale: samples,
        x: 0, y: 0, resolution: 1, pixel: samples, filterPixel: 1, planeUnits: samples
      };
      backend.drawPlane(keep, commands, scene, rows, gs, ts, filters, keeps, target, width, height, samples);
      gs.remove(id);
    }

    for (let k = 0; k < ${cases * 2}; k++) {
      const plane = k >= ${cases};
      const n = [1, 2, 4][k % 3];
      const mode = plane ? R.PLANE : R.MESH | (k % 2 ? R.SMOOTH : 0) | (k % 4 < 2 ? R.REPEAT : 0);
      // Vary the size across the pool's rounding steps. Sometimes leave
      // placeQuad's clear border, sometimes draw all the way to the edge.
      const tw = plane ? 1 + int(80) : k % 5 === 1 ? 257 : 1 + int(22);
      const th = plane ? 1 + int(48) : k % 19 === 2 ? 1 : 2 + int(26);
      const pixels = new Uint8Array(4 * tw * th);
      for (let i = 0; i < pixels.length; i += 4) {
        const x = (i / 4) % tw;
        if (plane && k % 2 && (i < 4 * tw || i >= pixels.length - 4 * tw || x === 0 || x === tw - 1)) {
          continue;
        }

        const alpha = [0, 255, int(256), int(256)][int(4)];
        pixels.set([int(alpha + 1), int(alpha + 1), int(alpha + 1), alpha], i);
      }

      const positions = Float32Array.of(-2, 0, w + 2, 0, w + 2, h, -2, h);
      const texels = Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1);
      const depths = new Float32Array(4).fill(1);
      if (k % 7) {
        for (let i = 0; i < 4; i++) {
          positions[2 * i] += rand() * 8 - 4;
          positions[2 * i + 1] += rand() * 8 - 4;
          depths[i] = plane || k % 11 ? 0.1 + rand() * 3 : rand() - 0.5;
        }
      }
      if (plane) {
        texels.set([0, 0, tw, 0, tw, th, 0, th]);
      } else if (k % 5) {
        for (let i = 0; i < 8; i++) {
          texels[i] = 4 * rand() - 1.5;
        }
      }
      if (!plane && k % 29 === 3) {
        depths.fill(0);
      } else if (!plane && k % 23 === 7) {
        // Even a single bad vertex affects the whole interpolated plane.
        texels[k % 8] = [NaN, Infinity, -Infinity, -1e37][k % 4];
      }

      const data = { positions, indices, depths, texels, colors: new Uint32Array(0) };
      for (const host of [a, b]) {
        host.id = host.gs.add(data).id;
        host.tid = host.ts.add(tw, th, pixels).id;
        if (plane) {
          content(host, tw, th, [4, 1, 2][k % 3]);
        }
      }
      if (a.id !== b.id || a.tid !== b.tid) {
        throw new Error("registry ids differ");
      }

      rows.reset();
      scene.reset();
      const texture = plane ? a.keep : a.tid;
      const ct = k % 5 === 2 ? {
        rMul: 1.2, gMul: 0.78, bMul: 1, aMul: 0.75,
        rAdd: 0.1, gAdd: -0.1, bAdd: 0, aAdd: 0.05
      } : null;
      const mask = k % 5 === 4;
      if (mask) {
        scene.marker(R.MASK_BEGIN);
        scene.draw(a.id, rows.add(0.7, 0, 0, 1, 0, 0, null), R.NORMAL, texture, mode);
        scene.marker(R.MASK_USE, 1, 1);
      }
      scene.draw(a.id, rows.add(1, 0, 0, 1, 0, 0, ct), R.NORMAL, texture, mode);
      if (k % 3 === 1) {
        scene.draw(a.id, rows.add(-1, 0.2, -0.1, 0.65, 24, 2, ct), R.NORMAL, texture, mode);
      }
      if (mask) {
        scene.marker(R.MASK_POP, 1, 1);
      }

      R.plan(scene, 0, commands);
      const target = { width: w * n, height: h * n, scale: n, x: 0, y: 0, resolution: 1, pixel: n, filterPixel: n };
      if (k % 5 === 3) {
        target.x = rand() * n;
        target.y = rand() * n;
        target.scale *= 0.8;
      }

      for (const resolve of n > 1 ? [1, n] : [1]) {
        const draw = ({backend, gs, ts, keeps}) => backend.snapshot(
          commands, scene, rows, gs, ts, filters, keeps, target, w * n / resolve, h * n / resolve, resolve
        );
        const expected = draw(a);
        const actual = draw(b);
        result.channels += expected.length;
        let first = true;
        for (let i = 0; i < expected.length; i++) {
          if (expected[i] && (i & 3) === 3) {
            result.drawn++;
          }

          const delta = Math.abs(actual[i] - expected[i]);
          if (delta) {
            if (first && result.examples.length < 12) {
              result.examples.push(
                "case " + k + " at " + n + "x, mode " + mode + ", resolve " + resolve + ", byte " + i +
                ": " + actual[i] + " for " + expected[i]);
            }

            first = false;
            result.wrong++;
            result.beyondOne += Number(delta > 1);
            result.furthest = Math.max(result.furthest, delta);
          }
        }
      }
      for (const host of [a, b]) {
        host.gs.remove(host.id);
        host.ts.remove(host.tid);
        host.gs.endFrame();
      }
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
  `mesh program on ${result.renderer}, ${cases} meshes and ${cases} planes, ${result.drawn} samples drawn, ` +
    `${result.wrong} of ${result.channels} channels differ, ${result.beyondOne} by more than one, furthest by ${result.furthest}`,
);
assert.equal(result.refused, 0);
assert.ok(result.drawn >= cases * 100, "expected textured triangles");
if (result.wrong) {
  console.log(result.examples.join("\n"));
  if (!gpu) {
    assert.fail("meshes differed from SwiftShader");
  }
}
