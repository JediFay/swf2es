// The desktop app's --raster-threads (apps/desktop/src/main/raster-threads.ts), read from the
// command line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rasterThreadsArgument } from "../../apps/desktop/src/main/raster-threads.ts";

test("--raster-threads reads a count, the last winning", () => {
  assert.deepEqual(rasterThreadsArgument(["file.swf"]), { rasterThreads: null });
  assert.deepEqual(rasterThreadsArgument(["--raster-threads=7", "file.swf"]), { rasterThreads: 7 });
  assert.deepEqual(rasterThreadsArgument(["--RASTER-THREADS=0"]), { rasterThreads: 0 });
  assert.deepEqual(rasterThreadsArgument(["--raster-threads=16"]), { rasterThreads: 16 });
  assert.deepEqual(rasterThreadsArgument(["--raster-threads=1", "--raster-threads=2"]), {
    rasterThreads: 2,
  });
  assert.deepEqual(rasterThreadsArgument(["--raster-thread=2"]), { rasterThreads: null });
});

test("--raster-threads refuses what is no count from 0 to 16", () => {
  for (const value of ["", "=", "=-1", "=1.5", "=17", "=1e1", "=0x4", "=auto", "=3 4"]) {
    const read = rasterThreadsArgument([`--raster-threads${value}`]);
    assert.ok("error" in read, value);
    assert.match(read.error, /a whole number from 0 to 16/);
  }
});
