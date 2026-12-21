// What happens to display objects as they come and go through a SWF's
// scripts: an orphan's life off the display list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import {
  advancing,
  Container,
  type DisplayObject,
  type MovieClip,
} from "../../../../packages/player/dist/display/display.js";
import type { AdvanceWatch } from "../../../../packages/player/dist/display/displayobject.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Lifecycle } from "../../../../packages/player/dist/scripting/lifecycle.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { boundClip } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-lifecycle/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/** A script's container, empty. */
function made(): Container {
  const d = new Container();
  d.object = { $display: d } as unknown as avm2.AsObject;
  return d;
}

test("an orphan plays for a while, then stops where it is until put back", { skip }, async () => {
  // One held stops too, as the player cannot see what holds it, and carries
  // on when put back; one that listens for ENTER_FRAME, held by it in Flash
  // too, plays on, and so does one held that listens weakly.
  const source = readFileSync(new URL("./OrphanAge.as", import.meta.url), "utf8");
  const scripting = new Scripting(await createCodegen(wasm), { print: () => {} });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(boundClip(compiler(out)("OrphanAge", source), 10, 2), scripting);
  await player.start();
  const kept = scripting.rt.getProperty(
    player.root.object as avm2.AsObject,
    avm2.qname(avm2.publicNs, "kept"),
  ) as avm2.AsObject;
  const clip = kept.$display as MovieClip;
  // Its own count: the root's loop places a new Bound each time round.
  const runsOf = (o: avm2.AsObject) =>
    scripting.rt.getProperty(o, avm2.qname(avm2.publicNs, "runs")) as number;
  const runs = () => runsOf(kept);
  const listening = scripting.rt.getProperty(
    player.root.object as avm2.AsObject,
    avm2.qname(avm2.publicNs, "listening"),
  ) as avm2.AsObject;
  for (let i = 0; i < 100; i++) {
    player.tick();
  }

  const playing = runs() as number;
  assert.ok(playing > 90, `an orphan held plays on: ${playing} runs`);
  for (let i = 0; i < 100; i++) {
    player.tick();
  }

  const stopped = runs() as number;
  assert.ok(stopped < 130, `it stops after 120 frames: ${stopped} runs`);
  const frame = clip.currentFrame;
  for (let i = 0; i < 10; i++) {
    player.tick();
  }

  assert.deepEqual([runs(), clip.currentFrame], [stopped, frame]);
  // Stopped after its frame's script ran, not between an advance and the script.
  assert.equal(clip.scriptedFrame, clip.currentFrame);
  assert.ok(runsOf(listening) > 200, `one that listens plays on: ${runsOf(listening)} runs`);
  // A weak listener holds nothing, but one held elsewhere plays on all the same, as in Flash.
  const weaklyListening = scripting.rt.getProperty(
    player.root.object as avm2.AsObject,
    avm2.qname(avm2.publicNs, "weaklyListening"),
  ) as avm2.AsObject;
  assert.ok(
    runsOf(weaklyListening) > 200,
    `one held that listens weakly plays on: ${runsOf(weaklyListening)} runs`,
  );

  // Put back, it plays on from the frame it stopped on.
  (player.root as unknown as Container).addChildAt(clip, 0);
  scripting.lifecycle.added(clip);
  for (let i = 0; i < 4; i++) {
    player.tick();
  }

  assert.ok((runs() as number) >= stopped + 3, `put back, it plays: ${runs()} runs`);
});

test("one taken off and put back again and again is one orphan, aged from its last removal", () => {
  // Beside many other orphans, as a script that pools its children leaves them: once a
  // Map, whose deleted keys' chains grew with each round (tests/bench/display/Readd.as).
  const stage = new Container();
  const scripting = { frames: 0, air: false, stage, broadcastSets: [] } as unknown as Scripting;
  const lifecycle = new Lifecycle(scripting);
  const layer = new Container();
  stage.addChildAt(layer, 0);
  const others = Array.from({ length: 1000 }, made);
  for (const o of others) {
    lifecycle.orphan(o);
  }

  const kept = [made(), made()];
  const readd = (d: Container) => {
    layer.addChildAt(d, layer.children.length);
    lifecycle.added(d);
    lifecycle.remove(d);
  };
  for (let round = 0; round < 5000; round++) {
    readd(kept[0]);
    readd(kept[1]);
  }

  const roots = () => {
    const found: unknown[] = [];
    lifecycle.eachOrphanRoot((d) => found.push(d));
    return found;
  };
  // Newest first, each once.
  assert.deepEqual(roots(), [kept[1], kept[0], ...[...others].reverse()]);
  const held = (lifecycle as unknown as { orphans: unknown[] }).orphans.length;
  assert.ok(held < 2 * 1002 + 100, `the dropped are swept: ${held} entries`);

  // Taken off again at frame 100, it plays on after those orphaned at 0 stop.
  scripting.frames = 100;
  readd(kept[0]);
  scripting.frames = 130;
  lifecycle.afterScripts();
  assert.deepEqual(roots(), [kept[0]]);
});

test("one orphaned while the frame's orphans are walked neither skips nor repeats one", () => {
  // As a script run from that walk could, were one to run there: the list is not swept under it.
  const scripting = { frames: 0, air: false, stage: new Container(), broadcastSets: [] };
  const lifecycle = new Lifecycle(scripting as unknown as Scripting);
  // The timeline's, each dropped by the walk.
  const taken = Array.from({ length: 300 }, made);
  for (const d of taken) {
    lifecycle.orphan(d, false);
  }

  const dropped = new Map<Container, number>();
  const orphanedMeanwhile: Container[] = [];
  advancing.watch = {
    orphaned() {},
    unorphaned(d: Container) {
      dropped.set(d, (dropped.get(d) ?? 0) + 1);
      // Every 50th: by the 200th, as many are dropped as live, which would have it swept.
      if (dropped.size % 50 === 0) {
        const o = made();
        orphanedMeanwhile.push(o);
        lifecycle.orphan(o);
      }
    },
  } as unknown as AdvanceWatch;
  try {
    lifecycle.afterScripts();
  } finally {
    advancing.watch = null;
  }

  assert.equal(dropped.size, 300);
  assert.ok(
    taken.every((d) => dropped.get(d) === 1),
    "each of the timeline's dropped once",
  );
  const found: unknown[] = [];
  lifecycle.eachOrphanRoot((d) => found.push(d));
  assert.deepEqual(found, [...orphanedMeanwhile].reverse());
});

test("a child removed again from a listener of its own removal throws by who removes it, the outer first", () => {
  const thrown: [string, number][] = [];
  const removed: DisplayObject[] = [];
  const scripting = {
    frames: 0,
    air: false,
    stage: new Container(),
    broadcastSets: [],
    rt: {
      error(name: string, id: number) {
        thrown.push([name, id]);
        return new Error(name);
      },
    },
  } as unknown as Scripting;
  const lifecycle = new Lifecycle(scripting);
  const parent = made();
  const [first, second] = [made(), made()];
  parent.addChildAt(first, 0);
  parent.addChildAt(second, 1);
  // What `first`'s listeners do, in place of an event's dispatch.
  const tell = (lifecycle as unknown as { tell(d: DisplayObject): void }).tell.bind(lifecycle);
  (lifecycle as unknown as { tell(d: DisplayObject): void }).tell = (d) => {
    removed.push(d);
    if (d === first) {
      lifecycle.remove(second);
      assert.throws(() => lifecycle.remove(first));
    } else {
      assert.throws(() => lifecycle.remove(first));
      assert.throws(() => lifecycle.remove(second));
    }

    tell(d);
  };

  lifecycle.remove(first);
  assert.deepEqual(removed, [first, second]);
  assert.deepEqual(parent.children, []);
  parent.addChildAt(first, 0);
  parent.addChildAt(second, 1);
  thrown.length = 0;
  lifecycle.removing(first, true);
  assert.deepEqual(thrown, [
    ["ArgumentError", 2025],
    ["Error", 2094],
    ["ArgumentError", 2025],
  ]);
});
