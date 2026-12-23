// The desktop app in Electron, end to end: it opens a SWF named on its
// command line, with the libraries its settings name, and the SWF draws
// and traces to the terminal (--trace). A SWF in local-with-filesystem
// reads the file beside it and reaches no network and no socket; one in
// local-with-networking reads no file but talks to a TCP server, allowed
// in the settings, through the main process; neither reads outside its
// directory, so neither can send away what it read. A SWF opened by its
// http URL, from the command line or the URL dialog, plays in the remote
// sandbox: it reads its own origin and another whose crossdomain.xml
// grants it, not one without, no local file, and connects only the socket
// whose server answers with a socket policy. The page's policy refuses
// nothing it needs, the page is cross-origin isolated, and playing the SWF
// again leaves one canvas. A SWF's workers share a Mutex and memory there.
// The remote SWF and an AIR application play the same through a SOCKS5
// and an HTTP proxy of the test's own (--proxy), which see every
// connection, and a proxy that refuses stops the movie, saying why.
// View › Theme and --theme turn every window light or dark, the SWF's stage
// left as it is.
// Skipped, saying why, where Electron was not downloaded
// (pnpm --filter @swf2es/desktop fetch-electron).
//
//   node tests/desktop/smoke.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { missing } from "../../apps/desktop/src/launch/electron.ts";
import { cases } from "../player/cases.ts";
import { decodePng } from "../player/image.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";
import { type App, display, withApp as runApp } from "./app.ts";
import { type TestProxy, testProxy } from "./proxy-server.ts";
import { webSocketServer } from "./websocket-server.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const desktopPackage = fileURLToPath(new URL("../../apps/desktop/package.json", import.meta.url));
const out = `${here}out/`;

const why = missing();
if (why) {
  console.log(`desktop smoke test: skipped. ${why}`);
  process.exit(0);
}

// The same code in two SWFs, one in each sandbox: it names its URL, reads
// a file beside it and one outside its directory, asks for the network,
// and connects a socket to the port its file name gives.
const source = readFileSync(new URL("./DesktopSmoke.as", import.meta.url), "utf8");

// An AIR application's SWF, run adl's way by its descriptor: it names its
// URL and sandbox, its launch's arguments and directory, what File finds
// in its directory and outside it, reads a file by an app: URL, by a
// FileStream, and one outside by its file: URL, connects a socket to the
// port its argument names, unasked, names its window's title, and, given
// a third argument, opens an air.net.WebSocket to that port: a text
// message and a binary one each way, until the server closes it; and,
// given a fourth, two more to that port over TLS, by address and by name.
const airSource = readFileSync(new URL("./AirSmoke.as", import.meta.url), "utf8");

// A remote SWF: it names its URL and sandbox, reads its own origin, two
// others and two local files, as its query names them, and connects two
// sockets, one to a server with a socket policy and one without.
const remoteSource = readFileSync(new URL("./RemoteSmoke.as", import.meta.url), "utf8");

const libraries = `${out}libraries/`;
libraryAbcs(libraries);
const abcs = compileScripts(
  [
    { name: "DesktopSmoke", source },
    { name: "RemoteSmoke", source: remoteSource },
    { name: "AirSmoke", source: airSource },
    "WorkerMutex",
    {
      name: "ProgressTest",
      source: readFileSync(new URL("../web/scripts/ProgressTest.as", import.meta.url), "utf8"),
    },
  ],
  out,
);
const abc = abcs.get("DesktopSmoke");

/** A server that answers each "ping" with "pong". */
const server: Server = createServer((connection) => {
  connection.on("data", (bytes) => {
    if (bytes.toString() === "ping") {
      connection.write("pong");
    }
  });
  connection.on("error", () => {});
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const port = (server.address() as { port: number }).port;

const site = `${out}site/`;
rmSync(site, { recursive: true, force: true });
mkdirSync(site, { recursive: true });
writeFileSync(`${site}data.txt`, "beside");
writeFileSync(`${out}secret.txt`, "secret");

/** The SWF, its UseNetwork bit `network`, which picks its sandbox. */
function smokeSwf(name: string, network: boolean): string {
  const path = `${site}${name}-${port}.swf`;
  writeFileSync(
    path,
    w.swf({
      width: 100,
      height: 50,
      frameRate: 24,
      frameCount: 1,
      tags: [
        w.fileAttributes(true, network),
        w.backgroundColor(0xffffff),
        w.doAbc(abc as Uint8Array, "DesktopSmoke"),
        w.symbolClass([[0, "DesktopSmoke"]]),
        w.showFrame(),
        w.end(),
      ],
    }),
  );
  return path;
}

const local = smokeSwf("local", false);
// The player tests' worker-mutex case: two workers and the primordial share a Mutex and memory.
const workerMutex = `${site}worker-mutex.swf`;
writeFileSync(
  workerMutex,
  (
    (cases.find((c) => c.name === "worker-mutex") as (typeof cases)[number]).swf as (
      abc: Uint8Array,
    ) => Uint8Array
  )(abcs.get("WorkerMutex") as Uint8Array),
);
const networked = smokeSwf("network", true);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * An HTTP server on 127.0.0.1 answering each path with what `files` has for it, with the
 * headers it names, else a 404.
 */
async function httpSite(
  files: Record<
    string,
    [type: string, body: string | Uint8Array, headers?: Record<string, string>]
  >,
) {
  const http = createHttpServer((request, response) => {
    const file = files[new URL(request.url ?? "/", "http://x").pathname];
    if (file) {
      response.writeHead(200, { "content-type": file[0], ...file[2] }).end(file[1]);
    } else {
      response.writeHead(404, { "content-type": "text/plain" }).end("no such file");
    }
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  return { server: http, origin: `http://127.0.0.1:${(http.address() as { port: number }).port}` };
}

/**
 * A TCP server on 127.0.0.1 that answers "ping" with "pong", and a
 * policy request with `policy` (given its port), or by closing.
 */
async function socketSite(policy: ((port: number) => string) | null) {
  let port = 0;
  const tcp: Server = createServer((connection) => {
    connection.on("error", () => {});
    connection.on("data", (bytes) => {
      if (bytes.toString() === "<policy-file-request/>\0") {
        if (policy) {
          connection.end(`${policy(port)}\0`);
        } else {
          connection.end();
        }
      } else if (bytes.toString() === "ping") {
        connection.write("pong");
      }
    });
  });
  await new Promise<void>((done) => tcp.listen(0, "127.0.0.1", done));
  port = (tcp.address() as { port: number }).port;
  return { server: tcp, port };
}

/**
 * Downloads' progress through the shell, whose main process sends the
 * SWF's requests and relays each piece of a response to the page as it
 * comes: a remote SWF's Loader, URLLoader, URLStream and Sound, from its
 * own origin, which sends each body a piece every 60 ms, hear PROGRESS
 * several times, growing, before COMPLETE (tests/web's check, there through
 * the browser's fetch).
 */
async function progress(): Promise<void> {
  const swfBytes = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [
      w.fileAttributes(true, false),
      w.doAbc(abcs.get("ProgressTest") as Uint8Array, "ProgressTest"),
      w.symbolClass([[0, "ProgressTest"]]),
      w.showFrame(),
      w.end(),
    ],
  });
  const child = w.swf({
    width: 20,
    height: 20,
    frameCount: 1,
    tags: [w.fileAttributes(true), w.showFrame(), w.end()],
  });
  const bodies: Record<string, Uint8Array> = {
    "/swf": child,
    "/bin": new Uint8Array(16 * 1024).fill(65),
    "/text": new Uint8Array(16 * 1024).fill(66),
    "/mp3": new Uint8Array(readFileSync(new URL("../player/sounds/tone.mp3", import.meta.url))),
  };
  const http = createHttpServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    if (url.pathname === "/progress.swf") {
      response.writeHead(200, { "content-type": "application/x-shockwave-flash" }).end(swfBytes);
      return;
    }

    const body = bodies[url.pathname];
    if (!body) {
      response.writeHead(404).end();
      return;
    }

    response.writeHead(
      200,
      url.searchParams.has("unsized") ? {} : { "content-length": body.length },
    );
    const piece = Math.ceil(body.length / 4);
    let at = 0;
    const next = () => {
      response.write(body.subarray(at, at + piece));
      at += piece;
      if (at < body.length) {
        setTimeout(next, 60);
      } else {
        response.end();
      }
    };
    next();
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  try {
    const url = `${origin}/progress.swf?base=${encodeURIComponent(origin)}`;
    await withApp(both, [url], async ({ stdout, until }) => {
      await until("the loads' progress", () => stdout.includes("progress: done"));
      const lines = stdout.filter((l) => l.startsWith("progress: ")).map((l) => l.slice(10));
      for (const [kind, size, total] of [
        ["loader", child.length, child.length],
        ["urlloader", 16384, 16384],
        ["urlstream", 16384, 16384],
        ["unsized", 16384, 0],
        ["sound", bodies["/mp3"].length, bodies["/mp3"].length],
      ] as const) {
        const own = lines.filter((l) => l.startsWith(`${kind} `));
        assert.equal(own.at(-1), `${kind} complete`, kind);
        const told = own
          .filter((l) => l.startsWith(`${kind} progress `))
          .map((l) => l.split(" ").slice(2).map(Number))
          .filter(([loaded]) => loaded > 0);
        assert.ok(told.length >= 3, `${kind}: ${told.length} progress events with bytes`);
        assert.ok(
          // The last may repeat the bytes, telling all of all once all has come.
          told.every(
            ([loaded], i) =>
              i === 0 ||
              loaded > told[i - 1][0] ||
              (i === told.length - 1 && loaded === told[i - 1][0]),
          ),
          `${kind}: bytesLoaded grows`,
        );
        assert.equal(told.at(-1)?.[0], size, kind);
        assert.ok(
          told.every(([, t], i) => t === (i === told.length - 1 ? size : total)),
          `${kind}: bytesTotal ${total}, the last all that came`,
        );
      }
    });
  } finally {
    http.close();
  }
}

/**
 * The remote sandbox: a SWF opened by its http URL, from the command line
 * and then from the URL dialog; or, `through` a proxy (with `credentials`
 * where it asks for them), from the command line alone, the same.
 */
async function remote(through: TestProxy | null = null, credentials = ""): Promise<void> {
  const xml = (rules: string) => `<cross-domain-policy>${rules}</cross-domain-policy>`;
  const swfBytes = w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true, false),
      w.backgroundColor(0xffffff),
      w.doAbc(abcs.get("RemoteSmoke") as Uint8Array, "RemoteSmoke"),
      w.symbolClass([[0, "RemoteSmoke"]]),
      w.showFrame(),
      w.end(),
    ],
  });
  const home = await httpSite({
    "/remote.swf": ["application/x-shockwave-flash", swfBytes],
    // Kept by the HTTP cache, and read from it as the SWF plays again.
    "/data.txt": ["text/plain", "same", { "cache-control": "max-age=600" }],
  });
  const allowed = await httpSite({
    "/crossdomain.xml": [
      "text/x-cross-domain-policy",
      xml('<allow-access-from domain="127.0.0.1"/>'),
    ],
    "/data.txt": ["text/plain", "allowed"],
  });
  const denied = await httpSite({ "/data.txt": ["text/plain", "denied"] });
  const good = await socketSite((port) =>
    xml(`<allow-access-from domain="127.0.0.1" to-ports="${port}"/>`),
  );
  const bad = await socketSite(null);
  // The local SWF's own URL: its directory's token, a hash of its real path.
  const token = createHash("sha256").update(realpathSync(site)).digest("hex").slice(0, 16);
  const query = new URLSearchParams({
    allowed: `${allowed.origin}/data.txt`,
    denied: `${denied.origin}/data.txt`,
    file: `file:///${token}/data.txt`,
    good: String(good.port),
    bad: String(bad.port),
  });
  const url = new URL(`${home.origin}/remote.swf?${query}`).href;
  const again = `${url}&again=1`;
  // Both sockets allowed, the command line's SWF by --allow-socket and the dialog's by the
  // user's word in the settings: the socket policy decides.
  const endpoints = [`127.0.0.1:${good.port}`, `127.0.0.1:${bad.port}`];
  const settings = { ...both, sockets: { [again]: endpoints } };

  try {
    const args = [
      ...(through ? [`--proxy=${through.url(credentials)}`] : []),
      "--log-sockets",
      `--allow-socket=${endpoints.join(",")}`,
      // The inspector, to answer the socket prompt and use the menus as the main process has them.
      ...(through ? [] : ["--inspect=0"]),
      url,
    ];
    await withApp(
      settings,
      args,
      async ({ stdout, stderr, until, evaluate, page, userData, main }) => {
        const traced = (line: string) => stdout.filter((l) => l === line).length;
        const settled = (n: number) => () =>
          ["same", "gone", "allowed", "denied", "file", "local", "socket-ok", "socket-no"].every(
            (what) => stdout.filter((l) => l.startsWith(`remote: ${what} `)).length >= n,
          );
        await until("the remote SWF", settled(1));
        assert.equal(traced(`remote: url ${url}`), 1);
        assert.equal(traced("remote: sandbox remote"), 1);
        assert.equal(traced("remote: same same"), 1);
        assert.equal(traced("remote: gone refused"), 1);
        assert.equal(traced("remote: allowed allowed"), 1);
        assert.equal(traced("remote: denied refused"), 1);
        assert.equal(traced("remote: file refused"), 1);
        assert.equal(traced("remote: local refused"), 1);
        assert.equal(traced("remote: socket-ok pong"), 1);
        assert.equal(traced("remote: socket-no refused"), 1);
        assert.match(
          stderr(),
          new RegExp(
            `not loading ${denied.origin.replaceAll(".", "\\.")}/data\\.txt: ` +
              "no policy file on .* grants 127\\.0\\.0\\.1",
          ),
        );
        assert.match(
          stderr(),
          new RegExp(`no socket to 127\\.0\\.0\\.1:${bad.port}: no socket policy`),
        );
        assert.ok(
          stderr().includes(
            `swf2es: --allow-socket: the SWF the command line opens connects to ${endpoints.join(", ")} without asking`,
          ),
          stderr(),
        );
        // --log-network: the SWF's own load, a request it made, and its sockets, as the
        // page's DevTools show none of them.
        const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        assert.match(stderr(), new RegExp(`swf2es: net GET ${escaped} 200 [\\d.]+ k?B \\d+ ms`));
        assert.match(stderr(), /swf2es: net GET \S+\/data\.txt 200 \d+ B \d+ ms/);
        assert.match(
          stderr(),
          new RegExp(`swf2es: socket #\\d+ connecting to 127\\.0\\.0\\.1:${good.port}`),
        );
        assert.match(stderr(), /swf2es: socket #\d+ open/);
        // --log-sockets: what the socket sent and what came back.
        assert.match(stderr(), /swf2es: socket #\d+ > 4 B {2}ping/);
        assert.match(stderr(), /swf2es: socket #\d+ < 4 B {2}pong/);
        if (through) {
          // Every connection went through the proxy: the SWF, its loads, the policy files they
          // needed, the socket policies and the sockets, each by the address it was judged by.
          const port = (origin: string) => origin.slice(origin.lastIndexOf(":") + 1);
          for (const target of [
            port(home.origin),
            port(allowed.origin),
            port(denied.origin),
            "843",
            String(good.port),
            String(bad.port),
          ]) {
            assert.ok(
              through.targets.includes(`127.0.0.1:${target}`),
              `${target} ${through.targets}`,
            );
          }

          // Said at its start, without its credentials; --log-network says what went through it.
          assert.match(
            stderr(),
            new RegExp(
              `swf2es: --proxy: .* go through ${through.kind}://127\\.0\\.0\\.1:${through.port}\n`,
            ),
          );
          assert.match(stderr(), new RegExp(`swf2es: net GET ${escaped} 200 .* ms via proxy`));
          assert.match(stderr(), /swf2es: socket #\d+ connecting to \S+ via proxy/);
          assert.ok(!credentials || !stderr().includes(credentials.split(":")[1]), stderr());
          return;
        }

        // air.net.WebSocket is an AIR application's: the shell opens none for a SWF, whatever
        // its page asks.
        await evaluate(
          `(window.swf2esDesktop.webSockets.connect("ws://127.0.0.1:${good.port}/", []), 0)`,
        );
        await until("the WebSocket refused", () =>
          stderr().includes(
            `swf2es: no WebSocket to ws://127.0.0.1:${good.port}/: only an AIR application has one`,
          ),
        );
        // Nor may the page read the local SWF's files while a remote one plays.
        assert.equal(
          await evaluate<number>(`fetch("swf2es://file/${token}/data.txt").then((r) => r.status)`),
          404,
        );

        // From here on the socket prompt is answered Deny, each kept to be looked at.
        const electron = `process.getBuiltinModule("module").createRequire(${JSON.stringify(desktopPackage)})("electron")`;
        await main(`(() => {
        globalThis.prompts = [];
        ${electron}.dialog.showMessageBox = async (_window, options) => {
          globalThis.prompts.push(options.message);
          return { response: 2 };
        };
        return true;
      })()`);
        const prompts = async () => (await main<string[]>("globalThis.prompts")).sort();
        const click = (matches: string) =>
          main(`(() => {
          const find = (items) => {
            for (const item of items) {
              const found = ${matches} ? item : item.submenu && find(item.submenu.items);
              if (found) {
                return found;
              }
            }

            return null;
          };
          find(${electron}.Menu.getApplicationMenu().items).click();
          return true;
        })()`);

        // Reloaded, the command line's SWF keeps its grant: asked nothing.
        await click('item.id === "reload-movie"');
        await until("the SWF reloaded", settled(2));
        assert.equal(traced(`remote: url ${url}`), 2);
        assert.equal(traced("remote: socket-ok pong"), 2);
        assert.equal(traced("remote: socket-no refused"), 2);
        assert.deepEqual(await prompts(), []);

        // The URL dialog, asked for by the page, answered by the user: the SWF plays again.
        await evaluate("window.swf2esDesktop.openUrlDialog()");
        const dialog = await page("swf2es://app/open-url.html");
        const run = async (expression: string) => {
          for (let tries = 0; ; tries++) {
            const { result } = await dialog.send<{ result: { value: unknown } }>(
              "Runtime.evaluate",
              {
                expression,
                awaitPromise: true,
                returnByValue: true,
              },
            );
            if (result.value === true || tries > 100) {
              return result.value;
            }

            await sleep(100);
          }
        };
        // Its field starts with the URL playing, for the user to change.
        assert.equal(
          await run(`document.getElementById("url")?.value === ${JSON.stringify(url)}`),
          true,
        );
        await run(`(() => {
        document.getElementById("url").value = ${JSON.stringify(again)};
        // After this answer: the window closes as it submits, and its DevTools with it.
        setTimeout(() => document.getElementById("form").requestSubmit(), 100);
        return true;
      })()`);
        await until("the SWF from the dialog", settled(3));
        assert.equal(traced(`remote: url ${again}`), 1);
        assert.equal(traced("remote: allowed allowed"), 3);
        assert.equal(traced("remote: denied refused"), 3);
        assert.equal(traced("remote: socket-ok pong"), 3);
        assert.equal(traced("remote: socket-no refused"), 3);
        assert.deepEqual(await prompts(), []);
        // The second time from the HTTP cache, which node:sqlite keeps in the user data the
        // test gives, with no warning on stderr.
        assert.match(stderr(), /swf2es: net GET \S+\/data\.txt 200 4 B \d+ ms from cache/);
        assert.ok(existsSync(join(userData, "HTTP Cache", "index.sqlite")));
        assert.ok(!/ExperimentalWarning|no HTTP cache/.test(stderr()), stderr());

        // The command line's SWF opened again from the recent list has no grant of its own: the
        // user is asked for each server, and denies it.
        await click(`item.label === ${JSON.stringify(url)}`);
        await until("the SWF from the recent list", settled(4));
        assert.equal(traced(`remote: url ${url}`), 3);
        assert.equal(traced("remote: socket-ok refused"), 1);
        assert.deepEqual(
          await prompts(),
          endpoints.map((endpoint) => `remote.swf asks to connect to ${endpoint}.`).sort(),
        );

        // Both URLs are in the recent list; --allow-socket's grant is not kept.
        const saved = JSON.parse(readFileSync(join(userData, "settings.json"), "utf8"));
        assert.deepEqual(saved.recent.slice(0, 2), [url, again]);
        assert.deepEqual(saved.sockets, { [again]: endpoints });
      },
    );
  } finally {
    for (const server of [home.server, allowed.server, denied.server, good.server, bad.server]) {
      server.close();
    }
  }
}

const screen = await display();
const withApp = (settings: object, args: string[], run: Parameters<typeof runApp>[3]) =>
  runApp(screen.env, settings, args, run);

/** Whether the app's window is in full screen, as the main process has it (--inspect=0). */
const windowFull = (main: App["main"]) =>
  main<boolean>(`(() => {
    const electron = process.getBuiltinModule("module").createRequire(${JSON.stringify(desktopPackage)})("electron");
    return electron.BrowserWindow.getAllWindows()[0].isFullScreen();
  })()`);

/**
 * F11 pressed and let go in the page, as the system sends a key: a raw
 * key down, which the View menu's accelerator takes where the page leaves
 * it, as it does not the key down DevTools sends for typing.
 */
async function pressF11(devtools: App["devtools"]): Promise<void> {
  for (const type of ["rawKeyDown", "keyUp"]) {
    await devtools.send("Input.dispatchKeyEvent", {
      type,
      key: "F11",
      code: "F11",
      windowsVirtualKeyCode: 122,
      nativeVirtualKeyCode: 122,
    });
  }
}

/** How long a second toggle would have had to show: the menu's comes with the key, in the same turn. */
const SETTLE_MS = 750;

/**
 * The AIR application's full screen: the window's own, as the main
 * process has it, and its source rect of 50 by 50 alone drawn, fitted and
 * centred; then Esc, which leaves, as the stage hears. The headless
 * window has no window manager to resize it, so its size stays. Then F11,
 * which the application acts on itself: one press enters and a second
 * leaves, the View menu's F11 taking neither.
 */
async function fullScreen({ until, evaluate, main, devtools, stdout }: App): Promise<void> {
  let shown: { full: boolean; window: number[]; canvas: number[] } | null = null;
  const look = async () => {
    const full = await windowFull(main);
    const page = await evaluate<{ window: number[]; canvas: number[] }>(`(() => {
      const r = document.getElementById("player").shadowRoot.querySelector("canvas").getBoundingClientRect();
      return { window: [innerWidth, innerHeight], canvas: [r.x, r.y, r.width, r.height].map(Math.round) };
    })()`);
    shown = { full, ...page };
  };
  const sized = (full: boolean) => () => {
    void look().catch(() => {});
    if (!shown) {
      return false;
    }

    // In full screen the source rect, a square; out of it the canvas is the window.
    const [width, height] = shown.window;
    const side = Math.min(width, height);
    const canvas = full
      ? [Math.round((width - side) / 2), Math.round((height - side) / 2), side, side]
      : [0, 0, width, height];
    return shown.full === full && shown.canvas.join() === canvas.join();
  };
  await until("the window in full screen, the source rect drawn", sized(true));

  for (const type of ["keyDown", "keyUp"]) {
    await devtools.send("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  }

  await until("Esc out of full screen", () =>
    stdout.includes("air: fullScreen false false normal"),
  );
  shown = null;
  await until("the window as it was", sized(false));

  const events = () => stdout.filter((l) => l.startsWith("air: fullScreen "));
  const before = events().length;
  await pressF11(devtools);
  await until("the application's F11 into full screen", () => events().length > before);
  shown = null;
  await until("the window in full screen by the application's key", sized(true));
  await sleep(SETTLE_MS);
  // Once: the menu's F11 did not take the window out again.
  assert.deepEqual(events().slice(before), ["air: fullScreen true false fullScreenInteractive"]);
  assert.equal(await windowFull(main), true);

  await pressF11(devtools);
  await until("the application's F11 out of full screen", () => events().length > before + 1);
  shown = null;
  await until("the window as it was, by the application's key", sized(false));
  await sleep(SETTLE_MS);
  assert.deepEqual(events().slice(before), [
    "air: fullScreen true false fullScreenInteractive",
    "air: fullScreen false false normal",
  ]);
  assert.equal(await windowFull(main), false);
}

/**
 * An AIR application, its descriptor and content SWF in a directory of
 * their own, run adl's way with the socket server's port after "--": it
 * reads what Flash's local sandboxes refuse, and connects unasked, its
 * socket and its WebSocket, which the main process opens for the page,
 * whose own would be refused by its policy.
 */
async function air(): Promise<void> {
  const app = `${out}air-app/`;
  rmSync(app, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });
  writeFileSync(`${app}data.txt`, "beside");
  mkdirSync(`${app}maps/meadow`, { recursive: true });
  writeFileSync(`${app}maps/meadow/level.txt`, "level");
  writeFileSync(`${out}air-outside.txt`, "outside");
  writeFileSync(
    `${app}AirSmoke-app.xml`,
    `<?xml version="1.0" encoding="utf-8" ?>
<application xmlns="http://ns.adobe.com/air/application/51.3">
  <id>org.swf2es.smoke</id>
  <filename>AirSmoke</filename>
  <versionNumber>1.0</versionNumber>
  <initialWindow><content>AirSmoke.swf</content><title>Air Smoke</title><width>320</width><height>200</height></initialWindow>
</application>`,
  );
  writeFileSync(
    `${app}AirSmoke.swf`,
    w.swf({
      width: 100,
      height: 50,
      frameRate: 24,
      frameCount: 1,
      tags: [
        w.fileAttributes(true),
        w.doAbc(abcs.get("AirSmoke") as Uint8Array, "AirSmoke"),
        w.symbolClass([[0, "AirSmoke"]]),
        w.showFrame(),
        w.end(),
      ],
    }),
  );

  // A WebSocket server that answers "ping" with "pong", and a binary message
  // with its bytes turned around, and then closes with a code of its own.
  const heard: string[] = [];
  const handlers: Parameters<typeof webSocketServer>[0] = {
    protocol: (offered) => {
      heard.push(`offered ${offered.join(",")}`);
      return "smoke";
    },
    open: (peer) => heard.push(`path ${peer.request.url}`),
    message: (peer, data) => {
      if (typeof data === "string") {
        heard.push(`text ${data}`);
        peer.send(data === "ping" ? "pong" : "?");
      } else {
        heard.push(`binary ${[...data].join(",")}`);
        peer.send(Uint8Array.from(data).reverse());
        peer.close(4001);
      }
    },
    close: (_peer, code) => heard.push(`close ${code}`),
  };
  const webSockets = await webSocketServer(handlers);
  // The same over TLS, with a certificate it signed itself, where openssl makes one:
  // --ignore-certificate-errors names its address, and not its name.
  const made = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      `${out}air-key.pem`,
      "-out",
      `${out}air-cert.pem`,
    ],
    { encoding: "utf8" },
  );
  const secure =
    made.status === 0
      ? await webSocketServer(
          { ...handlers, protocol: () => "smoke", open: undefined, close: undefined },
          { key: readFileSync(`${out}air-key.pem`), cert: readFileSync(`${out}air-cert.pem`) },
        )
      : null;
  if (!secure) {
    console.warn("desktop smoke test: no openssl to make a certificate: wss: is not tested");
  }

  // No socket allowed in the settings: an application asks no one. What it loads over HTTP
  // tells its response as AIR does, which its files do not.
  const served = await httpSite({ "/data.txt": ["text/plain", "served"] });
  await withApp(
    { ...both, sockets: {}, fitMovie: true },
    [
      "--log-sockets",
      "--ignore-certificate-errors=127.0.0.1",
      // The inspector, for the window as the main process has it.
      "--inspect=0",
      `${app}AirSmoke-app.xml`,
      "--",
      String(port),
      "two words",
      `${served.origin}/data.txt`,
      String(webSockets.port),
      ...(secure ? [String(secure.port)] : []),
    ],
    async (running) => {
      const { stdout, stderr, until } = running;
      const settled = () =>
        [
          "app",
          "file",
          "cased-app",
          "cased-file",
          "socket",
          "http served",
          "gone ",
          "websocket close",
          ...(secure ? ["wss-address close", "wss-name"] : []),
        ].every((what) => stdout.some((l) => l.startsWith(`air: ${what}`)));
      await until("the AIR application", settled);
      assert.equal(
        await running.evaluate('document.getElementById("player").clientWidth === innerWidth'),
        true,
        "an AIR descriptor keeps its own window",
      );
      for (const line of [
        "air: websocket open smoke",
        "air: websocket text pong",
        "air: websocket binary 3 255,2,1",
        "air: websocket close 4001",
      ]) {
        assert.ok(stdout.includes(line), `${line}\n${stdout.join("\n")}`);
      }

      assert.ok(!stdout.includes("air: websocket refused"), stdout.join("\n"));
      assert.deepEqual(
        heard.filter((line) => !line.startsWith("text") && !line.startsWith("binary")),
        ["offered other,smoke", "path /smoke?q=1", "close 4001"],
      );
      assert.equal(heard.filter((line) => line === "text ping").length, secure ? 2 : 1);
      assert.equal(heard.filter((line) => line === "binary 1,2,255").length, secure ? 2 : 1);
      // Over TLS: the address the switch names goes unverified, the name it does not is refused.
      if (secure) {
        for (const line of [
          "air: wss-address open smoke",
          "air: wss-address text pong",
          "air: wss-address binary 3 255,2,1",
          "air: wss-address close 4001",
          "air: wss-name refused",
        ]) {
          assert.ok(stdout.includes(line), `${line}\n${stdout.join("\n")}`);
        }

        assert.ok(!stdout.some((l) => l.startsWith("air: wss-name open")), stdout.join("\n"));
      }

      // --log-network: the connection, as a socket's; --log-sockets: its messages, a text
      // one as its text.
      const logged = stderr();
      assert.ok(
        logged.includes(
          `swf2es: websocket #1 connecting to ws://127.0.0.1:${webSockets.port}/smoke?q=1`,
        ),
        logged,
      );
      for (const line of [
        "swf2es: websocket #1 open smoke",
        "swf2es: websocket #1 > text 4 B  ping",
        "swf2es: websocket #1 < text 4 B  pong",
        "swf2es: websocket #1 > binary 3 B  01 02 ff",
        "swf2es: websocket #1 < binary 3 B  ff 02 01",
        "swf2es: websocket #1 close 4001",
      ]) {
        assert.ok(logged.includes(line), `${line}\n${logged}`);
      }

      for (const line of [
        "air: url app:/AirSmoke.swf",
        "air: sandbox application",
        "air: title Air Smoke",
        "air: screen true true true 1",
        `air: invoke ${[port, "two words", `${served.origin}/data.txt`, webSockets.port, ...(secure ? [secure.port] : [])].join("|")} true`,
        "air: files true true 0",
        "air: stream beside",
        "air: temp temporary true true 0 true true",
        "air: app beside",
        "air: file outside",
        "air: cased true level",
        "air: cased-app level",
        "air: cased-file level",
        "air: http status 200 false data.txt text/plain",
        "air: http served",
        // Not "refused": an error's response completes for an application, as in adl.
        "air: gone status 404 false data.txt.gone text/plain",
        "air: gone no such file",
        "air: socket pong",
        // In full screen as its setter returns, the event before it, as in adl.
        "air: fullScreen true false fullScreenInteractive",
        "air: displayState fullScreenInteractive 100x50",
      ]) {
        assert.ok(stdout.includes(line), `${line}\n${stdout.join("\n")}`);
      }

      // Written into the directory there in another case, under the name it gave.
      assert.equal(readFileSync(`${app}maps/meadow/Saved.txt`, "utf8"), "saved");
      assert.ok(!existsSync(`${app}MAPS`));

      // The temporary file and directory are on disk, side by side, the file with what it wrote.
      const temps = stdout.find((l) => l.startsWith("air: temp paths "));
      assert.ok(temps, stdout.join("\n"));
      const [tempFile, tempDirectory] = temps.slice("air: temp paths ".length).split("|");
      try {
        assert.equal(readFileSync(tempFile, "utf8"), "temporary");
        assert.ok(statSync(tempDirectory).isDirectory(), tempDirectory);
        assert.equal(dirname(tempFile), dirname(tempDirectory));
        assert.match(basename(tempFile), /^fla[0-9a-f]{1,4}\.tmp$/);
      } finally {
        rmSync(tempFile, { force: true });
        rmSync(tempDirectory, { recursive: true, force: true });
      }

      assert.ok(
        !stdout.some((l) => /^air: (app|file) status/.test(l)),
        `a file's response status\n${stdout.join("\n")}`,
      );
      assert.ok(
        stdout.indexOf("air: http status 200 false data.txt text/plain") <
          stdout.indexOf("air: http served"),
        stdout.join("\n"),
      );

      await fullScreen(running);
    },
  );
  served.server.close();
  await webSockets.close();
  await secure?.close();

  // Its descriptor dropped on the window runs it too, with no arguments, from its own
  // directory. One that has run before, as the recent list has it, is not asked about again:
  // a prompt cannot be answered here.
  const descriptor = `${app}AirSmoke-app.xml`;
  await withApp(
    { ...both, recent: [descriptor], sockets: {} },
    [],
    async ({ stdout, until, evaluate, devtools }) => {
      // Nothing plays yet to say the page listens for a drop.
      let ready = false;
      const poll = setInterval(() => {
        void evaluate<boolean>(`document.readyState === "complete"`).then(
          (complete) => {
            ready = complete;
          },
          () => {},
        );
      }, 100);
      try {
        await until("the app's page", () => ready);
      } finally {
        clearInterval(poll);
      }

      for (const type of ["dragEnter", "dragOver", "drop"]) {
        await devtools.send("Input.dispatchDragEvent", {
          type,
          x: 100,
          y: 100,
          data: { items: [], files: [descriptor], dragOperationsMask: 1 },
        });
      }

      await until("the dropped AIR application", () =>
        ["app", "file"].every((what) => stdout.some((l) => l.startsWith(`air: ${what} `))),
      );
      for (const line of [
        "air: url app:/AirSmoke.swf",
        "air: sandbox application",
        "air: title Air Smoke",
        "air: screen true true true 1",
        "air: invoke  true",
        "air: stream beside",
        "air: app beside",
        "air: file outside",
      ]) {
        assert.ok(stdout.includes(line), `${line}\n${stdout.join("\n")}`);
      }
    },
  );
}

/**
 * The AIR application `through` a proxy: its socket, its HTTP load and its
 * WebSockets, ws: and wss:, the switch's host unverified and another name
 * refused, as without one. Run after air(), whose directory it plays.
 */
async function airThroughProxy(through: TestProxy, credentials = ""): Promise<void> {
  const echo: Parameters<typeof webSocketServer>[0] = {
    protocol: () => "smoke",
    message: (peer, data) => {
      peer.send(
        typeof data === "string"
          ? data === "ping"
            ? "pong"
            : "?"
          : Uint8Array.from(data).reverse(),
      );
      if (typeof data !== "string") {
        peer.close(4001);
      }
    },
  };
  const webSockets = await webSocketServer(echo);
  const secure = existsSync(`${out}air-cert.pem`)
    ? await webSocketServer(echo, {
        key: readFileSync(`${out}air-key.pem`),
        cert: readFileSync(`${out}air-cert.pem`),
      })
    : null;
  const served = await httpSite({ "/data.txt": ["text/plain", "served"] });
  try {
    await withApp(
      { ...both, sockets: {} },
      [
        `--proxy=${through.url(credentials)}`,
        "--log-network",
        "--ignore-certificate-errors=127.0.0.1",
        `${out}air-app/AirSmoke-app.xml`,
        "--",
        String(port),
        "x",
        `${served.origin}/data.txt`,
        String(webSockets.port),
        ...(secure ? [String(secure.port)] : []),
      ],
      async ({ stdout, stderr, until }) => {
        const lines = [
          "air: socket pong",
          "air: http served",
          "air: gone no such file",
          "air: websocket text pong",
          "air: websocket binary 3 255,2,1",
          "air: websocket close 4001",
          ...(secure ? ["air: wss-address binary 3 255,2,1", "air: wss-name refused"] : []),
        ];
        await until("the AIR application through the proxy", () =>
          lines.every((line) => stdout.includes(line)),
        );
        // A WebSocket's host and the socket's go to the proxy by name where they were named so;
        // no rule judged an address for them.
        const servedPort = served.origin.slice(served.origin.lastIndexOf(":") + 1);
        for (const target of [
          `127.0.0.1:${port}`,
          `127.0.0.1:${servedPort}`,
          `127.0.0.1:${webSockets.port}`,
          ...(secure ? [`127.0.0.1:${secure.port}`, `localhost:${secure.port}`] : []),
        ]) {
          assert.ok(through.targets.includes(target), `${target} ${through.targets}`);
        }

        assert.match(
          stderr(),
          new RegExp(
            `swf2es: websocket #1 connecting to ws://127\\.0\\.0\\.1:${webSockets.port}/smoke\\?q=1 via proxy`,
          ),
        );
        // --log-network: an error's body was read for the application, and its size is said.
        assert.match(stderr(), /swf2es: net GET \S+\/data\.txt\.gone 404 12 B \d+ ms/);
      },
    );
  } finally {
    served.server.close();
    await webSockets.close();
    await secure?.close();
  }
}

/**
 * A proxy that refuses: the wrong password, and a proxy that is not there.
 * The SWF does not play, as from a server that is not there, and stderr
 * says why, never the password.
 */
async function proxyRefused(through: TestProxy): Promise<void> {
  const site = await httpSite({ "/movie.swf": ["application/x-shockwave-flash", "FWS"] });
  const url = `${site.origin}/movie.swf`;
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
  const free = (closed.address() as { port: number }).port;
  await new Promise((done) => closed.close(done));
  try {
    for (const [proxy, why] of [
      [through.url("me:wrong-word"), /refused the username and password/],
      [`socks5://me:wrong-word@127.0.0.1:${free}`, /is not reached/],
    ] as const) {
      await withApp(both, [`--proxy=${proxy}`, url], async ({ stderr, until, evaluate }) => {
        const shown = new RegExp(
          `swf2es: not loading ${url.replaceAll(".", "\\.")}: the proxy \\S+ `,
        );
        await until("the proxy's refusal", () => shown.test(stderr()));
        assert.match(stderr(), why);
        assert.ok(!stderr().includes("wrong-word"), stderr());
        let failure = "";
        for (let tries = 0; !failure.includes("did not play") && tries < 100; tries++) {
          failure = await evaluate<string>(`document.getElementById("failure").textContent`);
          await sleep(50);
        }

        assert.match(failure, /did not play/);
      });
    }
  } finally {
    site.server.close();
  }

  // A --proxy that does not parse stops the app, rather than playing without it.
  await assert.rejects(
    withApp(both, ["--proxy", "socks5://127.0.0.1:1", url], async () => {}),
    /--proxy takes its URL after an equals sign/,
  );
}

/** The settings file of the app's user data, as written now. */
const savedSettings = (userData: string) =>
  JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")) as { theme?: string };

/** What the main process has of the theme: its source, View › Theme's checked item, the window's colour. */
const mainTheme = (main: App["main"]) =>
  main<{ source: string; checked: string[]; background: string }>(`(() => {
    const electron = process.getBuiltinModule("module").createRequire(${JSON.stringify(desktopPackage)})("electron");
    const menu = electron.Menu.getApplicationMenu();
    return {
      source: electron.nativeTheme.themeSource,
      checked: ["system", "light", "dark"].filter((t) => menu.getMenuItemById("theme-" + t).checked),
      background: electron.BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase(),
    };
  })()`);

/**
 * The page's scheme as the theme makes it: prefers-color-scheme, the Canvas colour as a window
 * background would write it, and the colour of the element's meter, CanvasText by default.
 */
const pageTheme = (evaluate: App["evaluate"]) =>
  evaluate<{ dark: boolean; canvas: string; meter: string }>(`(() => {
    const probe = document.createElement("div");
    probe.style.background = "Canvas";
    document.body.append(probe);
    const rgb = getComputedStyle(probe).backgroundColor.match(/\\d+/g).slice(0, 3);
    probe.remove();
    const meter = document.getElementById("player").shadowRoot?.querySelector(".meter");
    return {
      dark: matchMedia("(prefers-color-scheme: dark)").matches,
      canvas: "#" + rgb.map((n) => Number(n).toString(16).padStart(2, "0")).join(""),
      meter: meter ? getComputedStyle(meter).color : "",
    };
  })()`);

/** The pixels at the stage's centre and in its letterbox above it, the SWF's red and its white. */
async function stagePixels(devtools: App["devtools"]): Promise<number[][]> {
  const { data } = await devtools.send<{ data: string }>("Page.captureScreenshot", {
    format: "png",
  });
  const image = decodePng(new Uint8Array(Buffer.from(data, "base64")));
  const at = (x: number, y: number) => {
    const i = (y * image.width + x) * 4;
    return [...image.data.subarray(i, i + 3)];
  };
  return [at(image.width >> 1, image.height >> 1), at(image.width >> 1, 2)];
}

/**
 * View › Theme: the settings' dark makes every window's prefers-color-scheme dark, the element's
 * meter and the window's colour before its page draws with it, and leaves the SWF's stage and its
 * background colour as they are; the menu's Light turns them light at once and is kept. --theme
 * holds for its run alone, said on stderr, and the settings keep theirs.
 */
async function theme(): Promise<void> {
  await withApp(
    { recent: [], theme: "dark" },
    ["--inspect=0", local],
    async ({ stdout, stderr, until, evaluate, main, devtools, userData }) => {
      await until("the local SWF in the dark theme", () => stdout.includes("smoke: started"));
      assert.doesNotMatch(stderr(), /--theme/);
      assert.deepEqual(await mainTheme(main), {
        source: "dark",
        checked: ["dark"],
        background: "#121212",
      });
      await evaluate(`document.getElementById("player").performanceMeter = true`);
      let page = await pageTheme(evaluate);
      for (let i = 0; i < 100 && page.meter === ""; i++) {
        await sleep(50);
        page = await pageTheme(evaluate);
      }

      assert.deepEqual(page, { dark: true, canvas: "#121212", meter: "rgb(255, 255, 255)" });
      const stage = await stagePixels(devtools);
      assert.deepEqual(stage, [
        [255, 0, 0],
        [255, 255, 255],
      ]);

      await main(
        `process.getBuiltinModule("module").createRequire(${JSON.stringify(desktopPackage)})("electron").Menu.getApplicationMenu().getMenuItemById("theme-light").click()`,
      );
      await until("the page in the light theme", () => {
        void pageTheme(evaluate).then((now) => {
          page = now;
        });

        return !page.dark;
      });
      assert.deepEqual(await pageTheme(evaluate), {
        dark: false,
        canvas: "#ffffff",
        meter: "rgb(0, 0, 0)",
      });
      assert.deepEqual(await mainTheme(main), {
        source: "light",
        checked: ["light"],
        background: "#ffffff",
      });
      assert.equal(savedSettings(userData).theme, "light");
      assert.deepEqual(await stagePixels(devtools), stage);
      await evaluate(`(() => {
        document.getElementById("player").performanceMeter = false;
        localStorage.removeItem("swf2es.performanceMeter");
      })()`);
    },
  );

  await withApp(
    { recent: [], theme: "dark" },
    ["--inspect=0", "--theme=light"],
    async ({ stderr, evaluate, main, userData }) => {
      assert.equal((await pageTheme(evaluate)).dark, false);
      assert.deepEqual(await mainTheme(main), {
        source: "light",
        checked: ["light"],
        background: "#ffffff",
      });
      assert.match(
        stderr(),
        /swf2es: --theme: light theme for this run; the saved theme \(dark\) is kept for the next run/,
      );
      assert.equal(savedSettings(userData).theme, "dark");
    },
  );
}

// The playerglobal the tests play on: the app's own, or
// Flash Player's under SWF2ES_PLAYERGLOBAL=adobe.
const both = {
  ...(process.env.SWF2ES_PLAYERGLOBAL === "adobe"
    ? { playerglobal: `${libraries}playerglobal-adobe.abc` }
    : {}),
  recent: [],
  // Always allowed, as if the user had said so: a prompt cannot be answered here.
  sockets: { [realpathSync(networked)]: [`127.0.0.1:${port}`] },
};

try {
  // Opened through a link, in a directory of its own which the file it
  // links to is not under, the SWF plays from that file, and its sandbox
  // is that file's directory.
  const link = `${out}links/local.swf`;
  // Afresh: last run's link dangles, its SWF named for another port.
  rmSync(`${out}links`, { recursive: true, force: true });
  mkdirSync(`${out}links`);
  symlinkSync(local, link);

  await withApp(both, [link], async ({ stdout, stderr, until, evaluate, devtools, again }) => {
    const traced = (line: string) => stdout.filter((l) => l === line).length;
    const settled = (n: number) => () =>
      ["beside", "absolute", "outside", "above", "system", "socket"].every(
        (what) => stdout.filter((l) => l.startsWith(`smoke: ${what} `)).length >= n,
      );
    await until("the local SWF", settled(1));
    assert.equal(traced("smoke: started"), 1);
    assert.equal(traced("smoke: beside beside"), 1);
    assert.equal(traced("smoke: absolute beside"), 1);
    assert.equal(traced("smoke: outside refused"), 1);
    assert.equal(traced("smoke: above refused"), 1);
    assert.equal(traced("smoke: system refused"), 1);
    assert.equal(traced("smoke: loaderURL true"), 1);
    assert.equal(traced("smoke: sandbox localWithFile"), 1);
    assert.equal(traced("smoke: domain localhost"), 1);
    assert.equal(traced("smoke: socket refused"), 1);
    assert.match(
      stderr(),
      /not loading https:\/\/example\.invalid\/network: the SWF has no network/,
    );
    assert.match(
      stderr(),
      new RegExp(`no socket to 127\\.0\\.0\\.1:${port}: the SWF has no network`),
    );

    // Its URL is a file's, as Flash's, but names a token for its directory, not where it is.
    const url = stdout.find((l) => l.startsWith("smoke: url "))?.slice("smoke: url ".length) ?? "";
    assert.match(url, new RegExp(`^file:///[0-9a-f]{16}/local-${port}\\.swf$`));

    /** Where the shell serves it to the page, which its scripts no longer see. */
    const served = url.replace("file:///", "swf2es://file/");

    // Its shared objects stay where they were under the URL the shell serves it at.
    assert.equal(traced("smoke: plays 1"), 1);
    const saves = await evaluate<string[]>(
      `Object.keys(localStorage).filter((key) => key.startsWith("swf2es:so:"))`,
    );
    assert.deepEqual(saves, [`swf2es:so:${url.replace("file:///", "file/")}/smoke#amf3`]);

    // The stage, red all over, fills the window as showAll places it.
    const { data } = await devtools.send<{ data: string }>("Page.captureScreenshot", {
      format: "png",
    });
    const image = decodePng(new Uint8Array(Buffer.from(data, "base64")));
    const centre = ((image.height >> 1) * image.width + (image.width >> 1)) * 4;
    assert.deepEqual([...image.data.subarray(centre, centre + 3)], [255, 0, 0]);

    // The element's own context menu offers its performance meter here too, just above About.
    // Its right-click is no gesture: the networked SWF below still opens no page without one.
    const [middleX, middleY] = await evaluate<number[]>("[innerWidth / 2, innerHeight / 2]");
    for (const type of ["mousePressed", "mouseReleased"]) {
      await devtools.send("Input.dispatchMouseEvent", {
        type,
        x: middleX,
        y: middleY,
        button: "right",
        clickCount: 1,
      });
    }
    const menuButtons =
      'Array.from(document.getElementById("player").shadowRoot.querySelector("[data-swf2es-context-menu]")?.shadowRoot.querySelectorAll("button") ?? [])';
    let offered: string[] = [];
    for (let i = 0; i < 100 && offered.length === 0; i++) {
      offered = await evaluate<string[]>(`${menuButtons}.slice(-2).map((b) => b.textContent)`);
      await new Promise((done) => setTimeout(done, 50));
    }
    assert.deepEqual(offered.slice(0, 1), ["Show stats"]);
    assert.match(offered[1] ?? "", /^About swf2es/);
    assert.equal(
      await evaluate<boolean>(`(() => {
        ${menuButtons}.at(-2).click();
        const player = document.getElementById("player");
        const shown = player.performanceMeter && !player.shadowRoot.querySelector(".meter").hidden;
        player.performanceMeter = false;
        localStorage.removeItem("swf2es.performanceMeter");
        return shown;
      })()`),
      true,
    );

    // Cross-origin isolated, as a shareable ByteArray's shared memory needs.
    assert.equal(await evaluate<boolean>("crossOriginIsolated"), true);
    assert.equal(
      await evaluate<boolean>(
        'document.getElementById("player").player.scripting.drawer.drawerReady',
      ),
      true,
      "desktop playback did not install the automatic bitmap drawer",
    );
    // Native bitmap kernels are on by default: playback loaded them. The page loads
    // more modules than resource timing keeps, so the frame's resources tell.
    const { frameTree } = await devtools.send<{ frameTree: { resources: { url: string }[] } }>(
      "Page.getResourceTree",
    );
    assert.ok(
      frameTree.resources.some((r) => r.url.endsWith("/modules/native/render/index.js")),
      "playback did not load the native bitmap kernels",
    );

    // Played again, the last player let go of: one canvas, and the SWF starts anew.
    const reloaded = await evaluate<{ canvases: number; nativeInstances: number }>(`(async () => {
      const player = document.getElementById("player");
      const Instance = WebAssembly.Instance;
      let nativeInstances = 0;
      WebAssembly.Instance = new Proxy(Instance, {
        construct(target, args) {
          const instance = Reflect.construct(target, args);
          if (typeof instance.exports.vertexCount === "function") {
            nativeInstances++;
          }
          return instance;
        }
      });
      try {
        await player.load(${JSON.stringify(url)});
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        return { canvases: player.shadowRoot.querySelectorAll("canvas").length, nativeInstances };
      } finally {
        WebAssembly.Instance = Instance;
      }
    })()`);
    assert.equal(reloaded.canvases, 1);
    assert.ok(reloaded.nativeInstances > 0, "playback did not use the native tessellator");
    await until("the SWF played again", settled(2));

    // Dropped on the window, the SWF goes to the shell, which opens it: it plays a third time.
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await devtools.send("Input.dispatchDragEvent", {
        type,
        x: 100,
        y: 100,
        data: { items: [], files: [local], dragOperationsMask: 1 },
      });
    }

    await until("the dropped SWF", settled(3));
    assert.equal(traced("smoke: started"), 3);

    // Nine pages asked for, by three starts of a SWF with no network: none opened.
    const noNetwork = /not opening https:\/\/example\.invalid\/smoke\d: the SWF has no network/g;
    await until("the pages refused", () => (stderr().match(noNetwork)?.length ?? 0) >= 9);
    assert.equal(stderr().match(noNetwork)?.length, 9);

    // Malformed %-escapes are a bad request, not a crash.
    assert.equal(
      await evaluate<number>(`fetch("swf2es://file/%E0%A4%A").then((r) => r.status)`),
      400,
    );

    // Nor may the page read past the SWF's directory.
    const outside = new URL("../../smoke.ts", served).href;
    assert.equal(
      await evaluate<number>(`fetch(${JSON.stringify(outside)}).then((r) => r.status)`),
      404,
    );
    // A name in another case finds the file, as on Windows and macOS; above, it still does not.
    const cased = new URL("DATA.txt", served).href;
    assert.equal(
      await evaluate<string>(`fetch(${JSON.stringify(cased)}).then((r) => r.text())`),
      "beside",
    );
    const casedOutside = new URL("..%2FSECRET.TXT", served).href;
    assert.equal(
      await evaluate<number>(`fetch(${JSON.stringify(casedOutside)}).then((r) => r.status)`),
      404,
    );

    // Started again with the networked SWF after a switch's value and a .swf
    // that is not there, the second start hands it to the first and quits.
    // The local SWF's grant goes with it: the networked one reads no file,
    // beside it or not, and talks to its server.
    assert.equal(await again(["--lang", "value", `${site}missing.swf`, networked]), 0);
    await until("the networked SWF's socket", () => traced("smoke: socket pong") === 1);
    await until("the networked SWF's reads", settled(4));
    assert.equal(traced("smoke: beside refused"), 1);
    // The networked SWF may open pages, but not without a click or a key.
    const noGesture = /not opening https:\/\/example\.invalid\/smoke\d: no click or key/g;
    // Its stderr may come after its stdout: wait for the three.
    await until("the networked SWF's pages", () => (stderr().match(noGesture)?.length ?? 0) >= 3);
    assert.equal(stderr().match(noGesture)?.length, 3);
    assert.equal(traced("smoke: outside refused"), 4);
    // Its network load went to the main process, which found no such host, where the local
    // SWF's three were stopped for want of the network.
    assert.equal(
      stderr().match(/not loading https:\/\/example\.invalid\/network: the SWF has no network/g)
        ?.length,
      3,
    );
    await until("the networked SWF's load", () =>
      /not loading https:\/\/example\.invalid\/network: example\.invalid has no address/.test(
        stderr(),
      ),
    );
    assert.equal(
      await evaluate<number>(`fetch(${JSON.stringify(served)}).then((r) => r.status)`),
      404,
    );

    // A SWF whose header names 4 GB and whose LZMA stream would decode zeros
    // all the way: the main process reads its start alone, and the page
    // refuses it at once, saying so.
    const bomb = `${site}bomb.swf`;
    const bytes = new Uint8Array(30);
    bytes.set([
      0x5a, 0x57, 0x53, 10, 0xff, 0xff, 0xff, 0xff, 13, 0, 0, 0, 0x5d, 0xff, 0xff, 0xff, 0xff,
    ]);
    writeFileSync(bomb, bytes);
    const started = performance.now();
    assert.equal(await again([bomb]), 0);
    let failure = "";
    for (let tries = 0; !failure.includes("bomb.swf") && tries < 100; tries++) {
      failure = await evaluate<string>(`document.getElementById("failure").textContent`);
      await sleep(50);
    }

    assert.match(failure, /bomb\.swf did not play/);
    assert.ok(performance.now() - started < 5000, `${performance.now() - started} ms`);

    // After a click, the SWF with no network still opens no page: its sandbox
    // refuses what the gesture would allow.
    for (const type of ["mousePressed", "mouseReleased"]) {
      await devtools.send("Input.dispatchMouseEvent", {
        type,
        x: 10,
        y: 10,
        button: "left",
        clickCount: 1,
      });
    }

    assert.equal(await again([local]), 0);
    await until("the local SWF after a click", () => traced("smoke: started") === 5);
    await until("its pages refused", () => (stderr().match(noNetwork)?.length ?? 0) === 12);
    assert.equal(stderr().match(noGesture)?.length, 3);
  });

  // With no library chosen, the builtin.abc and playerglobal swf2es ships
  // play an ActionScript 3 SWF.
  await withApp(
    { recent: [] },
    ["--inspect=0", local],
    async ({ stdout, until, main, devtools }) => {
      await until("the local SWF on the app's own libraries", () =>
        stdout.includes("smoke: started"),
      );

      // F11 is the View menu's for a SWF that does nothing with it: in, then out.
      for (const full of [true, false]) {
        let now = !full;
        await pressF11(devtools);
        await until(`the menu's F11 ${full ? "into" : "out of"} full screen`, () => {
          void windowFull(main).then((is) => {
            now = is;
          });

          return now === full;
        });
        await sleep(SETTLE_MS);
        assert.equal(await windowFull(main), full);
      }
    },
  );

  await theme();

  // A SWF's workers run on Web Workers whose script the app's protocol serves, sharing a Mutex
  // and memory on its isolated page.
  await withApp(both, [workerMutex], async ({ stdout, until }) => {
    await until("the workers' SWF", () => stdout.includes("free true"));
    const expected = readFileSync(`${here}../player/references/worker-mutex/trace.txt`, "utf8")
      .trim()
      .split("\n");
    assert.deepEqual(
      stdout.filter((l) => expected.includes(l)),
      expected,
    );
  });

  await remote();
  await progress();
  await air();

  // Through proxies of the test's own: a SOCKS5 one with a password, and an HTTP one.
  const socks = await testProxy("socks5", {
    credentials: { username: "me", password: "pass-word" },
  });
  const http = await testProxy("http");
  try {
    await remote(socks, "me:pass-word");
    await remote(http);
    await airThroughProxy(socks, "me:pass-word");
    await airThroughProxy(http);
    await proxyRefused(socks);
  } finally {
    await socks.close();
    await http.close();
  }

  console.log("desktop smoke test: ok");
} finally {
  server.close();
  screen.stop();
}
