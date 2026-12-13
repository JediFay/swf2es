import assert from "node:assert/strict";
import { test } from "node:test";
import { avm2 } from "@swf2es/runtime";
import { FloatVector } from "../../../packages/runtime/dist/avm2/natives/float-vector.js";
import { vectorNatives } from "../../../packages/runtime/dist/avm2/natives/vector.js";

test("float vector buffers round values, retain capacity, and clear regrown elements", () => {
  const a = new FloatVector(4);
  a.data.set([0.1, -0, NaN, Infinity]);
  assert.equal(a.data[0], Math.fround(0.1));
  assert.ok(Object.is(a.data[1], -0));
  assert.ok(Number.isNaN(a.data[2]));
  assert.equal(a.data[3], Infinity);
  const first = a.data;
  a.length = 1;
  a.length = 4;
  assert.equal(a.data, first);
  assert.deepEqual(Array.from(a.data), [Math.fround(0.1), 0, 0, 0]);
  a.push(0.2);
  const grown = a.data;
  assert.notEqual(grown, first);
  a.push(0.3);
  assert.equal(a.data, grown);
  assert.equal(a.length, 6);
  a.length = 0;
  assert.equal(a.data.byteLength, 0);
  a.length = 4;
  assert.deepEqual(Array.from(a.data.subarray(0, a.length)), [0, 0, 0, 0]);
});

test("float vector mutations agree with a rounded array through repeated growth and shrinkage", () => {
  const a = new FloatVector();
  const expected: number[] = [];
  let seed = 27;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let i = 0; i < 2000; i++) {
    const value = Math.fround((next() | 0) / 12345);
    switch (next() % 7) {
      case 0:
        assert.equal(a.push(value), expected.push(value));
        break;
      case 1:
        assert.equal(a.pop(), expected.pop());
        break;
      case 2:
        assert.equal(a.unshift(value), expected.unshift(value));
        break;
      case 3:
        assert.equal(a.shift(), expected.shift());
        break;
      case 4: {
        const start = (next() % 30) - 15;
        const count = next() % 4;
        assert.deepEqual(a.splice(start, count, value), expected.splice(start, count, value));
        break;
      }
      case 5: {
        const length = next() % 30;
        while (expected.length < length) {
          expected.push(0);
        }

        expected.length = length;
        a.length = length;
        break;
      }
      default:
        a.reverse();
        expected.reverse();
        break;
    }

    assert.equal(a.length, expected.length, `length at ${i}`);
    assert.deepEqual(Array.from(a.data.subarray(0, a.length)), expected, `elements at ${i}`);
  }
});

test("FloatVector.resizeSplice and Vector._spliceHelper handle large inserts safely", () => {
  const fv = new FloatVector();
  for (const n of [1, 2, 3, 4]) {
    fv.push(n);
  }

  // The room keeps what the move leaves in it, as avmshell's: the old
  // elements where they were, 0 past the old length.
  fv.resizeSplice(1, 2, 150_000);
  assert.equal(fv.length, 150_002);
  assert.deepEqual(Array.from(fv.data.subarray(0, 5)), [1, 2, 3, 4, 0]);
  assert.equal(fv.data[149_998], 0);
  assert.deepEqual(Array.from(fv.data.subarray(149_999, 150_002)), [2, 3, 4]);

  // Exercise Vector$int::_spliceHelper across same-size, small, delete and 150k inserts.
  const rt = new avm2.Runtime(() => ({}), {});
  const spliceHelper =
    vectorNatives["__AS3__.vec::Vector$int#__AS3__.vec:Vector$int::_spliceHelper"](rt);
  const vec = {
    $a: [10, 20, 30, 40],
    $traits: {
      cls: { $fill: 0, $convert: (_r: avm2.Runtime, _c: unknown, v: unknown) => Number(v) | 0 },
    },
  };
  spliceHelper.call(vec as unknown as avm2.AsObject, 1, 1, 1, { $a: [25] }, 0);
  assert.deepEqual(vec.$a, [10, 25, 30, 40]);
  spliceHelper.call(vec as unknown as avm2.AsObject, 1, 1, 0, { $a: [15] }, 0);
  assert.deepEqual(vec.$a, [10, 15, 25, 30, 40]);
  spliceHelper.call(vec as unknown as avm2.AsObject, 1, 0, 1, { $a: [] }, 0);
  assert.deepEqual(vec.$a, [10, 25, 30, 40]);

  const incoming = { $a: Array.from({ length: 150_000 }, (_, i) => i + 1) };
  spliceHelper.call(vec as unknown as avm2.AsObject, 1, 150_000, 2, incoming, 0);
  assert.equal(vec.$a.length, 150_002);
  assert.equal(vec.$a[0], 10);
  assert.equal(vec.$a[1], 1);
  assert.equal(vec.$a[150_000], 150_000);
  assert.equal(vec.$a[150_001], 40);

  // Shrinking via _spliceHelper also preserves surrounding elements.
  spliceHelper.call(vec as unknown as avm2.AsObject, 1, 1, 150_000, { $a: [99] }, 0);
  assert.deepEqual(vec.$a, [10, 99, 40]);

  // A conversion that throws leaves the room as avmshell does: numbers
  // where they were, objects cleared where the move left them.
  const throwing = { $a: Array.from({ length: 2000 }, (_, i) => (i === 1 ? "throw" : i)) };
  const convert = (_r: avm2.Runtime, _c: unknown, v: unknown) => {
    if (v === "throw") {
      throw new Error("conversion");
    }

    return v;
  };
  const ints = { $a: [1, 2, 3, 4], $traits: { cls: { $fill: 0, $convert: convert } } };
  assert.throws(() => spliceHelper.call(ints as unknown as avm2.AsObject, 1, 2000, 1, throwing, 0));
  assert.equal(ints.$a.length, 2003);
  assert.deepEqual(ints.$a.slice(0, 5), [1, 0, 3, 4, 0]);
  assert.deepEqual(ints.$a.slice(2000), [2, 3, 4]);

  const objectHelper =
    vectorNatives["__AS3__.vec::Vector$object#__AS3__.vec:Vector$object::_spliceHelper"](rt);
  const objects = {
    $a: ["a", "b", "c", "d"],
    $traits: { cls: { $fill: null, $convert: convert } },
  };
  assert.throws(() =>
    objectHelper.call(objects as unknown as avm2.AsObject, 1, 2000, 1, throwing, 0),
  );
  assert.equal(objects.$a.length, 2003);
  assert.deepEqual(objects.$a.slice(0, 5), ["a", 0, null, null, null]);
  assert.deepEqual(objects.$a.slice(2000), ["b", "c", "d"]);

  // unshift makes its room the same way, moved by hand past 1024 items.
  const unshift =
    vectorNatives["__AS3__.vec::Vector$int#http://adobe.com/AS3/2006/builtin::unshift"](rt);
  const shifted = {
    $a: Array.from({ length: 3000 }, (_, i) => i + 1),
    $traits: { cls: { $fill: 0, $convert: convert } },
  };
  assert.throws(() => unshift.call(shifted as unknown as avm2.AsObject, ...throwing.$a));
  assert.equal(shifted.$a.length, 5000);
  assert.deepEqual(shifted.$a.slice(0, 3), [0, 2, 3]);
  assert.deepEqual(shifted.$a.slice(2000, 2003), [1, 2, 3]);
  assert.equal(shifted.$a[4999], 3000);
});
