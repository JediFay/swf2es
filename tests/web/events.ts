import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { MovieEvent, ScriptedMovie } from "@swf2es/web";
import { bare } from "../player/cases/common.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";

const compile = compiler(fileURLToPath(new URL("out/scripting/", import.meta.url)));
const abc = compile(
  "ScriptDispatch",
  readFileSync(new URL("scripts/ScriptDispatch.as", import.meta.url), "utf8"),
);
const bytes = bare(abc, 1, "ScriptDispatch");

// The same example runs in Chrome and is checked against the public types.
function listen(movie: ScriptedMovie, button: object, log: string[]) {
  return movie.on<MovieEvent & { data: string }>(button, "custom", (event) => {
    if (event.target === button && event.currentTarget === button && event.cancelable) {
      log.push(event.data);
      event.preventDefault();
    }
  });
}

await withPage("runSwf", async (evaluate, send) => {
  const setup = await evaluate<string>(`(async () => {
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
    p.setAttribute("allowscriptaccess", "never");
    document.body.append(p);
    await p.load(bytes);
    const movie = scripting(p);
    const root = movie.root, button = root.button;
    const log = [];
    check(typeof movie.on === "function", "missing movie.on");
    const off = (${listen.toString()})(movie, button, log);
    let saved;
    const bubble = movie.on(root, "custom", event => {
      saved = event;
      if (event.currentTarget === root && event.bubbles && event.eventPhase === 3 &&
        event.isDefaultPrevented()) log.push("bubbled");
    });
    check(!root.send() && log.join() === "from AS3,bubbled", "AS3 cancellation and bubbling");
    check(saved.target === button && saved.type === "custom", "event identity");
    off();
    off();
    bubble();
    check(root.send() && !button.hasEventListener("custom"), "remove");
    const once = movie.on(button, "custom", e => {
      once();
      next();
      e.stopPropagation();
      log.push("once");
    });
    const next = movie.on(button, "custom", () => log.push("removed"));
    const parent = movie.on(root, "custom", () => log.push("parent"));
    root.send();
    check(log.join() === "from AS3,bubbled,once", "unsubscribed during dispatch");
    parent();
    const explicit = root.explicitDispatcher;
    let seen = 0;
    const done = movie.on(explicit, "test", () => seen++);
    explicit.dispatchEvent(movie.create("flash.events.Event", "test"));
    done();
    check(seen === 1 && !explicit.hasEventListener("test"), "explicit interface methods");
    let frames = 0;
    const offFrame = movie.on(root, "enterFrame", () => frames++);
    p.player.tick();
    fails(offFrame, "throwing remove before super");
    p.player.tick();
    check(frames === 1 && root.hasEventListener("enterFrame"), "silenced after failure");
    offFrame();
    check(!root.hasEventListener("enterFrame"), "retry removal");
    let received = 0;
    const failed = fails(() => movie.on(root, "failed", () => received++), "throwing add");
    check(failed.message.includes("failed after add") && !root.hasEventListener("failed"),
      "undo a partial registration and keep the original error");
    const remove = movie.on(root, "immediate", () => received++);
    check(received === 1, "event during registration");
    fails(remove, "throwing remove");
    remove();
    check(received === 1, "event during removal");
    const dispatcher = movie.create("flash.events.EventDispatcher");
    const ev = movie.create("flash.events.Event", "test");
    let count = 0;
    const shared = () => count++;
    const first = movie.on(dispatcher, "test", shared);
    const second = movie.on(dispatcher, "test", shared);
    dispatcher.dispatchEvent(movie.create("flash.events.Event", "test"));
    first();
    dispatcher.dispatchEvent(movie.create("flash.events.Event", "test"));
    second();
    check(count === 3 && !dispatcher.hasEventListener("test"), "independent subscriptions");
    const errors = [];
    window.addEventListener("error", event => {
      errors.push(event.error.message);
      event.preventDefault();
    }, {once:true});
    movie.on(dispatcher, "test", () => { throw new Error("page failure"); });
    movie.on(dispatcher, "test", e => { if (e === ev) log.push("same"); });
    dispatcher.dispatchEvent(ev);
    check(errors.join() === "page failure" && log.at(-1) === "same", "page error isolation");
    fails(() => movie.on({}, "test", () => {}), "host target");
    fails(() => movie.on(ev, "test", () => {}), "non-dispatcher");
    fails(() => movie.on(button, null, () => {}), "non-string type");
    fails(() => movie.on(button, "test", null), "non-callable");
    fails(() => button.addEventListener("test", () => {}), "raw JS function");
    const clicks = [];
    const unbind = movie.on(button, "click", e => {
      clicks.push([root.clicks,e.type,e.target === button,e.stageX,e.stageY]);
      button.x = 2;
    });
    window.finish = async () => {
      check(button.x === 2 && clicks.length === 1, "mouse delivery");
      const old = movie.on(button, "enterFrame", () => {});
      await p.load(bytes);
      old();
      unbind();
      fails(() => movie.on(button, "click", () => {}), "stale movie");
      fails(() => saved.type, "stale event");
      const fresh = scripting(p);
      fails(() => fresh.on(button, "click", () => {}), "foreign dispatcher");
      const active = fresh.root.button;
      let after = false;
      fresh.on(active, "custom", () => p.destroy());
      const stop = fresh.on(active, "custom", () => { after = true; });
      fresh.root.send();
      stop();
      check(!after, "callback after destruction");
      await p.load(bytes);
      const last = scripting(p);
      fails(() => last.on(last.root, "immediate", () => p.destroy()), "destroy during registration");
      check(!p.player, "destroyed during registration");
      p.remove();
      return clicks;
    };
    return "ready";
  })()`);
  assert.equal(setup.value, "ready", setup.exception ?? "setup");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", {
      type,
      x: 20,
      y: 12,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }

  const result = await evaluate("window.finish()");
  assert.deepEqual(result.value, [[1, "click", true, 20, 12]], result.exception ?? "click");
});
console.log("AS3 scripting events, propagation, page errors and unload passed");
