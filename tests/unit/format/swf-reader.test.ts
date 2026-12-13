import assert from "node:assert/strict";
import { test } from "node:test";
import { SwfReader } from "@swf2es/format";
import { BitWriter } from "../../swf-writer.ts";

test("signed fields preserve both limits at every width and bit offset", () => {
  for (let width = 1; width <= 32; width++) {
    const min = -(2 ** (width - 1));
    const max = 2 ** (width - 1) - 1;

    for (let offset = 0; offset < 8; offset++) {
      const values = [0, min, max, -1];
      const writer = new BitWriter().ub(offset, 0);

      for (const value of values) {
        writer.sb(width, value);
      }

      writer.ub(5, 0b10101);
      const reader = new SwfReader(writer.done());
      reader.ub(offset);

      for (const value of values) {
        assert.equal(reader.sb(width), value, `${width} bits at offset ${offset}`);
      }

      assert.equal(reader.ub(5), 0b10101);
      assert.equal(reader.overrun, false);
    }
  }
});

test("signed fields match numeric decoding on random and truncated reads", () => {
  let state = 1;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };

  for (let trial = 0; trial < 200; trial++) {
    const bytes = Uint8Array.from({ length: random() % 100 }, () => random() >>> 24);
    const end = random() % (bytes.length + 1);
    const reader = new SwfReader(bytes, 0, end);
    const reference = new SwfReader(bytes, 0, end);

    for (let field = 0; field < 200; field++) {
      const width = random() % 33;
      const unsigned = reference.ub(width);
      const expected = unsigned >= 2 ** (width - 1) ? unsigned - 2 ** width : unsigned;
      assert.equal(reader.sb(width), expected, `trial ${trial}, field ${field}, width ${width}`);
      assert.equal(reader.pos, reference.pos);
      assert.equal(reader.overrun, reference.overrun);
      if (random() % 5 === 0) {
        reader.align();
        reference.align();
      }
    }
  }
});

test("zero-width fields consume nothing and wider fields retain their range", () => {
  const writer = new BitWriter()
    .ub(3, 0b101)
    .sb(33, -(2 ** 32))
    .sb(40, 2 ** 38);
  const reader = new SwfReader(writer.done());
  assert.equal(reader.ub(1), 1);
  const pos = reader.pos;
  assert.equal(reader.sb(0), 0);
  assert.equal(reader.pos, pos);
  assert.equal(reader.ub(2), 0b01);
  assert.equal(reader.sb(33), -(2 ** 32));
  assert.equal(reader.sb(40), 2 ** 38);
});

/** Reference bit-by-bit reader matching the original SwfReader semantics. */
class BitByBitReader {
  private bit = 0;
  private byte = 0;
  pos: number;
  private readonly bytes: Uint8Array;
  private readonly end: number;

  constructor(bytes: Uint8Array, pos = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = pos;
    this.end = end;
  }

  get overrun(): boolean {
    return this.pos > this.end;
  }

  align(): void {
    this.bit = 0;
  }

  ub(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (this.bit === 0) {
        this.byte = this.pos < this.end ? this.bytes[this.pos] : 0;
        this.pos++;
        this.bit = 8;
      }

      this.bit--;
      v = v * 2 + ((this.byte >> this.bit) & 1);
    }

    return v;
  }

  sb(n: number): number {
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
}

test("multi-bit ub, sb and skipBits match bit-by-bit reads across positions and overrun", () => {
  let state = 0x9e3779b9;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };

  for (let trial = 0; trial < 400; trial++) {
    const length = random() % 80;
    const bytes = Uint8Array.from({ length }, () => random() >>> 24);
    const start = random() % (length + 3);
    const end = random() % (length + 1);
    const reader = new SwfReader(bytes, start, end);
    const reference = new BitByBitReader(bytes, start, end);

    for (let op = 0; op < 120; op++) {
      const kind = random() % 10;
      if (kind < 4) {
        const width = random() % 33;
        assert.equal(reader.ub(width), reference.ub(width), `ub(${width}) trial ${trial} op ${op}`);
      } else if (kind < 7) {
        const width = random() % 33;
        assert.equal(reader.sb(width), reference.sb(width), `sb(${width}) trial ${trial} op ${op}`);
      } else if (kind === 7) {
        const width = random() % 129;
        reader.skipBits(width);
        reference.ub(width);
      } else if (kind === 8) {
        assert.equal(reader.u8(), reference.u8(), `u8() trial ${trial} op ${op}`);
      } else {
        reader.align();
        reference.align();
      }

      assert.equal(reader.pos, reference.pos, `pos trial ${trial} op ${op}`);
      assert.equal(reader.overrun, reference.overrun, `overrun trial ${trial} op ${op}`);
    }
  }
});
