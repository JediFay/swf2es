// The page's scripting of an ActionScript 1 and 2 movie, in node, at SWF
// 6 to 8: _global's classes by name and constructed; JavaScript functions
// given to ActionScript, with their `this`, their exceptions both ways;
// and listeners to an object's handler events beside the SWF's own
// handler, which never sees them, the pointer and the focus included.
// What is not held once a clip is removed or the movie unloaded.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  type Avm1Clip,
  type Avm1Movie,
  type Avm1Object,
  avm1Controls,
} from "../../../packages/web/dist/avm1-scripting.js";
import { flashAssembler, script } from "../../avm1-script.ts";
import * as w from "../../swf-writer.ts";
import { play, take } from "../player/avm1/network.ts";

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

/** `source` played in a SWF of `version`, and the page's controls of it. */
async function movie(source: string, version = 8, placed: Uint8Array[] = []) {
  const played = await play(source, {}, version, placed);
  const m = avm1Controls(played.avm1, played.player.stage);
  return { ...played, played, m, root: m.root as unknown as Handle };
}

type Movie = Awaited<ReturnType<typeof movie>>;

/** A red square of `size` drawn in clip `name`, at (`x`, 0). */
const square = (name: string, x = 0, size = 4) =>
  `_root.createEmptyMovieClip("${name}", ${x + 1}); ${name}._x = ${x}; ${name}.beginFill(0xff0000);
  ${name}.lineTo(${size}, 0); ${name}.lineTo(${size}, ${size}); ${name}.lineTo(0, ${size}); ${name}.endFill();`;

function click({ player }: Movie, x: number, y: number): void {
  player.pointer?.handle("move", { x, y });
  player.pointer?.handle("down", { x, y, button: 0 });
  player.pointer?.handle("up", { x, y, button: 0 });
}

/** An ActionScript 2 class as its compiler lays one out, in a package on `_global`. */
const HERO = `
  if (!_global.game) { _global.game = new Object(); }
  _global.game.Hero = function(n) { this.name = n; this.count = arguments.length; };
  game.Hero.prototype.hello = function() { return "I am " + this.name; };
  game.Hero.made = 3;`;

for (const version of [6, 7, 8]) {
  test(`SWF ${version}: classes from _global by name and reference`, async () => {
    const p = await movie(
      `${HERO} _global.Plain = function() {}; function Local(v) { this.v = v; }`,
      version,
    );
    const { m, root } = p;
    const global = m.global as unknown as Handle;
    assert.equal(global.game.Hero.made, 3);

    const hero = m.create<Handle>("game.Hero", "Ann", 2);
    assert.equal(hero.hello(), "I am Ann");
    assert.equal(hero.count, 2);
    const byReference = m.create<Handle>(global.game.Hero, "Bo");
    assert.equal(byReference.hello(), "I am Bo");
    assert.ok(m.create<Handle>(root.Local, hero).v === hero);

    const list = m.create<Handle>("Array", 1, "b");
    list.push(hero);
    assert.equal(list.length, 3);
    assert.ok(list[2] === hero);

    // The case of a name counts from SWF 7.
    if (version === 6) {
      assert.equal(m.create<Handle>("GAME.hero", "Cy").hello(), "I am Cy");
      assert.ok(global.GAME === global.game);
    } else {
      assert.throws(() => m.create("GAME.hero"), /no ActionScript class called "GAME.hero"/);
      assert.ok(global.GAME === undefined);
    }

    // A timeline's function is not _global's.
    for (const name of ["Local", "game.Villain", "game", "none.such.Name", "game.Hero.made", ""]) {
      assert.throws(() => m.create(name), TypeError, name);
    }

    assert.throws(() => m.create(hero), /no ActionScript class to construct/);
    assert.throws(() => m.create("Array", {}), /expected a primitive or a handle/);
    assert.throws(() => m.create(() => {}), /expected a handle/);
    take(p);
  });

  test(`SWF ${version}: a listener hears an event beside whatever handler the SWF has`, async () => {
    const p = await movie(
      `${square("hero")} hero.onRelease = function() { trace("swf " + (this === hero)); };
      function own() { return typeof hero.onRelease + " " + hero.hasOwnProperty("onRelease"); }
      function listed() { var s = ""; for (var k in hero) { s += k + ";"; } return s; }
      function again() { hero.onRelease = function() { trace("again"); }; }
      function drop() { delete hero.onRelease; }
      function inherit() { MovieClip.prototype.onRelease = function() { trace("inherited"); }; }`,
      version,
    );
    const { m, root } = p;
    const before = root.listed();
    const off = m.on(root.hero, "onRelease", function (this: Avm1Clip, ...args) {
      assert.ok((this as unknown) === root.hero);
      assert.equal(args.length, 0);
      p.lines.push("page");
    });
    click(p, 1, 1);
    assert.deepEqual(take(p), ["swf true", "page"]);
    assert.equal(root.own(), "function true");
    assert.equal(root.listed(), before);

    root.again();
    click(p, 1, 1);
    assert.deepEqual(take(p), ["again", "page"]);

    // Without a handler the clip still takes the pointer, and the SWF still finds none.
    root.drop();
    assert.equal(root.own(), "undefined false");
    click(p, 1, 1);
    assert.deepEqual(take(p), ["page"]);
    root.inherit();
    click(p, 1, 1);
    assert.deepEqual(take(p), ["inherited", "page"]);

    off();
    off();
    click(p, 1, 1);
    assert.deepEqual(take(p), ["inherited"]);
  });

  test(`SWF ${version}: names of events and handlers in the SWF's case rule`, async () => {
    const p = await movie(`${square("hero")}`, version);
    let heard = 0;
    p.m.on(p.root.hero, "ONRELEASE", () => heard++);
    click(p, 1, 1);
    assert.equal(heard, version === 6 ? 1 : 0);
  });

  test(`SWF ${version}: page functions called by ActionScript`, async () => {
    const p = await movie(
      `var hero = {name: "Ann"};
      function call(f, a) { return f(a, 2); }
      function on(o, f) { o.go = f; return o.go(1); }
      function about(f) { return typeof f + " " + f.length + " " + typeof f.prototype + " " + (f instanceof Function); }
      function make(F) { var o = new F(7); return o; }`,
      version,
    );
    const { m, root } = p;
    // Their arguments, and their result.
    const sum = m.fn((a: number, b: number) => a + b);
    assert.equal(root.call(sum, 40), 42);
    const same = m.fn((o: object) => o);
    assert.ok(root.call(same, root.hero) === root.hero);
    assert.equal(sum(1, 2), 3);

    // `this`, a function expression's own and an arrow function's through movie.self.
    const names: unknown[] = [];
    root.on(
      root.hero,
      m.fn(function () {
        names.push(this.name);
      }),
    );
    const arrow = m.fn(() => {
      names.push(m.self?.name);
      // An inner call has its own, the outer's back after it.
      root.on(
        m.create("Object"),
        m.fn(() => names.push(m.self?.name)),
      );
      names.push(m.self?.name);
    });
    root.on(root.hero, arrow);
    assert.deepEqual(names, ["Ann", "Ann", undefined, "Ann"]);
    assert.ok(m.self === null);

    // A function as any other of the movie's, which has no length in Flash's AVM1 (adl).
    assert.equal(root.about(sum), `function ${version === 6 ? "" : "undefined"} object true`);
    const Thing = m.fn(function (n: number) {
      this.n = n;
    }) as unknown as Handle;
    (Thing.prototype as { twice: unknown }).twice = m.fn(function () {
      return (this.n as number) * 2;
    });
    assert.equal((root.make(Thing) as Handle).twice(), 14);
    assert.equal(m.create<Handle>(Thing, 4).twice(), 8);

    // Only what fn makes goes in.
    assert.throws(() => root.call(() => 1), /expected a primitive or a handle/);
    assert.throws(() => m.fn({} as () => void), /expected a function/);
    take(p);
  });
}

/** A sprite, character 1, named `t`, whose second frame runs `call()` in a try whose catch traces what it caught. */
function trying(version: number, again = ""): Uint8Array[] {
  const a = flashAssembler();
  a.try("e", "catch", "finally", "end");
  script("_root.cb();", version)(a).jump("finally");
  a.label("catch");
  script(`trace("caught " + e + " " + (e instanceof Error)); ${again}`, version)(a);
  a.label("finally").label("end");
  return [
    w.sprite(1, 2, [
      w.doAction([...script("stop();", version)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.doAction([...a.end().bytes()]),
      w.showFrame(),
      w.end(),
    ]),
    w.place({ character: 1, depth: 1, name: "t" }),
  ];
}

test("a page function's exception is ActionScript's to catch, and told to the page where nothing does", async () => {
  for (const [version, again] of [
    [7, ""],
    [8, '__op("Throw", e);'],
  ] as const) {
    const p = await movie(
      `function fail() { __op("Throw", "from the SWF"); }
      _root.addProperty("bad", fail, fail);
      function later() { _root.onEnterFrame = function() { trace("later"); delete _root.onEnterFrame; fail(); }; }
      _global.Failing = function() { __op("Throw", new Error("cannot")); };
      _global.Wordy = function() { __op("Throw", "from a class"); };
      _global.Passing = function() { cb(); };`,
      version,
      trying(version, again),
    );
    const { m, root, errors } = p;
    const mine = new Error("page's own");
    (root as Record<string, unknown>).cb = m.fn(() => {
      throw mine;
    });
    root.t.gotoAndStop(2);
    assert.deepEqual(p.lines.splice(0), ["caught page's own true"]);
    // Caught, no one else hears of it; thrown on by the catch, the page does, as itself.
    assert.deepEqual(reported.splice(0), again === "" ? [] : [mine]);

    // A primitive or a reference is thrown as it is.
    (root as Record<string, unknown>).cb = m.fn(() => {
      throw "words";
    });
    root.t.gotoAndStop(1);
    root.t.gotoAndStop(2);
    assert.deepEqual(p.lines.splice(0), ["caught words false"]);
    reported.splice(0);

    // The page's own call is given it, not told besides, and the movie goes on.
    assert.throws(() => root.cb(), /^Error: words$/);
    assert.deepEqual(reported, []);
    p.player.tick();

    // What a constructor throws reaches the page, and thrown on is the same in ActionScript.
    assert.throws(() => m.create("Failing"), /cannot/);
    (root as Record<string, unknown>).cb = m.fn(() => m.create("Failing"));
    assert.throws(() => m.create("Passing"), /cannot/);
    (root as Record<string, unknown>).cb = m.fn(() => m.create("Wordy"));
    root.t.gotoAndStop(1);
    root.t.gotoAndStop(2);
    assert.deepEqual(p.lines.splice(0), ["caught from a class false"]);
    reported.splice(0);

    // And what a function called through its handle throws, or a getter or a setter.
    for (const reach of [
      () => root.fail(),
      () => root.bad,
      () => {
        (root as Record<string, unknown>).bad = 1;
      },
    ]) {
      assert.throws(reach, /^Error: from the SWF$/);
      (root as Record<string, unknown>).cb = m.fn(reach);
      root.t.gotoAndStop(1);
      root.t.gotoAndStop(2);
      assert.deepEqual(p.lines.splice(0), ["caught from the SWF false"]);
      reported.splice(0);
    }

    // The page may catch it, and ActionScript goes on.
    (root as Record<string, unknown>).cb = m.fn(() => {
      try {
        root.fail();
      } catch {
        p.lines.push("page caught");
      }
    });
    root.t.gotoAndStop(1);
    root.t.gotoAndStop(2);
    assert.deepEqual(p.lines.splice(0), ["page caught"]);

    // The SWF's own throws stay silent where it calls itself, as in Flash.
    root.later();
    p.player.tick();
    assert.deepEqual(p.lines.splice(0), ["later"]);
    assert.deepEqual([reported, errors], [[], []]);
  }
});

test("a page function's error nothing caught is reported once, as itself", async () => {
  const p = await movie("onEnterFrame = function() { cb(); };");
  const mine = new TypeError("mine");
  const failing = p.m.fn(() => {
    throw mine;
  });
  (p.root as Record<string, unknown>).cb = failing;
  p.player.tick();
  assert.deepEqual(reported.splice(0), [mine]);
  assert.deepEqual(p.errors, []);

  // Through a call of the page's own it is that call's, and only that.
  (p.root as Record<string, unknown>).cb = 0;
  assert.throws(() => failing(), TypeError);
  assert.throws(
    () => failing(),
    (error) => error === mine,
  );
  assert.deepEqual([reported, p.errors], [[], []]);
});

test("whatever a page function throws becomes a value of ActionScript's", async () => {
  const p = await movie(
    "function kind(v) { return typeof v + (v instanceof Object); }",
    8,
    trying(8),
  );
  const { m, root, lines } = p;
  const thrown = new Error();
  (thrown as { message: unknown }).message = { toString: () => "from an object" };
  const throwing = new Error();
  Object.defineProperty(throwing, "message", {
    get() {
      throw new Error("not this");
    },
  });
  for (const [value, text] of [
    [Object.create(null), "the page threw an exception true"],
    [throwing, "the page threw an exception true"],
    [thrown, "from an object true"],
    [Symbol("s"), "Symbol(s) true"],
    [7n, "7 true"],
    [{}, "[object Object] true"],
  ] as const) {
    (root as Record<string, unknown>).cb = m.fn(() => {
      throw value;
    });
    root.t.gotoAndStop(1);
    root.t.gotoAndStop(2);
    assert.deepEqual(lines.splice(0), [`caught ${text}`]);
  }

  // A setter of the SWF's on Error's prototype can throw as the Error is made.
  const q = await movie(
    `Error.prototype.addProperty("message", function() { return ""; }, function(v) { __op("Throw", "set"); });`,
    8,
    trying(8),
  );
  (q.root as Record<string, unknown>).cb = q.m.fn(() => {
    throw new Error("plain");
  });
  q.root.t.gotoAndStop(2);
  assert.deepEqual(q.lines.splice(0), ["caught plain false"]);
});

test("a promise is undefined to ActionScript, and another object refused by the function's name", async () => {
  const p = await movie(
    "function got(f) { var v = f(); return typeof v; } function run(f) { return f(); }",
  );
  const { m, root } = p;
  let ran = false;
  assert.equal(
    root.got(
      m.fn(async () => {
        await null;
        ran = true;
      }),
    ),
    "undefined",
  );
  await null;
  await null;
  assert.ok(ran);
  assert.throws(
    () =>
      root.run(
        m.fn(function score() {
          return {};
        }),
      ),
    /the page's function "score" returned neither a primitive nor a handle/,
  );
  assert.throws(() => root.run(m.fn(() => [])), /the page's function returned neither/);
});

test("create gives what looking the name up threw", async () => {
  const { m } = await movie(`_global.o = new Object();
    o.addProperty("bad", function() { __op("Throw", new Error("getter")); }, null);`);
  assert.throws(() => m.create("o.bad.Hero"), /^Error: getter$/);
});

test("the SWF stopping under a page's listener ends it, and is no error of the page's", async () => {
  // A function whose Push has a value of type 10, which Flash does not know.
  const bad = flashAssembler().raw([0x96, 2, 0, 10, 0]);
  const p = await movie("onEnterFrame = function() {};", 8, [
    w.doAction([...flashAssembler().defineFunction("go", [], bad).end().bytes()]),
  ]);
  const { m, root } = p;
  let after = false;
  m.on(m.root, "onEnterFrame", () => {
    root.go();
    after = true;
  });
  // It ends the tick as it does out of a handler of the SWF's own.
  assert.throws(() => p.player.tick(), { name: "Avm1Halt" });
  assert.ok(p.avm1.halted);
  assert.equal(after, false);
  assert.deepEqual([reported, p.errors], [[], []]);
});

test("an Error the page keeps holds no unloaded movie", async () => {
  const source = `function thrower() { __op("Throw", "s"); } _global.C = function() { thrower(); };
    _global.D = function() { __op("Throw", _root); }; function call(f) { f(); }`;
  const made: Record<string, (p: Movie) => unknown> = {
    "a call": ({ root }) => root.thrower(),
    "a constructor": ({ m }) => m.create("C"),
    "a constructor that throws a clip": ({ m }) => m.create("D"),
    "no class": ({ m }) => m.create("None"),
    "the page's own": ({ m, root }) =>
      root.call(
        m.fn(() => {
          throw new Error("own");
        }),
      ),
  };
  for (const [what, make] of Object.entries(made)) {
    const kept: unknown[] = [];
    const vm = await (async () => {
      const p = await movie(source);
      try {
        make(p);
      } catch (error) {
        kept.push(error);
      }

      p.player.destroy();
      return new WeakRef(p.avm1);
    })();
    assert.ok(kept[0] instanceof Error, what);
    await collected(vm, `held by the Error of ${what}`);
    assert.equal(kept.length, 1);
  }
});

/** What the types let a page write, which tsc checks: never run. */
export function types(movie: Avm1Movie): void {
  interface HeroClip extends Avm1Clip {
    hp: number;
  }

  const hero = movie.root.hero as HeroClip;
  movie.on(hero, "onRelease", function (this: HeroClip) {
    this.hp--;
  });
  movie.on<HeroClip>(hero, "onRelease", function () {
    this.hp--;
  });
  movie.on(movie.root.vars as object, "onLoad", function (this: { score: string }, ok: boolean) {
    this.score = String(ok);
  });
  hero.onPress = movie.fn(function (this: HeroClip, n: number) {
    return n + this.hp;
  });
  hero.onPress = movie.fn<HeroClip>(function (n: number) {
    return n + this.hp;
  });
  // A clip where nothing is said.
  movie.fn(function () {
    this.gotoAndStop(1);
    // @ts-expect-error: a number.
    this._x = "left";
  });
  movie.fn((clip) => clip.stop());
  movie.on(hero, "onRelease", async () => {});

  const self: Avm1Object | null = movie.self;
  // @ts-expect-error: it may be any object, a LoadVars' among them.
  const clip: Avm1Clip | null = movie.self;
  void [self, clip];
}

test("a listened clip takes the pointer, the hand and the focus as one with a handler", async () => {
  // A clip in `hero` with a handler of its own, which a button above takes the pointer from.
  const source = `${square("hero")}
    hero.createEmptyMovieClip("inner", 1); hero.inner.beginFill(255);
    hero.inner.lineTo(4, 0); hero.inner.lineTo(4, 4); hero.inner.lineTo(0, 4); hero.inner.endFill();
    hero.inner.onRelease = function() { trace("inner"); };
    function focus() { Selection.setFocus(null); Selection.setFocus(hero); return Selection.getFocus(); }`;
  const p = await movie(source);
  const { m, root, player } = p;
  assert.equal(root.focus(), null);
  click(p, 1, 1);
  assert.deepEqual(take(p), ["inner"]);
  player.pointer?.handle("move", { x: 9, y: 9 });
  assert.equal(player.pointer?.cursor(), "default");

  // An event the pointer does not make leaves it as it was.
  const offFrame = m.on(root.hero, "onEnterFrame", () => {});
  assert.equal(root.focus(), null);
  offFrame();

  const seen: string[] = [];
  const offs = ["onRollOver", "onPress", "onRelease", "onRollOut"].map((name) =>
    m.on(root.hero, name, () => seen.push(name)),
  );
  click(p, 1, 1);
  assert.equal(player.pointer?.cursor(), "pointer");
  player.pointer?.handle("move", { x: 9, y: 9 });
  assert.equal(player.pointer?.cursor(), "default");
  assert.deepEqual(seen, ["onRollOver", "onPress", "onRelease", "onRollOut"]);
  assert.deepEqual(take(p), []);
  assert.equal(root.focus(), "_level0.hero");
  assert.equal(p.avm1.focusTracker.tabbables().length, 2);

  // Disabled, it hears nothing, as its handler would not.
  (root.hero as Record<string, unknown>).enabled = false;
  click(p, 1, 1);
  assert.equal(seen.length, 4);
  (root.hero as Record<string, unknown>).enabled = true;

  for (const off of offs) {
    off();
  }
  player.pointer?.handle("move", { x: 9, y: 9 });
  assert.equal(root.focus(), null);
  assert.equal(p.avm1.focusTracker.tabbables().length, 1);
  click(p, 1, 1);
  assert.deepEqual(take(p), ["inner"]);
  assert.equal(seen.length, 4);
});

test("listeners in order, one added or stopped as they are told, and their errors", async () => {
  const p = await movie("onEnterFrame = function() { trace('frame'); };");
  const { m, root, player, lines } = p;
  const wrong = new Error("listener");
  m.on(root, "onEnterFrame", () => {
    lines.push("a");
    stop();
    m.on(root, "onEnterFrame", () => lines.push("late"));
    throw wrong;
  });
  const stop = m.on(root, "onEnterFrame", () => lines.push("b"));
  m.on(root, "onEnterFrame", () => lines.push(`c ${m.self === m.root}`));
  player.tick();
  assert.deepEqual(take(p), ["frame", "a", "c true"]);
  assert.deepEqual(reported, [wrong]);
  player.tick();
  assert.deepEqual(take(p), ["frame", "a", "c true", "late"]);
  assert.ok(m.self === null);
  assert.throws(() => m.on(root, "onEnterFrame", null as never), /a handler's name and a listener/);
  assert.throws(() => m.on({}, "onEnterFrame", () => {}), /expected a handle/);
});

test("a handler that throws is heard all the same", async () => {
  const p = await movie("onEnterFrame = function() { __op('Throw', 1); };");
  let heard = 0;
  p.m.on(p.root, "onEnterFrame", () => heard++);
  p.player.tick();
  assert.equal(heard, 1);
});

test("broadcasters' events, and those of the objects that listen to them", async () => {
  const p = await movie(`
    var listener = {onKeyDown: function() { trace("swf " + Key.getCode()); }, onMouseWheel: function() {}};
    Key.addListener(listener);
    var custom = {}; AsBroadcaster.initialize(custom);
    function send() { custom.broadcastMessage("onNews", 1, custom); }
    function count() { return Key._listeners.length; }
    createTextField("t", 9, 0, 0, 5, 5);`);
  const { m, root, lines, avm1, player } = p;
  const { Key, Mouse, Selection, Stage } = m.global;
  m.on(Key, "onKeyDown", () => lines.push(`key ${Key.getCode()}`));
  m.on(root.listener, "onKeyDown", () => lines.push("listener"));
  avm1.input.key(true, 65, 65, 0);
  avm1.input.key(false, 65, 65, 0);
  assert.deepEqual(take(p), ["swf 65", "listener", "key 65"]);
  assert.equal(root.count(), 1);

  m.on(root.custom, "onNews", (n: number, o: object) =>
    lines.push(`news ${n} ${o === root.custom}`),
  );
  root.send();
  assert.deepEqual(take(p), ["news 1 true"]);

  // The wheel, which the page keeps unless something in the movie would hear of it.
  assert.equal(player.pointer?.wheel({ x: 1, y: 1 }, 2), false);
  const off = m.on(Mouse, "onMouseWheel", (delta: number) => lines.push(`wheel ${delta}`));
  assert.equal(player.pointer?.wheel({ x: 1, y: 1 }, 2), true);
  off();
  assert.equal(player.pointer?.wheel({ x: 1, y: 1 }, 2), false);
  assert.deepEqual(take(p), ["wheel 2"]);

  m.on(Mouse, "onMouseDown", () => lines.push("down"));
  player.pointer?.handle("down", { x: 9, y: 9, button: 0 });
  assert.deepEqual(take(p), ["down"]);
  m.on(Stage, "onResize", () => lines.push("resize"));
  avm1.stageResized();
  assert.deepEqual(take(p), ["resize"]);

  // A field broadcasts to itself first, and is heard once.
  m.on(root.t, "onChanged", (field: object) => lines.push(`changed ${field === root.t}`));
  m.on(root.t, "onSetFocus", () => lines.push("focused"));
  m.on(Selection, "onSetFocus", (_old: object, now: object) => lines.push(`now ${now === root.t}`));
  Selection.setFocus && (Selection as unknown as Handle).setFocus(root.t);
  const face = (player.root.children.find((d) => d.name === "t") as { avm1: object }).avm1;
  avm1.broadcast(face as never, "onChanged", [face]);
  assert.deepEqual(take(p), ["focused", "now true", "changed true"]);
});

test("events of the network's objects, called by the player and by their own natives", async () => {
  const p = await movie(`
    var vars = new LoadVars(); var doc = new XML(); var css = new TextField.StyleSheet();
    var socket = new XMLSocket(); var local = new LocalConnection();
    vars.onLoad = function(ok) { trace("swf " + ok); };`);
  const { m, root, lines, avm1 } = p;
  m.on(root.vars, "onData", (text: string) => lines.push(`data ${text}`));
  m.on(root.vars, "onLoad", (ok: boolean) => lines.push(`load ${ok}`));
  m.on(root.doc, "onLoad", (ok: boolean) => lines.push(`doc ${ok}`));
  m.on(root.css, "onLoad", (ok: boolean) => lines.push(`css ${ok}`));
  m.on(root.socket, "onXML", (doc: object) => lines.push(`xml ${doc}`));
  m.on(root.local, "onStatus", (info: Handle) => lines.push(`local ${info.level}`));
  for (const [name, data] of [
    ["vars", "a=1"],
    ["doc", undefined],
    ["css", "p { color: #fff; }"],
    ["socket", "<a/>"],
  ] as const) {
    const face = avm1.external.getMember(avm1.root.avm1 as object, name, (v) => v);
    avm1.callback(face as never, "onData", [data]);
  }

  assert.deepEqual(take(p), [
    "swf true",
    "load true",
    "data a=1",
    "doc false",
    "css true",
    "xml <a />",
  ]);
  root.local.send("nobody", "hello");
  await p.deliver();
  assert.deepEqual(take(p), ["local error"]);
});

test("a removed clip: onUnload told, and its listeners gone with it", async () => {
  const p = await movie(`
    function make() { _root.createEmptyMovieClip("c", 1); return c; }
    function drop() { c.removeMovieClip(); }`);
  const { m, root, lines, player } = p;
  const first = root.make();
  // onUnload on a clip in it keeps it a frame, as a handler does.
  m.on(root.c.createEmptyMovieClip("inner", 1) as object, "onUnload", () => lines.push("inner"));
  m.on(first as object, "onUnload", () => lines.push("unload"));
  m.on(first as object, "onEnterFrame", () => lines.push("frame"));
  player.tick();
  assert.deepEqual(take(p), ["frame"]);
  root.drop();
  assert.deepEqual(take(p), ["inner", "unload"]);
  assert.ok(root.c !== undefined);
  player.tick();
  assert.ok(root.c === undefined);
  assert.throws(() => m.on(first as object, "onEnterFrame", () => {}), /this clip was removed/);

  // Another at its path is not listened to until the page asks, and the old reference reaches it.
  root.make();
  player.tick();
  assert.deepEqual(take(p), []);
  m.on(first as object, "onEnterFrame", () => lines.push("second"));
  player.tick();
  assert.deepEqual(take(p), ["second"]);
});

test("nothing kept holds a removed clip, nor an unloaded movie", async () => {
  const removed = await movie(`
    function make() { _root.createEmptyMovieClip("c", 1); return c; }
    function drop() { c.removeMovieClip(); }`);
  const kept: unknown[] = [];
  const clip = (() => {
    const { m, root } = removed;
    const c = root.make() as Avm1Clip;
    kept.push(
      m.on(c, "onRelease", () => c._x),
      m.on(c, "onUnload", () => c._x),
    );
    c.onPress = m.fn(() => c._x);
    const face = removed.player.root.children[0].avm1 as object;
    root.drop();
    return new WeakRef(face);
  })();
  removed.player.tick();
  removed.player.tick();
  await collected(clip, "a removed clip is held");

  const vm = await (async () => {
    const p = await movie(square("hero"));
    const off = p.m.on(p.root.hero, "onRelease", () => {});
    kept.push(
      p.m,
      off,
      p.m.on(p.root.hero, "onPress", () => p.root.hero),
      p.root.hero,
      p.m.fn(() => {}),
    );
    p.player.destroy();
    off();
    assert.throws(() => p.m.create("Object"), /unloaded/);
    assert.throws(() => p.m.fn(() => {}), /unloaded/);
    assert.throws(() => p.m.on(p.root, "onLoad", () => {}), /unloaded/);
    return new WeakRef(p.avm1);
  })();
  await collected(vm, "an unloaded movie is held");
  assert.equal(kept.length, 7);
});

async function collected(ref: WeakRef<object>, what: string): Promise<void> {
  for (let i = 0; i < 10 && ref.deref(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }

  // Never the object itself: a failure would print the whole movie's graph, which takes gigabytes.
  assert.ok(ref.deref() === undefined, what);
}

test("a movie no page listens to runs the runtime's own calls", async () => {
  const p = await movie(square("hero"));
  assert.equal(Object.hasOwn(p.avm1.rt, "callMethod"), false);
  assert.equal(Object.hasOwn(p.avm1.realm, "called"), false);
  assert.equal(Object.hasOwn(p.avm1, "delays"), false);
  p.m.on(p.root.hero, "onLoad", () => {});
  assert.equal(Object.hasOwn(p.avm1.rt, "callMethod"), true);
  assert.equal(Object.hasOwn(p.avm1, "delays"), false);
});
