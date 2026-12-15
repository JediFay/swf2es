import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { abc, type Trait, tables, u30 } from "./abc-builder.ts";
import { s24, script } from "./ir-cases.ts";
import { loadTesting, testing } from "./testing-module.ts";

const generated = new URL("../../../oracle/avmplus/generated/", import.meta.url);
const skip = !existsSync(generated) && "oracle/avmplus missing";

/** Just what these methods call. */
const rt = {
  greaterThan: (a: number, b: number) => a > b,
  caught: (e: unknown) => e,
  toInt: (v: number) => v | 0,
  unreachable: () => new Error("unreachable"),
  defaultXmlNamespace: null,
};

/** The script initializer of `abc` as JavaScript. */
function emit(abc: Uint8Array): string {
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  assert.equal(testing.domainAdd(abc, false), 0);
  return testing.domainEmit(0) as string;
}

/** The script initializer of `abc`, compiled and run with `this` as its global; its result. */
function run(abc: Uint8Array): unknown {
  // $dx: the default XML namespace a method's factory gives it.
  return new Function("rt", "$dx", `return ${emit(abc)}`)(rt, rt.defaultXmlNamespace).call({});
}

const PUSHBYTE = 0x24;
const LABEL = 0x09;
const IFGT = 0x17;
const LSHIFT = 0xa5;
const SUBTRACT_I = 0xc6;
const ADD = 0xa0;
const ADD_I = 0xc5;
const DECLOCAL_I = 0xc3;
const RETURNVALUE = 0x48;
const THROW = 0x03;
const POP = 0x29;
const PUSHNAN = 0x28;
const CONVERT_I = 0x73;
const JUMP = 0x10;
const IFTRUE = 0x11;
const IFFALSE = 0x12;
const PUSHTRUE = 0x26;
const PUSHFALSE = 0x27;
const GETLOCAL1 = 0xd1;
const GETLOCAL2 = 0xd2;
const GETLOCAL3 = 0xd3;
const SETLOCAL1 = 0xd5;
const SETLOCAL2 = 0xd6;
const SETLOCAL3 = 0xd7;
const INCLOCAL_I = 0xc2;
const IFLT = 0x15;
const IFEQ = 0x13;
const MULTIPLY_I = 0xc7;

test("locals and arithmetic run as plain JavaScript", { skip }, () => {
  const code = [PUSHBYTE, 7, SETLOCAL1, PUSHBYTE, 5, SETLOCAL2, GETLOCAL1, GETLOCAL2, ADD];
  assert.equal(run(script([...code, SETLOCAL3, GETLOCAL3, RETURNVALUE])), 12);
});

function conformanceModule(file: string): string {
  testing.domainReset(50);
  for (const name of ["builtin", "shell_toplevel"]) {
    assert.equal(
      testing.domainAdd(new Uint8Array(readFileSync(new URL(`${name}.abc`, generated))), true),
      0,
    );
  }

  const abc = new URL(`../../golden/abcs/conformance/${file}.abc`, import.meta.url);
  assert.equal(testing.domainAdd(new Uint8Array(readFileSync(abc)), false), 0);
  return testing.domainModule("", 2);
}

test("bound primitive calls skip the count and AS3 conversions but keep integer arithmetic", {
  skip,
}, () => {
  const js = conformanceModule("primitive-entries");
  const mix = /function \$_BaseMixer\$smix\$u\(p1, p2\) \{([\s\S]*?)\n\}/.exec(js)?.[1];
  assert.ok(mix);
  assert.doesNotMatch(mix, /arguments\.length|rt\.to(Int|Uint)/);
  assert.match(mix, /l1 = p1 \| 0, l2 = p2 >>> 0/);
  assert.match(js, /\.\$b\d+\(2147483647, 1\)/);
  assert.match(js, /sup\.\$it\.proto\.\$b\d+\.call\(l0, l1, l2\)/);
  assert.match(js, /\$_BaseMixer\$schoose\$u\(/);
  assert.doesNotMatch(js, /\$_BaseMixer\$s(optional|variadic|counted)\$u/);

  const classes = conformanceModule("classes");
  assert.match(classes, /=> function \$_Rect\$sset\$wwidth\(p1\)/);
  assert.match(classes, /=> function \$_Rect\(p1, p2\)/);
});

test("a repeated numeric receiver slot is loaded once across a store to a different slot", {
  skip,
}, () => {
  const module = conformanceModule("receiver-slot-reads");
  const method = /function \$_SlotReader\$scalculate\(\) \{([\s\S]*?)\n\}/.exec(module)?.[1];
  assert.ok(method);
  assert.equal(method.match(/l0\.\$0\b/g)?.length, 1);
  assert.match(method, /l0\.\$1 = /);
});

test("int arithmetic wraps as avmplus' does", { skip }, () => {
  // (1 << 31) - 1, in int: -2147483648 - 1 wraps to 2147483647.
  const code = [PUSHBYTE, 1, PUSHBYTE, 31, LSHIFT, PUSHBYTE, 1, SUBTRACT_I, RETURNVALUE];
  assert.equal(run(script(code)), 2147483647);
});

test("a loop runs through its blocks until its branch falls through", { skip }, () => {
  // sum = 0; i = 10; do { sum += i; i-- } while (i > 0); return sum
  // 6: label; 16: ifgt back to 6 (next 20, offset -14).
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL1,
    PUSHBYTE,
    10,
    SETLOCAL2,
    LABEL,
    GETLOCAL1,
    GETLOCAL2,
    ADD_I,
    SETLOCAL1,
    DECLOCAL_I,
    2,
    GETLOCAL2,
    PUSHBYTE,
    0,
    IFGT,
    ...s24(-14),
    GETLOCAL1,
    RETURNVALUE,
  ];
  assert.equal(run(script(code)), 55);
});

test("a loop is a labelled for (;;), its back edge a continue, and no dispatcher", { skip }, () => {
  // As the loop above: sum = 0; i = 10; do { sum += i; i-- } while (i > 0); return sum
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL1,
    PUSHBYTE,
    10,
    SETLOCAL2,
    LABEL,
    GETLOCAL1,
    GETLOCAL2,
    ADD_I,
  ];
  const js = emit(
    script([
      ...code,
      SETLOCAL1,
      DECLOCAL_I,
      2,
      GETLOCAL2,
      PUSHBYTE,
      0,
      IFGT,
      ...s24(-14),
      GETLOCAL1,
      RETURNVALUE,
    ]),
  );
  assert.match(js, /L1: for \(;;\) \{/);
  assert.match(js, /continue L1;/);
  assert.doesNotMatch(js, /switch \(b\)/);
  // The locals are read and written straight, with no stack registers between.
  assert.match(js, /l1 = l1 \+ l2 \| 0;\nl2 = l2 - 1 \| 0;/);
});

test("a loop's code after its condition is written after it, the loop left by a break", {
  skip,
}, () => {
  // i = 0; s = 0; while (i < 5) { s += i; i++ } return s
  // 0 pushbyte 0; 2 setlocal1; 3 pushbyte 0; 5 setlocal2; 6 jump +7 to 17;
  // 10 label; 11 getlocal2; 12 getlocal1; 13 add_i; 14 setlocal2; 15 inclocal_i 1;
  // 17 getlocal1; 18 pushbyte 5; 20 iflt -14 to 10; 24 getlocal2; 25 returnvalue.
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL1,
    PUSHBYTE,
    0,
    SETLOCAL2,
    JUMP,
    ...s24(7),
    LABEL,
    GETLOCAL2,
    GETLOCAL1,
    ADD_I,
    SETLOCAL2,
    INCLOCAL_I,
    1,
    GETLOCAL1,
    PUSHBYTE,
    5,
    IFLT,
    ...s24(-14),
    GETLOCAL2,
    RETURNVALUE,
  ];
  const js = emit(script(code));
  // V8's Turbolev boxes a Number a loop carries if a return inside the loop reads it.
  assert.match(js, /(L\d+): for \(;;\) \{\n[\s\S]*\}\nbreak \1;\n\}\nreturn l2;/);
  assert.equal(run(script(code)), 10);
});

test("a loop with two exits writes each after it, the second after a labelled block", {
  skip,
}, () => {
  // i = 0; while (i < 10) { if (i > 3) return i; i++ } return -1
  // 0 pushbyte 0; 2 setlocal1; 3 jump +10 to 17;
  // 7 label; 8 getlocal1; 9 pushbyte 3; 11 ifgt +12 to 27; 15 inclocal_i 1;
  // 17 getlocal1; 18 pushbyte 10; 20 iflt -17 to 7; 24 pushbyte -1; 26 returnvalue;
  // 27 getlocal1; 28 returnvalue.
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL1,
    JUMP,
    ...s24(10),
    LABEL,
    GETLOCAL1,
    PUSHBYTE,
    3,
    IFGT,
    ...s24(12),
    INCLOCAL_I,
    1,
    GETLOCAL1,
    PUSHBYTE,
    10,
    IFLT,
    ...s24(-17),
    PUSHBYTE,
    0xff,
    RETURNVALUE,
    GETLOCAL1,
    RETURNVALUE,
  ];
  const js = emit(script(code));
  assert.match(
    js,
    /(L\d+): \{\n(L\d+): for \(;;\) \{\n[\s\S]*break \1;[\s\S]*break \2;\n\}\nreturn \(-1\);\n\}\nreturn l1;/,
  );
  assert.equal(run(script(code)), 4);
});

test("a return from an inner loop is written after the outer loop", { skip }, () => {
  // for (i = 0; i < 5; i++) for (j = 0; j < 5; j++) if (i * j == 6) return i * 10 + j; return -1
  // 0 pushbyte 0; 2 setlocal1; 3 jump +29 to 36; 7 label; 8 pushbyte 0; 10 setlocal2;
  // 11 jump +12 to 27; 15 label; 16 getlocal1; 17 getlocal2; 18 multiply_i; 19 pushbyte 6;
  // 21 ifeq +21 to 46; 25 inclocal_i 2; 27 getlocal2; 28 pushbyte 5; 30 iflt -19 to 15;
  // 34 inclocal_i 1; 36 getlocal1; 37 pushbyte 5; 39 iflt -36 to 7; 43 pushbyte -1;
  // 45 returnvalue; 46 getlocal1; 47 pushbyte 10; 49 multiply_i; 50 getlocal2; 51 add_i;
  // 52 returnvalue.
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL1,
    JUMP,
    ...s24(29),
    LABEL,
    PUSHBYTE,
    0,
    SETLOCAL2,
    JUMP,
    ...s24(12),
    LABEL,
    GETLOCAL1,
    GETLOCAL2,
    MULTIPLY_I,
    PUSHBYTE,
    6,
    IFEQ,
    ...s24(21),
    INCLOCAL_I,
    2,
    GETLOCAL2,
    PUSHBYTE,
    5,
    IFLT,
    ...s24(-19),
    INCLOCAL_I,
    1,
    GETLOCAL1,
    PUSHBYTE,
    5,
    IFLT,
    ...s24(-36),
    PUSHBYTE,
    0xff,
    RETURNVALUE,
    GETLOCAL1,
    PUSHBYTE,
    10,
    MULTIPLY_I,
    GETLOCAL2,
    ADD_I,
    RETURNVALUE,
  ];
  const js = emit(script(code));
  // No return is inside a loop: each comes after the last loop's end.
  const loops = js.slice(js.indexOf(": for (;;)"), js.lastIndexOf("\n}\n"));
  assert.doesNotMatch(loops.slice(0, loops.indexOf("return")), /return/);
  assert.match(js, /\}\nreturn \(-1\);\n\}\nreturn \(\(Math\.imul\(l1, 10\)\) \+ l2 \| 0\);/);
  assert.equal(run(script(code)), 23);
});

test("a loop the entry block heads is left by a break, its return after it", { skip }, () => {
  // do { i++ } while (i < 5); return i
  // 0 label; 1 inclocal_i 1; 3 getlocal1; 4 pushbyte 5; 6 iflt -10 to 0; 10 getlocal1;
  // 11 returnvalue.
  const code = [
    LABEL,
    INCLOCAL_I,
    1,
    GETLOCAL1,
    PUSHBYTE,
    5,
    IFLT,
    ...s24(-10),
    GETLOCAL1,
    RETURNVALUE,
  ];
  const js = emit(script(code));
  assert.match(js, /(L0): for \(;;\) \{\n[\s\S]*\}\nbreak \1;\n\}\nreturn l1;/);
  assert.equal(run(script(code)), 5);
});

test("a value pushed before a loop's condition is read after the loop, as it was there", {
  skip,
}, () => {
  // i = 0; do { push i; i++ } while (i < 5), the last push left; return it + i
  // 0 pushbyte 0; 2 setlocal1; 3 jump +2 to 9; 7 label; 8 pop; 9 getlocal1;
  // 10 inclocal_i 1; 12 getlocal1; 13 pushbyte 5; 15 iflt -12 to 7; 19 getlocal1;
  // 20 add_i; 21 returnvalue.
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL1,
    JUMP,
    ...s24(2),
    LABEL,
    POP,
    GETLOCAL1,
    INCLOCAL_I,
    1,
    GETLOCAL1,
    PUSHBYTE,
    5,
    IFLT,
    ...s24(-12),
    GETLOCAL1,
    ADD_I,
    RETURNVALUE,
  ];
  const js = emit(script(code));
  // The copy of i, taken before i++, is what the code after the loop adds.
  assert.match(js, /s0 = l1;\nl1 = l1 \+ 1 \| 0;/);
  assert.match(js, /break (L\d+);\n\}\nreturn \(s0 \+ l1 \| 0\);/);
  assert.equal(run(script(code)), 9);
});

/** As the loop with two exits above, and a handler at 29 that returns 99. */
const twoExits = [
  PUSHBYTE,
  0,
  SETLOCAL1,
  JUMP,
  ...s24(10),
  LABEL,
  GETLOCAL1,
  PUSHBYTE,
  3,
  IFGT,
  ...s24(12),
  INCLOCAL_I,
  1,
  GETLOCAL1,
  PUSHBYTE,
  10,
  IFLT,
  ...s24(-17),
  PUSHBYTE,
  0xff,
  RETURNVALUE,
  GETLOCAL1,
  RETURNVALUE,
  POP,
  PUSHBYTE,
  99,
  RETURNVALUE,
];

test("a loop inside a try has its exits after it, inside the try", { skip }, () => {
  const abc = script(twoExits, { exceptions: [[0, 29, 29, 0, 0]] });
  const js = emit(abc);
  assert.match(js, /try \{[\s\S]*(L\d+): for \(;;\) \{\n[\s\S]*\}\nbreak \1;\n\}\nreturn \(-1\);/);
  // Both returns are still the try's, before its catch.
  assert.match(js, /\}\nreturn \(-1\);\n\}\nt = 1;\nreturn l1;\n\} catch \(e\) \{/);
  assert.doesNotMatch(js, /switch \(b\)/);
  assert.equal(run(abc), 4);
});

test("a loop whose code opens a try that covers its exits keeps them in place", { skip }, () => {
  // The handler covers 8 up to 29: the loop's code and both exits, so moving
  // an exit after the loop would take it out of the try the loop opens.
  const abc = script(twoExits, { exceptions: [[8, 29, 29, 0, 0]] });
  const js = emit(abc);
  const loop = js.slice(js.indexOf(": for (;;)"));
  assert.match(loop, /^[^}]*try \{[\s\S]*return l1;[\s\S]*return \(-1\);[\s\S]*\} catch/);
  assert.doesNotMatch(js, /switch \(b\)/);
  assert.equal(run(abc), 4);
});

test("if and else meet again after a labelled block", { skip }, () => {
  // 0 pushtrue; 1 iffalse +6 to 11; 5 pushbyte 1; 7 jump +2 to 13; 11 pushbyte 2; 13 returnvalue.
  const code = [
    PUSHTRUE,
    IFFALSE,
    ...s24(6),
    PUSHBYTE,
    1,
    JUMP,
    ...s24(2),
    PUSHBYTE,
    2,
    RETURNVALUE,
  ];
  // The stack value merges, so each side sets it and both go on to its merge block.
  const js = emit(script(code));
  assert.match(js, /L\d+: \{/);
  assert.doesNotMatch(js, /switch \(b\)/);
  assert.equal(run(script(code)), 1);
});

test("code after an if goes on with its own register types, not the if body's", { skip }, () => {
  // NaN stays on the stack past if (!true) { pop; return 1 }, then int(it): the
  // if body, written in place, pushes an int where the NaN was, but after it the
  // NaN is still there, a Number.
  // 0 pushnan; 1 pushtrue; 2 iffalse +2 to 8; 6 convert_i; 7 returnvalue;
  // 8 pop; 9 pushbyte 1; 11 returnvalue.
  const code = [
    PUSHNAN,
    PUSHTRUE,
    IFFALSE,
    ...s24(2),
    CONVERT_I,
    RETURNVALUE,
    POP,
    PUSHBYTE,
    1,
    RETURNVALUE,
  ];
  assert.equal(run(script(code)), 0);
});

test("a value an if body moves to a local leaves the code after the if as it is", { skip }, () => {
  // l1 = 1; if (false) l1 = 7; else { l1 = 3 } return l1: the if body, written in
  // place, ends putting 7 straight in l1, and the else still pushes its 3.
  // 0 pushbyte 1; 2 setlocal1; 3 pushfalse; 4 iftrue +7 to 15; 8 pushbyte 3;
  // 10 setlocal1; 11 jump +3 to 18; 15 pushbyte 7; 17 setlocal1; 18 getlocal1; 19 returnvalue.
  const code = [
    PUSHBYTE,
    1,
    SETLOCAL1,
    PUSHFALSE,
    IFTRUE,
    ...s24(7),
    PUSHBYTE,
    3,
    SETLOCAL1,
    JUMP,
    ...s24(3),
    PUSHBYTE,
    7,
    SETLOCAL1,
    GETLOCAL1,
    RETURNVALUE,
  ];
  const js = emit(script(code));
  assert.match(js, /l1 = 3;/);
  assert.equal(run(script(code)), 3);
});

test("an irreducible loop keeps the dispatcher, and runs the same", { skip }, () => {
  // n = 3; if (true) goto B; A: n--; B: if (n > 0) goto A; return n. A and B are
  // a loop with two ways in, from the entry to each, so neither dominates the other.
  // 0 pushbyte 3; 2 setlocal1; 3 pushtrue; 4 iftrue +10 to 18;
  // 8 label; 9 getlocal1; 10 pushbyte 1; 12 subtract_i; 13 setlocal1; 14 jump +0 to 18;
  // 18 getlocal1; 19 pushbyte 0; 21 ifgt -17 to 8; 25 getlocal1; 26 returnvalue.
  const code = [
    PUSHBYTE,
    3,
    SETLOCAL1,
    PUSHTRUE,
    IFTRUE,
    ...s24(10),
    LABEL,
    GETLOCAL1,
    PUSHBYTE,
    1,
    SUBTRACT_I,
    SETLOCAL1,
    JUMP,
    ...s24(0),
    GETLOCAL1,
    PUSHBYTE,
    0,
    IFGT,
    ...s24(-17),
    GETLOCAL1,
    RETURNVALUE,
  ];
  assert.match(emit(script(code)), /switch \(b\)/);
  assert.equal(run(script(code)), 0);
});

test("a throw in a handler's range runs the handler, with the exception on the stack", {
  skip,
}, () => {
  // 0: pushbyte 7; 2: throw; 3: returnvalue, the handler of 0 up to 3, for any type.
  const code = [PUSHBYTE, 7, THROW, RETURNVALUE];
  const abc = script(code, { exceptions: [[0, 3, 3, 0, 0]] });
  assert.equal(run(abc), 7);
  // A structured try, the handler's code after its labelled block.
  const js = emit(abc);
  assert.match(js, /L\d+: \{\ntry \{/);
  assert.doesNotMatch(js, /switch \(b\)/);
});

test("of two handlers covering a throw, the table's first takes it, as the inner try", {
  skip,
}, () => {
  // 0 pushbyte 7; 2 throw; 3 pop; 4 pushbyte 1; 6 returnvalue; 7 pop; 8 pushbyte 2; 10 returnvalue.
  const code = [PUSHBYTE, 7, THROW, POP, PUSHBYTE, 1, RETURNVALUE, POP, PUSHBYTE, 2, RETURNVALUE];
  const first = script(code, {
    exceptions: [
      [0, 3, 3, 0, 0],
      [0, 3, 7, 0, 0],
    ],
  });
  const second = script(code, {
    exceptions: [
      [0, 3, 7, 0, 0],
      [0, 3, 3, 0, 0],
    ],
  });
  assert.equal(run(first), 1);
  assert.equal(run(second), 2);
  assert.doesNotMatch(emit(first), /switch \(b\)/);
  assert.doesNotMatch(emit(second), /switch \(b\)/);
});

test("an exception in a handler's code goes to the handler covering that", { skip }, () => {
  // 0 pushbyte 7; 2 throw; 3 pop; 4 pushbyte 8; 6 throw; 7 returnvalue. The
  // handler at 3 covers 0 up to 3; the one at 7 covers 0 up to 7, the first's code too.
  const code = [PUSHBYTE, 7, THROW, POP, PUSHBYTE, 8, THROW, RETURNVALUE];
  const abc = script(code, {
    exceptions: [
      [0, 3, 3, 0, 0],
      [0, 7, 7, 0, 0],
    ],
  });
  assert.equal(run(abc), 8);
  assert.doesNotMatch(emit(abc), /switch \(b\)/);
});

test("a stack copy of a local stays the local past a branch that leaves it as it is", {
  skip,
}, () => {
  // l1 = 5; push l1; if (true) { l2 }; return what was pushed.
  // 0 pushbyte 5; 2 setlocal1; 3 getlocal1; 4 pushtrue; 5 iffalse +2 to 11;
  // 9 getlocal2; 10 pop; 11 returnvalue.
  const code = [PUSHBYTE, 5, SETLOCAL1, GETLOCAL1, PUSHTRUE, IFFALSE, ...s24(2), GETLOCAL2, POP];
  const js = emit(script([...code, RETURNVALUE]));
  assert.match(js, /return l1;/);
  assert.doesNotMatch(js, /s0 = /);
  assert.equal(run(script([...code, RETURNVALUE])), 5);
});

test("a stack copy of a local is written where a branch sets the local before a merge", {
  skip,
}, () => {
  // l1 = 5; push l1; if (c) l1 = 9; return what was pushed, 5 either way.
  // 0 pushbyte 5; 2 setlocal1; 3 getlocal1; 4 pushtrue or pushfalse;
  // 5 iffalse +3 to 12; 9 pushbyte 9; 11 setlocal1; 12 returnvalue.
  for (const c of [PUSHTRUE, PUSHFALSE]) {
    const code = [PUSHBYTE, 5, SETLOCAL1, GETLOCAL1, c, IFFALSE, ...s24(3), PUSHBYTE, 9, SETLOCAL1];
    assert.equal(run(script([...code, RETURNVALUE])), 5);
  }
});

test("a stack copy of a local the loop it is live through sets is written before the loop", {
  skip,
}, () => {
  // l2 = 0; l1 = 7; push l1; do { l1++; l2++ } while (l2 < 3); return what was pushed.
  // 0 pushbyte 0; 2 setlocal2; 3 pushbyte 7; 5 setlocal1; 6 getlocal1; 7 label;
  // 8 inclocal_i 1; 10 inclocal_i 2; 12 getlocal2; 13 pushbyte 3; 15 iflt -12 to 7;
  // 19 returnvalue.
  const code = [
    PUSHBYTE,
    0,
    SETLOCAL2,
    PUSHBYTE,
    7,
    SETLOCAL1,
    GETLOCAL1,
    LABEL,
    INCLOCAL_I,
    1,
    INCLOCAL_I,
    2,
    GETLOCAL2,
    PUSHBYTE,
    3,
    IFLT,
    ...s24(-12),
    RETURNVALUE,
  ];
  assert.match(emit(script(code)), /s0 = l1;\nL\d+: for/);
  assert.equal(run(script(code)), 7);
});

test("a stack copy of a local an irreducible loop sets is written, in the dispatcher", {
  skip,
}, () => {
  // As the irreducible loop above, with l1 pushed before it and returned after.
  // 0 pushbyte 3; 2 setlocal1; 3 getlocal1; 4 pushtrue; 5 iftrue +10 to 19;
  // 9 label; 10 getlocal1; 11 pushbyte 1; 13 subtract_i; 14 setlocal1; 15 jump +0 to 19;
  // 19 getlocal1; 20 pushbyte 0; 22 ifgt -17 to 9; 26 returnvalue.
  const code = [
    PUSHBYTE,
    3,
    SETLOCAL1,
    GETLOCAL1,
    PUSHTRUE,
    IFTRUE,
    ...s24(10),
    LABEL,
    GETLOCAL1,
    PUSHBYTE,
    1,
    SUBTRACT_I,
    SETLOCAL1,
    JUMP,
    ...s24(0),
    GETLOCAL1,
    PUSHBYTE,
    0,
    IFGT,
    ...s24(-17),
    RETURNVALUE,
  ];
  assert.match(emit(script(code)), /switch \(b\)/);
  assert.equal(run(script(code)), 3);
});

test("a stack copy of a local set inside a try is written before, and the handler sees the local", {
  skip,
}, () => {
  // l1 = 1; push l1; l1 = 2; throw what was pushed; the handler of 0 up to 8
  // returns the exception + l1, 1 + 2.
  // 0 pushbyte 1; 2 setlocal1; 3 getlocal1; 4 pushbyte 2; 6 setlocal1; 7 throw;
  // 8 getlocal1; 9 add_i; 10 returnvalue.
  const code = [PUSHBYTE, 1, SETLOCAL1, GETLOCAL1, PUSHBYTE, 2, SETLOCAL1, THROW];
  const abc = script([...code, GETLOCAL1, ADD_I, RETURNVALUE], { exceptions: [[0, 8, 8, 0, 0]] });
  assert.equal(run(abc), 3);
});

test("a handler that goes back into its range first keeps the dispatcher, and runs the same", {
  skip,
}, () => {
  // n = 1; M: if (n > 0) { n = 0; throw 9 } return n; the handler at 19, of 0
  // up to 19, pops and jumps back to M: M is reached through the handler first.
  // 0 pushbyte 1; 2 setlocal1; 3 label; 4 getlocal1; 5 pushbyte 0; 7 ifgt +2 to 13;
  // 11 getlocal1; 12 returnvalue; 13 pushbyte 0; 15 setlocal1; 16 pushbyte 9; 18 throw;
  // 19 pop; 20 jump -21 to 3.
  const code = [
    PUSHBYTE,
    1,
    SETLOCAL1,
    LABEL,
    GETLOCAL1,
    PUSHBYTE,
    0,
    IFGT,
    ...s24(2),
    GETLOCAL1,
    RETURNVALUE,
    PUSHBYTE,
    0,
    SETLOCAL1,
    PUSHBYTE,
    9,
    THROW,
    POP,
    JUMP,
    ...s24(-21),
  ];
  const abc = script(code, { exceptions: [[0, 19, 19, 0, 0]] });
  assert.match(emit(abc), /switch \(b\)/);
  assert.equal(run(abc), 0);
});

test("a throw past a handler's range goes on to the caller", { skip }, () => {
  // The handler covers 0 up to 2, so not the throw at 2.
  const code = [PUSHBYTE, 7, THROW, RETURNVALUE];
  assert.throws(
    () => run(script(code, { exceptions: [[0, 2, 3, 0, 0]] })),
    (e) => e === 7,
  );
});

/** The module of `name`, added to the domain, as a function of `rt` whose body parses. */
function module(name: string, builtin: boolean): string {
  assert.equal(
    testing.domainAdd(new Uint8Array(readFileSync(new URL(name, generated))), builtin),
    0,
  );
  const js = testing.domainModule("") as string;
  const body = js.replace(/^export default function \(rt\) \{/, "").replace(/\}\s*$/, "");
  assert.doesNotThrow(() => new Function("rt", body), `${name} parses`);
  return js;
}

test("the builtins compile to modules with every instruction lowered", { skip }, () => {
  testing.domainReset(50);
  for (const name of ["builtin.abc", "shell_toplevel.abc"]) {
    const js = module(name, true);
    assert.deepEqual(js.match(/rt\.unsupported\("[^"]*"\)/g) ?? [], [], name);
    assert.equal(js.match(/rt\.unverified/g), null, `${name} has every method verified`);
  }
});

test("a module's functions are named as stack traces name their methods, escaped after $_", {
  skip,
}, () => {
  testing.domainReset(50);
  const js = module("builtin.abc", true);
  // A script's function, "global/avmplus::describeType".
  assert.match(js, /function \$_global\$savmplus\$c\$cdescribeType\(/);
  // A method in the AS3 namespace, "Array/http://adobe.com/AS3/2006/builtin::join".
  assert.match(
    js,
    /function \$_Array\$shttp\$c\$s\$sadobe\$dcom\$sAS3\$s2006\$sbuiltin\$c\$cjoin\(/,
  );
  // A static method, "Array$/_join", the constructor, "Array", and the class's initializer.
  assert.match(js, /function \$_Array\$\$\$s_join\(/);
  assert.match(js, /function \$_Array\(/);
  assert.match(js, /function \$_Array\$\$cinit\(/);
  // No name the generated code binds: every factory's function starts with $_.
  assert.doesNotMatch(js, /=> function (?!\$_)[A-Za-z_$][A-Za-z0-9_$]*\(/);
});

test("the tables name namespaces, classes and multinames by the module's shorthands", {
  skip,
}, () => {
  testing.domainReset(50);
  const js = module("builtin.abc", true);
  assert.match(js, /\n {2}const mn = \(kind, set, name\) => rt\.name\(N, V, kind, set, name\);\n/);
  assert.match(js, /\n {4}mn\(7, \[\d+\], "Object"\),\n/);
  assert.match(js, /\bcls\(ns\(\d, "[\w.]*"\), "\w+"\)/);
  assert.equal(js.match(/rt\.(ns|cls|name)\(/g)?.length, 3, "only in the shorthands");
});

test("a metadata item's key or value past the string pool is empty, as avmplus reads it", {
  skip,
}, () => {
  // [x(99="98")] on a slot, where the pool has one string: avmplus' poolstr
  // gives "" for an index past the end, and the module must not read on.
  const pool = {
    strings: ["x"],
    namespaces: [[0x16, ...u30(0)]],
    multinames: [[0x07, ...u30(1), ...u30(1)]],
  };
  const bytes = abc(
    pool,
    tables({
      methods: [{}],
      metadata: [{ name: 1, items: [[99, 98]] }],
      scripts: [{ init: 0, traits: [{ name: 1, kind: 0, index: 0, metadata: [0] }] }],
      bodies: [{ method: 0, code: [0x47], maxStack: 1, localCount: 1, maxScopeDepth: 1 }],
    }),
  );
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  testing.domainModule("");
  assert.equal(testing.domainAdd(bytes, false), 0);
  const js = testing.domainModule("") as string;
  assert.match(js, /meta: \[\[0, \d+, \[\["x", \["", ""\]\]\]\]\]/);
});

test("a method with a long name is named without the memory growing with it", {
  skip,
}, async () => {
  // A script's method named by 8000 characters: its function's name is built
  // in one buffer, where a string grown a character at a time took 63 MiB.
  const long = "n".repeat(8000);
  const pool = {
    strings: ["x", "", long],
    namespaces: [[0x16, ...u30(2)]],
    multinames: [
      [0x07, ...u30(1), ...u30(1)],
      [0x07, ...u30(1), ...u30(3)],
    ],
  };
  const returnVoid = [0x47];
  const bytes = abc(
    pool,
    tables({
      methods: [{}, {}],
      scripts: [{ init: 0, traits: [{ name: 2, kind: 1, index: 1 }] }],
      bodies: [
        { method: 0, code: returnVoid, maxStack: 1, localCount: 1, maxScopeDepth: 1 },
        { method: 1, code: returnVoid, maxStack: 1, localCount: 1, maxScopeDepth: 1 },
      ],
    }),
  );
  const fresh = await loadTesting("testing");
  fresh.domainReset(50);
  fresh.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  fresh.domainModule("");
  assert.equal(fresh.domainAdd(bytes, false), 0);
  const before = fresh.memory.buffer.byteLength;
  const js = fresh.domainModule("") as string;
  assert.ok(js.includes(`function $_global$s${long}(`), "the method named in full");
  const grown = fresh.memory.buffer.byteLength - before;
  assert.ok(grown < 4 << 20, `memory grew ${grown} bytes`);
});

/**
 * An ABC whose script makes a closure of each method after its first, the
 * method_info debug name of each the string index `names` gives.
 */
function closuresNamed(names: number[]): Uint8Array {
  const code = [0xd0, 0x30];
  for (let m = 1; m <= names.length; m++) {
    code.push(0x40, ...u30(m), 0x29);
  }

  code.push(0x47);
  const body = { code: [0x47], maxStack: 1, localCount: 1, maxScopeDepth: 1 };
  return abc(
    { strings: ["x", ""] },
    tables({
      methods: [{}, ...names.map((name) => ({ name }))],
      scripts: [{ init: 0 }],
      bodies: [
        { method: 0, code, maxStack: 1, localCount: 1, maxScopeDepth: 1 },
        ...names.map((_, i) => ({ ...body, method: i + 1 })),
      ],
    }),
  );
}

test("a closure is named by its debug name, <anonymous> if empty, else by its index", {
  skip,
}, () => {
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  testing.domainModule("");
  // "x", "", none, and indices past the pool's 3 strings, which avmplus takes for none.
  assert.equal(testing.domainAdd(closuresNamed([1, 2, 0, 3, 5000, 0x0fffffff]), false), 0);
  const js = testing.domainModule("") as string;
  const names = [...js.matchAll(/function (\$_[\w$]+)\(/g)].map((m) => m[1]);
  assert.deepEqual(names, [
    "$_global$$init",
    "$_Function$sx",
    "$_Function$s$lanonymous$g",
    "$_MethodInfo$m3",
    "$_MethodInfo$m4",
    "$_MethodInfo$m5",
    "$_MethodInfo$m6",
  ]);
});

test("a closure made where code read in order has none is compiled", { skip }, () => {
  // The jump lands on the pushbyte's operand, a newfunction of method 1;
  // read in order from 0, the code is a pushbyte, a bkpt and a pop. The
  // compile leaves bodies that make no closure to be verified as it
  // decodes them, so the script's must still be verified first, for the
  // closure's scope chain: otherwise nothing would run method 1.
  const code = [0xd0, 0x30, JUMP, ...s24(1), PUSHBYTE, 0x40, 1, POP, 0x47];
  const body = { maxStack: 1, localCount: 1, maxScopeDepth: 1 };
  const bytes = abc(
    { strings: ["closure", ""] },
    tables({
      methods: [{}, { name: 1 }],
      scripts: [{ init: 0 }],
      bodies: [
        { ...body, method: 0, code },
        { ...body, method: 1, code: [0x47] },
      ],
    }),
  );
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  testing.domainModule("");
  assert.equal(testing.domainAdd(bytes, false), 0);
  const js = testing.domainModule("") as string;
  assert.ok(js.includes("function $_Function$sclosure("), "the closure compiled");
  assert.ok(!js.includes("rt.unverified"), "no method left unverified");
});

test("an ABC compiled again gives the same module", { skip }, () => {
  testing.domainReset(50);
  const first = module("builtin.abc", true);
  assert.equal(testing.domainModule(""), first);
});

test("a module lays out traits that verifying its methods did not resolve", { skip }, () => {
  // Nothing in builtin.abc calls flash.net's registerClassAlias, so only
  // emitting the module resolves its script's traits.
  testing.domainReset(50);
  const js = module("builtin.abc", true);
  const script = js.match(
    /\{ traits: \{[^\n]*"registerClassAlias", (\d+)\][^\n]*methods: \[([^\n]*?)\] \}, init/,
  );
  assert.ok(script, "the script binding registerClassAlias");
  const disp = Number(script[1]) >> 3;
  // Its dispatch id, factory, method id, then its signature for describeType.
  const entry = script[2].match(new RegExp(`\\[${disp}, F\\[(\\d+)\\], \\d+, `));
  assert.ok(entry, "its method by dispatch id");
  const factories = js.slice(js.indexOf("const F = ["), js.indexOf("const A = "));
  // A native's name, and its argument counts when it has any.
  const natives = [...factories.matchAll(/rt\.native\("([^"]*)"(?:, \d+, -?\d+)?\)/g)].map(
    (m) => m[1],
  );
  assert.ok(natives.includes("flash.net::registerClassAlias"));
  assert.match(
    factoryAt(factories, Number(entry[1])),
    /rt\.native\("flash\.net::registerClassAlias", 2, 2\)/,
  );
});

/**
 * F[index]'s source in a module's `const F = [...]`: entries start on a
 * line after one ending in [ or ,, with the method's type table or not.
 */
function factoryAt(factories: string, index: number): string {
  const lines = factories.split("\n");
  let at = -1;
  for (let i = 1; i < lines.length; i++) {
    if (
      /^ {4}(\(\(\.\.\.T\) => |\((scope(, sup(, \$dx[^)]*)?)?)?\) =>|rt\.)/.test(lines[i]) &&
      /[[,]$/.test(lines[i - 1]) &&
      ++at === index
    ) {
      return lines[i];
    }
  }

  return "";
}

const DEBUGLINE = 0xf0;
const DEBUGFILE = 0xf1;

/** A source map's mappings, decoded: per generated line, its segments' source indices and lines, absolute. */
function mappings(map: string): [number, number][][] {
  const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let source = 0;
  let line = 0;
  return map.split(";").map((segments) =>
    segments
      ? segments.split(",").map((segment) => {
          const fields: number[] = [];
          let value = 0;
          let shift = 0;
          for (const c of segment) {
            const d = digits.indexOf(c);
            value |= (d & 31) << shift;
            shift += 5;
            if (!(d & 32)) {
              fields.push(value & 1 ? -(value >> 1) : value >> 1);
              value = 0;
              shift = 0;
            }
          }

          source += fields[1];
          line += fields[2];
          return [source, line] as [number, number];
        })
      : [],
  );
}

test("a module's source map has each statement's line, from debugfile and debugline", {
  skip,
}, () => {
  // debugfile "x"; debugline 7; l1 = 5; debugline 9; return l1.
  const code = [
    DEBUGFILE,
    1,
    DEBUGLINE,
    7,
    PUSHBYTE,
    5,
    SETLOCAL1,
    DEBUGLINE,
    9,
    GETLOCAL1,
    RETURNVALUE,
  ];
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  assert.equal(testing.domainAdd(script(code), false), 0);
  const js = (testing.domainModule("") as string).split("\n");
  const map = JSON.parse(testing.domainSourceMap() as string);
  assert.deepEqual(map.sources, ["x"]);
  const lines = mappings(map.mappings);
  // The source line (zero-based) the generated line starts in: its last segment's, or the line before's.
  const lineOf = (g: number): number => {
    for (let at = g; at >= 0; at--) {
      const segments = lines[at] ?? [];
      if (segments.length) {
        return segments[segments.length - 1][1];
      }
    }

    return -1;
  };

  assert.equal(lineOf(js.findIndex((l) => l.trim() === "l1 = 5;")), 6);
  assert.equal(lineOf(js.findIndex((l) => l.trim() === "return l1;")), 8);
});

test("a null check is made where the instruction it checks for reads the value first", {
  skip,
}, () => {
  const GETPROPERTY = 0x66;
  const CONVERT_O = 0x77;
  assert.match(
    emit(script([GETLOCAL1, GETPROPERTY, 1, RETURNVALUE])),
    /= rt\.getProperty\(l1 \?\? nn\(l1\), M\[1\]\);/,
  );
  // A conversion to Object reads it after a check of its own.
  assert.match(emit(script([GETLOCAL1, CONVERT_O, RETURNVALUE])), /\nl1 \?\? nn\(l1\);\n/);
});

test("undefined is written void 0, and a return of it a bare return", { skip }, () => {
  const PUSHUNDEFINED = 0x21;
  const KILL = 0x08;
  const RETURNVOID = 0x47;
  const js = emit(script([PUSHUNDEFINED, SETLOCAL1, GETLOCAL1, POP, KILL, 1, RETURNVOID]));
  assert.match(js, /\nl1 = void 0;\n/);
  assert.match(js, /\nreturn;\n/);
  assert.doesNotMatch(js, /\bundefined\b/);
});

test("registers reset one after another are reset in one statement", { skip }, () => {
  const KILL = 0x08;
  const code = [PUSHBYTE, 1, SETLOCAL1, PUSHBYTE, 2, SETLOCAL2, GETLOCAL1, GETLOCAL2, ADD, POP];
  const js = emit(script([...code, KILL, 1, KILL, 2, KILL, 3, PUSHBYTE, 3, RETURNVALUE]));
  assert.match(js, /\nl1 = l2 = l3 = void 0;\n/);
  assert.equal(run(script([...code, KILL, 1, GETLOCAL1, KILL, 2, RETURNVALUE])), undefined);
});

test("a factory names only the parameters its method uses", { skip }, () => {
  testing.domainReset(50);
  const js = module("builtin.abc", true);
  // A method with an entry for bound calls is a block of two functions,
  // each checking on entry.
  const factories =
    js.match(/\(([^()]*)\) => (\{\n)?function \$[\w$]*\([^)]*\) \{\n(.*\n){2}/g) ?? [];
  const named = (params: string) => factories.filter((f) => f.startsWith(`(${params}) =>`));
  assert.ok(named("").length > 0, "() =>");
  assert.ok(named("scope, sup").length > 0, "(scope, sup) =>");
  // $dx where the method checks it on entry, and only there.
  const dx = named("scope, sup, $dx = rt.defaultXmlNamespace");
  assert.ok(dx.length > 0);
  assert.ok(dx.every((f) => f.includes("rt.defaultXmlNamespace !== $dx")));
  const bound = dx.filter((f) => f.includes("=> {\n"));
  assert.equal(js.match(/!== \$dx\)/g)?.length, dx.length + bound.length);
});

test("a module's code has no empty statements or trailing spaces", { skip }, () => {
  testing.domainReset(50);
  const js = module("builtin.abc", true);
  const methods = js.slice(js.indexOf("const F = ["));
  assert.doesNotMatch(methods, /;;\n|\};\n|[ \t]\n|\n\n/);
});

/** Pool strings of the fill cases: names, then a string that needs escaping in JavaScript. */
const FILL_STRINGS = [
  "",
  "Object",
  "int",
  "A",
  "B",
  ...Array.from({ length: 20 }, (_, i) => `a${i}`),
  "b0",
  "b1",
  "b2",
  'quote " backslash \\ line\n sep  </script>',
];
/** The multiname naming `name`; FILL_STRINGS[k] is pool string k + 1, named by multiname k. */
const fillName = (name: string) => FILL_STRINGS.indexOf(name);
const ESCAPED = FILL_STRINGS.length - 1;
const SLOT_TRAIT = 0;

/** An ABC defining class `name` extending `base`, with `slots`, over FILL_STRINGS' pool. */
function fillClass(name: string, base: string, slots: Trait[]): Uint8Array {
  return abc(
    {
      strings: FILL_STRINGS,
      ints: [-7],
      namespaces: [[0x16, ...u30(1)]],
      multinames: FILL_STRINGS.slice(1).map((_, i) => [0x07, ...u30(1), ...u30(i + 2)]),
    },
    tables({
      methods: [{}, {}, {}],
      classes: [
        {
          instance: { name: fillName(name), base: fillName(base), init: 0, traits: slots },
          init: 1,
        },
      ],
      scripts: [{ init: 2, traits: [{ name: fillName(name), kind: 4, id: 1, index: 0 }] }],
      bodies: [{ method: 2 }],
    }),
  );
}

/** The fills of a module's traits, as functions, in the order the module lists them. */
function fills(js: string): ((o: object, v: unknown[]) => void)[] {
  return [...js.matchAll(/, fill: (\(o, v\) => \{[^\n]*?; \})/g)].map(
    (m) => new Function(`return ${m[1]}`)() as (o: object, v: unknown[]) => void,
  );
}

test("a class's fill sets every slot, its base's in another ABC too, by name, highest first", {
  skip,
}, () => {
  // A: 20 slots of int, *, a constant, a string that needs escaping and a namespace.
  const a: Trait[] = Array.from({ length: 20 }, (_, i) => ({
    name: fillName(`a${i}`),
    kind: SLOT_TRAIT,
    index: i % 2 ? 0 : fillName("int"),
  }));
  a[3] = { ...a[3], value: 1, valueKind: 0x03 };
  a[5] = { ...a[5], value: ESCAPED + 1, valueKind: 0x01 };
  a[7] = { ...a[7], value: 1, valueKind: 0x08 };
  const b: Trait[] = [
    { name: fillName("b0"), kind: SLOT_TRAIT, value: ESCAPED + 1, valueKind: 0x01 },
    { name: fillName("b1"), kind: SLOT_TRAIT, index: fillName("int") },
    { name: fillName("b2"), kind: SLOT_TRAIT },
  ];
  testing.domainReset(50);
  assert.equal(
    testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true),
    0,
  );
  assert.equal(testing.domainAdd(fillClass("A", "Object", a), false), 0);
  const [fillA] = fills(testing.domainModule("") as string);
  assert.equal(testing.domainAdd(fillClass("B", "A", b), false), 0);
  const moduleB = testing.domainModule("") as string;
  const [fillB] = fills(moduleB);

  // What the runtime has from the descriptors, by slot.
  const ns = { namespace: true };
  const values: unknown[] = Array.from({ length: 23 }, (_, i) => (i % 2 ? undefined : 0));
  values[3] = -7;
  values[5] = FILL_STRINGS[ESCAPED];
  values[7] = ns;
  values[20] = FILL_STRINGS[ESCAPED];
  values[21] = 0;
  values[22] = undefined;
  // Literals where they are this ABC's or a type's default; a base's constants from v.
  const marked = values.map((value, i) => (i === 3 || i === 5 || i === 7 ? { from: i } : value));

  const o: Record<string, unknown> = {};
  fillB(o, marked);
  assert.deepEqual(
    Object.keys(o),
    Array.from({ length: 23 }, (_, i) => `$${22 - i}`),
  );
  for (let i = 0; i < 23; i++) {
    assert.deepEqual(o[`$${i}`], marked[i], `slot ${i}`);
  }

  // A's own fill writes its constants itself, but not the namespace, which the runtime makes.
  const own: Record<string, unknown> = {};
  fillA(
    own,
    values.map((value, i) => (i === 7 ? value : { not: i })),
  );
  assert.deepEqual(
    Object.keys(own),
    Array.from({ length: 20 }, (_, i) => `$${19 - i}`),
  );
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(own[`$${i}`], values[i], `A's slot ${i}`);
  }

  assert.ok(moduleB.includes('o.$20 = "quote \\" backslash \\\\ line\\x0a sep'), "escaped");
});

test("traits of no slots have no fill", { skip }, () => {
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  assert.equal(testing.domainAdd(fillClass("A", "Object", []), false), 0);
  const js = testing.domainModule("") as string;
  // The script's alone, for its slot of class A.
  assert.equal(fills(js).length, 1);
  assert.match(js, /\{ traits: \{[^\n]*, fill: \(o, v\) => \{ o\.\$0 = null; \} \}, init/);
});

/**
 * Interface I, its method m in a namespace of `kind` (URI "p:I"), class A
 * implementing it, and a script that calls m on a new A through I.
 */
function interfaceCall(kind: number): Uint8Array {
  const pool = {
    strings: ["", "Object", "I", "A", "m", "p:I"],
    namespaces: [
      [0x16, ...u30(1)],
      [kind, ...u30(6)],
    ],
    // public::Object, public::I, public::A, I's namespace::m, public::m.
    multinames: [
      [0x07, 1, 2],
      [0x07, 1, 3],
      [0x07, 1, 4],
      [0x07, 2, 5],
      [0x07, 1, 5],
    ],
  };
  // newclass I, newclass A, then new A() coerced to I and its m called through I.
  const code = [0xd0, 0x30, 0xd0, 0x20, 0x58, 0, 0x68, 2];
  code.push(0xd0, 0x60, 1, 0x30, 0x60, 1, 0x58, 1, 0x1d, 0x68, 3);
  code.push(0x5d, 3, 0x4a, 3, 0, 0x80, 2, 0x46, 4, 0, RETURNVALUE);
  return abc(
    pool,
    tables({
      methods: [{}, {}, {}, {}, {}, {}, {}],
      classes: [
        {
          instance: { name: 2, flags: 0x04, init: 0, traits: [{ name: 4, kind: 1, index: 4 }] },
          init: 1,
        },
        {
          instance: {
            name: 3,
            base: 1,
            interfaces: [2],
            init: 2,
            traits: [{ name: 5, kind: 1, index: 5 }],
          },
          init: 3,
        },
      ],
      scripts: [
        {
          init: 6,
          traits: [
            { name: 2, kind: 4, id: 1, index: 0 },
            { name: 3, kind: 4, id: 2, index: 1 },
          ],
        },
      ],
      bodies: [
        { method: 1, code: [0x47] },
        { method: 2, code: [0xd0, 0x49, 0, 0x47], maxStack: 1, localCount: 1 },
        { method: 3, code: [0x47] },
        { method: 5, code: [PUSHBYTE, 7, RETURNVALUE], maxStack: 1, localCount: 1 },
        { method: 6, code, maxStack: 4, localCount: 1, maxScopeDepth: 2 },
      ],
    }),
  );
}

test("a call through an interface reads the alias every implementing class has", { skip }, () => {
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  assert.equal(testing.domainAdd(interfaceCall(0x08), false), 0);
  const js = testing.domainModule("") as string;
  assert.match(js, /aliases: \["\$i0\.3:p:I:m", \d+\]/);
  assert.match(js, /\["\$i0\.3:p:I:m"\]\(\)/);
  assert.doesNotMatch(js, /interfaceKey/);
});

test("a member in a private namespace has no alias, and is called by the key the runtime finds", {
  skip,
}, () => {
  testing.domainReset(50);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  assert.equal(testing.domainAdd(interfaceCall(0x05), false), 0);
  const js = testing.domainModule("") as string;
  assert.doesNotMatch(js, /aliases:|"\$i/);
  assert.match(js, /\[rt\.interfaceKey\(T\[\d+\], 0, \w+\)\]\(\)/);
});
