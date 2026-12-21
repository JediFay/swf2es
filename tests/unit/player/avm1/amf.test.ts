// AMF0 of AVM1's values in node: hostile bytes read back fail or end
// quickly, and the writer's remoting values stay bounded however long or
// deep a script makes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_DEPTH,
  MAX_VALUES,
  Reader,
  Writer,
} from "../../../../packages/player/dist/avm1/amf.js";
import { remotingValue } from "../../../../packages/player/dist/avm1/globals/NetConnection.js";
import { avm1 } from "../../../../packages/runtime/dist/index.js";

const rt = new avm1.Runtime();
const realm = rt.realm;
const h = (s: string) => Uint8Array.from(s.split(" ").map((x) => Number.parseInt(x, 16)));
const read = (bytes: Uint8Array) => new Reader(bytes, realm, 8).value();
const none = () => null;

test("primitive writes keep their byte order and canonical doubles across buffer growth", () => {
  const w = new Writer(none, 8, null);
  const prefix = new Uint8Array(61).fill(0xaa);
  w.push(prefix);
  w.u16(0x1234);
  w.u32(0x89abcdef);
  w.double(Number.NaN);
  w.double(-0);
  w.double(Number.NEGATIVE_INFINITY);
  w.string("\u2603");

  assert.deepEqual(
    Buffer.from(w.finish()),
    Buffer.concat([
      prefix,
      h(
        "12 34 89 ab cd ef 7f ff ff ff ff ff ff ff " +
          "00 00 00 00 00 00 00 00 ff f0 00 00 00 00 00 00 02 00 03 e2 98 83",
      ),
    ]),
  );
});

test("nested array counts and references survive growth while their values are written", () => {
  const text = "a".repeat(300);
  const inner = realm.newArray([text, 7], 8);
  const outer = realm.newArray([inner, inner], 8);
  const w = new Writer(none, 8, null, { xmlText: none, first: 0 });
  w.value(outer);

  assert.deepEqual(
    Buffer.from(w.finish()),
    Buffer.concat([
      h("0a 00 00 00 02 0a 00 00 00 02 02 01 2c"),
      Buffer.from(text),
      h("00 40 1c 00 00 00 00 00 00 07 00 01"),
    ]),
  );
});

test("the byte limit includes primitive writes and snapshots own exactly their written bytes", () => {
  const w = new Writer(none, 8, null, null, 70);
  w.push(new Uint8Array(65).fill(0x5a));
  w.u32(0x12345678);
  assert.throws(() => w.u16(1), /AMF0 message too large/);
  assert.equal(w.size, 69);
  w.bytes(0xab);
  assert.throws(() => w.bytes(1), /AMF0 message too large/);
  assert.equal(w.size, 70);

  const first = w.finish();
  assert.equal(first.buffer.byteLength, 70);
  first[0] = 0;
  assert.equal(w.finish()[0], 0x5a);
  assert.deepEqual(first.subarray(65), h("12 34 56 78 ab"));

  const empty = new Writer(none, 8, null, null, 0);
  assert.throws(() => empty.bytes(1), /AMF0 message too large/);
  assert.equal(empty.finish().length, 0);
});

test("UTF-8 name truncation and long string lengths count encoded bytes", () => {
  const text = "\u00e9".repeat(40000);
  const string = new Writer(none, 8, null);
  string.string(text);
  assert.deepEqual(
    Buffer.from(string.finish()),
    Buffer.concat([h("0c 00 01 38 80"), Buffer.from(text)]),
  );
  assert.equal(read(string.finish()), text);

  const name = new Writer(none, 8, null);
  name.name(text);
  assert.deepEqual(
    Buffer.from(name.finish()),
    Buffer.concat([h("ff ff"), Buffer.from(text).subarray(0, 0xffff)]),
  );
});

test("bytes cut short, a marker it does not know and nesting past the bound are refused", () => {
  for (const bytes of [h("00 3f f0"), h("02 00 05 61 62"), h("03 00 01"), h("11"), h("07")]) {
    try {
      const v = read(bytes);
      // A reference to nothing reads as undefined.
      assert.equal(v, undefined);
    } catch (error) {
      assert.ok(error instanceof RangeError, String(error));
    }
  }

  // Strict arrays nested past the bound: refused, not a stack overflow.
  const deep = new Uint8Array((MAX_DEPTH + 10) * 5);
  for (let i = 0; i < MAX_DEPTH + 10; i++) {
    deep.set([0x0a, 0, 0, 0, 1], i * 5);
  }

  assert.throws(() => read(deep), RangeError);
});

test("a count past the bytes ends at their end at once", () => {
  const started = performance.now();
  assert.throws(() => read(h("0a ff ff ff ff 05")), RangeError);
  assert.throws(() => read(h("08 ff ff ff ff 00 01 61 05")), RangeError);
  assert.ok(performance.now() - started < 1000);
});

test("a boolean's byte and a date's timezone must be present", () => {
  assert.throws(() => read(h("01")), RangeError);
  assert.throws(() => read(h("0b 00 00 00 00 00 00 00 00")), RangeError);
  assert.throws(() => read(h("0b 00 00 00 00 00 00 00 00 00")), RangeError);
  assert.equal(read(h("01 00")), false);
  assert.ok(read(h("0b 00 00 00 00 00 00 00 00 00 00")) instanceof avm1.Avm1Object);
});

test("the reader bounds values across an object's entries and nested arrays", () => {
  // Repeated names keep the object small, while each value must still use its budget.
  const entries = new Uint8Array(1 + MAX_VALUES * 4 + 3);
  entries[0] = 0x03;
  for (let i = 0; i < MAX_VALUES; i++) {
    entries.set([0, 1, 97, 0x06], 1 + i * 4);
  }

  entries[entries.length - 1] = 0x09;
  assert.throws(() => read(entries), /AMF0 too many values/);

  const array = new Uint8Array(5);
  array[0] = 0x0a;
  new DataView(array.buffer).setUint32(1, MAX_VALUES);
  assert.throws(() => read(array), /AMF0 too many values/);

  const nested = new Uint8Array(10);
  nested.set([0x0a, 0, 0, 0, 1, 0x0a]);
  new DataView(nested.buffer).setUint32(6, MAX_VALUES - 1);
  assert.throws(() => read(nested), /AMF0 too many values/);
});

test("nested arrays share the writer's budget and keep their emitted counts", () => {
  const inner = realm.newArray([], 8);
  avm1.set(inner, "length", MAX_VALUES, 8);
  const outer = realm.newArray([inner], 8);
  avm1.set(outer, "length", MAX_VALUES, 8);
  const w = new Writer(none, 8, null, { xmlText: none, first: 0 });
  w.value(outer);
  const bytes = Buffer.from(w.finish());
  assert.ok(bytes.length <= MAX_VALUES + 10, String(bytes.length));
  assert.equal(bytes.readUInt32BE(1), 1);
  assert.equal(bytes.readUInt32BE(6), MAX_VALUES - 2);
});

test("properties spend the remaining writer budget, including getters written as undefined", () => {
  const array = realm.newArray([], 8);
  avm1.set(array, "length", MAX_VALUES - 3, 8);
  const o = realm.newObject(8);
  for (const key of ["a", "b", "c"]) {
    o.add(key, undefined, 0).get = realm.method(() => assert.fail("getter called"));
  }

  const w = new Writer(none, 8, null, { xmlText: none, first: 0 });
  w.value(array);
  const before = w.size;
  w.properties(o);
  const bytes = Buffer.from(w.finish().subarray(before));
  assert.equal(bytes.length, 8);
  assert.equal(bytes[3], 0x06);
  assert.equal(bytes[7], 0x06);
});

test("the writer's depth limit alone produces a value the reader accepts", () => {
  let deep = realm.newObject(8);
  for (let i = 0; i < MAX_DEPTH + 10; i++) {
    const outer = realm.newObject(8);
    avm1.set(outer, "next", deep, 8);
    deep = outer;
  }

  const w = new Writer(none, 8, null, { xmlText: none, first: 0 });
  w.value(deep);
  assert.doesNotThrow(() => read(Buffer.from(w.finish())));
  assert.doesNotThrow(() => read(remotingValue([deep], none, 8, none, 1)));
});

test("the implicit call argument array shares the value budget with its arguments", () => {
  const array = realm.newArray([], 8);
  avm1.set(array, "length", MAX_VALUES, 8);
  const bytes = remotingValue([array, true], none, 8, none, 1);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(1), 1);
  assert.equal(view.getUint32(6), MAX_VALUES - 2);
});

test("a remoting value's huge length and deep nesting are written bounded, a cycle as a reference", () => {
  const a = realm.newArray([], 8);
  avm1.set(a, "length", 2147483647, 8);
  let deep = realm.newObject(8);
  for (let i = 0; i < 5000; i++) {
    const outer = realm.newObject(8);
    avm1.set(outer, "next", deep, 8);
    deep = outer;
  }

  const w = new Writer(none, 8, null, { xmlText: none, first: 1 });
  w.value(a);
  w.value(deep);
  assert.ok(w.size < 1.1 * 2 ** 20, String(w.size));

  const cyc = realm.newArray([1], 8);
  avm1.set(cyc, "1", cyc, 8);
  const c = new Writer(none, 8, null, { xmlText: none, first: 1 });
  c.value(cyc);
  const out = Buffer.from(c.finish()).toString("hex");
  assert.equal(out, "0a00000002003ff0000000000000070001");
});

test("a typed object's alias is read with no class to look it up, and the value after it is whole", () => {
  // 10, the alias "A", one property, the end; then a string.
  const typed = h("10 00 01 41 00 01 78 00 3f f0 00 00 00 00 00 00 00 00 09");
  const reader = new Reader(Uint8Array.from([...typed, ...h("02 00 01 7a")]), realm, 8);
  const o = reader.value() as avm1.Avm1Object;

  assert.equal(avm1.get(o, "x", 8), 1);
  assert.equal(reader.value(), "z");
});

test("an XML object a call writes takes a place among its references below an object alone, as Flash's", () => {
  // Flash Player 32's LocalConnection: an XML argument, or one in an array of arguments, takes
  // no place, one below an object does; from 1 here, the array of arguments 1. Written with
  // the XML a property, the object after it is 3 and the second sight of it a reference to 3.
  const xml = new avm1.Avm1Object(realm.objectProto);
  const other = new avm1.Avm1Object(realm.objectProto);
  const xmlText = (o: avm1.Avm1Object) => (o === xml ? "<a />" : null);
  const written = (v: avm1.Value) => {
    const w = new Writer(none, 8, null, { xmlText, first: 1 });
    w.value(v);
    return Buffer.from(w.finish());
  };

  assert.deepEqual(
    written(realm.newArray([xml, other, other], 8)),
    Buffer.from(h("0a 00 00 00 03 0f 00 00 00 05 3c 61 20 2f 3e 03 00 00 09 07 00 02")),
  );
  const holder = realm.newObject(8);
  holder.define("x", xml, 0);
  holder.define("a", other, 0);
  holder.define("b", other, 0);
  assert.deepEqual(
    written(holder),
    Buffer.from(
      h(
        "03 00 01 78 0f 00 00 00 05 3c 61 20 2f 3e 00 01 61 03 00 00 09 " +
          "00 01 62 07 00 03 00 00 09",
      ),
    ),
  );
});
