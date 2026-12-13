// The SWF's bitmap tags. The lossless formats are read here to their
// compressed pixels, which decodeLossless inflates when they are wanted; the
// JPEG tags hold an image (a JPEG, PNG or GIF) for the player to decode,
// with what Flash does to its bytes first already done.
import { DONE, FULL, inflate } from "@swf2es/native/compress";
import { MAX_INFLATE, zlibUncompress } from "./compression.js";
import type { Tag } from "./swf.js";
import {
  DefineBits,
  DefineBitsJPEG2,
  DefineBitsJPEG3,
  DefineBitsJPEG4,
  DefineBitsLossless,
  DefineBitsLossless2,
} from "./tags.js";

/** A bitmap's pixels: premultiplied ARGB, row by row. */
export interface BitmapPixelData {
  width: number;
  height: number;
  transparent: boolean;
  pixels: Uint32Array;
}

export type Bitmap =
  /**
   * DefineBitsLossless or 2, as the tag holds it: decodeLossless makes its
   * pixels, null for data Flash cannot read.
   */
  | {
      id: number;
      type: "lossless";
      /** 3, 4 or 5: palette, 15-bit or 32-bit pixels. */
      format: number;
      width: number;
      height: number;
      /** Whether it is DefineBitsLossless2, whose pixels have alpha. */
      transparent: boolean;
      /** A palette's colours, for format 3. */
      colors: number;
      /** The zlib stream of palette and pixels. */
      data: Uint8Array;
    }
  | {
      id: number;
      type: "image";
      format: "jpeg" | "png" | "gif";
      /** The file, as a decoder takes it. */
      data: Uint8Array;
      /** DefineBitsJPEG3's alpha, a byte a pixel, for a JPEG; null for none. */
      alpha: Uint8Array | null;
      /** DefineBitsJPEG4: Flash shows it opaque though it reports it transparent. */
      opaque: boolean;
    }
  /** What Flash cannot read: a bitmap of 0 by 0. */
  | { id: number; type: "invalid" };

/** Whether a tag defines a bitmap. */
export function isBitmapTag(code: number): boolean {
  return (
    code === DefineBits ||
    code === DefineBitsJPEG2 ||
    code === DefineBitsJPEG3 ||
    code === DefineBitsJPEG4 ||
    code === DefineBitsLossless ||
    code === DefineBitsLossless2
  );
}

/**
 * A bitmap tag's character. `tables` is the JPEGTables tag's data that
 * DefineBits needs, null if there was none.
 */
export function readBitmap(bytes: Uint8Array, tag: Tag, tables: Uint8Array | null): Bitmap {
  const body = bytes.subarray(tag.offset, tag.offset + tag.length);
  const id = body.length >= 2 ? body[0] | (body[1] << 8) : 0;
  // Flash refuses a bitmap tag written with the short header, whatever it holds.
  if (!tag.long || body.length < 2) {
    return { id, type: "invalid" };
  }

  try {
    switch (tag.code) {
      case DefineBitsLossless:
      case DefineBitsLossless2:
        return lossless(id, body, tag.code === DefineBitsLossless2);
      case DefineBits:
        return tables ? image(id, concat(tables, body.subarray(2)), null, false) : invalid(id);
      case DefineBitsJPEG2:
        return image(id, body.subarray(2), null, false);
      default: {
        const size = u32(body, 2);
        const start = tag.code === DefineBitsJPEG4 ? 8 : 6;
        if (start + size > body.length) {
          return invalid(id);
        }

        const payload = body.subarray(start, start + size);
        const jpeg4 = tag.code === DefineBitsJPEG4;
        return image(id, payload, body.subarray(start + size), jpeg4);
      }
    }
  } catch {
    // Corrupt zlib data.
    return invalid(id);
  }
}

function invalid(id: number): Bitmap {
  return { id, type: "invalid" };
}

function u16(b: Uint8Array, at: number): number {
  return b[at] | (b[at + 1] << 8);
}

function u32(b: Uint8Array, at: number): number {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

function image(
  id: number,
  data: Uint8Array,
  alphaBytes: Uint8Array | null,
  jpeg4: boolean,
): Bitmap {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    // A PNG or GIF keeps its own alpha; the tag's is ignored.
    return { id, type: "image", format: "png", data, alpha: null, opaque: false };
  }

  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) {
    return { id, type: "image", format: "gif", data, alpha: null, opaque: false };
  }

  const jpeg = cleanJpeg(data);
  if (!jpeg) {
    return invalid(id);
  }

  return {
    id,
    type: "image",
    format: "jpeg",
    data: jpeg,
    alpha: !jpeg4 && alphaBytes ? zlibUncompress(alphaBytes) : null,
    opaque: jpeg4,
  };
}

/**
 * A JPEG as a decoder takes it: one SOI, then its segments, with the EOI
 * and SOI between tables and image that SWFs carry dropped. Old tools
 * wrote a stray FF D9 FF D8 at the start, and DefineBits' tables come as
 * a JPEG of their own; Flash reads both. Null if it is not a JPEG.
 */
function cleanJpeg(data: Uint8Array): Uint8Array | null {
  const out: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  let at = 0;
  while (at + 1 < data.length) {
    if (data[at] !== 0xff) {
      return null;
    }

    switch (data[at + 1]) {
      case 0xd8:
      case 0xd9:
        at += 2;
        continue;
      case 0xff:
        // Fill bytes before a marker.
        at++;
        continue;
      case 0xda:
        // The scan, and everything after it, as it is.
        out.push(data.subarray(at));
        return concatAll(out);
    }

    if (at + 3 >= data.length) {
      return null;
    }

    const end = at + 2 + ((data[at + 2] << 8) | data[at + 3]);
    out.push(data.subarray(at, end));
    at = end;
  }

  return null;
}

function concatAll(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }

  return out;
}

/** DefineBitsLossless and 2: a palette, 15-bit or 32-bit pixels, zlib'd, left compressed. */
function lossless(id: number, body: Uint8Array, alpha: boolean): Bitmap {
  if (body.length < 7) {
    return invalid(id);
  }

  const format = body[2];
  const width = u16(body, 3);
  const height = u16(body, 5);
  if (width === 0 || height === 0 || (format !== 3 && format !== 4 && format !== 5)) {
    return invalid(id);
  }

  const colors = format === 3 ? body[7] + 1 : 0;
  const data = body.subarray(format === 3 ? 8 : 7);
  return { id, type: "lossless", format, width, height, transparent: alpha, colors, data };
}

/**
 * A lossless bitmap's pixels, inflated from its tag: the same each time it
 * is asked. Null for data Flash cannot read: a corrupt stream, or too
 * little of it.
 */
export function decodeLossless(
  bitmap: Extract<Bitmap, { type: "lossless" }>,
): BitmapPixelData | null {
  try {
    return inflateLossless(bitmap);
  } catch {
    // Corrupt zlib data.
    return null;
  }
}

function inflateLossless(bitmap: Extract<Bitmap, { type: "lossless" }>): BitmapPixelData | null {
  const { format, width, height, colors, transparent: alpha } = bitmap;
  const count = width * height;
  const entry = alpha ? 4 : 3;
  let stride = 0;
  let start = 0;
  let needed: number;
  let maxBytes: number;
  if (format === 3) {
    stride = (width + 3) & ~3;
    start = colors * entry;
    needed = start + stride * (height - 1) + width;
    maxBytes = start + stride * height;
  } else if (format === 4) {
    stride = (width * 2 + 3) & ~3;
    needed = stride * (height - 1) + width * 2;
    maxBytes = stride * height;
  } else {
    needed = count * 4;
    maxBytes = needed;
  }

  if (maxBytes > MAX_INFLATE) {
    return null;
  }

  // Decode at most maxBytes and accept FULL so valid lossless bitmaps with
  // trailing zlib data (e.g. 50x50 RGB15 inflating to 10,000 bytes) still decode.
  const result = inflate(bitmap.data, false, maxBytes);
  if (result.status !== DONE && result.status !== FULL) {
    return null;
  }

  const data = result.bytes;
  if (needed > data.length) {
    return null;
  }

  const pixels = new Uint32Array(count);
  if (format === 3) {
    const palette = new Uint32Array(256);
    for (let i = 0; i < colors; i++) {
      const p = i * entry;
      // Lossless2's palette is premultiplied ARGB, as its pixels are.
      palette[i] = alpha
        ? ((data[p + 3] << 24) | (data[p] << 16) | (data[p + 1] << 8) | data[p + 2]) >>> 0
        : (0xff000000 | (data[p] << 16) | (data[p + 1] << 8) | data[p + 2]) >>> 0;
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        pixels[y * width + x] = palette[data[start + y * stride + x]];
      }
    }
  } else if (format === 4) {
    // 15-bit RGB, rows padded to 4 bytes; a channel v is v * 8 + 7, 0 kept at 0.
    const widen = (v: number) => (v === 0 ? 0 : v * 8 + 7);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * stride + x * 2;
        const v = (data[p] << 8) | data[p + 1];
        pixels[y * width + x] =
          (0xff000000 |
            (widen((v >> 10) & 31) << 16) |
            (widen((v >> 5) & 31) << 8) |
            widen(v & 31)) >>>
          0;
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      const p = i * 4;
      const rgb = (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
      pixels[i] = alpha ? ((data[p] << 24) | rgb) >>> 0 : (0xff000000 | rgb) >>> 0;
    }
  }

  return { width, height, transparent: alpha, pixels };
}
