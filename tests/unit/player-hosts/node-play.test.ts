// A SWF played headless in node by playInNode: its traces, flashvars,
// ExternalInterface's absence and the process's memory; a socket to an
// echo server, allowed by a socket policy, refused without one, and let
// through by ignorePolicyFiles; a cross-domain load refused without a
// crossdomain.xml and allowed by one; frames stepped by hand, an AVM1
// SWF's loads among them; fscommand("quit"), System.exit, stop() and the
// frames option ending it, stop() with the policy files it waited on.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { playInNode } from "@swf2es/player-hosts/node-play";
import { cpuDrawer } from "../../../packages/player/dist/cpu/index.js";
import type { DeviceFontProvider } from "../../../packages/player/dist/index.js";
import { flashAssembler, script } from "../../avm1-script.ts";
import { decodePng } from "../../player/image.ts";
import { compiler } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";

const out = fileURLToPath(new URL("../out/node-play/", import.meta.url));
mkdirSync(out, { recursive: true });
const compile = compiler(out);

/** An ActionScript 3 SWF whose document class is `name`, with UseNetwork set. */
function swfOf(name: string, source: string, frames = 1): Uint8Array {
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: frames,
    tags: [
      w.fileAttributes(true, true),
      w.doAbc(compile(name, source), name),
      w.symbolClass([[0, name]]),
      ...Array.from({ length: frames }, () => w.showFrame()),
      w.end(),
    ],
  });
}

/** A host with rectangular glyphs and one shared buffer, including for whole runs. */
function deviceFonts(advance: number, alpha: number) {
  const buffer = new Uint8ClampedArray(32768);
  const drawn: string[] = [];
  const measured: string[] = [];
  const provider: DeviceFontProvider = {
    measureText(font, text) {
      measured.push(text);
      // BitmapData.draw asks for ink at the sample grid's resolution.
      const scale = Number(/([\d.]+)px/.exec(font)?.[1]) / 12;
      return {
        width: advance * text.length * scale,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: advance * text.length * scale,
        actualBoundingBoxAscent: 7 * scale,
        actualBoundingBoxDescent: 2 * scale,
        fontBoundingBoxAscent: 8 * scale,
        fontBoundingBoxDescent: 2 * scale,
      };
    },
    rasterize(_font, text, { width, height }) {
      drawn.push(text);
      const pixels = buffer.subarray(8, 8 + width * height * 4);
      pixels.fill(255);
      for (let i = 3; i < pixels.length; i += 4) {
        pixels[i] = alpha;
      }

      return pixels;
    },
  };
  return { provider, drawn, measured, buffer };
}

test("each player's device fonts measure fields and TextLines and draw their bitmaps and stage", async () => {
  const movie = swfOf(
    "DeviceFonts",
    `package {
    import flash.display.*;
    import flash.text.*;
    import flash.text.engine.*;
    public class DeviceFonts extends Sprite {
      public function DeviceFonts() {
        var field:TextField = new TextField();
        field.text = "XX";
        field.textColor = 0xff0000;
        addChild(field);
        var line:TextLine = new TextBlock(new TextElement("XX", new ElementFormat())).createTextLine();
        line.y = 30;
        addChild(line);
        trace(field.textWidth, line.textWidth);
        var b:BitmapData = new BitmapData(60, 40, true, 0);
        b.draw(this);
        trace(b.getPixel32(4, 6) >>> 24, b.getPixel32(3, 26) >>> 24);
      }
    }
  }`,
  );
  const drawer = cpuDrawer();
  const runs = [deviceFonts(5, 255), deviceFonts(8, 128), deviceFonts(5, 64)].map((fonts) => {
    const lines: string[] = [];
    const play = playInNode(movie, {
      manual: true,
      drawer,
      deviceFonts: fonts.provider,
      trace: (line) => lines.push(line),
    });
    return { play, lines, fonts };
  });
  try {
    await Promise.all(runs.map((r) => r.play.ready));
    assert.deepEqual(
      runs.map((r) => r.lines),
      [
        ["10 10", "255 255"],
        ["16 16", "128 128"],
        ["10 10", "64 64"],
      ],
    );

    for (const i of [1, 0, 2, 0]) {
      const { play, fonts } = runs[i];
      assert.ok(play.player);
      const frame = drawer.render(play.player, { transparent: true });
      assert.ok(frame && !frame.missingDeviceText);
      const alpha = [255, 128, 64][i];
      assert.equal(frame.pixels[6 * frame.width + 4] >>> 24, alpha);
      assert.equal(frame.pixels[26 * frame.width + 3] >>> 24, alpha);
      const counts = [fonts.measured.length, fonts.drawn.length];
      assert.ok(counts.every((n) => n > 0));
      fonts.buffer.fill(0);
      assert.deepEqual(drawer.render(play.player, { transparent: true })?.pixels, frame.pixels);
      assert.deepEqual([fonts.measured.length, fonts.drawn.length], counts);
    }

    assert.equal(drawer.unsupported + drawer.refused, 0);
  } finally {
    for (const { play } of runs) {
      play.stop();
    }

    drawer.destroy();
  }
});

test("AVM1 getTextExtent and whole runs use the host, whose pixels may be scratch", async () => {
  const movie = w.swf({
    version: 8,
    width: 80,
    height: 40,
    frameCount: 1,
    tags: [
      w.doAction([
        ...script(
          `this.createTextField("t", 5, 0, 0, 80, 40);
        t.text = "a\\u0301";
        trace(t.textWidth);
        trace(new TextFormat().getTextExtent("XX").width);`,
          8,
        )(flashAssembler())
          .end()
          .bytes(),
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const drawer = cpuDrawer();
  const fonts = deviceFonts(7, 192);
  const lines: string[] = [];
  const play = playInNode(movie, {
    manual: true,
    drawer,
    deviceFonts: fonts.provider,
    trace: (line) => lines.push(line),
  });
  try {
    await play.ready;
    assert.ok(play.player);
    assert.deepEqual(lines, ["14", "14"]);
    const frame = drawer.render(play.player, { transparent: true });
    assert.ok(frame && !frame.missingDeviceText);
    assert.deepEqual(fonts.drawn, ["a\u0301"]);
    assert.equal(frame.pixels[6 * frame.width + 4] >>> 24, 192);
    fonts.buffer.fill(0);
    assert.deepEqual(drawer.render(play.player, { transparent: true })?.pixels, frame.pixels);
    assert.equal(fonts.drawn.length, 1);
  } finally {
    play.stop();
    drawer.destroy();
  }
});

test("long runs leave room for their gutters and undrawable runs are reported", async () => {
  const text = "a\u0301".repeat(900);
  const movie = w.swf({
    version: 8,
    width: 80,
    height: 40,
    frameCount: 1,
    tags: [
      w.doAction([
        ...script(
          `this.createTextField("t", 5, 0, 0, 10000, 40); t.text = "${text}";`,
          8,
        )(flashAssembler())
          .end()
          .bytes(),
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const { measureText } = deviceFonts(5, 255).provider;
  const widths: number[] = [];
  const good: DeviceFontProvider = {
    measureText,
    rasterize(_font, run, { width, height }) {
      assert.equal(run, text);
      widths.push(width);
      return new Uint8Array(width * height * 4).fill(255);
    },
  };
  const fixed: DeviceFontProvider = {
    ...good,
    measureText: (_font, run) => measureText("12px serif", run, 0),
  };
  const drawer = cpuDrawer();
  for (const host of [
    good,
    fixed,
    { ...good, measureText: () => null },
    { measureText, rasterize: () => null },
    { measureText, rasterize: () => new Uint8Array(4) },
  ]) {
    const play = playInNode(movie, { manual: true, drawer, deviceFonts: host });
    try {
      await play.ready;
      assert.ok(play.player);
      const frame = drawer.render(play.player, { transparent: true });
      assert.ok(frame);
      assert.equal(frame.missingDeviceText, host !== good);
      assert.equal(
        frame.pixels.some((p) => p !== 0),
        host === good,
      );
    } finally {
      play.stop();
    }
  }

  assert.equal(widths.length, 1);
  assert.ok(widths[0] > 4000 && widths[0] <= 4096);
  drawer.destroy();
});

const socketSwf = swfOf(
  "NodePlaySocket",
  `package {
  import flash.display.Sprite;
  import flash.events.*;
  import flash.external.ExternalInterface;
  import flash.net.Socket;
  import flash.system.System;
  import flash.system.fscommand;
  public class NodePlaySocket extends Sprite {
    private var _socket:Socket = new Socket();
    public function NodePlaySocket() {
      var params:Object = loaderInfo.parameters;
      trace("hello " + params.name);
      trace("external " + ExternalInterface.available);
      trace("memory " + (System.totalMemory > 0) + " " + (System.totalMemoryNumber > 0) + " " + (System.privateMemory > 0));
      _socket.addEventListener(Event.CONNECT, connected);
      _socket.addEventListener(ProgressEvent.SOCKET_DATA, received);
      _socket.addEventListener(IOErrorEvent.IO_ERROR, failed);
      _socket.addEventListener(SecurityErrorEvent.SECURITY_ERROR, failed);
      _socket.connect("127.0.0.1", int(params.port));
    }

    private function connected(e:Event):void {
      _socket.writeUTFBytes("ping");
      _socket.flush();
    }

    private function received(e:ProgressEvent):void {
      trace("received " + _socket.readUTFBytes(_socket.bytesAvailable));
      fscommand("quit");
    }

    private function failed(e:Event):void {
      trace("failed " + e.type);
      fscommand("quit");
    }
  }
}`,
);

const loadSwf = swfOf(
  "NodePlayLoad",
  `package {
  import flash.display.Sprite;
  import flash.events.*;
  import flash.net.URLLoader;
  import flash.net.URLRequest;
  import flash.system.fscommand;
  public class NodePlayLoad extends Sprite {
    private var _loader:URLLoader = new URLLoader();
    public function NodePlayLoad() {
      _loader.addEventListener(Event.COMPLETE, loaded);
      _loader.addEventListener(IOErrorEvent.IO_ERROR, failed);
      _loader.addEventListener(SecurityErrorEvent.SECURITY_ERROR, failed);
      _loader.load(new URLRequest(loaderInfo.parameters.data));
    }

    private function loaded(e:Event):void {
      trace("loaded " + _loader.data);
      fscommand("quit");
    }

    private function failed(e:Event):void {
      trace("failed " + e.type);
      fscommand("quit");
    }
  }
}`,
);

const frameSwf = swfOf(
  "NodePlayFrames",
  `package {
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.system.System;
  public class NodePlayFrames extends Sprite {
    private var _frames:int = 0;
    public function NodePlayFrames() {
      addEventListener(Event.ENTER_FRAME, entered);
    }

    private function entered(e:Event):void {
      _frames++;
      trace("frame " + _frames);
      if (_frames == 3 && loaderInfo.parameters.exit == "true") {
        System.exit(7);
      }
    }
  }
}`,
);

/** An AVM1 SWF that loads the variables its flashvar `data` names, and traces them as they come. */
const avm1Swf = w.swf({
  version: 8,
  width: 100,
  height: 50,
  frameRate: 24,
  frameCount: 1,
  tags: [
    w.doAction([
      ...script(
        `var lv = new LoadVars();
lv.onLoad = function(ok) { trace("loaded " + ok + " " + lv.answer); };
lv.load(data);
trace("asked");
stop();`,
        8,
      )(flashAssembler())
        .end()
        .bytes(),
    ]),
    w.showFrame(),
    w.end(),
  ],
});

const servers: (Server | HttpServer)[] = [];
after(() => {
  for (const server of servers) {
    server.close();
  }
});

async function listen<T extends Server | HttpServer>(server: T): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

/** A server that answers "ping" with "pong" and anything else, a policy request among them, with nothing. */
function echoServer(): Promise<number> {
  return listen(
    createServer((peer) => {
      peer.on("data", (bytes) => {
        if (bytes.toString() === "ping") {
          peer.write("pong");
        }
      });
      peer.on("error", () => {});
    }),
  );
}

/** A socket policy server granting `domain` the ports `ports`. */
function policyServer(domain: string, ports: string): Promise<number> {
  return listen(
    createServer((peer) => {
      peer.on("data", (bytes) => {
        if (bytes.toString().startsWith("<policy-file-request/>")) {
          peer.end(
            `<cross-domain-policy><allow-access-from domain="${domain}" to-ports="${ports}"/></cross-domain-policy>\0`,
          );
        }
      });
      peer.on("error", () => {});
    }),
  );
}

/**
 * A port that answers nothing: each connection dropped as it comes. Held
 * for the test's lifetime, so that no test running beside it can take the
 * port, as one could a port merely closed.
 */
function refusingPort(): Promise<number> {
  return listen(createServer((peer) => peer.destroy()));
}

/** Play `swf` from a local file, its traces gathered, until it ends. */
async function play(
  swf: Uint8Array,
  options: Parameters<typeof playInNode>[1] = {},
): Promise<{ lines: string[]; refused: string[]; code: number; frames: number }> {
  const lines: string[] = [];
  const refused: string[] = [];
  const player = playInNode(swf, {
    url: pathToFileURL(`${out}movie.swf`).href,
    trace: null,
    onRefused: (message) => refused.push(message),
    ...options,
  });
  player.on("trace", (line) => lines.push(line));
  const code = await player.exited;
  return { lines, refused, code, frames: player.frames };
}

test("a SWF traces, reads its flashvars, and connects as its server's socket policy allows", async () => {
  const port = await echoServer();
  const policy = await policyServer("*", String(port));
  const { lines, refused, code } = await play(socketSwf, {
    parameters: `name=node&port=${port}`,
    socketPolicyPort: policy,
  });

  assert.deepEqual(lines, [
    "hello node",
    "external false",
    "memory true true true",
    "received pong",
  ]);
  assert.deepEqual(refused, []);
  assert.equal(code, 0);
});

test("a socket no policy grants is refused, unless policy files are ignored", async () => {
  const port = await echoServer();
  const none = await refusingPort();
  const refusedRun = await play(socketSwf, {
    parameters: { name: "node", port: String(port) },
    socketPolicyPort: none,
    masterSocketTimeout: 500,
    policyTimeout: 500,
  });
  assert.equal(refusedRun.lines.at(-1), "failed ioError");
  assert.equal(refusedRun.refused.length, 1);
  assert.match(refusedRun.refused[0], /no socket policy on 127\.0\.0\.1 grants a local SWF/);

  // A policy for another domain grants a local SWF nothing either.
  const other = await policyServer("example.com", String(port));
  const otherRun = await play(socketSwf, {
    parameters: { name: "node", port: String(port) },
    socketPolicyPort: other,
    policyTimeout: 500,
  });
  assert.equal(otherRun.lines.at(-1), "failed ioError");

  // This machine is reached unasked only by name, or from local-trusted.
  for (const unasked of [
    { ignorePolicyFiles: ["127.0.0.1"] },
    { sandboxType: "localTrusted" as const },
  ]) {
    const ignored = await play(socketSwf, {
      parameters: { name: "node", port: String(port) },
      socketPolicyPort: none,
      ...unasked,
    });
    assert.equal(ignored.lines.at(-1), "received pong");
    assert.deepEqual(ignored.refused, []);
  }

  const everyPublic = await play(socketSwf, {
    parameters: { name: "node", port: String(port) },
    socketPolicyPort: none,
    masterSocketTimeout: 500,
    policyTimeout: 500,
    ignorePolicyFiles: true,
  });
  assert.equal(everyPublic.lines.at(-1), "failed ioError");

  const elsewhere = await play(socketSwf, {
    parameters: { name: "node", port: String(port) },
    socketPolicyPort: none,
    masterSocketTimeout: 500,
    policyTimeout: 500,
    ignorePolicyFiles: ["example.com"],
  });
  assert.equal(elsewhere.lines.at(-1), "failed ioError");
});

test("a remote SWF reads another origin's data only as its crossdomain.xml grants", async () => {
  let policy: string | null = null;
  const dataPort = await listen(
    createHttpServer((request, response) => {
      if (request.url === "/crossdomain.xml" && policy !== null) {
        response.writeHead(200, { "Content-Type": "text/x-cross-domain-policy" });
        response.end(policy);
      } else if (request.url === "/data.txt") {
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end("payload");
      } else {
        response.writeHead(404);
        response.end();
      }
    }),
  );
  const swfPort = await listen(
    createHttpServer((request, response) => {
      if (request.url === "/movie.swf") {
        response.writeHead(200, { "Content-Type": "application/x-shockwave-flash" });
        response.end(loadSwf);
      } else if (request.url === "/same.txt") {
        response.end("own");
      } else {
        response.writeHead(404);
        response.end();
      }
    }),
  );
  const run = async (data: string) => {
    const lines: string[] = [];
    const refused: string[] = [];
    const player = playInNode(`http://127.0.0.1:${swfPort}/movie.swf`, {
      parameters: { data },
      trace: (line) => lines.push(line),
      onRefused: (message) => refused.push(message),
    });
    assert.equal(await player.exited, 0);
    assert.equal(player.network?.sandboxType, "remote");
    return { lines, refused };
  };

  // Its own origin's needs none; a relative URL resolves against the SWF's.
  assert.deepEqual((await run("same.txt")).lines, ["loaded own"]);

  const denied = await run(`http://127.0.0.1:${dataPort}/data.txt`);
  assert.deepEqual(denied.lines, ["failed ioError"]);
  assert.match(
    denied.refused[0],
    /no policy file on http:\/\/127\.0\.0\.1:\d+ grants 127\.0\.0\.1/,
  );

  policy = '<cross-domain-policy><allow-access-from domain="127.0.0.1"/></cross-domain-policy>';
  assert.deepEqual((await run(`http://127.0.0.1:${dataPort}/data.txt`)).lines, ["loaded payload"]);
});

test("a local SWF reads no file but itself with the network, and its directory's without", async () => {
  writeFileSync(`${out}beside.txt`, "beside");
  const withNetwork = await play(loadSwf, { parameters: { data: "beside.txt" } });
  assert.deepEqual(withNetwork.lines, ["failed ioError"]);
  assert.match(withNetwork.refused[0], /reads no local file but itself/);

  const withFiles = await play(loadSwf, {
    parameters: { data: "beside.txt" },
    sandboxType: "localWithFile",
  });
  assert.deepEqual(withFiles.lines, ["loaded beside"]);

  // A file past maxResponseBytes fails as a load that failed.
  const tooBig = await play(loadSwf, {
    parameters: { data: "beside.txt" },
    sandboxType: "localWithFile",
    maxResponseBytes: 4,
  });
  assert.deepEqual(tooBig.lines, ["failed ioError"]);
});

test("frames step by hand, and System.exit ends the player with its code", async () => {
  const player = playInNode(frameSwf, { manual: true, trace: null, parameters: { exit: "true" } });
  const lines: string[] = [];
  player.on("trace", (line) => lines.push(line));
  await player.ready;
  assert.equal(await player.step(2), 2);
  assert.deepEqual(lines, ["frame 1", "frame 2"]);

  // The third frame exits: no more play after it.
  assert.equal(await player.step(5), 1);
  assert.equal(await player.exited, 7);
  assert.deepEqual(lines, ["frame 1", "frame 2", "frame 3"]);
});

test("the default reporter describes uncaught AS3 values and survives a throwing toString", async (t) => {
  const swf = swfOf(
    "NodePlayUncaught",
    `package {
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.events.IOErrorEvent;
  public class NodePlayUncaught extends Sprite {
    private var frame:int = 0;
    public function NodePlayUncaught() {
      addEventListener(Event.ENTER_FRAME, entered);
    }

    private function entered(e:Event):void {
      frame++;
      if (frame == 1) {
        dispatchEvent(new IOErrorEvent(IOErrorEvent.IO_ERROR, false, false, "Error #2032: missing music"));
        return;
      }
      if (frame == 2) {
        throw new BadDescription();
      }
      trace("still playing");
    }
  }
}
class BadDescription {
  public function toString():String { throw "bad description"; }
}`,
  );
  const messages: string[] = [];
  t.mock.method(process.stderr, "write", (message: string) => {
    messages.push(message);
    return true;
  });
  const trace: string[] = [];
  const play = playInNode(swf, { manual: true, trace: (line) => trace.push(line) });
  const uncaught: unknown[] = [];
  play.on("uncaught", (error) => uncaught.push(error));
  try {
    assert.equal(await play.step(3), 3);
    assert.deepEqual(trace, ["still playing"]);
    assert.equal(uncaught.length, 2);
    assert.equal(messages.length, 2);
    assert.match(messages[0], /#2044.*#2032.*missing music/);
    assert.match(messages[1], /could not be described/);
  } finally {
    play.stop();
  }
});

test("the frames option ends a real-time player once they have played", async () => {
  const started = performance.now();
  const { lines, code, frames } = await play(frameSwf, { frames: 4, fps: 50 });
  assert.equal(code, 0);
  assert.ok(frames >= 4, `${frames} frames`);
  assert.deepEqual(lines.slice(0, 4), ["frame 1", "frame 2", "frame 3", "frame 4"]);
  // At 50 frames a second, not the SWF's 24.
  assert.ok(performance.now() - started < 5000);
});

test("frames stepped by hand end at exactly the frames option", async () => {
  const player = playInNode(frameSwf, { manual: true, trace: null, frames: 2 });
  await player.ready;
  assert.equal(await player.step(5), 2);
  assert.equal(await player.exited, 0);
  assert.equal(player.frames, 2);
});

test("a node stage capture follows the SWF's frame rectangle and survives later frames", async () => {
  const swf = w.swf({
    width: 8,
    height: 6,
    x: -3,
    y: 1,
    frameCount: 2,
    tags: [
      w.backgroundColor(0x0000ff),
      w.shape({
        version: 3,
        id: 1,
        bounds: [0, 40, 0, 40],
        fills: [0x80ff0000],
        paths: [
          {
            fill1: 1,
            commands: [{ move: [0, 0] }, { line: [40, 0] }, { line: [40, 40] }, { line: [0, 40] }],
          },
        ],
      }),
      w.place({ character: 1, depth: 1, matrix: { tx: -20, ty: 60 } }),
      w.showFrame(),
      w.place({ move: true, depth: 1, matrix: { tx: 20, ty: 60 } }),
      w.showFrame(),
      w.end(),
    ],
  });
  const drawer = cpuDrawer();
  const play = playInNode(swf, { manual: true, drawer });
  try {
    await play.ready;
    const player = play.player;
    assert.ok(player);
    const before = play.frames;
    const first = drawer.render(player, { transparent: true });
    assert.ok(first);
    assert.deepEqual([first.width, first.height, first.pixels.length], [8, 6, 48]);
    assert.equal(first.pixels[0], 0);
    assert.equal(first.pixels[2 * 8 + 2], 0x80800000);
    assert.equal(first.missingDeviceText, false);

    const small = drawer.render(player, { scale: 0.5 });
    assert.ok(small);
    assert.deepEqual([small.width, small.height], [4, 3]);
    assert.equal(small.pixels[0], 0xff0000ff);
    assert.equal(small.pixels[5], 0xff80007f);
    assert.equal(play.frames, before);
    assert.equal(await play.step(), 1);
    const next = drawer.render(player, { transparent: true });
    assert.ok(next);
    assert.equal(next.pixels[2 * 8 + 2], 0);
    assert.equal(next.pixels[2 * 8 + 4], 0x80800000);
    assert.equal(drawer.unsupported + drawer.refused, 0);

    play.stop();
    drawer.destroy();
    // The PNG unpremultiplies the caller's pixels without changing them.
    const png = first.png();
    const fast = first.png({ fastCompression: true });
    assert.notDeepEqual(fast, png);
    assert.deepEqual(first.png({ fastCompression: false }), png);
    const { data } = decodePng(png);
    assert.deepEqual(decodePng(fast).data, data);
    assert.deepEqual(decodePng(small.png({ fastCompression: true })), decodePng(small.png()));
    assert.deepEqual([...data.slice(0, 4)], [0, 0, 0, 0]);
    assert.deepEqual([...data.slice(72, 76)], [255, 0, 0, 128]);
    assert.equal(first.pixels[18], 0x80800000);
    assert.equal(first.pixels[20], 0);
  } finally {
    play.stop();
    drawer.destroy();
  }
});

test("an AVM1 SWF stepped by hand has what it loaded before its next frame", async () => {
  writeFileSync(`${out}vars.txt`, "answer=42");
  const lines: string[] = [];
  const player = playInNode(avm1Swf, {
    url: pathToFileURL(`${out}avm1.swf`).href,
    manual: true,
    trace: (line) => lines.push(line),
    parameters: { data: "vars.txt" },
  });
  await player.ready;
  assert.equal(player.scripting, null);
  assert.equal(player.network?.sandboxType, "localWithFile");
  assert.deepEqual(lines, ["asked"]);

  await player.step(1);
  assert.deepEqual(lines, ["asked", "loaded true 42"]);
  player.stop();
  assert.equal(await player.exited, 0);
});

test("stop() ends the policy files it waits on, and tells no refusal after", async () => {
  const port = await echoServer();
  // A socket policy server that never answers.
  const silent = await listen(createServer((peer) => peer.on("error", () => {})));
  const refused: string[] = [];
  const player = playInNode(socketSwf, {
    url: pathToFileURL(`${out}movie.swf`).href,
    parameters: { name: "node", port: String(port) },
    socketPolicyPort: silent,
    trace: null,
    onRefused: (message) => refused.push(message),
  });
  await player.ready;
  player.stop(3);
  assert.equal(await player.exited, 3);
  assert.equal(player.network?.closed, true);
  await new Promise((wait) => setTimeout(wait, 200));
  assert.deepEqual(refused, []);
});
