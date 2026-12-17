import assert from "node:assert/strict";
import type { Avm1Clip, Swf2esPlayerElement } from "@swf2es/web";
import { flashAssembler, script } from "../avm1-script.ts";
import { square } from "../player/cases/common.ts";
import { withPage } from "../player/chrome.ts";
import * as w from "../swf-writer.ts";

function fixture(version: number) {
  function actions(source: string) {
    return w.doAction([...script(source, version)(flashAssembler()).end().bytes()]);
  }

  return w.swf({
    version,
    width: 128,
    height: 24,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(false),
      w.backgroundColor(0),
      square(1, 0xff0000, 160),
      w.sprite(2, 2, [
        w.place({ character: 1, depth: 1, matrix: { tx: 0 } }),
        actions("stop();"),
        w.showFrame(),
        w.frameLabel("walk"),
        actions('if (_root.leaving) flash.external.ExternalInterface.call("destroyDuringCall");'),
        actions('this.walked = true; trace("frame action");'),
        w.showFrame(),
        w.end(),
      ]),
      w.place({ character: 2, depth: 1, name: "hero" }),
      actions(`
        stop();
        var score = 4;
        var ticks = 0;
        var state = { name: "test", list: [1, 2] };
        this.onEnterFrame = function() { ticks++; };
        hero.move = function(dx) { this._x += dx; return this; };
        function same(a, b) { return a === b; }
        function makeCounter() {
          var n = 0;
          return function() { n++; return n; };
        }
        function jump() { hero.gotoAndStop("walk"); }
        function leave() {
          hero.gotoAndStop("walk");
          flash.external.ExternalInterface.call("destroyDuringCall");
        }
        this.addProperty("position", function() { return hero._x; }, function(x) { hero._x = x; });
        this.addProperty("read", function() { hero._y += 1; return 42; }, null);
        this.then = function() { score = -1; };
        this.toJSON = this.then;
        function Base() {}
        Base.prototype.value = function() { return 40; };
        function Middle() {}
        Middle.prototype = new Base();
        Middle.prototype.value = function() { return super.value() + 2; };
        function Child() {}
        Child.prototype = new Middle();
        var child = new Child();
        child.alias = Middle.prototype.value;
      `),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Keep the page example checked against the public TypeScript declarations.
function control(scripting: typeof import("@swf2es/web").scripting, element: Swf2esPlayerElement) {
  const movie = scripting(element, "avm1");
  const hero = movie.root.hero as Avm1Clip;
  hero._x = 10;
  hero.gotoAndStop("walk");
  return movie;
}

const timeline = w.swf({
  version: 8,
  width: 128,
  height: 24,
  frameCount: 1,
  tags: [w.fileAttributes(false), w.showFrame(), w.end()],
});

// An invalid Push on the second frame halts the movie during a tick.
const broken = w.swf({
  version: 8,
  width: 128,
  height: 24,
  frameCount: 2,
  tags: [
    w.fileAttributes(false),
    w.showFrame(),
    w.doAction([0x96, 2, 0, 10, 0, 0]),
    w.showFrame(),
    w.end(),
  ],
});

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const {configure, scripting} = await import("@swf2es/web");
    configure({cache:false});
    const old = Uint8Array.from(${JSON.stringify([...fixture(6)])});
    const bytes = Uint8Array.from(${JSON.stringify([...fixture(8)])});
    const wait = new Map();
    let next = 0;
    window.requestAnimationFrame = fn => { wait.set(++next, fn); return next; };
    window.cancelAnimationFrame = id => wait.delete(id);
    function step(time) {
      const callbacks = Array.from(wait.values());
      wait.clear();
      for (const fn of callbacks) fn(time);
    }
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    function fails(fn, message) {
      try { fn(); } catch (e) { if (e instanceof Error) return; }
      throw new Error(message);
    }
    const p = document.createElement("swf2es-player");
    p.style.cssText = "position:fixed;left:0;top:0;width:128px;height:24px";
    p.setAttribute("allowscriptaccess", "never");
    document.body.append(p);
    fails(() => scripting(p, "avm1"), "before load");
    await p.load(bytes);
    fails(() => scripting(p), "AS3 controls for AS2");
    const movie = (${control.toString()})(scripting, p);
    const {root} = movie, hero = root.hero;
    check(scripting(p, "avm1") === movie && hero === root.hero && hero._parent === root, "identity");
    try {
      movie.hook("Hero", "move", () => 0);
      check(false, "AVM1 hooks refused");
    } catch (e) {
      check(/AVM1 movies cannot be hooked/.test(e.message), "AVM1 hooks refused: " + e.message);
    }
    check(root.HERO === undefined && root.unknown === undefined, "case and missing member");
    check(hero._x === 10 && hero._currentframe === 2 && hero.walked, "goto and queued frame action");
    check(hero.move(5) === hero && hero._x === 15 && root.same(root, hero._parent), "receiver and arguments");
    check(root.child.value() === 42, "inherited method and super");
    check(root.child.value(root.child.alias) === 42, "super after reading a shallower alias");
    const state = root.state;
    state.list.push(3);
    check(state.name === "test" && state.list.join(",") === "1,2,3", "nested objects");
    const inc = root.makeCounter();
    check(inc() === 1 && inc() === 2, "returned function");
    root.extra = hero;
    check(root.extra === hero && root.same(root.extra, hero), "handle round trip");
    check(await root === root && JSON.stringify(root) === "{}" && root.score === 4, "JS protocols");
    fails(() => root.score = {}, "plain object");
    fails(() => root.same(hero, () => {}), "page function");
    fails(() => root.state = window, "page object");
    check(root.score === 4 && root.state === state, "failed writes");
    const copy = root.createEmptyMovieClip("copy", 10);
    check(copy === root.copy && copy._parent === root, "create a clip");
    copy._x = 23;
    copy.removeMovieClip();
    check(!root.copy && copy._x === undefined, "removed clip");
    const replacement = root.createEmptyMovieClip("copy", 10);
    replacement._x = 41;
    check(copy._x === 41, "removed reference follows its path");
    let draws = 0;
    p.frameListener = stats => { if (stats.drew) draws++; };
    step(0);
    root.position = 37;
    step(2);
    check(root.position === 37 && draws === 2, "redraw between ticks");
    step(4);
    check(draws === 2, "read-only getter");
    check(root.read === 42, "mutating getter");
    step(6);
    check(hero._y === 1 && draws === 3, "getter changed stage");
    p.frameListener = null;
    const calls = [];
    const start = root.ticks;
    const a = movie.onFrame(() => {
      calls.push(root.ticks - start);
      a();
      b();
      movie.onFrame(() => calls.push(3));
    });
    const b = movie.onFrame(() => calls.push(2));
    p.player.tick();
    p.player.tick();
    check(calls.join() === "1,3", "listener mutation and frame order");
    hero.gotoAndStop(1);
    hero.walked = false;
    root.jump();
    check(hero.walked && hero._currentframe === 2, "actions run before return");
    const stale = movie.onFrame(() => calls.push(4));
    await p.load(old);
    stale();
    fails(() => root.hero, "unloaded object");
    fails(inc, "unloaded function");
    fails(() => movie.onFrame(() => {}), "stale frame subscription");
    const fresh = scripting(p, "avm1");
    check(fresh.root.HERO === fresh.root.hero && fresh.root.SCORE === 4, "SWF 6 case folding");
    fails(() => fresh.root.hero._parent.extra = hero, "foreign handle");
    fresh.onFrame(() => p.player.destroy());
    fresh.onFrame(() => calls.push(5));
    p.player.tick();
    fails(() => fresh.root.hero, "direct player destruction");
    check(calls.join() === "1,3", "callbacks after unload");
    const plain = Uint8Array.from(${JSON.stringify([...timeline])});
    await p.load(plain);
    check(!p.player.avm1, "unrequested VM on timeline");
    fails(() => scripting(p, "avm1"), "timeline without a VM");
    p.setAttribute("preloadavm1", "true");
    await p.load(plain);
    const blank = scripting(p, "avm1");
    blank.root._x = 24;
    check(blank.root._x === 24, "timeline with a VM");
    p.destroy();
    fails(() => blank.root._x, "stale timeline");
    p.setAttribute("allowscriptaccess", "always");
    await p.load(bytes);
    const departing = scripting(p, "avm1");
    window.destroyDuringCall = () => { p.destroy(); };
    const printed = [];
    console.log = line => printed.push(line);
    departing.root.leave();
    check(!p.player, "destroyed during method");
    check(!printed.includes("frame action"), "queued frame ran after destruction");
    await p.load(bytes);
    const queued = scripting(p, "avm1");
    queued.root.leaving = true;
    queued.root.jump();
    check(!p.player, "destroyed in a frame action");
    check(!printed.includes("frame action"), "later frame action ran after destruction");
    await p.load(Uint8Array.from(${JSON.stringify([...broken])}));
    const halting = scripting(p, "avm1");
    let ran = false;
    halting.onFrame(() => { ran = true; });
    p.player.tick();
    check(p.player.avm1.halted && !ran, "callback after halt");
    fails(() => halting.onFrame(() => {}), "subscription after halt");
    p.destroy();
    p.remove();
    return "ok";
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, "ok");
console.log("AVM1 scripting: clips, variables, callbacks, frame order and unload passed");
