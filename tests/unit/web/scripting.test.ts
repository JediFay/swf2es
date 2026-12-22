// The scripting API's hooks and page functions, in node: a hook reached by
// every way compiled code calls a method (bound, untyped through an inline
// cache, through an interface, through super, by callstatic's table and by
// a closure taken after), chained and removed in any order, with its
// arguments and result converted both ways, exceptions crossing both ways,
// and the class's entries as they were once the last hook is gone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../oracle/oracle.ts";
import { Player } from "../../../packages/player/dist/player.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import { movieControls } from "../../../packages/web/dist/scripting.js";
import { bare } from "../../player/cases.ts";
import { libraryAbcs } from "../../player/libraries.ts";
import { compiler } from "../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../out/web-scripting/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** A handle, whose members are handles or values, and which may be called. */
type Handle = { [member: string]: Handle } & ((...args: unknown[]) => unknown);

/** ScriptHooks.as played, its movie's controls, and its classes' handles. */
async function movie() {
  const source = readFileSync(new URL("ScriptHooks.as", import.meta.url), "utf8");
  const abc = compiler(out)("ScriptHooks", source);
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 2, "ScriptHooks"), scripting);
  await player.start();
  const m = movieControls(scripting, player.root);
  const cls = (name: string) => m.getClass(`hooks.${name}`) as Handle;
  return {
    m,
    player,
    scripting,
    Runner: cls("Runner") as Record<string, (...args: unknown[]) => unknown>,
    base: m.create("hooks.Base") as Handle,
    plain: m.create("hooks.Plain") as Handle,
    over: m.create("hooks.Over") as Handle,
  };
}

type Traits = { proto: object; base: { proto: object } };

/** The method entries of class `name`'s prototype objects, to compare before and after. */
function entries(scripting: Scripting, name: string): Map<string, unknown> {
  const rt = scripting.rt;
  const cls = rt.classNamed(`hooks::${name}`, scripting.mainDomain) as { $it: Traits };
  return ownEntries(cls.$it);
}

function ownEntries(traits: Traits): Map<string, unknown> {
  const found = new Map<string, unknown>();
  for (
    let o: object | null = traits.proto;
    o !== null && o !== traits.base.proto;
    o = Object.getPrototypeOf(o)
  ) {
    for (const key of Object.getOwnPropertyNames(o)) {
      const value = Object.getOwnPropertyDescriptor(o, key)?.value;
      if (typeof value === "function") {
        found.set(key, value);
      }
    }
  }

  return found;
}

test("a hook runs on bound, untyped, interface, super and closure calls", { skip }, async () => {
  const { m, Runner, base, plain, over, player } = await movie();
  // Fill the inline caches and take a closure before the hook.
  assert.equal(Runner.untyped(base, 3), 6);
  assert.equal(Runner.untyped(over, 3), 7);
  const before = Runner.closure(base) as (n: number) => number;
  const beforePlain = Runner.closure(plain) as (n: number) => number;

  const calls: unknown[] = [];
  const unhook = m.hook("hooks.Base", "score", (call) => {
    calls.push(call.self, ...call.args);
    return (call.original(...call.args) as number) + 100;
  });

  assert.equal(Runner.typed(base, 3), 106);
  assert.equal(Runner.untyped(base, 3), 106, "through a filled inline cache");
  assert.equal(Runner.viaInterface(base, 3), 106);
  assert.equal(Runner.typed(plain, 4), 108, "a subclass that does not override");
  assert.equal(Runner.viaInterface(plain, 4), 108);
  const other = m.create("hooks.Other");
  assert.equal(Runner.viaOther(other, 4), 108, "an interface the base does not implement");
  assert.equal(base.score(5), 110, "from the page");
  // The override runs in place of the hook, which its super call reaches.
  assert.equal(Runner.typed(over, 3), 107);
  assert.equal(Runner.viaInterface(over, 3), 107);
  assert.equal(over.scoreByName(3), 106, "a super call by name");
  assert.deepEqual(calls.slice(0, 2), [base, 3]);
  // A closure taken earlier is the one a read gives now, which has the
  // hook since the page's read of score above; one of an object whose
  // method nothing read while hooked keeps the method.
  assert.equal(before(2), 104);
  assert.equal((Runner.closure(base) as (n: number) => number)(2), 104);
  assert.equal(beforePlain(2), 4);
  assert.equal((Runner.closure(plain) as (n: number) => number)(2), 104);
  assert.equal(beforePlain(2), 104);

  unhook();
  unhook();
  assert.equal(Runner.typed(base, 3), 6);
  assert.equal(Runner.untyped(base, 3), 6);
  assert.equal(Runner.viaInterface(plain, 3), 6);
  assert.equal(Runner.viaOther(other, 3), 6);
  assert.equal(Runner.typed(over, 3), 7);
  player.destroy();
});

test("hooks chain in the order added and come off one at a time", { skip }, async () => {
  const { m, Runner, base, scripting, player } = await movie();
  const own = entries(scripting, "Base");
  const subclass = entries(scripting, "Other");
  const order: string[] = [];
  const first = m.hook("hooks.Base", "score", (call) => {
    order.push("first");
    // Changed arguments reach the next hook and the method.
    return (call.original((call.args[0] as number) + 1) as number) * 10;
  });
  const second = m.hook("hooks.Base", "score", (call) => {
    order.push("second");
    return (call.original(...call.args) as number) + 1;
  });
  const third = m.hook("hooks.Base", "score", () => {
    order.push("third");
    return 7;
  });

  assert.equal(Runner.typed(base, 1), 80);
  assert.deepEqual(order, ["first", "second", "third"]);
  second();
  assert.equal(Runner.typed(base, 1), 70);
  third();
  assert.equal(Runner.typed(base, 1), 40);
  // Again from the other end.
  const fourth = m.hook("hooks.Base", "score", (call) => call.original(...call.args));
  first();
  assert.equal(Runner.viaInterface(base, 1), 2);
  assert.notDeepEqual(entries(scripting, "Base"), own);
  fourth();
  assert.deepEqual(entries(scripting, "Base"), own, "the class's entries as they were");
  assert.deepEqual(entries(scripting, "Other"), subclass, "and its subclass's copies");
  player.destroy();
});

test("statics, accessors, single-entry and class-typed methods", { skip }, async () => {
  const { m, Runner, base, player } = await movie();
  m.hook("hooks.Base", "static make", (call) => {
    assert.equal(call.self, null);
    return (call.original(...call.args) as number) * 3;
  });
  assert.equal(Runner.make(1), 6);
  assert.equal((m.getClass("hooks.Base") as Handle).make(2), 9);

  m.hook("hooks.Base", "get level", (call) => (call.original() as number) + 1000);
  m.hook("hooks.Base", "set level", (call) => {
    call.original((call.args[0] as number) + 1);
  });
  assert.equal(Runner.readLevel(base), 1005);
  assert.equal(Runner.untypedLevel(base), 1005);
  assert.equal(Runner.writeLevel(base, 2), 6);
  assert.equal(Runner.setUntypedLevel(base, 3), 8);
  assert.equal(base.level, 1004);

  m.hook("hooks.Base", "word", () => "hooked");
  assert.equal(Runner.word(base), "hooked");

  const other = m.create("hooks.Base");
  m.hook("hooks.Base", "pick", (call) => {
    assert.equal(call.args[0], other);
    return call.self;
  });
  assert.equal(Runner.picked(base, other), base);
  player.destroy();
});

test("a result is converted to the return type, and a wrong one refused", { skip }, async () => {
  const { m, Runner, base, player } = await movie();
  const unhook = m.hook("hooks.Base", "score", () => "41.9");
  assert.equal(Runner.typed(base, 1), 41);
  unhook();
  m.hook("hooks.Base", "pick", () => m.create("flash.display.Sprite"));
  assert.throws(() => Runner.picked(base, base), /Type Coercion failed|1034/);
  m.hook("hooks.Base", "word", () => ({}));
  assert.match(String(Runner.caught(base, 1)), /^\d+$/);
  assert.throws(() => Runner.word(base), /expected a primitive or a handle/);
  player.destroy();
});

test("exceptions cross both ways", { skip }, async () => {
  const { m, Runner, base, player } = await movie();
  let unhook = m.hook("hooks.Base", "score", () => {
    throw new Error("page says no");
  });
  assert.equal(Runner.caught(base, 1), "Error page says no");
  unhook();

  unhook = m.hook("hooks.Base", "score", () => {
    throw "a string";
  });
  assert.equal(Runner.caught(base, 1), "value a string");
  unhook();

  // One the hook's own call threw, through its handle, too.
  unhook = m.hook("hooks.Base", "score", (call) => (call.self as unknown as Handle).fail("direct"));
  assert.equal(Runner.caught(base, 1), "Error direct");
  unhook();

  let seen: unknown = null;
  m.hook("hooks.Base", "fail", (call) => {
    try {
      return call.original(...call.args);
    } catch (error) {
      seen = error;
      throw error;
    }
  });
  assert.equal(Runner.failed(base, "boom"), "same");
  assert.ok(seen instanceof Error && seen.message.includes("boom"));
  player.destroy();
});

test("private members by namespace, and what cannot be hooked", { skip }, async () => {
  const { m, Runner, base, player } = await movie();
  // ASC names a class's private namespace "package:Class".
  const uri = "hooks:Base";
  m.hook(
    "hooks.Base",
    { namespace: uri, name: "hidden" },
    (call) => (call.original(...call.args) as number) * 2,
  );
  assert.equal(base.callHidden(1), 16);
  assert.equal(Runner.typed(base, 1), 2, "nothing else");

  const refused = (className: string, member: Parameters<typeof m.hook>[1], message: RegExp) =>
    assert.throws(() => m.hook(className, member, () => 0), message);
  refused("hooks.Base", "hidden", /has no hidden/);
  refused("hooks.Base", { namespace: "nowhere", name: "hidden" }, /has no nowhere::hidden/);
  refused("hooks.Base", "scor", /has no scor/);
  refused("hooks.Base", "get score", /not an accessor/);
  refused("hooks.Base", "level", /not a method/);
  refused("hooks.Base", "make", /has no make/);
  refused("hooks.Plain", "score", /inherits score from hooks.Base/);
  refused("hooks.IScorer", "score", /interface/);
  refused("flash.display.Sprite", "addChild", /native/);
  refused("flash.display.Sprite", "get x", /inherits get x|native/);
  refused("hooks.Base", "get  x", /expected a member/);
  refused("hooks.Missing", "score", /Missing|1065/);
  player.destroy();
});

test("a page function is an AS3 Function", { skip }, async () => {
  const { m, Runner, player } = await movie();
  const add = m.fn((a: number, b: number) => a + b);
  assert.equal(Runner.call(add, 2, 3), 5);
  assert.equal(Runner.lengthOf(add), 2);
  assert.equal(add(4, 5), 9, "called from the page through its handle");

  const target = m.create("flash.events.EventDispatcher") as Handle;
  const heard: unknown[] = [];
  const listener = m.fn((event: Handle) => {
    heard.push(event.type, event.target === target);
  });
  target.addEventListener("ping", listener);
  assert.equal(Runner.dispatch(target, "ping"), true);
  assert.deepEqual(heard, ["ping", true]);

  const failing = m.fn(() => {
    throw new Error("from the page");
  });
  assert.throws(() => Runner.call(failing, 0, 0), /from the page/);
  assert.throws(() => m.fn(42 as never), /expected a function/);

  // A promise is undefined to ActionScript, and another object refused.
  let ran = false;
  const asynchronous = m.fn(async () => {
    await null;
    ran = true;
  });
  assert.equal(asynchronous(), undefined);
  await null;
  await null;
  assert.ok(ran);
  const listed = m.fn(function list() {
    return [];
  });
  assert.throws(() => listed(), /the page's function "list" returned neither a primitive nor/);
  player.destroy();
});

test("unloading drops every hook", { skip }, async () => {
  const { m, base, scripting, player } = await movie();
  const own = entries(scripting, "Base");
  const unhook = m.hook("hooks.Base", "score", () => 0);
  assert.equal(base.score(1), 0);
  player.destroy();
  assert.deepEqual(entries(scripting, "Base"), own);
  unhook();
  assert.throws(() => m.hook("hooks.Base", "score", () => 0), /unloaded/);
});

test("a method's closure is the same one hooked and unhooked", { skip }, async () => {
  const { m, Runner, base, player } = await movie();
  const early = Runner.closure(base);
  const unhook = m.hook("hooks.Base", "score", (call) => call.original(...call.args));
  assert.equal(Runner.sameClosure(base, early), true, "while hooked");
  unhook();
  assert.equal(Runner.sameClosure(base, early), true, "after");

  // A listener added before the hook comes off while hooked.
  const target = m.create("flash.events.EventDispatcher") as Handle;
  Runner.listen(target, base);
  const unping = m.hook("hooks.Base", "onPing", (call) => call.original(...call.args));
  Runner.unlisten(target, base);
  Runner.dispatch(target, "ping");
  assert.equal(base.pings, 0);

  // And one added while hooked, after.
  const later = m.create("hooks.Base") as Handle;
  Runner.listen(target, later);
  Runner.dispatch(target, "ping");
  assert.equal(later.pings, 1);
  unping();
  Runner.unlisten(target, later);
  Runner.dispatch(target, "ping");
  assert.equal(later.pings, 1);
  player.destroy();
});

test("a closure read while hooked calls the method itself once read after", { skip }, async () => {
  const { m, Runner, base, scripting, player } = await movie();
  const rt = scripting.rt;
  const runner = rt.classNamed("hooks::Runner", scripting.mainDomain);
  const held = () =>
    rt.getProperty(runner, rt.publicName("held")) as { $f: unknown; $via: unknown };
  assert.equal(Runner.hold(base), true);
  const own = held().$f;
  assert.equal(held().$via, undefined);

  const unhook = m.hook(
    "hooks.Base",
    "score",
    (call) => (call.original(...call.args) as number) + 100,
  );
  assert.equal(Runner.callHeld(1), 2, "held, not read again");
  assert.equal(Runner.hold(base), true, "read again: the same closure");
  assert.equal(Runner.callHeld(1), 102);
  assert.notEqual(held().$f, own);
  assert.notEqual(held().$via, undefined);

  unhook();
  assert.equal(Runner.hold(base), true);
  assert.equal(held().$via, undefined, "the wrapper left once read after");
  assert.notEqual(held().$f, own, "bound anew");
  assert.equal(Runner.callHeld(1), 2);
  player.destroy();
});

test("the primitives' classes are refused", { skip }, async () => {
  const { m, player } = await movie();
  for (const [cls, member] of [
    ["String", "toString"],
    ["String", "static fromCharCode"],
    ["int", "toString"],
    ["uint", "valueOf"],
    ["Number", "toFixed"],
    ["Boolean", "toString"],
    ["Namespace", "toString"],
  ]) {
    assert.throws(
      () => m.hook(cls, member, () => 0),
      /called directly on its values, and cannot be hooked/,
      `${cls} ${member}`,
    );
  }

  player.destroy();
});

test("the runtime's own errors cross a hook as they are", { skip }, async () => {
  const { m, Runner, base, player } = await movie();
  m.hook("hooks.Base", "deep", (call) => call.original(...call.args));
  assert.equal(Runner.overflow(base), "Error 1023");

  m.hook("hooks.Base", "snap", (call) => call.original());
  assert.equal(Runner.unsupported(base.snap), "IllegalOperationError", "through a hook");
  const snap = m.fn(() => base.snap());
  assert.equal(Runner.unsupported(snap), "IllegalOperationError", "through a page function");
  player.destroy();
});

/** ScriptHooksChild.as's SWF, as the char codes of a string. */
function childSwf(): string {
  const source = readFileSync(new URL("ScriptHooksChild.as", import.meta.url), "utf8");
  const swf = bare(compiler(out)("ScriptHooksChild", source), 1, "ScriptHooksChild");
  return String.fromCharCode(...swf);
}

/** Load the child SWF once more, play until it has, and give its Late's traits. */
async function loadChild(
  scripting: Scripting,
  player: Player,
  Runner: Record<string, (...args: unknown[]) => unknown>,
  swf: string,
): Promise<Traits> {
  const rt = scripting.rt;
  const runner = rt.classNamed("hooks::Runner", scripting.mainDomain);
  const loaded = (name: string) =>
    rt.getProperty(rt.getProperty(runner, rt.publicName("loaded")), rt.publicName(name));
  const count = loaded("length");
  Runner.load(swf);
  for (let i = 0; i < 20 && loaded("length") === count; i++) {
    await scripting.settled();
    player.tick();
  }

  const content = loaded(String(count));
  assert.ok(content, "the child loaded");
  const late = rt.getProperty(content, rt.publicName("late")) as object;
  return rt.traitsOf(late) as unknown as Traits;
}

/** How many of a class's own entries are a hook's wrappers. */
function wrappers(traits: Traits): number {
  return [...ownEntries(traits).values()].filter(
    (v) => (v as { $original?: unknown }).$original !== undefined,
  ).length;
}

test("subclasses in child domains, loaded before and while hooked, and unloaded", {
  skip,
}, async () => {
  const { m, Runner, scripting, player } = await movie();
  const swf = childSwf();
  // In a function of its own, so that the test keeps none of the children.
  const children = async () => {
    const before = await loadChild(scripting, player, Runner, swf);
    const unhook = m.hook(
      "hooks.Base",
      "score",
      (call) => (call.original(...call.args) as number) + 100,
    );
    const during = await loadChild(scripting, player, Runner, swf);
    const viaLate = (i: number) => ((Runner.loaded as unknown as Handle)[i] as Handle).viaLate(4);
    assert.equal(viaLate(0), 108, "loaded before the hook");
    assert.equal(viaLate(1), 108, "loaded while hooked");
    assert.ok(wrappers(before) > 0 && wrappers(during) > 0);
    unhook();
    assert.equal(viaLate(0), 8);
    assert.equal(viaLate(1), 8);
    assert.equal(wrappers(before), 0);
    assert.equal(wrappers(during), 0, "the alias of one made while hooked put back too");

    // A hook still on the base when the children go.
    m.hook("hooks.Base", "score", (call) => call.original(...call.args));
    assert.equal(viaLate(0), 8);
    return [new WeakRef(before.proto), new WeakRef(during.proto)];
  };
  const gone = await children();

  Runner.unload();
  for (let i = 0; i < 5; i++) {
    await scripting.settled();
    player.tick();
  }

  for (let i = 0; i < 10 && gone.some((ref) => ref.deref() !== undefined); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }

  assert.deepEqual(
    gone.map((ref) => ref.deref() === undefined),
    [true, true],
    "the children's classes collected",
  );
  player.destroy();
});
