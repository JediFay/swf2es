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
  EMPTY_TIMELINE,
  MovieClip,
  orphanGains,
} from "../../../../packages/player/dist/display/display.js";
import type { AdvanceWatch } from "../../../../packages/player/dist/display/displayobject.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { BroadcastTargets } from "../../../../packages/player/dist/scripting/events.js";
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

/** A script's container with `clips` clips in it, which it plays as an orphan. */
function made(clips = 1): Container {
  const d = new Container("script");
  d.object = { $display: d } as unknown as avm2.AsObject;
  for (let i = 0; i < clips; i++) {
    d.addChildAt(new MovieClip(EMPTY_TIMELINE, {} as MovieClip["library"], "script"), 0);
  }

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
  const others = Array.from({ length: 1000 }, () => made());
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
  const taken = Array.from({ length: 300 }, () => made());
  for (const d of taken) {
    lifecycle.orphan(d, false);
  }

  const dropped = new Map<Container, number>();
  const orphanedMeanwhile: Container[] = [];
  const spare = Array.from({ length: 6 }, () => made());
  advancing.watch = {
    orphaned() {},
    unorphaned(d: Container) {
      dropped.set(d, (dropped.get(d) ?? 0) + 1);
      // Every 50th: by the 200th, as many are dropped as live, which would have it swept.
      if (dropped.size % 50 === 0) {
        const o = spare.shift() as Container;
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

test("an orphan that plays nothing starts to once it, or a child of it, is given a clip, unless its time is up", {
  skip,
}, async () => {
  // Those that listened for a frame's events when their 120 frames were up, or were taken off
  // again since, are orphans still at frame 150; `late` stopped, with nothing in it.
  const source = readFileSync(new URL("./OrphanGains.as", import.meta.url), "utf8");
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(boundClip(compiler(out)("OrphanGains", source), 10, 2), scripting);
  await player.start();
  for (let i = 0; i < 300; i++) {
    player.tick();
  }

  assert.deepEqual(lines, [
    "early 110",
    "nested 110",
    "late 1",
    "listening 149",
    "childListening 149",
    "again 70",
  ]);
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
  const parent = made(0);
  const [first, second] = [made(0), made(0)];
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

test("a child the timeline takes off as a script's removal tells of it keeps the script's error", () => {
  const errors: number[] = [];
  const scripting = {
    frames: 0,
    air: false,
    stage: new Container(),
    broadcastSets: [],
    rt: {
      error(name: string, id: number) {
        errors.push(id);
        return new Error(name);
      },
    },
  } as unknown as Scripting;
  const lifecycle = new Lifecycle(scripting);
  const parent = made(0);
  const child = made(0);
  parent.addChildAt(child, 0);
  let told = 0;
  // What the child's listeners do, in place of an event's dispatch.
  (lifecycle as unknown as { tell(d: DisplayObject): void }).tell = () => {
    told++;
    if (told === 1) {
      lifecycle.removing(child, true);
    }

    assert.throws(() => lifecycle.remove(child));
  };

  lifecycle.remove(child);
  assert.equal(told, 2);
  assert.deepEqual(errors, [2094, 2094]);
});

test("orphans left out of the walks change nothing the walks find, against all of them walked", () => {
  // The same random script twice: once as it is, once with every orphan listed, as all once were.
  const seeds = 40;
  let left = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const run = (all: boolean) => {
      let state = seed;
      const random = (n: number) => {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
        return (state >> 8) % n;
      };
      const targets = [new BroadcastTargets(), new BroadcastTargets()];
      const stage = new Container();
      const scripting = { frames: 0, air: false, stage, broadcastSets: targets };
      const lifecycle = new Lifecycle(scripting as unknown as Scripting);
      if (all) {
        (lifecycle as unknown as { idle(): boolean }).idle = () => false;
      }

      const objects = Array.from({ length: 24 }, (_, i) => {
        if (i % 6 === 5) {
          const clip = new MovieClip(EMPTY_TIMELINE, {} as MovieClip["library"], "script");
          clip.object = { $display: clip } as unknown as avm2.AsObject;
          return clip;
        }

        return made(0);
      });
      // Each object's number, as the two runs' serials differ.
      const names = new Map<DisplayObject, number>(objects.map((o, i) => [o, i]));
      const log: string[] = [];
      const playing = (o: DisplayObject): number[] =>
        [
          ...(o instanceof MovieClip ? [names.get(o) as number] : []),
          ...o.frameChildren.map(playing),
        ].flat();
      for (let step = 0; step < 400; step++) {
        const o = objects[random(objects.length)];
        switch (random(8)) {
          case 0:
          case 1:
          case 2: {
            const parent = random(4) === 0 ? stage : objects[random(objects.length)];
            if (o.encloses(parent)) {
              break;
            }

            const moved = o.parent === parent;
            if (o.parent && !moved) {
              lifecycle.removing(o);
            }

            parent.addChildAt(o, random(parent.children.length + 1));
            if (!moved) {
              lifecycle.added(o);
            }

            break;
          }
          case 3:
          case 4:
            if (o.parent) {
              if (random(4) === 0) {
                lifecycle.removing(o, true);
                o.parent.removeChild(o);
              } else {
                lifecycle.remove(o);
              }
            }

            break;
          case 5: {
            const heard = targets[random(2)];
            if (random(3) === 0) {
              heard.delete(o.object as avm2.AsObject);
            } else {
              // As EventDispatcher.addEventListener does.
              heard.add(o.object as avm2.AsObject, random(2) === 0);
              orphanGains(o);
            }

            break;
          }
          case 6:
            scripting.frames += random(70);
            if (random(4) !== 0) {
              lifecycle.afterScripts();
            }

            break;
          default:
            // Its marks as a clip's script would set them.
            if (o instanceof MovieClip) {
              o.scriptAgain();
            }
        }

        const found: string[] = [];
        let roots = 0;
        const visit = (d: DisplayObject) => {
          roots++;
          const clips = playing(d);
          if (clips.length > 0) {
            found.push(`${names.get(d)}:${clips}`);
          }
        };
        lifecycle.eachOrphanRoot(visit);
        left += all ? roots : -roots;
        found.push("due");
        lifecycle.eachOrphanRoot(visit, true);
        found.push("advances");
        lifecycle.eachOrphanRoot(visit, false, true);
        log.push(found.join(" "));
      }

      return log;
    };

    assert.deepEqual(run(false), run(true), `seed ${seed}`);
  }

  assert.ok(left > 1000, `orphans were left out: ${left}`);
});
