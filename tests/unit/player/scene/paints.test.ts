// A store's texture (scene/paints.ts) and the bytes textures are uploaded
// from (render's Textures): a store's pixels as the RGBA bytes a texture
// holds; a store that changes uploaded again from the same bytes rather
// than from new ones every frame; and those bytes lent again after an idle
// texture or a lost context let them go, and let go of once they stop
// changing. A store still of the one colour it was made is cleared to it
// on the GPU instead, with no pixels made or uploaded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { BitmapStore, rgbaInto, rgbaOf } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { Paints, paintSampler } from "../../../../packages/player/dist/scene/paints.js";
import {
  CLAMP,
  IDLE_FRAMES,
  KEEP_FRAMES,
  MIRROR,
  REPEAT,
  Textures,
} from "../../../../packages/render/dist/index.js";

setFlagsFromString("--expose-gc");
const gc: () => void = runInNewContext("gc");

/** rgbaOf a byte at a time, as the texture reads it. */
function bytewise(pixels: Uint32Array, opaque = false): number[] {
  return [...pixels].flatMap((p) => [
    (p >>> 16) & 0xff,
    (p >>> 8) & 0xff,
    p & 0xff,
    opaque ? 255 : p >>> 24,
  ]);
}

/** What the backend does as it renders: each pending texture's pixels uploaded and let go of. */
function upload(textures: Textures): Map<number, Uint8Array | Float32Array> {
  const uploaded = new Map<number, Uint8Array | Float32Array>();
  for (const id of textures.pending) {
    const data = textures.get(id);
    if (data?.pixels) {
      uploaded.set(id, data.pixels);
      data.pixels = null;
    }
  }

  textures.pending.length = 0;
  return uploaded;
}

/** A frame drawn: the texture used, uploaded, and the frame ended. */
function frame(textures: Textures, id = -1): Map<number, Uint8Array | Float32Array> {
  if (id >= 0) {
    textures.use(id);
  }

  const uploaded = upload(textures);
  textures.endFrame();
  return uploaded;
}

test("a pixel's bytes are red, green, blue and alpha, written whole or a byte at a time", () => {
  const pixels = new Uint32Array([0x80402010, 0xff000000, 0x00000000, 0xffffffff, 0x7f7f0080]);
  assert.deepEqual([...rgbaOf(pixels)], bytewise(pixels));

  // Bytes that start off a word take them a byte at a time.
  const shifted = new Uint8Array(pixels.length * 4 + 1).subarray(1);
  rgbaInto(pixels, shifted);
  assert.deepEqual([...shifted], bytewise(pixels));

  // Opaque, every alpha 255, either way.
  const opaque = new Uint8Array(pixels.length * 4);
  rgbaInto(pixels, opaque, true);
  assert.deepEqual([...opaque], bytewise(pixels, true));
  rgbaInto(pixels, shifted, true);
  assert.deepEqual([...shifted], bytewise(pixels, true));

  // Too few bytes are refused alike, aligned or not, and none written.
  const short = new Uint8Array(pixels.length * 4 - 4);
  assert.throws(() => rgbaInto(pixels, short), RangeError);
  assert.throws(() => rgbaInto(pixels, shifted.subarray(0, 8)), RangeError);
  assert.deepEqual([...short], new Array(short.length).fill(0));
});

test("a store that changes is uploaded again from the same bytes", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  const store = new BitmapStore(3, 2, true, 0x80402010);
  store.setPixel32(1, 0, 0x40ff8000);
  const handle = paints.storeTexture(store);
  const first = frame(textures, handle.id).get(handle.id);
  assert.ok(first);
  assert.deepEqual([...(first ?? [])], bytewise(store.pixels));

  store.fillRect({ x: 0, y: 0, width: 1, height: 1 }, 0xff112233);
  assert.equal(paints.storeTexture(store), handle);
  const again = frame(textures, handle.id).get(handle.id);
  assert.equal(again, first, "the bytes the first upload let go of");
  assert.deepEqual([...(again ?? [])], bytewise(store.pixels));

  store.setPixel32(2, 1, 0xff445566);
  paints.storeTexture(store);
  const third = frame(textures, handle.id).get(handle.id);
  assert.equal(third, first, "the same bytes");
  assert.deepEqual([...(third ?? [])], bytewise(store.pixels));

  // Unchanged, nothing is uploaded.
  paints.storeTexture(store);
  assert.equal(textures.pending.length, 0);
});

test("an opaque store holding alpha is uploaded opaque, from its own pixels", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  const store = new BitmapStore(2, 2, false, 0xff336699);
  store.pixels[1] = 0x40102030;
  store.holdsAlpha = true;
  store.changed();
  const handle = paints.storeTexture(store);
  const bytes = frame(textures, handle.id).get(handle.id) as Uint8Array;
  assert.deepEqual([...bytes], bytewise(store.drawable));
  assert.equal(bytes[7], 255);
});

test("a texture added again after a lost context or going idle takes the bytes it let go of", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  const store = new BitmapStore(4, 4, true, 0x80402010);
  store.setPixel32(3, 3, 0xff102030);
  let handle = paints.storeTexture(store);
  const bytes = frame(textures, handle.id).get(handle.id);
  assert.ok(bytes);

  // A lost context takes every texture; the store's is added again, from the same bytes.
  textures.lost();
  handle = paints.storeTexture(store);
  assert.equal(frame(textures, handle.id).get(handle.id), bytes);

  // Undrawn for its idle frames, the texture goes, and its bytes come back to the next.
  const idle = paints.storeTexture(store, 2);
  assert.equal(idle, handle);
  for (let i = 0; i < 4; i++) {
    frame(textures);
  }

  assert.equal(textures.alive(handle), false, "let go of after the 2 idle frames asked for");
  handle = paints.storeTexture(store);
  assert.equal(frame(textures, handle.id).get(handle.id), bytes);
});

test("a full GPU fill supplies the next CPU pixels and lets the texture go idle", () => {
  const full = { x: -1, y: -2, width: 5, height: 6 };
  const shared = Uint32Array.of(1, 2, 3, 4);
  for (const transparent of [true, false]) {
    const textures = new Textures();
    const paints = new Paints(textures, {
      fill: () => true,
      copy: () => true,
      readAll: () => null,
      read: () => assert.fail("read back a full fill"),
    });
    const store = BitmapStore.of({ width: 2, height: 2, transparent, pixels: shared });
    const handle = paints.storeTexture(store);
    paints.drawn(store);
    store.fillRect(full, 0x80402010);
    assert.equal(store.newerOnGpu, true);

    const pixel = transparent ? 0x80201008 : 0xff402010;
    assert.deepEqual(store.readable, new Uint32Array(4).fill(pixel));
    assert.deepEqual(shared, Uint32Array.of(1, 2, 3, 4));
    const own = store.pixels;

    paints.drawn(store);
    store.fillRect(full, 0);
    assert.equal(store.pixels, own);
    assert.deepEqual(own, new Uint32Array(4).fill(transparent ? 0 : 0xff000000));

    for (let i = 0; i <= IDLE_FRAMES + 2; i++) {
      frame(textures);
    }

    assert.equal(textures.alive(handle), false);
  }
});

test("reading a full fill after context loss leaves a reused texture id pinned", () => {
  const textures = new Textures();
  const paints = new Paints(textures, {
    fill: () => true,
    copy: () => true,
    readAll: () => null,
    read: () => assert.fail("read back a full fill"),
  });
  const a = new BitmapStore(2, 1, true, 0);
  const old = paints.storeTexture(a);
  paints.drawn(a);
  a.fillRect({ x: 0, y: 0, width: 2, height: 1 }, 0xff123456);
  textures.lost();

  const b = new BitmapStore(2, 1, true, 0);
  const current = paints.storeTexture(b);
  assert.equal(current.id, old.id);
  paints.drawn(b);
  assert.equal(a.getPixel32(1, 0), 0xff123456);
  for (let i = 0; i <= IDLE_FRAMES + 2; i++) {
    frame(textures);
  }

  assert.equal(textures.alive(current), true);

  const first = paints.storeTexture(a);
  paints.drawn(a);
  a.fillRect({ x: 0, y: 0, width: 2, height: 1 }, 0xffabcdef);
  textures.lost();
  const restored = paints.storeTexture(a);
  assert.equal(textures.alive(first), false);
  assert.deepEqual(
    frame(textures, restored.id).get(restored.id),
    Uint8Array.of(0xab, 0xcd, 0xef, 255, 0xab, 0xcd, 0xef, 255),
  );
});

test("a draw, partial fill or copy after a full GPU fill still reads the texture", () => {
  const textures = new Textures();
  let reads = 0;
  const paints = new Paints(textures, {
    fill: () => true,
    copy: () => true,
    readAll: () => null,
    read: () => {
      reads++;
      return Uint8Array.of(0x10, 0x20, 0x30, 0xff, 0, 0, 0, 0);
    },
  });
  const full = { x: 0, y: 0, width: 2, height: 1 };
  const part = { ...full, width: 1 };
  const store = new BitmapStore(2, 1, true, 0);
  const source = new BitmapStore(1, 1, false, 0);
  paints.storeTexture(store);

  for (const change of [
    () => paints.drawn(store),
    () => store.fillRect(part, 0xff102030),
    () => store.copyPixels(source, part, 1, 0, false),
  ]) {
    paints.drawn(store);
    store.fillRect(full, 0x80ff0000);
    change();

    const before = reads;
    assert.deepEqual(store.pixels, Uint32Array.of(0xff102030, 0));
    assert.equal(reads, before + 1);
  }
});

test("a store of one colour as made is cleared to it, with no bytes, till it is written", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  for (const [transparent, fill, pixel] of [
    [true, 0x80402010, 0x80201008],
    [true, 0, 0],
    [false, 0x00336699, 0xff336699],
  ] as const) {
    const store = new BitmapStore(5, 3, transparent, fill);
    assert.equal(store.solidPixel, pixel);
    const handle = paints.storeTexture(store);
    const data = textures.get(handle.id);
    assert.deepEqual(
      { pixels: data?.pixels, fill: data?.fill, width: data?.width, height: data?.height },
      { pixels: null, fill: pixel, width: 5, height: 3 },
    );
    assert.equal(frame(textures, handle.id).size, 0, "no bytes uploaded");
    assert.equal(store.solidPixel, pixel, "still unmade");

    // Written, it is uploaded from its pixels, made of the colour first.
    store.setPixel32(0, 0, 0xff000000);
    assert.equal(store.solidPixel, null);
    assert.equal(paints.storeTexture(store), handle);
    const bytes = frame(textures, handle.id).get(handle.id) as Uint8Array;
    const expected = new Uint32Array(15).fill(pixel);
    expected[0] = 0xff000000;
    assert.deepEqual([...bytes], bytewise(expected));
  }

  // An opaque store said to hold alpha is uploaded from its pixels, as drawn.
  const holding = new BitmapStore(2, 2, false, 0xff336699);
  holding.holdsAlpha = true;
  const handle = paints.storeTexture(holding);
  assert.equal(textures.get(handle.id)?.fill, null);
  assert.deepEqual(
    [...(frame(textures, handle.id).get(handle.id) as Uint8Array)],
    bytewise(new Uint32Array(4).fill(0xff336699)),
  );
});

test("bytes a texture set again keeps go once it stops changing, and spare ones after them", () => {
  const textures = new Textures();
  const lent = textures.bytes(64);
  const handle = textures.add(4, 4, lent);
  frame(textures, handle.id);

  // Set again, it keeps its bytes; at another size, it takes others and spares those.
  const again = textures.bytes(64, handle.id);
  assert.equal(again, lent);
  textures.set(handle.id, 4, 4, again);
  frame(textures, handle.id);
  const larger = textures.bytes(256, handle.id);
  assert.notEqual(larger, lent);
  textures.set(handle.id, 8, 8, larger);
  frame(textures, handle.id);
  assert.equal(textures.heldBytes, 256 + 64);
  assert.equal(textures.bytes(64), lent, "the spare bytes of that length");

  // Unchanged for KEEP_FRAMES, and spare for as long after, they are let go of.
  for (let i = 0; i < 2 * KEEP_FRAMES + 2; i++) {
    frame(textures, handle.id);
  }

  assert.equal(textures.heldBytes, 0);
  assert.notEqual(textures.bytes(256, handle.id), larger);
});

/** A red to blue gradient fill, and a part of a shape painted with it. */
function gradientPart(radial = false, spread = 0) {
  const fill = {
    type: "gradient" as const,
    radial,
    linearRgb: false,
    focal: 0,
    spread,
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    stops: [
      { ratio: 0, color: 0xffff0000 },
      { ratio: 255, color: 0xff0000ff },
    ],
  };
  return { paint: fill, mesh: null } as unknown as Parameters<Paints["paintTexture"]>[0];
}

/** A red offset of `rAdd`, which clamps the gradient's red stop. */
const tint = (rAdd: number) => ({
  rMul: 1,
  gMul: 1,
  bMul: 1,
  aMul: 1,
  rAdd,
  gAdd: 0,
  bAdd: 0,
  aAdd: 0,
});

test("a gradient keeps a ramp for each transform its stops take while drawn, past its eight", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  const part = gradientPart();
  // Ten instances of one fill in one frame: none may be let go of, as a draw to come names each.
  const handles = Array.from({ length: 10 }, (_, i) => {
    const h = paints.paintTexture(part, tint(10 + i));
    assert.ok(h);
    textures.use(h.id);
    return h;
  });
  assert.ok(handles.every((h) => textures.alive(h)));
  assert.equal(new Set(handles.map((h) => h.id)).size, 10);

  // Drawn in the next frame by its spans, unchanged: still kept beside a new transform a frame.
  frame(textures);
  for (let f = 0; f < 12; f++) {
    for (const h of handles) {
      textures.use(h.id);
    }

    const t = paints.paintTexture(part, tint(100 + f));
    assert.ok(t);
    textures.use(t.id);
    frame(textures);
  }

  assert.ok(handles.every((h) => textures.alive(h)));
});

test("a gradient drawn alone again and again with no frame keeps no more than eight ramps", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  const part = gradientPart();
  // BitmapData.draw on a hidden page: each a pass of its own, executed, and no frame ends.
  for (let i = 0; i < 100; i++) {
    const h = paints.paintTexture(part, tint(10 + i));
    assert.ok(h);
    textures.use(h.id);
    textures.executed();
  }

  assert.ok(textures.count <= 8, `${textures.count} textures`);
});

test("a gradient's ramp is a line, radial or linear, sampled texel by texel as its spread wraps", () => {
  const textures = new Textures();
  const paints = new Paints(textures);
  for (const radial of [false, true]) {
    for (const [spread, sampling] of [
      [0, CLAMP],
      [1, MIRROR],
      [2, REPEAT],
    ]) {
      const part = gradientPart(radial, spread);
      const plain = paints.paintTexture(part);
      const tinted = paints.paintTexture(part, tint(40));
      assert.ok(plain && tinted);
      assert.ok(textures.lineOf(plain.id) >= 0 && textures.lineOf(tinted.id) >= 0);
      assert.equal(textures.get(plain.id)?.width, 256);
      assert.equal(paintSampler(part, true), sampling);
    }
  }
});

test("shared paints recover stores and ramps after upload, without a second pending upload", () => {
  const textures = new Textures();
  textures.share(() => {});
  const paints = new Paints(textures);
  const library = Uint32Array.of(0xff00cc11, 0xff050405);
  const reads: boolean[] = [];
  const source = new BitmapStore(2, 1, true, 0, library, (keep) => {
    reads.push(keep);
    return library;
  });
  const image = paints.storeTexture(source);
  frame(textures, image.id);
  assert.ok(source.releasedPixels);
  const borrowed = textures.read(image.id);
  assert.deepEqual(borrowed?.pixels, rgbaOf(library));
  assert.equal(textures.get(image.id)?.pixels, null);
  assert.equal(textures.read(image.id), borrowed);
  assert.deepEqual(reads, [false]);
  assert.ok(source.releasedPixels);
  assert.deepEqual(textures.pending, []);
  const scratch = borrowed?.pixels;
  textures.endReads();
  assert.equal(textures.read(image.id)?.pixels, scratch, "scratch bytes reused");
  textures.endReads();

  const opaque = new BitmapStore(2, 1, false, 0);
  opaque.pixels.set([0x12345678, 0x8899aabb]);
  opaque.holdsAlpha = true;
  const id = paints.storeTexture(opaque).id;
  frame(textures, id);
  assert.deepEqual(
    textures.read(id)?.pixels,
    Uint8Array.of(0x34, 0x56, 0x78, 255, 0x99, 0xaa, 0xbb, 255),
  );
  textures.endReads();
  assert.equal(opaque.readable[0], 0x12345678);

  // The slot is reused as the stop transform changes, including while
  // a previous upload's bytes are being used for something else.
  const part = gradientPart();
  const ids = new Set<number>();
  for (let i = 0; i < 20; i++) {
    const ramp = paints.paintTexture(part, tint(i + 1));
    assert.ok(ramp);
    ids.add(ramp.id);
    const expected = textures.get(ramp.id)?.pixels?.slice();
    assert.ok(expected);
    frame(textures, ramp.id);
    textures.bytes(expected.byteLength).fill(0);
    assert.deepEqual(textures.read(ramp.id)?.pixels, expected);
    assert.deepEqual(textures.pending, []);
    textures.endReads();
  }
  assert.ok(ids.size < 20, "test missed slot reuse");
});

test("readAllBack reads drawn stores back, uncounted by the drawer's choice, and keeps no pin of a collected store", async () => {
  const textures = new Textures();
  let reads = 0;
  const paints = new Paints(textures, {
    fill: () => true,
    copy: () => true,
    readAll: () => null,
    read: () => {
      reads++;
      return Uint8Array.of(0x10, 0x20, 0x30, 0xff);
    },
  });
  let counted = 0;
  paints.choice = { read: () => counted++, source: () => {}, cache: new Map() } as never;
  const kept = new BitmapStore(1, 1, true, 0);
  paints.storeTexture(kept);
  paints.drawn(kept);
  assert.equal(kept.newerOnGpu, true);
  paints.readAllBack();
  assert.equal(reads, 1);
  assert.equal(counted, 0, "a read no script asked for taught the automatic drawer");
  assert.equal(kept.newerOnGpu, false);
  assert.equal(kept.getPixel32(0, 0), 0xff102030);
  assert.equal(paints.pinCount, 0, "a store read back is unpinned");

  // Stores drawn and dropped undisposed: their textures and pins go as they are collected.
  // In a function of its own, so that no binding of this one holds the last of them.
  ((count: number) => {
    for (let i = 0; i < count; i++) {
      const store = new BitmapStore(1, 1, true, 0);
      paints.storeTexture(store);
      paints.drawn(store);
    }
  })(200);

  paints.storeTexture(kept);
  paints.drawn(kept);
  assert.equal(paints.pinCount, 201);
  for (let i = 0; i < 10 && paints.pinCount > 1; i++) {
    await setImmediate();
    gc();
  }

  assert.equal(paints.pinCount, 1, "pins of collected stores are let go of");
  assert.equal(kept.disposed, false);
});
