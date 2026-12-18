// The browser build, swf2es, as a page gets it from a CDN, in headless
// Chrome: packages/swf2es/dist served from another origin with the headers
// unpkg and jsDelivr send, and pages that load it with one <script
// type="module"> tag, under the Content-Security-Policy its README gives.
// From its file's URL, as unpkg redirects to it, an AS3 SWF traces and an
// AVM1 SWF plays. From the package's own URL, as jsDelivr serves the file,
// on a cross-origin isolated page, two Flash Workers share a Mutex: their
// Web Workers start on the CDN's worker.js through a blob: module of the
// page's. An old page's Flash detection, run as its script loads, finds
// the plug-in that the bundle's classic plugin.js lists, and the <object>
// it writes plays. With configure({ stage3D: true }), a SWF that asks for
// a context gets one from the build's own backend chunk, which a SWF that
// does not ask never fetches. Nothing is reported as an error, and nothing
// asked of the CDN is missing. Run after `pnpm build`, which builds the bundle.
//
//   node tests/web/cdn.ts
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compileScripts } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";
import { abc, tables, u30 } from "../unit/codegen/abc-builder.ts";
import { detection } from "./detection.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = fileURLToPath(new URL("../../packages/swf2es/dist/", import.meta.url));
const out = `${here}out/cdn/`;
const VERSION = "swf2es@0.1.0";

if (!existsSync(`${dist}swf2es.js`)) {
  throw new Error("packages/swf2es is not built: run pnpm build first");
}

/** What the CDN was asked for, and what it did not have. */
const asked: string[] = [];
const missing: string[] = [];
const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json",
};
const cdn = createServer((request, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  asked.push(path);
  // jsDelivr serves the main file at the package's URL; every file under its path in the package.
  const file =
    path === `/${VERSION}`
      ? `${dist}swf2es.js`
      : path.startsWith(`/${VERSION}/dist/`)
        ? normalize(join(dist, path.slice(`/${VERSION}/dist/`.length)))
        : null;
  const headers = {
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
  };
  if (file === null || !file.startsWith(dist) || !existsSync(file)) {
    missing.push(path);
    response.writeHead(404, headers);
    response.end();
    return;
  }

  response.writeHead(200, {
    ...headers,
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
  });
  response.end(readFileSync(file));
});
await new Promise<void>((done) => cdn.listen(0, "127.0.0.1", done));
// Another port, so another origin than the pages'.
const origin = `http://127.0.0.1:${(cdn.address() as { port: number }).port}`;

// Strings 1 trace, 2 "", 3 the line. Namespace 1 public. Multiname 1 trace.
// findpropstrict trace, pushstring 3, callpropvoid trace 1, returnvoid.
const as3Line = "as3 from the cdn";
const hello = abc(
  {
    strings: ["trace", "", as3Line],
    namespaces: [[0x16, ...u30(2)]],
    multinames: [[0x07, ...u30(1), ...u30(1)]],
  },
  tables({
    methods: [{}],
    scripts: [{ init: 0 }],
    bodies: [
      {
        method: 0,
        code: [0xd0, 0x30, 0x5d, 1, 0x2c, 3, 0x4f, 1, 1, 0x47],
        maxStack: 2,
        maxScopeDepth: 2,
      },
    ],
  }),
);
// ActionPush of the line, ActionTrace, ActionStop, ActionEnd.
const avm1Line = "avm1 from the cdn";
const pushed = [0, ...Buffer.from(avm1Line), 0];
const avm1Actions = [0x96, pushed.length & 0xff, pushed.length >> 8, ...pushed, 0x26, 0x07, 0x00];
const workerMutexTrace = readFileSync(`${here}../player/references/worker-mutex/trace.txt`, "utf8")
  .replace(/\n$/, "")
  .split(/\r|\n/);

const site = `${out}site/`;
mkdirSync(site, { recursive: true });
writeFileSync(
  `${site}as3.swf`,
  w.swf({
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [w.fileAttributes(true), w.doAbc(hello, "hello"), w.showFrame(), w.end()],
  }),
);
writeFileSync(
  `${site}avm1.swf`,
  w.swf({
    version: 8,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [w.doAction(avm1Actions), w.showFrame(), w.end()],
  }),
);
const mutex = compileScripts(["WorkerMutex"], out).get("WorkerMutex") as Uint8Array;
// SWF 26, as the player tests' worker-mutex case has it.
const mutexSwf = bare(mutex, 1, "WorkerMutex");
mutexSwf[3] = 26;
writeFileSync(`${site}worker-mutex.swf`, mutexSwf);

/** A page of the given players that loads the bundle from `src` under the README's policy. */
const page = (src: string, players: string[]) => `<!doctype html>
<html>
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="script-src 'self' ${origin} 'unsafe-eval' 'wasm-unsafe-eval'; worker-src ${origin} blob:">
<script type="module" src="${src}"></script>
</head>
<body>
${players.map((swf) => `<swf2es-player src="${swf}" width="100" height="100"></swf2es-player>`).join("\n")}
</body>
</html>`;
writeFileSync(
  `${site}index.html`,
  page(`${origin}/${VERSION}/dist/swf2es.js`, ["as3.swf", "avm1.swf"]),
);
writeFileSync(`${site}gpu.html`, page("gpu.js", ["as3.swf", "avm1.swf"]));
writeFileSync(
  `${site}gpu.js`,
  `import { configure } from "${origin}/${VERSION}/dist/swf2es.js";\nconfigure({ drawer: "gpu" });\n`,
);
writeFileSync(`${site}workers.html`, page(`${origin}/${VERSION}`, ["worker-mutex.swf"]));
// An old page that looks for Flash as soon as its script loads, as swfobject does, and writes the
// <object> for watchFlash only if it finds it: the bundle's classic plugin.js, loaded before, has
// listed it by then, as no module could. Its own scripts are files, under the README's policy.
writeFileSync(
  `${site}detect.html`,
  `<!doctype html>
<html>
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="script-src 'self' ${origin} 'unsafe-eval' 'wasm-unsafe-eval'; worker-src ${origin} blob:">
<script src="${origin}/${VERSION}/dist/plugin.js" crossorigin></script>
<script src="detect.js"></script>
<script type="module" src="replace.js"></script>
</head>
<body>
<div id="movie"></div>
<script src="embed.js"></script>
</body>
</html>`,
);
writeFileSync(`${site}detect.js`, `${detection}\nvar version = flashVersion();\n`);
writeFileSync(
  `${site}embed.js`,
  `console.log("flash " + version.join(","));
document.getElementById("movie").innerHTML = version[0] >= 10
  ? '<object type="application/x-shockwave-flash" data="as3.swf" width="100" height="100"></object>'
  : "<p>Flash Player required</p>";
`,
);
writeFileSync(
  `${site}replace.js`,
  `import { watchFlash } from "${origin}/${VERSION}/dist/swf2es.js";\nwatchFlash();\n`,
);
const captureAbc = compileScripts(
  [
    {
      name: "CaptureCdn",
      source: `package {
  import flash.display.Sprite;
  import flash.media.Microphone;
  import flash.events.SampleDataEvent;
  public class CaptureCdn extends Sprite {
    private var mic:Microphone;
    public function CaptureCdn() {
      mic = Microphone.getMicrophone();
      if (!mic) { trace("capture unavailable"); return; }
      mic.rate = 44;
      mic.setSilenceLevel(0);
      mic.addEventListener(SampleDataEvent.SAMPLE_DATA, samples);
    }
    private function samples(event:SampleDataEvent):void {
      var audible:Boolean = false;
      while (event.data.bytesAvailable) { if (Math.abs(event.data.readFloat()) > 0.001) audible = true; }
      if (audible) { mic.removeEventListener(SampleDataEvent.SAMPLE_DATA, samples); trace("capture from cdn"); }
    }
  }
}`,
    },
  ],
  out,
).get("CaptureCdn");
if (!captureAbc) {
  throw new Error("missing capture ABC");
}
writeFileSync(`${site}capture.swf`, bare(captureAbc, 1, "CaptureCdn"));
writeFileSync(`${site}capture.html`, page(`${origin}/${VERSION}`, ["capture.swf"]));

// A SWF that asks for a context and clears it, and the pages that turn Stage3D on by its simple
// form: one plays only it, the other only a SWF that never asks.
const stage3DLine = "stage3d from the cdn";
const stage3DAbc = compileScripts(
  [
    {
      name: "Stage3DCdn",
      source: `package {
  import flash.display.Sprite;
  import flash.display.Stage3D;
  import flash.events.ErrorEvent;
  import flash.events.Event;
  public class Stage3DCdn extends Sprite {
    public function Stage3DCdn() {
      var slot:Stage3D = stage.stage3Ds[0];
      slot.addEventListener(ErrorEvent.ERROR, function(e:ErrorEvent):void { trace("stage3d error " + e.errorID); });
      slot.addEventListener(Event.CONTEXT3D_CREATE, function(e:Event):void {
        slot.context3D.configureBackBuffer(32, 32, 0, false);
        slot.context3D.clear(0, 1, 0, 1);
        slot.context3D.present();
        trace("${stage3DLine}");
      });
      slot.requestContext3D();
    }
  }
}`,
    },
  ],
  out,
).get("Stage3DCdn");
if (!stage3DAbc) {
  throw new Error("missing Stage3D ABC");
}
writeFileSync(`${site}stage3d.swf`, bare(stage3DAbc, 1, "Stage3DCdn"));
writeFileSync(
  `${site}stage3d.js`,
  `import { configure } from "${origin}/${VERSION}/dist/swf2es.js";\nconfigure({ stage3D: true });\n`,
);
writeFileSync(`${site}stage3d.html`, page("stage3d.js", ["stage3d.swf"]));
writeFileSync(`${site}stage3d-unasked.html`, page("stage3d.js", ["as3.swf"]));
/** The build's chunk of Stage3D's WebGL backend, by the message only its factory throws. */
const backendChunk = (() => {
  const chunks = readdirSync(`${dist}chunks/`).filter((file) => file.endsWith(".js"));
  const found = chunks.filter((file) =>
    readFileSync(`${dist}chunks/${file}`, "utf8").includes("WebGL2 is unavailable"),
  );
  assert.equal(found.length, 1, `the backend's chunk among ${chunks.join(" ")}`);
  return `/${VERSION}/dist/chunks/${found[0]}`;
})();

/**
 * Load the page again, with the console and exceptions listened to from
 * its start, until `done` holds of its traces; its traces and errors.
 */
async function play(
  fresh: () => Promise<void>,
  listen: (method: string, listener: (params: Record<string, unknown>) => void) => void,
  send: <R>(method: string, params?: object) => Promise<R>,
  done: (traces: string[]) => boolean,
): Promise<{ traces: string[]; errors: string[] }> {
  const traces: string[] = [];
  const errors: string[] = [];
  // Only the fresh document's traces: the one before it, which withPage loaded and may still be
  // starting its SWFs on a busy machine, traced into these too until the navigation took it away,
  // its lines twice over with the fresh one's. Errors are kept, so that one the navigation itself
  // raised before the fresh document began is still reported.
  listen("Runtime.executionContextsCleared", () => {
    traces.length = 0;
  });
  listen("Runtime.consoleAPICalled", (params) => {
    const args = params.args as { value?: unknown; description?: string }[];
    const text = args.map((arg) => String(arg.value ?? arg.description ?? "")).join(" ");
    if (params.type === "log") {
      traces.push(text);
    } else if (params.type === "error" || params.type === "warning") {
      errors.push(text);
    }
  });
  listen("Runtime.exceptionThrown", (params) => {
    const details = params.exceptionDetails as {
      exception?: { description?: string };
      text: string;
    };
    errors.push(details.exception?.description ?? details.text);
  });
  // What the browser itself reports: a refusal by the policy, a failed load.
  await send("Log.enable");
  listen("Log.entryAdded", (params) => {
    const entry = params.entry as { level: string; text: string; url?: string };
    if (entry.level === "error" && !entry.url?.endsWith("/favicon.ico")) {
      errors.push(`${entry.text} ${entry.url ?? ""}`);
    }
  });
  await fresh();

  const start = Date.now();
  while (!done(traces) && errors.length === 0 && Date.now() - start < 60_000) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return { traces, errors };
}

const mounts: [string, string][] = [["/cdn-test/", site]];
// Defined once the bundle has loaded.
const ready = "customElements.get('swf2es-player')";
let failures = 0;

async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok ${name}`);
  } catch (error) {
    failures++;
    console.log(`not ok ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}

await check("an AS3 and an AVM1 SWF play from the bundle's file on another origin", () =>
  withPage(
    ready,
    async (evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        [as3Line, avm1Line].every((line) => t.includes(line)),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual([...traces].sort(), [as3Line, avm1Line].sort());
      const controls = await evaluate<number[]>(`(async () => {
        // The helper may come from a second module instance on a page
        // whose first import already registered the element.
        const { scripting } = await import("${origin}/${VERSION}/dist/swf2es.js?second");
        const [element, legacy] = document.querySelectorAll("swf2es-player");
        await Promise.all([element.ready, legacy.ready]);
        const movie = scripting(element);
        const point = movie.create("flash.geom.Point", 8, 9);
        movie.root.x = point.x + point.y;
        const avm1 = scripting(legacy, "avm1");
        avm1.root._x = 23;
        return [movie.root.x, avm1.root._x];
      })()`);
      assert.deepEqual(controls.value, [17, 23], controls.exception ?? "scripting from the CDN");
      // codegen.wasm and the renderer's chunk beside it, by relative URL.
      assert.ok(asked.includes(`/${VERSION}/dist/codegen.wasm`), asked.join(" "));
      assert.ok(
        asked.some((path) => path.startsWith(`/${VERSION}/dist/chunks/`)),
        asked.join(" "),
      );
    },
    false,
    { page: "cdn-test/gpu.html", mounts, isolated: false },
  ),
);

const gpuRequests = new Set(asked);
asked.length = 0;
await check("the default drawer loads the CPU chunk from the CDN", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        [as3Line, avm1Line].every((line) => t.includes(line)),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual([...traces].sort(), [as3Line, avm1Line].sort());
      assert.ok(
        asked.some((path) => path.startsWith(`/${VERSION}/dist/chunks/`) && !gpuRequests.has(path)),
        asked.join(" "),
      );
    },
    false,
    { page: "cdn-test/index.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check("an old page's detection finds Flash from plugin.js and its <object> plays", () =>
  withPage(
    ready,
    async (evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(as3Line));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, ["flash 32,0,0", as3Line]);
      assert.equal(
        (await evaluate<string>("document.getElementById('movie').firstElementChild.localName"))
          .value,
        "swf2es-player",
      );
      assert.ok(asked.includes(`/${VERSION}/dist/plugin.js`), asked.join(" "));
    },
    false,
    { page: "cdn-test/detect.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check("Flash Workers share memory, on an isolated page, from the package's URL", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes("free true"));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, workerMutexTrace);
      // Under the package's URL's dist/, not beside it at the CDN's root.
      for (const file of ["codegen.wasm", "worker.js"]) {
        assert.ok(asked.includes(`/${VERSION}/dist/${file}`), `${file}: ${asked.join(" ")}`);
      }

      assert.ok(
        asked.some((path) => path.startsWith(`/${VERSION}/dist/chunks/`)),
        asked.join(" "),
      );
    },
    false,
    { page: "cdn-test/workers.html", mounts },
  ),
);

await check("microphone worklet loads from the CDN under the documented CSP", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        t.includes("capture from cdn"),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, ["capture from cdn"]);
      assert.ok(asked.includes(`/${VERSION}/dist/capture-worklet.js`), asked.join(" "));
    },
    false,
    {
      page: "cdn-test/capture.html",
      mounts,
      isolated: false,
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  ),
);

asked.length = 0;
await check("stage3D: true leaves the backend's chunk unfetched for a SWF that never asks", () =>
  withPage(
    ready,
    async (evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(as3Line));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, [as3Line]);
      assert.ok(!asked.includes(backendChunk), asked.join(" "));
      // Nothing of Stage3D in the box: the stage's canvas alone, opaque.
      const look = await evaluate<[number, boolean]>(`(() => {
        const root = document.querySelector("swf2es-player").shadowRoot;
        const canvas = root.querySelector(".box > canvas");
        return [root.querySelectorAll("canvas").length, canvas.getContext("webgl2").getContextAttributes().alpha];
      })()`);
      assert.deepEqual(look.value, [1, false]);
    },
    false,
    { page: "cdn-test/stage3d-unasked.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check("stage3D: true gives a SWF that asks a context, from the build's own chunk", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(stage3DLine));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, [stage3DLine]);
      assert.ok(asked.includes(backendChunk), asked.join(" "));
    },
    false,
    { page: "cdn-test/stage3d.html", mounts, isolated: false },
  ),
);

cdn.close();
await check("the CDN had every file asked of it", async () => {
  assert.deepEqual(missing, []);
});

if (failures > 0) {
  console.log(`${failures} checks failed`);
  process.exitCode = 1;
}
