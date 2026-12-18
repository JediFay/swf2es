// The scripting API's hooks and page functions in Chrome, through the
// element: a hooked method called from AS3 and from the page, removed, and
// a page function given to AS3; what cannot be hooked refused.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ScriptedMovie } from "@swf2es/web";
import { bare } from "../player/cases/common.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";

const compile = compiler(fileURLToPath(new URL("out/scripting/", import.meta.url)));
const abc = compile(
  "ScriptHooked",
  readFileSync(new URL("scripts/ScriptHooked.as", import.meta.url), "utf8"),
);
const bytes = bare(abc, 1, "ScriptHooked");

// The same example runs in Chrome and is checked against the public types.
function tenfold(movie: ScriptedMovie) {
  return movie.hook("demo.Counter", "add", (call) => {
    const n = call.args[0] as number;
    return call.original(n * 10);
  });
}

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const {configure, scripting} = await import("@swf2es/web");
    configure({cache:false});
    const bytes = Uint8Array.from(${JSON.stringify([...bytes])});
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    function fails(fn, message) {
      try { fn(); } catch (e) { if (e instanceof Error) return e; }
      throw new Error(message);
    }
    const p = document.createElement("swf2es-player");
    p.style.cssText = "position:fixed;left:0;top:0;width:100px;height:50px";
    document.body.append(p);
    await p.load(bytes);
    const movie = scripting(p);
    const Counter = movie.getClass("demo.Counter");
    const counter = movie.create("demo.Counter");
    check(Counter.run(counter, 2) === 2, "before the hook");
    const unhook = (${tenfold.toString()})(movie);
    check(Counter.run(counter, 3) === 32, "AS3's bound calls");
    check(counter.add(1) === 42, "the page's call");
    unhook();
    check(Counter.run(counter, 1) === 43, "removed");
    const double = movie.fn(v => v * 2);
    check(Counter.apply(double, 21) === 42, "a page function");
    check(fails(() => Counter.apply(movie.fn(() => { throw new Error("page"); }), 0), "thrown")
      .message.includes("page"), "a page function's exception");
    fails(() => movie.hook("flash.display.Sprite", "addChild", c => c.original()), "native");
    fails(() => movie.hook("demo.Counter", "missing", c => c.original()), "unknown");
    const hooked = movie.hook("demo.Counter", "add", () => 0);
    await p.load(bytes);
    hooked();
    fails(() => movie.hook("demo.Counter", "add", () => 0), "unloaded");
    const fresh = scripting(p);
    check(fresh.getClass("demo.Counter").run(fresh.create("demo.Counter"), 2) === 2, "a new load unhooked");
    p.remove();
    return "ok";
  })()`),
);
assert.equal(value, "ok", exception ?? "hooks");
console.log("AS3 scripting hooks and page functions passed");
