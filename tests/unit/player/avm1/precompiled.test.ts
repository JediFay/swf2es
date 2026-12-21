// AVM1 modules compiled ahead of time, played: the swf2es command writes an
// AVM1 SWF's module under the key the player asks its module cache for, so
// that a player given it through precompiledModules compiles none of the
// SWF's blocks or units, the module imported or evaluated, and traces as
// one that compiled them as they ran; a SWF it loads or imports is found by
// its own key. Where there is no module, or one the player cannot use, it
// compiles as without a cache.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Codegen, createCodegen } from "@swf2es/codegen";
import { readActions, readSwf } from "@swf2es/format";
import { chainCaches, precompiledModules } from "@swf2es/player-hosts/precompiled";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { findActions } from "../../../../packages/player/dist/avm1/precompiled.js";
import type {
  CachedModule,
  FetchResult,
  ModuleCache,
} from "../../../../packages/player/dist/hosts.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { unitActions } from "../../../avm1-backward.ts";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

const out = fileURLToPath(new URL("../../out/avm1-precompiled/", import.meta.url));
const cli = fileURLToPath(new URL("../../../../packages/cli/dist/main.js", import.meta.url));
const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

let noContainer: string | false = false;
try {
  containerEngine();
} catch (e) {
  noContainer = (e as Error).message;
}

/** A compiler that counts the AVM1 blocks and units it compiles, as `identity` if given. */
async function counted(identity?: string | null) {
  const made = await createCodegen(wasm);
  const codegen: Codegen =
    identity === undefined ? made : Object.create(made, { identity: { value: identity } });
  let count = 0;
  const blocks = made.compileActionBlocks.bind(made);
  const unit = made.compileActionUnit.bind(made);
  codegen.compileActionBlocks = (bytes, actions, indices) => {
    count += indices.length;
    return blocks(bytes, actions, indices);
  };
  codegen.compileActionUnit = (bytes, actions, u) => {
    count++;
    return unit(bytes, actions, u);
  };
  return { codegen, compiled: () => count };
}

const as1 = (source: string, version: number) =>
  w.doAction([...script(source, version)(flashAssembler()).end().bytes()]);

/**
 * The main movie: a function defined in its first frame and called there
 * and in a later one, and a child SWF loaded into a clip, whose own function
 * and frames run from its own module.
 */
function mainSwf(version: number): Uint8Array {
  return w.swf({
    version,
    width: 10,
    height: 10,
    frameRate: 24,
    frameCount: 3,
    tags: [
      as1(
        `function twice(x) { return x * 2; }
trace("main " + twice(3));
var holder = createEmptyMovieClip("holder", 1);
holder.loadMovie("child.swf");`,
        version,
      ),
      w.showFrame(),
      as1(`trace("frame 2 " + twice(5));`, version),
      w.showFrame(),
      as1(`trace("frame 3 " + typeof holder.inc + " " + holder.inc(1)); stop();`, version),
      w.showFrame(),
      w.end(),
    ],
  });
}

function childSwf(version: number): Uint8Array {
  return w.swf({
    version,
    width: 10,
    height: 10,
    frameRate: 24,
    frameCount: 1,
    tags: [
      as1(
        `function inc(n) { return n + 1; }
trace("child " + inc(41) + " " + this._name);`,
        version,
      ),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** A SWF whose code goes on in units: unitActions' prefix in a tag Flash skips, its block after. */
function unitSwf(version: number): Uint8Array {
  const { bytes, offset } = unitActions();
  return w.swf({
    version,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [w.tag(253, bytes.subarray(0, offset - 6)), w.tag(12, bytes.subarray(offset), true)],
  });
}

/** `swf` compiled ahead of time by the command into `out`/`name`/: its manifest's URL and AVM1 entry. */
function ahead(name: string, swf: Uint8Array) {
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}${name}.swf`, swf);
  const dir = `${out}${name}/`;
  const r = spawnSync(process.execPath, [cli, `${out}${name}.swf`, "-o", dir, "-q"], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const manifest = pathToFileURL(`${dir}manifest.json`);
  const entry = JSON.parse(readFileSync(`${dir}manifest.json`, "utf8")).avm1;
  return { manifest, entry, dir };
}

const readText = (url: URL) => readFile(fileURLToPath(url), "utf8");

/** Each SWF by its name, at file:///t/. */
function files(byName: Record<string, Uint8Array>) {
  return async (request: { url: string }): Promise<FetchResult> => {
    const bytes = byName[request.url.slice(request.url.lastIndexOf("/") + 1)];
    return bytes ? { bytes, status: 200, headers: [] } : { bytes: null, status: 404, headers: [] };
  };
}

/** `swf` played `frames` frames with `cache`, its loads found by `loaded`: what it traced and how much compiled. */
async function play(
  swf: Uint8Array,
  cache: ModuleCache | null,
  {
    frames = 3,
    loaded = {},
    identity,
  }: { frames?: number; loaded?: Record<string, Uint8Array>; identity?: string | null } = {},
) {
  const { codegen, compiled } = await counted(identity);
  const lines: string[] = [];
  const errors: unknown[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
    realTime: null,
    audio: null,
    url: "file:///t/main.swf",
    fetch: files(loaded),
    moduleCache: cache,
  });
  const player = new Player(swf, null, avm1);
  await player.start();
  for (let frame = 2; frame <= frames; frame++) {
    await avm1.settled();
    avm1.network();
    player.tick();
  }

  assert.deepEqual(errors, []);
  return { lines, compiled: compiled(), codegen };
}

/** A cache in memory, every key asked for kept; one that may hold AVM1 modules unless `holdsAvm1` is false. */
function memoryCache(
  store = new Map<string, CachedModule>(),
  asked: string[] = [],
  holdsAvm1 = true,
): ModuleCache {
  return {
    minBytes: 0,
    holdsAvm1,
    get: async (key) => {
      asked.push(key);
      return store.get(key);
    },
    put: async (key, entry) => {
      store.set(key, entry);
    },
    delete: async (key) => {
      store.delete(key);
    },
  };
}

/** The module of `entry` in `dir` as a cache keeps it. */
function stored(dir: string, entry: { module: string; length: number }): CachedModule {
  const module = readFileSync(dir + entry.module, "utf8");
  return { module, log: "", lengths: [entry.length, 0] };
}

// SWF 6's functions are DefineFunction's, SWF 8's DefineFunction2's.
for (const version of [6, 8]) {
  const main = mainSwf(version);
  const child = childSwf(version);
  const loaded = { "child.swf": child };

  test(`SWF ${version}: a movie and the SWF it loads play from their modules, compiling nothing, evaluated or imported`, async () => {
    const jit = await play(main, null, { loaded });
    assert.deepEqual(jit.lines, ["main 6", "child 42 holder", "frame 2 10", "frame 3 function 2"]);
    assert.ok(jit.compiled > 0);

    const a = ahead(`main-${version}`, main);
    const b = ahead(`child-${version}`, child);
    for (const importModules of [false, true]) {
      const cache = chainCaches(
        precompiledModules(a.manifest, { read: readText, importModules }),
        precompiledModules(b.manifest, { read: readText, importModules }),
      );
      const aot = await play(main, cache, { loaded });
      assert.equal(aot.compiled, 0, `importModules: ${importModules}`);
      assert.deepEqual(aot.lines, jit.lines, `importModules: ${importModules}`);
    }
  });
}

test("the player asks for an AVM1 SWF's module by the key the command writes, nothing put", async () => {
  const main = mainSwf(8);
  const child = childSwf(8);
  const a = ahead("keys-main", main);
  const b = ahead("keys-child", child);
  const store = new Map<string, CachedModule>();
  const asked: string[] = [];
  await play(main, memoryCache(store, asked), { loaded: { "child.swf": child } });
  assert.deepEqual(asked, [a.entry.key, b.entry.key]);
  assert.equal(store.size, 0);
});

test("a cache that holds no AVM1 module is not asked, nor anything where there is nothing to find", async () => {
  const main = mainSwf(8);
  const loaded = { "child.swf": childSwf(8) };
  const { entry, dir } = ahead("not-asked", main);
  const store = new Map([[entry.key, stored(dir, entry)]]);
  const asked: string[] = [];
  // As an IndexedDB cache of what the player compiled: the SWFs are not even hashed.
  const played = await play(main, memoryCache(store, asked, false), { loaded });
  assert.equal(asked.length, 0);
  assert.ok(played.compiled > 0);

  // Chained behind one that may, it is asked through the chain.
  const chain = chainCaches(memoryCache(new Map(), [], false), memoryCache(store, asked));
  assert.equal(chain.holdsAvm1, true);
  assert.equal(chainCaches(memoryCache(new Map(), [], false)).holdsAvm1, false);
  const chained = await play(main, chain, { loaded });
  assert.ok(asked.includes(entry.key));
  assert.ok(chained.compiled > 0, "the child, whose module it lacks, compiles");

  // Nothing to ask is known at once, so a movie's scripts start in the same call.
  const { codegen } = await counted();
  const read = readSwf(main);
  const bytes = read.bytes;
  const one = readActions(read);
  const list = { ...one, blocks: [] };
  const cache = memoryCache(store);
  assert.equal(findActions(codegen, null, bytes, one), null);
  assert.equal(findActions(codegen, memoryCache(store, [], false), bytes, one), null);
  assert.equal(findActions(codegen, cache, bytes, null), null);
  assert.equal(findActions(codegen, cache, bytes, list), null);
  const anonymous = (await counted(null)).codegen;
  assert.equal(findActions(anonymous, cache, bytes, one), null);
  assert.ok(findActions(codegen, cache, bytes, one) instanceof Promise);
});

test("the emitter writes the units' export once, last, on a line of its own, as evaluating a module takes it", async () => {
  const { codegen } = await counted();
  for (const [swf, units] of [
    [unitSwf(8), 1],
    [mainSwf(8), 0],
  ] as const) {
    const read = readSwf(swf);
    const module = codegen.compileActionsModule(read.bytes, readActions(read));
    const exports = module.match(/^export .*$/gm) ?? [];
    assert.equal(exports[0], "export default function (rt) {");
    assert.equal(exports.length, 1 + units);
    assert.equal(module.split("\nexport function units(").length, 1 + units);
    if (units > 0) {
      assert.equal(exports[1], "export function units(rt) {");
      assert.ok(module.lastIndexOf("\nexport ") === module.indexOf("\nexport function units("));
    }
  }
});

test("the module's units, SWF 5 functions' among them, run in place of the units compiled", async () => {
  for (const version of [4, 8]) {
    const swf = unitSwf(version);
    const jit = await play(swf, null, { frames: 1 });
    assert.deepEqual(jit.lines.slice(0, 5), ["1", "2", "3", "done", "in f"]);
    assert.ok(jit.compiled > 1, "its units compiled");

    const { manifest } = ahead(`units-${version}`, swf);
    for (const importModules of [false, true]) {
      const cache = precompiledModules(manifest, { read: readText, importModules });
      const aot = await play(swf, cache, { frames: 1 });
      assert.equal(aot.compiled, 0, `SWF ${version}, importModules: ${importModules}`);
      assert.deepEqual(aot.lines, jit.lines);
      assert.equal(aot.codegen.heldActions().held, 0, "no SWF held to compile its units");
    }
  }
});

test("without an identity, or for a module it cannot use, the player compiles as it runs", async () => {
  const main = mainSwf(8);
  const loaded = { "child.swf": childSwf(8) };
  const { dir, entry } = ahead("fallback", main);
  const expected = (await play(main, null, { loaded })).lines;
  const whole = stored(dir, entry);
  const other = ahead("fallback-other", unitSwf(8));

  const cases: [string, CachedModule | "throw", boolean][] = [
    // Cut short, or of another length than stored with it: deleted.
    ["not whole", { ...whole, module: whole.module.slice(1) }, true],
    ["with a log", { ...whole, log: "x", lengths: [entry.length, 1] }, true],
    // Not a module, or one that does not parse: deleted.
    ["not a module", { module: "x", log: "", lengths: [1, 0] }, true],
    ["not parsed", { module: "export default (", log: "", lengths: [16, 0] }, true],
    // Another SWF's module, of another number of blocks: kept, as the cache's own.
    ["another SWF's", stored(other.dir, other.entry), false],
    ["a cache that throws", "throw", false],
  ];
  for (const [name, answer, deleted] of cases) {
    const store = new Map<string, CachedModule>();
    const cache = memoryCache(store);
    if (answer === "throw") {
      cache.get = async () => {
        throw new Error("no cache");
      };
    } else {
      store.set(entry.key, answer);
    }

    const played = await play(main, cache, { loaded });
    assert.ok(played.compiled > 0, name);
    assert.deepEqual(played.lines, expected, name);
    if (answer !== "throw") {
      assert.equal(store.has(entry.key), !deleted, name);
    }
  }

  // A compiler without an identity has no keys, and asks nothing.
  const asked: string[] = [];
  const store = new Map([[entry.key, whole]]);
  const none = await play(main, memoryCache(store, asked), { loaded, identity: null });
  assert.deepEqual(asked, []);
  assert.ok(none.compiled > 0);
  assert.deepEqual(none.lines, expected);
});

test("an imported SWF's clips run its own module", async () => {
  const library = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [
      w.sprite(2, 1, [as1(`trace("box " + this._name);`, 8), w.showFrame(), w.end()]),
      w.exportAssets([[2, "box"]]),
      w.showFrame(),
      w.end(),
    ],
  });
  const swf = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 2,
    tags: [
      w.importAssets("box.swf", [[9, "box"]]),
      as1(`var b = attachMovie("box", "b", 1); trace(typeof b);`, 8),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
  const loaded = { "box.swf": library };
  const jit = await play(swf, null, { loaded, frames: 2 });
  assert.deepEqual(jit.lines, ["movieclip", "box b"]);

  const cache = chainCaches(
    precompiledModules(ahead("importer", swf).manifest, { read: readText }),
    precompiledModules(ahead("exporter", library).manifest, { read: readText }),
  );
  const aot = await play(swf, cache, { loaded, frames: 2 });
  assert.equal(aot.compiled, 0);
  assert.deepEqual(aot.lines, jit.lines);
});

test("an AVM1 SWF an AS3 Loader loads from a URL plays from its module", {
  skip: noContainer,
}, async () => {
  const child = childSwf(8);
  const { manifest } = ahead("as3-child", child);
  const root = compiler(out)(
    "Avm1Host",
    `package { import flash.display.*; import flash.net.URLRequest;
public class Avm1Host extends Sprite {
  public function Avm1Host() { var l:Loader = new Loader(); addChild(l); l.load(new URLRequest("child.swf")); }
} }`,
  );
  const run = async (cache: ModuleCache | null) => {
    const { codegen, compiled } = await counted();
    const lines: string[] = [];
    const scripting = new Scripting(codegen, {
      print: (line) => lines.push(line),
      url: "file:///t/main.swf",
      fetch: files({ "child.swf": child }),
      moduleCache: cache,
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bare(root, 1, "Avm1Host"), scripting);
    await player.start();
    for (let frame = 0; frame < 3; frame++) {
      await scripting.settled();
      player.tick();
    }

    return { lines, compiled: compiled() };
  };
  const jit = await run(null);
  assert.match(jit.lines.join("\n"), /^child 42 instance\d+$/);
  assert.ok(jit.compiled > 0);
  const aot = await run(precompiledModules(manifest, { read: readText, importModules: true }));
  assert.equal(aot.compiled, 0);
  assert.deepEqual(aot.lines, jit.lines);
});
