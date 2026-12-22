import assert from "node:assert/strict";
import { test } from "node:test";
import { GlState } from "../../../../packages/context3d/dist/device/index.js";
import { LINE_TEXELS, Textures } from "../../../../packages/render/dist/textures.js";
import { GpuTextures } from "../../../../packages/render/dist/webgl/gpu-textures.js";

/** A context that counts its textures and framebuffers, and knows which framebuffer is bound. */
function fakeGl() {
  const textures = new Set<object>();
  const framebuffers = new Set<object>();
  const fake = {
    bound: null as object | null,
    fails: false,
    createTexture() {
      const texture = {};
      textures.add(texture);
      return texture;
    },
    deleteTexture: (texture: object) => textures.delete(texture),
    createFramebuffer() {
      const framebuffer = {};
      framebuffers.add(framebuffer);
      return framebuffer;
    },
    deleteFramebuffer(framebuffer: object) {
      framebuffers.delete(framebuffer);
      if (fake.bound === framebuffer) {
        fake.bound = null;
      }
    },
    bindFramebuffer(_target: number, framebuffer: object | null) {
      assert.ok(!framebuffer || framebuffers.has(framebuffer), "a deleted framebuffer bound");
      fake.bound = framebuffer;
    },
    texImage2D() {
      if (fake.fails) {
        throw new Error("closed picture");
      }
    },
    framebufferTexture2D() {},
    activeTexture() {},
    bindTexture() {},
    texParameteri() {},
    texSubImage2D() {},
    pixelStorei() {},
    deleteSampler() {},
  };
  return { fake, textures, framebuffers };
}

function made() {
  const { fake, textures, framebuffers } = fakeGl();
  const gl = fake as unknown as ConstructorParameters<typeof GpuTextures>[0];
  const state = new GlState(gl);
  const gpu = new GpuTextures(gl, state);
  gpu.setUp();
  const registry = new Textures();
  return {
    fake,
    state,
    gpu,
    registry,
    textures,
    framebuffers,
    upload: () => gpu.uploadTextures(registry, () => {}),
  };
}

test("a texture's framebuffer goes with it, whatever takes its id", () => {
  const { gpu, registry, textures, framebuffers, upload } = made();
  const own = textures.size;
  for (let round = 0; round < 50; round++) {
    const side = 1 + (round % 7);
    const handles = Array.from({ length: 1 + (round % 5) }, () =>
      registry.add(side, side, new Uint8Array(side * side * 4)),
    );
    upload();
    // Every other round's are never drawn into, and take the ids of the round's before.
    if (round % 2 === 0) {
      for (const { id } of handles) {
        const framebuffer = gpu.framebuffer(id);
        assert.ok(framebuffer);
        assert.equal(gpu.framebuffer(id), framebuffer, "made again");
      }
    }

    assert.equal(framebuffers.size, round % 2 === 0 ? handles.length : 0);
    for (const { id } of handles) {
      registry.remove(id);
    }
  }

  upload();
  assert.equal(framebuffers.size, 0);
  assert.equal(textures.size, own);
  assert.equal(gpu.framebuffer(0), null, "a framebuffer onto no texture");
});

test("a texture given pixels of another size keeps its framebuffer", () => {
  const { gpu, registry, framebuffers, upload } = made();
  const { id } = registry.add(2, 2, new Uint8Array(16));
  upload();
  const framebuffer = gpu.framebuffer(id);
  registry.set(id, 4, 4, new Uint8Array(64));
  upload();
  assert.equal(gpu.framebuffer(id), framebuffer);
  assert.equal(framebuffers.size, 1);
});

test("a texture removed while it is drawn into leaves nothing thought bound", () => {
  const { fake, state, gpu, registry, upload } = made();
  const { id } = registry.add(2, 2, new Uint8Array(16));
  upload();
  const framebuffer = gpu.framebuffer(id);
  assert.equal(state.boundFramebuffer, framebuffer);
  registry.remove(id);
  upload();
  assert.equal(fake.bound, null);
  assert.equal(state.boundFramebuffer, undefined);
  // As the programs' warming binds again what was bound.
  state.bindFramebuffer(state.boundFramebuffer ?? null);
  assert.equal(fake.bound, null);
});

test("lines let go of keep the texture they share, and their framebuffers go", () => {
  const { gpu, registry, textures, framebuffers, upload } = made();
  const line = () => registry.addLine(new Uint8Array(LINE_TEXELS * 4)) as { id: number };
  const first = line();
  const second = line();
  upload();
  const count = textures.size;
  assert.ok(gpu.framebuffer(first.id));
  registry.remove(first.id);
  upload();
  assert.equal(framebuffers.size, 0);
  assert.equal(textures.size, count);
  assert.ok(gpu.hasTexture(second.id));
});

test("a texture given up on as its picture closed takes its framebuffer with it", () => {
  const { fake, gpu, registry, textures, framebuffers, upload } = made();
  const own = textures.size;
  // Floats leave the texture to be made again by whatever follows them.
  const { id } = registry.add(1, 1, new Float32Array(4));
  upload();
  assert.ok(gpu.framebuffer(id));
  fake.fails = true;
  registry.setSource(id, 1, 1, {});
  upload();
  assert.equal(framebuffers.size, 0);
  assert.equal(textures.size, own);
});

test("framebuffers go with a lost context, and with the backend", () => {
  const { gpu, registry, textures, framebuffers, upload } = made();
  const { id } = registry.add(2, 2, new Uint8Array(16));
  upload();
  const before = gpu.framebuffer(id);
  // Its objects went with it: none is deleted, nor given out again.
  textures.clear();
  framebuffers.clear();
  registry.lost();
  gpu.setUp();
  assert.equal(gpu.framebuffer(id), null);
  const again = registry.add(2, 2, new Uint8Array(16));
  assert.equal(again.id, id);
  upload();
  assert.notEqual(gpu.framebuffer(id), before);
  assert.equal(framebuffers.size, 1);

  gpu.destroy();
  assert.equal(framebuffers.size, 0);
  assert.equal(textures.size, 0);
});
