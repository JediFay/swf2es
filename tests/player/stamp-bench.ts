// A small object stamped into one bitmap many times a frame, as a game builds a scene with
// BitmapData.draw: the time of a frame's draws, with its render and once the GPU is done, and
// which drew them. With built checkouts, each scene in turn in all of them.
//
//   node tests/player/stamp-bench.ts [<checkout> ...] [--gpu] [--runs 2] [--frames 40]
//     [--counts 10,100,1000] [--sides 20] [--parts 30] [--modes add] [--clips kept] [--places whole]
//     [--over fill] [--bitmap 800x600] [--touch 0] [--tint] [--read] [--mixed]
//
// --clips: kept draws one object, eight takes turns with eight, fresh makes one for each draw,
// framed one for each frame. --places: whole pixels, one same fraction of one, or sixteen
// fractions in turn. --over says what the bitmap held: it is filled whole, filled but for a row
// (part), cleared by a copy, or left as it is (none), or a plain object covers it first (draw),
// which WebGL may have. --touch N has a script write a pixel before every Nth draw, --read read
// one after the draws; otherwise the bitmap is only shown. --mixed draws one object in the mode
// given and the rest in normal. SWF2ES_CPU_THROTTLE=4 slows the page's CPU down.
// Timings are for comparing, never a test's.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { withPage } from "./chrome.ts";

const args = process.argv.slice(2);
const checkouts: string[] = [];
while (args[0] && !args[0].startsWith("--")) {
  checkouts.push(resolve(args.shift() as string));
}

function list(name: string, fallback: string): string[] {
  const at = args.indexOf(`--${name}`);
  return (at < 0 ? fallback : args[at + 1]).split(",");
}

const gpu = args.includes("--gpu");
const runs = Number(list("runs", "2")[0]);
const frames = Number(list("frames", "40")[0]);
const touch = Number(list("touch", "0")[0]);
const [bitmapWidth, bitmapHeight] = list("bitmap", "800x600")[0].split("x").map(Number);
const scenes: Record<string, unknown>[] = [];
for (const mode of list("modes", "add")) {
  for (const clip of list("clips", "kept")) {
    for (const over of list("over", "fill")) {
      for (const place of list("places", "whole")) {
        for (const parts of list("parts", "30").map(Number)) {
          for (const side of list("sides", "20").map(Number)) {
            for (const count of list("counts", "10,100,1000").map(Number)) {
              scenes.push({ mode, clip, over, place, parts, side, count });
            }
          }
        }
      }
    }
  }
}

interface Timed {
  script: number;
  frame: number;
  done: number;
  longest: number;
  left: string;
  counts: { cpu: number; gpu: number; reused: number } | null;
}

const page = `(async () => {
  const { RenderView } = await import("@swf2es/player/scene");
  const { BitmapObject } = await import("/player/display/bitmapobject.js");
  const { BitmapStore } = await import("/player/bitmap/bitmap.js");
  const { drawDisplayObject } = await import("/player/bitmap/draw.js");
  const { Container } = await import("/player/display/container.js");
  const { ShapeObject } = await import("/player/display/shapeobject.js");
  const W = ${bitmapWidth};
  const H = ${bitmapHeight};
  const touch = ${touch};
  const all = { x: 0, y: 0, width: W, height: H };
  // A star of forty points, translucent, so that its order and its blending show.
  const star = (side, i, alpha) => {
    const r = side / 2;
    const contour = [];
    for (let k = 0; k <= 40; k++) {
      const by = (r - (i % 7) * r / 24) * (k % 2 ? 0.8 : 1);
      const angle = (k * 2 * Math.PI) / 40;
      contour.push(k ? 2 : 1, r + Math.cos(angle) * by, r + Math.sin(angle) * by);
    }
    const color = ((alpha << 24) | ((i * 0x3a71c5) & 0xffffff)) >>> 0;
    const bounds = { xMin: 0, yMin: 0, xMax: side * 20, yMax: side * 20 };
    return new ShapeObject({
      type: "shape",
      id: i,
      shape: { bounds, edgeBounds: null },
      layers: [{ fills: [{ fill: { type: "solid", color }, contours: [contour], winding: "evenOdd" }], strokes: [] }],
    });
  };
  const art = (side, parts) => {
    const root = new Container();
    for (let i = 0; i < parts; i++) {
      root.addChildAt(star(side, i + 1, 0x60), i);
    }
    return root;
  };
  const cover = star(100, 9, 0xff);
  const from = new BitmapStore(W, H, true, 0);
  from.setPixel32(1, 1, 0x01020304);
  const tint = { rMul: 1, gMul: 0.8, bMul: 1, aMul: 0.7, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };
  const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];

  window.stampScene = async ({ mode, clip, over, place, parts, side, count, frames, tinted, read, mixed }) => {
    const view = new RenderView({ width: W, height: H, checked: false, drawer: "auto", samples: 4 });
    await view.drawerReady;
    const { gl } = view;
    const layer = new BitmapStore(W, H, true, 0);
    const root = new Container();
    root.addChildAt(new BitmapObject(layer), 0);
    const kept = Array.from({ length: clip === "eight" ? 8 : 1 }, () => art(side, parts));
    const pixel = new Uint8Array(4);
    const times = { script: [], frame: [], done: [] };
    let left = "";
    let counts = null;
    for (let f = 0; f < frames; f++) {
      await new Promise((r) => requestAnimationFrame(r));
      const fresh = clip === "fresh" ? count : clip === "framed" ? 1 : 0;
      const clips = fresh ? Array.from({ length: fresh }, () => art(side, parts)) : kept;
      if (f === frames >> 1) {
        counts = { ...view.drawerCounts };
      }
      const start = performance.now();
      switch (over) {
        case "fill":
          layer.fillRect(all, 0);
          break;
        case "part":
          layer.fillRect({ ...all, height: H - 1 }, 0);
          break;
        case "copy":
          layer.copyPixels(from, all, 0, 0, false);
          break;
        case "draw":
          layer.fillRect(all, 0);
          drawDisplayObject(view, layer, cover, { a: W / 100, b: 0, c: 0, d: H / 100, tx: 0, ty: 0 }, null, "normal", null, 4);
          break;
      }
      for (let i = 0; i < count; i++) {
        if (touch && i % touch === 0) {
          layer.setPixel32(i % W, H - 1, 0xff000000 + i);
        }
        const fraction = place === "sixteen" ? (i % 16) / 16 : place === "same" ? 0.3 : 0;
        const m = { a: 1, b: 0, c: 0, d: 1, tx: ((i * 53 + f) % (W - 2 * side)) + fraction, ty: ((i * 31) % (H - 2 * side)) + fraction };
        drawDisplayObject(view, layer, clips[i % clips.length], m, tinted ? tint : null, mixed && i !== count >> 1 ? "normal" : mode, null, 4);
      }
      left += layer.newerOnGpu ? "g" : "c";
      if (read) {
        layer.getPixel32(3, 3);
      }
      const drawn = performance.now();
      view.render(root);
      view.frame?.();
      const rendered = performance.now();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      times.script.push(drawn - start);
      times.frame.push(rendered - start);
      times.done.push(performance.now() - start);
    }
    const end = view.drawerCounts;
    const later = frames - (frames >> 1);
    const a = (k) => Math.round((end[k] - counts[k]) / later);
    const late = (values) => median(values.slice(frames >> 1));
    const longest = Math.max(...times.done.slice(1));
    const result = { script: late(times.script), frame: late(times.frame), done: late(times.done), longest, left: left.slice(0, 8) + ".." + left.slice(-4), counts: { cpu: a("cpu"), gpu: a("gpu"), reused: a("reused") } };
    view.destroy();
    return result;
  };
  const gl = document.createElement("canvas").getContext("webgl2");
  const name = gl.getExtension("WEBGL_debug_renderer_info");
  return gl.getParameter(name ? name.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
})()`;

const modules = [
  "native",
  "format",
  "codegen",
  "runtime",
  "player",
  "render",
  "context3d",
  "player-hosts",
];
const results = new Map<string, Timed[]>();
for (let run = 0; run < runs; run++) {
  const roots = checkouts.length ? checkouts : [""];
  for (const root of run % 2 ? [...roots].reverse() : roots) {
    const mounts = modules.flatMap((name): [string, string][] => {
      const dir = resolve(root, "packages", name, "dist");
      return [
        [`/packages/${name}/dist/`, dir],
        [name === "context3d" ? "/context3d-backend/" : `/${name}/`, dir],
      ];
    });
    await withPage(
      "runSwf",
      async (evaluate) => {
        const { value: renderer, exception } = await evaluate<string>(page);
        assert.equal(exception, null);
        if (run === 0 && root === roots[0]) {
          console.log(renderer);
        }

        for (const scene of scenes) {
          const options = {
            ...scene,
            frames,
            tinted: args.includes("--tint"),
            read: args.includes("--read"),
            mixed: args.includes("--mixed"),
          };
          const { value, exception } = await evaluate<Timed>(
            `stampScene(${JSON.stringify(options)})`,
          );
          assert.equal(exception, null, `${JSON.stringify(scene)}: ${exception}`);
          const key = `${Object.values(scene).join(" ")}|${root}`;
          results.set(key, [...(results.get(key) ?? []), value as Timed]);
        }
      },
      gpu,
      root ? { mounts, timeout: 180_000 } : { timeout: 180_000 },
    );
  }
}

const flags = ["--tint", "--read", "--mixed"].filter((flag) => args.includes(flag)).join(" ");
console.log(
  `medians in ms of ${runs} runs: draws, with the render, with the GPU | longest ${flags}`,
);
for (const [key, timed] of results) {
  const [scene, root] = key.split("|");
  const mean = (of: (t: Timed) => number) =>
    (timed.reduce((sum, t) => sum + of(t), 0) / timed.length).toFixed(1).padStart(6);
  const { left, counts } = timed[timed.length - 1];
  console.log(
    `${scene.padEnd(34)} ${(root.split("/").pop() ?? "").padEnd(18)}${mean((t) => t.script)}` +
      `${mean((t) => t.frame)}${mean((t) => t.done)} |${mean((t) => t.longest)}  ${left} ` +
      `CPU ${counts?.cpu}, GPU ${counts?.gpu}, reused ${counts?.reused}`,
  );
}
