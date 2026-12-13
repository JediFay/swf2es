// A ByteArray given a codec's output: a whole buffer taken as it is, a view
// of part of one copied, so that the ByteArray's DataView and the domain
// memory's, both over its buffer from offset 0, read its bytes.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  byteArrayNatives,
  replaceBytes,
} from "../../../packages/runtime/dist/avm2/natives/bytearray.js";
import { Bytes } from "../../../packages/runtime/dist/avm2/natives/bytes.js";
import type { Runtime } from "../../../packages/runtime/dist/avm2/runtime.js";

function runtime(): Runtime {
  const memory = new DataView(new ArrayBuffer(1024));
  return {
    defaultObjectEncoding: 3,
    toUint: (value: number) => value >>> 0,
    error: (cls: string, id: number) => new Error(`${cls} ${id}`),
    memory,
    memoryLength: memory.byteLength,
  } as unknown as Runtime;
}

function counting(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = i + 1;
  }

  return bytes;
}

test("a codec's whole buffer becomes the ByteArray's own", () => {
  const b = new Bytes(runtime(), {});
  const out = counting(8);
  replaceBytes(b, out, 8);
  assert.equal(b.buffer, out);
  assert.equal(b.length, 8);
  assert.equal(b.position, 8);
  assert.equal(b.view.getUint32(4), 0x05060708);
});

test("a view of part of a buffer is copied into one of its own", () => {
  for (const [begin, end] of [
    [4, 12],
    [0, 8],
    [8, 16],
  ]) {
    const b = new Bytes(runtime(), {});
    const backing = counting(16);
    const out = backing.subarray(begin, end);
    replaceBytes(b, out, 3);
    assert.notEqual(b.buffer.buffer, backing.buffer);
    assert.equal(b.buffer.byteOffset, 0);
    assert.equal(b.buffer.buffer.byteLength, 8);
    assert.deepEqual([...b.buffer], [...out]);
    assert.equal(b.length, 8);
    assert.equal(b.position, 3);
    assert.equal(b.view.getUint8(0), begin + 1);
    assert.equal(b.view.getUint32(4), new DataView(out.buffer, out.byteOffset).getUint32(4));

    backing.fill(0);
    assert.equal(b.buffer[0], begin + 1);
  }
});

test("the domain memory reads a copied view's bytes from its start", () => {
  const rt = runtime();
  const b = new Bytes(rt, {});
  b.subscribed = true;
  const backing = counting(2048);
  replaceBytes(b, backing.subarray(300, 1324), 0);
  assert.equal(rt.memory.byteLength, 1024);
  assert.equal(rt.memory.byteOffset, 0);
  assert.equal(rt.memory.buffer, b.buffer.buffer);
  assert.equal(rt.memory.getUint8(0), 301 & 255);
  assert.equal(rt.memory.getUint8(1023), 1324 & 255);
});

test("ByteArray copies preserve unaligned ranges, including overlapping views", () => {
  const rt = runtime();
  const natives = byteArrayNatives(rt);
  const read = natives["flash.utils::ByteArray#readBytes"](rt);
  const write = natives["flash.utils::ByteArray#writeBytes"](rt);

  for (const op of [read, write]) {
    for (const start of [null, 0, 6]) {
      for (let count = 1; count <= 81; count++) {
        const from = new Bytes(rt, {});
        const to = new Bytes(rt, {});
        from.littleEndian = true;
        const data = counting(100);
        from.wrap(data.subarray(4));
        to.wrap(start === null ? new Uint8Array(100) : data.subarray(start));
        const expected = to.buffer.slice();
        expected.set(from.buffer.slice(1, 1 + count), 3);

        if (op === read) {
          from.position = 1;
          read.call({ $bytes: from }, { $bytes: to }, 3, count);
          assert.deepEqual([from.position, to.position], [1 + count, 0]);
        } else {
          to.position = 3;
          write.call({ $bytes: to }, { $bytes: from }, 1, count);
          assert.deepEqual([from.position, to.position], [0, 3 + count]);
        }

        assert.deepEqual(to.buffer, expected);
      }
    }
  }
});

test("setBuffer keeps a slice's origin in word copies and domain memory", () => {
  const rt = runtime();
  const write = byteArrayNatives(rt)["flash.utils::ByteArray#writeBytes"](rt);
  const from = new Bytes(rt, {});
  const to = new Bytes(rt, {});
  const target = new Uint8Array(1100);
  const source = counting(1100);
  from.setBuffer(source.subarray(5, 1029));
  to.setBuffer(target.subarray(9, 1033));
  from.length = to.length = 1024;
  write.call({ $bytes: to }, { $bytes: from }, 1, 40);
  assert.deepEqual(target.subarray(9, 49), source.subarray(6, 46));
  assert.equal(target[8], 0);
  assert.equal(to.view.byteLength, 1024);
  to.subscribe(true);
  to.notify();
  assert.equal(rt.memory.getUint8(0), source[6]);
  to.setBuffer(target.subarray(10, 1034));
  to.notify();
  assert.equal(rt.memory.getUint8(0), source[7]);
});

test("copies between wrappers for the same shared storage preserve overlapping bytes", () => {
  const rt = runtime();
  const write = byteArrayNatives(rt)["flash.utils::ByteArray#writeBytes"](rt);
  for (const count of [1, 15, 20, 31, 32, 40, 80]) {
    const from = new Bytes(rt, {});
    const to = new Bytes(rt, {});
    const memory = new SharedArrayBuffer(100);
    from.wrap(new Uint8Array(memory));
    to.wrap(new Uint8Array(structuredClone(memory)));
    from.buffer.set(counting(100));
    to.position = 4;
    write.call({ $bytes: to }, { $bytes: from }, 0, count);
    assert.deepEqual(to.buffer.slice(4, 4 + count), counting(count));
  }
});
