// abcReferences: the qualified names an ABC's constant pool may refer to,
// from QNames in a package and from Multinames, once for each package in
// their sets, in Flash's layout and in AIR's, whose floats come after the
// doubles; and what an ABC cut short still names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { abcReferences } from "@swf2es/format";

const u30 = (n: number): number[] => {
  const out: number[] = [];
  do {
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>>= 7;
  } while (n > 0);

  return out;
};
const string = (s: string) => [...u30(s.length), ...new TextEncoder().encode(s)];

/** An ABC of `minor` (major 47) whose pools name flash.desktop::NativeApplication by QName and Shape by Multiname. */
function abc(minor: number): Uint8Array {
  return Uint8Array.from([
    minor,
    0,
    47,
    0,
    ...u30(2), // ints: one
    ...u30(5),
    ...u30(0), // uints: none
    ...u30(2), // doubles: one
    ...[0, 0, 0, 0, 0, 0, 0xf0, 0x3f],
    ...(minor >= 16 ? [...u30(2), 0, 0, 0x80, 0x3f] : []), // AIR's floats: one
    ...u30(6), // strings
    ...string("flash.desktop"),
    ...string("NativeApplication"),
    ...string("flash.display"),
    ...string("Shape"),
    ...string("private"),
    ...u30(4), // namespaces: two packages and a private one
    0x16,
    ...u30(1),
    0x16,
    ...u30(3),
    0x05,
    ...u30(5),
    ...u30(2), // namespace sets: the private one and flash.display
    ...u30(2),
    ...u30(3),
    ...u30(2),
    ...u30(4), // multinames
    0x07,
    ...u30(1),
    ...u30(2),
    0x09,
    ...u30(4),
    ...u30(1),
    0x07,
    ...u30(3),
    ...u30(2),
  ]);
}

test("an ABC's QNames and Multinames name their packages' definitions", () => {
  for (const minor of [12, 16]) {
    assert.deepEqual([...abcReferences(abc(minor))].sort(), [
      "flash.desktop::NativeApplication",
      "flash.display::Shape",
    ]);
  }
});

test("an ABC cut short names what came before the cut", () => {
  const whole = abc(16);
  assert.deepEqual(
    [...abcReferences(whole.subarray(0, whole.length - 3))],
    ["flash.desktop::NativeApplication", "flash.display::Shape"],
  );
  assert.deepEqual([...abcReferences(whole.subarray(0, 10))], []);
});

test("abcReferences with a wanted set stops early and caps unbounded expansion", () => {
  const enc = new TextEncoder();
  const str = (s: string) => {
    const b = enc.encode(s);
    return [...u30(b.length), ...b];
  };
  const nsCount = 500;
  const mnCount = 1000;
  const bytes: number[] = [
    16,
    0,
    46,
    0,
    ...u30(0),
    ...u30(0),
    ...u30(0),
    ...u30(nsCount + 2),
    ...str("target"),
  ];
  for (let i = 0; i < nsCount; i++) {
    bytes.push(...str(`pkg${i}`));
  }

  // Namespaces: 1..nsCount are pkg0..pkg{nsCount-1}.
  bytes.push(...u30(nsCount + 1));
  for (let i = 0; i < nsCount; i++) {
    bytes.push(0x16, ...u30(i + 2));
  }

  // One namespace set containing all nsCount namespaces.
  bytes.push(...u30(2), ...u30(nsCount));
  for (let i = 0; i < nsCount; i++) {
    bytes.push(...u30(i + 1));
  }

  // mnCount multinames all referencing that large set.
  bytes.push(...u30(mnCount + 1));
  for (let i = 0; i < mnCount; i++) {
    bytes.push(0x09, ...u30(1), ...u30(1));
  }

  const data = Uint8Array.from(bytes);
  const hit = abcReferences(data, new Set(["pkg42::target"]));
  const miss = abcReferences(data, new Set(["other::Missing"]));
  const all = abcReferences(data);
  assert.deepEqual([...hit], ["pkg42::target"]);
  assert.deepEqual([...miss], []);
  assert.equal(all.size, nsCount);

  // Without `wanted`, distinct multiname x namespace expansion stops at the 262,144-pair cap.
  const capNs = 600;
  const capNames = 500;
  const cappedBytes: number[] = [
    16,
    0,
    46,
    0,
    ...u30(0),
    ...u30(0),
    ...u30(0),
    ...u30(capNs + capNames + 1),
  ];
  for (let i = 0; i < capNs; i++) {
    cappedBytes.push(...str(`p${i}`));
  }

  for (let i = 0; i < capNames; i++) {
    cappedBytes.push(...str(`n${i}`));
  }

  cappedBytes.push(...u30(capNs + 1));
  for (let i = 0; i < capNs; i++) {
    cappedBytes.push(0x16, ...u30(i + 1));
  }

  cappedBytes.push(...u30(2), ...u30(capNs));
  for (let i = 0; i < capNs; i++) {
    cappedBytes.push(...u30(i + 1));
  }

  cappedBytes.push(...u30(capNames + 1));
  for (let i = 0; i < capNames; i++) {
    cappedBytes.push(0x09, ...u30(capNs + i + 1), ...u30(1));
  }

  assert.equal(abcReferences(Uint8Array.from(cappedBytes)).size, 262_144);
});
