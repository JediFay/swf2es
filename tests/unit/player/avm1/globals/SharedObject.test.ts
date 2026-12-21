// SharedObject's AS2 face in node: the .sol file it writes is the one Flash
// (adl) wrote for the same script, byte for byte, and reading it back gives
// the values; getLocal's names and paths; and the flush as a player goes.
// The date's zone offset is the zone's: adl ran in Helsinki's.
process.env.TZ = "Europe/Helsinki";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { MAX_VALUES } from "../../../../../packages/player/dist/avm1/amf.js";
import { Avm1 } from "../../../../../packages/player/dist/avm1/avm1.js";
import { Player } from "../../../../../packages/player/dist/player.js";
import { flashAssembler, script } from "../../../../avm1-script.ts";
import * as w from "../../../../swf-writer.ts";

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);

const as1 = (source: string) => w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);
const swfOf = (source: string) =>
  w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [as1(source), w.showFrame(), w.end()],
  });

function memory() {
  const stored = new Map<string, Uint8Array>();
  return {
    stored,
    storage: {
      get: (key: string) => stored.get(key) ?? null,
      set: (key: string, bytes: Uint8Array) => {
        stored.set(key, bytes.slice());
      },
      remove: (key: string) => {
        stored.delete(key);
      },
    },
  };
}

async function play(
  source: string,
  storage: ReturnType<typeof memory>["storage"],
  url = "file:///C:/so-test.swf",
) {
  const lines: string[] = [];
  const player = new Player(
    swfOf(source),
    null,
    new Avm1(codegen, { print: (l) => lines.push(l), url, storage }),
  );
  await player.start();
  return { lines, player };
}

const writer = `
var so = SharedObject.getLocal("probe");
var d = so.data;
d.n = 1.5; d.i = 42; d.neg = -0; d.nan = NaN; d.s = "hello"; d.e = ""; d.u = "\u00e4\u20ac";
d.t = true; d.f = false; d.z = null; d.un = undefined;
var a = [1, "two"]; a[3] = 4; a.name = "named"; d.a = a;
d.plain = [5, 6];
var o = {x: 1, y: {deep: "yes"}}; d.o = o; d.again = o;
d.date = new Date(1700000000000);
d.fn = function () { return 1; };
function Point() {} Object.registerClass("PointClass", Point);
var p = new Point(); p.px = 3; d.p = p;
var long = ""; for (var k = 0; k < 70; k++) { long += "0123456789"; } d.long = long;
trace("flush " + so.flush());
trace("size " + so.getSize());
trace("same " + (SharedObject.getLocal("probe") == so));
`;

test("a local save larger than the remoting value limit remains readable", async () => {
  const { storage } = memory();
  // Repeated names keep the resulting object small while exceeding the network value limit.
  const prefix = Buffer.from(
    "00bf000000005443534f00040000000000056c617267650000000000016103",
    "hex",
  );
  const file = new Uint8Array(prefix.length + MAX_VALUES * 5 + 4);
  file.set(prefix);
  for (let i = 0; i < MAX_VALUES; i++) {
    file.set([0, 1, 120, 0x01, 1], prefix.length + i * 5);
  }

  file.set([0, 0, 0x09, 0], file.length - 4);
  new DataView(file.buffer).setUint32(2, file.length - 6);
  storage.set("/C:/so-test.swf/large", file);

  const { lines } = await play('trace(SharedObject.getLocal("large").data.a.x);', storage);
  assert.deepEqual(lines, ["true"]);
});

test("a SharedObject's .sol file is Flash's, byte for byte, and reads back as it was", async () => {
  const { stored, storage } = memory();
  const { lines } = await play(writer, storage);
  assert.deepEqual(lines, ["flush true", "size 1047", "same true"]);
  const flash = new Uint8Array(
    await readFile(new URL("fixtures/shared-object-flash.sol", import.meta.url)),
  );
  assert.deepEqual(stored.get("/C:/so-test.swf/probe"), flash);

  const { lines: read } = await play(
    `var d = SharedObject.getLocal("probe").data;
    var out = []; for (var k in d) out.push(k);
    trace(out.join(","));
    trace(d.n + " " + d.i + " " + d.nan + " " + d.s + " [" + d.e + "] " + d.u + " " + d.t + " " + d.f + " " + d.z + " " + d.un);
    trace(d.a.length + " " + d.a[1] + " " + d.a[2] + " " + d.a[3] + " " + d.a.name + " " + (d.a instanceof Array));
    trace(d.plain.length + " " + d.o.y.deep + " " + (d.again == d.o) + " " + d.date.getTime() + " " + (d.date instanceof Date));
    trace(typeof d.fn + " " + d.p.px + " " + d.long.length);`,
    storage,
  );
  assert.deepEqual(read, [
    "long,p,date,again,o,plain,a,un,z,f,t,u,e,s,nan,neg,i,n",
    "1.5 42 NaN hello [] \u00e4\u20ac true false null undefined",
    "4 two undefined 4 named true",
    "2 yes true 1700000000000 true",
    "undefined 3 700",
  ]);
});

test("getLocal refuses a bad name, a secure one off HTTPS and a path that does not lead to the SWF", async () => {
  const { storage } = memory();
  const { lines } = await play(
    `trace(SharedObject.getLocal("a b") + " " + SharedObject.getLocal("x&y") + " " + SharedObject.getLocal(""));
    trace(SharedObject.getLocal("s", undefined, true));
    trace(SharedObject.getLocal("p", "/elsewhere") + " " + typeof SharedObject.getLocal("p", "/games") + " " + typeof SharedObject.getLocal("p", "/"));
    trace(typeof SharedObject.getLocal("p").data);`,
    storage,
    "http://example.test/games/game.swf",
  );
  assert.deepEqual(lines, ["null null null", "null", "null object object", "object"]);
});

test("an empty SharedObject writes nothing, clear removes its file, and a destroyed player writes what changed", async () => {
  const { stored, storage } = memory();
  const { lines, player } = await play(
    `var so = SharedObject.getLocal("save");
    trace(so.flush() + " " + so.getSize());
    so.data.level = 3; so.flush();
    so.clear();
    trace(so.getSize() + " " + so.data.level);
    so.data.coins = 7;`,
    storage,
  );
  assert.deepEqual(lines, ["true 0", "0 undefined"]);
  assert.equal(stored.size, 0);

  player.destroy();
  assert.equal(stored.size, 1);
  const { lines: read } = await play(`trace(SharedObject.getLocal("save").data.coins);`, storage);
  assert.deepEqual(read, ["7"]);
});

test("a player's SharedObjects are written as its page goes, and again only once changed, the player playing on", async () => {
  const { stored, storage } = memory();
  const { player } = await play(
    `var so = SharedObject.getLocal("save"); so.data.coins = 7;`,
    storage,
  );
  assert.equal(stored.size, 0);

  player.saveSharedObjects();
  assert.equal(stored.size, 1);
  const [key] = stored.keys();
  const written = stored.get(key);
  player.saveSharedObjects();
  assert.equal(stored.get(key), written);

  player.tick();
  const { lines } = await play(`trace(SharedObject.getLocal("save").data.coins);`, storage);
  assert.deepEqual(lines, ["7"]);
});

test("the data inside itself is written unsupported and a getter never called, as Flash writes them", async () => {
  const fixture = async (name: string) =>
    new Uint8Array(await readFile(new URL(`fixtures/shared-object-${name}.sol`, import.meta.url)));
  const { stored, storage } = memory();
  const { lines } = await play(
    `var s = SharedObject.getLocal("selfq"); s.data.me = s.data; s.data.n = 1;
    trace(s.getSize() + " " + s.flush());
    var h = SharedObject.getLocal("selfq2"); h.data.me = h.data; h.data.holes = new Array(5); var o = {}; o.back = h.data; h.data.o = o;
    h.flush();
    var g = SharedObject.getLocal("getq"); var proto = {};
    proto.addProperty("v", function () { _root.called = 1; return 7; }, null);
    var go = {}; go.__proto__ = proto; g.data.go = go; g.data.ownv = 1;
    g.data.addProperty("own", function () { _root.called = 1; return 8; }, null);
    g.flush();
    trace(_root.called);`,
    storage,
  );
  assert.deepEqual(lines, ["46 true", "undefined"]);
  assert.deepEqual(stored.get("/C:/so-test.swf/selfq"), await fixture("self"));
  assert.deepEqual(stored.get("/C:/so-test.swf/getq"), await fixture("getters"));
  // adl's file of the second is named selfq: only its name differs.
  assert.deepEqual(
    stored.get("/C:/so-test.swf/selfq2")?.subarray(24),
    (await fixture("holes")).subarray(23),
  );

  const { lines: read } = await play(
    `var d = SharedObject.getLocal("selfq2").data;
    trace(typeof d.me + " " + d.holes.length + " " + typeof d.o.back);`,
    storage,
  );
  assert.deepEqual(read, ["undefined 5 undefined"]);
});

test("a stored file that cannot be read starts empty, and one read back runs no setter", async () => {
  const { stored, storage } = memory();
  const header = [0x00, 0xbf, 0, 0, 0, 14, 0x54, 0x43, 0x53, 0x4f, 0, 4, 0, 0, 0, 0];
  stored.set("/C:/so-test.swf/short", Uint8Array.from([...header, 0, 9, 0x61]));
  stored.set("/C:/so-test.swf/long", Uint8Array.from([...header, 0xff, 0xff, 0x61, 0x62, 0, 0]));
  // A property "__proto__" holding the number 1, then "x" holding 2.
  const proto = [
    0,
    9,
    ...new TextEncoder().encode("__proto__"),
    0,
    0x3f,
    0xf0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  stored.set(
    "/C:/so-test.swf/set",
    Uint8Array.from([
      ...header,
      0,
      3,
      0x73,
      0x65,
      0x74,
      0,
      0,
      0,
      0,
      ...proto,
      0,
      1,
      0x78,
      0,
      0x40,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]),
  );
  const { lines } = await play(
    `var out = [];
    out.push(typeof SharedObject.getLocal("short").data + SharedObject.getLocal("short").getSize());
    out.push(typeof SharedObject.getLocal("long").data);
    Object.prototype.addProperty("x", function () { return "getter"; }, function () { _root.set = 1; });
    var d = SharedObject.getLocal("set").data;
    out.push(d.x + " " + _root.set + " " + (d.__proto__ == Object.prototype));
    trace(out.join(" | "));`,
    storage,
  );
  assert.deepEqual(lines, ["object0 | object | 2 undefined true"]);
});

test("a typed object is written by the name last registered for its constructor, in its case, no getter called", async () => {
  // Up to SWF 6 the names fold for lookups, but the .sol keeps the case given (the corpus's
  // amf_swf6_case_insensitive_typed_objects writes the same names over NetConnection); a
  // __constructor__ that is a getter types nothing and is not called.
  const { stored, storage } = memory();
  const source = `function C() {} Object.registerClass("My.First", C); Object.registerClass("My.Class", C);
var d = SharedObject.getLocal("typed").data; d.p = new C();
var q = {}; q.addProperty("__constructor__", function () { trace("called"); return C; }, null); d.q = q;
trace("flush " + SharedObject.getLocal("typed").flush());`;
  const lines: string[] = [];
  const tags = [w.doAction([...script(source, 6)(flashAssembler()).end().bytes()]), w.showFrame()];
  const player = new Player(
    w.swf({ version: 6, width: 10, height: 10, frameCount: 1, tags: [...tags, w.end()] }),
    null,
    new Avm1(codegen, { print: (l) => lines.push(l), url: "file:///C:/so-test.swf", storage }),
  );
  await player.start();

  assert.deepEqual(lines, ["flush true"]);
  const text = Buffer.from([...stored.values()][0]).toString("latin1");
  assert.ok(text.includes("\x00\x01p\x10\x00\x08My.Class"), JSON.stringify(text));
  assert.ok(text.includes("\x00\x01q\x03"), JSON.stringify(text));
});

test("an XML document is written as its text among the references, and read back so, as Flash Player 32", async () => {
  // Its reader counts no XML, so a reference after one finds the object before (Flash Player
  // 32 reads b as undefined, and d, which points past what it has read, too).
  const { stored, storage } = memory();
  const { lines } = await play(
    `var so = SharedObject.getLocal("a1xmlref", "/");
    var x = new XML("<a><b/></a>");
    so.data.a = x; so.data.b = x; so.data.n = x.firstChild;
    so.data.c = {k: 1}; so.data.d = so.data.c; so.data.e = [x, so.data.c];
    trace("flush " + so.flush());`,
    storage,
  );
  assert.deepEqual(lines, ["flush true"]);
  const flash = new Uint8Array(
    await readFile(new URL("fixtures/shared-object-xml.sol", import.meta.url)),
  );
  assert.deepEqual(stored.get("//a1xmlref"), flash);

  const { lines: read } = await play(
    `var d = SharedObject.getLocal("a1xmlref", "/").data;
    trace((d.a instanceof XML) + " " + d.a + " " + d.a.firstChild.nodeName);
    trace(d.b + " " + d.n + " " + d.c.k + " " + d.d);`,
    storage,
  );
  assert.deepEqual(read, ["true <a><b /></a> a", "undefined undefined 1 undefined"]);
});

test("objects that hold native data are written unsupported, outside the references, as Flash Player 32", async () => {
  // Each as data.a, then an object twice: its second sight is reference 1 (the data object
  // is 0) where the first took none. A plain object of a native class's prototype, as an
  // AS1 subclass's, or Color, Point and Rectangle, are their properties.
  const natives = [
    "new Sound()",
    "new Number(5)",
    'new String("s")',
    "new Boolean(true)",
    "new TextFormat()",
    "new LoadVars()",
    "new LocalConnection()",
    "new NetConnection()",
    "new MovieClipLoader()",
    'SharedObject.getLocal("other")',
    "new flash.display.BitmapData(2, 2)",
    "new flash.display.BitmapData(2, 2).clone()",
    "new flash.geom.ColorTransform()",
    "new flash.filters.BlurFilter()",
    "new flash.filters.GlowFilter().clone()",
    'new XML("<a><b/></a>").firstChild',
    'new XMLNode(1, "n")',
    'new XML("<a/>").cloneNode(true)',
    "new TextField.StyleSheet()",
  ];
  const plain = [
    "new Color(_root)",
    "new flash.geom.Point(1, 2)",
    "(function () { function S() {} S.prototype = new Sound(); return new S(); })()",
  ];
  const { stored, storage } = memory();
  const cases = [...natives, ...plain];
  await play(
    cases
      .map(
        (made, i) =>
          `var so${i} = SharedObject.getLocal("n${i}"); so${i}.data.a = ${made};
          so${i}.data.b = {}; so${i}.data.c = so${i}.data.b; so${i}.flush();`,
      )
      .join("\n"),
    storage,
  );

  for (const [i, made] of cases.entries()) {
    const file = stored.get(`/C:/so-test.swf/n${i}`) as Uint8Array;
    // After the header and the name, the AMF version, then "a" and its marker.
    const a = file[18 + `n${i}`.length + 4 + 3];
    const c = Buffer.from(file).indexOf(Buffer.from([0, 1, 0x63, 0x07]));
    if (i < natives.length) {
      assert.equal(a, 0x0d, made);
      assert.deepEqual([...file.subarray(c + 4, c + 6)], [0, 1], made);
    } else {
      assert.equal(a, 0x03, made);
      assert.deepEqual([...file.subarray(c + 4, c + 6)], [0, 2], made);
    }
  }
});

test("a typed object is read back as its registered class: its properties, then its constructor", async () => {
  // Flash Player 32: the constructor runs once, with no arguments, on the object its
  // properties are already set on, which wins where they meet.
  const { storage } = memory();
  const source = `function Foo(a) {
    _global.args = arguments.length; _global.count = (_global.count == undefined ? 0 : _global.count) + 1;
    _global.sawX = this.x; this.x = 1; this.made = "ctor";
  }
  Foo.prototype.hello = function () { return "hi " + this.y; };
  Object.registerClass("FooAlias", Foo);`;
  await play(
    `${source}
    var foo = new Foo(); foo.x = 99; foo.y = 2; delete foo.made;
    var so = SharedObject.getLocal("typed"); so.data.foo = foo; so.flush();`,
    storage,
  );

  const { lines } = await play(
    `${source}
    var foo = SharedObject.getLocal("typed").data.foo;
    trace(foo.x + " " + foo.made + " " + foo.hello() + " " + (foo instanceof Foo) + " " + (foo.__constructor__ == Foo));
    trace(_global.count + " " + _global.args + " " + _global.sawX);`,
    storage,
  );
  assert.deepEqual(lines, ["1 ctor hi 2 true true", "1 0 99"]);
});

test("a typed object's constructor that stops the script leaves the save whole, and one that asks for the save gets it", async () => {
  const { stored, storage } = memory();
  const source = `function Foo() {
    if (_global.mode == "deep") { this.r(); }
    if (_global.mode == "again") { _global.inner = SharedObject.getLocal("save"); }
  }
  Foo.prototype.r = function () { this.r(); };
  Object.registerClass("FooAlias", Foo);`;
  await play(
    `${source}
    var so = SharedObject.getLocal("save"); so.data.level = 42; so.data.foo = new Foo(); so.data.gold = 9;
    so.flush();`,
    storage,
  );
  const saved = stored.get("/C:/so-test.swf/save");
  assert.ok(saved);

  // Stopped for recursing too deep, as any script would be: the bytes were read, so the
  // save holds them, and what the player writes as it goes is the save again.
  const deep = await play(
    `${source}
    _global.mode = "deep"; trace("before"); var so = SharedObject.getLocal("save"); trace("after");`,
    storage,
  );
  deep.player.destroy();
  assert.deepEqual(stored.get("/C:/so-test.swf/save"), saved);
  assert.equal(deep.lines[0], "before");
  assert.ok(!deep.lines.includes("after"), JSON.stringify(deep.lines));

  const { lines } = await play(
    `${source}
    _global.mode = "again"; var so = SharedObject.getLocal("save");
    trace(so.data.level + " " + so.data.gold + " " + (so.data.foo instanceof Foo) + " " + (_global.inner == so) + " " + _global.inner.data.level);`,
    storage,
  );
  assert.deepEqual(lines, ["42 9 true true 42"]);
});

test("getLocal's paths are Flash Player 32's: a slash implied at the start and dropped at the end, % in a name", async () => {
  const { stored, storage } = memory();
  const { lines } = await play(
    `var paths = ["/games", "/games/", "games", "games/", "/games/game.swf/", "//", "/games//", "", "/gam"];
    var out = [];
    for (var i = 0; i < paths.length; i++) {
      var so = SharedObject.getLocal("p", paths[i]);
      out.push(so == null ? "null" : so == SharedObject.getLocal("p", "/games") ? "games" : "other");
    }
    trace(out.join(" "));
    var own = SharedObject.getLocal("p", "/games/game.swf/");
    trace((own == SharedObject.getLocal("p")) + " " + typeof SharedObject.getLocal("a%b"));
    own.data.v = 1; own.flush();
    var g = SharedObject.getLocal("p", "games/"); g.data.v = 2; g.flush();
    var data = own.data; own.data = 5;
    trace((own.data == data) + " " + own.getSize());`,
    storage,
    "http://example.test/games/game.swf",
  );
  assert.deepEqual(lines, [
    "games games games games other null null null null",
    "true object",
    "true 36",
  ]);
  assert.deepEqual([...stored.keys()].sort(), [
    "example.test/games/game.swf/p",
    "example.test/games/p",
  ]);
});

test("a save swf2es kept under a directory named with a slash at its end is found and moved", async () => {
  const { stored, storage } = memory();
  await play(
    `var so = SharedObject.getLocal("p", "/games"); so.data.v = 7; so.flush();`,
    storage,
    "http://example.test/games/game.swf",
  );
  // As swf2es 0.1.63 kept getLocal("p", "/games/").
  stored.set("example.test/games//p", stored.get("example.test/games/p") as Uint8Array);
  stored.delete("example.test/games/p");

  const { lines } = await play(
    `trace(SharedObject.getLocal("p", "/games/").data.v);`,
    storage,
    "http://example.test/games/game.swf",
  );
  assert.deepEqual(lines, ["7"]);
  assert.deepEqual([...stored.keys()], ["example.test/games/p"]);
});

test("a save under a directory named with a slash at its end is kept when the save in its place exists", async () => {
  // swf2es 0.1.63 kept "/games/" and "/games" apart: either may be the one played last, so the
  // one without the slash is read and the other left as it is.
  const { stored, storage } = memory();
  const url = "http://example.test/games/game.swf";
  await play(
    `var so = SharedObject.getLocal("p", "/games"); so.data.v = 8; so.flush();`,
    storage,
    url,
  );
  const legacy = Uint8Array.of(1, 2, 3);
  stored.set("example.test/games//p", legacy);

  const { lines } = await play(
    `trace(SharedObject.getLocal("p", "/games/").data.v);`,
    storage,
    url,
  );
  assert.deepEqual(lines, ["8"]);
  assert.deepEqual([...stored.keys()].sort(), ["example.test/games//p", "example.test/games/p"]);
  assert.deepEqual(stored.get("example.test/games//p"), legacy);
});

test("loaded AVM1 child SWF keys SharedObject by its own URL and only migrates same-origin default saves", async () => {
  const { stored, storage } = memory();
  // Seed a save written previously under the main SWF's own path.
  await play(
    `var so = SharedObject.getLocal("save");
     so.data.fromMain = "yes";
     so.flush();`,
    storage,
    "https://host.test/app/loader.swf",
  );

  // A cross-origin child SWF cannot read the main SWF's default save or pass the main SWF's path.
  const crossChild = swfOf(`
    var own = SharedObject.getLocal("save");
    var outside = SharedObject.getLocal("save", "/app");
    trace("cross own=" + own.data.fromMain + " outside=" + outside);
    own.data.child = "ok";
    own.flush();
  `);
  const crossLines: string[] = [];
  const crossPlayer = new Player(
    swfOf(`
      this.createEmptyMovieClip("box", 1);
      box.loadMovie("https://other.test/sub/child.swf");
    `),
    null,
    new Avm1(codegen, {
      print: (l) => crossLines.push(l),
      url: "https://host.test/app/loader.swf",
      storage,
      fetch: async ({ url }) => {
        if (url === "https://other.test/sub/child.swf") {
          return { bytes: crossChild, status: 200, headers: [], url };
        }

        throw new Error(`unexpected fetch ${url}`);
      },
    }),
  );
  await crossPlayer.start();
  for (let i = 0; i < 4; i++) {
    crossPlayer.tick();
    await new Promise((r) => setTimeout(r, 0));
  }

  assert.deepEqual(crossLines, ["cross own=undefined outside=null"]);
  assert.ok(stored.has("other.test/sub/child.swf/save"));
  // With no loader's save to fall back to, it is never marked migrated.
  assert.ok(!stored.has("other.test/sub/child.swf/save#migrated"));

  // A same-origin child SWF reads the legacy main-keyed default save when its own key is empty,
  // writes back to its own key, and still shares "/" without migrating "/" from the own-path key.
  const sameChild = swfOf(`
    var own = SharedObject.getLocal("save");
    var root = SharedObject.getLocal("save", "/");
    trace("same own=" + own.data.fromMain + " root=" + root.data.fromMain);
    own.data.updated = 2;
    own.flush();
  `);
  const sameLines: string[] = [];
  const samePlayer = new Player(
    swfOf(`
      this.createEmptyMovieClip("box", 1);
      box.loadMovie("https://host.test/app/game.swf");
    `),
    null,
    new Avm1(codegen, {
      print: (l) => sameLines.push(l),
      url: "https://host.test/app/loader.swf",
      storage,
      fetch: async ({ url }) => {
        if (url === "https://host.test/app/game.swf") {
          return { bytes: sameChild, status: 200, headers: [], url };
        }

        throw new Error(`unexpected fetch ${url}`);
      },
    }),
  );
  await samePlayer.start();
  for (let i = 0; i < 4; i++) {
    samePlayer.tick();
    await new Promise((r) => setTimeout(r, 0));
  }

  assert.deepEqual(sameLines, ["same own=yes root=undefined"]);
  assert.ok(stored.has("host.test/app/game.swf/save"));

  // Clearing a migrated same-origin child save stays empty on reopen without wiping the loader's.
  const runSameChild = async (childSource: string) => {
    const childBytes = swfOf(childSource);
    const out: string[] = [];
    const p = new Player(
      swfOf(`
        this.createEmptyMovieClip("box", 1);
        box.loadMovie("https://host.test/app/game.swf");
      `),
      null,
      new Avm1(codegen, {
        print: (l) => out.push(l),
        url: "https://host.test/app/loader.swf",
        storage,
        fetch: async ({ url }) => {
          if (url === "https://host.test/app/game.swf") {
            return { bytes: childBytes, status: 200, headers: [], url };
          }

          throw new Error(`unexpected fetch ${url}`);
        },
      }),
    );
    await p.start();
    for (let i = 0; i < 4; i++) {
      p.tick();
      await new Promise((r) => setTimeout(r, 0));
    }

    return out;
  };

  const clearedLines = await runSameChild(`
    var so = SharedObject.getLocal("save");
    trace("before=" + so.data.updated);
    so.clear();
  `);
  assert.deepEqual(clearedLines, ["before=2"]);

  const reopenedLines = await runSameChild(`
    var so = SharedObject.getLocal("save");
    trace("after=" + so.data.fromMain + "," + so.data.updated);
  `);
  assert.deepEqual(reopenedLines, ["after=undefined,undefined"]);
  // The loader's own save is still intact.
  assert.ok(stored.has("host.test/app/loader.swf/save"));

  // Clearing immediately on first open of a migrated save also sticks on reopen.
  const freshClear = await (async () => {
    const childBytes = swfOf(`
      var so = SharedObject.getLocal("save");
      trace("fresh=" + so.data.fromMain);
      so.clear();
    `);
    const out: string[] = [];
    const p = new Player(
      swfOf(`
        this.createEmptyMovieClip("box", 1);
        box.loadMovie("https://host.test/app/other.swf");
      `),
      null,
      new Avm1(codegen, {
        print: (l) => out.push(l),
        url: "https://host.test/app/loader.swf",
        storage,
        fetch: async ({ url }) => {
          if (url === "https://host.test/app/other.swf") {
            return { bytes: childBytes, status: 200, headers: [], url };
          }

          throw new Error(`unexpected fetch ${url}`);
        },
      }),
    );
    await p.start();
    for (let i = 0; i < 4; i++) {
      p.tick();
      await new Promise((r) => setTimeout(r, 0));
    }

    return out;
  })();
  assert.deepEqual(freshClear, ["fresh=yes"]);

  const freshReopen: string[] = [];
  const freshReopenChild = swfOf(`
    var so = SharedObject.getLocal("save");
    trace("reopen=" + so.data.fromMain);
  `);
  const freshReopenPlayer = new Player(
    swfOf(`
      this.createEmptyMovieClip("box", 1);
      box.loadMovie("https://host.test/app/other.swf");
    `),
    null,
    new Avm1(codegen, {
      print: (l) => freshReopen.push(l),
      url: "https://host.test/app/loader.swf",
      storage,
      fetch: async ({ url }) => {
        if (url === "https://host.test/app/other.swf") {
          return { bytes: freshReopenChild, status: 200, headers: [], url };
        }

        throw new Error(`unexpected fetch ${url}`);
      },
    }),
  );
  await freshReopenPlayer.start();
  for (let i = 0; i < 4; i++) {
    freshReopenPlayer.tick();
    await new Promise((r) => setTimeout(r, 0));
  }

  assert.deepEqual(freshReopen, ["reopen=undefined"]);
});

test("a child's clear sticks when a same-origin loader opens it later, though a cross-origin one cleared it", async () => {
  const { stored, storage } = memory();
  /** `mainUrl`'s movie loading `childUrl`'s, which runs `childSource`: what the two trace. */
  const playChild = async (mainUrl: string, childUrl: string, childSource: string) => {
    const childBytes = swfOf(childSource);
    const out: string[] = [];
    const p = new Player(
      swfOf(`
        this.createEmptyMovieClip("box", 1);
        box.loadMovie("${childUrl}");
      `),
      null,
      new Avm1(codegen, {
        print: (l) => out.push(l),
        url: mainUrl,
        storage,
        fetch: async ({ url }) => {
          if (url === childUrl) {
            return { bytes: childBytes, status: 200, headers: [], url };
          }

          throw new Error(`unexpected fetch ${url}`);
        },
      }),
    );
    await p.start();
    for (let i = 0; i < 4; i++) {
      p.tick();
      await new Promise((r) => setTimeout(r, 0));
    }

    return out;
  };

  // Loaded cross-origin, the child writes its default save and clears it. A flush alone marks
  // nothing for a child that cannot fall back; the clear does.
  assert.deepEqual(
    await playChild(
      "https://h.test/app/loader.swf",
      "https://o.test/app/c.swf",
      `var so = SharedObject.getLocal("s");
       so.data.v = "child";
       trace("flushed " + so.flush());`,
    ),
    ["flushed true"],
  );
  assert.ok(!stored.has("o.test/app/c.swf/s#migrated"));
  await playChild(
    "https://h.test/app/loader.swf",
    "https://o.test/app/c.swf",
    `var so = SharedObject.getLocal("s");
     so.clear();`,
  );
  assert.ok(!stored.has("o.test/app/c.swf/s"));
  assert.ok(stored.has("o.test/app/c.swf/s#migrated"));

  // A loader on the child's own origin, with a save of its own under the name, loads it later:
  // the child's cleared save stays cleared rather than coming back as its loader's.
  await play(
    `var so = SharedObject.getLocal("s");
     so.data.v = "loader";
     so.flush();`,
    storage,
    "https://o.test/app/loader.swf",
  );
  assert.deepEqual(
    await playChild(
      "https://o.test/app/loader.swf",
      "https://o.test/app/c.swf",
      `trace("reopened " + SharedObject.getLocal("s").data.v);`,
    ),
    ["reopened undefined"],
  );
  assert.ok(stored.has("o.test/app/loader.swf/s"));
});

test("AVM1 localWithNetwork saves live under #localWithNet, skip http URLs, and migrate only own-path keys", async () => {
  const { stored, storage } = memory();
  // Seed legacy saves under the host bucket (as localWithFile or older desktop builds wrote).
  const seedPlayer = new Player(
    swfOf(`
      var own = SharedObject.getLocal("save");
      own.data.secret = "own";
      own.flush();
      var root = SharedObject.getLocal("shared", "/");
      root.data.secret = "root";
      root.flush();
      var dir = SharedObject.getLocal("dirsave", "/tok");
      dir.data.secret = "dir";
      dir.flush();
    `),
    null,
    new Avm1(codegen, {
      url: "file://file/tok/game.swf",
      sandboxType: "localWithFile",
      storage,
    }),
  );
  await seedPlayer.start();
  assert.ok(stored.has("file/tok/game.swf/save"));
  assert.ok(stored.has("file//shared"));

  // A localWithNetwork SWF migrates its own-path save, writes under #localWithNet, and never sees "/" or directory saves.
  const netLines: string[] = [];
  const netPlayer = new Player(
    swfOf(`
      var own = SharedObject.getLocal("save");
      var root = SharedObject.getLocal("shared", "/");
      var dir = SharedObject.getLocal("dirsave", "/tok");
      trace(own.data.secret + " " + root.data.secret + " " + dir.data.secret);
      own.data.updated = true;
      own.flush();
      root.data.net = 1;
      root.flush();
    `),
    null,
    new Avm1(codegen, {
      print: (l) => netLines.push(l),
      url: "file://file/tok/game.swf",
      sandboxType: "localWithNetwork",
      storage,
    }),
  );
  await netPlayer.start();
  assert.deepEqual(netLines, ["own undefined undefined"]);
  assert.ok(stored.has("#localWithNet/tok/game.swf/save"));
  assert.equal(stored.has("file/tok/game.swf/save"), false);
  assert.ok(stored.has("#localWithNet//shared"));

  // Clearing a migrated desktop localWithNetwork save stays empty on reopen.
  const clearPlayer = new Player(
    swfOf(`var own = SharedObject.getLocal("save"); own.clear();`),
    null,
    new Avm1(codegen, {
      url: "file://file/tok/game.swf",
      sandboxType: "localWithNetwork",
      storage,
    }),
  );
  await clearPlayer.start();

  const reopenLines: string[] = [];
  const reopenPlayer = new Player(
    swfOf(`var own = SharedObject.getLocal("save"); trace("reopen=" + own.data.secret);`),
    null,
    new Avm1(codegen, {
      print: (l) => reopenLines.push(l),
      url: "file://file/tok/game.swf",
      sandboxType: "localWithNetwork",
      storage,
    }),
  );
  await reopenPlayer.start();
  assert.deepEqual(reopenLines, ["reopen=undefined"]);

  // An HTTP main SWF configured as localWithNetwork keys under its host, matching AS3.
  const httpPlayer = new Player(
    swfOf(`var so = SharedObject.getLocal("httpSave"); so.data.v = 1; so.flush();`),
    null,
    new Avm1(codegen, {
      url: "https://example.test/app/game.swf",
      sandboxType: "localWithNetwork",
      storage,
    }),
  );
  await httpPlayer.start();
  assert.ok(stored.has("example.test/app/game.swf/httpSave"));
});
