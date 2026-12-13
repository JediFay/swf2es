// Each class's objects come from its own constructor, named as the class,
// whatever makes them: `new` in compiled code, rt.construct, allocate and
// its constructor, the traits' instance, Event.clone and AMF. V8 gives the
// objects of one constructor one hidden class, which keeps the sites that
// read them monomorphic: an allocation path left on another shape would
// make them polymorphic again (docs/architecture/compiler.md, "The object
// model").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../oracle/oracle.ts";
import type { MovieClip } from "../../../packages/player/dist/display/display.js";
import { Player } from "../../../packages/player/dist/player.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import type { AsObject } from "../../../packages/runtime/dist/avm2/descriptors.js";
import { square } from "../../player/cases/common.ts";
import { libraryAbcs } from "../../player/libraries.ts";
import { compiler } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";

// This package's own out directory: the player's tests run at the same time and use theirs.
const out = fileURLToPath(new URL("../out/player/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

// %HaveSameMap, parsed once the flag is on: whether V8 gives two objects one hidden class.
setFlagsFromString("--allow-natives-syntax");
const sameMap = new Function("a", "b", "return %HaveSameMap(a, b);") as (
  a: object,
  b: object,
) => boolean;

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

test("a class's objects share its constructor's hidden class however they are made", {
  skip,
}, async () => {
  const source = readFileSync(new URL("./ClassConstructors.as", import.meta.url), "utf8");
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.place({ depth: 1, character: 2 }),
      w.doAbc(compiler(out)("ClassConstructors", source)),
      w.symbolClass([
        [0, "Main"],
        [2, "Clip"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, scripting);
  await player.start();

  assert.deepEqual(lines, [
    "particles 1 2 3 4 true 1.5 NaN p",
    "events 5 5 tick 2 2 plain",
    "bags own undefined 2 2",
    "display 3 true kept 0",
  ]);

  const rt = scripting.rt;
  // The SWF's classes, in its own domain, by their objects.
  const classOf = (o: AsObject): AsObject => o.$traits.cls;
  const main = classOf(player.root.object as AsObject);
  const made = rt.getProperty(main, rt.publicName("made")).$a as AsObject[];
  const [p1, p2, p3, tick, tickClone, plain, plainClone, bag, bag2, read, holder] = made;

  const particle = classOf(p1);
  const constructed = rt.construct(particle, 5) as AsObject;
  const allocated = rt.allocate(particle) as AsObject;
  rt.constructSuper(particle, allocated, 6);
  const instance = particle.$it.instance();
  for (const o of [p2, p3, read, constructed, allocated, instance]) {
    assert.ok(sameMap(p1, o));
    assert.equal(Object.getPrototypeOf(o), particle.$it.proto);
  }

  assert.equal(particle.$K.name, "Particle");
  assert.equal(particle.$K.prototype, particle.$it.proto);
  assert.equal(rt.getProperty(constructed, rt.publicName("n")), 5);
  assert.equal(rt.getProperty(allocated, rt.publicName("n")), 6);

  // Event, of playerglobal, and a subclass of it the SWF declares.
  const event = rt.classNamed("flash.events::Event");
  assert.equal(event.$K.name, "flash.events::Event");
  assert.ok(sameMap(plain, plainClone));
  assert.ok(sameMap(plain, rt.construct(event, "made") as AsObject));
  assert.ok(sameMap(tick, tickClone));
  assert.ok(sameMap(tick, rt.construct(classOf(tick), "made", 1) as AsObject));
  assert.ok(!sameMap(tick, plain));

  // A dynamic class's objects each have dynamic properties of their own.
  assert.ok(sameMap(bag, bag2));
  assert.ok(sameMap(bag, rt.construct(classOf(bag)) as AsObject));
  assert.notEqual(bag.$d, bag2.$d);

  // Display objects are allocated by their hook, through instance(), the class having no constructor.
  const holderClass = classOf(holder);
  assert.equal(holderClass.$K, null);
  assert.equal(Object.getPrototypeOf(holder), holderClass.$it.proto);
  const clip = (player.root.depths.get(1) as MovieClip).object as AsObject;
  assert.equal(clip.$traits.name, "Clip");
  assert.equal(classOf(clip).$K, null);

  // Object, Class and Function, whose objects the runtime makes everywhere, keep instance() too.
  for (const name of ["Object", "Class", "Function"]) {
    assert.equal(rt.classNamed(name).$K, null);
  }

  // Date's and RegExp's prototypes are instances of their class, to which newClass then adds
  // `$p` and `$dontEnum`. An instance given the same two has the prototype's hidden class
  // only if both came from the class's constructor.
  const asPrototype = (cls: AsObject, o: AsObject): AsObject => {
    o.$p = cls.$prototype.$p;
    o.$dontEnum = new Set();
    return o;
  };
  const date = rt.classNamed("Date");
  assert.ok(sameMap(date.$prototype, asPrototype(date, rt.construct(date, Number.NaN))));
  const regexp = rt.classNamed("RegExp");
  assert.ok(sameMap(regexp.$prototype, asPrototype(regexp, rt.construct(regexp, "(?:)"))));
});
