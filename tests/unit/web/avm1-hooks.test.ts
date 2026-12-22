// The page's hooks on an ActionScript 1 and 2 movie's functions, and what
// it can ask of its objects, in node at SWF 6 to 8: which calls a hook
// takes and which it leaves, the function staying the SWF's own object,
// the name followed onto a function made anew, `super`, `new`, exceptions
// both ways, and what a hook does not hold.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  type Avm1Call,
  type Avm1Clip,
  type Avm1Movie,
  type Avm1Object,
  avm1Controls,
} from "../../../packages/web/dist/avm1-scripting.js";
import { flashAssembler, script } from "../../avm1-script.ts";
import * as w from "../../swf-writer.ts";
import { files, movie as movieNet, play, take } from "../player/avm1/network.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** A handle, whose members are handles or values, and which may be called. */
type Handle = { [member: string]: Handle } & ((...args: unknown[]) => unknown);

/** What the page's reportError was given: node has none. */
let reported: unknown[] = [];
beforeEach(() => {
  reported = [];
  (globalThis as { reportError?: unknown }).reportError = (error: unknown) => reported.push(error);
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, "reportError");
});

async function movie(
  source: string,
  version = 8,
  placed: Uint8Array[] = [],
  options: Parameters<typeof play>[1] = {},
) {
  const played = await play(source, options, version, placed);
  const m = avm1Controls(played.avm1, played.player.stage);
  return { ...played, m, root: m.root as unknown as Handle, global: m.global as unknown as Handle };
}

/** A hook that says `word`, its arguments, and calls on with them. */
const says =
  (lines: string[], word: string) =>
  (call: Avm1Call<object>): unknown => {
    lines.push([word, ...call.args].join(" "));
    return call.original(...call.args);
  };

/** A class in a package, one that extends it as ActionScript 1 does, and an object of each. */
const CLASSES = `
  _global.game = new Object();
  game.Base = function(n) { if (arguments.length) { this.n = n; trace("base " + n); } };
  game.Base.prototype.move = function(d) { trace("move " + this.n + " " + d); return d + 1; };
  game.Base.create = function(n) { return new game.Base(n); };
  game.Sub = function(n) { super(n); trace("sub " + n); };
  game.Sub.prototype = new game.Base();
  game.Sub.prototype.move = function(d) { return super.move(d * 2) + 100; };
  var a = new game.Base("a"); var b = new game.Base("b"); var s = new game.Sub("s");
  var early = a.move;
  function run(o, d) { return o.move(d); }
  function named(o, d) { var n = "move"; return o[n](d); }
  function by(f, o, d) { return f.call(o, d); }
  function made(n) { return new game.Base(n).n; }
  function statically(n) { return game.Base.create(n).n; }
  function look() {
    var names = ""; for (var k in a) { names += k + ";"; }
    return names + typeof a.move + (a.move === early) + (a.move === b.move) + a.hasOwnProperty("move");
  }`;

for (const version of [6, 7, 8]) {
  test(`SWF ${version}: a class's method, hooked for its instances`, async () => {
    const p = await movie(CLASSES, version);
    const { m, root, global, lines } = p;
    lines.length = 0;
    const before = root.look();
    const calls: unknown[] = [];
    const off = m.hook("game.Base", "move", (call: Avm1Call<Handle>) => {
      calls.push(call.self?.n, ...call.args);
      return (call.original(call.args[0] * 10) as number) + 0.5;
    });

    assert.equal(root.run(root.a, 1), 11.5);
    assert.equal(root.named(root.b, 2), 21.5);
    assert.equal(root.by(root.early, root.b, 3), 31.5);
    assert.equal(root.a.move(4), 41.5, "from the page");
    assert.deepEqual(calls.splice(0), ["a", 1, "b", 2, "b", 3, "a", 4]);
    // An override runs in the hook's place, whose super call is hooked.
    assert.equal(root.run(root.s, 5), 201.5 - 100 + 100);
    assert.deepEqual(calls.splice(0), ["s", 10]);
    assert.deepEqual(take(p), ["move a 10", "move b 20", "move b 30", "move a 40", "move s 100"]);
    assert.equal(root.look(), before, "the same function to the SWF");

    // Hooks run in the order added, on the prototype's handle too, and come off one at a time.
    const second = m.hook(global.game.Base.prototype, "move", says(lines, "second"));
    const third = m.hook("game.Base", "move", says(lines, "third"));
    root.run(root.a, 1);
    assert.deepEqual(take(p), ["second 10", "third 10", "move a 10"]);
    second();
    off();
    root.run(root.a, 1);
    assert.deepEqual(take(p), ["third 1", "move a 1"]);
    third();
    assert.equal(root.run(root.a, 1), 2);
    assert.deepEqual(take(p), ["move a 1"]);
    assert.equal(root.look(), before);
  });

  test(`SWF ${version}: statics and constructors`, async () => {
    const p = await movie(CLASSES, version);
    const { m, root, global, lines } = p;
    lines.length = 0;
    const offs = [
      m.hook("game.Base", "static create", (call) => call.original(`${call.args[0]}!`)),
      m.hook(global.game, "Base", says(lines, "new")),
    ];
    assert.equal(root.statically("c"), "c!");
    assert.equal(root.made("d"), "d");
    // `super()` runs it on the subclass's instance.
    m.create("game.Sub", "e");
    assert.deepEqual(take(p), ["new c!", "base c!", "new d", "base d", "new e", "base e", "sub e"]);
    assert.equal(m.create<Handle>("game.Base", "f").n, "f");
    assert.deepEqual(take(p), ["new f", "base f"]);
    for (const off of offs) {
      off();
    }

    root.statically("c");
    assert.deepEqual(take(p), ["base c"]);
  });

  test(`SWF ${version}: one clip's function, and no other's`, async () => {
    const p = await movie(
      `MovieClip.prototype.toggle = function(v) { trace("toggle " + this._name + " " + v); return this._name; };
      function clip(n, d) { var c = _root.createEmptyMovieClip(n, d); c.onRelease = c.toggle; return c; }
      clip("ship", 1); clip("other", 2);
      function shared(v) { trace("shared " + v); }
      ship.own = shared; other.own = shared;
      ship.alone = function(v) { trace("alone " + v); };
      other.taken = ship.alone;
      function call(o, n, v) { return o[n](v); }
      ship.onEnterFrame = function() { trace(this._name + " entered"); };
      Key.onKeyDown = function() { trace("down"); }; Key.addListener(Key);
      function press() { Key.broadcastMessage("onKeyDown"); }
      function bare(f) { var o = new Object(); o._name = "none"; return f.call(o, 6); }
      function back(f, v) { f(v); }`,
      version,
    );
    const { m, root, lines } = p;
    const { ship, other } = root;
    const off = m.hook(ship, "toggle", (call) => {
      lines.push(`hook ${call.self?._name}`);
      return `${call.original(...call.args)}?`;
    });
    assert.equal(root.call(ship, "toggle", 1), "ship?");
    assert.equal(root.call(other, "toggle", 2), "other");
    // The handler set before is the same function, on the same clip.
    assert.equal(root.call(ship, "onRelease", 3), "ship?");
    assert.equal(root.call(other, "onRelease", 4), "other");
    assert.deepEqual(take(p), [
      "hook ship",
      "toggle ship 1",
      "toggle other 2",
      "hook ship",
      "toggle ship 3",
      "toggle other 4",
    ]);
    // One it inherits is not the clip's on another object, or on none of the movie's clips.
    assert.equal(root.bare(ship.toggle), "none");
    assert.deepEqual(take(p), ["toggle none 6"]);
    off();
    assert.equal(root.call(ship, "toggle", 1), "ship");

    // A function of the clip's own is its own wherever it is called,
    // but where another has the same one under the same name.
    // The player's own calls of the handler.
    lines.length = 0;
    m.hook(ship, "onEnterFrame", says(lines, "frame"));
    m.hook(m.global.Key, "onKeyDown", says(lines, "key"));
    p.player.tick();
    root.press();
    p.player.tick();
    assert.deepEqual(take(p), ["frame", "ship entered", "key", "down", "frame", "ship entered"]);

    lines.length = 0;
    m.hook(ship, "alone", says(lines, "hook"));
    m.hook(ship, "own", says(lines, "hook"));
    root.call(ship, "alone", 1);
    root.call(other, "taken", 2);
    root.back(ship.alone, 3);
    root.call(ship, "own", 4);
    root.call(other, "own", 5);
    assert.deepEqual(take(p), [
      "hook 1",
      "alone 1",
      "hook 2",
      "alone 2",
      "hook 3",
      "alone 3",
      "hook 4",
      "shared 4",
      "shared 5",
    ]);
  });

  test(`SWF ${version}: the function set anew, deleted or inherited from another`, async () => {
    const p = await movie(
      `function A() {} A.prototype.go = function() { trace("a"); };
      function B() {} B.prototype.go = function() { trace("b"); };
      var o = new A(); var kept = null;
      function go() { o.go(); }
      function own(t) { o.go = function() { trace(t); }; }
      function wrap() { o.old = o.go; o.go = function() { trace("wrap"); this.old(); }; }
      function drop() { delete o.go; }
      function late() { A.prototype.go = function() { trace("late"); }; }
      function become() { o.__proto__ = B.prototype; }
      function none() { o.go = 5; }
      function cased() { o.GO = function() { trace("cased"); }; }
      function bare() { var f = o.go; f.call(new Object()); }
      function take() { o.go = B.prototype.go; }
      o.other = function() { trace("other's"); };
      function both() { o.go = o.other; }
      function watched() { return o.watch("go", function(n, was, now) { trace("watch " + n); return now; }) + " " + o.unwatch("go") + " " + o.unwatch("go"); }`,
      version,
    );
    const { m, root, lines } = p;
    const off = m.hook(root.o, "go", says(lines, "hook"));
    const then = (change: string, ...args: unknown[]) => {
      root[change](...args);
      root.go();
      return take(p);
    };
    assert.deepEqual(then("late"), ["hook", "late"], "on the prototype");
    assert.deepEqual(then("own", "one"), ["hook", "one"]);
    assert.deepEqual(then("own", "two"), ["hook", "two"]);
    // One of the SWF's that calls the function it took the place of is one call of the hook's.
    assert.deepEqual(then("wrap"), ["hook", "wrap", "two"]);
    assert.deepEqual(then("none"), []);
    assert.deepEqual(then("own", "three"), ["hook", "three"]);
    assert.deepEqual(then("late"), ["hook", "three"], "under one of its own");
    assert.deepEqual(then("drop"), ["hook", "late"]);
    assert.deepEqual(then("become"), ["hook", "b"]);
    if (version < 7) {
      assert.deepEqual(then("cased"), ["hook", "cased"], "no case");
    }

    // The inherited function made the object's own, it is so whatever its `this`.
    root.drop();
    root.bare();
    assert.deepEqual(take(p), ["b"]);
    root.take();
    root.bare();
    assert.deepEqual(take(p), ["hook", "b"]);
    // An older hook comes to a function a newer one is on, and still runs first.
    const other = m.hook(root.o, "other", says(lines, "other"));
    assert.deepEqual(then("both"), ["hook", "other", "other's"]);
    other();
    // The SWF's own watch sees nothing of it.
    assert.equal(root.watched(), "true true false");
    assert.deepEqual(then("own", "four"), ["hook", "four"]);
    off();
    assert.deepEqual(then("own", "five"), ["five"]);
    assert.deepEqual(then("drop"), ["b"]);
  });

  test(`SWF ${version}: a class hooked by name, made anew`, async () => {
    const p = await movie(
      `_global.game = new Object();
      function make(v) {
        game.Hero = function() {}; game.Hero.prototype.go = function() { trace("go " + v); };
        game.Hero.create = function() { trace("create " + v); };
      }
      make(1); var first = new game.Hero();
      function proto() { game.Hero.prototype = new Object(); game.Hero.prototype.go = function() { trace("proto"); }; }
      function pack() { _global.game = new Object(); }
      function run() { var h = new game.Hero(); h.go(); }
      function old() { first.go(); }
      function statically() { game.Hero.create(); }`,
      version,
    );
    const { m, root, global, lines } = p;
    const first = global.game.Hero.prototype;
    const offs = [
      m.hook("game.Hero", "go", says(lines, "hook")),
      m.hook("game.Hero", "static create", says(lines, "static")),
      m.hook(first, "go", says(lines, "handle")),
    ];
    const then = (change: string, ...args: unknown[]) => {
      root[change](...args);
      root.run();
      root.statically();
      return take(p);
    };
    assert.deepEqual(then("run").slice(3), ["hook", "handle", "go 1", "static", "create 1"]);
    assert.deepEqual(then("proto"), ["hook", "proto", "static", "create 1"]);
    // A handle's hook stays on its object, and a class's on the instances made before.
    assert.deepEqual(then("make", 2), ["hook", "go 2", "static", "create 2"]);
    root.old();
    assert.deepEqual(take(p), ["hook", "handle", "go 1"]);
    root.pack();
    assert.deepEqual(then("make", 3), ["hook", "go 3", "static", "create 3"]);
    for (const off of offs) {
      off();
    }

    assert.deepEqual(then("make", 4), ["go 4", "create 4"]);
    const raw = p.avm1.realm.global as { watchers: unknown };
    assert.equal(raw.watchers, null);
  });

  test(`SWF ${version}: a function the name no longer gives`, async () => {
    const p = await movie(
      `function util(v) { trace("util " + v); }
      var o = new Object(); o.go = util; o.kept = util;
      var q = new Object(); q.other = util;
      function calls() { util(1); q.other(2); o.kept(3); }
      function change() { o.go = function() { trace("new"); this.kept(4); twin.kept(5); }; }
      function go() { o.go(); }
      function T() {} T.prototype.go = util; T.prototype.kept = util; var twin = new T(); var a = new T();
      function wrap() { T.prototype.go = function() { this.kept(6); twin.kept(7); }; }
      function both() { a.go(); }`,
      version,
    );
    const { m, root, lines } = p;
    const off = m.hook(root.o, "go", says(lines, "hook"));
    root.calls();
    assert.deepEqual(take(p), ["hook 1", "util 1", "hook 2", "util 2", "hook 3", "util 3"]);
    root.change();
    root.calls();
    assert.deepEqual(take(p), ["util 1", "util 2", "hook 3", "util 3"], "on its own object alone");
    root.go();
    assert.deepEqual(take(p), ["hook", "new", "util 4", "util 5"]);
    off();

    // In a class's hook, the last function is one call on the same object, another on another.
    m.hook(root.T.prototype as object, "go", says(lines, "hook"));
    root.wrap();
    root.both();
    assert.deepEqual(take(p), ["hook", "util 6", "hook 7", "util 7"]);
  });

  test(`SWF ${version}: getters and setters`, async () => {
    const p = await movie(
      `function Hero() { this.v = 1; }
      Hero.prototype.getHp = function() { return this.v; };
      Hero.prototype.setHp = function(v) { this.v = v; };
      Hero.prototype.addProperty("hp", Hero.prototype.getHp, Hero.prototype.setHp);
      var h = new Hero();
      function read() { return h.hp; }
      function write(v) { h.hp = v; }
      function again() { h.addProperty("hp", function() { return "again"; }, null); }`,
      version,
    );
    const { m, root } = p;
    const offGet = m.hook(root.h, "get hp", (call) => `<${call.original()}>`);
    m.hook(root.Hero.prototype, "set hp", (call) => call.original(call.args[0] * 2));
    root.write(4);
    assert.equal(root.h.v, 8);
    assert.equal(root.read(), "<8>");
    root.again();
    assert.equal(root.read(), "<again>");
    offGet();
    assert.equal(root.read(), "again");
    assert.throws(() => m.hook(root.h, "hp", () => {}), /no ActionScript function called "hp"/);
    assert.throws(() => m.hook(root.h, "set hp", () => {}), /called "set hp"/);
    take(p);
  });
}

test("a frame script that makes the function again on each loop keeps its hook", async () => {
  const frame = (source: string) =>
    w.doAction([...script(source, 7)(flashAssembler()).end().bytes()]);
  const p = await movie(
    `ship.onRelease = ship.toggle;
    function press() { ship.onRelease(); } function toggle() { ship.toggle(); }`,
    7,
    [
      w.sprite(1, 2, [
        frame('function toggle() { trace("toggle"); } this.runs = (this.runs || 0) + 1;'),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ]),
      w.place({ character: 1, depth: 1, name: "ship" }),
    ],
  );
  const { m, root, lines } = p;
  let hooks = 0;
  const off = m.hook(root.ship, "toggle", (call) => {
    hooks++;
    return call.original();
  });
  const first = root.ship.runs as unknown as number;
  for (let i = 0; i < 6; i++) {
    p.player.tick();
    root.toggle();
  }

  assert.ok((root.ship.runs as unknown as number) >= first + 2, "it looped");
  assert.equal(hooks, 6);
  // The handler has the function of the first loop still, which was hooked.
  root.press();
  assert.equal(hooks, 7);
  assert.equal(lines.length, 7);
  off();
  root.press();
  root.toggle();
  assert.equal(hooks, 7);
});

test("super in a hooked method is the next class's, and a hook may remove one after it", async () => {
  const p = await movie(
    `function A() {} A.prototype.go = function() { trace("a"); };
    function B() {} B.prototype = new A(); B.prototype.go = function() { trace("b"); super.go(); };
    function C() {} C.prototype = new B(); C.prototype.go = function() { trace("c"); super.go(); };
    var o = new C(); function go() { o.go(); }`,
  );
  const { m, root, lines } = p;
  const offs = ["A", "B", "C"].map((name) =>
    m.hook(root[name].prototype, "go", says(lines, `hook ${name}`)),
  );
  root.go();
  assert.deepEqual(take(p), ["hook C", "c", "hook B", "b", "hook A", "a"]);
  for (const off of offs) {
    off();
  }

  const last: (() => void)[] = [];
  m.hook(root.o, "go", (call) => {
    last[0]();
    return call.original();
  });
  last.push(m.hook(root.o, "go", says(lines, "removed")));
  root.go();
  assert.deepEqual(take(p), ["c", "b", "a"]);
});

test("a hooked clip a movie is loaded into", async () => {
  const p = await movie(
    `MovieClip.prototype.go = function() { trace("inherited"); };
    var c = _root.createEmptyMovieClip("c1", 1); c.go = function() { trace("own"); };
    function go() { c1.go(); } function load() { c1.loadMovie("child.swf"); }`,
    8,
    [],
    { fetch: files({ "child.swf": movieNet("this.loaded = true;") }) },
  );
  const { m, root, lines } = p;
  m.hook(root.c1, "go", says(lines, "hook"));
  root.go();
  root.load();
  for (let i = 0; i < 5 && !root.c1.loaded; i++) {
    await p.deliver();
    p.player.tick();
  }

  // Its own variables went as it loaded.
  assert.ok(root.c1.loaded);
  root.go();
  assert.deepEqual(take(p), ["hook", "own", "hook", "inherited"]);
});

test("a hooked function called on in a call that unloaded the movie runs itself", async () => {
  const p = await movie(
    "function run() { var f = go; page(); return f(1); } function go(v) { return v + 1; }",
  );
  const { m, root } = p;
  let hooks = 0;
  m.hook(root, "go", () => hooks++);
  (root as Record<string, unknown>).page = m.fn(() => p.player.destroy());
  try {
    root.run();
  } catch {
    // The page's own call ends as the movie did.
  }

  assert.deepEqual([hooks, reported], [0, []]);
});

test("a hook on a class's method runs for the clips attached of it", async () => {
  const p = await movie(
    `_global.Hero = function() { trace("made " + this._name); };
    Hero.prototype = new MovieClip();
    Hero.prototype.hit = function() { trace("hit " + this._name); };
    Object.registerClass("Sym", Hero);
    function add(n, d) { _root.attachMovie("Sym", n, d); }
    function hit() { a.hit(); b.hit(); }`,
    7,
    [w.sprite(1, 1, [w.showFrame(), w.end()]), w.exportAssets([[1, "Sym"]])],
  );
  const { m, root, global, lines } = p;
  lines.length = 0;
  m.hook("Hero", "hit", says(lines, "hook"));
  m.hook(global, "Hero", (call) => {
    lines.push(`new ${call.self?._name}`);
    return call.original();
  });
  root.add("a", 1);
  root.add("b", 2);
  root.hit();
  assert.deepEqual(take(p), [
    "new a",
    "made a",
    "new b",
    "made b",
    "hook",
    "hit a",
    "hook",
    "hit b",
  ]);
});

test("a hook on a clip placed but not yet of its class takes the class's function", async () => {
  const p = await movie(
    `MovieClip.prototype.go = function() { trace("clip"); };
    _global.Hero = function() { if (this._name == "a") { _root.page(this._parent.b); } };
    Hero.prototype = new MovieClip();
    Hero.prototype.go = function() { trace("hero"); };
    Object.registerClass("Sym", Hero);
    function go() { t.b.go(); }`,
    7,
    [
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.exportAssets([[1, "Sym"]]),
      w.sprite(2, 2, [
        w.showFrame(),
        w.place({ character: 1, depth: 1, name: "a" }),
        w.place({ character: 1, depth: 2, name: "b" }),
        w.showFrame(),
        w.end(),
      ]),
      w.place({ character: 2, depth: 1, name: "t" }),
    ],
  );
  const { m, root, lines } = p;
  root.t.gotoAndStop(1);
  let clip = "";
  (root as Record<string, unknown>).page = m.fn((b: Avm1Clip) => {
    clip = b._name;
    m.hook(b, "go", says(lines, "hook"));
  });
  root.t.gotoAndStop(2);
  root.go();
  assert.equal(clip, "b");
  assert.deepEqual(take(p), ["hook", "hero"]);
});

/** A sprite `t` whose second frame calls `cb` in a try, tracing what it caught. */
function trying(): Uint8Array[] {
  const a = flashAssembler();
  a.try("e", "catch", "finally", "end");
  script('trace("got " + _root.go(1));', 8)(a).jump("finally");
  a.label("catch");
  script('trace("caught " + e + " " + (e === _root.thrown));', 8)(a);
  a.label("finally").label("end");
  return [
    w.sprite(1, 2, [
      w.doAction([...script("stop();", 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.doAction([...a.end().bytes()]),
      w.showFrame(),
      w.end(),
    ]),
    w.place({ character: 1, depth: 1, name: "t" }),
  ];
}

test("exceptions through a hook, both ways", async () => {
  const p = await movie(
    `var thrown = new Error("own"); function go(v) { if (v) { __op("Throw", thrown); } return "fine"; }`,
    8,
    trying(),
  );
  const { m, root, lines } = p;
  const attempt = () => {
    root.t.gotoAndStop(1);
    root.t.gotoAndStop(2);
    return take(p);
  };
  let seen: unknown;
  const pass = m.hook(root, "go", (call) => {
    try {
      return call.original(...call.args);
    } catch (error) {
      seen = error;
      throw error;
    }
  });
  assert.deepEqual(attempt(), ["caught own true"], "the same value");
  assert.ok(seen instanceof Error && seen.message === "own");
  pass();

  const handles = m.hook(root, "go", (call) => {
    try {
      return call.original(1);
    } catch {
      return call.original(0);
    }
  });
  assert.deepEqual(attempt(), ["got fine"]);
  handles();

  const mine = new TypeError("mine");
  const fails = m.hook(root, "go", () => {
    throw mine;
  });
  assert.deepEqual(attempt(), ["caught mine false"]);
  assert.throws(
    () => root.go(0),
    (error) => error === mine,
  );
  fails();

  m.hook(root, "go", () => ({}));
  assert.deepEqual(attempt().length, 1);
  assert.throws(() => root.go(0), /expected a primitive or a handle/);
  assert.deepEqual([lines, reported], [[], []]);
});

test("a hook cannot keep scripts running that Flash has stopped", async () => {
  const p = await movie(
    "function go() { deep(); } function deep() { deep(); } function ok() { return 1; }",
  );
  const { m, root, avm1 } = p;
  let caught = 0;
  m.hook(root, "go", (call) => {
    try {
      return call.original();
    } catch {
      caught++;
      return "swallowed";
    }
  });
  assert.equal(root.go(), undefined);
  assert.equal(caught, 1);
  assert.ok(avm1.rt.disabled);
});

test("original after an await, and movie.self in a hook", async () => {
  const p = await movie(
    `function go(v) { trace("go " + (this === _root) + " " + v); return v; } function run() { return go(1); }`,
  );
  const { m, root } = p;
  let later: ((v: number) => unknown) | null = null;
  m.hook(root, "go", (call) => {
    assert.ok(m.self === m.root);
    assert.ok(call.self === (m.root as unknown));
    later = call.original;
    return "at once";
  });
  assert.equal(root.run(), "at once");
  assert.ok(m.self === null);
  await null;
  assert.equal((later as unknown as (v: number) => unknown)(7), 7);
  assert.deepEqual(take(p), ["go true 7"]);
});

test("what cannot be hooked is refused", async () => {
  const p = await movie(`${CLASSES} _root.createEmptyMovieClip("c", 1); var page; var n = 1;
    function drop() { c.removeMovieClip(); }`);
  const { m, root, global } = p;
  (root as Record<string, unknown>).page = m.fn(() => 1);
  const hook = () => 0;
  for (const name of ["gotoAndPlay", "page"]) {
    assert.throws(() => m.hook(root, name, hook), /not one of the SWF's own functions/, name);
  }

  assert.throws(() => m.hook(global.Array.prototype, "push", hook), /not one of the SWF's own/);
  assert.throws(() => m.hook("Array", "push", hook), /not one of the SWF's own/);
  for (const name of ["n", "none", "c", "_x", "", "static run"]) {
    assert.throws(() => m.hook(root, name, hook), /no ActionScript function called/, name);
  }

  assert.throws(
    () => m.hook("game.None", "move", hook),
    /no ActionScript class called "game.None"/,
  );
  assert.throws(() => m.hook("game", "move", hook), /no ActionScript class called "game"/);
  assert.throws(() => m.hook("game.Base", "create", hook), /called "create"/);
  assert.throws(() => m.hook({}, "move", hook), /expected a handle/);
  assert.throws(() => m.hook(root, "run", 5 as never), /expected a function's name and a hook/);
  const c = root.c;
  root.drop();
  assert.throws(() => m.hook(c, "run", hook), /this clip was removed/);
  p.lines.length = 0;
});

test("a movie no page hooks has nothing on its functions and objects, nor one whose hooks are gone", async () => {
  const p = await movie(`${CLASSES} b.watch("n", function(name, was, now) { return now + "!"; });
    function put(o, n) { o.n = n; return o.n; }`);
  const { m, root, avm1 } = p;
  const raw = (o: object, name: string) =>
    avm1.external.getMember(o, name, (v) => v) as unknown as { watchers: unknown };
  const a = raw(avm1.root.avm1 as object, "a");
  const move = raw(a, "move");
  assert.equal(Object.hasOwn(move, "call"), false);
  assert.equal(a.watchers, null);
  const direct = (move as unknown as { call: unknown }).call;
  const offs = [
    m.hook(root.a, "move", (call) => call.original()),
    m.hook(root.a, "move", (call) => call.original()),
    m.hook(root.b, "move", (call) => call.original()),
  ];
  const hooked = () => (move as unknown as { call: unknown }).call !== direct;
  assert.ok(hooked());
  assert.equal(a.watchers === null, false);
  offs[0]();
  assert.ok(hooked());
  assert.equal(a.watchers === null, false);
  offs[1]();
  assert.equal(a.watchers, null);
  assert.ok(hooked(), "by the other's");
  offs[2]();
  offs[2]();
  assert.equal(hooked(), false);
  // The SWF's own watch stays as it was.
  assert.equal(root.put(root.b, "c"), "c!");
  assert.equal(root.put(root.a, "c"), "c");
  p.lines.length = 0;
});

test("nothing kept holds a removed clip that is hooked, nor an unloaded movie", async () => {
  const source = `MovieClip.prototype.go = function() { return 1; };
    function make() { _root.createEmptyMovieClip("c", 1); return c; } function drop() { c.removeMovieClip(); }
    function run() { return d.go(); } _root.createEmptyMovieClip("d", 2);`;
  const kept: unknown[] = [];
  const removed = await movie(source);
  const clip = (() => {
    const { m, root, player } = removed;
    const c = root.make() as Handle;
    // The function is every clip's, and stays: the hook's closure has the clip's handle.
    kept.push(m.hook(c, "go", (call) => [call.original(), c._x][0]));
    c.go();
    const face = player.root.children.find((d) => d.name === "c")?.avm1 as object;
    root.drop();
    return new WeakRef(face);
  })();
  removed.player.tick();
  removed.player.tick();
  await collected(clip, "a removed clip is held");
  assert.equal(removed.root.run(), 1);

  const vm = await (async () => {
    const p = await movie(source);
    const { m, root } = p;
    kept.push(m, root.d, root.d.go);
    const off = m.hook(root.d, "go", (call) => [call.original(), root.d][0]);
    kept.push(off, m.describe(root.d));
    kept.push(m.hook("MovieClip", "go", (call) => call.original()));
    try {
      m.hook(root.d, "none", () => 0);
    } catch (error) {
      kept.push(error);
    }

    root.run();
    p.player.destroy();
    off();
    for (const use of [
      () => m.hook(root.d, "go", () => 0),
      () => m.describe(root.d),
      () => m.getDefinitionNames(),
    ]) {
      assert.throws(use, /unloaded/);
    }

    return new WeakRef(p.avm1);
  })();
  await collected(vm, "an unloaded movie is held");
  assert.equal(kept.length, 8);
});

test("a method's list of hooks loses those of the clips gone", async () => {
  const p = await movie(
    `MovieClip.prototype.go = function() { return 1; };
    function make() { _root.createEmptyMovieClip("c", 1); return c; }`,
  );
  const { m, root } = p;
  const lone = () => m.hook(root.make() as Handle, "go", (call) => call.original());
  for (let i = 0; i < 300; i++) {
    lone();
  }

  for (let i = 0; i < 5; i++) {
    p.player.tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }

  lone();
  const { external, realm } = p.avm1;
  const member = (o: object, name: string) => external.getMember(o, name, (v) => v) as object;
  const go = member(member(member(realm.global, "MovieClip"), "prototype"), "go");
  // Nothing calls the method, whose next call would drop them.
  const { hooks } = external as unknown as { hooks: { attached: WeakMap<object, unknown[]> } };
  assert.ok((hooks.attached.get(go)?.length ?? 0) < 10);
});

test("a hook on a loaded SWF's clip goes by that SWF's case", async () => {
  const child = 'function Go() { trace("go"); } function run() { GO(); } this.loaded = true;';
  const p = await movie(
    `_root.createEmptyMovieClip("c", 1); c.loadMovie("child.swf"); function plain() {}`,
    8,
    [],
    { fetch: files({ "child.swf": movieNet(child, 6) }) },
  );
  const { m, root, lines } = p;
  for (let i = 0; i < 5 && !root.c.loaded; i++) {
    await p.deliver();
    p.player.tick();
  }

  m.hook(root.c, "go", says(lines, "hook"));
  root.c.run();
  assert.deepEqual(take(p), ["hook", "go"]);
  assert.throws(() => m.hook(root, "Plain", () => 0), /called "Plain"/);
});

async function collected(ref: WeakRef<object>, what: string): Promise<void> {
  for (let i = 0; i < 10 && ref.deref(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }

  // Never the object itself: a failure would print the whole movie's graph, which takes gigabytes.
  assert.ok(ref.deref() === undefined, what);
}

test("deep data on _global and an array's elements", async () => {
  const p = await movie(
    `_global.Hero = function() {}; _global.list = null;
    for (var i = 0; i < 20000; i++) { _global.list = {next: _global.list}; }
    _global.zoo = {deep: {Last: function() {}}};
    var a = [1, 2, 3]; a.n = 1; var holes = [1, 2, 3]; holes.n = 1; delete holes[0];
    var numbers = new Object(); numbers[5] = 1;`,
  );
  const { m, root } = p;
  assert.deepEqual(m.getDefinitionNames(), ["Hero", "zoo", "zoo.deep", "zoo.deep.Last"]);
  assert.ok(m.describe(root.numbers).properties.some((d) => d.name === "5"));
  for (const list of [root.a, root.holes]) {
    const own = m.describe(list).properties.filter((d) => d.own && d.name !== "length");
    assert.deepEqual(
      own.map((d) => d.name),
      ["n"],
    );
  }
});

for (const version of [6, 7, 8]) {
  test(`SWF ${version}: what an object and a class have, and no getter called`, async () => {
    const p = await movie(
      `${CLASSES}
      game.Base.prototype.addProperty("hp", function() { trace("got"); return 1; }, null);
      _global.config = {size: 3, list: [1, 2]}; _global.helper = function() {};
      game.self = game; Object.prototype.added = function() {}; ASSetPropFlags(Object.prototype, "added", 1);
      _global.app = new game.Base("app"); app.callback = function() {};
      s.M = 1; game.Sub.prototype.m = 2;
      _root.createEmptyMovieClip("wing", 1);`,
      version,
    );
    const { m, root, global, lines } = p;
    lines.length = 0;
    assert.deepEqual(m.getDefinitionNames(), ["game", "game.Base", "game.Sub", "helper"]);

    const type = m.describe(root.s);
    assert.equal(type.type, "object");
    assert.equal(type.name, "game.Sub");
    assert.deepEqual(type.bases, ["game.Sub", "game.Base", "Object"]);
    const method = (name: string) => type.methods.find((d) => d.name === name);
    assert.deepEqual(method("move"), {
      name: "move",
      own: false,
      declaredBy: "game.Sub",
      native: false,
    });
    assert.equal(method("hasOwnProperty")?.native, true);
    assert.equal(type.methods.filter((d) => d.name === "move").length, 1);
    assert.equal(type.properties.filter((d) => /^m$/i.test(d.name)).length, version < 7 ? 1 : 2);
    const own = type.properties.filter((d) => d.own && d.name !== "M");
    assert.deepEqual(own, [
      { name: "n", own: true, declaredBy: null, type: "string", access: "readwrite" },
    ]);
    assert.deepEqual(
      type.properties.find((d) => d.name === "hp"),
      { name: "hp", own: false, declaredBy: "game.Base", type: null, access: "readonly" },
    );

    const Base = m.describe(global.game.Base);
    assert.deepEqual([Base.type, Base.name], ["function", "game.Base"]);
    assert.deepEqual(
      Base.methods.filter((d) => d.own).map((d) => d.name),
      ["create"],
    );
    assert.deepEqual(
      Base.instance?.methods.filter((d) => d.own).map((d) => [d.name, d.declaredBy]),
      [["move", "game.Base"]],
    );
    assert.equal(Base.instance?.name, "game.Base");

    const clip = m.describe(m.root);
    assert.deepEqual([clip.type, clip.name], ["movieclip", "MovieClip"]);
    assert.equal(clip.properties.find((d) => d.name === "wing")?.type, "movieclip");
    assert.equal(clip.methods.find((d) => d.name === "gotoAndPlay")?.native, true);
    assert.equal(clip.methods.find((d) => d.name === "run")?.native, false);
    const later = clip.methods.some((d) => d.name === "getNextHighestDepth");
    assert.equal(later, version > 6, "SWF 7's");
    assert.deepEqual(take(p), [], "no getter called");
    assert.equal(JSON.stringify(type).length > 0, true, "a plain snapshot");
  });
}

/** What the types let a page write, which tsc checks: never run. */
export function types(movie: Avm1Movie): void {
  interface Ship extends Avm1Clip {
    toggleBlur(on: boolean): number;
  }

  const ship = movie.root.ship as Ship;
  const off: () => void = movie.hook(ship, "toggleBlur", (call) => {
    call.self?.toggleBlur(true);
    // @ts-expect-error: a number.
    call.self?._x.toUpperCase();
    return call.original(...call.args);
  });
  off();
  movie.hook("game.Hero", "move", (call) => call.self?.gotoAndStop(1));
  movie.hook<{ hp: number }>("game.Hero", "get hp", (call) => call.self?.hp);
  movie.hook((movie.global.game as Avm1Object).Hero as object, "create", (call) => call.original());
  const names: string[] = movie.getDefinitionNames();
  const native: boolean = movie.describe(ship).methods[0].native;
  void [names, native];
}
