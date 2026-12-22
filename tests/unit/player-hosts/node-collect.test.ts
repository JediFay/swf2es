// playInNode's full collections between frames (node-collect.ts), each case
// in a thread of its own, as the collector's state is a thread's: found by
// several threads starting at once though V8's flag for them is the
// process's, and the host's own flag left as it was.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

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
