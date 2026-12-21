// LocalConnection's observable behavior, including the VM boundary and unloads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { LocalConnections } from "../../../packages/player/dist/localconnection.js";
import { Player } from "../../../packages/player/dist/player.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../avm1-script.ts";
import { bare } from "../../player/cases.ts";
import { libraryAbcs } from "../../player/libraries.ts";
import { compileScripts } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";
import { movie, play, take } from "./avm1/network.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const out = fileURLToPath(new URL("../out/localconnection/", import.meta.url));

test("AVM1 connections snapshot arguments, preserve references and cycles, and deliver status before the method", async () => {
  const played = await play(
    `var r=new LocalConnection(); var s=new LocalConnection();
r.take=function(a,b) {trace("take " + a.x + " " + (a==b) + " " + (a.self==a));};
s.onStatus=function(info) {trace("status " + info.level);};
trace(r.connect("_copy") + " " + new LocalConnection().connect("_COPY"));
var a={x:1};a.self=a;trace(s.send("_copy","take",a,a));a.x=2;
trace(s.send("_copy","send") + " " + s.send("", "take") + " " + s.send(3,"take"));`,
  );
  assert.deepEqual(take(played), ["true false", "true", "false false false"]);
  await played.deliver();
  assert.deepEqual(take(played), ["status status", "take 1 true true"]);
  played.player.destroy();
});

test("an XML takes a place among a message's references below an object alone, as Flash Player 32's", async () => {
  // Flash Player 32, AVM1 to AVM1: an object sent twice after an XML argument arrives as
  // itself; after an XML property, the reference lands one object on, as AVM1's reader counts
  // no XML where the writer did (the corpus's amf0_serde_suite's ref_*_is_exact: false).
  const played = await play(
    `var r=new LocalConnection(); var s=new LocalConnection();
r.top=function(x,a,b) {trace("top " + x.firstChild.nodeName + " " + a.v + " " + b.v + " " + (a==b));};
r.nest=function(p) {trace("nest " + p.c.v);};
r.connect("_xml");
var o={v:1}; var o2={v:2};
trace(s.send("_xml","top",new XML("<root/>"),o,o));
var p=new Object(); p.x=new XML("<root/>"); p.a=o; p.b=o2; p.c=o;
s.send("_xml","nest",p);`,
  );
  assert.deepEqual(take(played), ["true"]);
  await played.deliver();
  assert.deepEqual(take(played), ["top root 1 1 true", "nest 2"]);
  played.player.destroy();
});

test("a receiver must exist at send and delivery, and a replacement receives the queued message", async () => {
  const played = await play(
    `var s=new LocalConnection();s.onStatus=function(i){trace(i.level);};
var a=new LocalConnection();var b=new LocalConnection();b.take=function(){trace("replacement");};
s.send("_late","take");a.connect("_late");
a.close();a.connect("_busy");s.send("_busy","take");a.close();b.connect("_busy");
a.connect("_closed");s.send("_closed","take");a.close();`,
  );
  await played.deliver();
  assert.deepEqual(take(played), ["error", "status", "replacement", "error"]);
  played.player.destroy();
});

test("AVM1 domain callbacks gate cross-domain and insecure delivery", async () => {
  const registry = new LocalConnections();
  const receiver = await play(
    `var r=new LocalConnection();r.connect("_gate");
r.take=function(n){trace("take " + n);};
r.allowDomain=function(domain){trace("domain " + domain);return domain=="other.test";};
r.allowInsecureDomain=function(domain){trace("insecure " + domain);return false;};`,
    { url: "https://receiver.test/a.swf", localConnections: registry },
  );
  const secure = await play(
    `var s=new LocalConnection();s.onStatus=function(i){trace(i.level);};s.send("_gate","take",1);`,
    { url: "https://other.test/b.swf", localConnections: registry },
  );
  await secure.deliver();
  assert.deepEqual(take(secure), ["status"]);
  assert.deepEqual(take(receiver), ["domain other.test", "take 1"]);
  const insecure = await play(
    `var s=new LocalConnection();s.onStatus=function(i){trace(i.level);};s.send("_gate","take",2);`,
    { url: "http://other.test/b.swf", localConnections: registry },
  );
  await insecure.deliver();
  assert.deepEqual(take(insecure), ["status"]);
  assert.deepEqual(take(receiver), ["insecure other.test"]);
  receiver.player.destroy();
  secure.player.destroy();
  insecure.player.destroy();
});

test("destroy unregisters receivers and discards queued messages", async () => {
  const registry = new LocalConnections();
  const first = await play(
    `var r=new LocalConnection();trace(r.connect("_cleanup"));r.take=function(){trace("never");};r.send("_cleanup","take");`,
    { localConnections: registry },
  );
  first.player.destroy();
  await first.deliver();
  assert.deepEqual(take(first), ["true"]);
  const second = await play(`trace(new LocalConnection().connect("_cleanup"));`, {
    localConnections: registry,
  });
  assert.deepEqual(take(second), ["true"]);
  second.player.destroy();
});

test("AVM1 rejects oversized UTF-8 strings and arrays without queueing delivery", async () => {
  const played = await play(`var r=new LocalConnection();r.connect("_limit");
r.take=function(value){trace("take " + value.length);};
r.onStatus=function(info){trace(info.level);};
var huge="x";for(var i=0;i<16;i++){huge+=huge;}
var utf="\u20ac";for(var j=0;j<14;j++){utf+=utf;}
trace(r.send("_limit","take",huge));
trace(r.send("_limit","take",utf));
trace(r.send("_limit","take",new Array(50000)));
trace(r.send("_limit","take",huge.substr(0,10000)));`);
  assert.deepEqual(take(played), ["false", "false", "false", "true"]);
  await played.deliver();
  assert.deepEqual(take(played), ["status", "take 10000"]);
  played.player.destroy();
});

test("AS3 allow lists admit only permitted domains and protocols from AVM1", async () => {
  const registry = new LocalConnections();
  const lines: number[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "https://receiver.test/main.swf",
    localConnections: registry,
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const receiver = s.rt.construct(s.rt.classNamed("flash.net::LocalConnection"));
  s.rt.setProperty(
    receiver,
    s.rt.publicName("client"),
    s.rt.newObject(["take", s.rt.newFunctionObject((n: number) => lines.push(n), null)]),
  );
  s.rt.callProperty(receiver, s.rt.publicName("connect"), "_domains");
  const send = async (url: string, n: number) => {
    const played = await play(`var s=new LocalConnection();s.send("_domains","take",${n});`, {
      url,
      localConnections: registry,
    });
    await played.deliver();
    assert.deepEqual(played.errors, []);
    played.player.destroy();
  };
  await send("https://receiver.test/a.swf", 1);
  await send("https://other.test/a.swf", 2);
  s.rt.callProperty(receiver, s.rt.publicName("allowDomain"), "other.test");
  await send("https://other.test/a.swf", 3);
  await send("http://other.test/a.swf", 4);
  s.rt.callProperty(receiver, s.rt.publicName("allowInsecureDomain"), "other.test");
  await send("http://other.test/a.swf", 5);
  await send("https://unrelated.test/a.swf", 6);
  assert.deepEqual(lines, [1, 3, 5]);
  s.destroy();
});

test("AS3 copies messages and reports size, status and receiver errors through the public API", async () => {
  const source = readFileSync(new URL("./LocalRules.as", import.meta.url), "utf8");
  const abc = compileScripts([{ name: "LocalRules", source }], out).get("LocalRules") as Uint8Array;
  const lines: string[] = [],
    errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "file:///test.swf",
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "LocalRules"), s);
  await player.start();
  player.tick();
  assert.deepEqual(errors, []);
  assert.deepEqual(lines, [
    "size 2084",
    "locked 3316",
    "status status",
    "copy 1 true",
    "status status",
    "async receiver",
    "status error",
    "status status",
    "modern 42 root",
    "status status",
    "external 7",
    "status status",
    "copy 3 false",
  ]);
  player.destroy();
});

test("a frame delivers 16 LocalConnection messages at most, the rest in the frames after", async () => {
  const source = `package {
import flash.display.Sprite;import flash.net.LocalConnection;
public class LocalRate extends Sprite {
 public var got:Array = [];
 private var r:LocalConnection = new LocalConnection(); private var s:LocalConnection = new LocalConnection();
 public function LocalRate() {
  r.client = {take: function(n:int):void {got.push(n);}, chain: function(n:int):void {got.push(n);s.send("_rate","chain",n + 1);}};
  r.connect("_rate");
 }
 public function burst():void {for (var i:int = 0; i < 40; i++) {s.send("_rate","take",i);}}
 public function chain():void {got = [];s.send("_rate","chain",0);}
 public function taken():String {return got.length + " " + got[0] + " " + got[got.length - 1];}
}}
`;
  const abc = compileScripts([{ name: "LocalRate", source }], out).get("LocalRate") as Uint8Array;
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "file:///test.swf",
    onUncaught: (error) => errors.push(error),
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "LocalRate"), s);
  await player.start();
  const root = player.root.object as avm2.AsObject;
  const taken = () => s.rt.callProperty(root, s.rt.publicName("taken"));
  // Forty sent at once: sixteen a frame, in the order sent.
  s.rt.callProperty(root, s.rt.publicName("burst"));
  const burst: unknown[] = [];
  for (let i = 0; i < 3; i++) {
    player.tick();
    burst.push(taken());
  }
  assert.deepEqual(burst, ["16 0 15", "32 0 31", "40 0 39"]);
  // A handler that sends again for ever: sixteen hops a frame, the chain carried over.
  s.rt.callProperty(root, s.rt.publicName("chain"));
  const chain: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    player.tick();
    chain.push(taken());
  }
  assert.deepEqual(chain, ["16 0 15", "32 0 31"]);
  assert.deepEqual(errors, []);
  player.destroy();
});

test("an AVM1 handler's queued actions run after it, and an unloaded movie that quits is let go of", async () => {
  const actions = (source: string) =>
    w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);
  // Two frames: the handler's gotoAndStop enters the second, whose script
  // runs after the handler and in its frame, as adl and Flash Player 32
  // trace it: "go at N", "go after N 2", "frame 2 script at N".
  const child = w.swf({
    version: 8,
    width: 20,
    height: 20,
    frameCount: 2,
    tags: [
      actions(`var ticks = 0;
onEnterFrame = function() { ticks++; };
var r = new LocalConnection();
r.go = function() { trace("go at " + ticks); gotoAndStop(2); trace("go after " + ticks + " " + _currentframe); };
r.quit = function() { fscommand("quit"); };
r.connect("_frames");
stop();`),
      w.showFrame(),
      actions(`trace("frame 2 script at " + ticks);`),
      w.showFrame(),
      w.end(),
    ],
  });
  const source = `package {
import flash.display.Sprite;import flash.display.Loader;import flash.net.LocalConnection;import flash.net.URLRequest;
public class LocalFrames extends Sprite {
 public var loader:Loader = new Loader(); public var s:LocalConnection = new LocalConnection();
 public function LocalFrames() {addChild(loader);loader.load(new URLRequest("child.swf"));}
 public function retake():String {try {new LocalConnection().connect("_frames");return "connected";} catch (e:Error) {return e.message;} return "";}
}}
`;
  const abc = compileScripts([{ name: "LocalFrames", source }], out).get(
    "LocalFrames",
  ) as Uint8Array;
  const lines: string[] = [];
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    url: "https://example.test/main.swf",
    fetch: async () => ({ bytes: child, status: 200, headers: [] }),
    print: (line) => lines.push(line),
    onUncaught: (error) => errors.push(error),
    audio: null,
    realTime: null,
  });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(abc, 1, "LocalFrames"), s);
  await player.start();
  await s.settled();
  for (let i = 0; i < 3; i++) {
    player.tick();
    await s.settled();
  }

  const root = player.root.object as avm2.AsObject;
  const sender = s.rt.getProperty(root, s.rt.publicName("s"));
  const send = (method: string) =>
    s.rt.callProperty(sender, s.rt.publicName("send"), "_frames", method);
  send("go");
  player.tick();
  const at = /^go at (\d+)$/.exec(lines[0] ?? "")?.[1];
  assert.deepEqual(lines, [`go at ${at}`, `go after ${at} 2`, `frame 2 script at ${at}`]);
  // Unloaded, it keeps its name until fscommand("quit") stops it for good.
  const loader = s.rt.getProperty(root, s.rt.publicName("loader"));
  s.rt.callProperty(loader, s.rt.publicName("unloadAndStop"));
  player.tick();
  assert.match(String(s.rt.callProperty(root, s.rt.publicName("retake"))), /#2082/);
  send("quit");
  player.tick();
  player.tick();
  assert.equal(s.rt.callProperty(root, s.rt.publicName("retake")), "connected");
  assert.deepEqual(errors, []);
  player.destroy();
});

for (const fromBytes of [true, false]) {
  test(`an AS3 Loader's ${fromBytes ? "loadBytes" : "load"} runs AVM1 scripts whose connections outlive unload`, async () => {
    const name = fromBytes ? "LocalMixed" : "LocalMixedURL";
    const child = movie(
      `var r=new LocalConnection();r.connect("_as1");r.shut=function(){r.close();};
r.take=function(a,b,list) {trace("as1 " + a.x + " " + (a==b) + " " + (a.self==a) + " " + list.label + " " + list.length + " " + (list[0]==a));
 var reply=new LocalConnection();var arr=[a];arr.label="reply";reply.send("_as3","answer",new Date(123),new XML("<root/>"),arr,arr);};`,
    );
    const source = `package {
import flash.display.Sprite;import flash.display.Loader;import flash.events.Event;import flash.events.StatusEvent;
import flash.net.LocalConnection;import flash.net.URLRequest;import flash.utils.ByteArray;import flash.system.LoaderContext;import flash.xml.XMLDocument;
public class ${name} extends Sprite {
 private var frames:int=0;
 public var loader:Loader=new Loader(); public var receiver:LocalConnection=new LocalConnection(); public var sender:LocalConnection=new LocalConnection();
 public function ${name}() {
  receiver.client=this;receiver.connect("_as3"); sender.addEventListener(StatusEvent.STATUS,function(e:StatusEvent):void{trace("as3 status " + e.level);});
  loader.contentLoaderInfo.addEventListener(Event.COMPLETE,function(e:Event):void {addEventListener(Event.ENTER_FRAME,sendOnce);});
  addChild(loader);var bytes:ByteArray=new ByteArray();var values:Array=[${[...child].join(",")}];for each(var value:uint in values){bytes.writeByte(value);}bytes.position=0;
  var context:LoaderContext=new LoaderContext();context.allowCodeImport=true;${fromBytes ? "loader.loadBytes(bytes,context);" : 'loader.load(new URLRequest("child.swf"),context);'}
 }
 private function sendOnce(e:Event):void {if(++frames<2){return;}removeEventListener(Event.ENTER_FRAME,sendOnce);again();}
 public function again():void {var a:Object={x:1};a.self=a;var list:Array=[a];list.label="hello";sender.send("_as1","take",a,a,list);a.x=2;}
 public function retake():String {try {new LocalConnection().connect("_as1");return "connected";} catch (e:Error) {return e.message;} return "";}
 public function answer(date:Date,xml:XMLDocument,list:Array,again:Array):void {trace("as3 answer " + date.getTime() + " " + xml.firstChild.nodeName + " " + list.label + " " + list.length + " " + (list[0].self==list[0]) + " " + (again==list));}
}}
`;
    const abc = compileScripts([{ name, source }], out).get(name) as Uint8Array;
    const lines: string[] = [],
      errors: unknown[] = [];
    let audioClosed = 0;
    // A movie destroyed lets go of its blocks' code: what tells it was.
    const codegen = await createCodegen(wasm);
    const releaseActions = codegen.releaseActions.bind(codegen);
    let released = 0;
    codegen.releaseActions = (bytes) => {
      released++;
      releaseActions(bytes);
    };
    const s = new Scripting(codegen, {
      url: "https://example.test/main.swf",
      fetch: async () => ({ bytes: child, status: 200, headers: [] }),
      print: (line) => lines.push(line),
      onUncaught: (error) => errors.push(error),
      realTime: null,
      audio: { decode: () => Promise.reject(new Error("no device")), close: () => audioClosed++ },
    });
    await s.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bare(abc, 1, name), s);
    await player.start();
    await s.settled();
    for (let i = 0; i < 5; i++) {
      player.tick();
      await s.settled();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(lines, [
      "as3 status status",
      "as1 1 true true hello 1 true",
      "as3 answer 123 root reply 1 true true",
    ]);
    // As Flash Player 32 and adl: the unloaded movie's connection stays,
    // takes messages and answers them, and its name cannot be taken.
    const root = player.root.object as avm2.AsObject;
    const loader = s.rt.getProperty(root, s.rt.publicName("loader"));
    s.rt.callProperty(loader, s.rt.publicName("unloadAndStop"));
    assert.equal(audioClosed, 0);
    lines.length = 0;
    s.rt.callProperty(root, s.rt.publicName("again"));
    player.tick();
    player.tick();
    assert.deepEqual(errors, []);
    assert.deepEqual(lines, [
      "as3 status status",
      "as1 1 true true hello 1 true",
      "as3 answer 123 root reply 1 true true",
    ]);
    assert.match(String(s.rt.callProperty(root, s.rt.publicName("retake"))), /#2082/);
    assert.equal(released, 0);
    // Once it closes its connection it is destroyed, its code let go of, and its name free.
    const sender = s.rt.getProperty(root, s.rt.publicName("sender"));
    s.rt.callProperty(sender, s.rt.publicName("send"), "_as1", "shut");
    player.tick();
    player.tick();
    assert.equal(released > 0, true);
    assert.equal(s.rt.callProperty(root, s.rt.publicName("retake")), "connected");
    player.destroy();
    assert.equal(audioClosed, 1);
    // Destroyed with the player, the host lets go of its own names.
    const endpoint = {
      owner: {},
      domain: "example.test",
      secure: true,
      key: null,
      alive: () => true,
      allows: () => true,
      defer: () => {},
      status: () => {},
      receive: () => {},
    };
    assert.equal(s.localConnections.connect(endpoint, "_as3"), true);
  });
}
