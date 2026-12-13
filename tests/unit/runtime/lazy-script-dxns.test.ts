// The default XML namespace of a script's methods is the public one, as
// avmplus makes every script's scope chain (ScriptEnv::createScriptScope,
// core/MethodEnv.cpp), whatever is set where the script is first needed.
// Scripts A (class C, function qa) and B (functions fb, qb) are
// initialized lazily. The entry's run sets urn:caller and calls middleNew,
// which only constructs C, and middleCall, which only calls fb; neither
// checks the namespace on entry, so each first touches its script with
// urn:caller current. The entry then traces qa() and qb(), each
// new QName("l").uri in its own script's namespace. avmshell prints "" and
// "" (oracle/cases.ts compares only errors, so this test holds it here).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runSwf2es } from "../../conformance/swf2es.ts";
import { abc, tables, u30 } from "../codegen/abc-builder.ts";

const generated = new URL("../../../oracle/avmplus/generated/", import.meta.url);
const skip = !existsSync(generated) && "oracle/avmplus missing";

const strings = [
  "trace", // 1
  "", // 2
  "QName", // 3
  "uri", // 4
  "C", // 5
  "qa", // 6
  "fb", // 7
  "qb", // 8
  "run", // 9
  "middleNew", // 10
  "middleCall", // 11
  "urn:caller", // 12
  "l", // 13
  "Object", // 14
];
const q = (s: number) => [0x07, ...u30(1), ...u30(s)];
const pool = {
  strings,
  namespaces: [[0x16, ...u30(2)]],
  // 1 trace, 2 QName, 3 uri, 4 C, 5 qa, 6 fb, 7 qb, 8 run, 9 middleNew, 10 middleCall, 11 Object
  multinames: [q(1), q(3), q(4), q(5), q(6), q(7), q(8), q(9), q(10), q(11), q(14)],
};

const GETLOCAL0 = 0xd0;
const PUSHSCOPE = 0x30;
const POPSCOPE = 0x1d;
const GETSCOPEOBJECT = 0x65;
const GETLEX = 0x60;
const NEWCLASS = 0x58;
const INITPROPERTY = 0x68;
const RETURNVOID = 0x47;
const RETURNVALUE = 0x48;
const CONSTRUCTSUPER = 0x49;
const FINDPROPSTRICT = 0x5d;
const PUSHSTRING = 0x2c;
const CONSTRUCTPROP = 0x4a;
const GETPROPERTY = 0x66;
const CALLPROPVOID = 0x4f;
const CALLPROPERTY = 0x46;
const DXNS = 0x06;
const POP = 0x29;

const readQName = [
  GETLOCAL0,
  PUSHSCOPE,
  ...[FINDPROPSTRICT, 2, PUSHSTRING, 13, CONSTRUCTPROP, 2, 1, GETPROPERTY, 3, RETURNVALUE],
];
const traceCall = (mn: number) => [
  FINDPROPSTRICT,
  1,
  FINDPROPSTRICT,
  mn,
  CALLPROPERTY,
  mn,
  0,
  CALLPROPVOID,
  1,
  1,
];

/** The three scripts, the last the entry. */
const bytes = abc(
  pool,
  tables({
    methods: [
      {}, // 0 script A init
      {}, // 1 C iinit
      {}, // 2 C cinit
      {}, // 3 qa
      {}, // 4 script B init
      {}, // 5 fb
      {}, // 6 qb
      {}, // 7 entry init
      { flags: 0x40 }, // 8 run, sets dxns
      {}, // 9 middleNew
      {}, // 10 middleCall
    ],
    classes: [{ instance: { name: 4, base: 11, flags: 1, init: 1 }, init: 2 }],
    scripts: [
      {
        init: 0,
        traits: [
          { name: 4, kind: 4, id: 1, index: 0 },
          { name: 5, kind: 1, id: 0, index: 3 },
        ],
      },
      {
        init: 4,
        traits: [
          { name: 6, kind: 1, id: 0, index: 5 },
          { name: 7, kind: 1, id: 0, index: 6 },
        ],
      },
      {
        init: 7,
        traits: [
          { name: 8, kind: 1, id: 0, index: 8 },
          { name: 9, kind: 1, id: 0, index: 9 },
          { name: 10, kind: 1, id: 0, index: 10 },
        ],
      },
    ],
    bodies: [
      {
        method: 0,
        maxStack: 2,
        maxScopeDepth: 2,
        code: [
          ...[GETLOCAL0, PUSHSCOPE, GETSCOPEOBJECT, 0, GETLEX, 11, PUSHSCOPE, GETLEX, 11],
          ...[NEWCLASS, 0, POPSCOPE, INITPROPERTY, 4, RETURNVOID],
        ],
      },
      {
        method: 1,
        initScopeDepth: 3,
        maxScopeDepth: 4,
        code: [GETLOCAL0, PUSHSCOPE, GETLOCAL0, CONSTRUCTSUPER, 0, RETURNVOID],
      },
      { method: 2, initScopeDepth: 2, maxScopeDepth: 3, code: [GETLOCAL0, PUSHSCOPE, RETURNVOID] },
      { method: 3, maxStack: 2, maxScopeDepth: 1, code: readQName },
      { method: 4, maxScopeDepth: 1, code: [GETLOCAL0, PUSHSCOPE, RETURNVOID] },
      { method: 5, maxScopeDepth: 1, code: [GETLOCAL0, PUSHSCOPE, RETURNVOID] },
      { method: 6, maxStack: 2, maxScopeDepth: 1, code: readQName },
      {
        method: 7,
        maxStack: 3,
        maxScopeDepth: 1,
        code: [
          ...[GETLOCAL0, PUSHSCOPE, FINDPROPSTRICT, 8, CALLPROPVOID, 8, 0],
          ...traceCall(5),
          ...traceCall(7),
          RETURNVOID,
        ],
      },
      {
        method: 8,
        maxStack: 1,
        maxScopeDepth: 1,
        code: [
          GETLOCAL0,
          PUSHSCOPE,
          ...[DXNS, 12, FINDPROPSTRICT, 9, CALLPROPVOID, 9, 0],
          ...[FINDPROPSTRICT, 10, CALLPROPVOID, 10, 0, RETURNVOID],
        ],
      },
      {
        method: 9,
        maxStack: 1,
        maxScopeDepth: 1,
        code: [GETLOCAL0, PUSHSCOPE, FINDPROPSTRICT, 4, CONSTRUCTPROP, 4, 0, POP, RETURNVOID],
      },
      {
        method: 10,
        maxStack: 1,
        maxScopeDepth: 1,
        code: [GETLOCAL0, PUSHSCOPE, FINDPROPSTRICT, 6, CALLPROPVOID, 6, 0, RETURNVOID],
      },
    ],
  }),
);

test("a lazily initialized script's methods have the public default XML namespace", {
  skip,
}, async () => {
  const builtins = ["builtin.abc", "shell_toplevel.abc"].map(
    (f) => new Uint8Array(readFileSync(new URL(f, generated))),
  );
  assert.deepEqual(await runSwf2es(builtins, bytes), ["", ""]);
});
