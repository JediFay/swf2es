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

/** The method entries of class `name`'s prototype objects, to compare before and after. */
function entries(scripting: Scripting, name: string): Map<string, unknown> {
  const rt = scripting.rt;
  const cls = rt.classNamed(`hooks::${name}`, scripting.mainDomain) as {
    $it: { proto: object; base: { proto: object } };
  };
  const found = new Map<string, unknown>();
  for (
    let o: object | null = cls.$it.proto;
    o !== null && o !== cls.$it.base.proto;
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
  // A closure taken earlier keeps the method; one taken now has the hook.
  assert.equal(before(2), 4);
  assert.equal((Runner.closure(base) as (n: number) => number)(2), 104);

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
