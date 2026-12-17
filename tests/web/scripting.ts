import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare, square } from "../player/cases/common.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";

const compile = compiler(fileURLToPath(new URL("out/scripting/", import.meta.url)));
const abc = compile(
  "ScriptControls",
  readFileSync(new URL("scripts/ScriptControls.as", import.meta.url), "utf8"),
);
const overrides = bare(abc, 1, "ScriptControls");

// A labelled MovieClip with a named shape. Replacing the shape on frame 3
// distinguishes a live child lookup from a cache keyed by instance name.
const movie = w.swf({
  width: 256,
  height: 16,
  frameRate: 24,
  frameCount: 1,
  tags: [
    w.fileAttributes(true),
    w.backgroundColor(0x000000),
    square(1, 0xff0000, 80),
    w.sprite(2, 3, [
      w.place({ depth: 1, character: 1, name: "dot", matrix: { tx: 0 } }),
      w.showFrame(),
      w.frameLabel("walk"),
      w.showFrame(),
      w.remove(1),
      w.place({ depth: 2, character: 1, name: "dot", matrix: { tx: 80 } }),
      w.showFrame(),
      w.end(),
    ]),
    w.place({ depth: 1, character: 2, name: "hero", matrix: { tx: 0 } }),
    ...["x", "play", "then"].map((name, i) =>
      w.place({ depth: 2 + i, character: 2, name, matrix: { tx: 6000 } }),
    ),
    w.showFrame(),
    w.end(),
  ],
});

const plain = w.swf({
  width: 256,
  height: 16,
  frameCount: 1,
  tags: [w.fileAttributes(false), w.showFrame(), w.end()],
});

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const {configure, scripting} = await import("@swf2es/web");
    configure({cache:false, interpolate:true});
    const bytes = Uint8Array.from(${JSON.stringify([...movie])});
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
    p.style.cssText = "position:fixed;left:0;top:0;width:256px;height:16px";
    p.setAttribute("allowscriptaccess", "never");
    document.body.append(p);
    check(typeof scripting === "function", "missing scripting export");
    fails(() => scripting(p), "access before load");
    await p.load(Uint8Array.from(${JSON.stringify([...overrides])}));
    const original = scripting(p).root;
    check(original.y === 0, "ExternalInterface access");
    let draws = 0;
    p.frameListener = stats => { if (stats.drew) draws++; };
    step(0);
    original.stop();
    step(2);
    check(original.y === 4 && draws === 2, "stop override between ticks");
    step(3);
    check(draws === 2, "polling a getter");
    check(original.x === 0, "x override");
    step(4);
    check(original.y === 8 && draws === 3, "getter override between ticks");
    check(original.totalFrames === 1, "frame getter");
    step(6);
    check(p.player.stage.children.length === 0 && draws === 4, "stage edit between ticks");
    p.frameListener = null;
    const direct = scripting(p);
    let afterDestroy = false;
    direct.onFrame(() => p.player.destroy());
    direct.onFrame(() => { afterDestroy = true; });
    step(50);
    check(p.player.destroyed && !afterDestroy, "listener after player.destroy");
    check(p.gl === null, "view after player.destroy");
    fails(() => original.y, "stale after player.destroy");
    await p.load(bytes);
    check(!p.player.scripting, "timeline-only default should skip AS3");
    fails(() => scripting(p), "timeline without a VM");
    p.setAttribute("preloadas3", "true");
    await p.load(bytes);
    const movie = scripting(p);
    const {root} = movie;
    const hero = root.hero;
    check(scripting(p) === movie && hero === root.getChildByName("hero"), "identity");
    check(root.absent === undefined && root.getChildByName("absent") === null, "missing");
    check(root.x === 0 && typeof root.play === "function" && root.then === undefined, "reserved");
    for (const name of ["x", "play", "then"]) {
      check(root.getChildByName(name).x === 300, "explicit lookup " + name);
    }
    const dot = hero.dot;
    check(dot.x === 0 && dot.getChildByName("missing") === null, "leaf");
    fails(() => dot.stop(), "shape has a playhead");
    hero.gotoAndStop(3);
    check(hero.currentFrame === 3 && hero.totalFrames === 3, "goto frame");
    check(dot !== hero.dot && dot.x === 0 && hero.dot.x === 4, "replacement");
    hero.gotoAndPlay("walk");
    check(hero.currentFrame === 2, "goto label");
    hero.stop();
    p.player.tick();
    check(hero.currentFrame === 2, "stop");
    hero.play();
    p.player.tick();
    check(hero.currentFrame === 3, "play");
    hero.gotoAndStop(1);
    fails(() => hero.gotoAndPlay({}), "non-scalar frame");
    fails(() => hero.gotoAndStop(1.5), "fractional frame");
    fails(() => hero.gotoAndPlay(true), "boolean frame");
    check(hero.currentFrame === 1, "invalid jump did not move");
    fails(() => hero.x = Infinity, "invalid x");
    hero.x = 200;
    hero.y = 3;
    check(hero.y === 3, "y");
    let calls = 0, ticks = 0, extra = 0, pixel = -1;
    const row = new Uint8Array(256 * 4);
    p.frameListener = stats => {
      ticks += stats.frames;
      if (stats.extraFrame) extra++;
      if (stats.drew) {
        const gl = p.gl;
        gl.readPixels(0, gl.drawingBufferHeight - 5, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
        pixel = row.findIndex((v,i) => i%4 === 0 && v === 255) >> 2;
      }
    };
    const off = movie.onFrame(() => { hero.x += 2; calls++; });
    for (let i=0; i<=60; i++) step(i*1000/60 + (i ? 0.01 : 0));
    off();
    off();
    check(ticks === 24 && calls === ticks && extra > 0, "frame counts " + [ticks,calls,extra]);
    for (let i=61; i<=66; i++) step(i*1000/60 + 0.01);
    check(calls === 24 && hero.x === 248 && pixel === 248, "position " + [calls,hero.x,pixel]);
    p.frameListener = null;
    const renders = p.player.scripting;
    const unbind = movie.onFrame(() => { renders.invalidated = true; });
    p.player.tick();
    check(!renders.invalidated, "callback must precede RENDER");
    unbind();
    const log = [];
    const first = movie.onFrame(() => {
      log.push("first");
      first();
      second();
      movie.onFrame(() => log.push("late"));
    });
    const second = movie.onFrame(() => log.push("second"));
    p.player.tick();
    check(log.join() === "first", "listener mutation");
    p.player.tick();
    check(log.join() === "first,late", "late listener");
    // As in AS3, a timeline property can still refer to the detached clip.
    root.removeChild(hero);
    check(root.hero === hero && root.getChildByName("hero") === null, "detached timeline property");
    const replacement = movie.create("flash.display.Sprite");
    replacement.name = "hero";
    root.addChild(replacement);
    check(root.hero === hero && root.getChildByName("hero") === replacement, "live child");
    await p.load(bytes);
    check(scripting(p).root.hero.x === 0, "fresh movie");
    fails(() => hero.x = 100, "stale write");
    fails(() => movie.onFrame(() => {}), "stale listener");
    const fresh = scripting(p);
    step(0);
    step(16);
    step(32);
    const vm = p.player.scripting;
    vm.frameRate = p.player.frameRate = 120;
    let batched = 0;
    const stopBatch = fresh.onFrame(() => batched++);
    step(49);
    stopBatch();
    check(batched === 2, "callbacks in one display frame " + batched);
    fresh.onFrame(() => {
      vm.invalidated = true;
      p.destroy();
    });
    fresh.onFrame(() => log.push("after destroy"));
    step(66);
    check(p.player === null, "destroyed in a frame");
    check(!p.shadowRoot.querySelector(".box").style.background, "drew after destroy");
    check(vm.invalidated, "rendered a destroyed batch");
    check(log.join() === "first,late", "listener after unload");
    fails(() => fresh.root.hero, "stale lookup");
    await p.load(Uint8Array.from(${JSON.stringify([...plain])}));
    fails(() => scripting(p), "unsupported movie");
    p.destroy();
    p.remove();
    return "ok";
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, "ok");
console.log("AS3 scripting: clip controls, movie frames and reload passed");
