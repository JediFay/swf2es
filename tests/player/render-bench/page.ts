import { GlState } from "../../../packages/context3d/dist/device/index.js";
import { BitmapStore } from "../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../packages/player/dist/bitmap/draw.js";
import { Container } from "../../../packages/player/dist/display/container.js";
import { CONTENT, TRANSFORM } from "../../../packages/player/dist/display/displayobject.js";
import { Drawing } from "../../../packages/player/dist/display/drawing.js";
import { filterDefaults } from "../../../packages/player/dist/display/filters.js";
import { ShapeObject } from "../../../packages/player/dist/display/shapeobject.js";
import { RenderView } from "../../../packages/player/dist/scene/view.js";
import { TargetPool } from "../../../packages/render/dist/webgl/targets.js";
import type { Options, Result } from "./results.ts";

function result(gl: WebGL2RenderingContext, name: string, samples: number): Result {
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    name,
    renderer: String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    samples,
    cpu: [],
    walk: [],
    completed: [],
    pixels: [],
    allocations: 0,
    checks: 0,
  };
}

function check(gl: WebGL2RenderingContext): void {
  const error = gl.getError();
  if (error !== gl.NO_ERROR || gl.isContextLost()) {
    throw new Error(`WebGL failed: ${error}, lost=${gl.isContextLost()}`);
  }
}

function hash(gl: WebGL2RenderingContext, width: number, height: number): number {
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let h = 2166136261;
  for (let i = 0; i < pixels.length; i++) {
    h = Math.imul(h ^ pixels[i], 16777619);
  }

  return h >>> 0;
}

/** Shared geometry, many display objects: isolate traversal from tessellation. */
export function scene(name: string, options: Options): Result {
  const view = new RenderView({
    width: 512,
    height: 384,
    samples: options.samples,
    preserveDrawingBuffer: true,
  });
  const gl = view.gl;
  const out = result(gl, name, options.samples);
  const root = new Container();
  const branches: Container[] = [];
  const drawing = new Drawing();
  drawing.beginFill({ type: "solid", color: 0xff30a0e0 });
  drawing.drawRect(0, 0, 3, 3);
  drawing.endFill();
  for (let i = 0; i < options.branches; i++) {
    const branch = new Container();
    branch.matrix.tx = (i % 8) * 60;
    branch.matrix.ty = (Math.floor(i / 8) % 6) * 60;
    branch.visible = name !== "hidden" || i % 4 === 0;
    if (name === "filtered" || name === "rebuilding") {
      branch.filters = [{ ...filterDefaults("blur"), blurX: 4, blurY: 4, quality: 1 }];
    }

    for (let j = 0; j < 64; j++) {
      const shape = new ShapeObject(null);
      shape.drawing = drawing;
      shape.matrix.tx = (j % 8) * 6;
      shape.matrix.ty = Math.floor(j / 8) * 6;
      branch.addChildAt(shape, j);
    }

    root.addChildAt(branch, i);
    branches.push(branch);
  }

  // One probe per frame, outside the recursive walk: do not time every object.
  const internals = view as unknown as { walkFrom(o: Container): void };
  const walk = internals.walkFrom.bind(view);
  let walkMs = 0;
  internals.walkFrom = (o) => {
    const start = performance.now();
    walk(o);
    walkMs = performance.now() - start;
  };
  try {
    for (let f = -30; f < options.frames; f++) {
      if (name !== "visible") {
        // "tenth" moves one branch in ten, the rest still, as a crowded scene stands mostly still.
        const step = name === "tenth" ? 10 : 1;
        for (let i = (f + 30) % step; i < branches.length; i += step) {
          branches[i].matrix.tx = (i % 8) * 60 + ((f + 30) % 8);
          branches[i].invalidate(name === "rebuilding" ? CONTENT : TRANSFORM);
        }
      }

      const start = performance.now();
      view.render(root);
      const cpu = performance.now() - start;
      gl.finish();
      const completed = performance.now() - start;
      if (f >= 0) {
        out.cpu.push(cpu);
        out.walk.push(walkMs);
        out.completed.push(completed);
      }

      if (f === 0 || f === options.frames - 1) {
        out.pixels.push(hash(gl, 512, 384));
      }
    }

    check(gl);
    return out;
  } finally {
    view.destroy();
  }
}

// Integer-aligned vector fills keep the pixels identical on both backends
// even when the automatic drawer switches during a run.
function icon(index: number, background = 0): Container {
  const clip = new Container();
  const art = new Container();
  clip.addChildAt(art, 0);
  for (let i = 0; i < (background || 16); i++) {
    const drawing = new Drawing();
    const alpha = background ? 0x88000000 : 0xff000000;
    const color = alpha + ((0x87a9f3 + index * 0x735311 + i * 0x357619) & 0xffffff);
    drawing.beginFill({
      type: "gradient",
      radial: true,
      focal: 0,
      spread: 0,
      linearRgb: false,
      matrix: { a: 0.035, b: 0, c: 0, d: 0.035, tx: 23, ty: 23 },
      stops: [
        { ratio: 0, color: alpha + 0xffffff },
        { ratio: 255, color },
      ],
    });
    const inset = background ? 0 : i;
    drawing.drawRect(inset, inset, 46 - 2 * inset, 46 - 2 * inset);
    drawing.endFill();
    const shape = new ShapeObject({
      type: "shape",
      id: i + 1,
      shape: {
        bounds: {
          xMin: inset * 20,
          yMin: inset * 20,
          xMax: (46 - inset) * 20,
          yMax: (46 - inset) * 20,
        },
        edgeBounds: null,
      },
      layers: drawing.layers,
    });
    art.addChildAt(shape, i);
  }

  return clip;
}

/** Repeated cooldowns during movement. Each cast tints the same four
 * objects into fresh bitmaps. Zero, one or all change between casts. */
export async function snapshots(name: string, options: Options): Promise<Result> {
  const queued = name === "queued";
  const view = new RenderView({
    width: queued ? 960 : 256,
    height: queued ? 540 : 64,
    drawer: "auto",
    checked: false,
  });
  const gl = view.gl;
  const out = result(gl, name, options.samples);
  const m = { a: 1, b: 0, c: 0, d: 1, tx: 1, ty: 1 };
  const tint = {
    rMul: 0.5,
    gMul: 0.5,
    bMul: 0.5,
    aMul: 1,
    rAdd: -50,
    gAdd: -50,
    bAdd: -50,
    aAdd: 0,
  };
  const stage = new Container();
  const icons = Array.from({ length: 4 }, (_, i) => icon(i));
  for (const [i, clip] of icons.entries()) {
    clip.matrix.tx = i * 52;
    stage.addChildAt(clip, i);
  }

  const moving = icon(4, queued ? options.branches : 0);
  if (queued) {
    moving.matrix.a = 22;
    moving.matrix.d = 12;
  }
  stage.addChildAt(moving, 0);
  const pixel = new Uint8Array(4);
  let first = 0;
  try {
    if (!(await view.drawerReady)) {
      throw new Error("automatic drawer unavailable");
    }

    for (let f = 0; f < options.frames; f++) {
      moving.matrix.tx = (queued ? -10 : 204) + (f % 6);
      moving.invalidate(TRANSFORM);
      if (f > 0) {
        for (const [i, clip] of icons.entries()) {
          if (name === "changing" || (name === "rotating" && i === f % 4)) {
            const art = clip.children[0];
            art.matrix.tx = 1 - art.matrix.tx;
            art.invalidate(TRANSFORM);
          }
        }
      }

      // The stage clears the dirty flags before the script draws. A
      // readback here also waits for any outstanding work on that frame.
      view.render(stage);
      const start = performance.now();
      const bitmaps = icons.map((clip) => {
        const store = new BitmapStore(50, 50, true, 0);
        drawDisplayObject(view, store, clip, m, tint, "normal", null, options.samples);
        return store;
      });
      const elapsed = performance.now() - start;
      // Wait outside the batch as well, so moving a wait out of the
      // script is visible separately from a reduction in GPU work.
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (f === 0) {
        first = elapsed;
      } else {
        out.cpu.push(elapsed);
        out.completed.push(performance.now() - start);
      }

      let digest = 2166136261;
      for (const store of bitmaps) {
        for (const pixel of store.readable) {
          digest = Math.imul(digest ^ pixel, 16777619);
        }
      }
      out.pixels.push(digest >>> 0);
      view.frame?.();
    }

    check(gl);
    const counts = view.drawerCounts;
    if (!counts || counts.cpu + counts.gpu + (counts.reused ?? 0) !== options.frames * 4) {
      throw new Error("missing snapshot draws");
    }
    out.snapshots = { first, cpu: counts.cpu, gpu: counts.gpu, reused: counts.reused ?? 0 };
    return out;
  } finally {
    view.destroy();
  }
}

/** Varying filter rectangles under the normal pool budget, without scene traversal. */
export function targets(options: Options): Result {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { antialias: false });
  if (!gl) {
    throw new Error("WebGL2 unavailable");
  }

  const supported = gl.getInternalformatParameter(
    gl.RENDERBUFFER,
    gl.RGBA8,
    gl.SAMPLES,
  ) as Int32Array;
  const depthSamples = gl.getInternalformatParameter(
    gl.RENDERBUFFER,
    gl.DEPTH24_STENCIL8,
    gl.SAMPLES,
  ) as Int32Array;
  const samples = Array.from(supported).find(
    (n) => n <= options.samples && n > 1 && depthSamples.includes(n),
  );
  if (!samples) {
    throw new Error("No supported multisample count");
  }

  const out = result(gl, "targets", samples);
  const state = new GlState(gl);
  const pool = new TargetPool(gl, state);
  const allocate = pool.multisampled.bind(pool);
  pool.multisampled = (w, h, s) => {
    out.allocations++;
    return allocate(w, h, s);
  };
  const status = gl.checkFramebufferStatus.bind(gl);
  gl.checkFramebufferStatus = (target) => {
    out.checks++;
    return status(target);
  };
  try {
    for (let f = 0; f < options.frames; f++) {
      const start = performance.now();
      for (let i = 0; i < 18; i++) {
        const width = 128 * (1 + ((f + i * 3) % 8));
        const height = 128 * (2 + ((f * 3 + i) % 5));
        const layer = pool.takeLayer(width, height, true);
        const msaa = pool.layerMsaa(layer, samples);
        if (!msaa) {
          throw new Error("MSAA allocation failed");
        }

        state.bindFramebuffer(msaa.framebuffer);
        gl.clearColor(0.25, 0.5, 0.75, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        pool.resolve({ layer, msaa, x: 0, y: 0, width, height }, width, height);
        if (i === 17 && (f === 0 || f === options.frames - 1)) {
          state.bindFramebuffer(layer.framebuffer);
          out.pixels.push(hash(gl, width, height));
        }

        pool.giveLayer(layer);
      }

      pool.endFrame();
      const cpu = performance.now() - start;
      gl.finish();
      if (f > 0 && f < options.frames - 1) {
        out.cpu.push(cpu);
        out.completed.push(performance.now() - start);
      }
    }

    check(gl);
    return out;
  } finally {
    pool.destroy();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
