// Reusing a larger multisampled framebuffer must resolve only the requested rectangle,
// clear old pixels, never take one larger than the texture it resolves into, and release it
// when idle or destroyed; a filter's exact layer may use a larger texture as one of its own size.
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<{ checks: number; created: number; asked: number; error: number }>(`(async () => {
    const { GlState } = await import("@swf2es/context3d/device");
    const { TargetPool } = await import("/render/webgl/targets.js");
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { antialias: false });
    if (!gl || gl.getParameter(gl.MAX_SAMPLES) < 4) { throw new Error("Four samples required"); }
    const state = new GlState(gl);
    const pool = new TargetPool(gl, state);
    let checks = 0, created = 0, asked = 0;
    const check = (ok, why) => { if (!ok) { throw new Error(why); } checks++; };
    // Two multisampled renderbuffers, colour and depth-stencil, a buffer made.
    const store = gl.renderbufferStorageMultisample.bind(gl);
    gl.renderbufferStorageMultisample = (...args) => { created += 0.5; return store(...args); };
    const status = gl.checkFramebufferStatus.bind(gl);
    gl.checkFramebufferStatus = (...args) => { asked++; return status(...args); };
    const paint = (msaa, color) => {
      state.bindFramebuffer(msaa.framebuffer);
      state.scissor(null);
      gl.clearColor(...color);
      gl.clearStencil(0);
      gl.stencilMask(255);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    };
    const resolve = (layer, msaa) => pool.resolve({layer, msaa}, layer.width, layer.height);
    const big = pool.takeLayer(96, 64, true);
    // Used as 80 by 48 on a texture of big's size, which a buffer of big's size may resolve into.
    pool.giveLayer(pool.takeLayer(96, 64, true));
    const small = pool.takeLayer(80, 48, true);
    check(small !== big && small.width === 80 && small.textureWidth === 96 &&
      small.textureHeight === 64, "an exact layer takes a larger free texture");
    const tiny = pool.takeLayer(16, 16, true);
    const original = pool.layerMsaa(big, 4);
    check(!!original, "initial target");
    paint(original, [1, 0, 1, 1]);
    resolve(big, original);
    try {
      for (let frame = 0; frame < 120; frame++) {
        const layer = frame % 2 ? big : small;
        const msaa = pool.layerMsaa(layer, 4);
        check(msaa === original, "size changes must reuse the same buffer");
        paint(msaa, [0, 0, 1, 1]);
        state.scissor([0, 0, layer.width / 2, layer.height]);
        gl.clearColor(0, 1, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        state.scissor(null);
        resolve(layer, msaa);
        state.bindFramebuffer(layer.framebuffer);
        const pixels = new Uint8Array(layer.width * layer.height * 4);
        gl.readPixels(0, 0, layer.width, layer.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        for (let y = 0; y < layer.height; y++) {
          for (let x = 0; x < layer.width; x++) {
            const at = (y * layer.width + x) * 4;
            const left = x < layer.width / 2;
            check(pixels[at] === 0 && pixels[at + 1] === (left ? 255 : 0) &&
              pixels[at + 2] === (left ? 0 : 255) && pixels[at + 3] === 255,
              "resolve changed pixels or retained old content");
          }
        }
        pool.endFrame();
      }
      check(created === 1, "warm reuse must not allocate or query the driver again");
      const active = pool.layerMsaa(big, 4);
      const other = pool.layerMsaa(small, 4);
      check(active !== other, "active targets cannot be shared");
      resolve(big, active);
      resolve(small, other);
      const bounded = pool.layerMsaa(tiny, 4);
      check(bounded !== original && bounded !== other, "small layers must not take huge buffers");
      resolve(tiny, bounded);
      // A free buffer large enough for it but larger than its texture is not taken.
      const snug = pool.makeLayer(88, 56);
      const snugMsaa = pool.layerMsaa(snug, 4);
      check(snugMsaa !== original && snugMsaa.width <= 88 && snugMsaa.height <= 56,
        "multisampled buffers must be no larger than the texture they resolve into");
      resolve(snug, snugMsaa);
      pool.giveLayer(snug);
      pool.giveLayer(big);
      pool.giveLayer(small);
      pool.giveLayer(tiny);
      for (let i = 0; i < 62; i++) { pool.endFrame(); }
      check(!gl.isFramebuffer(original.framebuffer), "idle framebuffer must be deleted");
      check(!gl.isRenderbuffer(original.color), "idle color buffer must be deleted");
      check(!gl.isRenderbuffer(original.depthStencil), "idle stencil buffer must be deleted");
      const wide = pool.takeLayer(128, 64, true);
      pool.giveLayer(wide);
      const fitted = pool.takeLayer(64, 64);
      check(fitted === wide, "ordinary layers may reuse up to twice their rounded area");
      pool.giveLayer(fitted);
      const undersized = pool.takeLayer(16, 16);
      check(undersized !== wide, "tiny layers must not inherit oversized textures and MSAA");
      pool.giveLayer(undersized);
      const exact = pool.takeLayer(64, 64, true);
      check(exact === wide && exact.width === 64 && exact.textureWidth === 128,
        "exact requests use a fitting texture as one of their own size");
      pool.giveLayer(exact);
      const whole = pool.takeLayer(128, 64);
      check(whole === wide && whole.width === 128, "a texture used smaller is taken again whole");
      pool.giveLayer(wide);
      const layer = pool.takeLayer(96, 64, true);
      const last = pool.layerMsaa(layer, 4);
      resolve(layer, last);
      pool.giveLayer(layer);
      pool.destroy();
      check(!gl.isFramebuffer(last.framebuffer), "destroy must release recycled targets");
      return {checks, created, asked, error: gl.getError()};
    } finally {
      pool.destroy();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  })()`),
  process.argv.includes("--gpu"),
);
assert.equal(exception, null);
assert.ok(value);
assert.equal(value.error, 0);
assert.equal(value.created, 5);
// The driver asked about the first alone: the others, no larger, have its formats and samples.
assert.equal(value.asked, 1);
console.log(`render-targets: ${value.checks} pixel/reuse checks, bounded allocation and cleanup`);
