import assert from "node:assert/strict";
import { test } from "node:test";
import { Textures } from "../../../../packages/render/dist/textures.js";
import { GpuTextures } from "../../../../packages/render/dist/webgl/gpu-textures.js";

test("row-band texture updates upload only touched rows and fall back to whole uploads after resize or context loss", () => {
  const calls: { method: string; y: number; height: number; bytes: number; firstByte: number }[] =
    [];
  const gl = {
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    NEAREST: 0x2600,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    createTexture: () => ({}),
    deleteTexture() {},
    texParameteri() {},
    texImage2D(
      _target: number,
      _level: number,
      _internal: number,
      _width: number,
      height: number,
      _border: number,
      _format: number,
      _type: number,
      pixels: Uint8Array | null,
    ) {
      calls.push({
        method: "texImage2D",
        y: 0,
        height,
        bytes: pixels?.byteLength ?? 0,
        firstByte: pixels?.[0] ?? -1,
      });
    },
    texSubImage2D(
      _target: number,
      _level: number,
      _x: number,
      y: number,
      _width: number,
      height: number,
      _format: number,
      _type: number,
      pixels: Uint8Array,
    ) {
      calls.push({
        method: "texSubImage2D",
        y,
        height,
        bytes: pixels.byteLength,
        firstByte: pixels[0] ?? -1,
      });
    },
  } as unknown as ConstructorParameters<typeof GpuTextures>[0];
  const state = {
    bindTexture() {},
    activeTexture() {},
    dropTexture() {},
  } as unknown as ConstructorParameters<typeof GpuTextures>[1];

  const gpu = new GpuTextures(gl, state);
  const textures = new Textures();
  const width = 4;
  const height = 16;
  const page = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    page[y * width * 4] = y + 1;
  }

  const handle = textures.add(width, height, page);
  const flush = () => gpu.uploadTextures(textures, () => {});
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texImage2D",
    y: 0,
    height: 16,
    bytes: 256,
    firstByte: 1,
  });

  // Partial row band [5, 8) uploads only 3 rows starting at row 5.
  textures.setRows(handle.id, page, 5, 8);
  const data = textures.get(handle.id);
  assert.ok(data);
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texSubImage2D",
    y: 5,
    height: 3,
    bytes: 48,
    firstByte: 6,
  });
  assert.equal(data.rowsFrom, undefined);
  assert.equal(data.rowsTo, undefined);

  // Plain set() without a row band uploads the whole texture.
  textures.set(handle.id, width, height, page);
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texSubImage2D",
    y: 0,
    height: 16,
    bytes: 256,
    firstByte: 1,
  });

  // Bands set before an upload widen to take each other in.
  textures.setRows(handle.id, page, 9, 12);
  textures.setRows(handle.id, page, 2, 4);
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texSubImage2D",
    y: 2,
    height: 10,
    bytes: 160,
    firstByte: 3,
  });

  // A whole upload still waiting stays whole when a band is set after it.
  textures.set(handle.id, width, height, page);
  textures.setRows(handle.id, page, 5, 8);
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texSubImage2D",
    y: 0,
    height: 16,
    bytes: 256,
    firstByte: 1,
  });

  // After context loss (setUp), even a band-tagged update uploads the whole texture via texImage2D.
  gpu.setUp();
  textures.setRows(handle.id, page, 2, 4);
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texImage2D",
    y: 0,
    height: 16,
    bytes: 256,
    firstByte: 1,
  });

  // Resizing uploads the whole resized texture via texImage2D.
  const taller = new Uint8Array(width * height * 2 * 4);
  taller.set(page);
  textures.set(handle.id, width, height * 2, taller);
  flush();
  assert.deepEqual(calls.pop(), {
    method: "texImage2D",
    y: 0,
    height: 32,
    bytes: 512,
    firstByte: 1,
  });
});
