// playInNode's full collections between frames (node-collect.ts), each case
// in a thread of its own, as the collector's state is a thread's: found by
// several threads starting at once though V8's flag for them is the
// process's, the host's own flag left as it was, and made only for a SWF
// with weak frame listeners, whose objects V8's own collections would keep.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { flashAssembler, script } from "../../avm1-script.ts";
import { compiler } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";

const out = fileURLToPath(new URL("../out/node-collect/", import.meta.url));
mkdirSync(out, { recursive: true });
const compile = compiler(out);
const collector = import.meta
  .resolve("@swf2es/player-hosts/node-play")
  .replace("node-play.js", "node-collect.js");

/** What `source`, a module's body, posts from a thread of its own, given `data`. */
async function threaded(source: string, data: object): Promise<unknown> {
  const thread = new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
    (async () => { ${source} })();`,
    { eval: true, workerData: data },
  );
  const [message] = await Promise.race([
    once(thread, "message"),
    once(thread, "exit").then(([code]) => assert.fail(`the thread ended with ${code}`)),
  ]);
  await thread.terminate();
  return message;
}

test("threads that start together each find the engine's collection, at once or later", async () => {
  const threads = 12;
  for (let round = 0; round < 3; round++) {
    const ready = new Int32Array(new SharedArrayBuffer(4));
    const tries = await Promise.all(
      Array.from({ length: threads }, () =>
        threaded(
          `const { collectBetweenFrames } = await import(workerData.collector);
          // Dropped where nothing refers to it once that job has ended.
          const garbage = new WeakRef({});
          await new Promise((next) => setTimeout(next));
          Atomics.add(workerData.ready, 0, 1);
          while (Atomics.load(workerData.ready, 0) < workerData.threads);
          let tries = 0;
          while (tries < 15) {
            tries++;
            collectBetweenFrames();
            await new Promise((next) => setTimeout(next, 20 * Math.random()));
            if (garbage.deref() === undefined) {
              break;
            }

            // What deref() gave is kept to the end of its job.
            await new Promise((next) => setTimeout(next));
          }

          parentPort.postMessage(garbage.deref() === undefined ? tries : 0);`,
          { collector, ready, threads },
        ),
      ),
    );
    assert.ok(!tries.includes(0), `each collected, after ${tries} tries`);
  }
});

test("a host's own --expose-gc is left as it was, and no gc where it set none", async () => {
  const seen = (host: boolean) =>
    threaded(
      `const { setFlagsFromString } = require("node:v8");
      const { runInNewContext } = require("node:vm");
      const { collectBetweenFrames } = await import(workerData.collector);
      const garbage = new WeakRef({});
      await new Promise((next) => setTimeout(next));
      if (workerData.host) {
        setFlagsFromString("--expose-gc");
      }

      collectBetweenFrames();
      const left = runInNewContext("typeof gc");
      setFlagsFromString("--no-expose-gc");
      parentPort.postMessage([garbage.deref() === undefined, left]);`,
      { collector, host },
    );
  assert.deepEqual(await seen(true), [true, "function"]);
  assert.deepEqual(await seen(false), [true, "undefined"]);
});

/** An AS3 SWF that listens for its frames, weakly or not. */
function listening(name: string, weakly: boolean): Uint8Array {
  const abc = compile(
    name,
    `package
{
	import flash.display.Sprite;
	import flash.events.Event;

	public class ${name} extends Sprite
	{
		public function ${name}()
		{
			addEventListener(Event.ENTER_FRAME, onFrame, false, 0, ${weakly});
		}

		private function onFrame(e:Event):void
		{
		}
	}
}
`,
  );
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc, name),
      w.symbolClass([[0, name]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** Whether playing `swf` beside a host whose memory grows, V8 was made to collect all of it. */
async function collects(swf: Uint8Array, options = {}, manual = false): Promise<boolean> {
  const forced = await threaded(
    `const { PerformanceObserver, constants } = require("node:perf_hooks");
    const { playInNode } = await import(workerData.player);
    let forced = 0;
    new PerformanceObserver((list) => {
      for (const { detail } of list.getEntries()) {
        if (detail.flags & constants.NODE_PERFORMANCE_GC_FLAGS_FORCED) {
          forced++;
        }
      }
    }).observe({ entryTypes: ["gc"] });
    const { manual } = workerData;
    const play = playInNode(workerData.swf, { ...workerData.options, manual });
    await play.ready;
    const host = [];
    // Each step longer than a check's interval, the first before the host grows.
    for (let i = 0; i < 5 && forced === 0; i++) {
      const until = performance.now() + 1200;
      while (performance.now() < until) {
        await new Promise((next) => setTimeout(next, 20));
        if (manual) {
          await play.step(1);
        }
      }

      host.push(new Uint8Array(100_000_000));
    }

    parentPort.postMessage(forced);`,
    { player: import.meta.resolve("@swf2es/player-hosts/node-play"), swf, options, manual },
  );
  return (forced as number) > 0;
}

test("the heap is collected only for a SWF whose frames read objects weakly, unless told not to", async () => {
  const avm1 = w.swf({
    version: 8,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.doAction([
        ...script("this.onEnterFrame = function() {};", 8)(flashAssembler()).end().bytes(),
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const weak = listening("ListensWeakly", true);
  assert.deepEqual(
    await Promise.all([
      collects(weak),
      collects(weak, {}, true),
      collects(weak, { collectGarbage: false }),
      collects(weak, { collectGarbage: false }, true),
      collects(listening("ListensStrongly", false)),
      collects(avm1),
      collects(avm1, {}, true),
    ]),
    [true, true, false, false, false, false, false],
  );
});
