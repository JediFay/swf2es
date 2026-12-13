// zlib and LZMA, synchronously, in one module that imports nothing. Each call
// copies its input into the module's memory, works there in an arena reset
// first, and copies the output out. Memory never shrinks, so an instance
// whose memory has grown past MEMORY_KEPT is dropped after its call, as is
// one whose call threw, and the next call starts a new one from the
// compiled module.
import { KeptInstance } from "../instance.js";
import { binary } from "./binary.js";

interface Exports {
  memory: WebAssembly.Memory;
  reset(): void;
  alloc(n: number): number;
  resultPointer(): number;
  resultSize(): number;
  inputUsed(): number;
  errorMessage(): number;
  inflateData(input: number, length: number, windowBits: number, limit: number): number;
  deflateData(input: number, length: number, level: number, windowBits: number): number;
  pngEncode(
    input: number,
    width: number,
    height: number,
    channels: number,
    level: number,
    filter: number,
  ): number;
  jpegEncode(input: number, width: number, height: number, quality: number): number;
  lzmaDecode(properties: number, input: number, length: number, size: number): number;
  lzmaEncode(input: number, length: number): number;
}

/** The stream ended. */
export const DONE = 0;
/** The output reached its limit before the stream ended. */
export const FULL = 1;
/** The data is not what it says. */
export const CORRUPT = -1;
/** The input ended before the stream did. */
export const TRUNCATED = -2;
/** The module, or the page, could not have the memory the output needed. */
export const NO_MEMORY = -3;
/** A zlib stream asked for a preset dictionary. */
export const DICTIONARY = -4;

/** What a decoder made of its input. */
export interface Decoded {
  /** DONE, FULL or one of the failures. */
  status: number;
  /**
   * The output, after `offset` bytes left for the caller: on DONE and FULL,
   * and on a failure only when `partial` asked for what decoded before it;
   * otherwise only the `offset` bytes, so that what a bomb inflated is
   * never copied out of the module only to be dropped.
   */
  bytes: Uint8Array<ArrayBuffer>;
  /** How many bytes of the input it read. */
  used: number;
  /** zlib's account of corrupt data, if it gave one. */
  message: string | null;
}

/** How a decoder hands its output over. */
export interface DecodeOptions {
  /** Bytes to leave before the output, for the caller to fill. */
  offset?: number;
  /** Whether a failure still gives what decoded before it. */
  partial?: boolean;
}

export { MEMORY_KEPT } from "../instance.js";

const kept = new KeptInstance<Exports>(binary);

/** Run `f` on the module's kept instance. */
function call<T>(f: (x: Exports) => T): T {
  return kept.call(f);
}

/** `data` in the module's memory, after a reset; 0 if it does not fit. */
function input(x: Exports, data: Uint8Array): number {
  x.reset();
  const at = x.alloc(data.length);
  if (at !== 0) {
    new Uint8Array(x.memory.buffer, at, data.length).set(data);
  }

  return at;
}

/** The result, copied out after `offset` bytes; null if the page cannot have that much. */
function output(x: Exports, offset: number): Uint8Array<ArrayBuffer> | null {
  const n = x.resultSize();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(offset + n);
  } catch (e) {
    if (e instanceof RangeError) {
      return null;
    }

    throw e;
  }

  if (n) {
    bytes.set(new Uint8Array(x.memory.buffer, x.resultPointer(), n), offset);
  }

  return bytes;
}

/** A decoder's result: its output copied out only when it is wanted. */
function decoded(x: Exports, status: number, options: DecodeOptions): Decoded {
  const offset = options.offset ?? 0;
  const used = x.inputUsed();
  const message = status === CORRUPT ? cString(x, x.errorMessage()) : null;
  const wanted = status === DONE || status === FULL || options.partial === true;
  const bytes = wanted ? output(x, offset) : new Uint8Array(offset);
  if (bytes === null) {
    return { status: NO_MEMORY, bytes: new Uint8Array(offset), used, message: null };
  }

  return { status, bytes, used, message };
}

function clampU32(value: number): number {
  if (Number.isNaN(value) || value <= 0) {
    return 0;
  }

  return Math.min(Math.trunc(value), 0xffffffff);
}

function cString(x: Exports, at: number): string | null {
  if (at === 0) {
    return null;
  }

  const memory = new Uint8Array(x.memory.buffer);
  let end = at;
  while (end < memory.length && memory[end] !== 0) {
    end++;
  }

  return String.fromCharCode(...memory.subarray(at, end));
}

/**
 * Inflate a zlib stream, or with `raw` a raw deflate stream, to at most
 * `limit` bytes. What follows the stream's end is not read.
 */
export function inflate(
  data: Uint8Array,
  raw: boolean,
  limit: number,
  options: DecodeOptions = {},
): Decoded {
  return call((x) => {
    const at = input(x, data);
    const status =
      at === 0 ? NO_MEMORY : x.inflateData(at, data.length, raw ? -15 : 15, clampU32(limit));
    return decoded(x, status, options);
  });
}

/** `data` deflated at `level` (0 to 9) with zlib's default memory and window, as a zlib stream or, `raw`, a raw one. */
export function deflate(data: Uint8Array, level: number, raw: boolean): Uint8Array<ArrayBuffer> {
  return call((x) => {
    const at = input(x, data);
    const bytes =
      at === 0 || x.deflateData(at, data.length, level, raw ? -15 : 15) !== DONE
        ? null
        : output(x, 0);
    if (bytes === null) {
      throw new RangeError(`no memory to deflate ${data.length} bytes`);
    }

    return bytes;
  });
}

/**
 * A PNG's IDAT stream, a zlib stream at `level`, of `width` by `height`
 * pixels, premultiplied ARGB as a BitmapData keeps them, as RGBA (4
 * `channels`) or RGB (3). One pass in the module (png.zig): each row is
 * made PNG's bytes, its colours divided out of alpha as Flash's encoder
 * does; with `filter`, given the filter of PNG's five whose output sums
 * smallest, sixteen bytes at a time, and otherwise none; and deflated.
 */
export function pngEncode(
  pixels: Uint32Array,
  width: number,
  height: number,
  channels: 3 | 4,
  level: number,
  filter: boolean,
): Uint8Array {
  if (pixels.length !== width * height) {
    throw new RangeError(`${pixels.length} pixels are no ${width} by ${height}`);
  }

  return call((x) => {
    const at = input(x, new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    const bytes =
      at === 0 || x.pngEncode(at, width, height, channels, level, filter ? 1 : 0) !== DONE
        ? null
        : output(x, 0);
    if (bytes === null) {
      throw new RangeError(`no memory to encode ${width} by ${height} pixels as a PNG`);
    }

    return bytes;
  });
}

/**
 * A JPEG file of `width` by `height` pixels, ARGB, at `quality`, 0 to 100,
 * as Flash's BitmapData.encode writes one (jpeg.zig): JFIF, 4:2:0, Annex
 * K's quantization tables scaled as the IJG scales them (in 16 bits, under
 * an extended sequential frame, where a value passes 255: under quality
 * 24) and its Huffman tables. Alpha is left out: premultiplied pixels
 * encode as they are, faded to black. Throws a RangeError for a quality
 * past 100 or a side that is 0 or past 65535.
 */
export function jpegEncode(
  pixels: Uint32Array,
  width: number,
  height: number,
  quality: number,
): Uint8Array {
  if (pixels.length !== width * height) {
    throw new RangeError(`${pixels.length} pixels are no ${width} by ${height}`);
  }

  if (
    !(width >= 1 && width <= 65535 && height >= 1 && height <= 65535) ||
    !(quality >= 0 && quality <= 100)
  ) {
    throw new RangeError(`no JPEG of ${width} by ${height} pixels at quality ${quality}`);
  }

  return call((x) => {
    const at = input(x, new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    const bytes =
      at === 0 || x.jpegEncode(at, width, height, quality) !== DONE ? null : output(x, 0);
    if (bytes === null) {
      throw new RangeError(`no memory to encode ${width} by ${height} pixels as a JPEG`);
    }

    return bytes;
  });
}

/**
 * Decode the LZMA stream at `start` of `data`, whose 5 property bytes are at
 * `properties`, to `size` bytes, or fewer if its end marker comes first.
 * Properties past 224 are corrupt, a dictionary is at least 4 KB, and any
 * read past the data's end fails, as a whole stream never makes one.
 */
export function lzmaDecode(
  data: Uint8Array,
  properties: number,
  start: number,
  size: number,
  options: DecodeOptions = {},
): Decoded {
  if (properties < 0 || properties + 5 > data.length || start < 0 || start > data.length) {
    return {
      status: TRUNCATED,
      bytes: new Uint8Array(options.offset ?? 0),
      used: 0,
      message: null,
    };
  }

  return call((x) => {
    const from = Math.min(properties, start);
    const at = input(x, data.subarray(from));
    const status =
      at === 0
        ? NO_MEMORY
        : x.lzmaDecode(
            at + properties - from,
            at + start - from,
            data.length - start,
            clampU32(size),
          );
    return decoded(x, status, options);
  });
}

/**
 * `data` as LZMA, as avmplus' ByteArray writes it: 5 property bytes, the
 * length in 8 bytes, little-endian, and the stream, at level 9 with a 1 MB
 * dictionary, or a smaller one for less data, and no end marker.
 */
export function lzmaEncode(data: Uint8Array): Uint8Array<ArrayBuffer> {
  return call((x) => {
    const at = input(x, data);
    const bytes = at === 0 || x.lzmaEncode(at, data.length) !== DONE ? null : output(x, 0);
    if (bytes === null) {
      throw new RangeError(`no memory to compress ${data.length} bytes`);
    }

    return bytes;
  });
}

/** The module's memory now, for measuring: 0 when no instance is kept. */
export function memoryInUse(): number {
  return kept.memory;
}
