// A SWF's movie header and its tags, as the SWF file format specification
// (version 19) lays them out: after the 8-byte file header and the body's
// decompression, the frame size as a RECT, the frame rate as 8.8 fixed
// point, the frame count, then tags to an End tag or the body's end.
import { decompressSwf, decompressSwfPrefix } from "./compression.js";
import {
  DefineButton,
  DefineButton2,
  DefineEditText,
  DefineSound,
  DefineSprite,
  End,
  FileAttributes,
  ImportAssets,
  ImportAssets2,
  SetBackgroundColor,
  SoundStreamHead,
  SoundStreamHead2,
} from "./tags.js";

export type SwfCompression = "none" | "zlib" | "lzma";

export interface SwfHeader {
  compression: SwfCompression;
  /** SWF version byte (e.g. 10 for Flash Player 10). */
  version: number;
  /** Uncompressed length of the whole file, header included. */
  fileLength: number;
}

/** A rectangle in twips (1/20 pixel), as a RECT holds one. */
export interface Rect {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

/** A tag: its code, and where its body is in the decompressed file. */
export interface Tag {
  code: number;
  /** Offset of the body in the decompressed file, after the tag's header. */
  offset: number;
  length: number;
  /** Whether the header was the long form, which Flash requires of a bitmap tag. */
  long: boolean;
}

export interface Swf {
  header: SwfHeader;
  /** The whole file, decompressed, header included; tags' offsets are into it. */
  bytes: Uint8Array;
  frameSize: Rect;
  /** Frames per second: the 8.8 fixed-point value as a number. */
  frameRate: number;
  frameCount: number;
  tags: Tag[];
  /** Whether the tags ran past the end of the file, and were cut there. */
  truncated: boolean;
}

const SIGNATURES: Record<string, SwfCompression> = { FWS: "none", CWS: "zlib", ZWS: "lzma" };

/** Read the 8-byte header every SWF starts with. */
export function readSwfHeader(bytes: Uint8Array): SwfHeader {
  if (bytes.length < 8) {
    throw new RangeError(`SWF header needs 8 bytes, got ${bytes.length}`);
  }

  const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
  const compression = SIGNATURES[signature];
  if (!compression) {
    throw new TypeError(`Not a SWF file (signature ${JSON.stringify(signature)})`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { compression, version: bytes[3], fileLength: view.getUint32(4, true) };
}

/** Reads bits and bytes of a SWF body, bits most significant first, as the format packs them. */
export class SwfReader {
  private bit = 0;
  private byte = 0;

  constructor(
    readonly bytes: Uint8Array,
    public pos = 0,
    readonly end = bytes.length,
  ) {}

  /** Past the end: every read after it gives 0. */
  get overrun(): boolean {
    return this.pos > this.end;
  }

  align(): void {
    this.bit = 0;
  }

  ub(n: number): number {
    if (n <= 0) {
      return 0;
    }

    if (n <= this.bit) {
      this.bit -= n;
      return (this.byte >>> this.bit) & ((1 << n) - 1);
    }

    const bytes = this.bytes;
    const end = this.end;
    let pos = this.pos;
    let v = this.bit > 0 ? this.byte & ((1 << this.bit) - 1) : 0;
    let rem = n - this.bit;

    if (n <= 32) {
      while (rem >= 8) {
        v = (v << 8) | (pos < end ? bytes[pos] : 0);
        pos++;
        rem -= 8;
      }

      if (rem > 0) {
        const next = pos < end ? bytes[pos] : 0;
        pos++;
        const bit = 8 - rem;
        this.byte = next;
        this.bit = bit;
        this.pos = pos;
        return ((v << rem) | (next >>> bit)) >>> 0;
      }

      this.bit = 0;
      this.pos = pos;
      return v >>> 0;
    }

    while (rem >= 8) {
      v = v * 256 + (pos < end ? bytes[pos] : 0);
      pos++;
      rem -= 8;
    }

    if (rem > 0) {
      const next = pos < end ? bytes[pos] : 0;
      pos++;
      const bit = 8 - rem;
      this.byte = next;
      this.bit = bit;
      this.pos = pos;
      return v * (1 << rem) + (next >>> bit);
    }

    this.bit = 0;
    this.pos = pos;
    return v;
  }

  /** Advance past `n` bits without decoding them, keeping `pos` and `overrun` exact. */
  skipBits(n: number): void {
    if (n <= 0) {
      return;
    }

    if (n <= this.bit) {
      this.bit -= n;
      return;
    }

    const rem = n - this.bit;
    const tail = rem & 7;
    this.pos += rem >>> 3;
    if (tail > 0) {
      this.byte = this.pos < this.end ? this.bytes[this.pos] : 0;
      this.pos++;
      this.bit = 8 - tail;
    } else {
      this.bit = 0;
    }
  }

  sb(n: number): number {
    if (n > 0 && n <= 32 && n === (n | 0)) {
      const shift = 32 - n;
      return (this.ub(n) << shift) >> shift;
    }

    if (n === 0) {
      return 0;
    }

    const v = this.ub(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  }

  u8(): number {
    this.align();
    const v = this.pos < this.end ? this.bytes[this.pos] : 0;
    this.pos++;
    return v;
  }

  u16(): number {
    return this.u8() | (this.u8() << 8);
  }

  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }

  s16(): number {
    return (this.u16() << 16) >> 16;
  }

  rect(): Rect {
    this.align();
    const n = this.ub(5);
    const rect = { xMin: this.sb(n), xMax: this.sb(n), yMin: this.sb(n), yMax: this.sb(n) };
    this.align();
    return rect;
  }
}

/** A SWF's header and tags, its body decompressed. */
export function readSwf(file: Uint8Array): Swf {
  const header = readSwfHeader(file);
  const bytes = decompressSwf(file);
  const r = new SwfReader(bytes, 8);
  const frameSize = r.rect();
  const frameRate = r.u16() / 256;
  const frameCount = r.u16();
  const { tags, truncated } = readTags(bytes, r.pos, bytes.length);
  return { header, bytes, frameSize, frameRate, frameCount, tags, truncated };
}

/** The tags from `start` to an End tag or `end`, as a sprite's or the file's. */
export function readTags(
  bytes: Uint8Array,
  start: number,
  end: number,
): { tags: Tag[]; truncated: boolean } {
  const tags: Tag[] = [];
  const r = new SwfReader(bytes, start, end);
  while (r.pos + 2 <= end) {
    const codeAndLength = r.u16();
    const code = codeAndLength >> 6;
    let length = codeAndLength & 0x3f;
    const long = length === 0x3f;
    if (long) {
      length = r.u32();
    }

    if (r.pos + length > end) {
      tags.push({ code, offset: r.pos, length: Math.max(0, end - r.pos), long });
      return { tags, truncated: true };
    }

    tags.push({ code, offset: r.pos, length, long });
    r.pos += length;
    if (code === End) {
      break;
    }
  }

  return { tags, truncated: false };
}

/** The background colour SetBackgroundColor sets, 0xRRGGBB, or white without one. */
export function backgroundColor(swf: Swf): number {
  const tag = swf.tags.find((t) => t.code === SetBackgroundColor);
  if (!tag || tag.length < 3) {
    return 0xffffff;
  }

  const b = swf.bytes;
  return (b[tag.offset] << 16) | (b[tag.offset + 1] << 8) | b[tag.offset + 2];
}

/**
 * The flags of a SWF file's FileAttributes, from the start of the file
 * alone, as Flash Player reads them, FileAttributes being the first tag:
 * 0 for a SWF whose first tag is another. For a host that must not
 * decompress the whole of a SWF it does not trust, as a desktop shell
 * choosing a local SWF's sandbox; ActionScript3 is 0x08, UseNetwork 0x01.
 */
export function fileAttributes(file: Uint8Array): number {
  // The header's rect is 17 bytes at most, then the rate, count, and a long tag header.
  const bytes = decompressSwfPrefix(file, 64);
  try {
    const r = new SwfReader(bytes, 8);
    r.rect();
    r.u16();
    r.u16();
    const head = r.u16();
    if (head >> 6 !== FileAttributes) {
      return 0;
    }

    if ((head & 0x3f) === 0x3f) {
      r.u32();
    }

    return r.u8();
  } catch {
    return 0;
  }
}

/** Whether FileAttributes marks the SWF as ActionScript 3; without the bit it is an AVM1 movie. */
export function isAs3(swf: Swf): boolean {
  const tag = swf.tags.find((t) => t.code === FileAttributes);
  return !!tag && tag.length >= 1 && (swf.bytes[tag.offset] & 0x08) !== 0;
}

/**
 * Whether the SWF defines what the pointer or the keys reach with no script
 * of its own: a button, which shows its over and down states, or a text
 * field, which may be selected or typed in. Flash plays such a SWF's
 * buttons and fields as any other's, so a host gives it the VM that takes
 * input even when it has no code to run.
 */
export function definesInput(swf: Swf): boolean {
  return swf.tags.some(
    (t) => t.code === DefineButton || t.code === DefineButton2 || t.code === DefineEditText,
  );
}

/**
 * Whether the SWF imports from another (ImportAssets or ImportAssets2): a
 * host gives such a SWF its VM, as what it imports may have code.
 */
export function definesImports(swf: Swf): boolean {
  return swf.tags.some((t) => t.code === ImportAssets || t.code === ImportAssets2);
}

/**
 * Whether the SWF has a sound of its own to play: a DefineSound, which a
 * frame or a button starts, or a stream's head, on the main timeline or a
 * sprite's. A host gives such a SWF the VM that plays its sounds even when
 * it has no code to run.
 */
export function definesSound(swf: Swf): boolean {
  for (const t of swf.tags) {
    if (t.code === DefineSound || t.code === SoundStreamHead || t.code === SoundStreamHead2) {
      return true;
    }

    // A sprite's tags follow its id and frame count.
    if (t.code === DefineSprite && t.length > 4) {
      const inner = readTags(swf.bytes, t.offset + 4, t.offset + t.length).tags;
      if (inner.some((i) => i.code === SoundStreamHead || i.code === SoundStreamHead2)) {
        return true;
      }
    }
  }

  return false;
}
