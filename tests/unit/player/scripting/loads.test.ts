// What a SWF's scripts load, through the host, and when it comes: a
// Loader's SWF from a URL or from bytes, AS3 or AVM1, its LoaderInfo's
// events and parameters, and a URLRequest as the host's fetch receives it.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Codegen, createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import { containerEngine, runOracle } from "../../../../oracle/oracle.ts";
import type { DecodedImage } from "../../../../packages/player/dist/bitmap/images.js";
import { cpuDrawer } from "../../../../packages/player/dist/cpu/index.js";
import type { Container, MovieClip } from "../../../../packages/player/dist/display/display.js";
import type {
  FetchProgress,
  FetchRequest,
  FetchResult,
} from "../../../../packages/player/dist/hosts.js";
import { pointerTarget } from "../../../../packages/player/dist/input/hit-test.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { bare, innerSwf } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";
import { pngCases, writePng } from "../../native-image/png.ts";
import { loadsSwfs } from "./name-order.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-loads/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

test("the main SWF delivers final progress after its first frame subscribes", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = bare(compiler(out)("MainLoadProgress"), 2, "MainLoadProgress");
  const player = new Player(swf, scripting);
  t.after(() => player.destroy());
  await player.start();

  // AIR with this fixture streamed over HTTP, with trailing binary data keeping the load
  // open after frame 1: its final progress follows INIT and may run a goto before COMPLETE.
  assert.deepEqual(lines, [
    "frame 1",
    "init 1",
    "progress 1 true true true true",
    "frame 2",
    "complete 2",
  ]);
  assert.equal(player.root.currentFrame, 2);
  assert.equal(player.root.playing, false);

  lines.length = 0;
  player.tick();
  player.tick();
  assert.deepEqual(lines, [], "the completed load reports progress only once");
});

test("loadBytes preserves progress before the loaded SWF subscribes", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const compile = compiler(out);
  const host = compile(
    "MainProgressHost",
    `package {
      import flash.display.Sprite;
      public class MainProgressHost extends Sprite {}
    }`,
  );
  const player = new Player(bare(host, 1, "MainProgressHost"), scripting);
  t.after(() => player.destroy());
  await player.start();

  const loader = scripting.rt.construct(scripting.rt.classNamed("flash.display::Loader"));
  player.root.addChildAt(loader.$display, 0);
  scripting.loads.requestLoad(loader, bare(compile("MainLoadProgress"), 2, "MainLoadProgress"));
  await scripting.settled();
  player.tick();
  player.tick();

  // The same fixture in AIR's loadBytes harness sees no late progress and stays stopped.
  assert.deepEqual(lines, ["frame 1", "init 1", "complete 1"]);
  const info = scripting.rt.getProperty(loader, scripting.rt.publicName("contentLoaderInfo"));
  const child = scripting.rt.getProperty(info, scripting.rt.publicName("content"));
  assert.equal((child.$display as MovieClip).currentFrame, 1);
  assert.equal((child.$display as MovieClip).playing, false);
});

test("an unloaded LoaderInfo reports its owner's URL before any load", { skip }, async () => {
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader"));
  const info = rt.getProperty(loader, rt.publicName("contentLoaderInfo"));

  assert.equal(rt.getProperty(info, rt.publicName("url")), null);
  assert.equal(rt.getProperty(info, rt.publicName("loaderURL")), "http://example.test/outer.swf");
});

test("loaderInfo.parameters: the main SWF's query and flashvars, a loaded SWF's query or context's", {
  skip,
}, async () => {
  const lines: string[] = [];
  const compile = compiler(out);
  const inner = bare(compile("ParametersInner"), 1, "ParametersInner");
  const fetches: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf?q=1&shared=query&x=a+b#shared=fragment",
    parameters: { shared: "flashvars", f: "v w" },
    fetch: async ({ url }) => {
      fetches.push(url);
      return { bytes: inner, status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compile("FlashVars"), 2, "FlashVars"), scripting);
  await player.start();

  // The flashvars override the query's names, as Ruffle's; the stage's and
  // the root's are the main SWF's. A context's parameters are told from
  // the call on.
  const main = "{f=v w,q=1,shared=flashvars,x=a b}";
  assert.deepEqual(lines.splice(0), [
    `main ${main} ${main} ${main}`,
    "query after {}",
    "given after {g=ctx}",
  ]);
  assert.deepEqual(fetches, [
    "http://example.test/inner.swf?k=1&k=2&t&=v&w=x=y+z&s=%E2%82%AC#k=3",
    "http://example.test/inner.swf?k=1",
  ]);

  // A URL's query comes with the SWF, at the second PROGRESS, as Flash's
  // (decoded, the last of a name kept, an empty name left out); the
  // context's parameters take its place. The contents' constructors see
  // the same, before the frame's script.
  await scripting.settled();
  player.tick();
  const query = "{k=2,s=€,t=,w=x=y z}";
  assert.deepEqual(lines.splice(0), [
    "query open {}",
    "query progress {}",
    `query progress ${query}`,
    "given open {g=ctx}",
    "given progress {g=ctx}",
    "given progress {g=ctx}",
    `loaded ${query.slice(1, -1)} ${query}`,
    "loaded g=ctx {g=ctx}",
    `query init ${query}`,
    "given init {g=ctx}",
  ]);
});

test("a Loader's load of a URL fetches through the host, and fails as one, in frames", {
  skip,
}, async () => {
  const lines: string[] = [];
  const codegen = await createCodegen(wasm);
  const compile = compiler(out);
  const inner = innerSwf(compile("Inner"));
  const nested = bare(compile("LoadsNested"), 2, "LoadsNested");
  const replacer = bare(compile("Replacer"), 1, "Replacer");
  const fetches: string[] = [];
  const aborted: string[] = [];
  const scripting = new Scripting(codegen, {
    print: (line) => lines.push(line),
    url: "http://example.test/outer.swf",
    fetch: async ({ url }, signal) => {
      fetches.push(url);
      signal.addEventListener("abort", () => aborted.push(url));
      if (url.endsWith("inner.swf") || url.endsWith("deep.swf")) {
        return { bytes: inner, status: 200, headers: [] };
      }

      if (url.endsWith("nested.swf")) {
        return { bytes: nested, status: 200, headers: [] };
      }

      if (url.endsWith("replacer.swf")) {
        return { bytes: replacer, status: 200, headers: [] };
      }

      throw new Error("404");
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compile("LoadsUrl"), 6), scripting);
  await player.start();
  // The frame that asks sees nothing of the loads; the host is asked for the URLs resolved against the SWF's.
  assert.deepEqual(lines.splice(0), ["0 requested inner.swf", "1 requested missing.swf"]);
  assert.deepEqual(fetches, ["http://example.test/inner.swf", "http://example.test/missing.swf"]);

  // The next frame: the bytes that came are told as a URL load tells them,
  // OPEN and the progress, then the content comes as from loadBytes (the
  // loads case has Flash's trace of that); the fetch that failed is an
  // IO_ERROR worded as Flash's, in the order asked; the frame's scripts
  // follow, the content's first after its parent's; INIT and COMPLETE end
  // the frame.
  await scripting.settled();
  player.tick();
  const content = [
    "Inner made false false true true 1 true",
    "Inner added true false false false false true",
    "Inner added true false false true true true",
    "Inner addedToStage true true true true true true",
  ];
  assert.deepEqual(lines.splice(0), [
    "0 open - null false",
    `0 progress 0/${inner.length} null false`,
    `0 progress ${inner.length}/${inner.length} null false`,
    ...content,
    "1 ioError Error #2035: URL Not Found. URL: http://example.test/missing.swf null false",
    "2 requested inner.swf",
    "3 requested nested.swf",
    "4 requested inner.swf",
    "5 requested missing.swf",
    "inner frame 1 true true true true",
    "0 init - http://example.test/inner.swf true",
    "0 complete - http://example.test/inner.swf true",
  ]);
  // Closing a load and replacing one abort their fetches at once.
  assert.deepEqual(aborted, ["http://example.test/inner.swf", "http://example.test/missing.swf"]);
  const contentOf = (loader: number) => (player.root.children[loader] as Container).children[0];
  const first = contentOf(0);

  // The same SWF again, into a child domain of its own, as a Loader without
  // a context loads: its classes are its own, not the first load's, and it
  // plays on its own.
  // The closed load and the replaced one come to nothing; the replacement
  // loads. A loaded SWF's own load resolves against it.
  await scripting.settled();
  // Each load's bytes are told as they came, in the order they came, before
  // the contents that came of them, in the order asked.
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "2 open - null false",
    `2 progress 0/${inner.length} null false`,
    `2 progress ${inner.length}/${inner.length} null false`,
    `3 open - null false`,
    `3 progress 0/${nested.length} null false`,
    `3 progress ${nested.length}/${nested.length} null false`,
    "5 open - null false",
    `5 progress 0/${inner.length} null false`,
    `5 progress ${inner.length}/${inner.length} null false`,
    ...content,
    ...content,
    "frame 3 1,0,1,1,0,1",
    `before reload true ${inner.length} 10`,
    "after reload true 0 0 true true",
    "6 requested inner.swf",
    "7 requested inner.swf",
    "inner frame 2",
    "inner frame 1 true true true true",
    "nested requested deep.swf",
    "inner frame 1 true true true true",
    "2 init - http://example.test/inner.swf true",
    "2 complete - http://example.test/inner.swf true",
    "3 init - http://example.test/nested.swf true",
    "3 complete - http://example.test/nested.swf true",
    "5 init - http://example.test/inner.swf true",
    "5 complete - http://example.test/inner.swf true",
  ]);
  assert.equal(fetches[fetches.length - 1], "http://example.test/deep.swf");
  const second = contentOf(2);
  assert.ok(first.object && second.object);
  assert.notEqual(first.object, second.object);
  assert.notEqual(Object.getPrototypeOf(second.object), Object.getPrototypeOf(first.object));

  // The reload: the first Loader's content went at the call, and the new
  // content comes as a first load's does; the one unloaded before its bytes
  // came stays empty. The nested SWF's content reports the nested SWF as its
  // loaderURL (the last field of addedToStage). The loaded clips' scripts
  // run in tree order, the reloaded one's first again.
  await scripting.settled();
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "0 open - null false",
    `0 progress 0/${inner.length} null false`,
    `0 progress ${inner.length}/${inner.length} null false`,
    // A load replaced from its OPEN listener ends there: no progress, no content.
    "7 open - null false",
    "replaced from open true 0",
    ...content,
    ...content,
    // Loader 0's first content, let go of by the reload, plays on as an orphan: its scripts first.
    "inner frame 1 false true true false",
    "frame 4 1,0,1,1,0,1,0,0 1",
    // An unload asked for again from REMOVED finds no content: one REMOVED; this one stops the content.
    "unloaded from removed 1 0 true",
    "8 requested replacer.swf",
    "inner frame 1 true true true true",
    "inner frame 2",
    "inner frame 1 true true true true",
    "inner frame 2",
    "0 init - http://example.test/inner.swf true",
    "0 complete - http://example.test/inner.swf true",
  ]);
  assert.deepEqual(aborted.slice(2), ["http://example.test/inner.swf"]);

  // The replacement asked for from OPEN loads as any, and the replaced never
  // attached; the nested SWF's two frames loop, so it asks for its load again.
  await scripting.settled();
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "7 open - null false",
    `7 progress 0/${nested.length} null false`,
    `7 progress ${nested.length}/${nested.length} null false`,
    // Content that replaces its own load from its constructor never attaches, and its scripts never run.
    "8 open - null false",
    `8 progress 0/${replacer.length} null false`,
    `8 progress ${replacer.length}/${replacer.length} null false`,
    "replaced from constructor true 0",
    // Loader 0's orphan plays on; loader 2's, stopped, is silent.
    "inner frame 2",
    "frame 5 1,0,0,1,0,1,0,1,0 LoadsNested",
    // From bytes, closing from the first PROGRESS: no second, no content.
    `9 progress 0/${inner.length}`,
    // The content replaced loads another from REMOVED; the replacement that asked is dropped for it.
    "loaded from removed",
    "inner frame 2",
    "nested requested deep.swf",
    "inner frame 2",
    // The replaced content, off the display list, still runs the script it had queued.
    "inner frame 1 false true true false",
    "nested requested deep.swf",
    "7 init - http://example.test/nested.swf true",
    "7 complete - http://example.test/nested.swf true",
  ]);

  // The load the constructor asked for instead comes as any, and with it
  // the loads the two nested SWFs asked for in frame 5, in the order asked.
  await scripting.settled();
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "8 open - null false",
    `8 progress 0/${inner.length} null false`,
    `8 progress ${inner.length}/${inner.length} null false`,
    // The load asked for from REMOVED, the nested SWF, is loader 5's; the one that replaced it is not.
    "5 open - null false",
    `5 progress 0/${nested.length} null false`,
    `5 progress ${nested.length}/${nested.length} null false`,
    ...content,
    ...content,
    ...content,
    // The orphans, newest first: loader 5's replaced content, then loader 0's.
    "inner frame 2",
    "inner frame 1 false true true false",
    "frame 6 1,0,0,1,0,1,0,1,1,0 Inner LoadsNested",
    "inner frame 1 true true true true",
    "inner frame 1 true true true true",
    "inner frame 1 true true true true",
    "nested requested deep.swf",
    "inner frame 1 true true true true",
    "inner frame 1 true true true true",
    "8 init - http://example.test/inner.swf true",
    "8 complete - http://example.test/inner.swf true",
    "5 init - http://example.test/nested.swf true",
    "5 complete - http://example.test/nested.swf true",
  ]);
});

test("a loaded SWF's class is bound to its symbol as soon as a script can find it", {
  skip,
}, async () => {
  const lines: string[] = [];
  const compile = compiler(out);
  // A class bound to a sprite of three frames, in a SWF loaded into its
  // loader's own domain, as an application loads its parts into one
  // domain; and its loader.
  const shared = compile(
    "BoundFrames",
    `package {
  import flash.display.MovieClip;
  public class BoundFrames extends MovieClip {
    public function BoundFrames() { trace("loaded"); }
  }
  public class Frames extends MovieClip {}
}`,
  );
  const loads = compile(
    "LoadsShared",
    `package {
  import flash.display.Loader;
  import flash.display.MovieClip;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  public class LoadsShared extends MovieClip {
    public function LoadsShared() {
      new Loader().load(new URLRequest("frames.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
    }
  }
}`,
  );
  const frames = w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(shared, "BoundFrames"),
      w.symbolClass([
        [0, "BoundFrames"],
        [1, "Frames"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/outer.swf",
    fetch: async () => ({ bytes: frames, status: 200, headers: [] }),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(loads, 2, "LoadsShared"), scripting);
  await player.start();

  // Linked, its frame not yet come, as its document class has not traced:
  // the class found then, as another SWF's load completing would find it,
  // makes the symbol's clip, all its frames, not an empty one.
  await scripting.settled();
  const cls = scripting.rt.classNamed("Frames", scripting.mainDomain);
  const made = scripting.rt.constructClass(cls, []) as avm2.AsObject;
  assert.equal((made.$display as MovieClip).totalFrames, 3);
  assert.deepEqual(lines, []);
});

test("a stalled URLStream does not hold up a later Loader load", { skip }, async () => {
  const compile = compiler(out);
  const inner = innerSwf(compile("Inner"));
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    fetch: ({ url }) =>
      url.endsWith("never.bin")
        ? new Promise(() => {})
        : Promise.resolve({ bytes: inner, status: 200, headers: [] }),
  });
  assert.equal(
    scripting.loads.streamError("missing.bin"),
    "Error #2032: Stream Error. URL: http://example.test/missing.bin",
  );
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compile(
    "StreamLoaderRoot",
    "package { import flash.display.Sprite; public class StreamLoaderRoot extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "StreamLoaderRoot"), scripting);
  await player.start();

  scripting.loads.requestBytes("never.bin", new AbortController().signal, () => {});
  const loader = scripting.rt.construct(
    scripting.rt.classNamed("flash.display::Loader"),
  ) as avm2.AsObject;
  scripting.loads.requestLoadUrl(loader, "inner.swf");
  // settled() waits for both requests, but Loader's preparation must finish
  // independently of the stream that never resolves.
  const preparing = (scripting.loads as unknown as { preparing: Promise<void> }).preparing;
  const finished = await Promise.race([
    preparing.then(() => true),
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), 3000).unref();
    }),
  ]);
  assert.equal(finished, true);

  player.tick();
  assert.ok(loader.$content);
});

test("URLRequest data reaches the host as a query or a copied body", { skip }, async () => {
  const requests: FetchRequest[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    fetch: async (request) => {
      requests.push(request);
      return { bytes: new Uint8Array(0), status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = scripting.rt;
  const name = (property: string) => rt.publicName(property);
  const load = (request: avm2.AsObject) =>
    scripting.loads.requestBytes(request, new AbortController().signal, () => {});
  const cls = rt.classNamed("flash.net::URLRequest");

  const get = rt.construct(cls, "/api?old=1#part") as avm2.AsObject;
  rt.setProperty(get, name("data"), "new=2");
  load(get);
  assert.deepEqual(requests[0], {
    url: "http://example.test/api?old=1&new=2#part",
    method: "GET",
    headers: [],
    body: null,
    purpose: "data",
  });

  const variables = rt.construct(rt.classNamed("flash.net::URLVariables"), "sku=Test");
  rt.setProperty(get, name("data"), variables);
  load(get);
  assert.equal(requests[1].url, "http://example.test/api?old=1&sku=Test#part");

  const post = rt.construct(cls, "/api") as avm2.AsObject;
  rt.setProperty(post, name("method"), "POST");
  rt.setProperty(post, name("contentType"), "text/plain");
  rt.setProperty(post, name("data"), "hello");
  const header = rt.construct(rt.classNamed("flash.net::URLRequestHeader"), "X-Test", "one");
  rt.setProperty(post, name("requestHeaders"), rt.array([header]));
  load(post);
  assert.deepEqual(requests[2], {
    url: "http://example.test/api",
    method: "POST",
    headers: [
      ["X-Test", "one"],
      ["Content-Type", "text/plain"],
    ],
    body: new TextEncoder().encode("hello"),
    purpose: "data",
  });

  const binary = rt.construct(rt.classNamed("flash.utils::ByteArray")) as avm2.AsObject;
  const bytes = avm2.bytesOf(rt, binary);
  bytes.write(new Uint8Array([0, 255, 4]));
  rt.setProperty(post, name("data"), binary);
  load(post);
  bytes.buffer[0] = 9;
  assert.deepEqual(requests[3].body, new Uint8Array([0, 255, 4]));

  const loader = rt.construct(rt.classNamed("flash.display::Loader"));
  rt.callProperty(loader, name("load"), post);
  assert.equal(requests[4].method, "POST");
  assert.deepEqual(requests[4].body, new Uint8Array([9, 255, 4]));

  rt.setProperty(get, name("requestHeaders"), rt.array([header]));
  load(get);
  assert.deepEqual(requests[5].headers, []);

  await scripting.settled();
});

test("a base resolves every relative URL a SWF asks for, as a page's base parameter does", {
  skip,
}, async () => {
  const requests: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/swf/outer.swf",
    base: "http://cdn.example.test/assets/",
    fetch: async (request) => {
      requests.push(request.url);
      return { bytes: new Uint8Array(0), status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = scripting.rt;
  const load = (request: avm2.AsObject | string) =>
    scripting.loads.requestBytes(request, new AbortController().signal, () => {});

  load("data/level.bin");
  load(rt.construct(rt.classNamed("flash.net::URLRequest"), "../root.xml") as avm2.AsObject);
  load("https://other.test/absolute.bin");
  assert.deepEqual(requests, [
    "http://cdn.example.test/assets/data/level.bin",
    // Dot segments fold, as a browser folds them.
    "http://cdn.example.test/root.xml",
    "https://other.test/absolute.bin",
  ]);
  // The SWF's own URL is still its LoaderInfo's.
  assert.equal(scripting.url, "http://example.test/swf/outer.swf");

  await scripting.settled();
});

test("LoaderInfo reports HTTP status between init and complete, and before an I/O error", {
  skip,
}, async () => {
  const compile = compiler(out);
  const inner = innerSwf(compile("Inner"));
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    fetch: async ({ url }) =>
      url.endsWith("inner.swf")
        ? { bytes: inner, status: 200, headers: [] }
        : { bytes: null, status: 404, headers: [] },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  assert.equal(
    scripting.rt.toString(scripting.httpStatus(200)),
    '[HTTPStatusEvent type="httpStatus" bubbles=false cancelable=false eventPhase=2 status=200 redirected=false responseURL=null]',
  );
  const statusEvent = scripting.httpStatus(200);
  const responseURL = scripting.rt.publicName("responseURL");
  scripting.rt.setProperty(statusEvent, responseURL, "http://example.test/inner.swf");
  assert.equal(scripting.rt.getProperty(statusEvent, responseURL), "http://example.test/inner.swf");
  const root = compile(
    "StreamLoaderRoot",
    "package { import flash.display.Sprite; public class StreamLoaderRoot extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "StreamLoaderRoot"), scripting);
  await player.start();

  const loader = scripting.rt.construct(
    scripting.rt.classNamed("flash.display::Loader"),
  ) as avm2.AsObject;
  scripting.loads.requestLoadUrl(loader, "inner.swf");
  const events: string[] = [];
  const info = loader.$loaderInfo as avm2.AsObject;
  info.$listeners = new Map(
    ["open", "progress", "init", "httpStatus", "complete", "ioError"].map((type) => [
      type,
      [
        {
          fn: {
            $f: (event: avm2.AsObject) => {
              events.push(
                type === "httpStatus"
                  ? `${type}:${scripting.rt.getProperty(event, scripting.rt.publicName("status"))}`
                  : type,
              );
            },
          },
          capture: false,
          priority: 0,
        },
      ],
    ]),
  );

  await scripting.settled();
  player.tick();
  assert.deepEqual(events.splice(0), [
    "open",
    "progress",
    "progress",
    "init",
    "httpStatus:200",
    "complete",
  ]);

  scripting.loads.requestLoadUrl(loader, "missing.swf");
  await scripting.settled();
  player.tick();
  assert.deepEqual(events, ["httpStatus:404", "ioError"]);
});

// An AVM1 SWF of version 8: a 10 by 10 square, two frames, and `extra` tags before them.
function avm1Swf(extra: Uint8Array[] = []): Uint8Array {
  const square = w.shape({
    id: 1,
    bounds: [0, 200, 0, 200],
    fills: [0xff0000],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [200, 0] },
          { line: [200, 200] },
          { line: [0, 200] },
          { line: [0, 0] },
        ],
      },
    ],
  });
  return w.swf({
    version: 8,
    width: 30,
    height: 20,
    frameRate: 12,
    frameCount: 2,
    tags: [
      ...extra,
      square,
      w.place({ depth: 1, character: 1 }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** A player of a bare AS3 root and a Loader on it, whose LoaderInfo's events are logged. */
async function avm1Loading(options: ConstructorParameters<typeof Scripting>[1] = {}) {
  const compile = compiler(out);
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    ...options,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compile(
    "Avm1Root",
    "package { import flash.display.Sprite; public class Avm1Root extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "Avm1Root"), scripting);
  await player.start();

  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
  rt.callProperty(player.root.object, rt.publicName("addChild"), loader);
  const info = rt.getProperty(loader, rt.publicName("contentLoaderInfo")) as avm2.AsObject;
  const events: string[] = [];
  info.$listeners = new Map(
    ["open", "progress", "init", "httpStatus", "complete", "ioError"].map((type) => [
      type,
      [
        {
          fn: {
            $f: (event: avm2.AsObject) => {
              const text = type === "ioError" ? rt.getProperty(event, rt.publicName("text")) : "";
              events.push(text ? `${type} ${text}` : type);
            },
          },
          capture: false,
          priority: 0,
        },
      ],
    ]),
  );
  const content = () => rt.getProperty(loader, rt.publicName("content")) as avm2.AsObject | null;
  const get = (name: string) => rt.getProperty(info, rt.publicName(name));
  const parameter = (name: string) =>
    rt.getProperty(get("parameters") as avm2.AsObject, rt.publicName(name));
  return { scripting, player, rt, loader, info, events, content, get, parameter };
}

test("an AVM1 SWF from a URL comes as an AS3 one's content does, its INIT and COMPLETE at the frame's end", {
  skip,
}, async () => {
  const avm1 = avm1Swf();
  const { scripting, player, rt, loader, events, content, get, parameter } = await avm1Loading({
    fetch: async () => ({ bytes: avm1, status: 200, headers: [] }),
  });
  scripting.loads.requestLoadUrl(loader, "avm1.swf?a=1");

  await scripting.settled();
  player.tick();
  assert.deepEqual(events, ["open", "progress", "progress", "init", "httpStatus", "complete"]);
  const movie = content() as avm2.AsObject;
  assert.equal(rt.traitsOf(movie).name, "flash.display::AVM1Movie");
  assert.deepEqual(
    ["actionScriptVersion", "swfVersion", "frameRate", "width", "height"].map(get),
    [2, 8, 12, 30, 20],
  );
  assert.equal(parameter("a"), "1");

  // Added in the frame's construct phase, as an AS3 SWF's root is (Ruffle),
  // it plays on from the next frame.
  const clip = movie.$display as MovieClip;
  assert.equal(clip.children.length, 1);
  const frames = [clip.currentFrame];
  for (let i = 0; i < 3; i++) {
    player.tick();
    frames.push(clip.currentFrame);
  }

  assert.deepEqual(frames, [1, 2, 1, 2]);
});

for (const bytes of [false, true]) {
  test(`an AVM1 SWF loaded from ${bytes ? "bytes" : "a URL"} draws through the AS3 player's current drawer`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const actions = script(
      `var d = this.createEmptyMovieClip("paint", 42);
d.beginFill(0x123456);
d.moveTo(0, 0); d.lineTo(8, 0); d.lineTo(8, 8); d.lineTo(0, 8); d.endFill();
function paintFrame() {
  var b = new flash.display.BitmapData(12, 12, true, 0);
  trace("draw " + b.draw(d) + " " + b.getPixel(3, 3) + " " + b.getPixel(10, 10));
}
paintFrame();
this.onEnterFrame = paintFrame;`,
      8,
    )(flashAssembler());
    const inner = avm1Swf([w.doAction([...actions.end().bytes()])]);
    const { scripting, player, loader } = await avm1Loading({
      print: (line) => lines.push(line),
      fetch: async () => ({ bytes: inner, status: 200, headers: [] }),
    });
    const drawer = cpuDrawer();
    try {
      if (bytes) {
        scripting.loads.requestLoad(loader, inner);
        player.tick(); // Attached now, before the host installs its renderer.
      } else {
        scripting.loads.requestLoadUrl(loader, "avm1.swf");
        await scripting.settled();
      }

      scripting.drawer = drawer;
      player.tick();
      assert.deepEqual(lines.splice(0), ["draw 0 1193046 0"]);

      scripting.drawer = null;
      player.tick();
      assert.deepEqual(lines, ["draw 0 0 0"]);
    } finally {
      player.destroy();
      drawer.destroy();
    }
  });

  test(`an AVM1 SWF loaded from ${bytes ? "bytes" : "a URL"} reads the outer player's Stage dimensions and capabilities without a main timeline's $version`, {
    skip,
  }, async () => {
    const lines: string[] = [];
    const actions = script(
      `trace(Stage.width + " " + Stage.height); trace(typeof $version); trace(typeof getVersion());
var c = System.capabilities;
trace(c.version + "|" + c.os + "|" + c.screenResolutionX + "|" + c.isDebugger);`,
      8,
    )(flashAssembler());
    const inner = avm1Swf([w.doAction([...actions.end().bytes()])]);
    const { scripting, player, loader } = await avm1Loading({
      print: (line) => lines.push(line),
      fetch: async () => ({ bytes: inner, status: 200, headers: [] }),
      platform: { version: "WIN 9,0,115,0", os: "Windows XP" },
      screenCapabilities: { screenResolutionX: 1024 },
    });
    if (bytes) {
      scripting.loads.requestLoad(loader, inner);
    } else {
      scripting.loads.requestLoadUrl(loader, "avm1.swf");
      await scripting.settled();
    }

    player.tick();
    if (bytes) {
      assert.deepEqual(lines, []);
      player.tick();
    }

    // The outer player's platform, screen and debugger, as AS3's Capabilities reports them.
    assert.deepEqual(lines, [
      `${player.width} ${player.height}`,
      "undefined",
      "undefined",
      `WIN 9,0,115,0|Windows XP|1024|${scripting.rt.debugger}`,
    ]);
    assert.notDeepEqual([player.width, player.height], [30, 20]);
    player.destroy();
  });
}

test("an AVM1 SWF AS3 loads resolves its loads and getURL's windows against the page's base, as Flash's plug-in did", {
  skip,
}, async () => {
  const asked: string[] = [];
  const opened: string[] = [];
  const actions = script(
    `createEmptyMovieClip("g", 1).loadMovie("grandchild.swf"); this.getURL("next.html", "_blank");`,
    8,
  )(flashAssembler());
  const inner = avm1Swf([w.doAction([...actions.end().bytes()])]);
  const { scripting, player, loader } = await avm1Loading({
    base: "http://example.test/page/index.html?id=1",
    fetch: async (request) => {
      asked.push(request.url);
      return request.url.endsWith("child.swf")
        ? { bytes: inner, status: 200, headers: [] }
        : { bytes: null, status: 404, headers: [] };
    },
    navigate: (request) => opened.push(request.url),
  });
  scripting.loads.requestLoadUrl(loader, "sub/child.swf");
  await scripting.settled();
  for (let i = 0; i < 3; i++) {
    player.tick();
    await scripting.settled();
  }

  // Each time its frame's actions ran.
  assert.deepEqual(
    [...new Set(asked)],
    ["http://example.test/page/sub/child.swf", "http://example.test/page/grandchild.swf"],
  );
  assert.deepEqual([...new Set(opened)], ["http://example.test/page/next.html"]);
  player.destroy();
});

test("an AVM1 SWF from bytes comes at the end of the frame, its context's parameters on it", {
  skip,
}, async () => {
  const { scripting, player, rt, loader, events, content, parameter } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf(), undefined, new Map([["b", "2"]]));
  assert.deepEqual(events.splice(0), ["progress", "progress"]);
  assert.equal(content(), null);

  // Made in the call, a frame's end away: no settling needed.
  player.tick();
  assert.deepEqual(events, ["init", "complete"]);
  const movie = content() as avm2.AsObject;
  assert.equal(rt.traitsOf(movie).name, "flash.display::AVM1Movie");
  assert.equal(parameter("b"), "2");
  const clip = movie.$display as MovieClip;
  const frames = [clip.currentFrame];
  for (let i = 0; i < 3; i++) {
    player.tick();
    frames.push(clip.currentFrame);
  }

  assert.deepEqual(frames, [1, 1, 2, 1]);
});

test("an AVM1 SWF from bytes with an image comes once it is decoded, or ends in #2124", {
  skip,
}, async () => {
  // DefineBitsJPEG2 holding a PNG's signature, which the decoders below take as an image.
  const png = w.tag(
    21,
    Uint8Array.from([2, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    true,
  );
  const decoded = await avm1Loading({
    decodeImage: async () => ({ width: 1, height: 1, rgba: Uint8Array.from([0, 0, 255, 255]) }),
  });
  decoded.scripting.loads.requestLoad(decoded.loader, avm1Swf([png]));
  decoded.events.splice(0);
  decoded.player.tick();
  assert.deepEqual(decoded.events, []);
  await decoded.scripting.settled();
  decoded.player.tick();
  assert.deepEqual(decoded.events, ["init", "complete"]);
  assert.ok(decoded.content());

  const refused = await avm1Loading({ decodeImage: () => Promise.reject(new Error("no")) });
  refused.scripting.loads.requestLoad(refused.loader, avm1Swf([png]));
  refused.events.splice(0);
  await refused.scripting.settled();
  refused.player.tick();
  assert.deepEqual(refused.events, ["ioError Error #2124: Loaded file is an unknown type."]);
  assert.equal(refused.content(), null);
});

test("an AVM1 SWF from bytes closed or unloaded before the frame's end never comes", {
  skip,
}, async () => {
  const { scripting, player, rt, loader, events, content } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf());
  rt.callProperty(loader, rt.publicName("close"));
  scripting.loads.requestLoad(loader, avm1Swf());
  rt.callProperty(loader, rt.publicName("unload"));
  events.splice(0);
  player.tick();
  assert.deepEqual(events, []);
  assert.equal(content(), null);
  assert.equal((loader.$display as Container).children.length, 0);
});

test("content unloaded, or its player destroyed, is told to the renderer, which keeps what it drew for others", {
  skip,
}, async () => {
  // A renderer that keeps what it drew of objects off the list for new objects of their characters
  // lets go of it at an unload, which it counts, or it would keep the SWF's characters.
  const { unloads } = await import("../../../../packages/player/dist/display/display.js");
  const { scripting, player, rt, loader, content } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf());
  player.tick();
  assert.ok(content());
  const before = unloads.count;
  rt.callProperty(loader, rt.publicName("unload"));
  assert.equal(unloads.count, before + 1);
  // Nothing to let go of: not told.
  rt.callProperty(loader, rt.publicName("unload"));
  assert.equal(unloads.count, before + 1);
  player.destroy();
  assert.equal(unloads.count, before + 2);
});

test("the pointer over an AVM1 movie hits its Loader, the AVM1Movie being no InteractiveObject", {
  skip,
}, async () => {
  const { scripting, player, loader } = await avm1Loading();
  scripting.loads.requestLoad(loader, avm1Swf());
  player.tick();

  assert.equal(pointerTarget(player.stage, 5, 5, player.width, player.height), loader.$display);
  // Off the movie's artwork, the stage.
  assert.equal(pointerTarget(player.stage, 15, 15, player.width, player.height), player.stage);
});

// The names of an AVM1 movie an AS3 Loader holds, and its levels, as Flash
// Player 32's Windows debug projector traced scripts/LoadedAvm1Root.as over
// HOSTED_ROOT: its root is `_root`, never `_level0`, no `_levelN` names
// anything, loadMovieNum and a load into the root itself load nothing and
// the Loader keeps one child, while a MovieClipLoader's load into a clip
// comes, its `_root` the movie's; nor does anything load into the root,
// loadVariables or MovieClipLoader's, or unload it, but into its clips. The
// root's depth and the moves out of the Loader were traced so too, with the
// host at SWF 10 and at SWF 9.
const HOSTED_ROOT = `
function show(p) {
  trace(p + " this " + this + " | _root " + _root + " | _level0 " + _level0 + " | _level1 " + _level1 + " | _parent " + _parent);
  trace(p + " a " + a + " | " + a._target + " | " + targetPath(a) + " | " + a.b + " | " + a.b._target + " | " + targetPath(a.b));
  trace(p + " root " + this._target + " | " + targetPath(this) + " | " + eval("_level0") + " | " + eval("/a") + " | " + eval("_root.a") + " | " + _root["_level0"]);
}
var a = createEmptyMovieClip("a", 1);
a.createEmptyMovieClip("b", 1);
show("1");
trace("1 depth " + getDepth() + " " + a.getDepth());
loadMovieNum("level.swf", 1);
loadVariablesNum("vars.txt", 0);
loadVariablesNum("vars.txt", 1);
var mcl = new MovieClipLoader();
trace("1 loadClip " + mcl.loadClip("level.swf", 1) + " " + mcl.loadClip("level.swf", 0));
var c = createEmptyMovieClip("c", 2);
new MovieClipLoader().loadClip("child.swf", c);
this._name = "renamed";
var n = 0;
onEnterFrame = function () {
  n++;
  if (n == 2) {
    this.loadMovie("level.swf");
    this.loadVariables("vars.txt");
    c.loadVariables("vars.txt");
    unloadMovieNum(0);
    _root.unloadMovie();
    _root.loadMovie("");
  }
  if (n == 6) {
    show("6");
    trace("6 level " + _level1 + " " + typeof _level1 + " " + c.getBytesTotal() + " " + v + " " + c.v);
    var ref = a;
    a.removeMovieClip();
    var again = createEmptyMovieClip("a", 3);
    trace("6 ref " + ref + " " + (ref == again) + " " + ref._name);
    delete onEnterFrame;
  }
};`;

/** An AVM1 SWF of version 8 whose one frame runs `source`. */
function avm1Movie(source: string): Uint8Array {
  return w.swf({
    version: 8,
    width: 320,
    height: 240,
    frameCount: 1,
    tags: [
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** What scripts/LoadedAvm1Root.as and HOSTED_ROOT trace in 16 frames under a root of `version`. */
async function hostedRoot(version: number): Promise<string[]> {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    url: "http://example.test/main.swf",
    // Slow to come, as from a network: settled() waits for the movie's own loads too.
    fetch: async ({ url }) => {
      await new Promise((done) => setTimeout(done, 20));
      if (url.endsWith("vars.txt")) {
        return { bytes: new TextEncoder().encode("v=hello"), status: 200, headers: [] };
      }

      const source = url.endsWith("root.swf")
        ? HOSTED_ROOT
        : url.endsWith("child.swf")
          ? 'trace("child " + _root + " " + _parent);'
          : 'trace("level " + this);';
      return { bytes: avm1Movie(source), status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compiler(out)("LoadedAvm1Root"), 1, "LoadedAvm1Root", 320, 240, version),
    scripting,
  );
  try {
    await player.start();
    for (let i = 0; i < 16; i++) {
      await scripting.settled();
      player.tick();
    }

    return lines;
  } finally {
    player.destroy();
  }
}

test("a loaded AVM1 movie's root is _root, with no levels, as Flash names them", {
  skip,
}, async () => {
  assert.deepEqual(await hostedRoot(10), [
    "1 this _root | _root _root | _level0 undefined | _level1 undefined | _parent undefined",
    "1 a _root.a | /a | _root.a | _root.a.b | /a/b | _root.a.b",
    "1 root / | _root | undefined | _root.a | _root.a | undefined",
    // The Loader's depth, -0xf000, less AVM1's bias (also the corpus's mixed_avm/avm2_loads_avm1).
    "1 depth -77824 1",
    "1 loadClip false false",
    "child _root _root",
    "6 this _root | _root _root | _level0 undefined | _level1 undefined | _parent undefined",
    "6 a _root.a | /a | _root.a | _root.a.b | /a/b | _root.a.b",
    "6 root / | _root | undefined | _root.a | _root.a | undefined",
    "6 level undefined undefined 78 undefined hello",
    "6 ref _root.a true a",
    "as3:children 1 renamed",
    // A root of SWF 10 or later keeps the movie in its Loader, refused before the index is
    // looked at (also the corpus's mixed_avm/avm2_loads_avm1_v10).
    "as3:addChild error 2180, error 2180 1 1",
  ]);
});

test("a root of SWF 9 moves a loaded AVM1 movie out of its Loader", { skip }, async () => {
  // An index past the end is #2006 then (also the corpus's mixed_avm/avm2_loads_avm1_v9).
  assert.deepEqual((await hostedRoot(9)).slice(-1), ["as3:addChild error 2006, added 0 2"]);
});

/**
 * Sources compiled into `out` by ASC with `ascArgs`, by name; paths in the
 * arguments are under `out`'s sources, which the container sees from the
 * repository's root.
 */
function compileWith(sources: [string, string, string[]?][]): Map<string, Uint8Array> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const dir = `${out}sources/`;
  const at = (file: string) => relative(root, `${dir}${file}`);
  for (const [file, source] of sources) {
    mkdirSync(`${dir}${file.slice(0, file.lastIndexOf("/") + 1)}`, { recursive: true });
    writeFileSync(`${dir}${file}`, source);
  }

  const abcs = new Map<string, Uint8Array>();
  for (const [file, , args] of sources) {
    if (!args) {
      continue;
    }

    const name = file.replace(/\.as$/, "");
    const [result] = runOracle(
      [
        {
          source: `${dir}${file}`,
          name: `scripts/${name}`,
          ascArgs: args.map((a) => (a.startsWith("-") ? a : at(a))),
        },
      ],
      out,
      { imports: ["builtin", "playerglobal"], run: false },
    );
    assert.ok(result.compiled, result.compileLog);
    abcs.set(name, new Uint8Array(readFileSync(`${out}scripts/${name}.abc`)));
  }

  return abcs;
}

/**
 * A filler SWF whose code is tens of kilobytes, so that enough of them
 * let go of make the compiler's rebuild worth it.
 */
function heavyFiller(compile: ReturnType<typeof compiler>): Uint8Array {
  const methods = Array.from(
    { length: 150 },
    (_, i) => `public function m${i}(x:Number):Number { return x > ${i} ? x - ${i} : x + ${i}; }`,
  ).join("\n    ");
  return bare(
    compile(
      "NestFiller",
      `package { import flash.display.Sprite; public class NestFiller extends Sprite {
    ${methods}
  } }`,
    ),
    1,
    "NestFiller",
  );
}

/**
 * Play `main` with `swfs` to fetch by name until it traces "child loaded",
 * letting timers and idle callbacks run between frames, as a page's would:
 * its trace, how often the compiler rebuilt before the first revival, how
 * many domains were revived, how often a revival was left to a move (see
 * Codegen.reviveDomain), and the compiler's usage at the end.
 */
async function playNested(
  [main, name]: [Uint8Array, string],
  swfs: Record<string, Uint8Array | ((progress?: FetchProgress) => Promise<FetchResult>)>,
): Promise<{
  lines: string[];
  compacted: number;
  revived: number;
  stepped: number;
  usage: ReturnType<Codegen["usage"]>;
  scripting: Scripting;
}> {
  const lines: string[] = [];
  const codegen = await createCodegen(wasm);
  const counts = { compacted: 0, revived: 0, stepped: 0 };
  const revivedDomains = new Set<number>();
  const { compactStep, reviveDomain } = codegen;
  // Each move made whole in the call that asks for it, so that the compiler
  // has let the parent's ABCs go before the child loads however busy the
  // machine running the tests is.
  codegen.compactStep = () => {
    const progress = compactStep({ timeRemaining: () => Number.POSITIVE_INFINITY });
    counts.compacted += progress === "done" && counts.revived === 0 ? 1 : 0;
    return progress;
  };
  codegen.reviveDomain = (domain, abcs, stepped) => {
    revivedDomains.add(domain);
    counts.revived = revivedDomains.size;
    const live = reviveDomain(domain, abcs, stepped);
    counts.stepped += live ? 0 : 1;
    return live;
  };
  const scripting = new Scripting(codegen, {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: async ({ url }, _signal, progress) => {
      const bytes = swfs[url.slice(url.lastIndexOf("/") + 1)];
      if (!bytes) {
        throw new Error("404");
      }

      if (typeof bytes === "function") {
        return bytes(progress);
      }

      return { bytes, status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(main, 1, name), scripting);
  await player.start();
  for (let frame = 0; frame < 2000 && !lines.includes("child loaded"); frame++) {
    await scripting.settled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    player.tick();
  }

  return { lines, ...counts, usage: codegen.usage(), scripting };
}

/** The main SWF: loads parent.swf, then `between` if any into its own domain, then FILLERS fillers, then has the parent load its child. */
function nestMain(compile: ReturnType<typeof compiler>, between: boolean): [Uint8Array, string] {
  const name = between ? "NestMainBetween" : "NestMain";
  return [
    compile(
      name,
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  public class ${between ? "NestMainBetween" : "NestMain"} extends Sprite {
    private var parentLoader:Loader = new Loader();
    private var fillers:int = 0;
    public function ${between ? "NestMainBetween" : "NestMain"}() {
      parentLoader.contentLoaderInfo.addEventListener(Event.COMPLETE, ${between ? "loadBetween" : "fill"});
      parentLoader.load(new URLRequest("parent.swf"));
    }
    private function loadBetween(e:Event):void {
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, fill);
      loader.load(new URLRequest("between.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
    }
    private function fill(e:Event):void {
      if (fillers++ == ${FILLERS}) {
        trace("filled");
        Object(parentLoader.content).loadChild();
        return;
      }
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, fill);
      loader.load(new URLRequest("filler.swf"));
    }
  }
}`,
    ),
    name,
  ];
}

/** Enough fillers for the compiler to let go of the parent's ABCs. */
const FILLERS = 120;

const LOAD_CHILD = `public function loadChild():void {
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void { trace("child loaded"); });
      loader.load(new URLRequest("child.swf"));
    }`;

test("a SWF loaded under a loaded SWF links against its classes after the compiler let them go", {
  skip,
}, async () => {
  // The parent, loaded by the main SWF, loads the child into a child of
  // its own domain once the main SWF has loaded enough others since for
  // the compiler to have let go of the parent's ABC; the child's class
  // extends the parent's and overrides a method of it, compiled against
  // the parent's ABC, which it does not define again.
  const compile = compiler(out);
  const abcs = compileWith([
    [
      "NestParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  public class NestParent extends Sprite {
    public function NestParent() { trace("parent"); }
    public function greet():String { return "hello from the parent"; }
    ${LOAD_CHILD}
  }
}`,
      [],
    ],
    [
      "NestChild.as",
      `package {
  public class NestChild extends NestParent {
    public function NestChild() { trace("child: " + greet()); }
    override public function greet():String { return "the child of " + super.greet(); }
  }
}`,
      ["-import", "../scripts/NestParent.abc"],
    ],
  ]);
  const { lines, compacted, revived } = await playNested(nestMain(compile, false), {
    "parent.swf": bare(abcs.get("NestParent") as Uint8Array, 1, "NestParent"),
    "child.swf": bare(abcs.get("NestChild") as Uint8Array, 1, "NestChild"),
    "filler.swf": heavyFiller(compile),
  });

  assert.deepEqual(lines, [
    "parent",
    "filled",
    "parent",
    "child: the child of hello from the parent",
    "child loaded",
  ]);
  // The fillers' domains were evicted and compacted away, the parent's
  // with them, which was then revived once for the child.
  assert.ok(compacted >= 1, `${compacted} compactions`);
  assert.equal(revived, 1);
});

test("a revived SWF's classes keep the types they resolved, though its parent's domain defines one later", {
  skip,
}, async () => {
  // The parent's Foo resolves its slot x to the parent's T as the parent
  // runs; then the main SWF loads another SWF into its own domain, with a
  // T of another layout, which a lookup from the parent's domain now finds
  // first. After the compiler let go of the parent's ABC and linked it
  // again for the child, Foo.x must still be the parent's T, as it is in
  // avmplus, which resolves a class's types once.
  const compile = compiler(out);
  const parentT = "package { public class T { public function a():int { return 1; } } }";
  const abcs = compileWith([
    ["parent/T.as", parentT],
    [
      "nest/Foo.as",
      "package { public class Foo { public static var last:Foo; public var x:T; public function Foo() { x = new T(); last = this; } } }",
    ],
    [
      "main/T.as",
      'package { public class T { public var pad:Number; public function z():int { return 9; } public function a():String { return "the main SWF\'s T"; } } }',
    ],
    [
      "NestShadowParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  public class NestShadowParent extends Sprite {
    public var foo:Foo = new Foo();
    public function NestShadowParent() { trace("parent " + foo.x.a()); }
    ${LOAD_CHILD}
  }
}`,
      ["-in", "parent/T.as", "-in", "nest/Foo.as"],
    ],
    [
      "NestShadowBetween.as",
      'package { import flash.display.Sprite; public class NestShadowBetween extends Sprite { public function NestShadowBetween() { trace("between " + new T().a()); } } }',
      ["-in", "main/T.as"],
    ],
    [
      "NestShadowChild.as",
      'package { import flash.display.Sprite; public class NestShadowChild extends Sprite { public function NestShadowChild() { trace("child " + Foo.last.x.a()); } } }',
      ["-import", "../scripts/NestShadowParent.abc"],
    ],
  ]);
  const { lines, compacted, revived } = await playNested(nestMain(compile, true), {
    "parent.swf": bare(abcs.get("NestShadowParent") as Uint8Array, 1, "NestShadowParent"),
    "between.swf": bare(abcs.get("NestShadowBetween") as Uint8Array, 1, "NestShadowBetween"),
    "child.swf": bare(abcs.get("NestShadowChild") as Uint8Array, 1, "NestShadowChild"),
    "filler.swf": heavyFiller(compile),
  });

  assert.deepEqual(lines, [
    "parent 1",
    "between the main SWF's T",
    "filled",
    "child 1",
    "child loaded",
  ]);
  assert.ok(compacted >= 1, `${compacted} compactions`);
  assert.equal(revived, 1);
});

test("a SWF loaded under a loaded SWF waits for the revival a large domain moves to make", {
  skip,
}, async () => {
  // As the first nested case, but the main SWF also loads into its own
  // domain, which stays, a SWF of thousands of methods: the compiler's
  // domain is then large enough that reviving the parent's, which links
  // every live ABC again, is left to a move a part at a time, and the
  // child's link waits for it while frames go on.
  const compile = compiler(out);
  const abcs = compileWith([
    [
      "NestMovedParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  public class NestMovedParent extends Sprite {
    public function NestMovedParent() { trace("parent"); }
    public function greet():String { return "hello from the parent"; }
    ${LOAD_CHILD}
  }
}`,
      [],
    ],
    [
      "NestMovedChild.as",
      `package {
  public class NestMovedChild extends NestMovedParent {
    public function NestMovedChild() { trace("child: " + greet()); }
    override public function greet():String { return "the child of " + super.greet(); }
  }
}`,
      ["-import", "../scripts/NestMovedParent.abc"],
    ],
  ]);
  const methods = Array.from(
    { length: HEAVY_Methods },
    (_, i) =>
      `public function h${i}(x:Number, s:String):String { return x > ${i} ? s + "${i}" : String(x * ${i}); }`,
  ).join("\n    ");
  const heavy = compile(
    "NestHeavy",
    `package { import flash.display.Sprite; public class NestHeavy extends Sprite {
    public function NestHeavy() { trace("between " + h1(2, "a")); }
    ${methods}
  } }`,
  );
  const { lines, revived, stepped, usage } = await playNested(nestMain(compile, true), {
    "parent.swf": bare(abcs.get("NestMovedParent") as Uint8Array, 1, "NestMovedParent"),
    "between.swf": bare(heavy, 1, "NestHeavy"),
    "child.swf": bare(abcs.get("NestMovedChild") as Uint8Array, 1, "NestMovedChild"),
    "filler.swf": heavyFiller(compile),
  });

  assert.deepEqual(lines, [
    "parent",
    "between a1",
    "filled",
    "parent",
    "child: the child of hello from the parent",
    "child loaded",
  ]);
  assert.ok(usage.live > 4 << 20, `live ${usage.live}`);
  assert.equal(revived, 1);
  assert.ok(stepped >= 1, "the revival was left to a move");
  assert.equal(usage.moves.revived, 1);
});

/** The methods of the class that makes the compiler's domain large enough for a revival to move. */
const HEAVY_Methods = 3000;

test("links into a large evicted domain and into a child of it wait for one revival, a load failed midway beside them", {
  skip,
}, async () => {
  // As the case above, but the parent loads three SWFs at once: one into
  // its own domain, one into a child of it, and one whose response breaks
  // off after its first bytes, the first two of them only. Each begins a
  // revival of the parent's domain as its bytes come; the two links wait
  // for the one revival, and the broken load fails as it would anyway.
  const compile = compiler(out);
  const abcs = compileWith([
    [
      "NestTwoParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.events.IOErrorEvent;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  public class NestTwoParent extends Sprite {
    private var done:int = 0;
    public function NestTwoParent() { trace("parent"); }
    public function greet():String { return "hello from the parent"; }
    public function loadChild():void {
      var broken:Loader = new Loader();
      broken.contentLoaderInfo.addEventListener(IOErrorEvent.IO_ERROR, function (e:Event):void { trace("broken failed"); loaded(); });
      broken.load(new URLRequest("broken.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
      var sibling:Loader = new Loader();
      sibling.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void { loaded(); });
      sibling.load(new URLRequest("sibling.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
      var child:Loader = new Loader();
      child.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void { loaded(); });
      child.load(new URLRequest("child.swf"));
    }
    private function loaded():void { if (++done == 3) { trace("child loaded"); } }
  }
}`,
      [],
    ],
    [
      "NestTwoSibling.as",
      `package {
  public class NestTwoSibling extends NestTwoParent {
    public function NestTwoSibling() { trace("sibling: " + greet()); }
  }
}`,
      ["-import", "../scripts/NestTwoParent.abc"],
    ],
    [
      "NestTwoChild.as",
      `package {
  public class NestTwoChild extends NestTwoParent {
    public function NestTwoChild() { trace("child: " + greet()); }
  }
}`,
      ["-import", "../scripts/NestTwoParent.abc"],
    ],
  ]);
  const methods = Array.from(
    { length: HEAVY_Methods },
    (_, i) =>
      `public function h${i}(x:Number, s:String):String { return x > ${i} ? s + "${i}" : String(x * ${i}); }`,
  ).join("\n    ");
  const heavy = compile(
    "NestTwoHeavy",
    `package { import flash.display.Sprite; public class NestTwoHeavy extends Sprite {
    public function NestTwoHeavy() { trace("between " + h1(2, "a")); }
    ${methods}
  } }`,
  );
  const sibling = bare(abcs.get("NestTwoSibling") as Uint8Array, 1, "NestTwoSibling");
  const { lines, revived, stepped, usage, scripting } = await playNested(nestMain(compile, true), {
    "parent.swf": bare(abcs.get("NestTwoParent") as Uint8Array, 1, "NestTwoParent"),
    "between.swf": bare(heavy, 1, "NestTwoHeavy"),
    "sibling.swf": sibling,
    "child.swf": bare(abcs.get("NestTwoChild") as Uint8Array, 1, "NestTwoChild"),
    "filler.swf": heavyFiller(compile),
    // Its first bytes in pieces of two and the rest, a SWF of AS3 as far as they go.
    "broken.swf": async (progress) => {
      progress?.open({ status: 200, headers: [] }, sibling.length);
      progress?.data(sibling.subarray(0, 2));
      progress?.data(sibling.subarray(2, 3));
      progress?.data(sibling.subarray(3, sibling.length >> 1));
      throw new Error("connection reset");
    },
  });

  assert.deepEqual(lines.slice(0, 3), ["parent", "between a1", "filled"]);
  assert.equal(lines.at(-1), "child loaded");
  assert.deepEqual(lines.slice(3, -1).sort(), [
    "broken failed",
    "child: hello from the parent",
    "parent",
    "parent",
    "sibling: hello from the parent",
  ]);
  assert.ok(usage.live > 4 << 20, `live ${usage.live}`);
  assert.equal(revived, 1);
  assert.ok(stepped >= 1, "the revival was left to a move");
  assert.equal(usage.moves.revived, 1);
  // The links that needed the domain keep it live; none was left to the early revivals alone.
  const code = (scripting as unknown as { code: { revivedEarly: Set<number> } }).code;
  assert.equal(code.revivedEarly.size, 0);
});

test("the main SWF's code keeps its domain after a load where frames name no Function's script", {
  skip,
}, async () => {
  // JavaScriptCore's frames name no script for a Function's code, as here:
  // a module's then names none, and must not be taken for the host code
  // the next frame is, whose every caller, the main SWF's code too, would
  // then be in the child's domain. (In a document the player evaluates
  // modules as scripts of their own there; node has none.)
  const compile = compiler(out);
  const child = compile(
    "FramesChild",
    `package {
  import flash.display.Sprite;
  public class FramesChild extends Sprite {}
}
class ChildOnly {}`,
  );
  const main = compile(
    "FramesMain",
    `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  public class FramesMain extends Sprite {
    public function FramesMain() {
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.INIT, function (e:Event):void {
        trace(ApplicationDomain.currentDomain.hasDefinition("FramesChild"));
        trace(ApplicationDomain.currentDomain.hasDefinition("FramesMain"));
        trace("child loaded");
      });
      loader.load(new URLRequest("child.swf"));
    }
  }
}`,
  );
  const prepare = Error.prepareStackTrace;
  Error.prepareStackTrace = (_error, sites) =>
    sites
      .map((site) => {
        const at = site.isEval()
          ? ""
          : `${site.getScriptNameOrSourceURL()}:${site.getLineNumber()}:${site.getColumnNumber()}`;
        return `${site.getFunctionName() ?? ""}@${at}`;
      })
      .join("\n");
  try {
    const { lines } = await playNested([main, "FramesMain"], {
      "child.swf": bare(child, 1, "FramesChild"),
    });

    assert.deepEqual(lines, ["false", "true", "child loaded"]);
  } finally {
    Error.prepareStackTrace = prepare;
  }
});

/**
 * A player by the real clock whose root traces each ENTER_FRAME, has
 * arm(ms) trace "timeout <ms>" after `ms` and every(ms) "tick" each `ms`, its loads' links held until `release`
 * is called; `step` moves the clock by a 60 Hz display's interval and advances.
 */
async function heldLoading() {
  const compile = compiler(out);
  const lines: string[] = [];
  let now = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: () => now,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compile(
    "HoldRoot",
    `package {
      import flash.display.Sprite;
      import flash.events.Event;
      import flash.utils.setInterval;
      import flash.utils.setTimeout;
      public class HoldRoot extends Sprite {
        public function HoldRoot() {
          addEventListener(Event.ENTER_FRAME, function(e:Event):void { trace("frame"); });
        }
        public function arm(ms:int):void {
          setTimeout(function():void { trace("timeout " + ms); }, ms);
        }
        public function every(ms:int):void {
          setInterval(function():void { trace("tick"); }, ms);
        }
      }
    }`,
  );
  const player = new Player(bare(root, 1, "HoldRoot"), scripting);
  await player.start();

  const code = scripting.code as unknown as { link: (...args: unknown[]) => Promise<unknown> };
  const link = code.link.bind(code);
  // hold() makes the links from then on wait for the next release.
  let release = () => {};
  let held = Promise.resolve();
  const hold = () => {
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  hold();
  code.link = async (...args) => {
    await held;
    return link(...args);
  };

  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
  rt.callProperty(player.root.object, rt.publicName("addChild"), loader);
  const step = (calls = 1) => {
    for (let i = 0; i < calls; i++) {
      now += 1000 / 60;
      player.advance(1000 / 60);
    }
  };
  // The host's typical interval, known.
  step(10);
  lines.length = 0;
  const arm = (ms: number) => rt.callProperty(player.root.object, rt.publicName("arm"), ms);
  const every = (ms: number) => rt.callProperty(player.root.object, rt.publicName("every"), ms);
  const content = () => rt.getProperty(loader, rt.publicName("content"));
  return { scripting, loader, lines, step, arm, every, content, hold, release: () => release() };
}

test("a load from bytes comes in the next frame however long its code takes, the timers after it", {
  skip,
}, async () => {
  const held = await heldLoading();
  held.scripting.loads.requestLoad(held.loader, innerSwf(compiler(out)("Inner"), 1));
  // Timers set at the call that count on the content by then, as content may.
  held.arm(10);
  held.arm(1000);
  held.every(10);

  // Two seconds of the host's: no frame, and only the timers due by the
  // frame's slot, between frames, as Flash's before its parse.
  held.step(120);
  assert.deepEqual(
    held.lines.filter((line) => line !== "tick"),
    ["timeout 10"],
  );
  assert.ok(held.lines.filter((line) => line === "tick").length <= 3, held.lines.join(" | "));
  assert.equal(held.content(), null);

  held.release();
  await held.scripting.settled();
  held.lines.length = 0;
  held.step();
  assert.equal(held.lines[0], "frame");
  assert.ok(!held.lines.some((line) => line.startsWith("timeout") || line === "tick"));
  assert.ok(held.content());

  // The time held counts: what fell due in it fires now, once each, the
  // interval's lost ticks dropped, not the second's wait over again.
  held.step(3);
  const after = held.lines.filter((line) => line === "tick" || line.startsWith("timeout"));
  assert.deepEqual(
    after.filter((line) => line !== "tick"),
    ["timeout 1000"],
  );
  assert.ok(after.filter((line) => line === "tick").length <= 3, held.lines.join(" | "));
});

test("a closed load from bytes still compiling does not end the wait for one after it", {
  skip,
}, async () => {
  const held = await heldLoading();
  const inner = innerSwf(compiler(out)("Inner"), 1);
  // The second load closes the first, which still compiles ahead of it.
  held.scripting.loads.requestLoad(held.loader, inner);
  held.scripting.loads.requestLoad(held.loader, inner);

  held.step(120);
  assert.equal(held.lines.length, 0, held.lines.join(" | "));
  held.release();
  await held.scripting.settled();
  held.step();
  assert.equal(held.lines[0], "frame");
  assert.ok(held.content());
});

test("a frame waits ten seconds at most for a load from bytes", { skip }, async () => {
  const held = await heldLoading();
  held.scripting.loads.requestLoad(held.loader, innerSwf(compiler(out)("Inner"), 1));

  held.step(590);
  assert.equal(held.lines.length, 0, held.lines.join(" | "));
  held.step(20);
  assert.ok(held.lines.includes("frame"));
  assert.equal(held.content(), null);
  held.release();
});

test("each load from bytes waited for has ten seconds of its own", { skip }, async () => {
  const held = await heldLoading();
  const inner = innerSwf(compiler(out)("Inner"), 1);
  held.scripting.loads.requestLoad(held.loader, inner);
  held.step(480);
  held.release();
  await held.scripting.settled();
  held.step();
  assert.ok(held.content());

  // Asked again as the first came: eight seconds on, it still holds the frame.
  held.hold();
  held.scripting.loads.requestLoad(held.loader, inner);
  held.lines.length = 0;
  held.step(480);
  assert.equal(held.lines.length, 0, held.lines.join(" | "));
  held.release();
  await held.scripting.settled();
  held.step();
  assert.equal(held.lines[0], "frame");
  assert.ok(held.content());
});

const signatures = {
  png: Uint8Array.of(0x89, 0x50, 0x4e, 0x47),
  jpeg: Uint8Array.of(0xff, 0xd8, 0xff),
  gif: Uint8Array.of(0x47, 0x49, 0x46, 0x38),
};
const decoded: DecodedImage = {
  width: 2,
  height: 1,
  rgba: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255),
};

function loaderOf(s: Scripting, listener?: (type: string, event: avm2.AsObject) => void) {
  const rt = s.rt;
  const get = (o: avm2.AsObject, name: string) => rt.getProperty(o, rt.publicName(name));
  const loader = rt.construct(rt.classNamed("flash.display::Loader"));
  const info = get(loader, "contentLoaderInfo");
  const events: string[] = [];
  info.$listeners = new Map(
    ["open", "progress", "init", "httpStatus", "complete", "ioError", "unload"].map((type) => [
      type,
      [
        {
          fn: {
            $f: (e: avm2.AsObject) => {
              events.push(type);
              listener?.(type, e);
            },
          },
          capture: false,
          priority: 0,
        },
      ],
    ]),
  );
  return { loader, info, get, events };
}

async function deliver(s: Scripting): Promise<void> {
  await s.settled();
  const ends = s.loads.completeLoads();
  for (let i = 0; i < ends.length; i++) {
    ends[i]();
  }
}

test("image URL loads sniff bytes and publish Bitmap metadata after progress", {
  skip,
}, async (t) => {
  let bytes = signatures.png;
  const formats: string[] = [];
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    url: "https://example.test/main.swf",
    fetch: async () => ({
      bytes,
      status: 200,
      headers: [["Content-Type", "text/plain"]],
      url: "https://example.test/redirected.bin",
    }),
    decodeImage: async (_data, format) => {
      formats.push(format);
      return decoded;
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());

  for (const format of ["png", "jpeg", "gif"] as const) {
    bytes = signatures[format];
    const { loader, info, get, events } = loaderOf(s, (type) => {
      if (type === "open" || type === "progress") {
        assert.equal(get(info, "contentType"), null);
        assert.equal(get(loader, "content"), null);
      }
    });
    s.loads.requestLoadUrl(loader, "wrong.swf");
    assert.equal(get(info, "applicationDomain"), null);
    await deliver(s);
    assert.deepEqual(events, ["open", "progress", "progress", "init", "httpStatus", "complete"]);
    const bitmap = get(loader, "content");
    assert.equal(s.rt.traitsOf(bitmap).name, "flash.display::Bitmap");
    assert.equal(get(bitmap, "root"), bitmap);
    assert.equal(get(bitmap, "loaderInfo"), info);
    assert.equal(get(bitmap, "parent"), loader);
    assert.equal(get(info, "contentType"), `image/${format}`);
    assert.equal(get(info, "width"), 2);
    assert.equal(get(info, "height"), 1);
    assert.equal(get(info, "url"), "https://example.test/redirected.bin");
    assert.ok(get(info, "applicationDomain"));
    assert.equal(get(get(bitmap, "bitmapData"), "transparent"), format !== "jpeg");
    for (const name of ["swfVersion", "actionScriptVersion", "frameRate"]) {
      assert.throws(
        () => get(info, name),
        (error: unknown) => get(error as avm2.AsObject, "errorID") === 2098,
      );
    }

    s.loads.unload(loader);
    assert.equal(get(info, "applicationDomain"), null);
    assert.equal(get(info, "contentType"), null);
    assert.equal(get(bitmap, "parent"), null);
    assert.equal(get(get(bitmap, "bitmapData"), "width"), 2);
  }

  assert.deepEqual(formats, ["png", "jpeg", "gif"]);
  assert.deepEqual(errors, []);
});

test("in node, a loaded PNG, JPEG or GIF decodes with the default decoder, Wuffs'", {
  skip,
}, async (t) => {
  const rgbaCase = pngCases().find((c) => c.colorType === 6 && c.depth === 8 && !c.interlaced);
  assert.ok(rgbaCase);
  const png = writePng(rgbaCase, 5);
  const files = {
    png: png.png,
    jpeg: new Uint8Array(
      readFileSync(new URL("../../native-image/baseline-420.jpg", import.meta.url)),
    ),
    gif: new Uint8Array(readFileSync(new URL("../../native-image/offset.gif", import.meta.url))),
  };
  let bytes = files.png;
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    url: "https://example.test/main.swf",
    fetch: async () => ({ bytes, status: 200, headers: [], url: "https://example.test/image" }),
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());

  const sizes: number[][] = [];
  for (const format of ["png", "jpeg", "gif"] as const) {
    bytes = files[format];
    const { loader, info, get, events } = loaderOf(s);
    s.loads.requestLoadUrl(loader, "image");
    await deliver(s);
    assert.ok(events.includes("complete"), `${format}: ${events}`);
    assert.equal(get(info, "contentType"), `image/${format}`);
    const data = get(get(loader, "content"), "bitmapData");
    sizes.push([get(data, "width"), get(data, "height")]);
    if (format === "png") {
      const pixel = (x: number, y: number) =>
        s.rt.callProperty(data, s.rt.publicName("getPixel32"), x, y) >>> 0;
      // Each pixel's alpha, as the PNG has it (its colours come back through premultiplication).
      for (const [x, y] of [
        [0, 0],
        [7, 4],
        [12, 10],
      ]) {
        const at: number = (y * rgbaCase.width + x) * 4;
        const a: number = png.rgba[at + 3];
        assert.equal(pixel(x, y) >>> 24, a, `alpha at ${x},${y}`);
      }
    }
  }

  assert.deepEqual(sizes, [
    [rgbaCase.width, rgbaCase.height],
    [37, 23],
    [60, 40],
  ]);
  assert.deepEqual(errors, []);
});

test("closing an image during decode cannot replace newer content or overtake queued loads", {
  skip,
}, async (t) => {
  let signalStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  let finishDecode: (image: DecodedImage) => void = () => {};
  const decoding = new Promise<DecodedImage>((resolve) => {
    finishDecode = resolve;
  });
  const formats: string[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    decodeImage: async (_data, format) => {
      formats.push(format);
      if (format === "png") {
        signalStarted();
        return decoding;
      }

      return decoded;
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const first = loaderOf(s);
  const second = loaderOf(s);
  s.loads.requestLoad(first.loader, signatures.png);
  await started;
  s.loads.requestLoad(second.loader, signatures.gif);
  assert.deepEqual(s.loads.completeLoads(), []);
  assert.deepEqual(formats, ["png"]);
  s.loads.unload(first.loader);
  s.loads.requestLoad(first.loader, signatures.jpeg);
  first.events.length = 0;
  second.events.length = 0;
  finishDecode(decoded);
  await deliver(s);
  assert.deepEqual(formats, ["png", "gif", "jpeg"]);
  assert.deepEqual(first.events, ["init", "complete"]);
  assert.deepEqual(second.events, ["init", "complete"]);
  assert.equal(first.get(first.info, "contentType"), "image/jpeg");
  assert.equal(second.get(second.info, "contentType"), "image/gif");
  assert.equal(first.get(first.loader, "numChildren"), 1);
});

test("image loads can be cancelled from progress or INIT without a stale COMPLETE", {
  skip,
}, async (t) => {
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    fetch: async () => ({ bytes: signatures.png, status: 200, headers: [] }),
    decodeImage: async () => decoded,
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  for (const url of [false, true]) {
    for (const cancelAt of ["progress", "init"]) {
      const { loader, info, get, events } = loaderOf(s, (type) => {
        if (type === cancelAt) {
          s.loads.unload(loader);
        }
      });
      if (url) {
        s.loads.requestLoadUrl(loader, "image.png");
      } else {
        s.loads.requestLoad(loader, signatures.png);
      }

      await deliver(s);
      assert.equal(events.includes("complete"), false);
      assert.equal(events.includes("init"), cancelAt === "init");
      assert.equal(get(loader, "content"), null);
      assert.equal(get(loader, "numChildren"), 0);
      assert.equal(get(info, "contentType"), null);
      assert.equal(get(info, "bytesLoaded"), 0);
    }
  }

  assert.deepEqual(errors, []);
});

test("failed image decoding delivers IOError 2124 and leaves the queue usable", {
  skip,
}, async (t) => {
  let attempt = 0;
  const errors: number[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    decodeImage: async () => {
      switch (attempt++) {
        case 0:
          return null;
        case 1:
          throw new Error("decoder failed");
        case 2:
          return { width: 0, height: 0, rgba: new Uint8Array(0) };
        default:
          return decoded;
      }
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const { loader, info, get, events } = loaderOf(s, (type, event) => {
    if (type === "ioError") {
      assert.match(get(event, "text"), /^Error #2124:/);
      errors.push(2124);
    }
  });
  for (let i = 0; i < 4; i++) {
    s.loads.requestLoad(loader, signatures.png);
    await deliver(s);
    assert.deepEqual(events.splice(0), [
      "progress",
      "progress",
      ...(i < 3 ? ["ioError"] : ["init", "complete"]),
    ]);
    assert.equal(get(info, "contentType"), i < 3 ? null : "image/png");
  }

  assert.equal(errors.length, 3);
});

test("a URL's bytes of no known type are told as any are, then #2124 with the URL, its bytes empty", {
  skip,
}, async (t) => {
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "https://example.test/main.swf",
    fetch: async () => ({
      bytes: new TextEncoder().encode("plain text"),
      status: 200,
      headers: [],
    }),
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const lengths: string[] = [];
  let text = "";
  const { loader, info, get, events } = loaderOf(s, (type, event) => {
    lengths.push(`${type} ${get(get(info, "bytes"), "length")} ${get(info, "bytesLoaded")}`);
    if (type === "ioError") {
      text = get(event, "text");
    }
  });
  // Flash's bytes are null before any load, an empty ByteArray from the load on.
  assert.equal(get(info, "bytes"), null);
  s.loads.requestLoadUrl(loader, "data.txt");
  assert.equal(get(get(info, "bytes"), "length"), 0);
  await deliver(s);
  assert.deepEqual(events, ["open", "progress", "progress", "httpStatus", "ioError"]);
  assert.deepEqual(lengths, [
    "open 0 0",
    "progress 0 0",
    "progress 0 10",
    "httpStatus 0 10",
    "ioError 0 10",
  ]);
  assert.equal(
    text,
    "Error #2124: Loaded file is an unknown type. URL: https://example.test/data.txt",
  );
});

test("a SWF loaded again by URL into a domain of all its ABCs runs as the domain's", {
  skip,
}, async (t) => {
  // Its script, run again, finds the domain's names, loads a SWF into a
  // child of the domain by default, and leaves a timer that runs after
  // the SWF's own domain was evicted; and Code keeps no copy of its ABC.
  const compile = compiler(out);
  const gear = compile(
    "DupGear",
    `package {
  import flash.display.Sprite;
  public class DupGear extends Sprite {}
}

import flash.display.Loader;
import flash.events.Event;
import flash.net.URLRequest;
import flash.system.ApplicationDomain;
import flash.utils.setTimeout;

(function():void {
  var names:Function = function(d:ApplicationDomain):String {
    return d.getQualifiedDefinitionNames().join(",");
  };
  trace("script: " + names(ApplicationDomain.currentDomain));
  var probe:Loader = new Loader();
  probe.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void {
    trace("probe's parent: " + names(probe.contentLoaderInfo.applicationDomain.parentDomain));
  });
  probe.load(new URLRequest("probe.swf"));
  setTimeout(function():void {
    trace("timer: " + names(ApplicationDomain.currentDomain));
  }, 100);
})();
`,
  );
  const main = compile(
    "DupMain",
    `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  import flash.utils.setTimeout;
  public class DupMain extends Sprite {
    private var shared:ApplicationDomain = new ApplicationDomain(ApplicationDomain.currentDomain);
    private var loads:int = 0;
    private var keep:Array = [];
    public function DupMain() { next(); }
    private function next():void {
      if (loads == 2) {
        setTimeout(function():void { trace("done"); }, 300);
        return;
      }

      loads++;
      var loader:Loader = new Loader();
      keep.push(loader);
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void {
        trace("loaded: " + (loader.content is (shared.getDefinition("DupGear") as Class)));
        next();
      });
      loader.load(new URLRequest("gear.swf"), new LoaderContext(false, shared));
    }
  }
}`,
  );
  const swfs: Record<string, Uint8Array> = {
    "gear.swf": bare(gear, 1, "DupGear"),
    "probe.swf": bare(
      compile(
        "DupProbe",
        "package { import flash.display.Sprite; public class DupProbe extends Sprite {} }",
      ),
      1,
      "DupProbe",
    ),
  };
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: async ({ url }) => {
      const bytes = swfs[url.slice(url.lastIndexOf("/") + 1)];
      if (!bytes) {
        throw new Error("404");
      }

      return { bytes, status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(main, 1, "DupMain"), scripting);
  t.after(() => player.destroy());
  await player.start();
  for (let frame = 0; frame < 2000 && !lines.includes("done"); frame++) {
    await scripting.settled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    player.tick();
  }

  assert.deepEqual([...lines].sort(), [
    "done",
    "loaded: true",
    "loaded: true",
    "probe's parent: DupGear",
    "probe's parent: DupGear",
    "script: DupGear",
    "script: DupGear",
    "timer: DupGear",
    "timer: DupGear",
  ]);
  // The domain's copy of the ABC alone, for a revival: none for the domain the second load linked into.
  const evictable = (
    scripting.code as unknown as { evictable: Map<number, Map<number, Uint8Array>> }
  ).evictable;
  const copies = [...evictable.values()].filter((abcs) =>
    [...abcs.values()].some((bytes) => bytes.length === gear.length),
  );
  assert.equal(copies.length, 1);
});

test("a host that tells a response as it comes has each piece told in the frame after", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const compile = compiler(out);
  const source = readFileSync(
    fileURLToPath(new URL("../../../web/scripts/ProgressTest.as", import.meta.url)),
    "utf8",
  );
  const child = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [w.fileAttributes(true), w.showFrame(), w.end()],
  });
  const tone = readFileSync(
    fileURLToPath(new URL("../../../player/sounds/tone.mp3", import.meta.url)),
  );
  const bodies: Record<string, Uint8Array> = {
    "/swf": child,
    "/bin": new Uint8Array(30).fill(65),
    "/text": new Uint8Array(30).fill(66),
    "/mp3": new Uint8Array(tone),
  };
  // Each response in three pieces, one a frame, its head the frame before the first; `true` the
  // step that ends it, after which the frame may wait for what it brought to be ready.
  const steps: (() => boolean)[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    parameters: { base: "http://example.test" },
    fetch: (request, _signal, progress) => {
      const url = new URL(request.url);
      const body = bodies[url.pathname];
      const head = { status: 200, headers: [] };
      const third = Math.ceil(body.length / 3);
      return new Promise((done) => {
        steps.push(() => {
          progress?.open(head, url.search === "?unsized" ? 0 : body.length);
          return false;
        });
        for (let at = 0; at < body.length; at += third) {
          const piece = body.slice(at, at + third);
          steps.push(() => {
            progress?.data(piece);
            return false;
          });
        }

        steps.push(() => {
          done({ ...head, bytes: body });
          return true;
        });
      });
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compile("ProgressTest", source), 1, "ProgressTest"), scripting);
  t.after(() => player.destroy());
  await player.start();
  const frames: string[][] = [];
  for (let i = 0; i < 60 && !lines.includes("progress: done"); i++) {
    // settled() waits for the fetches under way, which end only in a later step.
    if (steps.shift()?.() ?? true) {
      await scripting.settled();
    } else {
      await new Promise((next) => setTimeout(next, 0));
    }

    player.tick();
    frames.push(lines.splice(0).map((l) => l.replace("progress: ", "")));
  }

  // Each piece's PROGRESS comes the frame after it, growing, the total what the head told; a
  // URLStream's bytes readable as each comes. Without a length, a last PROGRESS once all has
  // come tells all that came of all.
  const told = frames.filter((f) => f.length > 0);
  const third = Math.ceil(child.length / 3);
  assert.deepEqual(told.slice(0, 5), [
    [`loader progress 0 ${child.length}`],
    [`loader progress ${third} ${child.length}`],
    [`loader progress ${2 * third} ${child.length}`],
    [`loader progress ${child.length} ${child.length}`],
    ["loader complete"],
  ]);
  const of = (kind: string) => told.flat().filter((l) => l.startsWith(`${kind} `));
  assert.deepEqual(of("urlloader"), [
    "urlloader progress 10 30",
    "urlloader progress 20 30",
    "urlloader progress 30 30",
    "urlloader complete",
  ]);
  assert.deepEqual(of("urlstream"), [
    "urlstream progress 10 30 10",
    "urlstream progress 20 30 20",
    "urlstream progress 30 30 30",
    "urlstream complete",
  ]);
  // Without a length, the total is unknown until the last, which tells all that came.
  assert.deepEqual(of("unsized"), [
    "unsized progress 10 0 10",
    "unsized progress 20 0 20",
    "unsized progress 30 0 30",
    "unsized progress 30 30 30",
    "unsized complete",
  ]);
  assert.deepEqual(of("gzipped"), [
    "gzipped progress 10 30",
    "gzipped progress 20 30",
    "gzipped progress 30 30",
    "gzipped complete",
  ]);
  const sound = of("sound");
  assert.deepEqual(sound.slice(0, 4), [
    `sound progress 0 ${tone.length}`,
    `sound progress ${Math.ceil(tone.length / 3)} ${tone.length}`,
    `sound progress ${2 * Math.ceil(tone.length / 3)} ${tone.length}`,
    `sound progress ${tone.length} ${tone.length}`,
  ]);
  assert.deepEqual(sound.slice(-1), ["sound complete"]);
  assert.equal(told.flat().at(-1), "done");
});

test("a load closed or replaced as it comes tells no more, one that fails midway ends in IOError, and a body longer than its length is told as of an unknown total", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const source = `package {
import flash.display.*; import flash.events.*; import flash.net.*;
public class ProgressEdges extends Sprite {
  private var jobs:Array = [
    ["loader", "/swf", "close"], ["loader", "/swf", "replace"], ["urlstream", "/bin", "close"],
    ["loader", "/fail", ""], ["urlstream", "/fail", ""], ["urlstream", "/lie", ""]
  ];
  private var kept:Array = [];
  public function ProgressEdges() { next(); }
  private function next():void {
    if (jobs.length == 0) { trace("done"); return; }
    var job:Array = jobs.shift();
    var kind:String = job[0];
    var action:String = job[2];
    var request:URLRequest = new URLRequest("http://example.test" + job[1]);
    var target:IEventDispatcher;
    var loader:Loader = null;
    var stream:URLStream = null;
    if (kind == "loader") { loader = new Loader(); target = loader.contentLoaderInfo; }
    else { stream = new URLStream(); target = stream; }
    kept.push(target);
    var acted:Boolean = false;
    target.addEventListener(ProgressEvent.PROGRESS, function(e:ProgressEvent):void {
      trace(kind + " " + action + " progress " + e.bytesLoaded + " " + e.bytesTotal);
      if (e.bytesLoaded > 0 && !acted && action != "") {
        acted = true;
        if (action == "replace") { loader.load(new URLRequest("http://example.test/bin")); return; }
        if (loader) { loader.close(); } else { stream.close(); }
        trace(kind + " closed");
        next();
      }
    });
    target.addEventListener(Event.COMPLETE, function(e:Event):void { trace(kind + " " + action + " complete"); next(); });
    target.addEventListener(IOErrorEvent.IO_ERROR, function(e:IOErrorEvent):void { trace(kind + " " + action + " ioError"); next(); });
    if (loader) { loader.load(request); } else { stream.load(request); }
  }
}
}`;
  const child = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [w.fileAttributes(true), w.showFrame(), w.end()],
  });
  // Three pieces of a body each, one a frame: /fail fails after two, /lie tells a length of 10.
  const steps: (() => boolean)[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: (request, signal, progress) => {
      const path = new URL(request.url).pathname;
      const body = path === "/swf" ? child : new Uint8Array(30).fill(65);
      const head = { status: 200, headers: [] };
      const third = Math.ceil(body.length / 3);
      return new Promise((done, fail) => {
        const step = (run: () => void, ends = false) =>
          steps.push(() => {
            if (!signal.aborted) {
              run();
            }

            return ends;
          });
        step(() => progress?.open(head, path === "/lie" ? 10 : body.length));
        for (let at = 0; at < body.length; at += third) {
          const piece = body.slice(at, at + third);
          if (path === "/fail" && at >= 2 * third) {
            step(() => fail(new Error("broken off")), true);
            return;
          }

          step(() => progress?.data(piece));
        }

        step(() => done({ ...head, bytes: body }), true);
        signal.addEventListener("abort", () => fail(new Error("aborted")));
      });
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(
    bare(compiler(out)("ProgressEdges", source), 1, "ProgressEdges"),
    scripting,
  );
  t.after(() => player.destroy());
  await player.start();
  // settled() waits for every fetch under way: only once no host step is left to come.
  for (let i = 0; i < 120 && !lines.includes("done"); i++) {
    steps.shift()?.();
    if (steps.length === 0) {
      await scripting.settled();
    } else {
      await new Promise((next) => setTimeout(next, 5));
    }

    player.tick();
  }

  const n = child.length;
  const third = Math.ceil(n / 3);
  assert.deepEqual(lines, [
    // Closed at its first bytes: nothing more of it.
    `loader close progress 0 ${n}`,
    `loader close progress ${third} ${n}`,
    "loader closed",
    // Replaced at its first bytes: the replacement's alone from then on.
    `loader replace progress 0 ${n}`,
    `loader replace progress ${third} ${n}`,
    "loader replace progress 0 30",
    "loader replace progress 10 30",
    "loader replace progress 20 30",
    "loader replace progress 30 30",
    "loader replace ioError",
    "urlstream close progress 10 30",
    "urlstream closed",
    // Broken off after two pieces: what came is told, then the error.
    "loader  progress 0 30",
    "loader  progress 10 30",
    "loader  progress 20 30",
    "loader  ioError",
    "urlstream  progress 10 30",
    "urlstream  progress 20 30",
    "urlstream  ioError",
    // More than the length told: unknown from then, and all of it of all once all has come.
    "urlstream  progress 10 10",
    "urlstream  progress 20 0",
    "urlstream  progress 30 0",
    "urlstream  progress 30 30",
    "urlstream  complete",
    "done",
  ]);
});

test("a URLStream hears each piece of a response that stays open as it comes, readable then", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const source = `package {
import flash.display.*; import flash.events.*; import flash.net.*;
public class OpenStream extends Sprite {
  private var stream:URLStream = new URLStream();
  public function OpenStream() {
    stream.addEventListener(ProgressEvent.PROGRESS, function(e:ProgressEvent):void {
      trace("progress " + e.bytesLoaded + " " + stream.bytesAvailable + " " + stream.readUTFBytes(stream.bytesAvailable));
    });
    stream.load(new URLRequest("http://example.test/push"));
  }
}
}`;
  // A server that pushes a message, then another, and keeps the response open.
  const steps: (() => void)[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: (_request, _signal, progress) =>
      new Promise(() => {
        steps.push(() => progress?.open({ status: 200, headers: [] }, 0));
        steps.push(() => progress?.data(new TextEncoder().encode("one")));
        steps.push(() => progress?.data(new TextEncoder().encode("two")));
      }),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("OpenStream", source), 1, "OpenStream"), scripting);
  t.after(() => player.destroy());
  await player.start();
  const frames: string[][] = [];
  for (let i = 0; i < 4; i++) {
    steps.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    player.tick();
    frames.push(lines.splice(0));
  }

  assert.deepEqual(frames, [[], ["progress 3 3 one"], ["progress 6 3 two"], []]);
});

// Flash Player 32's projector, and adl, give Loader.load and loadBytes the
// next instance name in the call, for the root of the SWF to come, AS3's
// or AVM1's; a load that fails or is replaced leaves its own unused.
test("Loader.load and loadBytes take the name of the root to come in the call", {
  skip,
}, async () => {
  const files = loadsSwfs(compiler(out));
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    url: "http://example.test/test.swf",
    fetch: async ({ url }) => {
      const bytes = files[url.slice(url.lastIndexOf("/") + 1)] ?? null;
      return { bytes, status: bytes ? 200 : 404, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(files["test.swf"], scripting);
  try {
    await player.start();
    for (let i = 0; i < 4; i++) {
      await scripting.settled();
      player.tick();
    }
  } finally {
    player.destroy();
  }

  // The calls in order; what comes, in the order it arrives, which is the network's.
  assert.deepEqual(
    lines.filter((line) => /^(before|after) /.test(line)),
    [
      "before url0 instance2",
      "after url0 instance4",
      "before url1 instance6",
      "after url1 instance8",
      "before url2 instance10",
      "after url2 instance12",
      "before url3 instance13",
      "after url3 instance15",
      "before bytes instance17",
      "after bytes instance19",
    ],
  );
  assert.deepEqual(lines.filter((line) => /^(init|ioError) /.test(line)).sort(), [
    "init bytes instance18",
    "init url0 instance14",
    "init url1 instance7",
    "init url3 instance14",
    "ioError url2",
  ]);
  // An AS3 root has its load's name as its constructor runs.
  assert.deepEqual(
    lines
      .filter((line) => line.startsWith("child "))
      .map((line) => line.split(" ")[1])
      .sort(),
    ["instance18", "instance7"],
  );
});

test("an AVM1 child's capture ends at unload, before its final frame, independently of its siblings", {
  skip,
}, async (t) => {
  const signals: AbortSignal[] = [];
  let closed = 0;
  let reads = 0;
  const { scripting, player, rt, loader } = await avm1Loading({
    capture: {
      get cameras() {
        return reads ? [{ id: "fake", name: "Test" }] : [];
      },
      async prepare() {
        reads++;
        return true;
      },
      openCamera(_, __, events, signal) {
        signals.push(signal);
        events.state("granted");
        return {
          close() {
            closed++;
          },
          setMode() {},
        };
      },
    },
  });
  t.after(() => player.destroy());
  const sibling = rt.construct(rt.classNamed("flash.display::Loader"));
  rt.callProperty(player.root.object, rt.publicName("addChild"), sibling);
  const actions = script(
    `
    var cam = Camera.get();
    screen.attachVideo(cam);
    _root.onEnterFrame = function() { screen.attachVideo(cam); };
  `,
    8,
  )(flashAssembler());
  const inner = avm1Swf([
    w.videoStream(7, 10, 10),
    w.place({ character: 7, depth: 7, name: "screen" }),
    w.doAction([...actions.end().bytes()]),
  ]);
  scripting.loads.requestLoad(loader, inner);
  scripting.loads.requestLoad(sibling, inner);
  await scripting.settled();
  player.tick();
  player.tick();
  assert.equal(reads, 1);
  assert.equal(signals.length, 2);
  rt.callProperty(loader, rt.publicName("unload"));
  assert.equal(closed, 1);
  assert.equal(signals.filter((s) => s.aborted).length, 1);
  player.tick();
  assert.equal(signals.length, 2);
  assert.equal(closed, 1);
  scripting.lifecycle.stopAll(player.root);
  assert.equal(closed, 2);
  assert.equal(scripting.captureLifetime.signal.aborted, false);
});
