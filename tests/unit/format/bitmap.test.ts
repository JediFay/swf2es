// The bitmap tags read as Flash reads them (the bitmap-symbols player case
// has adl's word on each): lossless pixels, the image bytes a decoder gets,
// and what Flash refuses.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Bitmap,
  decodeLossless,
  readBitmap,
  readSwf,
  zlibCompress,
  zlibUncompress,
} from "../../../packages/format/dist/index.js";
import * as w from "../../swf-writer.ts";

const u16 = (v: number) => [v & 0xff, v >> 8];
const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
const zlib = (bytes: number[]) => [...zlibCompress(Uint8Array.from(bytes))];

/** The bitmaps of a SWF holding `tags`, read with the JPEGTables before each. */
function bitmaps(...tags: Uint8Array[]): Bitmap[] {
  const swf = readSwf(w.swf({ width: 10, height: 10, frameCount: 1, tags: [...tags, w.end()] }));
  let tables: Uint8Array | null = null;
  const out: Bitmap[] = [];
  for (const t of swf.tags) {
    if (t.code === 8) {
      tables = swf.bytes.slice(t.offset, t.offset + t.length);
    } else if (t.code !== 0) {
      out.push(readBitmap(swf.bytes, t, tables));
    }
  }

  return out;
}

/** A bitmap's kind as the player gets it: a lossless one's pixels inflated, or none Flash can read. */
const decoded = (b: Bitmap) => {
  const pixels = b.type === "lossless" ? decodeLossless(b) : null;
  return pixels ?? (b.type === "lossless" ? "invalid" : b.type);
};

const hex = (b: Bitmap) => {
  const d = decoded(b);
  return typeof d === "string" ? d : [...d.pixels].map((p) => p.toString(16));
};

test("the lossless formats inflate to premultiplied ARGB", () => {
  const [palette, rgb15, xrgb, argb, palette2] = bitmaps(
    w.tag(
      20,
      Uint8Array.from([
        ...u16(1),
        3,
        ...u16(3),
        ...u16(2),
        1,
        ...zlib([10, 20, 30, 200, 100, 50, 0, 1, 0, 0, 1, 0, 9, 0]),
      ]),
      true,
    ),
    w.tag(
      20,
      Uint8Array.from([
        ...u16(2),
        4,
        ...u16(1),
        ...u16(2),
        ...zlib([0x7c, 0x00, 0, 0, 0x04, 0x43, 0, 0]),
      ]),
      true,
    ),
    w.tag(
      20,
      Uint8Array.from([...u16(3), 5, ...u16(1), ...u16(1), ...zlib([0x12, 1, 2, 3])]),
      true,
    ),
    w.tag(
      36,
      Uint8Array.from([...u16(4), 5, ...u16(1), ...u16(1), ...zlib([0x80, 0x40, 0x20, 0x10])]),
      true,
    ),
    w.tag(
      36,
      Uint8Array.from([
        ...u16(5),
        3,
        ...u16(2),
        ...u16(1),
        1,
        ...zlib([255, 0, 0, 255, 0, 128, 0, 128, 1, 0, 0, 0]),
      ]),
      true,
    ),
  );
  // Rows of indices padded to 4 bytes; an index past the palette is 0.
  assert.deepEqual(hex(palette), ["ff0a141e", "ffc86432", "ff0a141e", "ffc86432", "ff0a141e", "0"]);
  assert.equal(palette.type === "lossless" && palette.transparent, false);
  // 5-bit channels widened to v * 8 + 7, 0 kept at 0.
  assert.deepEqual(hex(rgb15), ["ffff0000", "ff0f171f"]);
  // The first byte of xRGB is not alpha.
  assert.deepEqual(hex(xrgb), ["ff010203"]);
  assert.deepEqual(hex(argb), ["80402010"]);
  assert.equal(argb.type === "lossless" && argb.transparent, true);
  // Lossless2's palette is premultiplied, as its pixels are.
  assert.deepEqual(hex(palette2), ["80008000", "ffff0000"]);
});

test("Flash refuses a bitmap tag with the short header, corrupt data and DefineBits without tables", () => {
  const body = Uint8Array.from([...u16(1), 5, ...u16(1), ...u16(1), ...zlib([0, 1, 2, 3])]);
  const [short, long, corrupt, empty, noTables] = bitmaps(
    w.tag(20, body),
    w.tag(20, body, true),
    w.tag(20, Uint8Array.from([...u16(3), 5, ...u16(1), ...u16(1), 1, 2, 3]), true),
    w.tag(20, Uint8Array.from([...u16(4), 5, ...u16(0), ...u16(1), ...zlib([])]), true),
    w.tag(6, Uint8Array.from([...u16(5), 0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9]), true),
  );
  assert.deepEqual(
    [short, long, corrupt, empty, noTables].map((b) => {
      const d = decoded(b);
      return typeof d === "string" ? d : "pixels";
    }),
    ["invalid", "pixels", "invalid", "invalid", "invalid"],
  );
  // Corrupt data is told only as it is inflated, the same each time.
  assert.equal(corrupt.type, "lossless");
  assert.equal(empty.type, "invalid");
});

test("a lossless bitmap is read without inflating it, and inflates the same each time", () => {
  const [argb] = bitmaps(
    w.tag(
      36,
      Uint8Array.from([
        ...u16(1),
        5,
        ...u16(2),
        ...u16(1),
        ...zlib([0x80, 0x40, 0x20, 0x10, 0xff, 1, 2, 3]),
      ]),
      true,
    ),
  );
  assert.ok(argb.type === "lossless");
  assert.deepEqual([argb.width, argb.height, argb.transparent], [2, 1, true]);
  const first = decodeLossless(argb);
  const second = decodeLossless(argb);
  assert.ok(first && second);
  assert.notEqual(first.pixels, second.pixels);
  assert.deepEqual([...first.pixels], [...second.pixels]);
  assert.deepEqual(
    [...first.pixels].map((p) => p.toString(16)),
    ["80402010", "ff010203"],
  );
});

test("a JPEG reaches the decoder whole: stray markers dropped, tables spliced in", () => {
  const dqt = [0xff, 0xdb, 0, 3, 7];
  const sos = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];
  const [prefixed, spliced] = bitmaps(
    w.tag(
      21,
      Uint8Array.from([...u16(1), 0xff, 0xd9, 0xff, 0xd8, 0xff, 0xd8, ...dqt, ...sos]),
      true,
    ),
    w.tag(8, Uint8Array.from([0xff, 0xd8, ...dqt, 0xff, 0xd9]), true),
    w.tag(6, Uint8Array.from([...u16(2), 0xff, 0xd8, ...sos]), true),
  );
  const whole = [0xff, 0xd8, ...dqt, ...sos];
  for (const b of [prefixed, spliced]) {
    assert.equal(b.type, "image");
    assert.deepEqual(b.type === "image" && [b.format, [...b.data]], ["jpeg", whole]);
  }
});

test("DefineBitsJPEG3's alpha is a JPEG's alone; JPEG4's is none", () => {
  const jpeg = [0xff, 0xd8, 0xff, 0xda, 0, 2, 9, 0xff, 0xd9];
  const png = [0x89, 0x50, 0x4e, 0x47, 1, 2];
  const alpha = zlib([1, 2, 3]);
  const [j3, p3, j4, gif] = bitmaps(
    w.tag(35, Uint8Array.from([...u16(1), ...u32(jpeg.length), ...jpeg, ...alpha]), true),
    w.tag(35, Uint8Array.from([...u16(2), ...u32(png.length), ...png, ...alpha]), true),
    w.tag(
      90,
      Uint8Array.from([...u16(3), ...u32(jpeg.length), ...u16(0x100), ...jpeg, ...alpha]),
      true,
    ),
    w.tag(21, Uint8Array.from([...u16(4), 0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), true),
  );
  assert.deepEqual(j3.type === "image" && [j3.format, [...(j3.alpha ?? [])], j3.opaque], [
    "jpeg",
    [1, 2, 3],
    false,
  ]);
  assert.deepEqual(p3.type === "image" && [p3.format, p3.alpha, [...p3.data]], ["png", null, png]);
  assert.deepEqual(j4.type === "image" && [j4.alpha, j4.opaque], [null, true]);
  assert.equal(gif.type === "image" && gif.format, "gif");
});

test("DefineBitsJPEG3 PNG/GIF and DefineBitsJPEG4 ignore corrupt or missing alpha streams", () => {
  const jpeg = [0xff, 0xd8, 0xff, 0xda, 0, 2, 9, 0xff, 0xd9];
  const png = [0x89, 0x50, 0x4e, 0x47, 1, 2];
  const gif = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
  const garbage = [1, 2, 3, 4, 5];
  const [pngGarbage, pngEmpty, gifGarbage, j4Garbage, j4Empty] = bitmaps(
    w.tag(35, Uint8Array.from([...u16(1), ...u32(png.length), ...png, ...garbage]), true),
    w.tag(35, Uint8Array.from([...u16(2), ...u32(png.length), ...png]), true),
    w.tag(35, Uint8Array.from([...u16(3), ...u32(gif.length), ...gif, ...garbage]), true),
    w.tag(
      90,
      Uint8Array.from([...u16(4), ...u32(jpeg.length), ...u16(0x100), ...jpeg, ...garbage]),
      true,
    ),
    w.tag(90, Uint8Array.from([...u16(5), ...u32(jpeg.length), ...u16(0x100), ...jpeg]), true),
  );
  assert.deepEqual(pngGarbage.type === "image" && [pngGarbage.format, pngGarbage.alpha], [
    "png",
    null,
  ]);
  assert.deepEqual(pngEmpty.type === "image" && [pngEmpty.format, pngEmpty.alpha], ["png", null]);
  assert.deepEqual(gifGarbage.type === "image" && [gifGarbage.format, gifGarbage.alpha], [
    "gif",
    null,
  ]);
  assert.deepEqual(
    j4Garbage.type === "image" && [j4Garbage.format, j4Garbage.alpha, j4Garbage.opaque],
    ["jpeg", null, true],
  );
  assert.deepEqual(j4Empty.type === "image" && [j4Empty.format, j4Empty.alpha, j4Empty.opaque], [
    "jpeg",
    null,
    true,
  ]);
});

test("lossless bitmaps cap output at 1 GiB and stop inflating at maxBytes", () => {
  // Oversized dimensions (20000 x 20000 ARGB = 1.6 GiB > 1 GiB cap) are rejected before allocation.
  const huge = {
    id: 1,
    type: "lossless" as const,
    format: 5 as const,
    width: 20000,
    height: 20000,
    colors: 0,
    transparent: true,
    data: zlibCompress(new Uint8Array(64)),
  };
  assert.equal(decodeLossless(huge), null);

  // A 50x50 RGB15 (format 4) stream that inflates to 10,000 bytes (double the 5,000 needed)
  // still decodes cleanly by stopping at maxBytes and ignoring the rest.
  const stride = (50 * 2 + 3) & ~3;
  const padded = new Uint8Array(10_000);
  // Set pixel (0, 0) to 15-bit red (31 << 10 = 0x7c00).
  padded[0] = 0x7c;
  padded[1] = 0x00;
  // Set pixel (49, 49) to 15-bit blue (31 = 0x001f).
  const last = 49 * stride + 49 * 2;
  padded[last] = 0x00;
  padded[last + 1] = 0x1f;
  const trailing = {
    id: 2,
    type: "lossless" as const,
    format: 4 as const,
    width: 50,
    height: 50,
    colors: 0,
    transparent: false,
    data: zlibCompress(padded),
  };
  const decoded = decodeLossless(trailing);
  assert.ok(decoded !== null);
  assert.equal(decoded.width, 50);
  assert.equal(decoded.height, 50);
  assert.equal(decoded.pixels[0], 0xffff0000);
  assert.equal(decoded.pixels[50 * 50 - 1], 0xff0000ff);

  // A 4x4 ARGB stream whose pixels finish in stored block 1 (level 0) still decodes
  // even when stored block 2 past byte 65,535 has a corrupted LEN byte.
  const raw = new Uint8Array(64 + 70_000);
  raw.set([0x80, 0x40, 0x20, 0x10], 0);
  raw.set([0xff, 0x11, 0x22, 0x33], 60);
  const storedBlocks = zlibCompress(raw, 0);
  // Zlib header (2 bytes) + block 1 header (5 bytes) + block 1 data (65,535 bytes) -> block 2 LEN.
  storedBlocks[2 + 5 + 65535 + 1] ^= 0xff;
  assert.throws(() => zlibUncompress(storedBlocks));
  const brokenTail = {
    id: 4,
    type: "lossless" as const,
    format: 5 as const,
    width: 4,
    height: 4,
    colors: 0,
    transparent: true,
    data: storedBlocks,
  };
  const tailDecoded = decodeLossless(brokenTail);
  assert.ok(tailDecoded !== null);
  assert.equal(tailDecoded.pixels[0], 0x80402010);
  assert.equal(tailDecoded.pixels[15], 0xff112233);

  // Truncated lossless payload returns null without allocating full output.
  const short = {
    id: 3,
    type: "lossless" as const,
    format: 5 as const,
    width: 100,
    height: 100,
    colors: 0,
    transparent: false,
    data: zlibCompress(new Uint8Array(16)),
  };
  assert.equal(decodeLossless(short), null);
});
