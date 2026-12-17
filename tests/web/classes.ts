import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { MovieType, ScriptedMovie } from "@swf2es/web";
import { square } from "../player/cases/common.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";

// A symbol with no placement. Only a constructor called from the page can
// put its pixels on stage. Its class has required constructor arguments.
const compile = compiler(fileURLToPath(new URL("out/scripting/", import.meta.url)));
const abc = compile(
  "ScriptHero",
  readFileSync(new URL("scripts/ScriptHero.as", import.meta.url), "utf8"),
);
const swf = w.swf({
  width: 256,
  height: 24,
  frameRate: 24,
  frameCount: 1,
  tags: [
    w.fileAttributes(true),
    w.backgroundColor(0x000000),
    w.doAbc(abc, "hero", true),
    square(1, 0xff0000, 160),
    w.sprite(2, 2, [
      w.place({ character: 1, depth: 1, matrix: { tx: 0 } }),
      w.showFrame(),
      w.frameLabel("walk"),
      w.showFrame(),
      w.end(),
    ]),
    w.symbolClass([[2, "demo.ScriptHero"]]),
    w.showFrame(),
    w.end(),
  ],
});

const lazy = compile(
  "ScriptLazy",
  readFileSync(new URL("scripts/ScriptLazy.as", import.meta.url), "utf8"),
);
const unload = w.swf({
  width: 100,
  height: 50,
  frameCount: 1,
  tags: [w.fileAttributes(true), w.doAbc(lazy, "lazy", true), w.showFrame(), w.end()],
});

// Run the same example that TypeScript checks against the public API.
function spawn(movie: ScriptedMovie) {
  interface Hero {
    move(dx: number, dy?: number): Hero;
  }
  const Hero = movie.getClass<{ same(h: Hero): Hero; created: number }>("demo.ScriptHero");
  const hero = movie.create<Hero>("demo.ScriptHero", 90, 8);
  const group = movie.create("flash.display.Sprite");
  group.name = "group";
  const added = group.addChild(Hero.same(hero));
  return { group, added, hero, count: Hero.created };
}

function inspect(movie: ScriptedMovie, value: object) {
  const type: MovieType = movie.describe(value);
  const move = type.methods.find((m) => m.name === "move");
  return { type, move };
}

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const {configure, scripting} = await import("@swf2es/web");
    configure({cache:false});
    const bytes = Uint8Array.from(${JSON.stringify([...swf])});
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    function fails(fn, message) {
      try { fn(); } catch (e) { if (e instanceof Error) return e; }
      throw new Error(message);
    }
    const p = document.createElement("swf2es-player");
    p.style.cssText = "position:fixed;left:0;top:0;width:256px;height:24px";
    p.setAttribute("allowscriptaccess", "never");
    document.body.append(p);
    await p.load(bytes);
    const movie = scripting(p);
    const {root} = movie;
    check(typeof movie.create === "function", "missing movie.create");
    const names = movie.getDefinitionNames();
    check(names.includes("demo::ScriptHero") && names.includes("demo::ScriptLookup") &&
      !names.includes("flash.display::Sprite"), "definitions in this domain");
    names.length = 0;
    check(movie.getDefinitionNames().includes("demo::ScriptHero"), "detached names");
    check(movie.getClass("Function").createEmptyFunction === undefined, "internal member");
    check(!movie.getClass("flash.external.ExternalInterface").available, "page access");
    const Hero = movie.getClass("demo.ScriptHero");
    const cls = movie.describe(Hero);
    check(cls.name === "demo::ScriptHero" && cls.methods.some(m => m.name === "same") &&
      cls.properties.some(p => p.name === "created") &&
      !cls.methods.some(m => m.name === "move"), "static members");
    check(cls.instance.methods.some(m => m.name === "move") &&
      cls.instance.constructorParameters.length === 2 &&
      cls.instance.constructorParameters[0].type === "Number", "inspect without constructing");
    check(Hero.created === 0 && Hero === movie.getClass("demo::ScriptHero"), "static identity");
    const {hero, added, group, count} = (${spawn.toString()})(movie);
    const {type, move: method} = (${inspect.toString()})(movie, hero);
    check(type.instance === null && type.name === cls.name &&
      type.bases[0] === "flash.display::MovieClip", "instance and base");
    check(method.declaredBy === type.name && method.returnType === type.name &&
      method.parameters.length === 2 && !method.parameters[0].optional &&
      method.parameters[1].optional && method.parameters[1].type === "Number", "method signature");
    const props = new Map(type.properties.map(p => [p.name,p]));
    check(props.get("score").type === "int" && props.get("points").access === "readwrite" &&
      props.get("unread").access === "readonly" && props.get("x").declaredBy === "flash.display::DisplayObject" &&
      !props.has("secret") && !props.has("created"), "public properties without reading getters");
    check(props.get("targets").access === "writeonly" &&
      props.get("targets").type === "__AS3__.vec::Vector.<demo::ScriptHero>", "write-only Vector");
    const scaleMode = movie.describe(movie.getClass("flash.display.StageScaleMode"));
    check(scaleMode.properties.some(p => p.name === "SHOW_ALL" && p.access === "readonly"),
      "static constant");
    const triangles = movie.describe(hero.graphics).methods.find(m => m.name === "drawTriangles");
    check(triangles.parameters[0].type === "__AS3__.vec::Vector.<Number>" &&
      triangles.parameters[1].type === "__AS3__.vec::Vector.<int>", "numeric Vector names");
    for (const vector of [movie.describe(movie.getClass("Vector.<String>")).instance,
      movie.describe(movie.create("Vector.<String>"))]) {
      const params = vector.constructorParameters;
      check(params.length === 2 && params[0].type === "uint" && params[1].type === "Boolean" &&
        params.every(p => p.optional), "specialized Vector constructor");
    }
    const dispatcher = movie.describe(movie.getClass("demo.ScriptEvents")).instance;
    check(dispatcher.methods.some(m => m.name === "reset" && m.declaredBy === "demo::ScriptEvents") &&
      dispatcher.methods.some(m => m.name === "addEventListener" && m.declaredBy === "flash.events::IEventDispatcher") &&
      type.methods.filter(m => m.name === "addEventListener").length === 1,
      "interface, inherited declarations and implementation");
    method.parameters[0].type = "changed";
    check(movie.describe(hero).methods.find(m => m.name === "move").parameters[0].type === "Number",
      "detached signatures");
    fails(() => movie.describe({}), "host object description");
    check(group.parent === null && hero.x === 90 && hero.y === 8, "constructor");
    check(count === 1 && added === hero, "static method");
    Hero.created = 5;
    check(movie.getClass("demo.ScriptHero").created === 5, "static write");
    check(root.addChild(group) === group, "addChild");
    check(root.group.hero === hero && hero.parent === group && group.getChildAt(0) === hero, "identity");
    check(hero.jump === hero.gotoAndStop, "aliased command");
    fails(() => hero.gotoAndStop(1.5), "aliased invalid frame");
    hero.gotoAndStop("walk");
    check(hero.currentFrame === 2, "timeline");
    hero.points = 12;
    check(hero.score === 6 && hero.points === 12, "accessors");
    check(hero.secret === undefined && hero.$display === undefined, "private data");
    check(hero.then === undefined && (await hero) === hero, "promise");
    const move = hero.move;
    check(move === hero.move && move(6) === hero && hero.x === 96, "bound method");
    check(move.length === 2, "method arity");
    const counter = hero.makeCounter();
    check(counter.count === 1, "function property");
    counter.count = 5;
    check(counter() === 5 && counter.count === 6, "AS3 function");
    check(movie.create("demo.ScriptLookup").color === "read color", "Proxy read");
    const point = movie.create("flash.geom.Point", 2, 3);
    const sum = point.add(point);
    check(sum.x === 4 && sum.y === 6 && sum !== point, "value class");
    const a = movie.create("Array");
    a.push(hero, false, 0, "test", null, undefined);
    check(a[0] === hero && a[1] === false && a[2] === 0 && a[3] === "test" &&
          a[4] === null && a[5] === undefined && a.length === 6, "array values");
    a[0] = point;
    check(a[0] === point, "array write");
    check(fails(() => hero.fail(), "AS3 exception").message.includes("script failed"), "message");
    fails(() => movie.getClass("demo.Missing"), "unresolved class");
    fails(() => movie.getClass("flash.utils.getTimer"), "non-class definition");
    fails(() => movie.create("demo.ScriptHero"), "missing constructor arguments");
    fails(() => a.push({}), "host object");
    fails(() => hero.score = () => 1, "host function");
    fails(() => movie.create("Array", document), "DOM object");
    const pixel = await new Promise(resolve => {
      p.frameListener = stats => {
        if (!stats.drew) return;
        const gl = p.gl;
        const row = new Uint8Array(gl.drawingBufferWidth * 4);
        gl.readPixels(0, Math.floor(gl.drawingBufferHeight / 2), gl.drawingBufferWidth,
          1, gl.RGBA, gl.UNSIGNED_BYTE, row);
        p.frameListener = null;
        resolve((row.findIndex((v,i) => i%4 === 0 && v === 255) >> 2) * 256 / gl.drawingBufferWidth);
      };
    });
    check(pixel === 96, "constructed symbol pixel " + pixel);
    check(group.removeChild(hero) === hero && group.hero === undefined, "removeChild");
    group.addChild(hero);
    check(group.hero === hero, "reattach");
    const q = document.createElement("swf2es-player");
    document.body.append(q);
    q.setAttribute("apiversion", "9");
    await q.load(bytes);
    const other = scripting(q);
    check(root.z === 0 && other.root.z === undefined, "member API version");
    const hasZ = m => m.describe(m.root).properties.some(p => p.name === "z");
    check(hasZ(movie) && !hasZ(other), "reflection API version");
    fails(() => other.describe(hero), "foreign description");
    fails(() => other.root.addChild(hero), "foreign argument");
    fails(() => other.root.value = point, "foreign assignment");
    check(other.getClass("demo.ScriptHero").created === 0, "isolated statics");
    p.destroy();
    fails(() => move(2), "stale method");
    fails(() => Hero.created, "stale class");
    fails(() => movie.create("Object"), "stale movie");
    fails(() => movie.getDefinitionNames(), "stale names");
    fails(() => movie.describe(hero), "stale description");
    check(JSON.parse(JSON.stringify(cls)).instance.name === "demo::ScriptHero", "plain snapshot");
    fails(() => other.create("Array", hero), "stale argument");
    q.destroy();
    p.setAttribute("allowscriptaccess", "always");
    let started = false, constructed = false;
    window.stopDuringInit = () => { started = true; p.destroy(); };
    window.constructedAfterStop = () => { constructed = true; };
    await p.load(Uint8Array.from(${JSON.stringify([...unload])}));
    const lazyMovie = scripting(p);
    check(lazyMovie.getDefinitionNames().includes("demo::ScriptLazy"), "lazy definition");
    check(!started, "lazy initializer");
    fails(() => lazyMovie.create("demo.ScriptLazy"), "unload in class initializer");
    check(started && !constructed, "constructor ran after unload");
    p.remove();
    q.remove();
    return "ok";
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, "ok");
console.log("AS3 classes, public members, reflection, object identity and isolation passed");
