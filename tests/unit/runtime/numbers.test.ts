// numberToString writes a number with JavaScript's String where that gives
// avmplus' text, and with the port of avmplus' D2A elsewhere: the two must
// never differ, nor may toFixed, toPrecision and toExponential, which take
// JavaScript's methods where they agree. Seeded samples from where numbers come from in SWFs, and
// from everywhere doubles reach.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  numberToExponential,
  numberToFixed,
  numberToPrecision,
} from "../../../packages/runtime/dist/avm2/natives/number.js";
import {
  numberReadBack,
  numberToString,
  stringToNumber,
} from "../../../packages/runtime/dist/avm2/number-strings.js";
import {
  convertDoubleToString,
  DTOSTR_EXPONENTIAL,
  DTOSTR_FIXED,
  DTOSTR_PRECISION,
} from "../../../packages/runtime/dist/avm2/numbers.js";

let seed = 1;
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 4294967296;
};

const bits = new DataView(new ArrayBuffer(8));
const anyDouble = () => {
  bits.setUint32(0, (random() * 4294967296) >>> 0);
  bits.setUint32(4, (random() * 4294967296) >>> 0);
  return bits.getFloat64(0);
};

const samples: (() => number)[] = [
  // Decimals as scripts write them, and what arithmetic makes of them.
  () => Math.round(random() * 1e6) / 10 ** Math.floor(random() * 8),
  () => 0.1 * Math.floor(random() * 1000),
  () => random() * 10 ** (Math.floor(random() * 30) - 8),
  () => 1 / Math.floor(random() * 1000 + 1),
  // float32s: coordinates in twips, colour transforms, alphas.
  () => Math.fround(Math.floor(random() * 1e6) / 20),
  () => Math.fround(random() * 2000 - 1000),
  () => Math.floor(random() * 256) / 256,
  // Integers past int, and either side of each power of ten.
  () => Math.floor(random() * 2 ** 53) * (random() < 0.5 ? -1 : 1),
  () => {
    const p = 10 ** (Math.floor(random() * 30) - 8);
    return p * (1 + (random() - 0.5) * 1e-12);
  },
  anyDouble,
];

/** The double just below a positive `n`. */
const below = (n: number) => {
  bits.setFloat64(0, n);
  bits.setBigUint64(0, bits.getBigUint64(0) - 1n);
  return bits.getFloat64(0);
};

test("numberToString writes every number as avmplus' D2A does", () => {
  const edges = [0, -0, 1e-6, 1e-7, below(1e-6), 1e21, below(1e21), 1e15, below(1e15), 1e16];
  edges.push(-2147483648, 2147483647, 2147483648, 4294967295);
  for (const n of [...edges, ...edges.map((e) => -e), Number.MIN_VALUE, Number.MAX_VALUE]) {
    assert.equal(numberToString(n), convertDoubleToString(n), String(n));
  }

  for (let i = 0; i < 400_000; i++) {
    const n = samples[i % samples.length]();
    const fast = numberToString(n);
    const full = convertDoubleToString(n);
    if (fast !== full) {
      assert.fail(`${n}: ${fast} where avmplus writes ${full}`);
    }
  }
});

/** `n` moved by `ulps` doubles, toward +Infinity for a positive count. */
const nudge = (n: number, ulps: number) => {
  bits.setFloat64(0, n);
  bits.setBigUint64(0, bits.getBigUint64(0) + BigInt(n < 0 ? -ulps : ulps));
  return bits.getFloat64(0);
};

const sign = () => (random() < 0.3 ? -1 : 1);
const powerOfTen = (k: number) => Number(`1e${k}`);

// Where toFixed, toPrecision and toExponential round: halves in decimal and
// the doubles about them, and powers of ten, which a carry crosses.
const roundingSamples: (() => number)[] = [
  ...samples,
  () => (sign() * Math.round(random() * 1e6)) / 100,
  () => (sign() * (Math.floor(random() * 1e5) * 10 + 5)) / 10 ** Math.floor(random() * 8),
  () =>
    nudge(
      (sign() * (Math.floor(random() * 1e6) + 0.5)) / powerOfTen(Math.floor(random() * 10)),
      Math.floor(random() * 5) - 2,
    ),
  () => nudge(sign() * powerOfTen(Math.floor(random() * 44) - 22), Math.floor(random() * 9) - 4),
  () => sign() * (10 ** Math.floor(random() * 10) - 10 ** -Math.floor(random() * 12)),
  () => (sign() * Math.floor(random() * 2 ** 20)) / 2 ** Math.floor(random() * 30),
];

const conversions = [
  { name: "toFixed", mode: DTOSTR_FIXED, min: 0, max: 20, fast: numberToFixed },
  { name: "toPrecision", mode: DTOSTR_PRECISION, min: 1, max: 21, fast: numberToPrecision },
  { name: "toExponential", mode: DTOSTR_EXPONENTIAL, min: 0, max: 20, fast: numberToExponential },
];

for (const { name, mode, min, max, fast } of conversions) {
  test(`${name} writes every number as avmplus' D2A does`, () => {
    const edges = [0, -0, 0.5, 1.5, 2.5, 0.25, 1.25, 9999.25, 0.0625, 1.125, 0.05, 0.06, 0.006];
    edges.push(1.005, 1.255, 8.345, 99.995, 9.99, 999, 99999.9, 1.31615, 6895.29, 0.125);
    edges.push(nudge(0.25, -1), nudge(0.25, 1), nudge(1.25, -1), nudge(1.25, 1));
    edges.push(2 ** 50 - 0.5, nudge(2 ** 50 - 0.5, -1), nudge(2 ** 50 - 0.5, 1));
    edges.push(1e-7, 1e21, 1e20, 2 ** 49, 2 ** 53, 0.1 + 0.2);
    edges.push(Number.NaN, Number.POSITIVE_INFINITY, Number.MIN_VALUE, Number.MAX_VALUE);
    for (let digits = min; digits <= max; digits++) {
      for (const n of [...edges, ...edges.map((e) => -e)]) {
        assert.equal(fast(n, digits), convertDoubleToString(n, mode, digits), `${n} to ${digits}`);
      }

      for (let i = 0; i < 25_000; i++) {
        const n = roundingSamples[i % roundingSamples.length]();
        const quick = fast(n, digits);
        const full = convertDoubleToString(n, mode, digits);
        if (quick !== full) {
          assert.fail(`${n} to ${digits}: ${quick} where avmplus writes ${full}`);
        }
      }
    }
  });
}

/** stringToNumber as it was, its rules applied to every string: the reference for the faster one. */
function readAsBefore(s: string): number {
  const t = s.trim();
  if (/^[-+]?0[bBoO]/.test(t)) {
    return Number.NaN;
  }

  if (/^[-+]0[xX]/.test(t)) {
    const n = Number(t.slice(1));
    return t[0] === "-" ? -n : n;
  }

  const n = Number(t);
  if (Number.isNaN(n)) {
    const nul = s.indexOf("\0");
    if (nul > 0 && s.slice(0, nul).trim() !== "") {
      return readAsBefore(s.slice(0, nul));
    }

    const bare = /^([-+]?(?:\d+\.?\d*|\.\d+))[eE]\+?$/.exec(t);
    if (bare) {
      return Number(bare[1]);
    }
  }

  return n;
}

test("stringToNumber reads every string as avmplus' rules do", () => {
  const spaces = ["", " ", "\t", "\n", "\r\n", "\v", "\f", " ", "﻿", " ", "　", "​"];
  const bodies = [
    "0",
    "42",
    "-7",
    "+3.5",
    ".5",
    "5.",
    "1e3",
    "1E-3",
    "4e",
    "4e+",
    "-4e",
    "1e",
    "e5",
    "0x1F",
    "0X1f",
    "-0x1F",
    "+0x10",
    "0b101",
    "0B1",
    "-0b1",
    "0o17",
    "0O7",
    "+0o7",
    "00b1",
    "0xg",
    "Infinity",
    "-Infinity",
    "infinity",
    "NaN",
    "1,000",
    "12abc",
    "abc",
    "",
    "-",
    "+",
    ".",
    "0.0.1",
    "1_000",
    "١",
    "١٢",
    "9007199254740993",
    "1e400",
    "-0",
  ];
  const nuls = ["", "\0", "\0x", "x\0"];
  const pick = <T>(a: T[]) => a[Math.floor(random() * a.length)];
  for (let i = 0; i < 200_000; i++) {
    const body = pick(bodies);
    const at = Math.floor(random() * (body.length + 1));
    const nul = i % 7 === 0 ? pick(nuls) : "";
    const s = pick(spaces) + body.slice(0, at) + nul + body.slice(at) + pick(spaces);
    const fast = stringToNumber(s);
    const before = readAsBefore(s);
    if (!Object.is(fast, before)) {
      assert.fail(`${JSON.stringify(s)}: ${fast} where the rules give ${before}`);
    }
  }
});

test("numberReadBack is the number numberToString's text reads back as", () => {
  const values = [
    0,
    -0,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MIN_VALUE,
    Number("2.2250738585072009e-308"),
    2.2250738585072014e-308,
    Number.MAX_VALUE,
    Number("209.14077758789063"),
    0.1 + 0.2,
    -2147483648,
    4294967295,
    2 ** 53 + 2,
  ];
  // Either side of 1e21, where D2A starts to write an exponent of 15 digits.
  for (const edge of [1e15, 1e20, 1e21, 1e22, Number.MAX_VALUE]) {
    for (let ulps = -2000; ulps <= 2000; ulps++) {
      if (edge !== Number.MAX_VALUE || ulps <= 0) {
        values.push(nudge(edge, ulps));
      }
    }
  }

  for (let i = 0; i < 20000; i++) {
    values.push(anyDouble());
    for (const sample of samples) {
      values.push(sample());
    }
  }

  for (const n of [...values, ...values.map((v) => -v)]) {
    const expected = stringToNumber(numberToString(n));
    assert.ok(Object.is(numberReadBack(n), expected), `${n}: ${numberReadBack(n)} for ${expected}`);
  }
});
